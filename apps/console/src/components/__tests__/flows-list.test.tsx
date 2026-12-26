/**
 * Flows list-page fidelity tests (v0.3-M2.1).
 *
 * These pin the design/agentflows.html list-page DOM + interactions the
 * redesign moves `flows-view.tsx` onto — scope tabs, the search toolbar, the
 * expandable flow-card with its (honest empty) run panel, and the per-card
 * edit/run action buttons. The fetch to `/api/workflows` is stubbed so the
 * suite runs without a gateway; `next/navigation`'s `useRouter` is mocked so
 * the edit button's `router.push('/flows/'+fid+'/edit')` wiring can be
 * asserted (the route itself lands in M2.3).
 *
 * The status filter chips were removed (the gateway's workflows list carries
 * no live run status — the chips could never match); a test pins their
 * absence so they don't sneak back.
 *
 * Scope: list-page surface only. The DAG canvas (`FlowDag`) mounts under a
 * ResizeObserver stub (vitest.setup.ts) but its internals aren't asserted
 * here — that's the detail page's job (M2.2).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactElement } from 'react'
import { ToastProvider } from '@/components/toast'

// `next/navigation` is a server-context module the jsdom env can't resolve;
// mock it before importing the view. The edit button calls
// `router.push('/flows/'+fid+'/edit')` — we capture the path so the test can
// assert it without the M2.3 route existing.
const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/flows',
}))

// Stub `/api/workflows` (list) + `/api/workflows/:id` (detail) + node-spans so
// the component's mount effects resolve without a gateway. The list fixture is
// the surface under test; the detail fixture is only there so the run-button
// → showDetail path doesn't 404 mid-click.
const FLOWS_FIXTURE = [
  {
    id: 'flow_repro_01',
    name: '论文批量复现流水线',
    type: 'AGENTFLOW',
    status: 'running',
    nodeCount: 9,
    updatedAt: '2026-07-13T14:20:00.000Z',
    versionHash: '7a3f9c',
    owner: null,
    archived: false,
    runCount: 3,
    latestRunId: 'R-8821',
  },
  {
    id: 'flow_gate_03',
    name: '发布门控（HITL）',
    type: 'AGENTFLOW',
    status: 'done',
    nodeCount: 6,
    updatedAt: '2026-07-13T14:06:00.000Z',
    versionHash: 'c9014d',
    owner: null,
    archived: false,
    runCount: 1,
    latestRunId: 'R-8819',
  },
] as const

const FLOW_DETAIL_FIXTURE = {
  id: 'flow_repro_01',
  name: '论文批量复现流水线',
  type: 'AGENTFLOW',
  versionHash: '7a3f9c',
  status: 'running',
  latestExecutionId: 'R-8821',
  latestRunId: 'R-8821',
  nodes: [
    { id: 'n1', label: '开始', type: 'Start', position: { x: 0, y: 0 }, status: 'done' },
    { id: 'n2', label: 'reader-04', type: 'Agent', position: { x: 200, y: 0 }, status: 'running' },
  ],
  edges: [{ id: 'e1', source: 'n1', target: 'n2' }],
  nodeMetrics: {},
  updatedAt: '2026-07-13T14:20:00.000Z',
}

describe('FlowsView list-page (M2.1 fidelity)', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
    pushMock.mockReset()
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.startsWith('/api/runs')) {
        // FlowRunsPanel（卡片展开区单 Flow 运行历史，2026-08-30）
        return new Response(JSON.stringify({ success: true, data: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.startsWith('/api/workflows/runs/')) {
        return new Response(JSON.stringify({ success: true, data: { runId: 'R-8821', spans: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (/^\/api\/workflows\/[^/]+$/.test(url)) {
        return new Response(JSON.stringify({ success: true, data: FLOW_DETAIL_FIXTURE }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      // /api/workflows (list)
      return new Response(JSON.stringify({ success: true, data: FLOWS_FIXTURE }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof globalThis.fetch
  })

  // Restore the real fetch so other suites aren't poisoned.
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  // Imported lazily so the `next/navigation` mock above takes effect first.
  async function renderView(): Promise<{ rerender: (ui: ReactElement) => void }> {
    const { FlowsView } = await import('@/components/flows-view')
    const result = render(<FlowsView />)
    return { rerender: result.rerender }
  }

  it('renders the scope tabs (all / archived) with counts — 「我的」已删（PRD D7）', async () => {
    await renderView()
    // 2026-08-29 PRD 决议 D7：「我的」tab 已删除（单机无账户体系，恒 0 的
    // tab 是伪概念）—— 断言只剩 全部/已归档 两档，且「我的」不会回潮。
    const all = await screen.findByRole('tab', { name: /全部/ })
    const archived = await screen.findByRole('tab', { name: /已归档/ })
    expect(all).toHaveAttribute('data-scope', 'all')
    expect(archived).toHaveAttribute('data-scope', 'archived')
    // `all` is selected by default (matches design agentflows.html:159).
    expect(all).toHaveAttribute('aria-selected', 'true')
    expect(archived).toHaveAttribute('aria-selected', 'false')
    expect(screen.queryByRole('tab', { name: /我的/ })).not.toBeInTheDocument()
  })

  it('does not render status filter chips (list carries no live run status)', async () => {
    await renderView()
    // The chips (运行中/已完成/已暂停/失败) were removed — the gateway's
    // workflows list hard-codes status 'idle', so the filters could never
    // match anything. Assert none of the old chip buttons remain.
    expect(screen.queryByRole('button', { name: '运行中' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '已完成' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '已暂停' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '失败' })).not.toBeInTheDocument()
  })

  it('renders a flow-card per visible flow with the design sub-meta', async () => {
    await renderView()
    // The running flow's card is visible under the default `all` scope.
    const card = await screen.findByText('论文批量复现流水线')
    const head = card.closest('.flow-card')!.querySelector('.flow-card-head') as HTMLElement
    expect(head).toHaveAttribute('data-toggle')
    expect(head).toHaveAttribute('aria-expanded', 'false')
    // The card surfaces the run count + current run chip (design .sub + .chip).
    expect(head.textContent).toContain('次运行')
    expect(head.textContent).toContain('R-8821')
  })

  it('expands a flow-card to reveal the honest empty runs panel', async () => {
    await renderView()
    const head = (await screen.findByText('论文批量复现流水线'))
      .closest('.flow-card')!.querySelector('.flow-card-head') as HTMLElement
    await userEvent.click(head)
    expect(head).toHaveAttribute('aria-expanded', 'true')
    // 展开区是 FlowRunsPanel（2026-08-30 打通真实运行历史）：空历史时
    // 显示诚实提示行（stub /api/runs 返回空表）。
    const card = head.closest('.flow-card')!
    const runs = card.querySelector('.flow-runs')
    expect(runs).not.toBeNull()
    expect(runs!.textContent).toContain('暂无运行记录 — 点「运行」或到画布中触发')
  })

  it('filters flows by search query (visibleFlows scope + search)', async () => {
    await renderView()
    // Both flows are visible under `all` initially (await the async fetch).
    expect(await screen.findByText('论文批量复现流水线')).toBeInTheDocument()
    expect(await screen.findByText('发布门控（HITL）')).toBeInTheDocument()

    // Type a query matching neither fixture — the list empties.
    const search = screen.getByLabelText('搜索 flow')
    await userEvent.type(search, '不存在的flow')
    expect(screen.queryByText('论文批量复现流水线')).not.toBeInTheDocument()
    expect(screen.queryByText('发布门控（HITL）')).not.toBeInTheDocument()

    // The empty-state copy the design renders when no flow matches.
    expect(screen.getByText(/没有匹配的 flow/i)).toBeInTheDocument()
  })

  it('the edit button routes to /flows/:id/edit (M2.3 route wiring)', async () => {
    await renderView()
    const card = (await screen.findByText('论文批量复现流水线')).closest('.flow-card') as HTMLElement
    const editBtn = within(card).getByRole('button', { name: /编辑画布/ })
    expect(editBtn).toHaveAttribute('data-action', 'edit')
    expect(editBtn).toHaveAttribute('data-flow-id', 'flow_repro_01')
    await userEvent.click(editBtn)
    // The edit button routes to the workflow canvas editor (M2.3 route wiring).
    // The route was changed from `/flows/:id/edit` to `/workflows/:id/canvas`
    // when the editor moved to the workflow canvas page.
    expect(pushMock).toHaveBeenCalledWith('/workflows/flow_repro_01/canvas')
  })

  it('the run button has data-action=run and data-flow-id (showDetail wiring)', async () => {
    await renderView()
    const card = (await screen.findByText('论文批量复现流水线')).closest('.flow-card') as HTMLElement
    // The card's run button — `运行` (data-action=run makes the accessible
    // name distinct from the run-row's "运行" status badge text).
    const runBtn = within(card).getByRole('button', { name: /^运行$/ })
    expect(runBtn).toHaveAttribute('data-action', 'run')
    expect(runBtn).toHaveAttribute('data-flow-id', 'flow_repro_01')
  })


  // ── 删除流程的级联选项（2026-12-26 产品走查）──────────────────────────
  /**
   * 在既有桩外面包一层：只记录 DELETE 打到哪，并按网关信封回执
   * （`{ success, data: { deleted, id, runsDeleted, runsKept } }` —— 计数在
   * data 里；走查时前端从顶层读过一次，回执静默退化成「Flow 已删除」）。
   */
  function captureDeletes(counts: { runsDeleted?: number; runsKept?: number } = {}): string[] {
    const deletes: string[] = []
    const base = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (init?.method === 'DELETE') {
        deletes.push(url)
        return new Response(
          JSON.stringify({
            success: true,
            data: { deleted: true, id: 'flow_gate_03', ...counts },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      return base(input, init)
    }) as typeof globalThis.fetch
    return deletes
  }

  async function openDeleteConfirm(): Promise<void> {
    const card = (await screen.findByText('发布门控（HITL）')).closest('.flow-card') as HTMLElement
    await userEvent.click(within(card).getByRole('button', { name: '删除此 Flow' }))
  }

  it('缺省勾上「同时删除运行记录」→ 确认 → DELETE 带 ?deleteRuns=1，回执报删了几条', async () => {
    const { FlowsView } = await import('@/components/flows-view')
    const deletes = captureDeletes({ runsDeleted: 1, runsKept: 0 })
    // 回执走 toast——挂上 ToastProvider 才渲染得出来
    render(
      <ToastProvider>
        <FlowsView />
      </ToastProvider>,
    )
    await openDeleteConfirm()
    const box = await screen.findByTestId('flow-delete-runs')
    expect(box).toBeChecked()
    // 批量摘要没回（桩不提供 summaries）→ 条数退回列表行自带的 runCount
    expect(screen.getByText('同时删除 1 条运行记录')).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('flow-delete-confirm'))
    await waitFor(() => expect(deletes).toEqual(['/api/workflows/flow_gate_03?deleteRuns=1']))
    expect(await screen.findByText('Flow 已删除，连同 1 条运行记录（账单保留）')).toBeInTheDocument()
  })

  it('还有在途运行的：如实说留下几条、去运行页删', async () => {
    const { FlowsView } = await import('@/components/flows-view')
    captureDeletes({ runsDeleted: 2, runsKept: 1 })
    render(
      <ToastProvider>
        <FlowsView />
      </ToastProvider>,
    )
    await openDeleteConfirm()
    await userEvent.click(await screen.findByTestId('flow-delete-confirm'))
    expect(
      await screen.findByText('Flow 已删除，连同 2 条运行记录（账单保留）'),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('1 条运行仍在进行，没有删——收尾后可在运行页删除'),
    ).toBeInTheDocument()
  })

  it('取消勾选 → 确认 → DELETE 不带级联参数（既有行为），回执不带运行计数', async () => {
    const { FlowsView } = await import('@/components/flows-view')
    const deletes = captureDeletes()
    render(
      <ToastProvider>
        <FlowsView />
      </ToastProvider>,
    )
    await openDeleteConfirm()
    await userEvent.click(await screen.findByTestId('flow-delete-runs'))
    expect(screen.getByTestId('flow-delete-runs')).not.toBeChecked()
    await userEvent.click(screen.getByTestId('flow-delete-confirm'))
    await waitFor(() => expect(deletes).toEqual(['/api/workflows/flow_gate_03']))
    expect(await screen.findByText('Flow 已删除')).toBeInTheDocument()
    expect(screen.queryByText(/连同 \d+ 条运行记录/)).toBeNull()
  })
})
