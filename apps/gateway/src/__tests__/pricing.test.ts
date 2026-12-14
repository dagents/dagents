import { describe, it, expect, vi } from 'vitest'
import {
  computeCost,
  MODEL_PRICES,
  modelKeyCandidates,
  parsePriceOverrides,
  priceModelUsage,
} from '../pricing.js'

describe('MODEL_PRICES baseline', () => {
  it('covers anthropic + openai + deepseek + moonshot + qwen entries', () => {
    for (const model of [
      'claude-sonnet-4-20250514',
      'sonnet',
      'gpt-4o',
      'gpt-4o-mini',
      'deepseek-chat',
      'deepseek-reasoner',
      'moonshot-v1-8k',
      'qwen-max',
      'qwen-plus',
    ]) {
      expect(MODEL_PRICES[model], model).toBeDefined()
      expect(MODEL_PRICES[model].input).toBeGreaterThanOrEqual(0)
      expect(MODEL_PRICES[model].output).toBeGreaterThanOrEqual(0)
    }
  })
})

describe('computeCost', () => {
  it('returns undefined when usage is undefined', () => {
    expect(computeCost(undefined, 'sonnet')).toBeUndefined()
  })

  it('computes cost for known anthropic models', () => {
    // sonnet: $3 / 1M input, $15 / 1M output
    const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 }
    expect(computeCost(usage, 'sonnet')).toBeCloseTo(18, 5) // 3 + 15
    expect(computeCost(usage, 'haiku')).toBeCloseTo(4.8, 5) // 0.8 + 4
  })

  it('computes cost for multi-vendor baseline entries', () => {
    // gpt-4o: $2.5 / 1M input, $10 / 1M output
    expect(computeCost({ inputTokens: 1_000_000, outputTokens: 0 }, 'gpt-4o')).toBeCloseTo(2.5, 5)
    // deepseek-chat: $0.27 in / $1.1 out
    expect(
      computeCost({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, 'deepseek-chat'),
    ).toBeCloseTo(1.37, 5)
    // qwen-turbo: $0.05 in / $0.2 out
    expect(computeCost({ inputTokens: 2_000_000, outputTokens: 0 }, 'qwen-turbo')).toBeCloseTo(0.1, 5)
  })

  it('returns undefined for unknown model (no fabricated cost)', () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 }
    expect(computeCost(usage, 'unknown-model')).toBeUndefined()
  })

  it('returns undefined when model is undefined', () => {
    expect(computeCost({ inputTokens: 10, outputTokens: 10 }, undefined)).toBeUndefined()
  })

  it('returns undefined for all-zero usage', () => {
    expect(computeCost({ inputTokens: 0, outputTokens: 0 }, 'sonnet')).toBeUndefined()
  })

  it('caller override takes priority over the baseline table', () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 }
    const override = { sonnet: { input: 1, output: 2 } }
    expect(computeCost(usage, 'sonnet', override)).toBeCloseTo(3, 5) // 1 + 2, not 3 + 15
  })

  it('caller override can price an otherwise-unknown model', () => {
    const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 }
    expect(
      computeCost(usage, 'my-local-model', { 'my-local-model': { input: 0.5, output: 0.5 } }),
    ).toBeCloseTo(1, 5)
  })
})

describe('DAGENTS_PRICE_OVERRIDES env', () => {
  it('env override beats the baseline table (module reloaded with env set)', async () => {
    const prev = process.env.DAGENTS_PRICE_OVERRIDES
    process.env.DAGENTS_PRICE_OVERRIDES = JSON.stringify({ sonnet: { input: 1, output: 1 } })
    try {
      vi.resetModules()
      const { computeCost: freshComputeCost } = await import('../pricing.js')
      const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 }
      expect(freshComputeCost(usage, 'sonnet')).toBeCloseTo(2, 5) // 1 + 1, not 3 + 15
    } finally {
      if (prev === undefined) delete process.env.DAGENTS_PRICE_OVERRIDES
      else process.env.DAGENTS_PRICE_OVERRIDES = prev
      vi.resetModules()
      // Re-import the cached module graph the other tests in this file use.
      await import('../pricing.js')
    }
  })

  it('bad JSON does not crash parsing — overrides are ignored', () => {
    expect(parsePriceOverrides('{not json')).toEqual({})
    expect(parsePriceOverrides('')).toEqual({})
    expect(parsePriceOverrides(undefined)).toEqual({})
    expect(parsePriceOverrides('["array"]')).toEqual({})
  })

  it('malformed entries are skipped, valid ones kept', () => {
    const parsed = parsePriceOverrides(
      JSON.stringify({
        'good-model': { input: 1, output: 2 },
        'negative': { input: -1, output: 2 },
        'missing-output': { input: 1 },
        'not-a-number': { input: '1', output: 2 },
      }),
    )
    expect(parsed).toEqual({ 'good-model': { input: 1, output: 2 } })
  })

  it('module import survives a bad env value (import does not throw)', async () => {
    const prev = process.env.DAGENTS_PRICE_OVERRIDES
    process.env.DAGENTS_PRICE_OVERRIDES = '%%%not-json%%%'
    try {
      vi.resetModules()
      const mod = await import('../pricing.js')
      // Falls back to the baseline table.
      const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 }
      expect(mod.computeCost(usage, 'sonnet')).toBeCloseTo(18, 5)
    } finally {
      if (prev === undefined) delete process.env.DAGENTS_PRICE_OVERRIDES
      else process.env.DAGENTS_PRICE_OVERRIDES = prev
      vi.resetModules()
      await import('../pricing.js')
    }
  })
})

describe('priceModelUsage — 三档取值与缓存档位（案例盈利轮接通生产）', () => {
  const M = 1_000_000

  it('厂商上报金额优先于内置价格表（reported）', () => {
    // claude CLI 2.1.326 实测帧：12035 入 / 2 出 → $0.060225
    const priced = priceModelUsage('claude-opus-5', {
      inputTokens: 12035,
      outputTokens: 2,
      costUsd: 0.060225,
    })
    expect(priced).toEqual({ cost: 0.060225, basis: 'reported' })
  })

  it('没有厂商金额时落内置价格表（table）；表里没有 → 未计价', () => {
    expect(priceModelUsage('sonnet', { inputTokens: M, outputTokens: M })).toEqual({
      cost: 18,
      basis: 'table',
    })
    expect(priceModelUsage('some-future-model', { inputTokens: M, outputTokens: M })).toBeUndefined()
  })

  it('用户覆写压过厂商上报（override）——订阅 / 第三方网关用户的校正旋钮', () => {
    const usage = { inputTokens: M, outputTokens: M, costUsd: 99 }
    expect(
      priceModelUsage('claude-opus-5', usage, { 'claude-opus-5': { input: 0, output: 0 } }),
    ).toEqual({ cost: 0, basis: 'override' })
  })

  it('上报的 0 与非正数不当金额用（防第三方网关的假 $0）', () => {
    // (10×3 + 10×15) / 1e6
    expect(priceModelUsage('sonnet', { inputTokens: 10, outputTokens: 10, costUsd: 0 })).toEqual({
      cost: 0.00018,
      basis: 'table',
    })
  })

  it('缓存读 / 写按各自档位计价；表里没给缓存价的模型按输入价兜底', () => {
    // sonnet-4：读 $0.3/M、写 $3.75/M
    expect(
      priceModelUsage('sonnet', { inputTokens: 0, outputTokens: 0, cacheReadTokens: M, cacheWriteTokens: M }),
    ).toEqual({ cost: 4.05, basis: 'table' })
    // claude-opus-5 只实测了输入/输出价：缓存按输入价（$5）估算
    expect(priceModelUsage('claude-opus-5', { cacheReadTokens: M })).toEqual({
      cost: 5,
      basis: 'table',
    })
  })

  it('无 token / 无模型身份 → 未计价', () => {
    expect(priceModelUsage('sonnet', { inputTokens: 0, outputTokens: 0 })).toBeUndefined()
    expect(priceModelUsage(undefined, { inputTokens: 5, outputTokens: 5 })).toBeUndefined()
    expect(priceModelUsage('sonnet', undefined)).toBeUndefined()
  })

  it('快照日期 / 上下文窗口 / 厂商前缀后缀不漏价', () => {
    expect(modelKeyCandidates('anthropic/claude-sonnet-4[1m]')).toEqual([
      'anthropic/claude-sonnet-4[1m]',
      'anthropic/claude-sonnet-4',
      'claude-sonnet-4',
    ])
    expect(priceModelUsage('claude-sonnet-4-20250514', { inputTokens: M })).toMatchObject({ basis: 'table' })
    expect(priceModelUsage('claude-sonnet-4-20250514[1m]', { inputTokens: M })!.cost).toBeCloseTo(3)
    // 日期只剥末尾一段：带数字段但不是日期的模型名不被误改
    expect(modelKeyCandidates('gpt-4o-mini')).toEqual(['gpt-4o-mini'])
    expect(modelKeyCandidates('deepseek-chat')).toEqual(['deepseek-chat'])
  })
})
