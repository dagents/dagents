/**
 * 案例账本（案例盈利轮 R5）——打真库 dagents_gw_test，自插自清：
 *   1. 口径：成品 = completed；成品率 = 成品 ÷ 已结束运行（在途不计分母）；
 *      总花销 = 已结束运行的账单之和（失败照算）；试运行整体排除；
 *   2. 未计价的运行点名——此时总花销是下限，priced=false；
 *   3. 两个读面同一把尺子：POST /runs/summary（卡片面）与
 *      GET /workflows/:id/analytics（流程分析）的 economics 逐项相等。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import {
  deriveFlowEconomics,
  emptyFlowEconomics,
  getFlowEconomics,
} from '../repositories/flow-economics.repo.js'

const flowA = randomUUID()
const flowB = randomUUID()
const flowC = randomUUID()
const runIds: string[] = []

async function insertRun(
  flowId: string,
  status: string,
  opts: { source?: string; durationMs?: number | null } = {},
): Promise<string> {
  const id = randomUUID()
  runIds.push(id)
  await runQuery(
    `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, duration_ms, cost, source)
     VALUES ($1::uuid, $2, $3, $4, '{}'::jsonb, NULL, NOW(), $5, 0, $6)`,
    [
      id,
      `econ-${status}`,
      flowId,
      status,
      opts.durationMs === undefined ? 10 : opts.durationMs,
      opts.source ?? 'canvas',
    ],
  )
  return id
}

async function bill(runId: string, flowId: string, cost: number | null): Promise<void> {
  await runQuery(
    `INSERT INTO usage_events (id, source, run_id, flow_id, model, usage, cost, priced)
     VALUES ($1::uuid, 'workflow_run', $2::uuid, $3, 'claude-opus-5',
             '{"inputTokens":100,"outputTokens":20}'::jsonb, $4, $5)`,
    [randomUUID(), runId, flowId, cost, cost != null],
  )
}

const json = async (res: Response) => (await res.json()) as Record<string, any>

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  for (const id of [flowA, flowB, flowC]) {
    await runQuery(
      `INSERT INTO flows (id, name, description, flow_data, status)
       VALUES ($1::uuid, 'gw-flow-economics', '', '{"nodes":[],"edges":[]}'::jsonb, 'draft')`,
      [id],
    )
  }
  // A：两份成品 + 一次失败 + 一次未计价的成品；另有在途与试运行各一（都不计）
  await bill(await insertRun(flowA, 'completed', { durationMs: 1000 }), flowA, 0.3)
  await bill(await insertRun(flowA, 'completed', { durationMs: 3000 }), flowA, 0.2)
  await bill(await insertRun(flowA, 'failed', { durationMs: 2000 }), flowA, 0.15)
  await bill(await insertRun(flowA, 'completed', { durationMs: null }), flowA, null)
  await bill(await insertRun(flowA, 'running', { durationMs: null }), flowA, 5)
  await bill(await insertRun(flowA, 'completed', { source: 'trial' }), flowA, 9)
  // B：没有任何运行；C：只有一次在途
  await insertRun(flowC, 'awaiting_input')
})

afterAll(async () => {
  if (runIds.length)
    await runQuery(`DELETE FROM usage_events WHERE run_id = ANY($1::uuid[])`, [runIds]).catch(
      () => {},
    )
  if (runIds.length)
    await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [runIds]).catch(() => {})
  for (const id of [flowA, flowB, flowC]) {
    await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [id]).catch(() => {})
  }
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('deriveFlowEconomics（纯函数）', () => {
  it('没有已结束运行：成品率 null、花销 0、单位成本 null、priced=true', () => {
    expect(
      deriveFlowEconomics({
        settled: '0',
        active: 2,
        completed: '0',
        cost: null,
        wasted_cost: null,
        unpriced_runs: '0',
        avg_duration_ms: null,
      }),
    ).toEqual({ ...emptyFlowEconomics(), active: 2 })
  })

  it('全是失败：单位成本 null（没有成品就不是 0 成本），浪费 = 全部花销', () => {
    const e = deriveFlowEconomics({
      settled: 3,
      active: 0,
      completed: 0,
      cost: 0.9,
      wasted_cost: 0.9,
      unpriced_runs: 0,
      avg_duration_ms: null,
    })
    expect(e).toMatchObject({
      yieldRate: 0,
      costPerDeliverable: null,
      wastedCost: 0.9,
      wastedShare: 1,
      avgDurationMs: null,
      priced: true,
    })
  })

  it('pg 的数值字符串照样吃；花销为 0 时浪费占比是 0 而不是 NaN', () => {
    const e = deriveFlowEconomics({
      settled: '2',
      active: '0',
      completed: '2',
      cost: '0',
      wasted_cost: '0',
      unpriced_runs: '0',
      avg_duration_ms: '12.4',
    })
    expect(e).toMatchObject({
      settled: 2,
      yieldRate: 1,
      cost: 0,
      costPerDeliverable: 0,
      wastedShare: 0,
      avgDurationMs: 12,
    })
  })
})

describe('getFlowEconomics（真库）', () => {
  it('成品率 / 总花销 / 单位成品成本 / 浪费按口径聚合；在途与试运行不计', async () => {
    const map = await getFlowEconomics([flowA])
    expect(map.get(flowA)).toEqual({
      settled: 4,
      active: 1,
      completed: 3,
      yieldRate: 0.75,
      cost: 0.65,
      costPerDeliverable: 0.216667,
      wastedCost: 0.15,
      wastedShare: 0.15 / 0.65,
      avgDurationMs: 2000,
      unpricedRuns: 1,
      priced: false,
    })
  })

  it('批量：一条查询量完多个流程；没有运行的流程不在结果里，只有在途的 settled=0', async () => {
    const map = await getFlowEconomics([flowA, flowB, flowC])
    expect([...map.keys()].sort()).toEqual([flowA, flowC].sort())
    expect(map.get(flowB)).toBeUndefined()
    expect(map.get(flowC)).toMatchObject({ settled: 0, active: 1, yieldRate: null, priced: true })
    // 与单查逐项相等（同一把尺子）
    expect(map.get(flowA)).toEqual((await getFlowEconomics([flowA])).get(flowA))
  })

  it('空入参不查库', async () => {
    expect((await getFlowEconomics([])).size).toBe(0)
  })
})

describe('两个读面同一把尺子', () => {
  it('POST /runs/summary：卡片面带 economics；没有运行的流程不带', async () => {
    const res = await app.request('/api/v1/runs/summary', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ flowIds: [flowA, flowB, flowC] }),
    })
    expect(res.status).toBe(200)
    const summaries = (await json(res)).data.summaries as Array<Record<string, any>>
    const byId = new Map(summaries.map((s) => [s.flowId, s]))
    const expected = (await getFlowEconomics([flowA])).get(flowA)
    expect(byId.get(flowA)!.economics).toEqual(expected)
    expect(byId.get(flowB)).not.toHaveProperty('economics')
    expect(byId.get(flowC)!.economics).toMatchObject({ settled: 0, active: 1 })
  })

  it('GET /workflows/:id/analytics：economics 与卡片面逐项相等；没有运行给空账本', async () => {
    const a = await json(await app.request(`/api/v1/workflows/${flowA}/analytics`))
    const summary = await json(
      await app.request('/api/v1/runs/summary', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ flowIds: [flowA] }),
      }),
    )
    expect(a.data.economics).toEqual(summary.data.summaries[0].economics)
    const b = await json(await app.request(`/api/v1/workflows/${flowB}/analytics`))
    expect(b.data.economics).toEqual(emptyFlowEconomics())
  })
})
