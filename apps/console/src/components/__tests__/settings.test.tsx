/**
 * Settings view tests — every tab is live-wired (外观与语言 / 项目目录 /
 * LLM Provider / CLI 运行时 / 用量与成本 / 通知 / 审计日志) plus the honest
 * 「规划中」 page. 设计占位 tab（默认模型 / 预算配额 / 账户与团队 / 危险区）
 * 与其假数据 2026-11-30 全部撤下 —— 本套件同时钉住「它们不再出现」。
 *
 *   §1 tablist — the live tabs render with their accessible names and LLM
 *     Provider is the default-open tab; no placeholder tab, no 「未接入」.
 *   §2 switch — clicking a tab swaps the visible `<section>`; 规划中 lists the
 *     deferred areas; 通知 renders only the live notification card.
 *   §3 LLM Provider CRUD — list, new-provider modal and delete-confirm modal
 *     open/close against a stubbed `/api/llm-providers/*` fetch.
 *
 * The LLM Provider tab's fetch is stubbed via `globalThis.fetch` so the suite
 * runs without a gateway, mirroring the lab/flows-list pattern.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { rememberTemplateResume } from '@/lib/template-resume'

// 「继续创建」toast 动作用 router.push('/') 回首页（产品经理走查第 3 轮 P3-8）
const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/settings',
}))

// ─── fixtures ──────────────────────────────────────────────────────────────

/** The `/api/llm-providers` list payload — two providers, one active, one disabled. */
const PROVIDERS_FIXTURE = {
  success: true,
  data: {
    providers: [
      {
        id: 'p-001',
        directoryId: null,
        name: 'OpenAI 官方',
        providerType: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-ab••••••3f',
        defaultModel: 'gpt-4o',
        models: ['gpt-4o', 'gpt-4o-mini'],
        status: 'active',
        remark: null,
        createdAt: '2026-07-01T00:00:00Z',
        updatedAt: '2026-07-01T00:00:00Z',
      },
      {
        id: 'p-002',
        directoryId: null,
        name: 'DeepSeek 探索',
        providerType: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-cd••••••8c',
        defaultModel: 'deepseek-chat',
        models: ['deepseek-chat'],
        status: 'disabled',
        remark: '临时禁用',
        createdAt: '2026-07-02T00:00:00Z',
        updatedAt: '2026-07-02T00:00:00Z',
      },
    ],
  },
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

let originalFetch: typeof globalThis.fetch

// Stub `/api/llm-providers` (list), `/api/llm-providers/:id` (update/delete),
// and `/api/llm-providers/:id/test` (connection test) so the LLM Provider tab's
// mount effect resolves without a gateway. The stub records POSTs so the
// create-modal test can assert one landed with the right body.
const createdProviders: Array<{ name: string }> = []

beforeEach(() => {
  createdProviders.length = 0
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost')
    const path = url.pathname
    const method = init?.method ?? 'GET'

    // GET /api/llm-providers — the provider list.
    if (path === '/api/llm-providers' && method === 'GET') {
      return jsonResponse(PROVIDERS_FIXTURE)
    }
    // POST /api/llm-providers — create a provider. Echo back a created record.
    if (path === '/api/llm-providers' && method === 'POST') {
      const sent = init?.body
        ? (JSON.parse(init.body.toString()) as {
            name?: string
            providerType?: string
            baseUrl?: string
            defaultModel?: string
            remark?: string | null
          })
        : {}
      createdProviders.push({ name: sent.name ?? '(empty)' })
      return jsonResponse({
        success: true,
        data: {
          provider: {
            id: 'p-099',
            directoryId: null,
            name: sent.name ?? '(empty)',
            providerType: sent.providerType ?? 'openai',
            baseUrl: sent.baseUrl ?? '',
            apiKey: 'sk-xx••••••99',
            defaultModel: sent.defaultModel ?? '',
            models: [],
            status: 'active',
            remark: sent.remark ?? null,
            createdAt: '2026-07-26T00:00:00Z',
            updatedAt: '2026-07-26T00:00:00Z',
          },
        },
      })
    }
    return jsonResponse({ success: false, error: 'not found' }, 404)
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

// Imported lazily so the fetch stub above is in place before the view's mount
// effect fires (same guard the lab test uses). Wrapped in ToastProvider —
// the provider CRUD feedback moved from a local fake-toast div to the
// global toast system.
async function renderView(): Promise<void> {
  const { SettingsView } = await import('@/components/settings-view')
  const { ToastProvider } = await import('@/components/toast')
  render(
    <ToastProvider>
      <SettingsView />
    </ToastProvider>,
  )
}

// ─── §1 tablist ───────────────────────────────────────────────────────────────

describe('SettingsView — tablist（每个 tab 都接线；占位 tab 全部撤下）', () => {
  it('renders the live tabs plus the honest 规划中 page', async () => {
    await renderView()
    const names = ['LLM Provider', '通知', '规划中']
    for (const name of names) {
      expect(screen.getByRole('tab', { name })).toBeInTheDocument()
    }
    // 设计占位 tab 全部撤下（2026-11-30 收尾）：不再有假数据 tab 伪装成真功能
    for (const gone of ['默认模型', '预算配额', '账户团队', '危险区']) {
      expect(screen.queryByRole('tab', { name: gone })).not.toBeInTheDocument()
    }
    // 「未接入」降权后缀随占位机制一并消失
    expect(screen.queryByText('未接入')).not.toBeInTheDocument()
  })

  it('opens the LLM Provider tab by default', async () => {
    await renderView()
    const providerTab = screen.getByRole('tab', { name: 'LLM Provider' })
    expect(providerTab).toHaveAttribute('aria-selected', 'true')
    // The provider table is unique to the LLM Provider tab.
    expect(document.querySelector('.table-wrap')).not.toBeNull()
  })
})

// ─── §2 switch + per-tab DOM shape ──────────────────────────────────────────

describe('SettingsView — tab switch + per-tab shape', () => {
  it('switches to 规划中 and lists the deferred areas honestly', async () => {
    await renderView()
    fireEvent.click(screen.getByRole('tab', { name: '规划中' }))
    expect(screen.getByText('账户与团队（多用户协作）')).toBeInTheDocument()
    expect(screen.getByText('危险区（暂停全部 / 数据清理）')).toBeInTheDocument()
    // 预算配额 2026-12-26 落地为「用量与成本」里的花费上限——不再列为规划中
    expect(screen.queryByText(/预算与配额/)).not.toBeInTheDocument()
    // 占位假数据（假预算表 / 假成员名单 / 假模型分派表）必须不复存在
    expect(screen.queryByText('全平台预算')).not.toBeInTheDocument()
    expect(screen.queryByText('团队 · 38 成员')).not.toBeInTheDocument()
    expect(screen.queryByText('按角色分派')).not.toBeInTheDocument()
  })

  it('switches to 通知 and renders only the live desktop-notification card', async () => {
    await renderView()
    fireEvent.click(screen.getByRole('tab', { name: '通知' }))
    // 已接线的桌面通知与提示音卡片
    expect(screen.getByText('桌面通知与提示音')).toBeInTheDocument()
    expect(screen.getByText('桌面通知')).toBeInTheDocument()
    expect(screen.getByText('通知声音')).toBeInTheDocument()
    // 设计占位的通知事件 / 渠道死开关列表已撤下
    expect(screen.queryByText('通知事件')).not.toBeInTheDocument()
    expect(screen.queryByText('通知渠道')).not.toBeInTheDocument()
    expect(screen.queryByText('Run 失败')).not.toBeInTheDocument()
  })

  it('hides the LLM Provider table when a different tab is selected', async () => {
    await renderView()
    expect(document.querySelector('.table-wrap')).not.toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '通知' }))
    // LLM Provider section is conditionally rendered, so its table is gone.
    expect(document.querySelector('.table-wrap')).toBeNull()
  })
})

// ─── §3 LLM Provider CRUD (live-wired tab) ───────────────────────────────────

describe('SettingsView — LLM Provider tab CRUD', () => {
  it('lists providers from /api/llm-providers', async () => {
    await renderView()
    expect(await screen.findByText('OpenAI 官方')).toBeInTheDocument()
    expect(screen.getByText('DeepSeek 探索')).toBeInTheDocument()
    // The count chip reflects the fetched list.
    expect(screen.getByText(/2 \/ 2 个 Provider/)).toBeInTheDocument()
  })

  it('opens the new-provider modal and creates a provider via POST /api/llm-providers', async () => {
    await renderView()
    // Wait for the list to render first.
    expect(await screen.findByText('OpenAI 官方')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '+ 新建 Provider' }))
    // The modal form's name input.
    const nameInput = await screen.findByLabelText('名称 *')
    fireEvent.change(nameInput, { target: { value: 'Claude 官方' } })
    // Fill required fields (baseUrl + defaultModel).
    const baseUrlInput = screen.getByLabelText('Base URL *')
    fireEvent.change(baseUrlInput, { target: { value: 'https://api.anthropic.com' } })
    const defaultModelInput = screen.getByLabelText('默认模型 *')
    fireEvent.change(defaultModelInput, { target: { value: 'claude-sonnet-4-20250514' } })
    // Fill API key (required for create).
    const apiKeyInput = screen.getByLabelText('API Key *')
    fireEvent.change(apiKeyInput, { target: { value: 'sk-ant-test' } })

    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => {
      expect(createdProviders.some((p) => p.name === 'Claude 官方')).toBe(true)
    })
    // The success toast surfaces.
    expect(await screen.findByText(/已创建/)).toBeInTheDocument()
  })
})

// ─── CLI 运行时 tab（2026-11：kind 收敛到 claude / openclaw）────────────────

describe('SettingsView — CLI 运行时 tab', () => {
  /** Override the suite fetch stub for `/api/cli-runtimes` (gateway rows). */
  function stubRuntimes(runtimes: unknown[], deployment: 'native' | 'docker' = 'native'): void {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost')
      if (url.pathname === '/api/cli-runtimes') {
        return jsonResponse({ success: true, data: { runtimes, deployment } })
      }
      return jsonResponse({ success: false, error: 'not found' }, 404)
    }) as typeof globalThis.fetch
  }

  const CLAUDE = {
    kind: 'claude',
    binary: 'claude',
    available: true,
    path: '/usr/local/bin/claude',
  }
  const OPENCLAW = { kind: 'openclaw', binary: 'openclaw', available: false, path: null }

  async function openRuntimesTab(): Promise<HTMLElement> {
    await renderView()
    fireEvent.click(screen.getByRole('tab', { name: 'CLI 运行时' }))
    const section = screen.getByRole('region', { name: 'CLI 运行时' }) as HTMLElement
    // wait for the detection round-trip to settle (claude installed → running pill)
    await waitFor(() => expect(section.querySelector('.status.running')).not.toBeNull())
    return section
  }

  it('lists the two supported kinds with their live install status (no 分组 column)', async () => {
    stubRuntimes([CLAUDE, OPENCLAW])
    const section = await openRuntimesTab()
    // header + one row per supported kind
    expect(within(section).getAllByRole('row')).toHaveLength(3)
    expect(within(section).getByText('Claude')).toBeInTheDocument()
    expect(within(section).getByText('OpenClaw')).toBeInTheDocument()
    expect(within(section).getByText('已安装')).toBeInTheDocument()
    expect(within(section).getByText('未安装')).toBeInTheDocument()
    expect(within(section).getByText('/usr/local/bin/claude')).toBeInTheDocument()
    expect(within(section).getByText('1 个已安装')).toBeInTheDocument()
    for (const header of ['名称', '二进制', '协议', '状态', '说明']) {
      expect(within(section).getByRole('columnheader', { name: header })).toBeInTheDocument()
    }
    expect(within(section).queryByRole('columnheader', { name: '分组' })).not.toBeInTheDocument()
  })

  it('a gateway still reporting a removed kind adds no row and no installed count', async () => {
    stubRuntimes([
      CLAUDE,
      OPENCLAW,
      { kind: 'codex', binary: 'codex', available: true, path: '/usr/bin/codex' },
    ])
    const section = await openRuntimesTab()
    expect(within(section).getAllByRole('row')).toHaveLength(3)
    expect(within(section).queryByText('Codex')).not.toBeInTheDocument()
    expect(within(section).queryByText('/usr/bin/codex')).not.toBeInTheDocument()
    expect(within(section).getByText('1 个已安装')).toBeInTheDocument()
  })

  // ── 部署形态说明（2026-12-26）：网关在 Docker 里时，检测的是容器内的 PATH ──

  it('deployment = docker：表头上方多一段说明，指向 compose 里装 CLI 的做法', async () => {
    stubRuntimes([CLAUDE, OPENCLAW], 'docker')
    const section = await openRuntimesTab()
    const note = section.querySelector('.settings-docker-note')
    expect(note).not.toBeNull()
    expect(note).toHaveTextContent('Dagents 正运行在 Docker 容器里')
    expect(note).toHaveTextContent('DAGENTS_CLI_INSTALL')
    expect(within(section).getAllByRole('row')).toHaveLength(3) // 表格本身不受影响
  })

  it('deployment = native：没有这段说明（沉默即常态）', async () => {
    stubRuntimes([CLAUDE, OPENCLAW], 'native')
    const section = await openRuntimesTab()
    expect(section.querySelector('.settings-docker-note')).toBeNull()
  })
})

// ─── 产品经理走查第 3 轮（2026-12-31）─────────────────────────────────────────

describe('SettingsView — 产品经理走查第 3 轮', () => {
  /** 就绪状态的两个来源一起桩：Provider 清单 + CLI 检测。 */
  function stubReadiness(opts: { providers: unknown[]; cliAvailable: boolean }): void {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost')
      if (url.pathname === '/api/llm-providers') {
        return jsonResponse({ success: true, data: { providers: opts.providers } })
      }
      if (url.pathname === '/api/cli-runtimes') {
        return jsonResponse({
          success: true,
          data: {
            deployment: 'native',
            runtimes: [
              { kind: 'claude', binary: 'claude', available: opts.cliAvailable, path: null },
            ],
          },
        })
      }
      return jsonResponse({ success: false, error: 'not found' }, 404)
    }) as typeof globalThis.fetch
  }

  it('§4 tab 按钮带 id——「滚进视野」的锚点（此前恒为 null，手机上选中的 tab 在视口外）', async () => {
    await renderView()
    const keysTab = document.getElementById('keys')
    expect(keysTab).toBe(screen.getByRole('tab', { name: 'LLM Provider' }))
    fireEvent.click(screen.getByRole('tab', { name: '审计日志' }))
    const auditTab = document.getElementById('audit')
    expect(auditTab).toBe(screen.getByRole('tab', { name: '审计日志' }))
    expect(auditTab).toHaveAttribute('aria-selected', 'true')
    expect(keysTab).toHaveAttribute('aria-selected', 'false')
  })

  it('§2 Provider 空态：CLI 与 Provider 皆无 → 不说「不配置也能跑」，给「查看 CLI 运行时」并切过去', async () => {
    stubReadiness({ providers: [], cliAvailable: false })
    await renderView()
    expect(await screen.findByText(/先配一个 LLM Provider（或装好 CLI）才能跑/)).toBeInTheDocument()
    expect(screen.queryByText(/不配置也能跑/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '查看 CLI 运行时' }))
    expect(screen.getByRole('region', { name: 'CLI 运行时' })).toBeInTheDocument()
  })

  it('§2b Provider 空态：本机有 CLI → 保留「不配置也能跑」（这句此时是对的）', async () => {
    stubReadiness({ providers: [], cliAvailable: true })
    await renderView()
    expect(await screen.findByText(/不配置也能跑/)).toBeInTheDocument()
    expect(screen.queryByText(/才能跑/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '查看 CLI 运行时' })).not.toBeInTheDocument()
  })

  it('§5 CLI 运行时：未安装的行就地给安装命令 + 复制 + 指南；已安装的不出；容器里不出', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    const stub = (deployment: 'native' | 'docker'): void => {
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = new URL(
          typeof input === 'string' ? input : input.toString(),
          'http://localhost',
        )
        if (url.pathname === '/api/cli-runtimes') {
          return jsonResponse({
            success: true,
            data: {
              deployment,
              runtimes: [
                {
                  kind: 'claude',
                  binary: 'claude',
                  available: true,
                  path: '/usr/local/bin/claude',
                },
                { kind: 'openclaw', binary: 'openclaw', available: false, path: null },
              ],
            },
          })
        }
        return jsonResponse({ success: false, error: 'not found' }, 404)
      }) as typeof globalThis.fetch
    }

    stub('native')
    await renderView()
    fireEvent.click(screen.getByRole('tab', { name: 'CLI 运行时' }))
    const section = screen.getByRole('region', { name: 'CLI 运行时' })
    const openclaw = await waitFor(() => {
      const el = section.querySelector('[data-testid="cli-install-openclaw"]')
      expect(el).not.toBeNull()
      return el as HTMLElement
    })
    expect(openclaw).toHaveTextContent('npm install -g openclaw@latest')
    const guide = within(openclaw).getByRole('link', { name: /安装指南/ })
    expect(guide).toHaveAttribute('href', 'https://docs.openclaw.ai/install')
    expect(guide).toHaveAttribute('target', '_blank')
    // 已安装的 claude 不出安装行
    expect(section.querySelector('[data-testid="cli-install-claude"]')).toBeNull()
    // 复制 → 写剪贴板 → 回执「已复制」
    fireEvent.click(within(openclaw).getByRole('button', { name: '复制' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('npm install -g openclaw@latest'))
    expect(await within(openclaw).findByText('已复制')).toBeInTheDocument()
    // 另一条路：不装 CLI 也能跑 → 切回 Provider tab
    fireEvent.click(screen.getByRole('button', { name: '去配 LLM Provider' }))
    expect(screen.getByRole('tab', { name: 'LLM Provider' })).toHaveAttribute(
      'aria-selected',
      'true',
    )

    // 容器里检测的是容器 PATH：装法在 compose 里（上方说明），不出安装行
    cleanup()
    stub('docker')
    await renderView()
    fireEvent.click(screen.getByRole('tab', { name: 'CLI 运行时' }))
    const dockerSection = screen.getByRole('region', { name: 'CLI 运行时' })
    await waitFor(() => expect(dockerSection.querySelector('.settings-docker-note')).not.toBeNull())
    expect(dockerSection.querySelector('[data-testid="cli-install-openclaw"]')).toBeNull()
    expect(screen.queryByRole('button', { name: '去配 LLM Provider' })).not.toBeInTheDocument()
  })

  it('§8 从模板确认框点「去设置」来配的：保存成功的 toast 带「继续创建」→ 回首页；没有待续的模板就不带', async () => {
    rememberTemplateResume('tpl-weekly', '周报')
    await renderView()
    expect(await screen.findByText('OpenAI 官方')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '+ 新建 Provider' }))
    fireEvent.change(await screen.findByLabelText('名称 *'), { target: { value: '续建测试' } })
    fireEvent.change(screen.getByLabelText('Base URL *'), {
      target: { value: 'https://api.example.com' },
    })
    fireEvent.change(screen.getByLabelText('默认模型 *'), { target: { value: 'm-1' } })
    fireEvent.change(screen.getByLabelText('API Key *'), { target: { value: 'sk-test' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(await screen.findByText(/已创建/)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: '继续创建' }))
    expect(pushMock).toHaveBeenCalledWith('/')
  })
})
