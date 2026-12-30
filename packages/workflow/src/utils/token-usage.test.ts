import { describe, it, expect } from 'vitest'
import { addTokenUsage, hasTokenCounters, tokenUsageCost } from './token-usage.js'
import type { ITokenUsage } from '../types/index.js'

/**
 * 用量加总单源的行为契约（案例盈利轮）：计数器逐键相加、models 按模型合并、
 * 成本只在两侧都计价时传播。钉死的是此前手写三键相加丢掉的东西——
 * 双命名（结果面板徽章读 inputTokens/outputTokens）、缓存 token、成本。
 */

const priced = (input: number, output: number, cost: number): ITokenUsage => ({
  prompt_tokens: input,
  completion_tokens: output,
  total_tokens: input + output,
  inputTokens: input,
  outputTokens: output,
  cost,
})

describe('addTokenUsage — 计数器', () => {
  it('任一侧缺席原样返回另一侧', () => {
    const u = priced(10, 5, 0.01)
    expect(addTokenUsage(undefined, u)).toEqual(u)
    expect(addTokenUsage(u, undefined)).toBe(u)
    expect(addTokenUsage(undefined, undefined)).toBeUndefined()
  })

  it('双命名计数器都相加（第二次调用不再丢掉 inputTokens / outputTokens）', () => {
    const out = addTokenUsage(priced(10, 5, 0.01), priced(7, 2, 0.02))!
    expect(out.prompt_tokens).toBe(17)
    expect(out.completion_tokens).toBe(7)
    expect(out.total_tokens).toBe(24)
    expect(out.inputTokens).toBe(17)
    expect(out.outputTokens).toBe(7)
  })

  it('缓存 token 相加；两侧都没有的键不凭空产出', () => {
    const a: ITokenUsage = { inputTokens: 3, outputTokens: 1, cacheReadTokens: 100 }
    const b: ITokenUsage = {
      inputTokens: 4,
      outputTokens: 1,
      cacheReadTokens: 50,
      cacheWriteTokens: 20,
    }
    const out = addTokenUsage(a, b)!
    expect(out.cacheReadTokens).toBe(150)
    expect(out.cacheWriteTokens).toBe(20)
    // 只有 snake_case 的一侧不会给 camelCase 造 0 键
    const snakeOnly = addTokenUsage({ prompt_tokens: 1, completion_tokens: 1 }, undefined)!
    expect(snakeOnly.inputTokens).toBeUndefined()
  })

  it('非数 / 非有限值按缺席处理', () => {
    const out = addTokenUsage(
      { inputTokens: Number.NaN, outputTokens: 2 },
      { inputTokens: 3, outputTokens: Number.POSITIVE_INFINITY },
    )!
    expect(out.inputTokens).toBe(3)
    expect(out.outputTokens).toBe(2)
  })
})

describe('addTokenUsage — 成本的诚实传播', () => {
  it('两侧都计价 → 成本相加', () => {
    expect(addTokenUsage(priced(10, 5, 0.01), priced(7, 2, 0.02))!.cost).toBeCloseTo(0.03)
  })

  it('一侧有 token 但未计价 → 整体未计价（不产出 cost 键）', () => {
    const out = addTokenUsage(priced(10, 5, 0.01), { inputTokens: 5, outputTokens: 5 })!
    expect('cost' in out).toBe(false)
    expect(tokenUsageCost(out)).toBeNull()
  })

  it('没有 token 的一侧不拖累已计价的一侧', () => {
    const out = addTokenUsage(priced(10, 5, 0.01), {})!
    expect(out.cost).toBeCloseTo(0.01)
  })

  it('两侧都没有金额时不凭空造出 cost: 0', () => {
    const out = addTokenUsage(
      { inputTokens: 1, outputTokens: 1 },
      { inputTokens: 1, outputTokens: 1 },
    )!
    expect('cost' in out).toBe(false)
  })

  it('models 按模型名合并：数值相加、成本同规则、basis 冲突记 mixed', () => {
    const a: ITokenUsage = {
      inputTokens: 10,
      outputTokens: 1,
      cost: 0.05,
      models: {
        'm-big': { inputTokens: 10, outputTokens: 1, cost: 0.05, basis: 'reported' },
      },
    }
    const b: ITokenUsage = {
      inputTokens: 3,
      outputTokens: 2,
      cost: 0.01,
      models: {
        'm-big': { inputTokens: 3, outputTokens: 2, cost: 0.01, basis: 'table' },
        'm-small': { inputTokens: 0, outputTokens: 0, cost: 0, basis: 'reported' },
      },
    }
    const models = addTokenUsage(a, b)!.models!
    expect(models['m-big']).toMatchObject({ inputTokens: 13, outputTokens: 3, basis: 'mixed' })
    expect(models['m-big']!.cost).toBeCloseTo(0.06)
    expect(models['m-small']).toMatchObject({ cost: 0, basis: 'reported' })
  })

  it('models 里有 token 却未计价的模型 → 该模型条目与顶层都不带 cost', () => {
    const out = addTokenUsage(
      {
        inputTokens: 4,
        outputTokens: 0,
        cost: 0.01,
        models: { a: { inputTokens: 4, outputTokens: 0, cost: 0.01 } },
      },
      { inputTokens: 6, outputTokens: 0, models: { b: { inputTokens: 6, outputTokens: 0 } } },
    )!
    expect('cost' in out).toBe(false)
    expect('cost' in out.models!.b).toBe(false)
  })
})

describe('hasTokenCounters / tokenUsageCost', () => {
  it('有 token 的判定看输入/输出，不看缓存', () => {
    expect(hasTokenCounters(undefined)).toBe(false)
    expect(hasTokenCounters({ cacheReadTokens: 99 })).toBe(false)
    expect(hasTokenCounters({ prompt_tokens: 1 })).toBe(true)
    expect(hasTokenCounters({ outputTokens: 1 })).toBe(true)
  })

  it('成本只认有限的非负数', () => {
    expect(tokenUsageCost(undefined)).toBeNull()
    expect(tokenUsageCost({})).toBeNull()
    expect(tokenUsageCost({ cost: -1 })).toBeNull()
    expect(tokenUsageCost({ cost: Number.NaN })).toBeNull()
    expect(tokenUsageCost({ cost: 0 })).toBe(0)
    expect(tokenUsageCost({ cost: 0.5 })).toBe(0.5)
  })
})
