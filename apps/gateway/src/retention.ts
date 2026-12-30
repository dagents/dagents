/**
 * 执行轨迹保留策略（2026-09-06 单机还债）：runs / run_node_spans /
 * dispatch_task_events 是可再生的执行轨迹（聊天内容、flow 配置永不清理），
 * events 全量通道上线后 spans 的 JSONB 单行可达 ~1MB —— 无限增长会让
 * 本机库慢慢变沉。按 `DAGENTS_RETENTION_DAYS`（默认 90 天）定期清理：
 *
 *   - 删除 finished_at 早于窗口的 runs（spans / checkpoints /
 *     dispatch_task_events 经 run_id 外键或显式删除级联跟随；无外键的按
 *     run_id 手动删）；
 *   - orphan spans / checkpoints / task events（run 行已缺失）一并回收；
 *   - 仍处非终态的 run 不动（boot sweep 才是它们的归宿）。
 *
 * 单机个人工具的取舍：不做分区/归档表，直接删 —— 终态执行轨迹对个人的
 * 价值随时间指数衰减，90 天足够回看；要长期留档请调 env 或定期 pg_dump
 * （scripts/backup.sh）。
 */
import { runQuery } from '@dagents/db'
import { createLogger } from '@dagents/shared'
import { TERMINAL_RUN_STATUSES } from './repositories/runs.repo.js'

const log = createLogger({ svc: 'gateway:retention' })

/**
 * 按 id 删一批 run 及其执行轨迹。保留清理（runRetentionSweep）与用户删除
 * （DELETE /runs/:id、/runs/orphans、删流程级联）共用这一个删序：先子表
 * 后主行。**不删 usage_events**（账单真相源，append-only——删运行记录不改
 * 成本历史）与 audit_log。返回删掉的 run 行数。
 */
export async function deleteRunsByIds(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0
  await runQuery(`DELETE FROM run_node_spans WHERE run_id = ANY($1::uuid[])`, [ids])
  // journal 级联（R1/R7，§1.5）：run_node_journal 随 run 行清理——暖缓存 miss
  // 的诚实边界由此成立（前驱被清 = journal 行没了 = 查找 miss = 全量重跑）。
  await runQuery(`DELETE FROM run_node_journal WHERE run_id = ANY($1::uuid[])`, [ids])
  await runQuery(`DELETE FROM run_checkpoints WHERE run_id = ANY($1::uuid[])`, [ids])
  await runQuery(`DELETE FROM dispatch_task_events WHERE task_id IN (
      SELECT id FROM dispatch_tasks WHERE run_id = ANY($1::text[])
    )`, [ids])
  await runQuery(`DELETE FROM dispatch_tasks WHERE run_id = ANY($1::text[])`, [ids])
  const { affected } = await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [ids])
  return affected ?? 0
}

/**
 * 孤儿轨迹（run 行已不存在的 spans / journal / checkpoints / task events）
 * 一并回收——含 checkpoints（2026-09-20 补：此前 sweep 不覆盖 run_checkpoints，
 * 挂起/失败 run 的快照 JSONB 只进不出，无限堆积）与孤儿 task events；journal
 * 同款（R7）。dispatch_tasks.run_id 是 text 列 —— 与 uuid 的 runs.id 比较须
 * 同域，否则整个 sweep 在此抛错静默失败（2026-09-06 上线起每日如此，测试钉住）。
 */
export async function deleteOrphanRunArtifacts(): Promise<void> {
  await runQuery(`DELETE FROM run_node_spans WHERE run_id NOT IN (SELECT id FROM runs)`)
  await runQuery(`DELETE FROM run_node_journal WHERE run_id NOT IN (SELECT id FROM runs)`)
  await runQuery(`DELETE FROM run_checkpoints WHERE run_id NOT IN (SELECT id FROM runs)`)
  await runQuery(
    `DELETE FROM dispatch_task_events WHERE task_id NOT IN (SELECT id FROM dispatch_tasks)`,
  )
  await runQuery(
    `DELETE FROM dispatch_tasks WHERE run_id IS NOT NULL AND run_id NOT IN (SELECT id::text FROM runs)`,
  )
}

/** 0 或负数 = 关闭保留清理。 */
export const RETENTION_DAYS = Number(process.env.DAGENTS_RETENTION_DAYS ?? 90)

const SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000

/** 跑一轮保留清理，返回删除的 run 行数（测试/手动调用用）。 */
export async function runRetentionSweep(now = new Date()): Promise<number> {
  if (!Number.isFinite(RETENTION_DAYS) || RETENTION_DAYS <= 0) return 0
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000)

  // 终态清单（2026-10-07 R3，design-recover §1.5）：词表全集——现状只认
  // completed/failed/cancelled，partial_success/budget_exceeded（2026-10-04
  // 引入）已漏清，R3 的 stopped 必须同批补齐，否则终态行永不清。
  // cancelled 是存量双读词（写新 stopped，存量行照清）。
  const { records } = await runQuery<{ id: string }>(
    `SELECT id FROM runs WHERE created_at < $1 AND status = ANY($2::text[])`,
    [cutoff.toISOString(), [...TERMINAL_RUN_STATUSES]],
  )
  // 删序单源 deleteRunsByIds（用户删除运行记录走同一函数）
  const deleted = await deleteRunsByIds(records.map((r) => r.id))

  // orphan 轨迹（run 行已不存在）一并回收
  await deleteOrphanRunArtifacts()

  log.info('retention sweep', { deletedRuns: deleted, cutoff: cutoff.toISOString() })
  return deleted
}

/** 挂载每日保留清理（boot 立即跑一轮 + 24h 间隔）。 */
export function startRetentionTimer(): void {
  if (!Number.isFinite(RETENTION_DAYS) || RETENTION_DAYS <= 0) {
    log.info('retention disabled (DAGENTS_RETENTION_DAYS <= 0)')
    return
  }
  void runRetentionSweep().catch((err: unknown) => {
    log.warn('retention sweep failed', { error: String(err) })
  })
  const timer = setInterval(() => {
    void runRetentionSweep().catch((err: unknown) => {
      log.warn('retention sweep failed', { error: String(err) })
    })
  }, SWEEP_INTERVAL_MS)
  timer.unref?.()
}
