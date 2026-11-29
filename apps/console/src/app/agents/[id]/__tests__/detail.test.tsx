/**
 * Agent-detail page tests.
 *
 * Pins the `/agents/[id]` page after the 2026-11 daemon / browser-terminal
 * removal:
 *   - the pure derivations (`derivePageModel` / `successRate` / `runtimeLabel` /
 *     `sumBuckets`) — the render model is a pure function of one agent payload;
 *   - the 30-bucket activity sparkline fed from the payload's `activity`
 *     buckets (one line point per bucket, a hover title per day, flat
 *     baseline when empty);
 *   - the left `.inspector` (identity head + presence + 属性 rows + Skills
 *     chips — no「当前任务」) and the right `.overview` 3-tab tablist
 *     (Activity / Instructions / Skills) with click + keyboard panel switching;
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
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  ACTIVITY_BUCKET_COUNT,
  type AgentDto,
  UNSUPPORTED_KIND,
  mapDtoToCatalogAgent,
  normalizeActivityBuckets,
} from '@/lib/agents-catalog'
import { derivePageModel, runtimeLabel, successRate, sumBuckets } from '@/lib/agent-detail'
import {
  sparklinePointGeometry,
  AgentActivitySparkline,
} from '@/components/agent-activity-sparkline'
import { AgentDetailView } from '@/components/agent-detail-view'

// Mock next/navigation useRouter (used by AgentDetailView for delete/archive redirects)
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
}))

/** One gateway DTO — the complete field set `GET /api/v1/agents/:id` sends. */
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
    activity: [],
    status: 'idle',
    availability: 'online',
    summary: '阅读论文并抽取核心论点、方法、可复现实验清单。',
    flow: null,
    inputSchema: '{pdf_uri, focus?}',
    outputSchema: '{summary, claims[], refs[]}',
    created: '2026-05-12T03:20:00Z',
    lastActiveDays: 0,
    runCount: 0,
    failCount: 0,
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
  it('successRate: non-failed share over the payload counters, — when there are no runs', () => {
    expect(successRate(0, 0)).toBe('—')
    expect(successRate(3, 1)).toBe('66.7')
    expect(successRate(4, 0)).toBe('100.0')
  })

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
          activity: [{ total: 4, fail: 1 }],
          runCount: 4,
          failCount: 1,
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
    expect(m.concurrency).toBe('2')
    expect(m.skills).toEqual(['agent-reach'])
    expect(m.activity).toHaveLength(ACTIVITY_BUCKET_COUNT)
    expect(m.runCount).toBe(4)
    expect(m.failCount).toBe(1)
  })

  it('derivePageModel falls back to roles for skills, — for unset columns, and the prompt placeholder', () => {
    const m = derivePageModel(mapDtoToCatalogAgent(dto()))
    expect(m.skills).toEqual(['reader', 'analysis']) // skills unset → roles
    expect(m.model).toBe('—')
    expect(m.owner).toBe('local')
    expect(m.concurrency).toBe('1')
    expect(m.inputSchema).toBe('{pdf_uri, focus?}')
    expect(m.instructions).toContain('阅读论文')
    const empty = derivePageModel(
      mapDtoToCatalogAgent(
        dto({
          instructions: '',
          model: '',
          inputSchema: '',
          outputSchema: '',
          concurrency: 0,
          owner: '',
          summary: '',
        }),
      ),
    )
    expect(empty.instructions).toBe('（未设置提示词）')
    expect(empty.model).toBe('—')
    expect(empty.inputSchema).toBe('—')
    expect(empty.outputSchema).toBe('—')
    expect(empty.concurrency).toBe('—')
    expect(empty.owner).toBe('—')
    expect(empty.summary).toBe('—')
  })

  it('sumBuckets reports total/fail/successRate and — when empty', () => {
    expect(sumBuckets(normalizeActivityBuckets([]))).toEqual({
      total: 0,
      ok: 0,
      fail: 0,
      successRate: '—',
    })
    const b = normalizeActivityBuckets([
      { total: 2, fail: 1 },
      { total: 1, fail: 0 },
    ])
    expect(sumBuckets(b)).toEqual({ total: 3, ok: 2, fail: 1, successRate: '66.7' })
  })
})

describe('AgentActivitySparkline (line sparkline, PX-AD02)', () => {
  const buckets = normalizeActivityBuckets([{ total: 1 }, { total: 2, fail: 1 }, { total: 0 }])

  it('emits one geometry point per bucket (the full 30-day window)', () => {
    const geo = sparklinePointGeometry(buckets)
    expect(geo).toHaveLength(ACTIVITY_BUCKET_COUNT)
    // every point sits inside the padded viewBox
    expect(geo.every((p) => p.x >= 8 && p.x <= 592 && p.y >= 8 && p.y <= 112)).toBe(true)
  })

  it('y ∝ total/max — the max bucket touches the top padding', () => {
    const geo = sparklinePointGeometry(buckets)
    // bucket 1 has the max total (2) → highest point (smallest y, PAD=8)
    expect(geo[1]!.y).toBeCloseTo(8, 0)
    expect(geo[1]!.y).toBeLessThan(geo[0]!.y)
  })

  it('renders one .act-chart line path, a single last-point dot, and a hover title per bucket', () => {
    const { container } = render(<AgentActivitySparkline buckets={buckets} />)
    const svg = container.querySelector('svg.act-chart')
    expect(svg).not.toBeNull()
    expect(container.querySelectorAll('path.act-chart-line')).toHaveLength(1)
    // 最近点实心圆 — exactly one marker
    expect(container.querySelectorAll('circle.act-chart-point')).toHaveLength(1)
    // native <title> tooltip per daily bucket
    expect(container.querySelectorAll('.act-chart-hit title')).toHaveLength(ACTIVITY_BUCKET_COUNT)
  })

  it('empty history renders the flat dashed baseline + 「暂无活动」, no svg', () => {
    const empty = normalizeActivityBuckets([])
    const { container } = render(<AgentActivitySparkline buckets={empty} />)
    expect(container.querySelector('svg.act-chart')).toBeNull()
    expect(container.querySelector('.act-chart-empty')).not.toBeNull()
    expect(container.textContent).toContain('暂无活动')
  })

  it('carries an aria-label summarizing the totals + the 7d meta row', () => {
    const { container } = render(<AgentActivitySparkline buckets={buckets} />)
    const svg = container.querySelector('svg.act-chart')!
    expect(svg.getAttribute('aria-label')).toContain('3')
    expect(svg.getAttribute('aria-label')).toContain('1')
    expect(svg.getAttribute('role')).toBe('img')
    const meta = container.querySelector('.act-chart-meta')
    expect(meta?.textContent).toContain('近 7 天')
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
    expect(requestedUrls).toEqual(['/api/agents/agent_01HFK'])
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
    // 属性 rows
    for (const label of [
      'Agent ID',
      '类型',
      '模型',
      '运行时',
      '状态',
      '并发',
      '可见性',
      '负责人',
      '创建于',
    ]) {
      expect(within(inspector).getByText(label)).toBeInTheDocument()
    }
    expect(within(inspector).getByText('工作区')).toBeInTheDocument()
    // Skills chip rail falls back to the role tags (skills unset)
    expect(within(inspector).getByText('reader')).toBeInTheDocument()
    expect(within(inspector).getByText('analysis')).toBeInTheDocument()
    // 派遣上下文已删：没有「当前任务」小节，也没有浏览器终端的交互式会话入口
    expect(within(inspector).queryByText('当前任务')).not.toBeInTheDocument()
    expect(screen.queryByText('交互式会话')).not.toBeInTheDocument()
  })

  it('Activity tab is selected by default and renders the KPI row + sparkline', async () => {
    const { container } = render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    expect(screen.getByRole('tab', { name: '活动' })).toHaveAttribute('aria-selected', 'true')
    expect(container.querySelector('svg.act-chart')).toBeNull() // no runs → flat baseline
    expect(container.querySelector('.act-chart-empty')).not.toBeNull()
    for (const label of ['30 天总运行', '成功率', '失败次数']) {
      expect(screen.getByText(label)).toBeInTheDocument()
    }
    // 成功率 with zero runs is an honest — (never a fabricated 100%)
    const kpiTexts = Array.from(container.querySelectorAll('.act-kpi')).map((el) => el.textContent)
    expect(kpiTexts).toEqual(['030 天总运行', '—成功率', '0失败次数'])
    expect(screen.getByText('运行趋势（30 天）')).toBeInTheDocument()
    expect(screen.getByText('30 天前')).toBeInTheDocument()
    expect(screen.getByText('今天')).toBeInTheDocument()
  })

  it('Activity KPIs read the payload runCount / failCount', async () => {
    stubAgent({ agent: dto({ activity: [{ total: 4, fail: 1 }], runCount: 4, failCount: 1 }) })
    const { container } = render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')
    expect(container.querySelector('svg.act-chart')).not.toBeNull()
    const kpiTexts = Array.from(container.querySelectorAll('.act-kpi')).map((el) => el.textContent)
    expect(kpiTexts).toEqual(['430 天总运行', '75.0%成功率', '1失败次数'])
  })

  it('the tablist has exactly three tabs — the 日志 tab is gone', async () => {
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')
    const tablist = screen.getByRole('tablist', { name: 'agent 详情标签页' })
    expect(within(tablist).getAllByRole('tab')).toHaveLength(3)
    expect(within(tablist).getByRole('tab', { name: '活动' })).toBeInTheDocument()
    expect(within(tablist).getByRole('tab', { name: '指令' })).toBeInTheDocument()
    // i18n：Skills 在 zh 词典映射为「技能」
    expect(within(tablist).getByRole('tab', { name: '技能' })).toBeInTheDocument()
    expect(within(tablist).queryByRole('tab', { name: '日志' })).not.toBeInTheDocument()
  })

  it('clicking a tab swaps the panel (Activity → Instructions)', async () => {
    const { container } = render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    const activity = screen.getByRole('tab', { name: '活动' })
    const instructions = screen.getByRole('tab', { name: '指令' })
    expect(activity).toHaveAttribute('aria-selected', 'true')
    expect(instructions).toHaveAttribute('aria-selected', 'false')

    await userEvent.click(instructions)
    expect(instructions).toHaveAttribute('aria-selected', 'true')
    expect(activity).toHaveAttribute('aria-selected', 'false')
    // Instructions panel surfaces the system prompt + 能力描述符 label
    const overview = within(container.querySelector('.overview') as HTMLElement)
    expect(overview.getByText('系统提示词')).toBeInTheDocument()
    expect(overview.getByText('能力描述符')).toBeInTheDocument()
    expect(overview.getByText(/阅读论文并抽取核心论点、方法/)).toBeInTheDocument()
  })

  it('keyboard ArrowRight moves selection Activity → Instructions → Skills → wraps', async () => {
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    screen.getByRole('tab', { name: '活动' }).focus()
    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: '指令' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: '技能' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{ArrowRight}')
    // wrap-around: Skills → Activity
    expect(screen.getByRole('tab', { name: '活动' })).toHaveAttribute('aria-selected', 'true')
  })

  it('ArrowLeft + Home + End navigate the tablist', async () => {
    render(<AgentDetailView id="agent_01HFK" />)
    await screen.findByText('论文阅读 · reader-04')

    screen.getByRole('tab', { name: '活动' }).focus()
    // ArrowLeft from Activity wraps to Skills (last)
    await userEvent.keyboard('{ArrowLeft}')
    expect(screen.getByRole('tab', { name: '技能' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{Home}')
    expect(screen.getByRole('tab', { name: '活动' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.keyboard('{End}')
    expect(screen.getByRole('tab', { name: '技能' })).toHaveAttribute('aria-selected', 'true')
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
