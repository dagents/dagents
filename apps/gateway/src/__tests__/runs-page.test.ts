/**
 * 全局运行页的数据面（2026-11 后台工作流）：GET /api/v1/runs 的多状态过滤 /
 * 来源词表（schedule · webhook）/ 分页 / 中止原因透出，以及 GET /stats 水位。
 *
 * 打真库 dagents_gw_test（globalSetup 供给），自插自清。此前路由把 status 白名单
 * 写死成四值（partial_success / budget_exceeded / stopped / awaiting_input 被
 * 静默丢弃成不过滤）——本套把九态钉住。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'

interface RunItem {
  runId: string
  flowId: string | null
  status: string
  source: string
  stopReason: string | null
  hasResumableCheckpoint: boolean | null
}
interface ListBody {
  success: boolean
  data: RunItem[]
  offset: number
  hasMore: boolean
}

const flowId = randomUUID()
const seeds: Array<{
  id: string
  status: string
  source: string
  stopReason?: string
  ago: number
}> = [
  { id: randomUUID(), status: 'completed', source: 'schedule', ago: 5 },
  { id: randomUUID(), status: 'running', source: 'canvas', ago: 4 },
  { id: randomUUID(), status: 'awaiting_input', source: 'webhook', ago: 3 },
  { id: randomUUID(), status: 'partial_success', source: 'canvas', ago: 2 },
  { id: randomUUID(), status: 'stopped', source: 'canvas', stopReason: 'user', ago: 1 },
]
const newestFirst = seeds.map((s) => s.id).reverse()

const list = async (query: string): Promise<ListBody> =>
  (await (await app.request(`/api/v1/runs?flowId=${flowId}&${query}`)).json()) as ListBody

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await runQuery(
    `INSERT INTO flows (id, name, description, flow_data, status)
     VALUES ($1::uuid, 'gw-runs-page', '', '{"nodes":[],"edges":[]}'::jsonb, 'draft')`,
    [flowId],
  )
  for (const s of seeds) {
    await runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                         duration_ms, cost, source, stop_reason, created_at)
       VALUES ($1::uuid, $2, $3, $4, '{}'::jsonb, NULL, NOW(), 10, 0, $5, $6, NOW() - ($7 || ' seconds')::interval)`,
      [s.id, s.id, flowId, s.status, s.source, s.stopReason ?? null, String(s.ago)],
    )
  }
})

afterAll(async () => {
  await runQuery(`DELETE FROM run_checkpoints WHERE run_id = ANY($1::uuid[])`, [
    seeds.map((s) => s.id),
  ])
  await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [seeds.map((s) => s.id)])
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [flowId])
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('GET /api/v1/runs — 运行页数据面', () => {
  it('无过滤：该流程全部 run，最新在前', async () => {
    const body = await list('limit=50')
    expect(body.data.map((r) => r.runId)).toEqual(newestFirst)
    expect(body.offset).toBe(0)
    expect(body.hasMore).toBe(false)
  })

  it('多状态过滤（逗号分隔）——运行中与待输入一组', async () => {
    const body = await list('status=running,awaiting_input')
    expect(body.data.map((r) => r.runId)).toEqual([seeds[2]!.id, seeds[1]!.id])
  })

  it('九态词表内的任一状态都可过滤（此前四值白名单之外的四个被静默丢弃成不过滤）', async () => {
    for (const [status, seed] of [
      ['partial_success', seeds[3]!],
      ['stopped', seeds[4]!],
      ['awaiting_input', seeds[2]!],
      ['running', seeds[1]!],
    ] as const) {
      const body = await list(`status=${status}`)
      expect(
        body.data.map((r) => r.runId),
        status,
      ).toEqual([seed.id])
    }
  })

  it('词表外的状态值被忽略（不过滤），而不是 500', async () => {
    const body = await list('status=bogus')
    expect(body.data).toHaveLength(seeds.length)
  })

  it('来源过滤：schedule / webhook 两个无人值守来源可单独查', async () => {
    expect((await list('source=webhook')).data.map((r) => r.runId)).toEqual([seeds[2]!.id])
    expect((await list('source=schedule')).data.map((r) => r.runId)).toEqual([seeds[0]!.id])
    const webhook = (await list('source=webhook')).data[0]!
    expect(webhook.source).toBe('webhook')
    expect(webhook.flowId).toBe(flowId)
  })

  it('分页：limit + offset + hasMore', async () => {
    const p1 = await list('limit=2')
    expect(p1.data.map((r) => r.runId)).toEqual(newestFirst.slice(0, 2))
    expect(p1.hasMore).toBe(true)

    const p2 = await list('limit=2&offset=2')
    expect(p2.data.map((r) => r.runId)).toEqual(newestFirst.slice(2, 4))
    expect(p2.offset).toBe(2)
    expect(p2.hasMore).toBe(true)

    const p3 = await list('limit=2&offset=4')
    expect(p3.data.map((r) => r.runId)).toEqual(newestFirst.slice(4))
    expect(p3.hasMore).toBe(false)
  })

  it('透出中止/失败原因（stopReason）——运行页据此区分用户取消与网关重启中断', async () => {
    const stopped = (await list('status=stopped')).data[0]!
    expect(stopped.stopReason).toBe('user')
    const completed = (await list('status=completed')).data[0]!
    expect(completed.stopReason).toBeNull()
  })

  it('透出 hasResumableCheckpoint——控制台不再逐行探 GET /checkpoint（没有的行回 404）', async () => {
    const stopped = seeds.find((s) => s.status === 'stopped')!
    await runQuery(
      `INSERT INTO run_checkpoints (run_id, flow_id, status, topo_hash, snapshot, updated_at)
       VALUES ($1::uuid, $2::uuid, 'resumable', 'h', '{}'::jsonb, NOW())`,
      [stopped.id, flowId],
    )
    try {
      const rows = (await list('')).data
      expect(rows.find((r) => r.runId === stopped.id)!.hasResumableCheckpoint).toBe(true)
      // 其余行没有 checkpoint：false（不是 null——null 只出现在旧网关的响应里）
      for (const r of rows.filter((x) => x.runId !== stopped.id)) {
        expect(r.hasResumableCheckpoint).toBe(false)
      }
      // 单行读取（运行现场页）同一列
      const one = await app.request(`/api/v1/runs/${stopped.id}`)
      expect(one.status).toBe(200)
      const body = (await one.json()) as { data: RunItem }
      expect(body.data.hasResumableCheckpoint).toBe(true)
    } finally {
      await runQuery(`DELETE FROM run_checkpoints WHERE run_id = $1::uuid`, [stopped.id])
    }
  })
})

describe('GET /api/v1/runs/stats — 角标水位', () => {
  it('返回四档非负整数（进行中 / 待输入 / 已完成 / 失败），且计入本套种的运行中 / 待输入行', async () => {
    const res = await app.request('/api/v1/runs/stats')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      success: boolean
      data: { active: number; awaiting: number; completed: number; failed: number }
    }
    expect(body.success).toBe(true)
    for (const key of ['active', 'awaiting', 'completed', 'failed'] as const) {
      expect(Number.isInteger(body.data[key]), key).toBe(true)
      expect(body.data[key], key).toBeGreaterThanOrEqual(0)
    }
    expect(body.data.active).toBeGreaterThanOrEqual(1)
    expect(body.data.awaiting).toBeGreaterThanOrEqual(1)
  })

  it('四档把正式历史的词表分干净（和 = 非试运行总数），「失败」档含 partial_success / budget_exceeded（挑刺客户第 5 轮）', async () => {
    const stats = async (): Promise<{
      active: number
      awaiting: number
      completed: number
      failed: number
    }> =>
      (
        (await (await app.request('/api/v1/runs/stats')).json()) as {
          data: { active: number; awaiting: number; completed: number; failed: number }
        }
      ).data
    const totalNonTrial = async (): Promise<number> =>
      Number(
        (
          await runQuery<{ n: string }>(
            `SELECT COUNT(*)::text AS n FROM runs r WHERE r.source IS DISTINCT FROM 'trial' OR r.source IS NULL`,
          )
        ).records[0]?.n ?? '0',
      )
    // 共享测试库有并发写入：四档之和落在「调用前总数」与「调用后总数」之间（闭区间）
    const before = await totalNonTrial()
    const s1 = await stats()
    const after = await totalNonTrial()
    const sum = s1.active + s1.awaiting + s1.completed + s1.failed
    expect(sum).toBeGreaterThanOrEqual(before)
    expect(sum).toBeLessThanOrEqual(after)

    const probeFlow = randomUUID()
    await runQuery(
      `INSERT INTO flows (id, name, flow_data, status) VALUES ($1::uuid, 'stats-probe', '{}'::jsonb, 'draft')`,
      [probeFlow],
    )
    const runIds: string[] = []
    try {
      for (const status of ['partial_success', 'budget_exceeded', 'completed']) {
        const runId = randomUUID()
        await runQuery(
          `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                             duration_ms, cost, source, stop_reason, created_at)
           VALUES ($1::uuid, $2, $3::uuid, $4, '{}'::jsonb, NULL, NOW(), 10, 0, 'canvas', NULL, NOW())`,
          [runId, runId, probeFlow, status],
        )
        runIds.push(runId)
      }
      const s2 = await stats()
      // 未达成的终态进「失败」，completed 进「已完成」（并发只会让增量偏大，不会偏小）
      expect(s2.failed - s1.failed).toBeGreaterThanOrEqual(2)
      expect(s2.completed - s1.completed).toBeGreaterThanOrEqual(1)
    } finally {
      await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [runIds])
      await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [probeFlow])
    }
  })
})
