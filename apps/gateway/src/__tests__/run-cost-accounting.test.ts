/**
 * run 成本的落账面（案例盈利轮）——打真库 dagents_gw_test，自插自清：
 *   1. GET /api/v1/runs 的行带 cost / priced / tokens（账单按 run_id 聚合）；
 *   2. runs.cost 按**执行段累加**——挂起→应答→续跑的同一个 run 各段相加，
 *      而不是后一段把前一段冲成 0（此前 upsert 是 `cost = EXCLUDED.cost`）；
 *   3. span-writer 把节点成本落 run_node_spans.cost（此前写死 NULL，轨迹
 *      视图的成本列永远是「—」）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { persistWorkflowRunRow } from '../repositories/runs.repo.js'
import { makeIncrementalSpanWriter } from '../span-writer.js'

const flowId = randomUUID()
const pricedRunId = randomUUID()
const unpricedRunId = randomUUID()
const bareRunId = randomUUID()
const spanRunId = randomUUID()
const cumulativeRunId = randomUUID()
const allRuns = [pricedRunId, unpricedRunId, bareRunId, spanRunId, cumulativeRunId]

interface RunRow {
  runId: string
  cost: number | null
  priced: boolean | null
  tokens: number | null
}

async function insertRun(id: string, name: string): Promise<void> {
  await runQuery(
    `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, duration_ms, cost, source)
     VALUES ($1::uuid, $2, $3::uuid, 'completed', '{}'::jsonb, NULL, NOW(), 10, 0, 'canvas')`,
    [id, name, flowId],
  )
}

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await runQuery(
    `INSERT INTO flows (id, name, description, flow_data, status)
     VALUES ($1::uuid, 'gw-run-cost', '', '{"nodes":[],"edges":[]}'::jsonb, 'draft')`,
    [flowId],
  )
  for (const [id, name] of [
    [pricedRunId, 'cost-priced'],
    [unpricedRunId, 'cost-unpriced'],
    [bareRunId, 'cost-bare'],
    [spanRunId, 'cost-span'],
    [cumulativeRunId, 'cost-cumulative'],
  ] as const) {
    await insertRun(id, name)
  }
  // 两个执行段各记一条（续跑/应答的记账形态）：0.0125 + 0.0075
  for (const cost of [0.0125, 0.0075]) {
    await runQuery(
      `INSERT INTO usage_events (id, source, run_id, flow_id, model, usage, cost, priced)
       VALUES ($1::uuid, 'workflow_run', $2::uuid, $3, 'claude-opus-5',
               '{"inputTokens":100,"outputTokens":20}'::jsonb, $4, true)`,
      [randomUUID(), pricedRunId, flowId, cost],
    )
  }
  await runQuery(
    `INSERT INTO usage_events (id, source, run_id, flow_id, model, usage, cost, priced)
     VALUES ($1::uuid, 'workflow_run', $2::uuid, $3, 'e2e-mock',
             '{"inputTokens":50,"outputTokens":5}'::jsonb, NULL, false)`,
    [randomUUID(), unpricedRunId, flowId],
  )
})

afterAll(async () => {
  await runQuery(`DELETE FROM usage_events WHERE run_id = ANY($1::uuid[])`, [allRuns]).catch(
    () => {},
  )
  await runQuery(`DELETE FROM run_node_spans WHERE run_id = ANY($1::uuid[])`, [allRuns]).catch(
    () => {},
  )
  await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [allRuns]).catch(() => {})
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [flowId]).catch(() => {})
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

async function listCosts(): Promise<Map<string, RunRow>> {
  const res = await app.request(`/api/v1/runs?flowId=${flowId}`)
  const body = (await res.json()) as { data: Array<Record<string, unknown>> }
  return new Map(
    body.data.map((r) => [
      r.runId as string,
      {
        runId: r.runId as string,
        cost: (r.cost as number | null) ?? null,
        priced: (r.priced as boolean | null) ?? null,
        tokens: (r.tokens as number | null) ?? null,
      },
    ]),
  )
}

describe('GET /api/v1/runs — 每行的账单', () => {
  it('已计价的 run：各执行段成本相加、priced=true、token 合计（不含缓存）', async () => {
    const row = (await listCosts()).get(pricedRunId)!
    expect(row.cost).toBeCloseTo(0.02)
    expect(row.priced).toBe(true)
    expect(row.tokens).toBe(240) // (100+20) × 2 段
  })

  it('有 token 但单价未知：priced=false（界面标「未计价」而不是 $0）', async () => {
    const row = (await listCosts()).get(unpricedRunId)!
    expect(row.priced).toBe(false)
    expect(row.tokens).toBe(55)
  })

  it('没有记账行（试运行 / 纯本地节点）：三个字段都是 null', async () => {
    const row = (await listCosts()).get(bareRunId)!
    expect(row).toMatchObject({ cost: null, priced: null, tokens: null })
  })
})

describe('persistWorkflowRunRow — runs.cost 按执行段累加', () => {
  it('同一 run 两段落库：0.0125 + 0.0075 = 0.02（后段不冲掉前段）', async () => {
    const base = {
      runId: cumulativeRunId,
      flowId,
      inputJson: '{}',
      outputJson: null,
      startedAt: new Date(),
      finishedAt: new Date(),
      durationMs: 10,
      source: 'canvas',
    }
    await persistWorkflowRunRow({ ...base, status: 'awaiting_input', cost: 0.0125 })
    await persistWorkflowRunRow({
      ...base,
      status: 'completed',
      cost: 0.0075,
      outputJson: '{"ok":true}',
    })
    const { records } = await runQuery<{ cost: string }>(
      `SELECT cost FROM runs WHERE id = $1::uuid`,
      [cumulativeRunId],
    )
    expect(Number(records[0]!.cost)).toBeCloseTo(0.02)
    const { records: status } = await runQuery<{ status: string }>(
      `SELECT status FROM runs WHERE id = $1::uuid`,
      [cumulativeRunId],
    )
    expect(status[0]!.status).toBe('completed')
  })
})

describe('span-writer — 节点成本落库', () => {
  it('onNodeEnd 把 executed.cost 写进 run_node_spans.cost；running 先行行不覆盖已有成本', async () => {
    const writer = makeIncrementalSpanWriter({
      runId: spanRunId,
      flowId,
      nodeLabelById: new Map([['n1', '调研']]),
      nodeTypeById: new Map([['n1', 'platformAgentAgentflow']]),
      log: { warn: () => {} },
    })
    const now = new Date().toISOString()
    writer.onNodeStart({ nodeId: 'n1', nodeName: '调研' })
    writer.onNodeEnd({
      nodeId: 'n1',
      nodeName: '调研',
      startedAt: now,
      endedAt: now,
      status: 'success',
      input: {},
      output: { content: 'ok' },
      tokens: { inputTokens: 100, outputTokens: 20, cost: 0.0125 },
      cost: 0.0125,
      ordinal: 0,
      resolvedModel: 'claude-opus-5',
    })
    // enqueue 是 promise 链串行——排干
    for (let i = 0; i < 20; i++) await Promise.resolve()
    await new Promise((r) => setTimeout(r, 100))
    const { records } = await runQuery<{ cost: string | null; tokens: unknown }>(
      `SELECT cost, tokens FROM run_node_spans WHERE run_id = $1::uuid AND node_id = 'n1'`,
      [spanRunId],
    )
    expect(records.length).toBe(1)
    expect(Number(records[0]!.cost)).toBeCloseTo(0.0125)
    expect((records[0]!.tokens as { cost?: number }).cost).toBeCloseTo(0.0125)
  })
})
