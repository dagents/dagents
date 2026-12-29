/**
 * lib/format 的时间与 token 格式（挑刺客户第 5 轮）。
 *
 * P3-8：绝对时间跨年才带年份——保留期关掉（`DAGENTS_RETENTION_DAYS=0`）的实例里，去年
 * 12 月的运行与今年 12 月的运行此前都显示成「12/28 20:33」。同年内保持紧凑的「月-日 时:分」。
 * P2-1：`formatTokens` 是 token 计数的单源（小写 k、M 档），usage-summary 只是 re-export。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { formatDateTime, formatTokens, timeAgo } from '@/lib/format'
import { formatTokens as viaUsageSummary } from '@/lib/usage-summary'

const t = (key: string, params?: Record<string, string | number>): string =>
  params ? key.replace('{n}', String(params.n)) : key

const iso = (y: number, m: number, d: number, h = 12, min = 0): string =>
  new Date(y, m - 1, d, h, min).toISOString()

afterEach(() => {
  vi.useRealTimers()
})

describe('timeAgo / formatDateTime：跨年才带年份', () => {
  it('「现在」是 2026-12-29：去年的 12/28 带年份，今年 11/14 不带', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 29, 12, 0))
    const lastYear = timeAgo(iso(2025, 12, 28, 20, 33), t)
    const thisYear = timeAgo(iso(2026, 11, 14, 20, 36), t)
    expect(lastYear).toMatch(/2025/)
    expect(lastYear).toMatch(/20:33/)
    expect(thisYear).not.toMatch(/2026/)
    expect(thisYear).toMatch(/20:36/)
    // 绝对兜底只在 7 天之外生效；一周内仍是相对时间
    expect(timeAgo(iso(2026, 12, 26, 12, 0), t)).toBe('3 天前')
  })

  it('formatDateTime 同一口径（运行 / 日志表的日期列）', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 29, 12, 0))
    expect(formatDateTime(iso(2025, 12, 28, 20, 33))).toMatch(/2025/)
    expect(formatDateTime(iso(2026, 12, 28, 9, 4))).not.toMatch(/2026/)
    expect(formatDateTime(iso(2026, 12, 28, 9, 4))).toMatch(/09:04/) // 24 小时制不漂成 09:04 PM
    expect(formatDateTime('not a date')).toBe('not a date')
  })

  it('时间格式在两个年份的 1 月 1 日边界上不串（跨年当天）', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2027, 0, 1, 0, 5))
    const yesterday = timeAgo(iso(2026, 12, 31, 23, 30), t)
    expect(yesterday).toBe('35 分钟前') // 一周内：相对时间，与年份无关
    expect(timeAgo(iso(2026, 12, 20, 8, 0), t)).toMatch(/2026/)
  })
})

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
