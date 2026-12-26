/**
 * 全局花费刹车在运行门的落点（2026-12-26 产品走查，lib/run-budget.ts）。
 *
 *   ① POST /workflows/:id/run：超限 → 402 + `code: 'budget_exceeded'` +
 *      `budget`（窗口 / 上限 / 已花 / 恢复时刻），不起 run；没超 → 照常起跑。
 *   ② 试运行豁免（fake LLM，零成本）。
 *   ③ 续跑 / 应答：超限 → 402，且拦在认领之前——认领之后再拒绝会把这个
 *      checkpoint 锁成 409 直到重启（架构审计 G1 同款泄漏面）。
 *
 * 读数用替身（setBudgetStatusReaderForTest）：上限那一行是全局的，真写一行
 * 小上限会把同一个测试库里并行起跑的别的用例全拦成 402。
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { app } from '../app.js'
import { setBudgetStatusReaderForTest, type BudgetStatus } from '../lib/run-budget.js'

const captured = vi.hoisted(() => ({ reqs: [] as Array<Record<string, unknown>> }))

vi.mock('../routes/resume-execution.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../routes/resume-execution.js')>()
  return {
    ...actual,
    startWorkflowExecution: (req: Record<string, unknown>) => {
      captured.reqs.push(req)
      return { runId: req.runId as string, done: Promise.resolve() }
    },
  }
})

const FLOW_ID = randomUUID()
const RUN_RESUMABLE = randomUUID()
const RUN_AWAITING = randomUUID()
const ALL_RUNS = [RUN_RESUMABLE, RUN_AWAITING]

const FLOW_DATA = {
  nodes: [
    {
      id: 'node_1',
      type: 'customNode',
      position: { x: 0, y: 300 },
      data: { name: 'startAgentflow', label: 'Start' },
    },
    {
      id: 'node_2',
      type: 'customNode',
      position: { x: 250, y: 300 },
      data: { name: 'directReplyAgentflow', label: 'Reply', content: 'budget probe' },
    },
  ],
  edges: [{ id: 'edge_1_2', source: 'node_1', target: 'node_2' }],
}

const json = async (res: Response) =>
  (await res.json()) as Record<string, any> & { data?: Record<string, any> }

const post = (path: string, body: unknown): Promise<Response> =>
  Promise.resolve(
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

function status(exceeded: BudgetStatus['exceeded']): BudgetStatus {
  return {
    limits: { dailyUsd: 5, monthlyUsd: null },
    todayUsd: 5.32,
    monthUsd: 40.2,
    exceeded,
    unpricedEvents: 0,
    resetsAt: {
      day: new Date(Date.now() + 3_600_000).toISOString(),
      month: new Date(Date.now() + 86_400_000).toISOString(),
    },
  }
}
const OVER: BudgetStatus = status({
  window: 'day',
  limitUsd: 5,
  spentUsd: 5.32,
  resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
})
const UNDER: BudgetStatus = status(null)

const runCount = async (): Promise<number> => {
  const { records } = await runQuery<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM runs WHERE pipeline_id = $1`,
    [FLOW_ID],
  )
  return records[0]?.n ?? 0
}

async function deleteRuns(runIds: string[]): Promise<void> {
  if (runIds.length === 0) return
  for (const table of [
    'usage_events',
    'run_node_journal',
    'run_node_spans',
    'run_checkpoints',
    'dispatch_task_events',
    'dispatch_tasks',
  ]) {
    await runQuery(`DELETE FROM ${table} WHERE run_id = ANY($1::uuid[])`, [runIds]).catch(() => {})
  }
  await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [runIds]).catch(() => {})
}

const startedRunIds: string[] = []

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await runQuery(
    `INSERT INTO flows (id, name, description, flow_data, status)
     VALUES ($1::uuid, 'budget-gate-probe', 'test', $2::jsonb, 'draft')`,
    [FLOW_ID, JSON.stringify(FLOW_DATA)],
  )
  const { computeTopoHash, claimCheckpointRun, releaseCheckpointRun } =
    await import('../routes/resume-execution.js')
  const topo = computeTopoHash(FLOW_DATA)
  await runQuery(
    `INSERT INTO run_checkpoints (run_id, flow_id, status, topo_hash, snapshot)
     VALUES ($1::uuid, $2::uuid, 'resumable', $3, '{}'::jsonb)`,
    [RUN_RESUMABLE, FLOW_ID, topo],
  )
  await runQuery(
    `INSERT INTO run_checkpoints (run_id, flow_id, status, topo_hash, snapshot, awaiting)
     VALUES ($1::uuid, $2::uuid, 'awaiting_input', $3, '{}'::jsonb, $4::jsonb)`,
    [
      RUN_AWAITING,
      FLOW_ID,
      topo,
      JSON.stringify({
        nodeId: 'node_2',
        prompt: '继续吗？',
        inputType: 'text',
        options: [],
        deadlineAt: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    ],
  )
  for (const runId of ALL_RUNS) {
    await runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input)
       VALUES ($1::uuid, $1, $2::uuid, 'failed', '{"input":"x"}')`,
      [runId, FLOW_ID],
    )
  }
  // 替身接上之前先把可能残留的认领清掉（同一 worker 里别的用例不会碰这两个 id）
  for (const runId of ALL_RUNS) {
    if (claimCheckpointRun(runId)) releaseCheckpointRun(runId)
  }
})

afterEach(() => {
  captured.reqs = []
  setBudgetStatusReaderForTest(null)
})

afterAll(async () => {
  await deleteRuns([...ALL_RUNS, ...startedRunIds])
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [FLOW_ID]).catch(() => {})
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('手动运行入口', () => {
  it('超限 → 402 + code budget_exceeded + 窗口读数；不起 run', async () => {
    setBudgetStatusReaderForTest(async () => OVER)
    const before = await runCount()
    const res = await post(`/api/v1/workflows/${FLOW_ID}/run?async=1`, { input: 'x' })
    expect(res.status).toBe(402)
    const body = await json(res)
    expect(body.success).toBe(false)
    expect(body.code).toBe('budget_exceeded')
    expect(body.error).toContain('今日花费上限')
    expect(body.budget).toEqual({
      window: 'day',
      limitUsd: 5,
      spentUsd: 5.32,
      resetsAt: OVER.exceeded!.resetsAt,
    })
    expect(await runCount()).toBe(before)
  })

  it('没超限 → 照常起跑并跑完（刹车对正常路径零影响）', async () => {
    setBudgetStatusReaderForTest(async () => UNDER)
    const res = await post(`/api/v1/workflows/${FLOW_ID}/run?async=1`, { input: 'x' })
    expect(res.status).toBe(200)
    const body = await json(res)
    const runId = body.data?.runId as string
    expect(runId).toMatch(/^[0-9a-f-]{36}$/)
    startedRunIds.push(runId)
    for (let i = 0; i < 200; i++) {
      const { records } = await runQuery<{ status: string }>(
        `SELECT status FROM runs WHERE id = $1::uuid`,
        [runId],
      )
      if (records[0] && records[0].status !== 'running' && records[0].status !== 'pending') {
        expect(records[0].status).toBe('completed')
        return
      }
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error('run did not settle')
  })
})

describe('试运行豁免', () => {
  it('超限期间试运行照常起跑（fake LLM，零成本）', async () => {
    setBudgetStatusReaderForTest(async () => OVER)
    const res = await post(`/api/v1/workflows/${FLOW_ID}/trial`, {
      input: 'x',
      mockScript: { default: { rules: [], fallback: { text: 'TRIAL-OK' } } },
    })
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.data?.runId).toMatch(/^[0-9a-f-]{36}$/)
    startedRunIds.push(body.data!.runId as string)
  })
})

describe('续跑与应答', () => {
  it('续跑：超限 → 402，不执行；拦在认领之前（认领位没被占）', async () => {
    setBudgetStatusReaderForTest(async () => OVER)
    const res = await post(`/api/v1/workflows/runs/${RUN_RESUMABLE}/resume`, {})
    expect(res.status).toBe(402)
    expect((await json(res)).code).toBe('budget_exceeded')
    expect(captured.reqs).toHaveLength(0)

    const { claimCheckpointRun, releaseCheckpointRun } =
      await import('../routes/resume-execution.js')
    expect(claimCheckpointRun(RUN_RESUMABLE)).toBe(true)
    releaseCheckpointRun(RUN_RESUMABLE)
  })

  it('应答：超限 → 402，不执行；拦在认领之前', async () => {
    setBudgetStatusReaderForTest(async () => OVER)
    const res = await post(`/api/v1/workflows/runs/${RUN_AWAITING}/answer`, { answer: '继续' })
    expect(res.status).toBe(402)
    expect((await json(res)).code).toBe('budget_exceeded')
    expect(captured.reqs).toHaveLength(0)

    const { claimCheckpointRun, releaseCheckpointRun } =
      await import('../routes/resume-execution.js')
    expect(claimCheckpointRun(RUN_AWAITING)).toBe(true)
    releaseCheckpointRun(RUN_AWAITING)
  })

  it('没超限 → 续跑照常进入执行', async () => {
    setBudgetStatusReaderForTest(async () => UNDER)
    const res = await post(`/api/v1/workflows/runs/${RUN_RESUMABLE}/resume`, {})
    expect(res.status).toBe(200)
    expect(captured.reqs).toHaveLength(1)
    startedRunIds.push(captured.reqs[0]!.runId as string)
  })
})
