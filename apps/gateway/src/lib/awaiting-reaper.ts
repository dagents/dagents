/**
 * awaiting-reaper —— 应答窗超时的运行期收敛（案例盈利轮 R3「值守」）。
 *
 * 人工输入节点的挂起有应答窗（`HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS`，缺省
 * 24h），但过期此前只有两个收敛点：有人来应答时（answer 端点自愈）与网关
 * 重启时（boot sweep）。长活的网关上，一个没人来应答的挂起 run 会**永远**
 * 停在「待输入」——对无人值守的交付来说，这是一次静默的漏交付：既不算
 * 失败，也没有任何人会知道。
 *
 * 本模块补上运行期的第三个收敛点：每分钟扫一次到期的挂起 run，逐个
 * 收敛为 failed（`convergeExpiredAwaitingRun`，与另两个收敛点同一实现）
 * → 发完成通知（运行页 / 桌面通知翻红）→ 发站外事件（配置了出口时）。
 *
 * 定时器 unref，不阻止进程退出；停机时 stop()。单网关进程假设（本机模式）。
 */
import { runQuery } from '@dagents/db'
import { createLogger } from '@dagents/shared'
import { convergeExpiredAwaitingRun } from '../repositories/run-checkpoints.repo.js'
import { notifyRunFinished } from './run-notify.js'
import { emitRunEvent } from './run-events-webhook.js'

const log = createLogger({ svc: 'gateway:awaiting-reaper' })

const DEFAULT_REAP_INTERVAL_MS = 60_000
const BATCH_LIMIT = 50

/** 扫描间隔（`DAGENTS_AWAITING_REAP_INTERVAL_MS`，下限 5s）。 */
export function awaitingReapIntervalMs(): number {
  const raw = Number(process.env.DAGENTS_AWAITING_REAP_INTERVAL_MS)
  return Number.isFinite(raw) && raw >= 5_000 ? Math.trunc(raw) : DEFAULT_REAP_INTERVAL_MS
}

/** 应答窗已过、仍停在待输入的 run（与 boot sweep 的判定同款 SQL 条件）。 */
export async function listExpiredAwaitingRuns(): Promise<
  Array<{ runId: string; flowId: string | null }>
> {
  const { records } = await runQuery<{ runId: string; flowId: string | null }>(
    `SELECT r.id AS "runId", r.pipeline_id AS "flowId"
       FROM runs r
       JOIN run_checkpoints c ON c.run_id = r.id
      WHERE r.status = 'awaiting_input'
        AND c.status = 'awaiting_input'
        AND (c.awaiting->>'deadlineAt')::timestamptz < NOW()
      ORDER BY (c.awaiting->>'deadlineAt')::timestamptz ASC
      LIMIT ${BATCH_LIMIT}`,
  )
  return records
}

/**
 * 扫一轮：到期的挂起 run 逐个收敛 + 通知。返回本轮收敛的 runId。
 * 单个 run 的失败不拖累其余（每步独立容错）。
 */
export async function reapExpiredAwaitingRuns(): Promise<string[]> {
  const expired = await listExpiredAwaitingRuns()
  const converged: string[] = []
  for (const { runId, flowId } of expired) {
    try {
      await convergeExpiredAwaitingRun(runId)
      notifyRunFinished({ runId, ...(flowId ? { flowId } : {}), status: 'failed' })
      emitRunEvent(runId, 'run.finished')
      converged.push(runId)
      log.warn('awaiting window expired — run converged to failed', { runId, flowId })
    } catch (err) {
      log.warn('converge expired awaiting run failed', { runId, error: String(err) })
    }
  }
  return converged
}

/** 进程内 ticker：启动即扫一次，之后每 intervalMs 一次。 */
export function startAwaitingReaper(
  reap: () => Promise<string[]> = reapExpiredAwaitingRuns,
  intervalMs = awaitingReapIntervalMs(),
): () => void {
  let running = false
  const runOnce = (): void => {
    if (running) return
    running = true
    reap()
      .catch((err) => log.error('awaiting reaper crashed', { error: String(err) }))
      .finally(() => {
        running = false
      })
  }
  runOnce()
  const timer = setInterval(runOnce, intervalMs)
  timer.unref?.()
  return () => clearInterval(timer)
}
