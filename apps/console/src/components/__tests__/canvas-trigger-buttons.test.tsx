import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CanvasTriggerButtons } from '@/components/canvas/canvas-trigger-buttons'

/**
 * CanvasTriggerButtons（画布顶栏「定时 / Webhook」入口）：
 *   §1 指示点 —— 存在启用中的调度 / Webhook 才亮（各一枚，互不相干）
 *   §2 点击开对应对话框；Esc 关闭；关着时对话框不发请求
 *
 * 两个对话框本体的行为各有单测（schedule-dialog / webhook-dialog）。
 */

const FLOW = '11111111-1111-4111-8111-111111111111'

vi.mock('@/components/use-directories', () => ({
  useDirectories: () => ({
    directories: [],
    loading: false,
    error: null,
    reload: vi.fn(),
    upsert: vi.fn(),
  }),
}))

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function stubTriggers(opts: {
  schedules: Array<{ id: string; enabled: boolean }>
  webhook: { enabled: boolean } | null
}): string[] {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
      calls.push(url.pathname)
      if (url.pathname.endsWith('/schedules')) {
        return json({
          success: true,
          data: {
            schedules: opts.schedules.map((s) => ({
              id: s.id,
              flowId: FLOW,
              name: '',
              cron: '0 9 * * *',
              timezone: '',
              input: null,
              directoryId: null,
              enabled: s.enabled,
              nextRunAt: s.enabled ? '2026-12-01T01:00:00.000Z' : null,
              lastRunAt: null,
              lastRunId: null,
              lastStatus: null,
              lastError: null,
              createdAt: '2026-11-01T00:00:00.000Z',
              updatedAt: '2026-11-01T00:00:00.000Z',
            })),
          },
        })
      }
      if (url.pathname.endsWith('/webhook')) {
        return json({
          success: true,
          data: {
            webhook: opts.webhook
              ? {
                  flowId: FLOW,
                  enabled: opts.webhook.enabled,
                  directoryId: null,
                  lastTriggeredAt: null,
                  createdAt: '2026-11-01T00:00:00.000Z',
                  updatedAt: '2026-11-01T00:00:00.000Z',
                }
              : null,
          },
        })
      }
      return json({ success: false, error: 'stub miss' }, 404)
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('CanvasTriggerButtons — §1 指示点', () => {
  it('两个按钮在位（定时 / Webhook）；未触发前对话框不发请求', async () => {
    const calls = stubTriggers({ schedules: [], webhook: null })
    const user = userEvent.setup()
    render(<CanvasTriggerButtons flowId={FLOW} flowName="F" />)
    const schedule = screen.getByTestId('canvas-schedule-btn')
    const webhook = screen.getByTestId('canvas-webhook-btn')
    expect(schedule).toHaveTextContent('定时')
    expect(webhook).toHaveTextContent('Webhook')
    // 挂载只拉指示点的两个 GET，不碰预览 / 写接口
    expect(calls.every((p) => p.endsWith('/schedules') || p.endsWith('/webhook'))).toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(schedule)
    expect(screen.getByRole('dialog', { name: '定时触发' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Webhook 触发' })).not.toBeInTheDocument()
  })

  it('没有任何启用中的配置：两枚点都不亮', async () => {
    stubTriggers({ schedules: [{ id: 's1', enabled: false }], webhook: { enabled: false } })
    render(<CanvasTriggerButtons flowId={FLOW} flowName="F" />)
    await Promise.resolve()
    await Promise.resolve()
    expect(document.querySelector('.canvas-trigger-dot')).toBeNull()
  })

  it('有启用中的调度 / Webhook：对应按钮亮点，另一个不受影响', async () => {
    stubTriggers({
      schedules: [
        { id: 's1', enabled: false },
        { id: 's2', enabled: true },
      ],
      webhook: { enabled: true },
    })
    render(<CanvasTriggerButtons flowId={FLOW} flowName="F" />)
    expect(await screen.findByTitle('有启用中的定时配置')).toBeInTheDocument()
    expect(
      screen.getByTestId('canvas-schedule-btn').querySelector('.canvas-trigger-dot'),
    ).not.toBeNull()
    expect(
      screen.getByTestId('canvas-webhook-btn').querySelector('.canvas-trigger-dot'),
    ).not.toBeNull()
    expect(screen.getByTitle('Webhook 已启用')).toBeInTheDocument()
  })
})

describe('CanvasTriggerButtons — §2 开合', () => {
  it('Webhook 按钮开 Webhook 对话框；Esc 关闭', async () => {
    stubTriggers({ schedules: [], webhook: null })
    const user = userEvent.setup()
    render(<CanvasTriggerButtons flowId={FLOW} flowName="F" />)
    await user.click(screen.getByTestId('canvas-webhook-btn'))
    const dialog = await screen.findByRole('dialog', { name: 'Webhook 触发' })
    expect(within(dialog).getByText('未配置')).toBeInTheDocument()
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})
