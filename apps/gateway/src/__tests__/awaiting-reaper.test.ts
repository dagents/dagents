/**
 * 应答窗超时的运行期收敛（案例盈利轮 R3）：挂起超过 HUMAN_INPUT_CHECKPOINT_
 * TIMEOUT_MS 仍无人应答的 run → failed + 首个挂起节点 span 标注超时原因 +
 * 完成通知 + 站外事件。此前只有「有人来应答」与「网关重启」两个收敛点，
 * 长活网关上无人应答的挂起会永远停在「待输入」——无人值守交付的一次静默漏发。
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { assertTestDatabase } from '../test-support/gw-test-db.js'

const notify = vi.hoisted(() => ({ finished: vi.fn() }))
const events = vi.hoisted(() => ({ emitted: vi.fn() }))

vi.mock('../lib/run-notify.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/run-notify.js')>()
  return { ...actual, notifyRunFinished: notify.finished }
})
vi.mock('../lib/run-events-webhook.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/run-events-webhook.js')>()
  return { ...actual, emitRunEvent: events.emitted }
})

const { listExpiredAwaitingRuns, reapExpiredAwaitingRuns, startAwaitingReaper } =
  await import('../lib/awaiting-reaper.js')

const flowId = randomUUID()
const expiredRunId = randomUUID()
const freshRunId = randomUUID()
const runs = [expiredRunId, freshRunId]

async function seedAwaiting(runId: string, deadlineOffsetMs: number): Promise<void> {
  await runQuery(
    `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, duration_ms, cost, source)
     VALUES ($1::uuid, $2, $3::uuid, 'awaiting_input', '{}'::jsonb, NULL, NOW() - '2 days'::interval, NULL, 0.05, 'schedule')`,
    [runId, `ar-${runId.slice(0, 8)}`, flowId],
  )
  await runQuery(
    `INSERT INTO run_checkpoints (run_id, flow_id, status, topo_hash, snapshot, awaiting)
     VALUES ($1::uuid, $2::uuid, 'awaiting_input', 'topo', '{}'::jsonb, $3::jsonb)`,
    [
      runId,
      flowId,
      JSON.stringify({
        nodeId: 'node_gate',
        prompt: '终稿是否达到验收标准？',
        inputType: 'text',
        options: [],
        deadlineAt: new Date(Date.now() + deadlineOffsetMs).toISOString(),
      }),
    ],
  )
  await runQuery(
    `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, started_at, duration_ms)
     VALUES ($1::uuid, $2::uuid, 'node_gate', '人工验收', 'humanInputAgentflow', 'paused', NOW() - '2 days'::interval, 0)`,
    [runId, flowId],
  )
}

async function runState(
  runId: string,
): Promise<{ status: string; ckpt: string; span: string | null; error: string | null }> {
  const { records } = await runQuery<{
    status: string
    ckpt: string
    span: string | null
    error: string | null
  }>(
    `SELECT r.status,
            (SELECT c.status FROM run_checkpoints c WHERE c.run_id = r.id) AS ckpt,
            (SELECT s.status FROM run_node_spans s WHERE s.run_id = r.id AND s.node_id = 'node_gate') AS span,
            (SELECT s.error FROM run_node_spans s WHERE s.run_id = r.id AND s.node_id = 'node_gate') AS error
       FROM runs r WHERE r.id = $1::uuid`,
    [runId],
  )
  return records[0]!
}

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await runQuery(
    `INSERT INTO flows (id, name, description, flow_data, status)
     VALUES ($1::uuid, 'gw-awaiting-reaper', '', '{"nodes":[],"edges":[]}'::jsonb, 'draft')`,
    [flowId],
  )
  await seedAwaiting(expiredRunId, -60_000) // 应答窗已过 1 分钟
  await seedAwaiting(freshRunId, 3_600_000) // 还有 1 小时
})

afterAll(async () => {
  await runQuery(`DELETE FROM run_node_spans WHERE run_id = ANY($1::uuid[])`, [runs]).catch(
    () => {},
  )
  await runQuery(`DELETE FROM run_checkpoints WHERE run_id = ANY($1::uuid[])`, [runs]).catch(
    () => {},
  )
  await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [runs]).catch(() => {})
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [flowId]).catch(() => {})
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('reapExpiredAwaitingRuns', () => {
  it('到期的挂起 run：收敛为 failed + checkpoint terminal + 挂起节点 span 标注超时原因', async () => {
    const converged = await reapExpiredAwaitingRuns()
    expect(converged).toEqual([expiredRunId])

    const state = await runState(expiredRunId)
    expect(state.status).toBe('failed')
    expect(state.ckpt).toBe('terminal')
    expect(state.span).toBe('failed')
    expect(state.error).toContain('应答窗口超时')
  })

  it('发完成通知（failed）与站外事件（run.finished）', () => {
    expect(notify.finished).toHaveBeenCalledWith({ runId: expiredRunId, flowId, status: 'failed' })
    expect(events.emitted).toHaveBeenCalledWith(expiredRunId, 'run.finished')
  })

  it('没到期的挂起 run 不动；已收敛的不重复处理（幂等）', async () => {
    expect(await runState(freshRunId)).toMatchObject({
      status: 'awaiting_input',
      ckpt: 'awaiting_input',
      span: 'paused',
    })
    notify.finished.mockClear()
    expect(await reapExpiredAwaitingRuns()).toEqual([])
    expect(notify.finished).not.toHaveBeenCalled()
    expect(await listExpiredAwaitingRuns()).not.toContainEqual(
      expect.objectContaining({ runId: expiredRunId }),
    )
  })
})

describe('startAwaitingReaper', () => {
  it('启动即扫一次，之后按间隔；stop 后不再扫', async () => {
    vi.useFakeTimers()
    try {
      const reap = vi.fn(async () => [])
      const stop = startAwaitingReaper(reap, 5_000)
      expect(reap).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(reap).toHaveBeenCalledTimes(4)
      stop()
      await vi.advanceTimersByTimeAsync(15_000)
      expect(reap).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })
})
