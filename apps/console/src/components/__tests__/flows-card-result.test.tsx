/**
 * 首页以结果为中心（2026-12-26）——FlowsView 卡片面的集成：
 *   POST /api/runs/summary 每行带来的「上次产出 + 触发源」落到卡片标题行下面那一行；
 *   摘要没带这些字段（旧网关）或流程什么都没有 → 卡片不加这一行。
 * fetch 全程打桩（无网关）；`next/navigation` 的 mock 与 flows-list 测试同款。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
}))

const FLOWS = [
  { id: 'f-report', name: '竞品定价周报' },
  { id: 'f-failed', name: '最新一次失败的流程' },
  { id: 'f-bare', name: '从没跑过' },
  { id: 'f-legacy', name: '旧网关的摘要' },
  { id: 'f-partial', name: '最新一次部分成功的流程' },
  { id: 'f-stopped', name: '最新一次被停止的流程' },
]

const SUMMARIES = [
  {
    flowId: 'f-report',
    latestStatus: 'completed',
    latestRunId: 'r-9',
    latestRunAt: '2026-12-26T10:00:00.000Z',
    runCount: 9,
    latestOutputRunId: 'r-9',
    latestOutputAt: '2026-12-26T10:00:00.000Z',
    latestOutputPreview: '本周竞品定价对比 三个竞品里 A 最贵，B 次之',
    scheduleCount: 2,
    scheduleName: '每周一早上',
    scheduleCron: '0 8 * * 1',
    scheduleTimezone: 'Asia/Shanghai',
    nextRunAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    webhookEnabled: true,
  },
  {
    // 最新一次失败：「失败」徽章说最新一次，「上次产出」仍指向上一次交的东西
    flowId: 'f-failed',
    latestStatus: 'failed',
    latestRunId: 'r-12',
    latestRunAt: '2026-12-26T11:00:00.000Z',
    runCount: 12,
    latestOutputRunId: 'r-11',
    latestOutputAt: '2026-12-25T11:00:00.000Z',
    latestOutputPreview: '验收完成',
    scheduleCount: 0,
    scheduleName: null,
    scheduleCron: null,
    scheduleTimezone: null,
    nextRunAt: null,
    webhookEnabled: false,
  },
  // 什么都没有：字段是零值
  {
    flowId: 'f-bare',
    latestStatus: null,
    latestRunId: null,
    latestRunAt: null,
    runCount: 0,
    latestOutputRunId: null,
    latestOutputAt: null,
    latestOutputPreview: null,
    scheduleCount: 0,
    nextRunAt: null,
    webhookEnabled: false,
  },
  // 部分成功 / 已停止：此前都落进「已完成」绿点（挑刺客户第 4 轮 P1）
  {
    flowId: 'f-partial',
    latestStatus: 'partial_success',
    latestRunId: 'r-20',
    latestRunAt: '2026-12-26T12:00:00.000Z',
    runCount: 3,
    latestOutputRunId: null,
    latestOutputAt: null,
    latestOutputPreview: null,
    scheduleCount: 0,
    nextRunAt: null,
    webhookEnabled: false,
  },
  {
    flowId: 'f-stopped',
    latestStatus: 'stopped',
    latestRunId: 'r-21',
    latestRunAt: '2026-12-26T13:00:00.000Z',
    runCount: 2,
    latestOutputRunId: null,
    latestOutputAt: null,
    latestOutputPreview: null,
    scheduleCount: 0,
    nextRunAt: null,
    webhookEnabled: false,
  },
  // 旧网关：只有最初那五个字段
  {
    flowId: 'f-legacy',
    latestStatus: 'completed',
    latestRunId: 'r-1',
    latestRunAt: '2026-12-01T00:00:00.000Z',
    runCount: 1,
  },
]

const json = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

let originalFetch: typeof globalThis.fetch

beforeEach(() => {
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    if (url === '/api/runs/summary') return json({ summaries: SUMMARIES })
    // 展开区的运行历史：这些流程都没有
    if (url.startsWith('/api/runs?')) return json([])
    if (url === '/api/workflows') {
      return json(
        FLOWS.map((f) => ({
          id: f.id,
          name: f.name,
          description: null,
          status: 'draft',
          nodeCount: 4,
          updatedAt: '2026-12-26T00:00:00.000Z',
        })),
      )
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

const card = (name: string): HTMLElement =>
  screen.getByText(name).closest('.flow-card') as HTMLElement

/** 等卡片渲染出来（列表与摘要都是挂载后异步到的）再取卡。 */
const found = async (name: string): Promise<HTMLElement> => {
  await screen.findByText(name)
  return card(name)
}

describe('首页卡片：上次产出 + 下次触发', () => {
  it('标题行下面多一行：预览点进运行现场页；定时说下次几点；Webhook 一个标签', async () => {
    const { FlowsView } = await import('@/components/flows-view')
    render(<FlowsView />)
    const report = await found('竞品定价周报')
    const output = await within(report).findByTestId('flow-card-latest-output')
    expect(output.getAttribute('href')).toBe('/runs/r-9')
    expect(output).toHaveTextContent('本周竞品定价对比 三个竞品里 A 最贵，B 次之')
    // 预览是卡头的兄弟——不在 role="button" 的卡头里面（否则点击被卡头吃掉）
    expect(output.closest('[role="button"]')).toBeNull()
    const next = within(report).getByTestId('flow-card-next-run')
    expect(next.textContent).toMatch(/^定时 · 下次 (今天|明天) \d{2}:\d{2} · 等 2 个定时$/)
    expect(within(report).getByTestId('flow-card-webhook')).toHaveTextContent('Webhook')
  })

  it('最新一次失败：徽章说失败，「上次产出」仍指向上一次交的东西', async () => {
    const { FlowsView } = await import('@/components/flows-view')
    render(<FlowsView />)
    const failed = await found('最新一次失败的流程')
    const output = await within(failed).findByTestId('flow-card-latest-output')
    expect(output.getAttribute('href')).toBe('/runs/r-11')
    expect(output).toHaveTextContent('验收完成')
    expect(within(failed).getByText('失败')).toBeTruthy()
    expect(within(failed).queryByTestId('flow-card-next-run')).toBeNull()
  })

  it('状态徽章走运行页词表：部分成功是琥珀点、已停止是灰点，不再一律「已完成」绿点', async () => {
    const { FlowsView } = await import('@/components/flows-view')
    render(<FlowsView />)
    const partial = await found('最新一次部分成功的流程')
    const badge = await within(partial).findByTestId('flow-card-status')
    expect(badge).toHaveTextContent('部分成功')
    expect(badge).toHaveClass('draining')
    expect(badge).toHaveAttribute('data-status', 'partial_success')
    expect(within(partial).queryByText('已完成')).toBeNull()
    const stopped = await found('最新一次被停止的流程')
    const stoppedBadge = await within(stopped).findByTestId('flow-card-status')
    expect(stoppedBadge).toHaveTextContent('已停止')
    expect(stoppedBadge).toHaveClass('offline')
    // 成功的照旧绿点
    expect(await within(card('竞品定价周报')).findByTestId('flow-card-status')).toHaveClass('done')
  })

  it('什么都没有的流程、或摘要没带新字段（旧网关）：卡片不加这一行，也不报错', async () => {
    const { FlowsView } = await import('@/components/flows-view')
    render(<FlowsView />)
    await screen.findByText('从没跑过')
    await within(card('竞品定价周报')).findByTestId('flow-card-latest-output')
    for (const name of ['从没跑过', '旧网关的摘要']) {
      expect(card(name).querySelector('[data-testid="flow-card-result"]')).toBeNull()
    }
    expect(card('旧网关的摘要').textContent).toContain('已完成')
  })
})
