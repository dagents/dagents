import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  BUDGET_USD_MAX,
  budgetPct,
  fetchBudget,
  formatLimit,
  formatSpend,
  limitInputValue,
  parseLimitInput,
  resetsAtMessage,
  saveBudgetLimits,
} from '@/lib/budget'

/**
 * lib/budget —— 花费上限的纯展示变换与薄 fetch（设置 → 用量与成本）。
 * 输入框与上限的互转、进度百分比、恢复时刻的人话在这里钉住；fetch 走
 * lib/api 的 apiFetch（信封解包 + ApiError 文案契约）。
 */

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('parseLimitInput', () => {
  it('空串 = 不限（null）', () => {
    expect(parseLimitInput('')).toBeNull()
    expect(parseLimitInput('   ')).toBeNull()
  })

  it('合法的非负数字原样；0 照收', () => {
    expect(parseLimitInput('5')).toBe(5)
    expect(parseLimitInput(' 12.5 ')).toBe(12.5)
    expect(parseLimitInput('0')).toBe(0)
    expect(parseLimitInput(String(BUDGET_USD_MAX))).toBe(BUDGET_USD_MAX)
  })

  it('负数 / 非数字 / 超上限 / NaN → invalid', () => {
    expect(parseLimitInput('-1')).toBe('invalid')
    expect(parseLimitInput('abc')).toBe('invalid')
    expect(parseLimitInput('1e9')).toBe('invalid')
    expect(parseLimitInput('$5')).toBe('invalid')
    expect(parseLimitInput('Infinity')).toBe('invalid')
  })
})

describe('limitInputValue', () => {
  it('不限给空串；数字去掉浮点噪音', () => {
    expect(limitInputValue(null)).toBe('')
    expect(limitInputValue(5)).toBe('5')
    expect(limitInputValue(12.5)).toBe('12.5')
    expect(limitInputValue(0)).toBe('0')
  })
})

describe('formatLimit', () => {
  it('按用户填的样子显示，至多两位小数', () => {
    expect(formatLimit(5)).toBe('$5')
    expect(formatLimit(12.5)).toBe('$12.5')
    expect(formatLimit(0)).toBe('$0')
    expect(formatLimit(7.256)).toBe('$7.26')
  })
})

describe('formatSpend', () => {
  it('零显示 $0.00；其余沿用账单的精确口径', () => {
    expect(formatSpend(0)).toBe('$0.00')
    expect(formatSpend(1.2345)).toBe('$1.2345')
    expect(formatSpend(123.456)).toBe('$123.46')
  })
})

describe('budgetPct', () => {
  it('没设上限 → null（界面不画进度）', () => {
    expect(budgetPct(null, 100)).toBeNull()
  })

  it('按比例、封顶 100；上限 0 时花过就是满格', () => {
    expect(budgetPct(10, 2.5)).toBe(25)
    expect(budgetPct(5, 5)).toBe(100)
    expect(budgetPct(5, 50)).toBe(100)
    expect(budgetPct(0, 0)).toBe(0)
    expect(budgetPct(0, 0.01)).toBe(100)
  })
})

describe('resetsAtMessage', () => {
  // 固定「现在」：2026-12-26 21:30 本地时间
  const now = new Date(2026, 11, 26, 21, 30, 0)

  it('今天之内 → 时刻 + 恢复', () => {
    const msg = resetsAtMessage(new Date(2026, 11, 26, 23, 45).toISOString(), now)
    expect(msg).toEqual({ key: '{time} 恢复', params: { time: '23:45' } })
  })

  it('跨天 / 跨月 → 日期 + 时刻 + 恢复', () => {
    expect(resetsAtMessage(new Date(2026, 11, 27, 0, 0).toISOString(), now)).toEqual({
      key: '{date} {time} 恢复',
      params: { date: '12-27', time: '00:00' },
    })
    expect(resetsAtMessage(new Date(2027, 0, 1, 0, 0).toISOString(), now)).toEqual({
      key: '{date} {time} 恢复',
      params: { date: '01-01', time: '00:00' },
    })
  })

  it('没设上限的窗口说「重新计数」而不是「恢复」', () => {
    expect(resetsAtMessage(new Date(2026, 11, 27, 0, 0).toISOString(), now, 'recount')).toEqual({
      key: '{date} {time} 重新计数',
      params: { date: '12-27', time: '00:00' },
    })
    expect(resetsAtMessage(new Date(2026, 11, 26, 23, 45).toISOString(), now, 'recount')).toEqual({
      key: '{time} 重新计数',
      params: { time: '23:45' },
    })
    expect(resetsAtMessage(new Date(now.getTime() + 30_000).toISOString(), now, 'recount')).toEqual(
      { key: '即将重新计数', params: {} },
    )
  })

  it('不到一分钟 / 已过 / 坏值 → 即将恢复', () => {
    expect(resetsAtMessage(new Date(now.getTime() + 30_000).toISOString(), now)).toEqual({
      key: '即将恢复',
      params: {},
    })
    expect(resetsAtMessage(new Date(now.getTime() - 3_600_000).toISOString(), now).key).toBe(
      '即将恢复',
    )
    expect(resetsAtMessage('not a date', now).key).toBe('即将恢复')
  })
})

describe('fetch 包装', () => {
  it('fetchBudget：GET /api/budget，解信封', async () => {
    const data = {
      limits: { dailyUsd: null, monthlyUsd: null },
      todayUsd: 0,
      monthUsd: 0,
      exceeded: null,
      unpricedEvents: 0,
      resetsAt: { day: '2026-12-27T00:00:00.000Z', month: '2027-01-01T00:00:00.000Z' },
    }
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, data }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)
    expect(await fetchBudget()).toEqual(data)
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/budget',
      expect.objectContaining({ cache: 'no-store' }),
    )
  })

  it('saveBudgetLimits：PUT /api/budget，JSON 体原样', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            success: true,
            data: {
              limits: { dailyUsd: 5, monthlyUsd: null },
              status: { exceeded: null },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const res = await saveBudgetLimits({ dailyUsd: 5 })
    expect(res.limits).toEqual({ dailyUsd: 5, monthlyUsd: null })
    const [path, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(path).toBe('/api/budget')
    expect(init.method).toBe('PUT')
    expect(JSON.parse(init.body as string)).toEqual({ dailyUsd: 5 })
  })

  it('网关 400 → ApiError(400)，文案带状态码与网关原因', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              success: false,
              error: '上限须是 0 到 1000000 之间的美元金额（留空 = 不限）',
            }),
            { status: 400, headers: { 'content-type': 'application/json' } },
          ),
      ),
    )
    await expect(saveBudgetLimits({ dailyUsd: -1 })).rejects.toMatchObject({
      name: 'ApiError',
      status: 400,
      message: expect.stringContaining('留空 = 不限'),
    })
  })
})
