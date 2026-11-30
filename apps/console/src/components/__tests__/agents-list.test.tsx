/**
 * Agents list-page fidelity tests (multica redesign, M5.1).
 *
 * Pins the multica AgentsView DOM + interactions: card layout
 * (`.agent-cards` / `.agent-card`), scope tabs (mine / all / archived) with
 * counts, the `.result-count` `N / total 个 agent` readout, filter chips'
 * `aria-pressed` toggle, and — since the 2026-11 kind clean-up — that the
 * kind chips are the two supported kinds plus the explicit unsupported
 * fallback, and that a legacy row with a retired kind renders a neutral
 * 「不支持的类型」chip carrying the raw kind instead of being normalised.
 * Since the 2026-11-30 lifecycle-status retirement the toolbar has no status
 * chips and the cards no status pill — pinned against a stubbed wire shape
 * that STILL carries the daemon-era `status` / `activity` columns.
 *
 * The fetch to `/api/agents` is stubbed with the gateway DTO shape so
 * `fetchAgents`'s real row-mapping runs end-to-end, matching the pattern in
 * `flows-list.test.tsx`.
 *
 * The multica redesign removed the KPI row, the old table/list layout, and
 * the clickable sort headers. Sort is still internal state (name asc/desc)
 * but there is no user-facing per-column sort surface — the old tests that
 * asserted `data-sort`/`data-dir` on Agent/负载 header buttons are skipped
 * with clear rationale.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import type { AgentDto } from '@/lib/agents-catalog'

// `next/navigation`'s `useRouter` requires the App Router context to be
// mounted; mock it so `AgentsView`'s `const router = useRouter()` doesn't
// throw `invariant expected app router to be mounted` under jsdom. The
// redesign uses page-based navigation (`router.push`) so the mock's `push`
// is captured for the row-click test.
const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/agents',
}))

/** One gateway DTO — the fields the console reads off `GET /api/v1/agents`
 *  (the wire shape also carries the daemon-era columns, see
 *  `withDaemonEraWire`). */
function dto(overrides: Partial<AgentDto>): AgentDto {
  return {
    id: '',
    name: '',
    kind: 'claude',
    roles: [],
    instructions: '',
    skills: [],
    visibility: 'workspace',
    concurrency: 1,
    model: '',
    runtime: '',
    owner: 'local',
    availability: 'online',
    summary: '',
    flow: null,
    inputSchema: '',
    outputSchema: '',
    created: '2026-05-12T03:20:00Z',
    lastActiveDays: 0,
    capability: { summary: '', tags: [], inputSchema: '', outputSchema: '' },
    ...overrides,
  }
}

/** The daemon-era columns the gateway STILL sends on every row but never
 *  updates. Spliced into the fixture so the "no status chips / no status pill"
 *  assertions run against the real wire shape — the console must ignore these
 *  fields, not merely never receive them. */
function withDaemonEraWire(row: AgentDto, status: string): Record<string, unknown> {
  return { ...row, status, activity: [], runCount: 0, failCount: 0 }
}

// reader-04 (claude) and coder-12 (openclaw) are non-archived (my/all);
// fetcher-18 (a legacy row whose kind is retired) is archived under
// `isArchived` (visibility === 'archived'). The wire `status` values
// (running / queued / failed) are what the old status chips keyed on — they
// must no longer surface anywhere.
const AGENTS_FIXTURE = {
  agents: [
    withDaemonEraWire(
      dto({
        id: 'agent_reader04',
        name: '论文阅读 · reader-04',
        roles: ['reader', 'analysis'],
        summary: '阅读论文并抽取核心论点。',
      }),
      'running',
    ),
    withDaemonEraWire(
      dto({
        id: 'agent_coder12',
        name: '代码复现 · coder-12',
        kind: 'openclaw',
        roles: ['coding', 'verify'],
        summary: '基于论文实验描述生成复现代码补丁。',
      }),
      'queued',
    ),
    withDaemonEraWire(
      dto({
        id: 'agent_fetcher18',
        name: '网页抓取 · fetcher-18',
        // 2026-11 前创建的存量行：kind 是已退役的适配器，库里不迁移
        kind: 'codex',
        roles: ['reader'],
        summary: '抓取给定 URL 并清洗为正文 HTML。',
        visibility: 'archived',
        availability: 'offline',
      }),
      'failed',
    ),
  ],
  truncated: false,
}

// scopeCounts = { mine: 2, all: 3, archived: 1 }
// scope='all' → scoped = [reader04, coder12] (isArchived filtered OUT)

describe('AgentsView list-page (M5.1 multica)', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
    pushMock.mockReset()
    globalThis.fetch = (async () =>
      // /api/agents (list) — the only request the list page makes
      new Response(JSON.stringify({ success: true, data: AGENTS_FIXTURE }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })) as typeof globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  // The multica redesign renders cards, not a list/table. Cards are wrapped
  // in `.agent-cards`; each card is `.agent-card`.
  function cardsWrap(): HTMLElement {
    const el = document.querySelector('.agent-cards')
    if (!el) throw new Error('.agent-cards not rendered')
    return el as HTMLElement
  }

  /** Visible cards in DOM order (the sort internal state produced this order). */
  function cards(): HTMLElement[] {
    return Array.from(document.querySelectorAll<HTMLElement>('.agent-card'))
  }

  /** The agent name (trimmed) rendered in the nth card. */
  function cardName(idx: number): string {
    const row = cards()[idx]
    const cell = row?.querySelector('.agent-info .nm')
    if (!cell) throw new Error(`card ${idx} has no .agent-info .nm`)
    return (cell.textContent ?? '').trim()
  }

  function resultCount(): HTMLElement {
    const el = document.querySelector('.result-count')
    if (!el) throw new Error('.result-count not rendered')
    return el as HTMLElement
  }

  async function renderView(): Promise<{ rerender: (ui: ReactElement) => void }> {
    const { AgentsView } = await import('@/components/agents-view')
    const result = render(<AgentsView />)
    return { rerender: result.rerender }
  }

  it('renders the scope tabs (mine / all / archived) with counts', async () => {
    await renderView()
    // Wait for the fetch to settle so the scope counts populate.
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()

    // 页级双 tab（我的 Agents / Agent 广场）与 scope tab「我的」同屏——
    // 锚定行尾的计数，避免 /我的/ 一类正则同时命中「我的 Agents」。
    const mine = screen.getByRole('tab', { name: /^我的(\s\d+)?$/ })
    const all = screen.getByRole('tab', { name: /^全部(\s\d+)?$/ })
    const archived = screen.getByRole('tab', { name: /^已归档(\s\d+)?$/ })

    expect(mine).toHaveAttribute('data-scope', 'mine')
    expect(all).toHaveAttribute('data-scope', 'all')
    expect(archived).toHaveAttribute('data-scope', 'archived')

    // `all` is selected by default (matches design agents.html:171).
    expect(all).toHaveAttribute('aria-selected', 'true')
    expect(mine).toHaveAttribute('aria-selected', 'false')

    // scopeCounts: mine=2, all=3, archived=1
    // (mine counts non-archived agents; fetcher-18 is archived.)
    expect(all.textContent).toContain('3')
    expect(archived.textContent).toContain('1')
    expect(mine.textContent).toContain('2')
  })

  it('renders the result-count as `N / total 个 agent`', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()
    const count = resultCount()
    // `all` scope → 2 non-archived visible (after filters) / 2 non-archived total
    expect(count).toHaveTextContent(/\d+\s*\/\s*\d+\s*个 agent/)
    // The result count text reads "2 / 2 个 agent" (visibleSorted.length / scoped.length).
    expect(count.textContent).toMatch(/2\s*\/\s*2/)
  })

  it('switching to the archived scope re-scopes the list + result-count', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()

    const archived = screen.getByRole('tab', { name: /已归档/ })
    await userEvent.click(archived)
    expect(archived).toHaveAttribute('aria-selected', 'true')

    // Archived scope holds only the failed fetcher; the two active agents drop out.
    expect(within(cardsWrap()).getByText('网页抓取 · fetcher-18')).toBeInTheDocument()
    expect(within(cardsWrap()).queryByText('论文阅读 · reader-04')).not.toBeInTheDocument()
    // 1 archived visible / 1 archived total.
    expect(resultCount().textContent).toMatch(/1\s*\/\s*1/)
  })

  // ──────────────────────────────────────────────────────────────
  // Sort-header tests skipped (multica redesign).
  //
  // The multica-inspired AgentsView uses a flat card layout with no table
  // and no clickable sort headers. Internal sort state still exists
  // (`sortDir: 'asc' | 'desc'` over the name) — the default sort is `name
  // asc`, producing a stable card order — but there is no user-facing
  // per-column surface. The old tests that pinned `data-dir='asc'` on an
  // Agent button role or a 负载 sortable header no longer map to the DOM
  // (the 负载 sort key itself left with the daemon dispatch model).
  // ──────────────────────────────────────────────────────────────
  it.skip(
    'Agent column header default active sort + 负载 sortable inactive (sort headers removed in multica redesign)',
  )
  it.skip(
    'clicking a sortable header marks active + sets data-dir (sort headers removed in multica redesign)',
  )
  it.skip(
    'toggling same header flips direction + reverses row order (sort headers removed in multica redesign)',
  )
  it.skip(
    'clicking a different header deactivates previous one (sort headers removed in multica redesign)',
  )

  // Role-based filter chips were also removed in the multica redesign. The
  // AgentsView toolbar only exposes kind (Claude / OpenClaw / 不支持的类型)
  // filter chips — no 'coding' role chip, and (since 2026-11-30) no status
  // chips either.
  it.skip('filter chip toggles aria-pressed (role-based chips removed in multica redesign)')

  it('kind chips are exactly the two supported kinds + the unsupported fallback', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()
    const toolbar = document.querySelector('.agents-toolbar') as HTMLElement
    for (const label of ['Claude', 'OpenClaw', '不支持的类型']) {
      expect(within(toolbar).getByRole('button', { name: label })).toBeInTheDocument()
    }
    // Retired adapter kinds never get a chip of their own.
    for (const gone of ['Codex', 'Qwen', 'Copilot', 'Remote', '提示词']) {
      expect(within(toolbar).queryByRole('button', { name: gone })).not.toBeInTheDocument()
    }
  })

  it('a kind filter chip narrows the list + updates result-count', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()
    expect(within(cardsWrap()).getByText('代码复现 · coder-12')).toBeInTheDocument()

    // Press the `OpenClaw` kind filter — only coder-12 remains.
    const openclaw = screen.getByRole('button', { name: 'OpenClaw' })
    expect(openclaw).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(openclaw)
    expect(openclaw).toHaveAttribute('aria-pressed', 'true')

    expect(within(cardsWrap()).queryByText('论文阅读 · reader-04')).not.toBeInTheDocument()
    expect(within(cardsWrap()).getByText('代码复现 · coder-12')).toBeInTheDocument()
    // visible=1 (openclaw filter) / scoped=2 (all non-archived).
    expect(resultCount().textContent).toMatch(/1\s*\/\s*2/)
  })

  it('no status filter chips — 运行 / 排队 / 空闲 / 失败 retired with the lifecycle model', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()
    const toolbar = document.querySelector('.agents-toolbar') as HTMLElement
    for (const label of ['运行', '排队', '空闲', '失败']) {
      expect(within(toolbar).queryByRole('button', { name: label })).not.toBeInTheDocument()
    }
    // 筛选 chips 只剩 kind 三枚 + 名称排序
    expect(within(toolbar).getAllByRole('button')).toHaveLength(4)
  })

  it('a legacy row with a retired kind renders the neutral chip + raw kind, never a runnable kind', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: /已归档/ }))

    const legacy = within(cardsWrap()).getByText('网页抓取 · fetcher-18')
    const card = legacy.closest('.agent-card') as HTMLElement
    const chip = within(card).getByText('不支持的类型')
    expect(chip).toHaveAttribute('title', 'codex')
    // not rewritten into any supported kind / the old `remote` catch-all
    expect(within(card).queryByText('Claude')).not.toBeInTheDocument()
    expect(within(card).queryByText('OpenClaw')).not.toBeInTheDocument()
    expect(within(card).queryByText('Remote')).not.toBeInTheDocument()
    // the rest of the card is intact — and no 状态 capsule even though the
    // wire row still says status: 'failed'
    expect(within(card).getByText('抓取给定 URL 并清洗为正文 HTML。')).toBeInTheDocument()
    expect(within(card).queryByText('失败')).not.toBeInTheDocument()
    expect(card.querySelector('.status')).toBeNull()
  })

  it('the unsupported chip gathers legacy rows (all scope)', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()
    // No legacy row among the non-archived agents → the filter empties the list.
    fireEvent.click(screen.getByRole('button', { name: '不支持的类型' }))
    expect(within(cardsWrap()).queryByText('论文阅读 · reader-04')).not.toBeInTheDocument()
    expect(screen.getByText('没有匹配的 Agent')).toBeInTheDocument()

    // Under 已归档 the legacy row is the only one, and the chip keeps it visible.
    await userEvent.click(screen.getByRole('tab', { name: /已归档/ }))
    expect(within(cardsWrap()).getByText('网页抓取 · fetcher-18')).toBeInTheDocument()
    expect(resultCount().textContent).toMatch(/1\s*\/\s*1/)
  })

  it('cards carry no status pill — nor run id / load bar / cost (daemon-derived, removed)', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()
    // 2026-11-30：状态胶囊随生命周期状态模型下线（网关从不更新 status，
    // 卡片底部的 .agent-card-meta 行整行移除）
    expect(document.querySelector('.agent-card .status')).toBeNull()
    expect(document.querySelector('.agent-card-meta')).toBeNull()
    expect(screen.queryByText('空闲')).not.toBeInTheDocument()
    // 读自 daemon 派遣上下文的其余 meta 早已移除
    expect(document.querySelector('.agent-load')).toBeNull()
    expect(document.querySelector('.agent-card .meta-run')).toBeNull()
    expect(document.querySelector('.agent-card .chip-tag')).toBeNull()
    // 负载排序入口随负载估计一并移除
    expect(screen.queryByRole('button', { name: /负载/ })).not.toBeInTheDocument()
  })

  it('renders a card per visible agent under the default all scope', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()
    expect(within(cardsWrap()).getByText('代码复现 · coder-12')).toBeInTheDocument()

    // Two active cards render (the failed fetcher is archived, excluded from `all` scope).
    const rows = document.querySelectorAll('.agent-card')
    expect(rows).toHaveLength(2)
  })

  it('default card order is name-asc (internal default sort still applied)', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()
    // Default sort: name asc → 代码复现 < 论文阅读 (Chinese locale compare).
    expect(cardName(0)).toBe('代码复现 · coder-12')
    expect(cardName(1)).toBe('论文阅读 · reader-04')
  })

  it('a card click navigates to the agent detail page (page-based nav, no drawer)', async () => {
    await renderView()
    expect(await within(cardsWrap()).findByText('论文阅读 · reader-04')).toBeInTheDocument()

    const card = cards()[0] // coder-12
    fireEvent.click(card!)

    expect(pushMock).toHaveBeenCalledTimes(1)
    expect(pushMock).toHaveBeenCalledWith('/agents/agent_coder12')
  })
})
