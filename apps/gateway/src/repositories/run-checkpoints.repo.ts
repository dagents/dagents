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

/** boot sweep 用：超时的挂起 checkpoint（deadline 已过仍未应答）。 */
export async function listExpiredAwaiting(): Promise<Array<{ run_id: string; flow_id: string }>> {
  const { records } = await runQuery<{ run_id: string; flow_id: string }>(
    `SELECT run_id, flow_id FROM run_checkpoints
      WHERE status = 'awaiting_input'
        AND (awaiting->>'deadlineAt')::timestamptz < NOW()`,
  )
  return records
}

/**
 * 持久挂起轨（画布/answer）的应答窗毫秒数。缺省 24h——与聊天内存轨的
 * HUMAN_INPUT_TIMEOUT_MS（5min，挂的是进程内 Promise，必须短）不同，
 * 持久轨状态在 DB，红线 ADR 的短超时理由不适用；人工验收本就该给人
 * 充分时间。坏值/非正数回退缺省（deadline 为 NaN 会让 answer 永不过期）。
 */
export function checkpointAwaitingWindowMs(): number {
  const raw = Number(process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS ?? 86_400_000)
  return Number.isFinite(raw) && raw > 0 ? raw : 86_400_000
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
}
