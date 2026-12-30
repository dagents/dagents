import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WebhookDialog } from '@/components/canvas/webhook-dialog'
import type { FlowWebhook } from '@/lib/flow-triggers'

/**
 * WebhookDialog（画布「Webhook」）组件测试 —— token 的「只显示一次」生命周期：
 *   §1 关着不渲染、不发请求
 *   §2 未配置 → 启用 → PUT 铸 token → 揭示面板（path + curl + 只显示一次警示）
 *   §3 已配置的 GET 不带 token：不揭示，说明「只显示一次」
 *   §4 停用（不 rotate：库内哈希保留）→ 已停用 + 409 提示
 *   §5 重新生成 token（confirm → PUT rotate → 新地址揭示）
 *   §6 目录：首配沿用记忆值；已配置时改动显式保存
 *   §7 删除 → 回到未配置
 *   §8 复制（剪贴板）
 */

const FLOW = '11111111-1111-4111-8111-111111111111'
const DIRS = [
  { id: 'd1', path: '/p1', name: 'Dir One' },
  { id: 'd2', path: '/p2', name: 'Dir Two' },
]

vi.mock('@/components/use-directories', () => ({
  useDirectories: () => ({
    directories: DIRS,
    loading: false,
    error: null,
    reload: vi.fn(),
    upsert: vi.fn(),
  }),
}))

interface Call {
  url: URL
  method: string
  body: string
}

interface Gateway {
  webhook: (Omit<FlowWebhook, 'token' | 'path'> & { token: string }) | null
  mints: number
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function stored(
  partial: Partial<NonNullable<Gateway['webhook']>> = {},
): NonNullable<Gateway['webhook']> {
  return {
    flowId: FLOW,
    enabled: true,
    directoryId: null,
    lastTriggeredAt: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    token: 'OLDTOKEN',
    ...partial,
  }
}

function installGateway(initial: Gateway['webhook'] = null): { gw: Gateway; calls: Call[] } {
  const gw: Gateway = { webhook: initial, mints: 0 }
  const calls: Call[] = []
  const publicView = (w: NonNullable<Gateway['webhook']>) => ({
    flowId: w.flowId,
    enabled: w.enabled,
    directoryId: w.directoryId,
    lastTriggeredAt: w.lastTriggeredAt,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      const body = typeof init?.body === 'string' ? init.body : ''
      calls.push({ url, method, body })
      if (url.pathname !== `/api/workflows/${FLOW}/webhook`) {
        return json({ success: false, error: `stub miss ${method} ${url.pathname}` }, 404)
      }
      if (method === 'GET') {
        return json({
          success: true,
          data: { webhook: gw.webhook ? publicView(gw.webhook) : null },
        })
      }
      if (method === 'PUT') {
        const parsed = JSON.parse(body) as {
          enabled: boolean
          directoryId?: string | null
          rotate?: boolean
        }
        const mint = !gw.webhook || parsed.rotate === true
        if (mint) gw.mints += 1
        const token = mint ? `TOKEN-${String(gw.mints).padStart(4, '0')}` : gw.webhook!.token
        gw.webhook = {
          flowId: FLOW,
          enabled: parsed.enabled,
          directoryId: parsed.directoryId ?? gw.webhook?.directoryId ?? null,
          lastTriggeredAt: gw.webhook?.lastTriggeredAt ?? null,
          createdAt: gw.webhook?.createdAt ?? '2026-11-02T00:00:00.000Z',
          updatedAt: '2026-11-02T00:00:00.000Z',
          token,
        }
        const view = publicView(gw.webhook)
        return json({
          success: true,
          data: {
            webhook: mint ? { ...view, token, path: `/api/v1/hooks/${token}` } : view,
          },
        })
      }
      if (method === 'DELETE') {
        if (!gw.webhook) return json({ success: false, error: 'webhook not configured' }, 404)
        gw.webhook = null
        return json({ success: true, data: { flowId: FLOW, deleted: true } })
      }
      return json({ success: false, error: 'nope' }, 405)
    }),
  )
  return { gw, calls }
}

const puts = (calls: Call[]) => calls.filter((c) => c.method === 'PUT')

beforeEach(() => {
  localStorage.removeItem('dagents.canvas.runDir')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('WebhookDialog — §1 开合', () => {
  it('open=false：不渲染、不发请求', () => {
    const { calls } = installGateway(stored())
    const { container } = render(
      <WebhookDialog open={false} onClose={() => {}} flowId={FLOW} flowName="F" />,
    )
    expect(container).toBeEmptyDOMElement()
    expect(calls).toHaveLength(0)
  })
})

describe('WebhookDialog — §2 首次启用 = 铸 token', () => {
  it('未配置 → 点「启用 Webhook」→ PUT → 已启用 + 揭示面板（path / curl / 只显示一次警示）', async () => {
    const { gw, calls } = installGateway()
    const onChanged = vi.fn()
    const user = userEvent.setup()
    render(
      <WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" onChanged={onChanged} />,
    )
    await screen.findByText('未配置')
    expect(screen.queryByTestId('webhook-reveal')).not.toBeInTheDocument()
    expect(screen.getByText(/启用后得到一个地址/)).toBeInTheDocument()

    await user.click(screen.getByTestId('webhook-enable'))
    const reveal = await screen.findByTestId('webhook-reveal')
    expect(screen.getByTestId('webhook-state')).toHaveTextContent('已启用')
    expect(screen.getByTestId('webhook-state')).toHaveAttribute('data-state', 'enabled')
    expect(screen.getByTestId('webhook-path')).toHaveTextContent('/api/v1/hooks/TOKEN-0001')
    const curl = screen.getByTestId('webhook-curl').textContent ?? ''
    expect(curl).toBe(
      `curl -X POST http://127.0.0.1:8080/api/v1/hooks/TOKEN-0001 -H 'content-type: application/json' -H 'Idempotency-Key: <事件唯一 ID>' -d '{"input":"…"}'`,
    )
    expect(within(reveal).getByRole('alert')).toHaveTextContent('只显示这一次')
    expect(within(reveal).getByText(/本机默认 http:\/\/127\.0\.0\.1:8080/)).toBeInTheDocument()

    expect(puts(calls)).toHaveLength(1)
    // 目录缺省不再是「无目录」：没有记忆值时取清单第一个（2026-12-26 产品走查——
    // 此前钩子触发的运行会在网关程序自己的目录里读写文件）
    expect(JSON.parse(puts(calls)[0]!.body)).toEqual({ enabled: true, directoryId: 'd1' })
    expect(gw.mints).toBe(1)
    expect(onChanged).toHaveBeenCalled()
    // 启用后底部主按钮退场（改由开关控制）
    expect(screen.queryByTestId('webhook-enable')).not.toBeInTheDocument()
  })

  it('首次启用沿用画布记住的运行目录', async () => {
    localStorage.setItem('dagents.canvas.runDir', 'd2')
    const { calls } = installGateway()
    const user = userEvent.setup()
    render(<WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('未配置')
    expect(screen.getByLabelText('项目目录')).toHaveValue('d2')
    await user.click(screen.getByTestId('webhook-enable'))
    await screen.findByTestId('webhook-reveal')
    expect(JSON.parse(puts(calls)[0]!.body)).toEqual({ enabled: true, directoryId: 'd2' })
  })
})

describe('WebhookDialog — §3 已配置（GET 永不带 token）', () => {
  it('开关为开、不揭示、说明只显示一次；上次触发时间可见', async () => {
    installGateway(stored({ lastTriggeredAt: '2026-11-01T00:00:00.000Z' }))
    render(<WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('已启用')
    expect(screen.getByTestId('webhook-enabled')).toBeChecked()
    expect(screen.queryByTestId('webhook-reveal')).not.toBeInTheDocument()
    expect(screen.getByTestId('webhook-path-hidden')).toHaveTextContent('只显示一次')
    expect(screen.getByTestId('webhook-last-triggered')).toBeInTheDocument()
    expect(screen.getByTestId('webhook-rotate')).toBeInTheDocument()
    // 调用约定常驻（挑刺客户第 3 轮：此前只在创建那一刻的面板里）：幂等 / 限流说明 +
    // 不含真 token 的调用示例（占位符）+ 请求体映射
    expect(screen.getByTestId('webhook-guard-note')).toHaveTextContent('只起跑一次')
    expect(screen.getByTestId('webhook-guard-note')).toHaveTextContent('每分钟至多 30 次')
    const template = screen.getByTestId('webhook-curl-template').textContent ?? ''
    expect(template).toContain('/api/v1/hooks/<token>')
    expect(template).toContain('Idempotency-Key')
    expect(template).not.toMatch(/hooks\/\?[^<\s]/) // 占位符之外没有真 token
    expect(screen.queryByTestId('webhook-curl')).not.toBeInTheDocument()
  })

  it('从未触发如实显示', async () => {
    installGateway(stored())
    render(<WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('已启用')
    expect(screen.getByTestId('webhook-last-triggered')).toHaveTextContent('尚未触发')
  })
})

describe('WebhookDialog — §4 停用 / §5 重新生成', () => {
  it('关掉开关 → PUT { enabled:false }（不带 rotate）→ 已停用 + 409 提示', async () => {
    const { gw, calls } = installGateway(stored())
    const user = userEvent.setup()
    render(<WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('已启用')
    await user.click(screen.getByTestId('webhook-enabled'))
    await screen.findByText('已停用')
    expect(screen.getByTestId('webhook-state')).toHaveAttribute('data-state', 'disabled')
    expect(screen.getByTestId('webhook-path-hidden')).toHaveTextContent('409')
    expect(JSON.parse(puts(calls)[0]!.body)).toEqual({ enabled: false })
    expect(gw.mints).toBe(0)
  })

  it('重新生成 token：confirm 反悔不发请求；确认 → PUT rotate → 新地址揭示', async () => {
    const { gw, calls } = installGateway(stored())
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const user = userEvent.setup()
    render(<WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('已启用')
    await user.click(screen.getByTestId('webhook-rotate'))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(puts(calls)).toHaveLength(0)

    await user.click(screen.getByTestId('webhook-rotate'))
    await screen.findByTestId('webhook-reveal')
    expect(screen.getByTestId('webhook-path')).toHaveTextContent('/api/v1/hooks/TOKEN-0001')
    expect(JSON.parse(puts(calls)[0]!.body)).toEqual({ enabled: true, rotate: true })
    expect(gw.mints).toBe(1)
  })
})

describe('WebhookDialog — §6 目录', () => {
  it('已配置：改目录 → 出现「保存目录」→ PUT { enabled, directoryId } → 按钮消失', async () => {
    const { calls } = installGateway(stored())
    const user = userEvent.setup()
    render(<WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('已启用')
    expect(screen.queryByRole('button', { name: '保存目录' })).not.toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('项目目录'), 'd1')
    await user.click(screen.getByRole('button', { name: '保存目录' }))
    await waitFor(() =>
      expect(JSON.parse(puts(calls)[0]!.body)).toEqual({ enabled: true, directoryId: 'd1' }),
    )
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '保存目录' })).not.toBeInTheDocument(),
    )
  })
})

describe('WebhookDialog — §7 删除 / §8 复制', () => {
  it('删除：confirm → DELETE → 回到未配置，「启用 Webhook」按钮回来', async () => {
    const { gw, calls } = installGateway(stored())
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('已启用')
    await user.click(screen.getByTestId('webhook-delete'))
    await screen.findByText('未配置')
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true)
    expect(gw.webhook).toBeNull()
    expect(screen.getByTestId('webhook-enable')).toBeInTheDocument()
    expect(screen.queryByTestId('webhook-rotate')).not.toBeInTheDocument()
  })

  it('复制 curl 示例：写入剪贴板，按钮短暂翻成「已复制」', async () => {
    installGateway()
    // userEvent.setup() 会给 navigator.clipboard 装它自己的替身 —— 我们的桩要装在它之后
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('未配置')
    await user.click(screen.getByTestId('webhook-enable'))
    await screen.findByTestId('webhook-reveal')
    await user.click(screen.getByRole('button', { name: '复制 curl 示例' }))
    expect(writeText).toHaveBeenCalledWith(
      `curl -X POST http://127.0.0.1:8080/api/v1/hooks/TOKEN-0001 -H 'content-type: application/json' -H 'Idempotency-Key: <事件唯一 ID>' -d '{"input":"…"}'`,
    )
    expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument()
  })

  it('剪贴板不可用时不炸（地址仍可手动选中复制）', async () => {
    installGateway()
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    render(<WebhookDialog open onClose={() => {}} flowId={FLOW} flowName="F" />)
    await screen.findByText('未配置')
    await user.click(screen.getByTestId('webhook-enable'))
    await screen.findByTestId('webhook-reveal')
    await user.click(screen.getByRole('button', { name: '复制地址' }))
    expect(screen.getByRole('button', { name: '复制地址' })).toBeInTheDocument()
  })
})
