/**
 * 案例账本（案例盈利轮 R5）——两个读面的组件测试：
 *   §1 卡片面（FlowsView）：每张流程卡的副标题行带「成品率 · 每份成本」；没有已结束
 *      运行的流程不显示（不把「还没跑」说成 0%）；成品率低于一半按警示色；有未计价
 *      的运行时单位成本带「≥」。
 *   §2 展开区（FlowRunsPanel）：一条「案例账本」明细——成品 / 成品率 / 总花销 /
 *      单位成品成本 / 浪费 / 平均出品；未计价与在途如实点名。
 * fetch 全程打桩（无网关）；`next/navigation` 的 mock 与 flows-list 测试同款。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
}))

const FLOWS = [
  { id: 'f-healthy', name: '实证稿件周更' },
  { id: 'f-burning', name: '烧钱的流水线' },
  { id: 'f-legacy', name: 'R2 之前的老流程' },
  { id: 'f-fresh', name: '还没跑过' },
  { id: 'f-unpriced', name: '用过模型但没价格' },
]

const ECON_HEALTHY = {
  settled: 4,
  active: 0,
  completed: 3,
  yieldRate: 0.75,
  cost: 0.65,
  costPerDeliverable: 0.216667,
  wastedCost: 0.15,
  wastedShare: 0.230769,
  avgDurationMs: 4200,
  unpricedRuns: 0,
  priced: true,
}
const ECON_BURNING = {
  ...ECON_HEALTHY,
  settled: 3,
  completed: 1,
  yieldRate: 0.3333,
  cost: 1.2,
  costPerDeliverable: 1.2,
  wastedCost: 0.8,
  wastedShare: 0.6667,
  active: 1,
}
const ECON_LEGACY = {
  ...ECON_HEALTHY,
  settled: 2,
  completed: 2,
  yieldRate: 1,
  cost: 0.1,
  costPerDeliverable: 0.05,
  wastedCost: 0,
  wastedShare: 0,
  unpricedRuns: 1,
  priced: false,
}

/** 有 token 用量但没有一分钱计过价：此前卡片显示「≥$0.0000/份」（2026-12-31 产品经理走查第 2 轮 P3-4）。 */
const ECON_UNPRICED = {
  ...ECON_HEALTHY,
  settled: 2,
  completed: 2,
  yieldRate: 1,
  cost: 0,
  costPerDeliverable: 0,
  wastedCost: 0,
  wastedShare: 0,
  unpricedRuns: 2,
  priced: false,
}

const SUMMARIES = [
  {
    flowId: 'f-unpriced',
    latestStatus: 'completed',
    latestRunId: 'r-5',
    latestRunAt: null,
    runCount: 2,
    economics: ECON_UNPRICED,
  },
  {
    flowId: 'f-healthy',
    latestStatus: 'completed',
    latestRunId: 'r-1',
    latestRunAt: null,
    runCount: 4,
    economics: ECON_HEALTHY,
  },
  {
    flowId: 'f-burning',
    latestStatus: 'failed',
    latestRunId: 'r-2',
    latestRunAt: null,
    runCount: 3,
    economics: ECON_BURNING,
  },
  {
    flowId: 'f-legacy',
    latestStatus: 'completed',
    latestRunId: 'r-3',
    latestRunAt: null,
    runCount: 2,
    economics: ECON_LEGACY,
  },
  { flowId: 'f-fresh', latestStatus: null, latestRunId: null, latestRunAt: null, runCount: 0 },
]

const analytics = new Map<string, unknown>([
  ['f-healthy', ECON_HEALTHY],
  ['f-burning', ECON_BURNING],
  ['f-legacy', ECON_LEGACY],
  ['f-unpriced', ECON_UNPRICED],
  [
    'f-fresh',
    {
      ...ECON_HEALTHY,
      settled: 0,
      completed: 0,
      active: 1,
      yieldRate: null,
      cost: 0,
      costPerDeliverable: null,
      wastedCost: 0,
      wastedShare: 0,
      avgDurationMs: null,
    },
  ],
])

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
    if (url.startsWith('/api/runs?')) {
      // 只有 f-healthy 有运行历史；其余流程的展开区是「暂无运行记录」
      if (!url.includes('flowId=f-healthy')) return json([])
      return json([
        {
          runId: 'r-1',
          flowId: 'f-healthy',
          status: 'completed',
          source: 'schedule',
          startedAt: '2026-12-08T01:00:00.000Z',
          durationMs: 4200,
          inputPreview: '第 50 期',
          error: null,
          createdAt: '2026-12-08T01:00:00.000Z',
        },
      ])
    }
    const analyticsHit = url.match(/^\/api\/workflows\/([^/]+)\/analytics$/)
    if (analyticsHit) return json({ nodeTypes: [], economics: analytics.get(analyticsHit[1]!) })
    if (url === '/api/workflows') {
      return json(
        FLOWS.map((f) => ({
          id: f.id,
          name: f.name,
          description: null,
          status: 'draft',
          nodeCount: 4,
          updatedAt: '2026-12-08T00:00:00.000Z',
        })),
      )
    }
    return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

async function renderView() {
  const { FlowsView } = await import('@/components/flows-view')
  return render(<FlowsView />)
}

/** 等卡片渲染出来再取（列表与摘要都是挂载后异步到的）。 */
const found = async (name: string): Promise<string> => {
  await screen.findByText(name)
  return name
}
const card = (name: string): HTMLElement =>
  screen.getByText(name).closest('.flow-card') as HTMLElement
const head = (name: string): HTMLElement =>
  card(name).querySelector('.flow-card-head') as HTMLElement

describe('§1 卡片面：成品率与每份成本', () => {
  it('每张卡的副标题行带成品率与每份成本；数字来自 /api/runs/summary 的 economics', async () => {
    await renderView()
    const healthy = card(await found('实证稿件周更'))
    // 摘要是列表渲染后异步到的——等它落地
    const yieldChip = await within(healthy).findByTestId('flow-card-yield')
    expect(yieldChip).toHaveTextContent('成品率 75%')
    expect(within(healthy).getByTestId('flow-card-unit-cost')).toHaveTextContent('$0.2167/份')
    expect(within(healthy).getByTestId('flow-card-unit-cost')).not.toHaveTextContent('≥')
    expect(healthy.querySelector('.sub')!.textContent).toContain('4 次运行')
  })

  it('成品率低于一半按警示色；有未计价的运行时单位成本带「≥」并说明是下限', async () => {
    await renderView()
    const burning = card(await found('烧钱的流水线'))
    const yieldChip = await within(burning).findByTestId('flow-card-yield')
    expect(yieldChip).toHaveTextContent('成品率 33%')
    expect(yieldChip.classList.contains('is-low')).toBe(true)
    const legacy = card('R2 之前的老流程')
    const unit = within(legacy).getByTestId('flow-card-unit-cost')
    expect(unit).toHaveTextContent('≥$0.0500/份')
    expect(unit.getAttribute('title')).toContain('1 次运行未计价')
  })

  it('有用量但没有一分钱计过价：说「成本未计价」，不显示「≥$0.0000/份」这种噪声（2026-12-31 走查第 2 轮 P3-4）', async () => {
    await renderView()
    const unpriced = card(await found('用过模型但没价格'))
    const unit = await within(unpriced).findByTestId('flow-card-unit-cost')
    expect(unit).toHaveTextContent('成本未计价')
    expect(unit.textContent).not.toMatch(/0\.0000/)
    expect(unit.getAttribute('title')).toContain('2 次运行未计价')
  })

  it('还没有已结束运行的流程不显示账本（不把「还没跑」说成 0%）', async () => {
    await renderView()
    await screen.findByText('实证稿件周更')
    const fresh = card('还没跑过')
    expect(fresh.querySelector('[data-testid="flow-card-yield"]')).toBeNull()
    expect(fresh.textContent).toContain('未触发')
  })
})

describe('§2 展开区：案例账本明细', () => {
  it('展开卡片 → 一条案例账本：成品 / 成品率 / 总花销 / 单位成品成本 / 浪费 / 平均出品', async () => {
    await renderView()
    const head = card(await found('实证稿件周更')).querySelector('.flow-card-head') as HTMLElement
    await userEvent.click(head)
    const ledger = await within(card('实证稿件周更')).findByTestId('flow-ledger')
    expect(ledger).toHaveTextContent('案例账本')
    expect(ledger).toHaveTextContent('3 / 4 次')
    expect(ledger).toHaveTextContent('成品率75%')
    expect(ledger).toHaveTextContent('总花销$0.6500')
    expect(within(ledger).getByTestId('flow-ledger-unit-cost')).toHaveTextContent('$0.2167')
    expect(ledger).toHaveTextContent('浪费$0.1500（23%）')
    expect(ledger).toHaveTextContent('平均出品4.2s')
    // 全部计价、无在途 → 两条说明都不出现
    expect(ledger.querySelector('[data-testid="flow-ledger-unpriced"]')).toBeNull()
    expect(ledger.textContent).not.toContain('在途')
  })

  it('未计价与在途如实点名；单位成本带「≥」', async () => {
    await renderView()
    await userEvent.click(head(await found('R2 之前的老流程')))
    const ledger = await within(card('R2 之前的老流程')).findByTestId('flow-ledger')
    expect(within(ledger).getByTestId('flow-ledger-unit-cost')).toHaveTextContent('≥$0.0500')
    expect(within(ledger).getByTestId('flow-ledger-unpriced')).toHaveTextContent('1 次运行未计价')
    expect(ledger.textContent).toContain('下限')
  })

  it('在途运行不计入成品率分母，并单独说明', async () => {
    await renderView()
    const head = card(await found('烧钱的流水线')).querySelector('.flow-card-head') as HTMLElement
    await userEvent.click(head)
    const ledger = await within(card('烧钱的流水线')).findByTestId('flow-ledger')
    expect(ledger).toHaveTextContent('1 / 3 次')
    expect(ledger).toHaveTextContent('1 次运行在途，未计入')
  })

  it('没有已结束运行（只有 1 次在途）→ 不渲染账本', async () => {
    await renderView()
    const head = card(await found('还没跑过')).querySelector('.flow-card-head') as HTMLElement
    await userEvent.click(head)
    await within(card('还没跑过')).findByText(/暂无运行记录/)
    expect(card('还没跑过').querySelector('[data-testid="flow-ledger"]')).toBeNull()
  })
})
