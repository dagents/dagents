/**
 * lib/format 的时间与 token 格式（挑刺客户第 5 轮）。
 *
 * P2-1：`formatTokens` 是 token 计数的单源（小写 k、M 档），usage-summary 只是 re-export。
 */
import { describe, it, expect } from 'vitest'
import { formatTokens } from '@/lib/format'
import { formatTokens as viaUsageSummary } from '@/lib/usage-summary'

describe('formatTokens：单源', () => {
  it('k / M 两档、空值 —、非有限 —', () => {
    expect(formatTokens(0)).toBe('0')
    expect(formatTokens(42)).toBe('42')
    expect(formatTokens(999)).toBe('999')
    expect(formatTokens(1_000)).toBe('1.0k')
    expect(formatTokens(12_340)).toBe('12.3k')
    expect(formatTokens(999_999)).toBe('1000.0k')
    expect(formatTokens(1_000_000)).toBe('1.0M')
    expect(formatTokens(1_800_000)).toBe('1.8M')
    expect(formatTokens(null)).toBe('—')
    expect(formatTokens(undefined)).toBe('—')
    expect(formatTokens(Number.NaN)).toBe('—')
  })

  it('usage-summary 导出的是同一个函数（不是第二套）', () => {
    expect(viaUsageSummary).toBe(formatTokens)
  })
})
