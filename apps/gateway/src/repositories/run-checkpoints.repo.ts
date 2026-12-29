import { runQuery } from '@dagents/db'
import type { RunCheckpointStatus, CheckpointAwaiting } from '@dagents/db'

/**
 * run_checkpoints 表访问（断点续跑 §6.1）。热路径 raw SQL 约定同其余 repo。
 */

export interface CheckpointRow {
  run_id: string
  flow_id: string
  status: RunCheckpointStatus
  topo_hash: string
  snapshot: Record<string, unknown>
  awaiting: CheckpointAwaiting | null
  updated_at: Date
}

/** 幂等 upsert：续跑执行期间反复回调（波次/迭代粒度）都落到同一行。
 * 状态机：terminal 单向门（写入后不变）；其余状态自由迁移。写入经
 * makeCheckpointHook 的串行链保序，迟到的波次快照不会越过链尾终态。 */
export async function upsertCheckpoint(row: {
  runId: string
  flowId: string
  status: RunCheckpointStatus
  topoHash: string
  snapshot: Record<string, unknown>
  awaiting?: CheckpointAwaiting | null
}): Promise<void> {
  await runQuery(
    `INSERT INTO run_checkpoints (run_id, flow_id, status, topo_hash, snapshot, awaiting, updated_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, NOW())
     ON CONFLICT (run_id) DO UPDATE SET
       -- 终态是单向门：terminal 一旦写入不再变；其余状态间自由迁移
       --（running→awaiting_input→running→terminal/resumable 都合法——
       -- 应答回流续跑期间波次快照要能把 awaiting 翻回 running）。
       status = CASE WHEN run_checkpoints.status = 'terminal' THEN run_checkpoints.status
                     ELSE EXCLUDED.status END,
       topo_hash = EXCLUDED.topo_hash,
       snapshot = CASE WHEN run_checkpoints.status = 'terminal' THEN run_checkpoints.snapshot
                       ELSE EXCLUDED.snapshot END,
       awaiting = EXCLUDED.awaiting,
       updated_at = NOW()`,
    [
      row.runId,
      row.flowId,
      row.status,
      row.topoHash,
      JSON.stringify(row.snapshot),
      row.awaiting ? JSON.stringify(row.awaiting) : null,
    ],
  )
}

export async function getCheckpoint(runId: string): Promise<CheckpointRow | null> {
  const { records } = await runQuery<CheckpointRow>(
    `SELECT run_id, flow_id, status, topo_hash, snapshot, awaiting, updated_at
       FROM run_checkpoints WHERE run_id = $1::uuid`,
    [runId],
  )
  return records[0] ?? null
}

export async function updateCheckpointStatus(
  runId: string,
  status: RunCheckpointStatus,
  awaiting?: CheckpointAwaiting | null,
): Promise<void> {
  await runQuery(
    `UPDATE run_checkpoints
        SET status = $2, updated_at = NOW(),
            awaiting = COALESCE($3::jsonb, awaiting)
      WHERE run_id = $1::uuid`,
    [runId, status, awaiting ? JSON.stringify(awaiting) : null],
  )
}

/**
 * HumanInput 挂起的应答窗毫秒数（唯一的挂起轨：状态在 DB 的 checkpoint 轨，
 * 直跑与续跑/应答回流同源）。缺省 24h——人工验收本就该给人充分时间；
 * 过期由 answer 端点自愈收敛为 failed + boot sweep 兜底。坏值/非正数回退
 * 缺省（deadline 为 NaN 会让 answer 永不过期）。
 */
export function checkpointAwaitingWindowMs(): number {
  const raw = Number(process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS ?? 86_400_000)
  return Number.isFinite(raw) && raw > 0 ? raw : 86_400_000
}

/** 应答窗的人读时长（超时原因文案用）：整小时按小时，不足一小时按分钟。 */
function describeAwaitingWindow(): string {
  const ms = checkpointAwaitingWindowMs()
  return ms % 3_600_000 === 0
    ? `${ms / 3_600_000} 小时`
    : `${Math.max(1, Math.round(ms / 60_000))} 分钟`
}

/**
 * 运行期自愈：应答窗超时的挂起 run 收敛为 failed + checkpoint terminal
 * （boot sweep 的运行期兄弟——此前只有网关重启才收敛，长活网关会让用户
 * 无限期卡在「待输入」死胡同：应答 409、resume 又拒绝 awaiting 状态）。
 * 幂等（WHERE 带旧状态），收敛后面板轮询到 failed 终态即翻红。
 */
export async function convergeExpiredAwaitingRun(runId: string): Promise<void> {
  await runQuery(
    `UPDATE runs SET status = 'failed', finished_at = NOW()
      WHERE id = $1::uuid AND status = 'awaiting_input'`,
    [runId],
  )
  await runQuery(
    `UPDATE run_checkpoints SET status = 'terminal', updated_at = NOW()
      WHERE run_id = $1::uuid AND status = 'awaiting_input'`,
    [runId],
  )
  // 失败原因落到挂起节点的 span（运行页「错误」列 / 结果面板 / 站外事件的
  // 数据源）——否则界面上只有一个没有任何解释的「失败」。只改非终态 span。
  await runQuery(
    `UPDATE run_node_spans s
        SET status = 'failed',
            finished_at = COALESCE(finished_at, NOW()),
            error = $2
       FROM run_checkpoints c
      WHERE c.run_id = s.run_id
        AND s.run_id = $1::uuid
        AND s.node_id = COALESCE(c.awaiting->>'nodeId', '')
        AND s.status IN ('running', 'paused', 'stopped')`,
    [runId, `应答窗口超时：等待人工输入超过 ${describeAwaitingWindow()}，运行已收敛为失败`],
  ).catch(() => {
    // 标注失败不影响收敛本身（上面的状态已落库）
  })
}

/**
 * 悬空的挂起运行由用户显式收尾（cancel 路由在「本进程没有句柄」时调用，
 * 2026-12-28）：runs → stopped + stop_reason='user'（是用户的决定，不是失败、
 * 也不是「中断」）；awaiting checkpoint → resumable（「续跑」入口照常出现，
 * 续跑会从断点重新走到人工输入节点再问一次）；挂起节点的 span → stopped。
 * 只动库里仍是 awaiting_input 的行（返回 false = 状态已经变了，调用方如实回 409）。
 */
export async function stopDetachedAwaitingRun(runId: string): Promise<boolean> {
  const { affected } = await runQuery(
    `UPDATE runs
        SET status = 'stopped', stop_reason = 'user', finished_at = NOW()
      WHERE id = $1::uuid AND status = 'awaiting_input'`,
    [runId],
  )
  if (!affected) return false
  await runQuery(
    `UPDATE run_checkpoints SET status = 'resumable', updated_at = NOW()
      WHERE run_id = $1::uuid AND status = 'awaiting_input'`,
    [runId],
  )
  await runQuery(
    `UPDATE run_node_spans s
        SET status = 'stopped',
            finished_at = COALESCE(finished_at, NOW()),
            error = COALESCE(error, '用户取消了这次等待（挂起等输入时取消）')
       FROM run_checkpoints c
      WHERE c.run_id = s.run_id
        AND s.run_id = $1::uuid
        AND s.node_id = COALESCE(c.awaiting->>'nodeId', '')
        AND s.status IN ('running', 'paused', 'stopped')`,
    [runId],
  ).catch(() => {
    // 标注不影响收敛本身（上面的状态已落库）
  })
  return true
}
