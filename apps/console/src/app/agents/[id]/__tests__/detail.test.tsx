/**
 * Agent-detail page tests.
 *
 * Pins the `/agents/[id]` page after the 2026-11 daemon / browser-terminal
 * removal and the 2026-11-30 lifecycle-status / activity retirement:
 *   - the pure derivations (`derivePageModel` / `runtimeLabel`) — the render
 *     model is a pure function of one agent payload;
 *   - the left `.inspector` (identity head + presence + 属性 rows + Skills
 *     chips — no「当前任务」, no 状态 / 并发 / 负责人) and the right `.overview`
 *     2-tab tablist (Instructions / Skills) with click + keyboard panel
 *     switching;
 *   - the「活动」tab (KPI row + sparkline) is gone even when the wire still
 *     carries `activity` / `runCount` / `failCount` — the gateway never
 *     updates them, so they only ever rendered zeros;
 *   - a legacy row whose kind is retired renders a neutral「不支持的类型」chip
 *     carrying the raw kind — no crash, no rewrite into a runnable kind;
 *   - exactly one request per load (`/api/agents/:id`) — no logs endpoint, no
 *     WS listener, no polling.
 *
 * ## Fixtures
 *
 * The COMPONENT tests stub `globalThis.fetch` to return the gateway DTO shape
 * (`{ data: { agent } }`), so `fetchAgentDetail`'s real row-mapping runs
 * end-to-end. The 404 / 500 stubs drive the not-found card and the retryable
 * error card (`agent detail failed (404)…` is what the view keys off).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  type AgentDto,
  UNSUPPORTED_KIND,
  mapDtoToCatalogAgent,
  referencesFromDeleteResponse,
} from '@/lib/agents-catalog'
import { derivePageModel, runtimeLabel } from '@/lib/agent-detail'
import { AgentDetailView } from '@/components/agent-detail-view'

// Mock next/navigation useRouter (used by AgentDetailView for delete/archive redirects)
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
}))

/** The daemon-era columns the gateway STILL sends on the agent but never
 *  updates. Spliced into stubs to prove the page ignores them. */
const DAEMON_ERA_WIRE_FIELDS = {
  status: 'running',
  activity: [{ total: 4, ok: 3, fail: 1 }],
  runCount: 4,
  failCount: 1,
}

/** One gateway DTO — the fields the console reads off `GET /api/v1/agents/:id`
 *  (the wire shape also carries `DAEMON_ERA_WIRE_FIELDS`). */
function dto(overrides: Partial<AgentDto> = {}): AgentDto {
  return {
    id: 'agent_01HFK',
    name: '论文阅读 · reader-04',
    kind: 'claude',
    roles: ['reader', 'analysis'],
    instructions: '阅读论文并抽取核心论点、方法、可复现实验清单。',
    skills: [],
    visibility: 'workspace',
    concurrency: 1,
    model: '',
    runtime: '',
    owner: 'local',
    availability: 'online',
    summary: '阅读论文并抽取核心论点、方法、可复现实验清单。',
    flow: null,
    inputSchema: '{pdf_uri, focus?}',
    outputSchema: '{summary, claims[], refs[]}',
    created: '2026-05-12T03:20:00Z',
    lastActiveDays: 0,
    capability: {
      summary: '阅读论文并抽取核心论点、方法、可复现实验清单。',
      tags: ['reader', 'analysis'],
      inputSchema: '{pdf_uri, focus?}',
      outputSchema: '{summary, claims[], refs[]}',
    },
    ...overrides,
  }
}

describe('pure derivations', () => {
  it('runtimeLabel: stored runtime wins, else the kind binary, else —', () => {
    expect(runtimeLabel('inline', 'claude')).toBe('inline')
    expect(runtimeLabel('', 'claude')).toBe('claude')
    expect(runtimeLabel('', 'openclaw')).toBe('openclaw')
    expect(runtimeLabel('', UNSUPPORTED_KIND)).toBe('—')
  })

  it('derivePageModel maps the agents-row columns and honest fallbacks', () => {
    const m = derivePageModel(
      mapDtoToCatalogAgent(
        dto({
          concurrency: 2,
          model: 'claude-sonnet-4-5',
          skills: ['agent-reach'],
        }),
      ),
    )
    expect(m.kind).toBe('claude')
    expect(m.rawKind).toBe('claude')
    expect(m.availability).toBe('online')
    expect(m.visibility).toBe('workspace')
    expect(m.model).toBe('claude-sonnet-4-5')
    expect(m.runtime).toBe('claude')
    expect(m.skills).toEqual(['agent-reach'])
  })

  it('derivePageModel falls back to roles for skills, — for unset columns, and the prompt placeholder', () => {
    const m = derivePageModel(mapDtoToCatalogAgent(dto()))
    expect(m.skills).toEqual(['reader', 'analysis']) // skills unset → roles
    expect(m.model).toBe('—')
    expect(m.inputSchema).toBe('{pdf_uri, focus?}')
    expect(m.instructions).toContain('阅读论文')
    const empty = derivePageModel(
      mapDtoToCatalogAgent(
        dto({
          instructions: '',
          model: '',
          inputSchema: '',
          outputSchema: '',
          summary: '',
        }),
      ),
    )
    expect(empty.instructions).toBe('（未设置提示词）')
    expect(empty.model).toBe('—')
    expect(empty.inputSchema).toBe('—')
    expect(empty.outputSchema).toBe('—')
    expect(empty.summary).toBe('—')
  })

  it('derivePageModel carries no status / owner / concurrency / activity (retired 2026-11-30)', () => {
    // 网关照发这些列（status 恒 idle、activity 恒空）—— 页面模型上一个都不留
    const m = derivePageModel(
      mapDtoToCatalogAgent({ ...dto(), ...DAEMON_ERA_WIRE_FIELDS } as AgentDto),
    )
    for (const key of ['status', 'owner', 'concurrency', 'activity', 'runCount', 'failCount']) {
      expect(m).not.toHaveProperty(key)
    }
    // 其余列照常映射
    expect(m.model).toBe('—')
    expect(m.runtime).toBe('claude')
  })
})

describe('AgentDetailView — inspector + tabs', () => {
  let originalFetch: typeof globalThis.fetch
  /** 每次请求的 URL（断言「只打 /api/agents/:id」用）。 */
  let requestedUrls: string[]
  /** PATCH 调用记录（Skills 导入保存断言用）。 */
  let patchCalls: Array<{ url: string; body: unknown }>

  /** Install a fetch stub serving the given agent DTO (and the skills catalog). */
  function stubAgent(payload: unknown = { agent: dto() }, status = 200): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      requestedUrls.push(url)
      if (init?.method === 'PATCH') {
        patchCalls.push({ url, body: JSON.parse(String(init.body)) })
        return new Response(
          JSON.stringify({ success: true, data: { id: 'agent_01HFK', updated: true } }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        )
      }
      if (url.includes('/api/skills')) {
        // Skills tab 的本地技能目录（gateway 注册表摘要）
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              skills: [
                { name: 'agent-reach', description: '全网信息检索', source: 'user-agents' },
                { name: 'gstack', description: '无头浏览器 QA', source: 'user-agents' },
              ],
              roots: [],
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (status !== 200) {
        return new Response(JSON.stringify({ success: false, error: 'agent not found' }), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ success: true, data: payload }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof globalThis.fetch
  }

  beforeEach(() => {
    originalFetch = globalThis.fetch
    requestedUrls = []
    patchCalls = []
    stubAgent()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('renders the .detail-layout with .inspector (left) + .overview (right)', async () => {
    const { container } = render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    expect(container.querySelector('.detail-layout')).not.toBeNull()
    expect(container.querySelector('.inspector')).not.toBeNull()
    expect(container.querySelector('.overview')).not.toBeNull()
  })

  it('loads exactly once from /api/agents/:id — no logs endpoint', async () => {
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')
    // 详情 + 「使用它的流程」的引用扫描（2026-12-31 产品经理走查第 2 轮 P2-2）各一次，没有别的端点
    expect([...requestedUrls].sort()).toEqual(
      ['/api/agents/agent_01HFK', '/api/agents/agent_01HFK/references'].sort(),
    )
  })

  it('inspector renders identity head, presence, 属性 rows and Skills chips — no current-task block', async () => {
    render(<AgentDetailView id="agent_01HFK" />)
    const ins = await screen.findByText('论文阅读 · reader-04')
    const inspector = ins.closest('.inspector')! as HTMLElement

    // identity name + summary + kind chip
    expect(within(inspector).getByText('论文阅读 · reader-04')).toBeInTheDocument()
    expect(within(inspector).getByText(/阅读论文并抽取核心论点/)).toBeInTheDocument()
    expect(inspector.querySelector('.kind-badge')).toHaveTextContent('Claude')
    // presence: the gateway's kind-derived availability
    expect(within(inspector).getByText('在线')).toBeInTheDocument()
    // 属性 rows — 状态 / 并发 / 负责人 retired 2026-11-30
    for (const label of ['Agent ID', '类型', '模型', '运行时', '可见性', '创建于']) {
      expect(within(inspector).getByText(label)).toBeInTheDocument()
    }
    for (const label of ['状态', '并发', '负责人']) {
      expect(within(inspector).queryByText(label)).not.toBeInTheDocument()
    }
    expect(within(inspector).getByText('工作区')).toBeInTheDocument()
    // Skills chip rail falls back to the role tags (skills unset)
    expect(within(inspector).getByText('reader')).toBeInTheDocument()
    expect(within(inspector).getByText('analysis')).toBeInTheDocument()
    // 派遣上下文已删：没有「当前任务」小节，也没有浏览器终端的交互式会话入口
    expect(within(inspector).queryByText('当前任务')).not.toBeInTheDocument()
    expect(screen.queryByText('交互式会话')).not.toBeInTheDocument()
  })

  it('Instructions tab is selected by default; the 活动 tab + KPI row are gone', async () => {
    const { container } = render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    expect(screen.getByRole('tab', { name: '指令' })).toHaveAttribute('aria-selected', 'true')
    // Instructions panel surfaces the system prompt + 能力描述符 label
    const overview = within(container.querySelector('.overview') as HTMLElement)
    expect(overview.getByText('系统提示词')).toBeInTheDocument()
    expect(overview.getByText('能力描述符')).toBeInTheDocument()
    expect(overview.getByText(/阅读论文并抽取核心论点、方法/)).toBeInTheDocument()
    // 活动 tab 及其全部文案 / DOM 一并不复存在
    expect(screen.queryByRole('tab', { name: '活动' })).not.toBeInTheDocument()
    for (const copy of [
      '30 天总运行',
      '成功率',
      '失败次数',
      '运行趋势（30 天）',
      '30 天前',
      '暂无活动',
    ]) {
      expect(screen.queryByText(copy)).not.toBeInTheDocument()
    }
    expect(container.querySelector('.act-kpi-row')).toBeNull()
    expect(container.querySelector('.act-sparkline')).toBeNull()
  })

  it('the 活动 tab stays gone even when the wire still carries activity / runCount / failCount', async () => {
    stubAgent({ agent: { ...dto(), ...DAEMON_ERA_WIRE_FIELDS } })
    const { container } = render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')
    // 以前这里会渲染 KPI「4 / 75.0% / 1」+ 折线；现在线上的这些列被整体忽略
    expect(screen.queryByRole('tab', { name: '活动' })).not.toBeInTheDocument()
    expect(container.querySelector('.act-kpi')).toBeNull()
    expect(container.querySelector('svg.act-chart')).toBeNull()
    expect(screen.queryByText('30 天总运行')).not.toBeInTheDocument()
    // 线上的 status: 'running' 也不会变成任何状态文案
    expect(screen.queryByText('运行')).not.toBeInTheDocument()
    expect(container.querySelector('.inspector .prop-row .status')).toBeNull()
  })

  it('the tablist has exactly two tabs — the 活动 / 日志 tabs are gone', async () => {
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')
    const tablist = screen.getByRole('tablist', { name: 'agent 详情标签页' })
    expect(within(tablist).getAllByRole('tab')).toHaveLength(2)
    expect(within(tablist).getByRole('tab', { name: '指令' })).toBeInTheDocument()
    // i18n：Skills 在 zh 词典映射为「技能」
    expect(within(tablist).getByRole('tab', { name: '技能' })).toBeInTheDocument()
    expect(within(tablist).queryByRole('tab', { name: '活动' })).not.toBeInTheDocument()
    expect(within(tablist).queryByRole('tab', { name: '日志' })).not.toBeInTheDocument()
  })

  it('clicking a tab swaps the panel (Instructions → Skills → Instructions)', async () => {
    const { container } = render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    const instructions = screen.getByRole('tab', { name: '指令' })
    const skills = screen.getByRole('tab', { name: '技能' })
    expect(instructions).toHaveAttribute('aria-selected', 'true')
    expect(skills).toHaveAttribute('aria-selected', 'false')

    await userEvent.click(skills)
    expect(skills).toHaveAttribute('aria-selected', 'true')
    expect(instructions).toHaveAttribute('aria-selected', 'false')
    const overview = within(container.querySelector('.overview') as HTMLElement)
    expect(overview.getByText('本地技能库')).toBeInTheDocument()
    expect(overview.queryByText('系统提示词')).not.toBeInTheDocument()

    await userEvent.click(instructions)
    expect(instructions).toHaveAttribute('aria-selected', 'true')
    expect(overview.getByText('系统提示词')).toBeInTheDocument()
    expect(overview.queryByText('本地技能库')).not.toBeInTheDocument()
  })

  it('keyboard ArrowRight moves selection Instructions → Skills → wraps, focus follows', async () => {
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    const instructions = screen.getByRole('tab', { name: '指令' })
    const skills = screen.getByRole('tab', { name: '技能' })
    instructions.focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(skills).toHaveAttribute('aria-selected', 'true')
    expect(skills).toHaveFocus()
    await userEvent.keyboard('{ArrowRight}')
    // wrap-around: Skills → Instructions
    expect(instructions).toHaveAttribute('aria-selected', 'true')
    expect(instructions).toHaveFocus()
    // roving tabindex follows the selection: active tab 0, the other -1
    expect(instructions).toHaveAttribute('tabindex', '0')
    expect(skills).toHaveAttribute('tabindex', '-1')
  })

  it('ArrowLeft + Home + End navigate the 2-tab list (ArrowLeft wraps both ways)', async () => {
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    const instructions = screen.getByRole('tab', { name: '指令' })
    const skills = screen.getByRole('tab', { name: '技能' })
    instructions.focus()
    // ArrowLeft from Instructions wraps to Skills (last)
    await userEvent.keyboard('{ArrowLeft}')
    expect(skills).toHaveAttribute('aria-selected', 'true')
    expect(skills).toHaveFocus()
    // ArrowLeft from Skills wraps back to Instructions (first)
    await userEvent.keyboard('{ArrowLeft}')
    expect(instructions).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{End}')
    expect(skills).toHaveAttribute('aria-selected', 'true')
    expect(skills).toHaveFocus()
    await userEvent.keyboard('{Home}')
    expect(instructions).toHaveAttribute('aria-selected', 'true')
    expect(instructions).toHaveFocus()
  })

  it('a legacy row with a retired kind renders the neutral chip + raw kind (no crash)', async () => {
    stubAgent({ agent: dto({ kind: 'codex', availability: 'offline', name: '老 Agent' }) })
    render(<AgentDetailView id="agent_01HFK" />)
    const ins = await screen.findByText('老 Agent')
    const inspector = ins.closest('.inspector')! as HTMLElement

    const chip = within(inspector).getByText('不支持的类型')
    expect(chip).toHaveAttribute('title', 'codex')
    // 类型行明文带原始 kind；可用性按网关给的 offline 呈现
    expect(within(inspector).getByText('不支持的类型 · codex')).toBeInTheDocument()
    expect(within(inspector).getByText('离线')).toBeInTheDocument()
    expect(within(inspector).queryByText('Codex')).not.toBeInTheDocument()
    expect(within(inspector).queryByText('Remote')).not.toBeInTheDocument()
    // 其余列照常渲染
    expect(within(inspector).getByText('Agent ID')).toBeInTheDocument()
  })

  it('renders the not-found card when the detail endpoint 404s', async () => {
    stubAgent({ success: false }, 404)
    render(<AgentDetailView id="agent_missing" />)
    expect(await screen.findByText('找不到这个 Agent')).toBeInTheDocument()
    expect(screen.getByText(/不存在，可能已被归档或删除/)).toBeInTheDocument()
  })

  it('renders a retryable error card on a non-404 failure', async () => {
    stubAgent({ success: false }, 500)
    render(<AgentDetailView id="agent_01HFK" />)
    expect(await screen.findByText(/加载失败/)).toBeInTheDocument()
    stubAgent()
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('论文阅读 · reader-04')).toBeInTheDocument()
  })

  it('Skills tab 可以从本地技能库导入并 PATCH 保存到 agent.skills', async () => {
    const user = userEvent.setup()
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    // 切到 Skills tab（role=tab name=Skills → zh「技能」）
    await user.click(screen.getByRole('tab', { name: '技能' }))

    // 本地技能库目录渲染（来自 /api/skills stub）
    expect(await screen.findByText('agent-reach')).toBeInTheDocument()
    expect(screen.getByText('gstack')).toBeInTheDocument()

    // 未修改时保存按钮禁用
    const saveBtn = screen.getByRole('button', { name: '保存挂载' })
    expect(saveBtn).toBeDisabled()

    // 勾选 agent-reach → 按钮启用 → 保存
    await user.click(screen.getByRole('button', { name: /agent-reach/ }))
    expect(saveBtn).toBeEnabled()
    await user.click(saveBtn)

    // PATCH /api/agents/:id — 在既有挂载（reader/analysis，来自 roles 回退）之上追加
    await screen.findByText('已保存')
    expect(patchCalls).toHaveLength(1)
    expect(patchCalls[0]!.url).toContain('/api/agents/agent_01HFK')
    expect(patchCalls[0]!.body).toEqual({ skills: ['reader', 'analysis', 'agent-reach'] })

    // 已挂载列表同步更新（卡片里出现技能名 + 目录描述）
    expect(screen.getByText('全网信息检索')).toBeInTheDocument()
  })
})

/**
 * 删除确认框的引用预检（挑刺客户第 2 轮）。
 *
 * 此前：被工作流引用的 Agent 点「删除」→「确认删除」→ 只吐一句「删除失败（HTTP 409）」，
 * 网关递到嘴边的 references（哪些流程、哪些节点）整个被丢掉。
 *   §1 纯函数：从 409 信封里取 references（网关 fail 把 extra 摊在顶层）
 *   §2 打开确认框即预检：列出引用它的工作流（可点去画布）+ 节点名，「确认删除」禁用
 *   §3 预检之后又多了引用（DELETE 409）：明细摆进对话框、不关、不吐状态码
 *   §4 预检读不到（旧网关 404）：不拦——DELETE 自己会把关
 */
describe('AgentDetailView — 删除引用预检', () => {
  let originalFetch: typeof globalThis.fetch
  const REFS = [
    {
      flowId: '09f80140-0000-4000-8000-000000000001',
      flowName: 'critic-r2-agentref-flow',
      nodeIds: ['n1'],
      nodeLabels: ['调研取证'],
    },
  ]

  function stub(opts: { refsStatus?: number; deleteStatus?: number }): void {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const json = (body: unknown, status: number) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        })
      if (url.endsWith('/references')) {
        return json({ success: true, data: { references: REFS } }, opts.refsStatus ?? 200)
      }
      if (init?.method === 'DELETE') {
        return json(
          {
            success: false,
            error: 'agent is referenced by one or more flows',
            references: REFS,
            hint: 'Remove or rebind…',
          },
          opts.deleteStatus ?? 409,
        )
      }
      return json({ success: true, data: { agent: dto() } }, 200)
    }) as typeof globalThis.fetch
  }

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('§1 referencesFromDeleteResponse：认顶层 references、过滤坏行', () => {
    expect(referencesFromDeleteResponse({ success: false, references: REFS })).toEqual(REFS)
    expect(referencesFromDeleteResponse({ success: false })).toBeNull()
    expect(
      referencesFromDeleteResponse({
        references: [{ flowId: 'ok', flowName: 'x', nodeIds: [] }, null, {}],
      }),
    ).toEqual([{ flowId: 'ok', flowName: 'x', nodeIds: [] }])
  })

  it('§2 打开确认框即预检：列出工作流 + 节点名，「确认删除」禁用', async () => {
    stub({})
    const user = userEvent.setup()
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')
    await user.click(screen.getByRole('button', { name: '删除' }))
    const refs = await screen.findByTestId('agent-delete-refs')
    expect(refs.textContent).toContain('critic-r2-agentref-flow')
    expect(refs.textContent).toContain('节点：调研取证')
    expect(refs.querySelector('a')?.getAttribute('href')).toBe(
      `/workflows/${REFS[0].flowId}/canvas`,
    )
    expect(screen.getByRole('button', { name: '确认删除' })).toBeDisabled()
  })

  it('§3 预检之后又多了引用：DELETE 409 → 明细进对话框，对话框不关', async () => {
    stub({ refsStatus: 404 })
    const user = userEvent.setup()
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')
    await user.click(screen.getByRole('button', { name: '删除' }))
    const confirm = screen.getByRole('button', { name: '确认删除' })
    expect(confirm).toBeEnabled()
    await user.click(confirm)
    const refs = await screen.findByTestId('agent-delete-refs')
    expect(refs.textContent).toContain('critic-r2-agentref-flow')
    // 对话框还在
    expect(screen.getByRole('dialog', { name: '删除 Agent' })).toBeTruthy()
  })

  it('§5 「使用它的流程」常驻详情页（2026-12-31 产品经理走查第 2 轮 P2-2）：有引用列流程、可点去画布', async () => {
    stub({})
    render(<AgentDetailView id="agent_01HFK" />)
    const section = await screen.findByTestId('agent-usage-refs')
    expect(section.textContent).toContain('1 个流程在用')
    const link = within(section).getByRole('link', { name: 'critic-r2-agentref-flow' })
    expect(link.getAttribute('href')).toBe(`/workflows/${REFS[0]!.flowId}/canvas`)
    // 引用读不到（旧网关 / 端点出错）：整节不渲染——不说「没有」，也不崩
    cleanup()
    stub({ refsStatus: 404 })
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')
    // 给 404 的引用请求一点时间落地
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByTestId('agent-usage-refs')).toBeNull()
  })

  it('§4 预检读不到不拦：确认按钮可点', async () => {
    stub({ refsStatus: 404 })
    const user = userEvent.setup()
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')
    await user.click(screen.getByRole('button', { name: '删除' }))
    // 等 /references 请求落地
    await waitFor(() => expect(screen.getByRole('button', { name: '确认删除' })).toBeEnabled())
    expect(screen.queryByTestId('agent-delete-refs')).toBeNull()
  })
})
