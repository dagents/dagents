import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockRunQuery = vi.fn()

vi.mock('@dagents/db', () => ({
  runQuery: (...args: unknown[]) => mockRunQuery(...args),
}))

// Import AFTER the mock is registered.
import {
  rollupPrimaryModel,
  recordUsageEvent,
  hasTokens,
  aggregateExecutedNodesUsage,
} from '../usage-events.js'

beforeEach(() => {
  vi.clearAllMocks()
  mockRunQuery.mockResolvedValue({ records: [], affected: 1 })
})

describe('hasTokens', () => {
  it('accepts both usage shapes (contracts + openai keys)', () => {
    expect(hasTokens({ inputTokens: 10, outputTokens: 0 })).toBe(true)
    expect(hasTokens({ prompt_tokens: 0, completion_tokens: 5 })).toBe(true)
  })

  it('rejects empty / zero / non-object usage', () => {
    expect(hasTokens(null)).toBe(false)
    expect(hasTokens({})).toBe(false)
    expect(hasTokens({ inputTokens: 0, outputTokens: 0 })).toBe(false)
    expect(hasTokens({ inputTokens: 0, prompt_tokens: 0, outputTokens: 0 })).toBe(false)
  })
})

describe('recordUsageEvent', () => {
  it('inserts with source/usage/cost and priced=true when cost is present', async () => {
    await recordUsageEvent({
      source: 'chat',
      chatId: '11111111-1111-1111-1111-111111111111',
      runId: '22222222-2222-2222-2222-222222222222',
      agentId: '33333333-3333-3333-3333-333333333333',
      model: 'sonnet',
      usage: { inputTokens: 100, outputTokens: 50 },
      cost: 0.00105,
    })

    expect(mockRunQuery).toHaveBeenCalledTimes(1)
    const [sql, params] = mockRunQuery.mock.calls[0] as [string, unknown[]]
    expect(sql).toContain('INSERT INTO usage_events')
    expect(params[0]).toMatch(/^[0-9a-f-]{36}$/) // generated uuid id
    expect(params[1]).toBe('chat')
    expect(params[2]).toBe('11111111-1111-1111-1111-111111111111') // chat_id
    expect(params[3]).toBe('22222222-2222-2222-2222-222222222222') // run_id
    expect(params[4]).toBeNull() // task_id
    expect(params[5]).toBe('33333333-3333-3333-3333-333333333333') // agent_id
    expect(params[6]).toBeNull() // flow_id
    expect(params[7]).toBe('sonnet') // model
    expect(JSON.parse(params[8] as string)).toEqual({ inputTokens: 100, outputTokens: 50 })
    expect(params[9]).toBe(0.00105) // cost
    expect(params[10]).toBe(true) // priced
  })

  it('writes cost=null + priced=false when cost is unknown', async () => {
    await recordUsageEvent({
      source: 'workflow_run',
      flowId: 'flow-1',
      usage: { inputTokens: 10, outputTokens: 0 },
    })
    const [, params] = mockRunQuery.mock.calls[0] as [string, unknown[]]
    expect(params[1]).toBe('workflow_run')
    expect(params[9]).toBeNull()
    expect(params[10]).toBe(false)
  })

  it('skips the insert entirely when usage carries no tokens', async () => {
    await recordUsageEvent({ source: 'chat', usage: { inputTokens: 0, outputTokens: 0 }, cost: 1 })
    expect(mockRunQuery).not.toHaveBeenCalled()
  })

  it('nulls non-uuid run_id (custom x-run-id) instead of failing', async () => {
    await recordUsageEvent({
      source: 'workflow_run',
      runId: 'my-custom-run-id',
      usage: { inputTokens: 1, outputTokens: 1 },
    })
    const [, params] = mockRunQuery.mock.calls[0] as [string, unknown[]]
    expect(params[3]).toBeNull()
  })

  it('never throws when the DB insert fails (telemetry must not break execution)', async () => {
    mockRunQuery.mockRejectedValueOnce(new Error('db down'))
    await expect(
      recordUsageEvent({ source: 'dispatch_task', usage: { inputTokens: 5, outputTokens: 5 } }),
    ).resolves.toBeUndefined()
  })
})

describe('aggregateExecutedNodesUsage (workflow run rollup)', () => {
  it('sums node tokens across both token shapes and node costs', () => {
    const rollup = aggregateExecutedNodesUsage([
      { tokens: { prompt_tokens: 100, completion_tokens: 50 }, cost: 0.001 },
      { tokens: { inputTokens: 10, outputTokens: 5 }, cost: 0.0002 },
      { tokens: null, cost: null }, // non-LLM node
    ])
    expect(rollup.usage).toMatchObject({ inputTokens: 110, outputTokens: 55 })
    expect(rollup.usage?.cost).toBeCloseTo(0.0012, 8)
    expect(rollup.cost).toBeCloseTo(0.0012, 8)
    expect(rollup.priced).toBe(true)
  })

  it('marks the run unpriced when a token-bearing node has no cost', () => {
    const rollup = aggregateExecutedNodesUsage([
      { tokens: { inputTokens: 100, outputTokens: 50 }, cost: 0.001 },
      { tokens: { inputTokens: 10, outputTokens: 5 }, cost: null }, // engine has no price
    ])
    expect(rollup.usage).toMatchObject({ inputTokens: 110, outputTokens: 55 })
    expect('cost' in rollup.usage!).toBe(false)
    expect(rollup.cost).toBeNull()
    expect(rollup.priced).toBe(false)
  })

  it('双命名并存只记一次（翻倍记账回归钉：真实数据 span 合计 16.6 万被记成 33.3 万）', () => {
    // CLI 路径的节点 tokens 同时带 prompt_tokens 与 inputTokens（值相同）
    const rollup = aggregateExecutedNodesUsage([
      {
        tokens: {
          prompt_tokens: 11126,
          completion_tokens: 21192,
          total_tokens: 32318,
          inputTokens: 11126,
          outputTokens: 21192,
        },
        cost: 0.2,
      },
    ])
    expect(rollup.usage).toMatchObject({ inputTokens: 11126, outputTokens: 21192 })
    // 落库形状只有 camelCase（TOKENS_SQL 四键求和才不会再翻倍）
    expect(rollup.usage).not.toHaveProperty('prompt_tokens')
    expect(rollup.usage).not.toHaveProperty('completion_tokens')
  })

  it('缓存 token 与按模型明细随 rollup 合并', () => {
    const rollup = aggregateExecutedNodesUsage([
      {
        tokens: {
          inputTokens: 10,
          outputTokens: 1,
          cacheReadTokens: 100,
          cost: 0.01,
          models: { 'm-a': { inputTokens: 10, outputTokens: 1, cacheReadTokens: 100, cost: 0.01, basis: 'reported' } },
        },
        cost: 0.01,
      },
      {
        tokens: {
          prompt_tokens: 5,
          completion_tokens: 5,
          cacheWriteTokens: 20,
          cost: 0.02,
          models: { 'm-a': { inputTokens: 5, outputTokens: 5, cacheWriteTokens: 20, cost: 0.02, basis: 'reported' } },
        },
        cost: 0.02,
      },
    ])
    expect(rollup.usage).toMatchObject({ inputTokens: 15, outputTokens: 6, cacheReadTokens: 100, cacheWriteTokens: 20 })
    expect(rollup.usage?.models?.['m-a']).toMatchObject({
      inputTokens: 15,
      outputTokens: 6,
      cacheReadTokens: 100,
      cacheWriteTokens: 20,
      basis: 'reported',
    })
    expect(rollup.usage?.models?.['m-a']?.cost).toBeCloseTo(0.03)
    expect(rollup.cost).toBeCloseTo(0.03)
  })

  it('returns cost null for a run with no tokens at all', () => {
    const rollup = aggregateExecutedNodesUsage([{ tokens: null, cost: null }])
    expect(rollup.usage).toEqual({ inputTokens: 0, outputTokens: 0 })
    expect(rollup.cost).toBeNull()
    expect(rollup.priced).toBe(false)
  })
})

describe('rollupPrimaryModel (workflow run 主模型)', () => {
  it('取用量最大节点的 resolvedModel——usage_events.model 的填充值', () => {
    const model = rollupPrimaryModel([
      { resolvedModel: 'cli:claude', tokens: { inputTokens: 10, outputTokens: 5 } },
      { resolvedModel: 'gpt-x', tokens: { inputTokens: 100, outputTokens: 50 } },
      { resolvedModel: 'gpt-y', tokens: { prompt_tokens: 1, completion_tokens: 1 } },
    ])
    expect(model).toBe('gpt-x')
  })

  it('双 token 命名都认（contracts inputTokens / OpenAI prompt_tokens）', () => {
    const model = rollupPrimaryModel([
      { resolvedModel: 'a', tokens: { prompt_tokens: 90, completion_tokens: 10 } },
      { resolvedModel: 'b', tokens: { inputTokens: 5, outputTokens: 5 } },
    ])
    expect(model).toBe('a')
  })

  it('无 tokens 的节点不参与主模型判定（resolvedModel 在但零用量 → 退给有量者）', () => {
    const model = rollupPrimaryModel([
      { resolvedModel: 'zero-usage-model', tokens: null },
      { resolvedModel: 'tiny', tokens: { inputTokens: 1, outputTokens: 0 } },
    ])
    expect(model).toBe('tiny')
  })

  it('全部无 resolvedModel（旧引擎节点/纯本地节点）→ null（诚实缺席）', () => {
    expect(rollupPrimaryModel([{ tokens: { inputTokens: 5 } }, { tokens: null }])).toBeNull()
    expect(rollupPrimaryModel([])).toBeNull()
  })

  it('AC-R2-3 零重复记账的引擎前提：cached 种子不在 executedNodes——rollup 输入天然只含真实执行', () => {
    // cached 节点由引擎种子跳过机制排除在 executedNodes 之外（executor 的
    // push 只在真实执行发生）——这里钉「传入侧只剩真实节点时聚合正确」：
    // 种子继承 tokens 若误进列表会造成双计（PRD R2 风险条款）。
    const executedOnly = [
      { resolvedModel: 'gpt-x', tokens: { inputTokens: 30, outputTokens: 20 } },
    ]
    const withLeakedSeed = [
      ...executedOnly,
      { resolvedModel: 'gpt-x', tokens: { inputTokens: 30, outputTokens: 20 } },
    ]
    expect(rollupPrimaryModel(executedOnly)).toBe(rollupPrimaryModel(withLeakedSeed))
    // 主模型虽同，聚合层（aggregateExecutedNodesUsage）会双计——防回归的
    // 判定锚在引擎侧（executor-resume：cached 节点不进 executedNodes）。
  })
})
