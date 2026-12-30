import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NotificationSettings } from '@/components/notification-settings'
import { I18nProvider } from '@/i18n'
import type { RunEventsConfig } from '@/lib/run-events'

/**
 * NotificationSettings（设置 → 通知）：三个桌面通知开关 + 站外通知块。
 *
 * 站外块自 2026-12-26 起是一张可保存的表单（此前只有一行「去改网关 .env 并
 * 重启」的提示——桌面形态下用户碰不到那个文件）：状态行 + 地址 / 签名密钥
 * 输入 + 保存 / 清除。配置存数据库（库优先、环境变量兜底），保存立即生效。
 */

const UNCONFIGURED: RunEventsConfig = {
  configured: false,
  urlHost: null,
  signed: false,
  source: null,
}

interface StubOpts {
  config?: RunEventsConfig
  testStatus?: number
  /** PUT 被网关拒绝时给状态码与原因（如 400 + 地址不合法）。 */
  putReject?: { status: number; error: string }
}

function stubFetch(opts: StubOpts = {}) {
  const calls: Array<{ path: string; method: string; body: unknown }> = []
  let config: RunEventsConfig = opts.config ?? UNCONFIGURED
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined
      calls.push({ path: url.pathname, method, body })
      const json = (status: number, payload: unknown): Response =>
        new Response(JSON.stringify(payload), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      if (url.pathname === '/api/run-events/config' && method === 'GET') {
        return json(200, { success: true, data: config })
      }
      if (url.pathname === '/api/run-events/config' && method === 'PUT') {
        if (opts.putReject)
          return json(opts.putReject.status, { success: false, error: opts.putReject.error })
        const put = (body ?? {}) as { url?: string; secret?: string }
        if (put.url === '') {
          config = UNCONFIGURED
        } else if (put.url !== undefined) {
          config = {
            configured: true,
            urlHost: new URL(put.url).host,
            signed: Boolean(put.secret),
            source: 'db',
          }
        } else {
          config = { ...config, signed: Boolean(put.secret) }
        }
        return json(200, { success: true, data: config })
      }
      if (url.pathname === '/api/run-events/test') {
        const status = opts.testStatus ?? 200
        return json(
          status,
          status === 200
            ? { success: true, data: { delivered: true } }
            : { success: false, error: 'nope' },
        )
      }
      return json(404, { success: false, error: 'stub miss' })
    }),
  )
  return calls
}

const puts = (calls: Array<{ path: string; method: string; body: unknown }>): unknown[] =>
  calls.filter((c) => c.path === '/api/run-events/config' && c.method === 'PUT').map((c) => c.body)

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
  it('说明文案列全四类事件——含「定时任务没起来」（产品经理走查第 3 轮 P3-6，此前漏了最值钱的那条）', async () => {
    stubFetch()
    renderSettings()
    await screen.findByTestId('run-events-status')
    const desc = screen.getByText(/推送到一个 Webhook/)
    expect(desc).toHaveTextContent('完成、失败、等待输入，以及定时任务没起来')
  })

  it('已配置（设置页保存的）：显示目标 host 与签名标记，可发送测试事件与清除', async () => {
    const calls = stubFetch({
      config: { configured: true, urlHost: 'hooks.example.com', signed: true, source: 'db' },
    })
    renderSettings()
    const status = await screen.findByTestId('run-events-status')
    expect(status).toHaveTextContent('hooks.example.com')
    expect(status).toHaveTextContent('HMAC')
    expect(screen.queryByTestId('run-events-env-note')).toBeNull()
    expect(screen.getByRole('button', { name: '清除' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '发送测试事件' }))
    await waitFor(() =>
      expect(calls.some((c) => c.path === '/api/run-events/test' && c.method === 'POST')).toBe(
        true,
      ),
    )
    expect(await screen.findByText('测试事件已送达')).toBeInTheDocument()
  })

  it('未配置：状态「未配置」、没有测试与清除；填地址保存 → PUT 到 /config，状态随之更新', async () => {
    const calls = stubFetch()
    renderSettings()
    expect(await screen.findByTestId('run-events-status')).toHaveTextContent('未配置')
    expect(screen.queryByRole('button', { name: '发送测试事件' })).toBeNull()
    expect(screen.queryByRole('button', { name: '清除' })).toBeNull()
    // 不再让用户去改网关 .env
    expect(screen.queryByText(/\.env/)).toBeNull()

    const save = screen.getByRole('button', { name: '保存' })
    expect(save).toBeDisabled()
    await userEvent.type(
      screen.getByLabelText('Webhook 地址'),
      'https://hooks.example.com/t/secret-path-token',
    )
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    expect(await screen.findByText('站外通知已保存')).toBeInTheDocument()
    expect(puts(calls)).toEqual([{ url: 'https://hooks.example.com/t/secret-path-token' }])
    expect(screen.getByTestId('run-events-status')).toHaveTextContent('hooks.example.com')
    // 完整地址不进界面（路径段常被当凭证用）
    expect(document.body.textContent).not.toContain('secret-path-token')
  })

  it('只填签名密钥：只发 secret（地址省略 = 网关保持现有）', async () => {
    const calls = stubFetch({
      config: { configured: true, urlHost: 'hooks.example.com', signed: false, source: 'db' },
    })
    renderSettings()
    await screen.findByTestId('run-events-status')
    await userEvent.type(screen.getByLabelText('签名密钥（可选）'), 'k2')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(puts(calls)).toEqual([{ secret: 'k2' }]))
  })

  it('已设置签名密钥时密钥框不回填，占位说明「已设置」', async () => {
    stubFetch({
      config: { configured: true, urlHost: 'hooks.example.com', signed: true, source: 'db' },
    })
    renderSettings()
    await screen.findByTestId('run-events-status')
    const secret = screen.getByLabelText('签名密钥（可选）') as HTMLInputElement
    expect(secret.value).toBe('')
    expect(secret.placeholder).toBe('已设置（不修改请留空）')
  })

  it('配置来自网关环境变量：明说「保存后以这里为准」，没有清除按钮（清不到环境变量）', async () => {
    stubFetch({
      config: { configured: true, urlHost: 'env.example.com', signed: false, source: 'env' },
    })
    renderSettings()
    expect(await screen.findByTestId('run-events-env-note')).toHaveTextContent('以这里为准')
    expect(screen.queryByRole('button', { name: '清除' })).toBeNull()
  })

  it('网关拒绝保存：把原因说给用户（地址不合法）', async () => {
    stubFetch({ putReject: { status: 400, error: '地址必须以 http:// 或 https:// 开头' } })
    renderSettings()
    await screen.findByTestId('run-events-status')
    await userEvent.type(screen.getByLabelText('Webhook 地址'), 'file:///etc/passwd')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText('地址必须以 http:// 或 https:// 开头')).toBeInTheDocument()
  })

  it('清除：PUT 空地址，状态回到未配置', async () => {
    const calls = stubFetch({
      config: { configured: true, urlHost: 'hooks.example.com', signed: true, source: 'db' },
    })
    renderSettings()
    await screen.findByTestId('run-events-status')
    await userEvent.click(screen.getByRole('button', { name: '清除' }))
    expect(await screen.findByText('已清除保存的配置')).toBeInTheDocument()
    expect(puts(calls)).toEqual([{ url: '' }])
    expect(screen.getByTestId('run-events-status')).toHaveTextContent('未配置')
  })

  it('测试投递失败：如实提示看网关日志', async () => {
    stubFetch({
      config: { configured: true, urlHost: 'hooks.example.com', signed: false, source: 'db' },
      testStatus: 502,
    })
    renderSettings()
    await userEvent.click(await screen.findByRole('button', { name: '发送测试事件' }))
    expect(await screen.findByText('测试事件投递失败——查看网关日志')).toBeInTheDocument()
  })

  it('三个桌面通知开关仍在（站外块不新增开关行）', async () => {
    stubFetch()
    const { container } = renderSettings()
    await screen.findByTestId('run-events-status')
    expect(container.querySelectorAll('.notif-toggle-row')).toHaveLength(3)
  })
})
