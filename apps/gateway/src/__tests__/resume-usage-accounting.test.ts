/**
 * 续跑路径的用量入账（案例盈利轮修的漏记账）：
 * `startWorkflowExecution` 此前把 rollup 的包装对象（`{usage, cost, priced}`）
 * 当 usage 传给 recordUsageEvent——`hasTokens` 在顶层找不到计数器，续跑 /
 * 应答 / 再挂起每个执行段烧掉的 token **一条账都没记**，runs.cost 也恒 0。
 *
 * 执行器装配换成假执行器（checkpoint 钩子 / runs 落库 / usage_events 全是
 * 真实现），钉子面是每个执行段各记一条 + runs.cost 累加。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { assertTestDatabase } from '../test-support/gw-test-db.js'

const scripted = vi.hoisted(() => ({
  result: null as unknown,
}))

vi.mock('../routes/workflow-engine-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../routes/workflow-engine-service.js')>()
  return {
    ...actual,
    assembleWorkflowEngine: () => ({
      executor: { execute: async () => scripted.result },
      live: { delta() {}, finish() {} },
      journal: { close() {} },
      // 续跑路径收尾前会等 span 队列（span-writer.flush 的契约）
      spanWriter: { flush: async () => {}, writtenNodes: new Set<string>() },
      baseOptions: {},
    }),
  }
})

const { startWorkflowExecution } = await import('../routes/resume-execution.js')

const flowId = randomUUID()
const runId = randomUUID()
const FLOW_DATA = {
  nodes: [
    { id: 'node_a', type: 'customNode', data: { name: 'directReplyAgentflow', content: 'x' } },
  ],
  edges: [],
}

function completedSegment(inputTokens: number, outputTokens: number, cost: number): unknown {
  const now = new Date().toISOString()
  return {
    status: 'completed',
    finalOutput: { content: 'done' },
    state: {},
    executedNodes: [
      {
        nodeId: 'node_a',
        nodeName: 'directReplyAgentflow',
        startedAt: now,
        endedAt: now,
        status: 'success',
        input: {},
        output: { content: 'done' },
        tokens: {
          prompt_tokens: inputTokens,
          completion_tokens: outputTokens,
          total_tokens: inputTokens + outputTokens,
          inputTokens,
          outputTokens,
          cost,
          models: { 'claude-opus-5': { inputTokens, outputTokens, cost, basis: 'reported' } },
        },
        cost,
        ordinal: 0,
        resolvedModel: 'claude-opus-5',
      },
    ],
  }
}

async function usageRows(): Promise<
  Array<{
    usage: Record<string, unknown>
    cost: string | null
    priced: boolean
    model: string | null
  }>
> {
  const { records } = await runQuery<{
    usage: Record<string, unknown>
    cost: string | null
    priced: boolean
    model: string | null
  }>(
    `SELECT usage, cost, priced, model FROM usage_events WHERE run_id = $1::uuid ORDER BY created_at`,
    [runId],
  )
  return records
}

async function runCost(): Promise<number> {
  const { records } = await runQuery<{ cost: string }>(
    `SELECT cost FROM runs WHERE id = $1::uuid`,
    [runId],
  )
  return Number(records[0]?.cost ?? -1)
}

async function executeOnce(): Promise<void> {
  const handle = startWorkflowExecution({
    flowId,
    flowData: FLOW_DATA,
    runId,
    chatId: runId,
    input: '续跑输入',
    humanInputs: {},
    checkpointRunId: runId,
    resumedFromRunId: randomUUID(),
  })
  await handle.done
}

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await runQuery(
    `INSERT INTO flows (id, name, description, flow_data, status)
     VALUES ($1::uuid, 'resume-usage-test', 'test', '{}', 'draft')`,
    [flowId],
  )
})

afterAll(async () => {
  await runQuery(`DELETE FROM usage_events WHERE run_id = $1::uuid`, [runId]).catch(() => {})
  await runQuery(`DELETE FROM run_checkpoints WHERE run_id = $1::uuid`, [runId]).catch(() => {})
  await runQuery(`DELETE FROM runs WHERE id = $1::uuid`, [runId]).catch(() => {})
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [flowId]).catch(() => {})
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('续跑路径的用量入账', () => {
  it('终态执行段：写一条 usage_events（真实模型 + 成本 + priced），runs.cost = 本段成本', async () => {
    scripted.result = completedSegment(1000, 200, 0.063)
    await executeOnce()

    const rows = await usageRows()
    expect(rows.length).toBe(1)
    expect(rows[0]!.model).toBe('claude-opus-5')
    expect(rows[0]!.usage).toMatchObject({ inputTokens: 1000, outputTokens: 200 })
    expect(Number(rows[0]!.cost)).toBeCloseTo(0.063)
    expect(rows[0]!.priced).toBe(true)
    expect(await runCost()).toBeCloseTo(0.063)
  })

  it('同一 run 再执行一段：第二条账 + runs.cost 累加（不冲掉前段）', async () => {
    scripted.result = completedSegment(500, 100, 0.031)
    await executeOnce()

    const rows = await usageRows()
    expect(rows.length).toBe(2)
    expect(await runCost()).toBeCloseTo(0.094)
  })

  it('再挂起的执行段同样入账（挂起前烧掉的 token 不丢）', async () => {
    scripted.result = {
      ...(completedSegment(300, 60, 0.0188) as Record<string, unknown>),
      status: 'awaiting',
      finalOutput: null,
      awaiting: { nodeId: 'node_gate', prompt: '过吗？', inputType: 'text', options: [] },
    }
    await executeOnce()

    const rows = await usageRows()
    expect(rows.length).toBe(3)
    expect(rows[2]!.usage).toMatchObject({ inputTokens: 300, outputTokens: 60 })
    expect(await runCost()).toBeCloseTo(0.1128)
    const { records } = await runQuery<{ status: string }>(
      `SELECT status FROM runs WHERE id = $1::uuid`,
      [runId],
    )
    expect(records[0]!.status).toBe('awaiting_input')
  })
})
