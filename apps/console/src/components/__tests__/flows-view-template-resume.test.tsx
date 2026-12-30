import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { rememberTemplateResume, peekTemplateResume } from '@/lib/template-resume'

/**
 * 「从模板创建」确认框点「去设置」、配完回到首页（产品经理走查第 3 轮 P3-8）：
 * sessionStorage 里记着「刚才是哪张」→ 首页挂载时直接重开那张模板的确认框，
 * 读一次即清；没有记录时首页照常（不弹任何东西）。
 */
const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
}))

const FLOW = {
  id: 'flow_tpl_01',
  name: '已有流程',
  type: 'AGENTFLOW',
  status: 'idle',
  nodeCount: 1,
  updatedAt: '2026-12-29T10:00:00.000Z',
  versionHash: 'abc123',
  owner: null,
  runCount: 0,
  latestRunId: null,
}

const TEMPLATE = {
  id: 'case-weekly-deliverable',
  name: '实证稿件 · 周更',
  description: '一期交三件：终稿、证据清单、核查报告',
  icon: '📰',
  category: 'general',
  source: 'builtin',
  nodeCount: 4,
  agentRefs: [],
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('FlowsView — 模板确认框去设置后回得来', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
    window.sessionStorage.clear()
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.startsWith('/api/flow-templates')) {
        return json({ success: true, data: { templates: [TEMPLATE] } })
      }
      if (url.startsWith('/api/runs')) return json({ success: true, data: [] })
      if (url.startsWith('/api/workflows')) return json({ success: true, data: [FLOW] })
      if (url === '/api/cli-runtimes' || url === '/api/llm-providers') {
        // 没有模型：确认框会出「去设置」那段，不影响本例
        return json({ success: true, data: { deployment: 'native', runtimes: [], providers: [] } })
      }
      return json({ success: true, data: null })
    }) as typeof globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    window.sessionStorage.clear()
  })

  async function renderHome(): Promise<void> {
    const { FlowsView } = await import('@/components/flows-view')
    const { ToastProvider } = await import('@/components/toast')
    render(
      <ToastProvider>
        <FlowsView />
      </ToastProvider>,
    )
  }

  it('sessionStorage 里记着一张模板 → 首页挂载即重开它的确认框；记录读一次即清', async () => {
    rememberTemplateResume(TEMPLATE.id, TEMPLATE.name)
    await renderHome()
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveClass('ftpl-dialog')
    expect(await within(dialog).findByText(TEMPLATE.name)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /创建/ })).toBeInTheDocument()
    expect(peekTemplateResume()).toBeNull()
  })

  it('没有记录 → 首页照常，不弹模板对话框', async () => {
    await renderHome()
    expect(await screen.findByText(FLOW.name)).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
