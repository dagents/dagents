import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RunsView } from '@/components/runs-view'
import { ToastProvider } from '@/components/toast'
import type { RunItem, RunStats } from '@/lib/runs'

/**
 * RunsView（全局运行页）组件测试 —— 不能靠肉眼验收时的行为护栏：
 *   §1 行渲染：时间 / 流程链接（?run=）/ 来源 chip / 状态 chip（九态词 + 色调）
 *   §2 筛选 → 查询串（状态分组逗号分隔 / 来源 / flowId）
 *   §3 行内动作：取消 / 去应答 / 续跑（仅 checkpoint resumable）/ 重跑（暖缓存）
 *   §4 加载更多（offset 翻页）
 *   §5 空态三来源 / 筛选无结果 / 加载失败重试
 *   §6 live 刷新：帧 tick 重拉已加载范围；WS 断线 10s 轮询兜底
 *   §7 流程已删的行不给死入口
 *   §8 行内看产出（2026-12-26）：展开 → GET /runs/:id/result → 终稿 + 产出清单；
 *      取过即缓存；在途 / 待输入的行不给展开钮
 *   §9 删除运行记录：已收尾的行有「删除」（confirm → DELETE）；页首清除已删流程的记录
 *
 * useRunActivity 用替身（真实现开 WS + 轮询，纯逻辑另有单测）；
 * fetch 桩按网关语义过滤 + 分页。
 */

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  activity: {
    // 测试替身按需给字段（旧网关形状 / 新网关形状都合法）
    stats: { active: 0, awaiting: 0 } as Partial<RunStats>,
    loaded: false,
    tick: 0,
    connected: true,
  },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
}))
vi.mock('@/lib/use-run-activity', () => ({
  useRunActivity: () => mocks.activity,
}))

function run(partial: Partial<RunItem> & { runId: string }, minute: number): RunItem {
  return {
    flowId: F1,
    flowName: 'Alpha flow',
    status: 'completed',
    source: 'canvas',
    startedAt: `2026-11-01T00:${String(minute).padStart(2, '0')}:00.000Z`,
    finishedAt: null,
    durationMs: 1200,
    inputPreview: `input of ${partial.runId}`,
    input: `full input of ${partial.runId}`,
    error: null,
    directoryId: null,
    createdAt: `2026-11-01T00:${String(minute).padStart(2, '0')}:00.000Z`,
    resumedFromRunId: null,
    stopReason: null,
    cost: null,
    priced: null,
    tokens: null,
    ...partial,
  }
}

const F1 = '11111111-1111-4111-8111-111111111111'
const F2 = '22222222-2222-4222-8222-222222222222'

const FIXTURE: RunItem[] = [
  run(
    { runId: 'r-run', status: 'running', source: 'canvas', flowId: F1, flowName: 'Alpha flow' },
    59,
  ),
  run(
    {
      runId: 'r-wait',
      status: 'awaiting_input',
      source: 'webhook',
      flowId: F1,
      flowName: 'Alpha flow',
    },
    58,
  ),
  run(
    { runId: 'r-ok', status: 'completed', source: 'schedule', flowId: F2, flowName: 'Beta flow' },
    57,
  ),
  run(
    {
      runId: 'r-part',
      status: 'partial_success',
      source: 'canvas',
      flowId: F2,
      flowName: 'Beta flow',
    },
    56,
  ),
  run({ runId: 'r-budget', status: 'budget_exceeded', source: 'canvas' }, 55),
  run({ runId: 'r-fail', status: 'failed', source: 'canvas', error: 'boom: node x' }, 54),
  run({ runId: 'r-stop', status: 'stopped', source: 'canvas', stopReason: 'user' }, 53),
  run({ runId: 'r-int', status: 'stopped', source: 'canvas', stopReason: 'interrupted' }, 52),
  run(
    { runId: 'r-canc', status: 'cancelled', source: 'chat', flowId: F2, flowName: 'Beta flow' },
    51,
  ),
  run({ runId: 'r-pend', status: 'pending', source: 'resume', resumedFromRunId: 'r-fail' }, 50),
  run({ runId: 'r-trial', status: 'completed', source: 'trial' }, 49),
  run({ runId: 'r-gone', status: 'failed', source: 'canvas', flowName: null }, 48),
]

interface Call {
  url: URL
  method: string
  body: string
}

interface FetchOptions {
  rows?: RunItem[]
  /** runId → checkpoint 状态；未列出的候选行回 404。 */
  resumable?: string[]
  /** 已删流程留下的运行记录条数（缺省 0 = 不露出清除入口）。 */
  orphanCount?: number
  /** runId → GET /runs/:id/result 的 data；未列出的回 404。 */
  results?: Record<string, unknown>
  /** DELETE /runs/:id 被网关拒绝时的原因（如 409）。 */
  deleteFail?: string
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/** 按网关语义过滤 + 分页的 /api/runs 桩，外加本页用到的其余端点。 */
function installFetch(opts: FetchOptions = {}): Call[] {
  const rows = opts.rows ?? FIXTURE
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : '' })
      const p = url.searchParams
      if (url.pathname === '/api/runs') {
        let hit = rows
        const statuses = (p.get('status') ?? '').split(',').filter(Boolean)
        const source = p.get('source')
        const flowId = p.get('flowId')
        if (statuses.length > 0) hit = hit.filter((r) => statuses.includes(r.status))
        if (source && source !== 'all') hit = hit.filter((r) => r.source === source)
        if (flowId) hit = hit.filter((r) => r.flowId === flowId)
        const limit = Number(p.get('limit'))
        const offset = Number(p.get('offset'))
        const page = hit.slice(offset, offset + limit)
        return json({
          success: true,
          data: page,
          offset,
          hasMore: offset + page.length < hit.length,
        })
      }
      if (url.pathname === '/api/workflows') {
        return json({
          success: true,
          data: {
            flows: [
              { id: F2, name: 'Beta flow' },
              { id: F1, name: 'Alpha flow' },
            ],
          },
        })
      }
      if (url.pathname === '/api/runs/orphans') {
        return method === 'DELETE'
          ? json({ success: true, data: { deleted: opts.orphanCount ?? 0 } })
          : json({ success: true, data: { count: opts.orphanCount ?? 0 } })
      }
      if (url.pathname.endsWith('/result')) {
        const id = url.pathname.split('/')[3] ?? ''
        const hit = opts.results?.[id]
        return hit
          ? json({ success: true, data: hit })
          : json({ success: false, error: 'run not found' }, 404)
      }
      if (method === 'DELETE' && url.pathname.startsWith('/api/runs/')) {
        const id = url.pathname.split('/')[3] ?? ''
        return opts.deleteFail
          ? json({ success: false, error: opts.deleteFail }, 409)
          : json({ success: true, data: { runId: id, deleted: true } })
      }
      if (url.pathname.endsWith('/checkpoint')) {
        const id = url.pathname.split('/')[4] ?? ''
        return (opts.resumable ?? []).includes(id)
          ? json({ success: true, data: { runId: id, status: 'resumable', completedNodeCount: 2 } })
          : json({ success: false, error: 'no checkpoint for run' }, 404)
      }
      if (url.pathname.endsWith('/cancel'))
        return json({ success: true, data: { status: 'cancelled' } })
      if (url.pathname.endsWith('/resume'))
        return json({ success: true, data: { runId: 'new-resume' } })
      if (url.pathname.endsWith('/run'))
        return json({ success: true, data: { runId: 'new-rerun' } })
      return json({ success: false, error: `stub miss ${method} ${url.pathname}` }, 404)
    }),
  )
  return calls
}

const listCalls = (calls: Call[]) => calls.filter((c) => c.url.pathname === '/api/runs')

function row(runId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`tr[data-run-id="${runId}"]`)
  if (!el) throw new Error(`row ${runId} not rendered`)
  return el
}

beforeEach(() => {
  mocks.push.mockReset()
  mocks.activity = { stats: { active: 0, awaiting: 0 }, loaded: false, tick: 0, connected: true }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('RunsView — §1 行渲染', () => {
  it('每行：流程名链接带 ?run=、来源 chip、九态状态词与色调、输入预览 title = 全文', async () => {
    const calls = installFetch()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    // 等探测静默（续跑入口）落地，避免测试结束后仍有请求在途：
    // 候选终态行（非试运行的 partial / budget / fail / stop / int / canc / gone）各探一次
    await waitFor(() =>
      expect(calls.filter((c) => c.url.pathname.endsWith('/checkpoint'))).toHaveLength(7),
    )

    const ok = row('r-ok')
    // 行的流程名与「打开」都落运行现场页（挑刺客户第 3 轮：此前全落画布旁观）
    expect(within(ok).getByRole('link', { name: 'Beta flow' })).toHaveAttribute(
      'href',
      '/runs/r-ok',
    )
    expect(ok.querySelector('[data-source="schedule"]')).toHaveTextContent('定时')

    const sourceWords: Array<[string, string]> = [
      ['r-run', '手动'],
      ['r-wait', 'Webhook'],
      ['r-ok', '定时'],
      ['r-trial', '试运行'],
      ['r-pend', '续跑'],
      ['r-canc', '历史'],
    ]
    for (const [id, word] of sourceWords) {
      expect(row(id).querySelector('.runs-source'), `${id} source`).toHaveTextContent(word)
    }

    const statusWords: Array<[string, string, string]> = [
      ['r-run', '运行中', 'live'],
      ['r-pend', '排队中', 'live'],
      ['r-wait', '等待输入', 'waiting'],
      ['r-ok', '已完成', 'ok'],
      ['r-part', '部分成功', 'warn'],
      ['r-budget', '预算停机', 'warn'],
      ['r-fail', '失败', 'fail'],
      ['r-stop', '已停止', 'neutral'],
      ['r-int', '已中断', 'neutral'],
      ['r-canc', '已取消', 'neutral'],
    ]
    for (const [id, word, tone] of statusWords) {
      const chip = row(id).querySelector('.runs-status')
      expect(chip, `${id} status`).toHaveTextContent(word)
      expect(chip).toHaveClass(`runs-st-${tone}`)
    }
    expect(within(row('r-ok')).getByText('input of r-ok')).toHaveAttribute(
      'title',
      'full input of r-ok',
    )
    expect(within(row('r-fail')).getByText('boom: node x')).toBeInTheDocument()
    expect(within(row('r-budget')).getByText('1.2s')).toBeInTheDocument()
  })

  it('最新在前（按网关返回顺序），并显示已加载条数', async () => {
    installFetch()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    const ids = Array.from(document.querySelectorAll('tr[data-run-id]')).map((tr) =>
      tr.getAttribute('data-run-id'),
    )
    expect(ids?.[0]).toBe('r-run')
    expect(ids?.[1]).toBe('r-wait')
    expect(screen.getByText('已加载 12 条')).toBeInTheDocument()
  })

  it('水位已加载时四个分组 tab 都带计数；页头不再把进行中 / 待输入重复一遍（挑刺客户第 5 轮）', async () => {
    mocks.activity = {
      stats: { active: 3, awaiting: 1, completed: 430, failed: 12 },
      loaded: true,
      tick: 0,
      connected: true,
    }
    installFetch()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    expect(screen.queryByTestId('runs-watermark')).toBeNull()
    expect(screen.getByRole('tab', { name: /进行中/ })).toHaveTextContent('3')
    expect(screen.getByRole('tab', { name: /待输入/ })).toHaveTextContent('1')
    expect(screen.getByRole('tab', { name: /已完成/ })).toHaveTextContent('430')
    expect(screen.getByRole('tab', { name: /^失败/ })).toHaveTextContent('12')
    expect(screen.getByRole('tab', { name: '全部' })).not.toHaveTextContent(/\d/)
  })

  it('旧网关只回 active / awaiting：已完成 / 失败两个 tab 不显示计数，不崩', async () => {
    mocks.activity = { stats: { active: 0, awaiting: 0 }, loaded: true, tick: 0, connected: true }
    installFetch()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    expect(screen.getByRole('tab', { name: /已完成/ })).not.toHaveTextContent(/\d/)
    expect(screen.getByRole('tab', { name: /^失败/ })).not.toHaveTextContent(/\d/)
  })
})

describe('RunsView — §2 筛选 → 查询串', () => {
  it('缺省：limit=50、offset=0、不带 source（网关缺省口径：排除试运行）、无 status / flowId', async () => {
    const calls = installFetch()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    const q = listCalls(calls)[0]!.url.searchParams
    expect(Object.fromEntries(q)).toEqual({ limit: '50', offset: '0' })
    expect(screen.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('button', { name: '全部来源' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('状态分组「进行中」→ status=pending,running；行只剩在途两行', async () => {
    const calls = installFetch()
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    await user.click(screen.getByRole('tab', { name: /进行中/ }))
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /进行中/ })).toHaveAttribute('aria-selected', 'true')
    })
    await waitFor(() => {
      expect(listCalls(calls).at(-1)?.url.searchParams.get('status')).toBe('pending,running')
    })
    await waitFor(() => expect(document.querySelectorAll('tr[data-run-id]')).toHaveLength(2))
    expect(row('r-run')).toBeInTheDocument()
    expect(row('r-pend')).toBeInTheDocument()
  })

  it('来源 chip「定时」→ source=schedule；流程下拉 → flowId', async () => {
    const calls = installFetch()
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    await user.click(screen.getByRole('button', { name: '定时' }))
    await waitFor(() =>
      expect(listCalls(calls).at(-1)?.url.searchParams.get('source')).toBe('schedule'),
    )
    await waitFor(() => expect(document.querySelectorAll('tr[data-run-id]')).toHaveLength(1))
    expect(row('r-ok')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('按工作流筛选'), F1)
    await waitFor(() => expect(listCalls(calls).at(-1)?.url.searchParams.get('flowId')).toBe(F1))
    await waitFor(() => expect(document.querySelector('tr[data-run-id]')).toBeNull())
    expect(screen.getByText('没有匹配的运行')).toBeInTheDocument()
  })
})

describe('RunsView — §3 行内动作', () => {
  it('在途：打开 + 取消（confirm → POST cancel）；挂起：去应答链接；不出现重跑', async () => {
    const calls = installFetch()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    const running = row('r-run')
    expect(within(running).getByRole('link', { name: '打开' })).toHaveAttribute(
      'href',
      '/runs/r-run',
    )
    expect(within(running).queryByRole('button', { name: '重跑' })).not.toBeInTheDocument()
    await user.click(within(running).getByRole('button', { name: '取消' }))
    await waitFor(() =>
      expect(
        calls.some(
          (c) => c.url.pathname === '/api/workflows/runs/r-run/cancel' && c.method === 'POST',
        ),
      ).toBe(true),
    )

    const wait = row('r-wait')
    expect(within(wait).getByRole('link', { name: '去应答' })).toHaveAttribute(
      'href',
      '/runs/r-wait',
    )
    expect(within(wait).queryByRole('link', { name: '打开' })).not.toBeInTheDocument()
  })

  it('取消：用户在 confirm 里反悔 → 不发请求', async () => {
    const calls = installFetch()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    await user.click(within(row('r-run')).getByRole('button', { name: '取消' }))
    expect(calls.some((c) => c.url.pathname.endsWith('/cancel'))).toBe(false)
  })

  it('续跑：只对 checkpoint resumable 的行出现 → POST resume → 跳新 run 的画布', async () => {
    const calls = installFetch({ resumable: ['r-fail'] })
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    expect(await within(row('r-fail')).findByRole('button', { name: '续跑' })).toBeInTheDocument()
    // 同为终态失败类、但 checkpoint 是 404 的行：没有入口（诚实不假承诺）
    expect(within(row('r-part')).queryByRole('button', { name: '续跑' })).not.toBeInTheDocument()
    expect(within(row('r-budget')).queryByRole('button', { name: '续跑' })).not.toBeInTheDocument()

    await user.click(within(row('r-fail')).getByRole('button', { name: '续跑' }))
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/runs/new-resume'))
    const resume = calls.find((c) => c.url.pathname === '/api/workflows/runs/r-fail/resume')
    expect(resume?.method).toBe('POST')
  })

  it('行上带 hasResumableCheckpoint（网关 2026-12-28 起）：一个 checkpoint 请求都不发，入口按它出现', async () => {
    // 此前每个失败 / 中止行都探一次 GET /checkpoint，没有断点的行全是 404
    const statuses = ['failed', 'partial_success', 'budget_exceeded', 'stopped', 'cancelled']
    const rows = FIXTURE.map((r) =>
      statuses.includes(r.status) ? { ...r, hasResumableCheckpoint: r.runId === 'r-fail' } : r,
    )
    const calls = installFetch({ rows })
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    expect(await within(row('r-fail')).findByRole('button', { name: '续跑' })).toBeInTheDocument()
    for (const id of ['r-part', 'r-budget', 'r-stop', 'r-int', 'r-canc']) {
      expect(within(row(id)).queryByRole('button', { name: '续跑' })).not.toBeInTheDocument()
    }
    // 给异步探测留出发生的时间，再断言确实没探
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(calls.filter((c) => c.url.pathname.endsWith('/checkpoint'))).toHaveLength(0)
  })

  it('重跑：暖缓存（warmFromRunId = 当前行 + 原输入与目录）→ 跳新 run 的画布', async () => {
    const calls = installFetch()
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    await waitFor(() =>
      expect(calls.some((c) => c.url.pathname.endsWith('/checkpoint'))).toBe(true),
    )
    // 候选终态行（非试运行的 partial / budget / fail / stop / int / canc / gone）各探一次
    await waitFor(() => {
      expect(calls.filter((c) => c.url.pathname.endsWith('/checkpoint'))).toHaveLength(7)
    })
    await user.click(within(row('r-ok')).getByRole('button', { name: '重跑' }))
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/runs/new-rerun'))
    const rerun = calls.find((c) => c.url.pathname === `/api/workflows/${F2}/run`)
    expect(rerun?.url.search).toBe('?async=1')
    expect(rerun?.method).toBe('POST')
    expect(JSON.parse(rerun!.body)).toEqual({
      input: 'full input of r-ok',
      warmFromRunId: 'r-ok',
    })
  })
})

describe('RunsView — §4 加载更多', () => {
  it('hasMore → 「加载更多」→ offset=50 追加第二页 → 到底显示「已加载全部」', async () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      run({ runId: `m-${String(i).padStart(3, '0')}` }, 59 - Math.floor(i / 60) - (i % 2)),
    )
    const calls = installFetch({ rows: many })
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 50 条')
    expect(document.querySelectorAll('tr[data-run-id]')).toHaveLength(50)
    await user.click(screen.getByRole('button', { name: '加载更多' }))
    await screen.findByText('已加载 60 条')
    expect(document.querySelectorAll('tr[data-run-id]')).toHaveLength(60)
    const last = listCalls(calls).at(-1)!.url.searchParams
    expect(last.get('offset')).toBe('50')
    expect(last.get('limit')).toBe('50')
    expect(screen.getByText('已加载全部')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '加载更多' })).not.toBeInTheDocument()
  })

  it('刷新在途时点「加载更多」：刷新回来按新长度重拉，不截掉刚加载的页（挑刺客户第 5 轮 P3-4：契约只在注释里）', async () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      run({ runId: `x-${String(i).padStart(3, '0')}` }, 59 - Math.floor(i / 60) - (i % 2)),
    )
    const calls = installFetch({ rows: many })
    // 刷新（offset=0 的重拉）在 flag 置位期间被扣住，直到放行——模拟「刷新在途」
    const inner = globalThis.fetch
    let deferTop = false
    let gate: Promise<void> | null = null
    let release: (() => void) | null = null
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const res = await inner(input, init)
        const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
        if (deferTop && url.pathname === '/api/runs' && url.searchParams.get('offset') === '0') {
          gate ??= new Promise<void>((r) => {
            release = r
          })
          await gate
        }
        return res
      }),
    )
    const user = userEvent.setup()
    const { rerender } = render(<RunsView />)
    await screen.findByText('已加载 50 条')
    await user.click(screen.getByRole('button', { name: '加载更多' }))
    await screen.findByText('已加载 100 条')

    // live 帧 tick → 刷新在途（limit=100 的重拉被扣住）
    deferTop = true
    mocks.activity = { stats: { active: 0, awaiting: 0 }, loaded: true, tick: 1, connected: true }
    rerender(<RunsView />)
    await waitFor(() => expect(release).not.toBeNull())

    // 期间用户点「加载更多」→ 120 条
    await user.click(screen.getByRole('button', { name: '加载更多' }))
    await screen.findByText('已加载 120 条')

    // 放行：刷新回来发现列表变长了 → 按新长度（120）重拉，而不是拿 100 条的结果覆盖
    deferTop = false
    release!()
    await waitFor(() => {
      const last = listCalls(calls).at(-1)!.url.searchParams
      expect(last.get('limit')).toBe('120')
      expect(last.get('offset')).toBe('0')
    })
    // 等重拉落地：行数不被截回 100
    await waitFor(() => {
      expect(document.querySelectorAll('tr[data-run-id]')).toHaveLength(120)
    })
    expect(screen.getByText('已加载全部')).toBeInTheDocument()
  })
})

describe('RunsView — §5 空态 / 错误态', () => {
  it('无任何运行：三种来源入口卡 + 去工作流；不出现「没有匹配」', async () => {
    installFetch({ rows: [] })
    render(<RunsView />)
    const empty = await screen.findByTestId('runs-empty')
    expect(within(empty).getByText('还没有运行记录')).toBeInTheDocument()
    for (const title of ['手动运行', '定时', 'Webhook']) {
      expect(within(empty).getByText(title)).toBeInTheDocument()
    }
    expect(within(empty).getByRole('link', { name: '去工作流' })).toHaveAttribute('href', '/')
    expect(screen.queryByText('没有匹配的运行')).not.toBeInTheDocument()
  })

  it('筛选无结果：「没有匹配的运行」+ 清除过滤器回到全部', async () => {
    const calls = installFetch()
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    await user.click(screen.getByRole('tab', { name: /待输入/ }))
    await waitFor(() => expect(row('r-wait')).toBeInTheDocument())
    await user.click(screen.getByRole('button', { name: '手动' }))
    // 待输入 ∩ 手动 = 空
    await screen.findByText('没有匹配的运行')
    await user.click(screen.getByRole('button', { name: '清除过滤器' }))
    await screen.findByText('已加载 12 条')
    const q = listCalls(calls).at(-1)!.url.searchParams
    expect(q.get('status')).toBeNull()
    expect(q.get('source')).toBeNull()
    expect(screen.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true')
  })

  it('首屏失败：「加载失败」+ 网关原因 + 重试；重试成功后出表', async () => {
    let fail = true
    const calls: Call[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
        calls.push({ url, method: 'GET', body: '' })
        if (url.pathname === '/api/runs' && fail) {
          return json({ success: false, error: 'gateway unavailable' }, 502)
        }
        if (url.pathname === '/api/workflows') return json({ success: true, data: { flows: [] } })
        if (url.pathname === '/api/runs')
          return json({ success: true, data: [FIXTURE[2]], offset: 0, hasMore: false })
        return json({ success: false, error: 'miss' }, 404)
      }),
    )
    const user = userEvent.setup()
    render(<RunsView />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('加载失败')
    expect(alert).toHaveTextContent('runs list failed (502): gateway unavailable')
    fail = false
    await user.click(within(alert).getByRole('button', { name: '重试' }))
    await screen.findByText('已加载 1 条')
    expect(listCalls(calls)).toHaveLength(2)
  })
})

describe('RunsView — §6 live 刷新', () => {
  it('帧 tick +1 → 重拉「已加载范围」（offset=0、limit=已加载行数）整表替换', async () => {
    let rows = FIXTURE
    const calls: Call[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
        calls.push({ url, method: 'GET', body: '' })
        if (url.pathname === '/api/runs') {
          const limit = Number(url.searchParams.get('limit'))
          const offset = Number(url.searchParams.get('offset'))
          const page = rows.slice(offset, offset + limit)
          return json({
            success: true,
            data: page,
            offset,
            hasMore: offset + page.length < rows.length,
          })
        }
        if (url.pathname === '/api/workflows') return json({ success: true, data: { flows: [] } })
        return json({ success: false, error: 'no checkpoint for run' }, 404)
      }),
    )
    const { rerender } = render(<RunsView />)
    await screen.findByText('已加载 12 条')
    // 期间：r-run 跑完
    rows = rows.map((r) => (r.runId === 'r-run' ? { ...r, status: 'completed' } : r))
    const before = listCalls(calls).length
    mocks.activity = { stats: { active: 0, awaiting: 0 }, loaded: true, tick: 1, connected: true }
    rerender(<RunsView />)
    await waitFor(() => expect(listCalls(calls).length).toBeGreaterThan(before))
    await waitFor(() =>
      expect(row('r-run').querySelector('.runs-status')).toHaveTextContent('已完成'),
    )
    const refresh = listCalls(calls).at(-1)!.url.searchParams
    expect(refresh.get('offset')).toBe('0')
    expect(refresh.get('limit')).toBe('12')
    expect(document.querySelectorAll('tr[data-run-id]')).toHaveLength(12)
  })

  it('WS 未连通 → 10s 轮询兜底（页面隐藏暂停）；重新连通后停轮询', async () => {
    // 假定时器下不用 waitFor（它自己也靠定时器轮询）—— 用 act + advance 显式推进
    vi.useFakeTimers()
    mocks.activity = { stats: { active: 0, awaiting: 0 }, loaded: true, tick: 0, connected: false }
    const calls = installFetch()
    const { rerender } = render(<RunsView />)
    const flush = async (ms = 0): Promise<void> => {
      for (let i = 0; i < 3; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms)
          ms = 0
        })
      }
    }
    await flush()
    expect(screen.getByText('已加载 12 条')).toBeInTheDocument()
    expect(screen.getByText('轮询')).toBeInTheDocument()
    const afterLoad = listCalls(calls).length

    // 10s 一拍：重拉已加载范围（offset=0、limit=已加载行数）
    await flush(10_000)
    expect(listCalls(calls).length).toBe(afterLoad + 1)
    const poll = listCalls(calls).at(-1)!.url.searchParams
    expect(poll.get('offset')).toBe('0')
    expect(poll.get('limit')).toBe('12')

    // 页面隐藏：跳过轮询
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    await flush(30_000)
    expect(listCalls(calls).length).toBe(afterLoad + 1)
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })

    // 重新连通：补拉一次后不再轮询
    mocks.activity = { stats: { active: 0, awaiting: 0 }, loaded: true, tick: 0, connected: true }
    rerender(<RunsView />)
    await flush()
    const afterReconnect = listCalls(calls).length
    expect(afterReconnect).toBe(afterLoad + 2)
    expect(screen.getByText('实时')).toBeInTheDocument()
    await flush(30_000)
    expect(listCalls(calls).length).toBe(afterReconnect)
  })
})

describe('RunsView — §6b 空表也能被点亮', () => {
  it('空态页面上别处起了一个运行：帧 tick → 重拉第一页 → 行出现、空态消失', async () => {
    let rows: RunItem[] = []
    const calls: Call[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(typeof input === 'string' ? input : String(input), 'http://localhost')
        calls.push({ url, method: 'GET', body: '' })
        if (url.pathname === '/api/runs') {
          return json({ success: true, data: rows, offset: 0, hasMore: false })
        }
        if (url.pathname === '/api/workflows') return json({ success: true, data: { flows: [] } })
        return json({ success: false, error: 'no checkpoint for run' }, 404)
      }),
    )
    const { rerender } = render(<RunsView />)
    await screen.findByTestId('runs-empty')
    const before = listCalls(calls).length

    // 页面开着：一个定时运行在后台起跑
    rows = [FIXTURE[2]!]
    mocks.activity = { stats: { active: 0, awaiting: 0 }, loaded: true, tick: 1, connected: true }
    rerender(<RunsView />)
    await screen.findByText('已加载 1 条')
    expect(screen.queryByTestId('runs-empty')).not.toBeInTheDocument()
    expect(row('r-ok')).toBeInTheDocument()
    expect(listCalls(calls).length).toBe(before + 1)
    expect(listCalls(calls).at(-1)!.url.searchParams.get('limit')).toBe('50')
  })
})

describe('RunsView — §7 流程已删', () => {
  it('flowName 为 null 的行：显示（已删除的工作流），不给任何跳转 / 重跑入口', async () => {
    installFetch()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    const gone = row('r-gone')
    expect(within(gone).getByText('（已删除的工作流）')).toBeInTheDocument()
    expect(gone.querySelector('a')).toBeNull()
    expect(within(gone).queryByRole('button', { name: '重跑' })).not.toBeInTheDocument()
    expect(within(gone).queryByRole('button', { name: '续跑' })).not.toBeInTheDocument()
  })
})

describe('RunsView — 成本（案例盈利轮：每次运行的实测成本上表）', () => {
  it('已计价显示四位小数成本；有 token 但单价未知标「未计价」；没有记账行不渲染', async () => {
    installFetch({
      rows: [
        run({ runId: 'r-priced', cost: 0.0631, priced: true, tokens: 1200 }, 59),
        run({ runId: 'r-unpriced', cost: 0, priced: false, tokens: 55 }, 58),
        run({ runId: 'r-bare', cost: null, priced: null, tokens: null }, 57),
      ],
    })
    render(<RunsView />)
    await screen.findByText('已加载 3 条')

    expect(screen.getByRole('columnheader', { name: '耗时 / 成本' })).toBeInTheDocument()
    const priced = within(row('r-priced')).getByTestId('runs-cost')
    expect(priced).toHaveTextContent('$0.0631')
    expect(within(row('r-unpriced')).getByTestId('runs-cost')).toHaveTextContent('未计价')
    // 不冒充 $0：未计价不是零成本
    expect(row('r-unpriced')).not.toHaveTextContent('$0.0000')
    expect(row('r-bare').querySelector('[data-testid="runs-cost"]')).toBeNull()
  })
})

const RESULT_OK = {
  runId: 'r-ok',
  flowId: F2,
  flowName: 'Beta flow',
  status: 'completed',
  final: { text: '终稿：一份周报', truncated: false, chars: 7 },
  finalNote: null,
  deliverables: [
    {
      nodeId: 'research',
      nodeLabel: '调研',
      ordinal: 0,
      status: 'done',
      subflowName: null,
      text: { text: '调研笔记第一行\n第二行', truncated: false, chars: 12 },
    },
    {
      nodeId: 'final',
      nodeLabel: '终稿',
      ordinal: 0,
      status: 'done',
      subflowName: null,
      text: { text: '终稿：一份周报', truncated: false, chars: 7 },
    },
  ],
  deliverablesTruncated: false,
}

describe('RunsView — §8 行内看产出（2026-12-26 产品走查）', () => {
  it('展开 → GET /runs/:id/result → 行下摊开终稿与按节点折叠的产出清单（终稿那组排最前）', async () => {
    const calls = installFetch({ results: { 'r-ok': RESULT_OK } })
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    const expand = within(row('r-ok')).getByTestId('runs-expand')
    expect(expand).toHaveAttribute('aria-expanded', 'false')
    expect(calls.filter((c) => c.url.pathname.endsWith('/result'))).toHaveLength(0)

    await user.click(expand)
    const detail = await screen.findByTestId('runs-detail-row')
    expect(calls.find((c) => c.url.pathname === `/api/runs/r-ok/result`)).toBeTruthy()
    expect(within(detail).getByTestId('runs-final-text')).toHaveTextContent('终稿：一份周报')
    expect(expand).toHaveAttribute('aria-expanded', 'true')
    // 产出按节点分两行，含终稿的「终稿」行在「调研」行之前
    const groups = within(detail).getAllByTestId('runs-delv-group')
    expect(groups.map((g) => g.querySelector('.runs-delv-label')?.textContent)).toEqual([
      '终稿',
      '调研',
    ])
    expect(within(detail).getByRole('link', { name: '在画布中打开' })).toHaveAttribute(
      'href',
      `/workflows/${F2}/canvas?run=r-ok`,
    )
  })

  it('收起再展开不重拉（已收尾的运行产出不会变）', async () => {
    installFetch({ results: { 'r-ok': RESULT_OK } })
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    const expand = within(row('r-ok')).getByTestId('runs-expand')
    await user.click(expand)
    await screen.findByTestId('runs-detail-row')
    await user.click(expand)
    expect(screen.queryByTestId('runs-detail-row')).toBeNull()
    await user.click(expand)
    await screen.findByTestId('runs-detail-row')
    expect(
      screen.queryAllByTestId('runs-detail-row').filter((_, i, a) => a.indexOf(_) === i),
    ).toHaveLength(1)
    expect(
      vi.mocked(fetch).mock.calls.filter((c) => String(c[0]).endsWith('/api/runs/r-ok/result')),
    ).toHaveLength(1)
  })

  it('在途 / 排队 / 待输入的行没有展开钮与删除钮', async () => {
    installFetch()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    for (const id of ['r-run', 'r-pend', 'r-wait']) {
      expect(within(row(id)).queryByTestId('runs-expand'), id).toBeNull()
      expect(within(row(id)).queryByTestId('runs-delete'), id).toBeNull()
    }
  })

  it('取产出失败：展开行里如实报错（role=alert）', async () => {
    installFetch({ results: {} })
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    await user.click(within(row('r-ok')).getByTestId('runs-expand'))
    const detail = await screen.findByTestId('runs-detail-row')
    expect(await within(detail).findByRole('alert')).toHaveTextContent('读取产出失败')
  })

  it('没有产出的运行：摊开后直说，不留一片空白', async () => {
    installFetch({
      results: {
        'r-fail': {
          runId: 'r-fail',
          flowId: F1,
          flowName: 'Alpha flow',
          status: 'failed',
          final: null,
          finalNote: 'none',
          deliverables: [],
          deliverablesTruncated: false,
        },
      },
    })
    const user = userEvent.setup()
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    await user.click(within(row('r-fail')).getByTestId('runs-expand'))
    expect(await screen.findByText(/这次运行没有留下产出/)).toBeInTheDocument()
  })
})

describe('RunsView — §9 删除运行记录（2026-12-26）', () => {
  it('已收尾的行：删除 → confirm → DELETE /runs/:id → 行消失', async () => {
    const calls = installFetch()
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    // 回执走 toast——挂上 ToastProvider 才渲染得出来
    render(
      <ToastProvider>
        <RunsView />
      </ToastProvider>,
    )
    await screen.findByText('已加载 12 条')
    await user.click(within(row('r-ok')).getByTestId('runs-delete'))
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'DELETE' && c.url.pathname === '/api/runs/r-ok'),
      ).toBeTruthy(),
    )
    await waitFor(() => expect(document.querySelector('tr[data-run-id="r-ok"]')).toBeNull())
    expect(screen.getByText('已删除运行记录')).toBeInTheDocument()
  })

  it('confirm 里反悔 → 不发请求', async () => {
    const calls = installFetch()
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    await user.click(within(row('r-ok')).getByTestId('runs-delete'))
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0)
    expect(document.querySelector('tr[data-run-id="r-ok"]')).not.toBeNull()
  })

  it('网关拒绝（如在途 409）：原因进 toast，行保留', async () => {
    installFetch({ deleteFail: '运行仍在进行——先取消，收尾后再删除' })
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(
      <ToastProvider>
        <RunsView />
      </ToastProvider>,
    )
    await screen.findByText('已加载 12 条')
    await user.click(within(row('r-ok')).getByTestId('runs-delete'))
    expect(await screen.findByText(/运行仍在进行/)).toBeInTheDocument()
    expect(document.querySelector('tr[data-run-id="r-ok"]')).not.toBeNull()
  })

  it('页首「清除已删除流程的记录（n）」：confirm → DELETE /runs/orphans → 回执、入口消失', async () => {
    const calls = installFetch({ orphanCount: 3 })
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(
      <ToastProvider>
        <RunsView />
      </ToastProvider>,
    )
    const button = await screen.findByTestId('runs-clean-orphans')
    expect(button).toHaveTextContent('清除已删除流程的记录（3）')
    await user.click(button)
    await waitFor(() =>
      expect(
        calls.find((c) => c.method === 'DELETE' && c.url.pathname === '/api/runs/orphans'),
      ).toBeTruthy(),
    )
    expect(await screen.findByText('已清除 3 条运行记录')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('runs-clean-orphans')).toBeNull())
  })

  it('没有孤儿记录时不露出清除入口', async () => {
    installFetch({ orphanCount: 0 })
    render(<RunsView />)
    await screen.findByText('已加载 12 条')
    // 条数请求已回（0）之后再断言入口不出现
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some((c) => typeof c[0] === 'string' && c[0].endsWith('/api/runs/orphans')),
      ).toBe(true),
    )
    expect(screen.queryByTestId('runs-clean-orphans')).toBeNull()
  })
})
