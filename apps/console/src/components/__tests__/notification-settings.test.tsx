import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NotificationSettings } from '@/components/notification-settings'
import { I18nProvider } from '@/i18n'

/**
 * NotificationSettings（设置 → 通知）：三个桌面通知开关 + 站外通知块
 * （案例盈利轮 R3：网关 DAGENTS_RUN_WEBHOOK_URL 的状态面与「发送测试事件」）。
 */

function stubFetch(opts: { config?: unknown; testStatus?: number } = {}) {
  const calls: Array<{ path: string; method: string }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      calls.push({ path: url.pathname, method })
      if (url.pathname === '/api/run-events/config') {
        return new Response(JSON.stringify({ success: true, data: opts.config }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.pathname === '/api/run-events/test') {
        const status = opts.testStatus ?? 200
        return new Response(
          JSON.stringify(
            status === 200
              ? { success: true, data: { delivered: true } }
              : { success: false, error: 'nope' },
          ),
          { status, headers: { 'content-type': 'application/json' } },
        )
      }
      return new Response(JSON.stringify({ success: false, error: 'stub miss' }), { status: 404 })
    }),
  )
  return calls
}

function renderSettings() {
  return render(
    <I18nProvider>
      <NotificationSettings />
    </I18nProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.removeItem('dagents:notification-settings')
})

describe('NotificationSettings — 站外通知', () => {
  it('已配置：显示目标 host（不显示完整 URL）与签名标记，「发送测试事件」打到 /api/run-events/test', async () => {
    const calls = stubFetch({
      config: { configured: true, urlHost: 'hooks.example.com', signed: true },
    })
    renderSettings()
    const status = await screen.findByTestId('run-events-status')
    expect(status).toHaveTextContent('hooks.example.com')
    expect(status).toHaveTextContent('HMAC')
    // 配置后不再显示「怎么配置」的提示
    expect(screen.queryByText(/DAGENTS_RUN_WEBHOOK_SECRET 启用签名/)).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: '发送测试事件' }))
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/api/run-events/test' && c.method === 'POST')).toBe(
        true,
      ),
    )
    expect(await screen.findByText('测试事件已送达')).toBeInTheDocument()
  })

  it('未配置：状态「未配置」+ 环境变量提示，没有测试按钮', async () => {
    stubFetch({ config: { configured: false, urlHost: null, signed: false } })
    renderSettings()
    expect(await screen.findByTestId('run-events-status')).toHaveTextContent('未配置')
    expect(screen.getByText(/DAGENTS_RUN_WEBHOOK_URL/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '发送测试事件' })).toBeNull()
  })

  it('测试投递失败：如实提示看网关日志', async () => {
    stubFetch({
      config: { configured: true, urlHost: 'hooks.example.com', signed: false },
      testStatus: 502,
    })
    renderSettings()
    await userEvent.click(await screen.findByRole('button', { name: '发送测试事件' }))
    expect(await screen.findByText('测试事件投递失败——查看网关日志')).toBeInTheDocument()
  })

  it('三个桌面通知开关仍在（站外块不新增开关行）', async () => {
    stubFetch({ config: { configured: false, urlHost: null, signed: false } })
    const { container } = renderSettings()
    await screen.findByTestId('run-events-status')
    expect(container.querySelectorAll('.notif-toggle-row')).toHaveLength(3)
  })
})
