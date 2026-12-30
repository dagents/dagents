import { describe, it, expect, vi, afterEach } from 'vitest'
import { buildUsageReport, priceOpenAiUsage } from '../lib/usage-report.js'

/**
 * 一次 LLM 调用的用量报告（案例盈利轮）：节点 usage 对象的唯一起点。
 * 夹具取自 claude CLI 2.1.326 的真实结果帧（2026-12 实测）。
 */

vi.mock('@dagents/db', () => ({ runQuery: vi.fn() }))

const OPUS_FRAME = {
  inputTokens: 12035,
  outputTokens: 2,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  costUSD: 0.06022500000000001,
}

afterEach(() => {
  delete process.env.DAGENTS_PRICE_OVERRIDES
})

describe('buildUsageReport（CLI 路径）', () => {
  it('真实结果帧 → 双命名平铺合计 + models 明细 + 厂商上报成本 + 真实主模型', () => {
    const report = buildUsageReport({
      'claude-opus-5': {
        inputTokens: OPUS_FRAME.inputTokens,
        outputTokens: OPUS_FRAME.outputTokens,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: OPUS_FRAME.costUSD,
      },
    })
    expect(report.model).toBe('claude-opus-5')
    expect(report.priced).toBe(true)
    expect(report.cost).toBeCloseTo(0.060225)
    expect(report.usage).toEqual({
      prompt_tokens: 12035,
      completion_tokens: 2,
      total_tokens: 12037,
      inputTokens: 12035,
      outputTokens: 2,
      cost: 0.06022500000000001,
      models: {
        'claude-opus-5': {
          inputTokens: 12035,
          outputTokens: 2,
          cost: 0.06022500000000001,
          basis: 'reported',
        },
      },
    })
  })

  it('缓存 token 单列，不进 total_tokens（token 预算口径不变）', () => {
    const report = buildUsageReport({
      sonnet: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 1000, cacheWriteTokens: 200 },
    })
    expect(report.usage).toMatchObject({
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
      cacheReadTokens: 1000,
      cacheWriteTokens: 200,
    })
    // 内置价格表：10×3 + 5×15 + 1000×0.3 + 200×3.75（USD / 1M）
    expect(report.cost).toBeCloseTo(0.000855)
    expect(report.usage?.models?.sonnet?.basis).toBe('table')
  })

  it('一次调用跨多个模型：主模型 = token 最多者，成本逐模型相加', () => {
    const report = buildUsageReport({
      'claude-haiku-x': { inputTokens: 300, outputTokens: 12, costUsd: 0.0004 },
      'claude-opus-5': { inputTokens: 12035, outputTokens: 2, costUsd: 0.060225 },
    })
    expect(report.model).toBe('claude-opus-5')
    expect(report.cost).toBeCloseTo(0.060625)
    expect(Object.keys(report.usage!.models!)).toEqual(['claude-haiku-x', 'claude-opus-5'])
  })

  it('任一模型未计价 → 整次调用不带 cost（部分价格不冒充全价）', () => {
    const report = buildUsageReport({
      'claude-opus-5': { inputTokens: 12035, outputTokens: 2, costUsd: 0.060225 },
      'some-future-model': { inputTokens: 50, outputTokens: 50 },
    })
    expect(report.priced).toBe(false)
    expect(report.cost).toBeNull()
    expect('cost' in report.usage!).toBe(false)
    // 已计价模型的明细仍然保留（价格表补齐后可回算）
    expect(report.usage?.models?.['claude-opus-5']?.cost).toBeCloseTo(0.060225)
    expect('cost' in report.usage!.models!['some-future-model']!).toBe(false)
  })

  it('环境变量覆写压过厂商上报金额（override）——env 在模块加载时解析一次', async () => {
    process.env.DAGENTS_PRICE_OVERRIDES = JSON.stringify({
      'claude-opus-5': { input: 0, output: 0 },
    })
    vi.resetModules()
    try {
      const fresh = await import('../lib/usage-report.js')
      const report = fresh.buildUsageReport({
        'claude-opus-5': { inputTokens: 12035, outputTokens: 2, costUsd: 0.06 },
      })
      expect(report.cost).toBe(0)
      expect(report.usage?.models?.['claude-opus-5']?.basis).toBe('override')
    } finally {
      vi.resetModules()
    }
  })

  it('零 token / 空入参 → 不产出 usage', () => {
    expect(buildUsageReport({})).toEqual({ usage: undefined, cost: null, priced: false })
    expect(buildUsageReport(undefined)).toEqual({ usage: undefined, cost: null, priced: false })
    expect(buildUsageReport({ a: { inputTokens: 0, outputTokens: 0 } })).toEqual({
      usage: undefined,
      cost: null,
      priced: false,
    })
  })
})

describe('priceOpenAiUsage（HTTP 路径）', () => {
  it('保留 snake_case 原样并追加 cost / models', () => {
    const usage = priceOpenAiUsage('gpt-4o', { prompt_tokens: 1000, completion_tokens: 100 })!
    expect(usage).toMatchObject({ prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 })
    // 不给 HTTP span 凭空造 camelCase 键（既有形状不变）
    expect('inputTokens' in usage).toBe(false)
    // gpt-4o：1000×2.5 + 100×10 = 0.0035
    expect(usage.cost).toBeCloseTo(0.0035)
    expect(usage.models?.['gpt-4o']).toMatchObject({
      inputTokens: 1000,
      outputTokens: 100,
      basis: 'table',
    })
  })

  it('模型不在价格表 / 没有模型身份 → token 照记、不计价', () => {
    const unknown = priceOpenAiUsage('e2e-mock', { prompt_tokens: 10, completion_tokens: 5 })!
    expect(unknown).toMatchObject({ prompt_tokens: 10, completion_tokens: 5 })
    expect('cost' in unknown).toBe(false)
    const anonymous = priceOpenAiUsage('', { prompt_tokens: 10, completion_tokens: 5 })!
    expect('cost' in anonymous).toBe(false)
  })

  it('没有 usage 块或没有任何计数 → undefined', () => {
    expect(priceOpenAiUsage('gpt-4o', undefined)).toBeUndefined()
    expect(priceOpenAiUsage('gpt-4o', {})).toBeUndefined()
  })
})
