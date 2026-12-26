import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BudgetSettings } from '@/components/budget-settings'
import { I18nProvider } from '@/i18n'
import type { BudgetStatus } from '@/lib/budget'

/**
 * BudgetSettings（设置 → 用量与成本 的「花费上限」卡，2026-12-26 产品走查）：
 * 读数与表单同屏——今日 / 本月已花、超限横幅、两个上限输入与保存。
 * 数据面是 GET/PUT /api/budget（BFF 薄代理），这里用 fetch 桩钉住请求体形状。
 */

// 重置时刻相对「现在」取：组件对一分钟之内的时刻改口说「即将」，写死的日期一过当天就红
//（2026-12-27 零点后实测）。一小时后 / 四十天后落在「今天」还是「以后」都满足下面的断言。
const RESETS_DAY = new Date(Date.now() + 3_600_000).toISOString()
const RESETS_MONTH = new Date(Date.now() + 40 * 86_400_000).toISOString()

function status(over: Partial<BudgetStatus> = {}): BudgetStatus {
  return {
    limits: { dailyUsd: 5, monthlyUsd: null },
    todayUsd: 1.2345,
    monthUsd: 12.5,
    exceeded: null,
    unpricedEvents: 0,
    resetsAt: { day: RESETS_DAY, month: RESETS_MONTH },
    ...over,
  }
}

interface Stub {
  calls: Array<{ path: string; method: string; body: unknown }>
  current: BudgetStatus
  /** PUT 被网关拒绝时给状态码与原因。 */
  putReject?: { status: number; error: string }
  /** GET 失败（网关不可达）。 */
  getFail?: boolean
}

function stubFetch(initial: BudgetStatus = status()): Stub {
  const stub: Stub = { calls: [], current: initial }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined
      stub.calls.push({ path: url.pathname, method, body })
      const json = (code: number, payload: unknown): Response =>
        new Response(JSON.stringify(payload), {
          status: code,
          headers: { 'content-type': 'application/json' },
        })
      if (url.pathname !== '/api/budget') return json(404, { success: false, error: 'stub miss' })
      if (method === 'GET') {
        return stub.getFail
          ? json(502, { success: false, error: 'gateway unavailable' })
          : json(200, { success: true, data: stub.current })
      }
      if (method === 'PUT') {
        if (stub.putReject)
          return json(stub.putReject.status, { success: false, error: stub.putReject.error })
        const put = (body ?? {}) as { dailyUsd?: number | null; monthlyUsd?: number | null }
        stub.current = {
          ...stub.current,
          limits: { dailyUsd: put.dailyUsd ?? null, monthlyUsd: put.monthlyUsd ?? null },
        }
        return json(200, {
          success: true,
          data: { limits: stub.current.limits, status: stub.current },
        })
      }
      return json(405, { success: false, error: 'nope' })
    }),
  )
  return stub
}

const puts = (s: Stub) => s.calls.filter((c) => c.method === 'PUT')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('BudgetSettings', () => {
  it('读数：今日 / 本月已花与上限同屏；没设上限的窗口写「不限」；没超限不出横幅', async () => {
    stubFetch()
    render(
      <I18nProvider>
        <BudgetSettings />
      </I18nProvider>,
    )
    expect(await screen.findByTestId('budget-window-day')).toHaveAttribute('data-over', 'false')
    expect(screen.getByTestId('budget-window-day')).toHaveTextContent('今日已花')
    expect(screen.getByTestId('budget-window-day')).toHaveTextContent('$1.2345')
    expect(screen.getByTestId('budget-window-day')).toHaveTextContent('$5')
    expect(screen.getByTestId('budget-window-month')).toHaveTextContent('不限')
    // 没设上限的窗口说「重新计数」，设了的才说「恢复」
    expect(screen.getByTestId('budget-window-month')).toHaveTextContent('重新计数')
    expect(screen.getByTestId('budget-window-day')).not.toHaveTextContent('重新计数')
    expect(screen.getByTestId('budget-window-day')).toHaveTextContent(/\d{2}:\d{2} 恢复/)
    expect(screen.queryByTestId('budget-banner')).toBeNull()
    // 表单初值来自上限：设了的回填，没设的留空
    expect(screen.getByLabelText('每日上限（美元）')).toHaveValue(5)
    expect(screen.getByLabelText('每月上限（美元）')).toHaveValue(null)
    // 没改动时保存钮不可点
    expect(screen.getByTestId('budget-save')).toBeDisabled()
  })

  it('改动上限 → 保存可点 → PUT 两项都带（留空 = null）→ 读数随响应更新', async () => {
    const stub = stubFetch()
    const user = userEvent.setup()
    render(
      <I18nProvider>
        <BudgetSettings />
      </I18nProvider>,
    )
    await screen.findByTestId('budget-window-day')
    await user.clear(screen.getByLabelText('每日上限（美元）'))
    await user.type(screen.getByLabelText('每日上限（美元）'), '10')
    await user.type(screen.getByLabelText('每月上限（美元）'), '200')
    expect(screen.getByTestId('budget-save')).toBeEnabled()

    await user.click(screen.getByTestId('budget-save'))
    await waitFor(() => expect(puts(stub)).toHaveLength(1))
    expect(puts(stub)[0]!.body).toEqual({ dailyUsd: 10, monthlyUsd: 200 })
    await waitFor(() => expect(screen.getByTestId('budget-window-month')).toHaveTextContent('$200'))
    expect(screen.getByTestId('budget-save')).toBeDisabled()
  })

  it('把上限清空 → 保存 → PUT null（= 不限）', async () => {
    const stub = stubFetch()
    const user = userEvent.setup()
    render(
      <I18nProvider>
        <BudgetSettings />
      </I18nProvider>,
    )
    await screen.findByTestId('budget-window-day')
    await user.clear(screen.getByLabelText('每日上限（美元）'))
    await user.click(screen.getByTestId('budget-save'))
    await waitFor(() => expect(puts(stub)).toHaveLength(1))
    expect(puts(stub)[0]!.body).toEqual({ dailyUsd: null, monthlyUsd: null })
    await waitFor(() => expect(screen.getByTestId('budget-window-day')).toHaveTextContent('不限'))
  })

  it('负数 → 行内报错、不发请求', async () => {
    const stub = stubFetch()
    const user = userEvent.setup()
    render(
      <I18nProvider>
        <BudgetSettings />
      </I18nProvider>,
    )
    await screen.findByTestId('budget-window-day')
    await user.clear(screen.getByLabelText('每日上限（美元）'))
    await user.type(screen.getByLabelText('每日上限（美元）'), '-1')
    await user.click(screen.getByTestId('budget-save'))
    expect(await screen.findByRole('alert')).toHaveTextContent('上限须是不小于 0 的美元金额')
    expect(puts(stub)).toHaveLength(0)
  })

  it('网关拒绝保存 → 原因原样显示在表单里', async () => {
    const stub = stubFetch()
    stub.putReject = { status: 400, error: '上限须是 0 到 1000000 之间的美元金额（留空 = 不限）' }
    const user = userEvent.setup()
    render(
      <I18nProvider>
        <BudgetSettings />
      </I18nProvider>,
    )
    await screen.findByTestId('budget-window-day')
    await user.type(screen.getByLabelText('每月上限（美元）'), '50')
    await user.click(screen.getByTestId('budget-save'))
    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent('留空 = 不限')
  })

  it('超限：横幅说清窗口、已花 / 上限、恢复时刻、在途不受影响；对应窗口标红', async () => {
    stubFetch(
      status({
        exceeded: {
          window: 'day',
          limitUsd: 5,
          spentUsd: 5.32,
          resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
        todayUsd: 5.32,
        unpricedEvents: 3,
      }),
    )
    render(
      <I18nProvider>
        <BudgetSettings />
      </I18nProvider>,
    )
    const banner = await screen.findByTestId('budget-banner')
    expect(banner).toHaveTextContent('今日花费上限已到：已花 $5.32，上限 $5')
    expect(banner).toHaveTextContent('新的运行暂停起跑')
    expect(banner).toHaveTextContent('在途的运行不受影响')
    expect(banner).toHaveTextContent(/(\d{2}:\d{2} 恢复|即将恢复)/)
    expect(screen.getByTestId('budget-window-day')).toHaveAttribute('data-over', 'true')
    expect(screen.getByTestId('budget-window-month')).toHaveAttribute('data-over', 'false')
    // 有未计价的用量 → 如实说已花是下限
    expect(screen.getByText(/3 条未计价的用量未计入/)).toBeInTheDocument()
    expect(screen.getByTestId('budget-settings')).toHaveAttribute('data-state', 'exceeded')
  })

  it('口径说明常驻：留空 / 填 0、只拦新的起跑、按网关本地日历', async () => {
    stubFetch()
    render(
      <I18nProvider>
        <BudgetSettings />
      </I18nProvider>,
    )
    await screen.findByTestId('budget-window-day')
    expect(screen.getByText('留空 = 不限；填 0 = 一律不起新的付费运行。')).toBeInTheDocument()
    expect(screen.getByText(/只拦新的起跑/)).toBeInTheDocument()
    expect(screen.getByText('按网关本地日历计，到点自动恢复。')).toBeInTheDocument()
  })

  it('读失败 → 报错 + 重试；重试成功后读数回来', async () => {
    const stub = stubFetch()
    stub.getFail = true
    const user = userEvent.setup()
    render(
      <I18nProvider>
        <BudgetSettings />
      </I18nProvider>,
    )
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByText(/读取失败/)).toBeInTheDocument()
    stub.getFail = false
    await user.click(within(alert).getByRole('button', { name: '重试' }))
    expect(await screen.findByTestId('budget-window-day')).toBeInTheDocument()
  })
})
