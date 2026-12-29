/**
 * 悬空的挂起运行的取消（2026-12-28，挑刺客户循环里自己撞见的）。
 *
 * 挂起等输入的运行刻意熬过网关重启（boot sweep 不动 awaiting_input——应答走
 * checkpoint 续跑），但 cancel 只认本进程句柄：重启后取消回 409「no active
 * execution」、删除回「仍在进行」，只能等 24h 应答窗超时。
 *   §1 库里 awaiting_input + 本进程没有句柄 → cancel 直接收敛 stopped(user)：
 *      checkpoint 转 resumable、挂起节点 span 标注、完成通知 + 站外事件
 *   §2 收敛后再取消 → 409（不重复通知）；之后运行可以删除
 *   §3 本进程有句柄的运行仍走原来的 abort 路径（kind 不是 detached-awaiting）
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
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

const { app } = await import('../app.js')

const flowId = randomUUID()
const runId = randomUUID()

async function seedAwaiting(): Promise<void> {
  await runQuery(
    `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, duration_ms, cost, source)
     VALUES ($1::uuid, $2, $3::uuid, 'awaiting_input', '{}'::jsonb, NULL, NOW() - '1 hour'::interval, NULL, 0.05, 'schedule')`,
    [runId, `cd-${runId.slice(0, 8)}`, flowId],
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
        deadlineAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
      }),
    ],
  )
  await runQuery(
    `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, started_at, duration_ms)
     VALUES ($1::uuid, $2::uuid, 'node_gate', '人工验收', 'humanInputAgentflow', 'paused', NOW() - '1 hour'::interval, 0)`,
    [runId, flowId],
  )
}

async function runState(): Promise<{
  status: string
  stopReason: string | null
  ckpt: string | null
  span: string | null
  spanError: string | null
}> {
  const { records } = await runQuery<{
    status: string
    stopReason: string | null
    ckpt: string | null
    span: string | null
    spanError: string | null
  }>(
    `SELECT r.status, r.stop_reason AS "stopReason",
            (SELECT c.status FROM run_checkpoints c WHERE c.run_id = r.id) AS ckpt,
            (SELECT s.status FROM run_node_spans s WHERE s.run_id = r.id AND s.node_id = 'node_gate') AS span,
            (SELECT s.error FROM run_node_spans s WHERE s.run_id = r.id AND s.node_id = 'node_gate') AS "spanError"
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
     VALUES ($1::uuid, 'gw-cancel-detached-awaiting', '', '{"nodes":[],"edges":[]}'::jsonb, 'draft')`,
    [flowId],
  )
})

afterEach(async () => {
  notify.finished.mockClear()
  events.emitted.mockClear()
})

afterAll(async () => {
  await runQuery(`DELETE FROM run_node_spans WHERE run_id = $1::uuid`, [runId])
  await runQuery(`DELETE FROM run_node_journal WHERE run_id = $1::uuid`, [runId])
  await runQuery(`DELETE FROM run_checkpoints WHERE run_id = $1::uuid`, [runId])
  await runQuery(`DELETE FROM runs WHERE id = $1::uuid`, [runId])
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [flowId])
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('POST /api/v1/workflows/runs/:runId/cancel — 悬空的挂起运行', () => {
  it('§1 库里 awaiting_input、本进程没有句柄 → stopped(user) + checkpoint resumable + 通知', async () => {
    await seedAwaiting()
    const res = await app.request(`/api/v1/workflows/runs/${runId}/cancel`, { method: 'POST' })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      success: boolean
      data: { status: string; kind: string; settled: boolean }
    }
    expect(body).toMatchObject({
      success: true,
      data: { status: 'cancelled', kind: 'detached-awaiting', settled: true },
    })
    const state = await runState()
    expect(state.status).toBe('stopped')
    expect(state.stopReason).toBe('user')
    expect(state.ckpt).toBe('resumable')
    expect(state.span).toBe('stopped')
    expect(state.spanError).toContain('取消')
    expect(notify.finished).toHaveBeenCalledWith({ runId, flowId, status: 'stopped' })
    expect(events.emitted).toHaveBeenCalledWith(runId, 'run.finished')
    // 「谁停了这次运行」进审计（挑刺客户第 4 轮：人为停下无人值守的运行是安全事件）
    const audit = await runQuery<{ action: string; target_type: string; detail: Record<string, unknown> }>(
      `SELECT action, target_type, detail FROM audit_log WHERE target_id = $1 AND action = 'run.cancel'`,
      [runId],
    )
    expect(audit.records).toHaveLength(1)
    expect(audit.records[0]).toMatchObject({ target_type: 'run', detail: { kind: 'detached-awaiting' } })
    await runQuery(`DELETE FROM audit_log WHERE target_id = $1 AND action = 'run.cancel'`, [runId])
  })

  it('§2 收敛后再取消 → 409 且不重复通知；之后可以删除', async () => {
    const res = await app.request(`/api/v1/workflows/runs/${runId}/cancel`, { method: 'POST' })
    expect(res.status).toBe(409)
    expect(notify.finished).not.toHaveBeenCalled()
    const del = await app.request(`/api/v1/runs/${runId}`, { method: 'DELETE' })
    expect(del.status).toBe(200)
    expect((await runState())?.status).toBeUndefined()
  })

  it('§4 流程已删的挂起孤儿：孤儿计数收得到、清除端点删得掉（此前 24h 内三路全堵）', async () => {
    const orphan = randomUUID()
    const ghostFlow = randomUUID()
    await runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, duration_ms, cost, source)
       VALUES ($1::uuid, $2, $3::uuid, 'awaiting_input', '{}'::jsonb, NULL, NOW() - '1 hour'::interval, NULL, 0, 'webhook')`,
      [orphan, `cd-orphan-${orphan.slice(0, 8)}`, ghostFlow],
    )
    try {
      const count = (await (await app.request('/api/v1/runs/orphans/count')).json()) as {
        data: { count: number }
      }
      expect(count.data.count).toBeGreaterThanOrEqual(1)
      const del = await app.request('/api/v1/runs/orphans', { method: 'DELETE' })
      expect(del.status).toBe(200)
      const left = await runQuery(`SELECT id FROM runs WHERE id = $1::uuid`, [orphan])
      expect(left.records).toHaveLength(0)
    } finally {
      await runQuery(`DELETE FROM runs WHERE id = $1::uuid`, [orphan])
    }
  })

  it('§3 不存在的 run 照旧 409；坏 id 400', async () => {
    const ghost = await app.request(`/api/v1/workflows/runs/${randomUUID()}/cancel`, {
      method: 'POST',
    })
    expect(ghost.status).toBe(409)
    const bad = await app.request('/api/v1/workflows/runs/not-a-uuid/cancel', { method: 'POST' })
    expect(bad.status).toBe(400)
    expect(notify.finished).not.toHaveBeenCalled()
  })
})
