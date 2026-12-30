/**
 * 续跑路径的持久挂起应答窗回归 — 2026-11-08 拆轨修复的遗漏面：
 * 直跑（POST /workflows/:id/run）已改用 checkpointAwaitingWindowMs()（24h），
 * 但 resume / answer 回流后再遇 HumanInput 的挂起仍取聊天内存轨的 5 分钟
 * ——无人值守的人工验收关在续跑后只剩 5 分钟。
 *
 * startWorkflowExecution 真跑（checkpoint 钩子 / runs 落库 / 认领释放全是
 * 真实现），只把引擎装配换成「必挂起」的假执行器——钉子面是挂起时写进
 * checkpoint 的 deadlineAt 取值。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { getCheckpoint } from '../repositories/run-checkpoints.repo.js'

vi.mock('../routes/workflow-engine-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../routes/workflow-engine-service.js')>()
  return {
    ...actual,
    assembleWorkflowEngine: () => ({
      executor: {
        execute: async () => ({
          status: 'awaiting',
          awaiting: {
            nodeId: 'node_gate',
            prompt: '终稿是否达到验收标准？',
            inputType: 'text',
            options: [],
          },
          executedNodes: [],
          state: {},
          finalOutput: null,
        }),
      },
      live: { delta() {}, finish() {} },
      journal: { close() {} },
      // 续跑路径收尾前会等 span 队列（span-writer.flush 的契约）
      spanWriter: { flush: async () => {}, writtenNodes: new Set<string>() },
      baseOptions: {},
    }),
  }
})

const { startWorkflowExecution } = await import('../routes/resume-execution.js')

const HOUR_MS = 3_600_000
const flowId = randomUUID()
const runId = randomUUID()
const FLOW_DATA = {
  nodes: [{ id: 'node_gate', type: 'customNode', data: { name: 'humanInputAgentflow' } }],
  edges: [],
}

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await runQuery(
    `INSERT INTO flows (id, name, description, flow_data, status)
     VALUES ($1::uuid, 'awaiting-resume-test', 'test', '{}', 'draft')`,
    [flowId],
  )
})

afterAll(async () => {
  await runQuery(`DELETE FROM run_checkpoints WHERE run_id = $1::uuid`, [runId]).catch(() => {})
  await runQuery(`DELETE FROM runs WHERE id = $1::uuid`, [runId]).catch(() => {})
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [flowId]).catch(() => {})
})

/**
 * checkpoint 钩子的 suspend 写入走串行链（不 await），done 完成时行可能还没
 * 落库（生产上是毫秒级的最终一致）——轮询到挂起态为止。
 */
async function waitForAwaitingCheckpoint(): Promise<
  NonNullable<Awaited<ReturnType<typeof getCheckpoint>>>
> {
  for (let i = 0; i < 150; i++) {
    const row = await getCheckpoint(runId)
    if (row?.status === 'awaiting_input' && row.awaiting?.deadlineAt) return row
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('checkpoint never reached awaiting_input')
}

describe('续跑后再挂起：应答窗走持久轨（与直跑同源）', () => {
  it('checkpoint 的 deadlineAt ≈ now + 24h（不再是 5 分钟），run 落 awaiting_input', async () => {
    const before = Date.now()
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

    const checkpoint = await waitForAwaitingCheckpoint()
    expect(checkpoint.status).toBe('awaiting_input')
    const deadlineAt = checkpoint.awaiting?.deadlineAt
    expect(deadlineAt).toBeTruthy()
    const hoursFromNow = (new Date(deadlineAt as string).getTime() - before) / HOUR_MS
    expect(hoursFromNow).toBeGreaterThan(23.9)
    expect(hoursFromNow).toBeLessThan(24.1)

    const { records } = await runQuery<{ status: string }>(
      `SELECT status FROM runs WHERE id = $1::uuid`,
      [runId],
    )
    expect(records[0]?.status).toBe('awaiting_input')
  })

  it('环境变量覆盖对续跑路径同样生效（60 分钟窗）', async () => {
    const prev = process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS
    process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS = String(60 * 60_000)
    try {
      const before = Date.now()
      const handle = startWorkflowExecution({
        flowId,
        flowData: FLOW_DATA,
        runId,
        chatId: runId,
        input: '再次续跑',
        humanInputs: {},
        checkpointRunId: runId,
      })
      await handle.done
      const deadlineAt = (await waitForAwaitingCheckpoint()).awaiting?.deadlineAt
      const minutesFromNow = (new Date(deadlineAt as string).getTime() - before) / 60_000
      expect(minutesFromNow).toBeGreaterThan(59)
      expect(minutesFromNow).toBeLessThan(61)
    } finally {
      if (prev !== undefined) process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS = prev
      else delete process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS
    }
  })
})
