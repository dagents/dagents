/**
 * RunDetail —— 运行现场页 `/runs/:runId`（2026-12-26，说需求 → 直接出结果的落点）。
 *
 * 钉住三种形态与三个动作：
 *   运行中   → 直播区（在跑的节点名）+ 停止；没有结果区、没有「再跑一次」；
 *   已完成   → 终稿与产出清单在上、「查看过程」折叠在下；再跑一次 = 同输入 +
 *              暖缓存（warmFromRunId），落到新运行的现场页；
 *   失败     → 失败原因（run 级错误 > 首个失败节点 > 元信息摘要）+ 断点可续时
 *              「从这里继续」；
 *   找不到   → 404 进「找不到这次运行」空态，不装作在加载。
 * 直播 SSE 在桩里一律 404（历史运行 / 不可用）—— 终端走 node-spans 回放，这正是
 * 降级路径。fetch 按 URL 打桩并记录调用。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/runs/run-1',
}))

const toastSpy = vi.hoisted(() => ({
  show: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}))
vi.mock('@/components/toast', () => ({ useToast: () => toastSpy }))

import { RunDetail, pickRunError, shouldShowInput } from '@/components/run-detail'
import { resetDirectoryOpenersCacheForTests } from '@/lib/directories'
import { saveReviseNote, type RunItem, type RunResult } from '@/lib/runs'
import type { RunNodeSpansResult } from '@/lib/node-spans'

const RUN_ID = '11111111-1111-4111-8111-111111111111'

const meta = (partial: Partial<RunItem> = {}): RunItem => ({
  runId: RUN_ID,
  flowId: 'flow-1',
  flowName: '调研竞品定价',
  status: 'completed',
  source: 'canvas',
  startedAt: '2026-12-26T10:00:00.000Z',
  finishedAt: '2026-12-26T10:02:00.000Z',
  durationMs: 120_000,
  inputPreview: '调研三个竞品',
  input: '调研三个竞品的定价策略，给我一份对比报告',
  error: null,
  directoryId: 'd1',
  createdAt: '2026-12-26T10:00:00.000Z',
  resumedFromRunId: null,
  stopReason: null,
  cost: 0.12,
  priced: true,
  tokens: 3000,
  ...partial,
})

const span = (nodeId: string, status: string, extra: Record<string, unknown> = {}) => ({
  nodeId,
  nodeLabel: nodeId.toUpperCase(),
  nodeType: 'platformAgent',
  ordinal: 0,
  status,
  error: null,
  startedAt: '2026-12-26T10:00:01.000Z',
  finishedAt: '2026-12-26T10:01:00.000Z',
  durationMs: 59_000,
  tokens: null,
  cost: null,
  traceId: null,
  input: null,
  output: { text: `${nodeId} 的产出` },
  ...extra,
})

const spansEnvelope = (
  runStatus: string,
  spans: unknown[],
  extra: Record<string, unknown> = {},
) => ({
  success: true,
  data: { runId: RUN_ID, spans, runStatus, runDurationMs: 120_000, ...extra },
})

const result = (partial: Partial<RunResult> = {}): RunResult => ({
  runId: RUN_ID,
  flowId: 'flow-1',
  flowName: '调研竞品定价',
  status: 'completed',
  final: { text: '# 对比报告\n竞品 A 最便宜', truncated: false, chars: 14 },
  finalNote: null,
  deliverables: [
    {
      nodeId: 'writer',
      nodeLabel: '撰写',
      ordinal: 0,
      status: 'done',
      subflowName: null,
      text: { text: '# 对比报告\n竞品 A 最便宜', truncated: false, chars: 14 },
    },
  ],
  deliverablesTruncated: false,
  ...partial,
})

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

interface Reply {
  status: number
  body: unknown
}

describe('RunDetail（运行现场页）', () => {
  let originalFetch: typeof globalThis.fetch
  let originalConfirm: typeof window.confirm
  let calls: Array<{ url: string; method: string; body: unknown }>
  let metaReply: Reply
  let spansReply: Reply
  let resultReply: Reply
  let checkpointReply: Reply
  // 页头的目录名与「打开目录」菜单（2026-12-26）。缺省 404：其余用例里
  // 目录清单读不到 → 不出目录名、按钮自己不渲染，不打扰那些用例的断言。
  let dirsReply: Reply
  let openersReply: Reply
  let openReply: Reply
  // 挂起应答（2026-12-28）：缺省没桩到；用例里显式给
  let answerReply: Reply
  /** 推荐回答端点（2026-12-29）：缺省 404 = 没有推荐（旧网关 / 生成失败），输入框照常。 */
  let suggestionsReply: Reply

  beforeEach(() => {
    resetDirectoryOpenersCacheForTests()
    originalFetch = globalThis.fetch
    originalConfirm = window.confirm
    calls = []
    pushMock.mockReset()
    for (const fn of Object.values(toastSpy)) fn.mockReset()
    metaReply = { status: 200, body: { success: true, data: meta() } }
    spansReply = {
      status: 200,
      body: spansEnvelope('completed', [span('writer', 'done')]),
    }
    resultReply = { status: 200, body: { success: true, data: result() } }
    checkpointReply = {
      status: 200,
      body: {
        success: true,
        data: { runId: RUN_ID, status: 'consumed', completedNodeCount: 1, awaiting: null },
      },
    }
    dirsReply = { status: 404, body: { success: false, error: 'not stubbed' } }
    openersReply = { status: 404, body: { success: false, error: 'not stubbed' } }
    openReply = { status: 200, body: { success: true, data: { opened: true } } }
    answerReply = { status: 200, body: { success: true } }
    suggestionsReply = { status: 404, body: { success: false, error: 'not stubbed' } }
    window.confirm = vi.fn(() => true)
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
      if (url === `/api/runs/${RUN_ID}`) return json(metaReply.status, metaReply.body)
      if (url === '/api/directories') return json(dirsReply.status, dirsReply.body)
      if (url === '/api/directories/openers') return json(openersReply.status, openersReply.body)
      if (/^\/api\/directories\/[^/]+\/open$/.test(url)) {
        return json(openReply.status, openReply.body)
      }
      if (url.endsWith('/node-spans')) return json(spansReply.status, spansReply.body)
      if (url === `/api/runs/${RUN_ID}/result`) return json(resultReply.status, resultReply.body)
      if (url.endsWith('/checkpoint')) return json(checkpointReply.status, checkpointReply.body)
      if (url.endsWith('/answer-suggestions')) {
        return json(suggestionsReply.status, suggestionsReply.body)
      }
      if (url.endsWith('/live')) return json(404, { success: false, error: 'not live' })
      if (url.endsWith('/cancel')) {
        return json(200, { success: true, data: { runId: RUN_ID, cancelled: true } })
      }
      if (url.endsWith('/answer')) {
        return answerReply.status === 200
          ? json(200, { success: true, data: { runId: RUN_ID } })
          : json(answerReply.status, answerReply.body)
      }
      if (url.endsWith('/resume')) {
        return json(200, { success: true, data: { runId: 'run-3' } })
      }
      if (url === '/api/workflows/flow-1/run?async=1') {
        return json(200, { success: true, data: { runId: 'run-2', async: true } })
      }
      return json(404, { success: false, error: `not stubbed: ${method} ${url}` })
    }) as typeof globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    window.confirm = originalConfirm
  })

  const callsTo = (suffix: string, method = 'GET') =>
    calls.filter((c) => c.url.endsWith(suffix) && c.method === method)

  /** 让页头的「打开目录」有东西可选（一个 IDE + 文件管理器，macOS 网关）。 */
  const stubOpeners = (): void => {
    openersReply = {
      status: 200,
      body: {
        success: true,
        data: {
          deployment: 'native',
          platform: 'darwin',
          openers: [
            { id: 'vscode', kind: 'ide', label: 'Visual Studio Code' },
            { id: 'files', kind: 'files', label: 'Finder' },
          ],
        },
      },
    }
  }

  it('已完成：终稿与产出清单在上、「查看过程」折叠在下，画布入口指向这次运行', async () => {
    render(<RunDetail runId={RUN_ID} />)
    expect(await screen.findByTestId('runs-final-text')).toHaveTextContent('竞品 A 最便宜')
    expect(screen.getByTestId('run-detail-title')).toHaveTextContent('调研竞品定价')
    expect(screen.getByTestId('run-detail-status')).toHaveTextContent('已完成')
    // 输入与流程名不同 → 显示「这次给的输入」
    expect(screen.getByTestId('run-detail-input')).toHaveTextContent('调研三个竞品的定价策略')
    // 画布旁观是「查看是怎么做的」；产出区不再重复一个「在画布中打开」
    expect(screen.getByTestId('run-detail-canvas')).toHaveAttribute(
      'href',
      `/workflows/flow-1/canvas?run=${RUN_ID}`,
    )
    expect(screen.queryByText('在画布中打开')).not.toBeInTheDocument()
    // 运行中才有的动作不出现；已完成的运行不可续跑
    expect(screen.queryByTestId('run-detail-cancel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('run-detail-resume')).not.toBeInTheDocument()
    expect(screen.queryByTestId('run-detail-error')).not.toBeInTheDocument()
    // 过程折叠：摘要带节点数
    const process = screen.getByTestId('run-detail-process')
    expect(process).not.toHaveAttribute('open')
    expect(within(process).getByText('查看过程')).toBeInTheDocument()
    expect(within(process).getByText(/1 个节点/)).toBeInTheDocument()
    // 终态只读一次产出（收尾 effect 只在进入终态时跑一次）
    expect(callsTo('/result')).toHaveLength(1)
  })

  it('再跑一次：同输入 + 暖缓存（warmFromRunId）起一条新运行，落到它的现场页', async () => {
    const user = userEvent.setup()
    render(<RunDetail runId={RUN_ID} />)
    const rerun = await screen.findByTestId('run-detail-rerun')
    await user.click(rerun)
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/runs/run-2'))
    const starts = callsTo('/run?async=1', 'POST')
    expect(starts).toHaveLength(1)
    expect(starts[0]!.body).toEqual({
      input: '调研三个竞品的定价策略，给我一份对比报告',
      directoryId: 'd1',
      warmFromRunId: RUN_ID,
    })
  })

  it('页头：项目目录名（悬停看全路径）+「打开目录」菜单；选 IDE 只 POST 目录 id 与打开器', async () => {
    const user = userEvent.setup()
    stubOpeners()
    dirsReply = {
      status: 200,
      body: {
        success: true,
        data: {
          items: [
            {
              id: 'd1',
              path: '/Users/dev/我的项目',
              name: '我的项目',
              settings: {},
              createdAt: '2026-11-01T08:00:00Z',
              updatedAt: '2026-11-01T08:00:00Z',
            },
          ],
        },
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    const chip = await screen.findByTestId('run-detail-directory')
    expect(chip).toHaveTextContent('我的项目')
    expect(chip.getAttribute('title')).toBe('/Users/dev/我的项目')

    await user.click(await screen.findByTestId('dir-open-trigger'))
    const menu = screen.getByTestId('dir-open-menu')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['用 Visual Studio Code 打开', '在访达中打开'])
    await user.click(within(menu).getByRole('menuitem', { name: '用 Visual Studio Code 打开' }))
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/open'))).toHaveLength(1),
    )
    // 目录只传 id：请求里不出现路径（路径只在网关侧按 id 解析）
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/open'))).toEqual({
      url: '/api/directories/d1/open',
      method: 'POST',
      body: { opener: 'vscode' },
    })
  })

  it('这次运行登记的目录已被注销：页头如实写「项目目录已删除」，不给打不开的按钮', async () => {
    stubOpeners()
    dirsReply = { status: 200, body: { success: true, data: { items: [] } } }
    render(<RunDetail runId={RUN_ID} />)
    expect(await screen.findByTestId('run-detail-directory')).toHaveTextContent('项目目录已删除')
    await screen.findByTestId('runs-final-text')
    expect(screen.queryByTestId('dir-open-trigger')).toBeNull()
  })

  it('运行没有登记目录（如旧运行）：页头不出目录名、也不出打开按钮', async () => {
    stubOpeners()
    metaReply = { status: 200, body: { success: true, data: meta({ directoryId: null }) } }
    render(<RunDetail runId={RUN_ID} />)
    await screen.findByTestId('runs-final-text')
    expect(screen.queryByTestId('run-detail-directory')).toBeNull()
    expect(screen.queryByTestId('dir-open-trigger')).toBeNull()
  })

  it('运行中：直播区显示在跑的节点、可停止；没有结果区与「再跑一次」', async () => {
    metaReply = {
      status: 200,
      body: {
        success: true,
        data: meta({ status: 'running', finishedAt: null, durationMs: null }),
      },
    }
    spansReply = {
      status: 200,
      body: spansEnvelope('running', [span('writer', 'running'), span('planner', 'done')]),
    }
    const user = userEvent.setup()
    render(<RunDetail runId={RUN_ID} />)
    expect(await screen.findByTestId('run-detail-running-nodes')).toHaveTextContent('WRITER')
    expect(screen.getByText('已完成 1 个节点')).toBeInTheDocument()
    expect(screen.getByTestId('run-detail-status')).toHaveTextContent('运行中')
    expect(screen.queryByTestId('run-detail-settled')).not.toBeInTheDocument()
    expect(screen.queryByTestId('run-detail-rerun')).not.toBeInTheDocument()
    // 没收尾就不读产出
    expect(callsTo('/result')).toHaveLength(0)

    await user.click(screen.getByTestId('run-detail-cancel'))
    await waitFor(() => expect(callsTo('/cancel', 'POST')).toHaveLength(1))
    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(toastSpy.info).toHaveBeenCalledWith('已请求停止，等待运行收敛…', 4000)
  })

  it('失败：显示原因（首个失败节点的错误），断点可续时给「从这里继续」', async () => {
    const user = userEvent.setup()
    metaReply = {
      status: 200,
      body: {
        success: true,
        data: meta({
          status: 'failed',
          finishedAt: null,
          durationMs: 30_000,
          error: 'writer: boom',
        }),
      },
    }
    spansReply = {
      status: 200,
      body: spansEnvelope('failed', [
        span('planner', 'done'),
        span('writer', 'failed', { error: 'CLI 退出码 1：boom' }),
      ]),
    }
    resultReply = {
      status: 200,
      body: {
        success: true,
        data: result({ status: 'failed', final: null, finalNote: 'none', deliverables: [] }),
      },
    }
    checkpointReply = {
      status: 200,
      body: {
        success: true,
        data: { runId: RUN_ID, status: 'resumable', completedNodeCount: 1, awaiting: null },
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    const errorBox = await screen.findByTestId('run-detail-error')
    expect(errorBox).toHaveTextContent('运行没跑成')
    expect(errorBox).toHaveTextContent('CLI 退出码 1：boom')
    expect(screen.getByTestId('run-detail-status')).toHaveTextContent('失败')
    // 断点探测是收尾后的一次异步 GET /checkpoint —— 入口随它出现
    await user.click(await screen.findByTestId('run-detail-resume'))
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/runs/run-3'))
    expect(callsTo('/resume', 'POST')).toHaveLength(1)
  })

  it('元信息行带 hasResumableCheckpoint=true：不探 checkpoint，入口直接出现', async () => {
    const user = userEvent.setup()
    metaReply = {
      status: 200,
      body: { success: true, data: meta({ status: 'failed', hasResumableCheckpoint: true }) },
    }
    spansReply = {
      status: 200,
      body: spansEnvelope('failed', [span('writer', 'failed', { error: 'writer: boom' })]),
    }
    resultReply = {
      status: 200,
      body: {
        success: true,
        data: result({ status: 'failed', final: null, finalNote: 'none', deliverables: [] }),
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    await user.click(await screen.findByTestId('run-detail-resume'))
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/runs/run-3'))
    expect(callsTo('/checkpoint')).toHaveLength(0)
  })

  it('元信息行说没有断点（hasResumableCheckpoint=false）：不探——此前每打开一次失败的运行，网络面板里就是一条 404', async () => {
    metaReply = {
      status: 200,
      body: { success: true, data: meta({ status: 'failed', hasResumableCheckpoint: false }) },
    }
    spansReply = {
      status: 200,
      body: spansEnvelope('failed', [span('writer', 'failed', { error: 'writer: boom' })]),
    }
    resultReply = {
      status: 200,
      body: {
        success: true,
        data: result({ status: 'failed', final: null, finalNote: 'none', deliverables: [] }),
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    await screen.findByTestId('run-detail-error')
    await waitFor(() => expect(callsTo('/result')).toHaveLength(1))
    expect(callsTo('/checkpoint')).toHaveLength(0)
    expect(screen.queryByTestId('run-detail-resume')).toBeNull()
  })

  it('失败定位（2026-12-29 产品走查第 1 轮 P2-5 / P2-4）：出错节点就地可见 + 直达它的检查器；自定义函数抛错有人话层', async () => {
    const err =
      'custom function threw: Error: upstream 503: service unavailable\n    at eval (eval at <anonymous>)'
    metaReply = {
      status: 200,
      body: { success: true, data: meta({ status: 'failed', error: err }) },
    }
    spansReply = {
      status: 200,
      // 真网关：节点级失败时 runError（checkpoint 的 failedAt）也有值——不能拿它当「没有出错节点」
      body: spansEnvelope('failed', [span('boom', 'failed', { error: err })], { runError: err }),
    }
    resultReply = {
      status: 200,
      body: {
        success: true,
        data: result({ status: 'failed', final: null, finalNote: 'none', deliverables: [] }),
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    await screen.findByTestId('run-detail-error')
    expect(screen.getByTestId('run-detail-error-title')).toHaveTextContent(
      '自定义代码节点抛了异常：upstream 503: service unavailable',
    )
    // 哪个节点出的问题就在错误块里（此前要跳画布自己找标红的节点）
    const node = screen.getByTestId('run-detail-error-node')
    expect(node).toHaveTextContent('出错节点：BOOM')
    expect(screen.getByRole('link', { name: '去画布改这个节点' })).toHaveAttribute(
      'href',
      `/workflows/flow-1/canvas?run=${RUN_ID}&node=boom`,
    )
  })

  it('失败原因有人话层（2026-12-28）：机器错翻成结论 + 怎么办 + 直达入口，原文折叠在「技术细节」里', async () => {
    metaReply = {
      status: 200,
      body: { success: true, data: meta({ status: 'failed', error: 'spawn claude ENOENT' }) },
    }
    spansReply = {
      status: 200,
      body: spansEnvelope('failed', [span('writer', 'failed', { error: 'spawn claude ENOENT' })]),
    }
    resultReply = {
      status: 200,
      body: {
        success: true,
        data: result({ status: 'failed', final: null, finalNote: 'none', deliverables: [] }),
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    const errorBox = await screen.findByTestId('run-detail-error')
    expect(errorBox).toHaveTextContent('运行没跑成')
    expect(screen.getByTestId('run-detail-error-title')).toHaveTextContent(
      '本机没有找到 claude 命令行',
    )
    expect(errorBox).toHaveTextContent('装好并登录后再运行')
    expect(screen.getByRole('link', { name: '查看 CLI 运行时' })).toHaveAttribute(
      'href',
      '/settings?tab=runtimes',
    )
    // 原文还在（折叠），没有被替换掉
    const details = errorBox.querySelector('details')
    expect(details).not.toBeNull()
    expect(details).toHaveTextContent('spawn claude ENOENT')
  })

  it('认不出来的错误照旧原文直出（不硬套人话）', async () => {
    metaReply = {
      status: 200,
      body: { success: true, data: meta({ status: 'failed', error: 'boom: node x' }) },
    }
    spansReply = {
      status: 200,
      body: spansEnvelope('failed', [span('writer', 'failed', { error: 'boom: node x' })]),
    }
    resultReply = {
      status: 200,
      body: {
        success: true,
        data: result({ status: 'failed', final: null, finalNote: 'none', deliverables: [] }),
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    const errorBox = await screen.findByTestId('run-detail-error')
    expect(errorBox).toHaveTextContent('boom: node x')
    expect(screen.queryByTestId('run-detail-error-title')).toBeNull()
    expect(errorBox.querySelector('details')).toBeNull()
  })

  it('挂起等输入：现场页直接应答（2026-12-28）——问题 + 输入框 → POST answer → 等待继续', async () => {
    const user = userEvent.setup()
    spansReply = {
      status: 200,
      body: spansEnvelope('awaiting_input', [span('planner', 'done'), span('gate', 'running')]),
    }
    checkpointReply = {
      status: 200,
      body: {
        success: true,
        data: {
          runId: RUN_ID,
          status: 'awaiting_input',
          completedNodeCount: 1,
          awaiting: {
            nodeId: 'gate',
            prompt: '按计划 A 还是 B？',
            inputType: 'text',
            deadlineAt: '2026-12-29T06:00:00.000Z',
          },
        },
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    const box = await screen.findByTestId('run-awaiting-answer')
    expect(box).toHaveTextContent('按计划 A 还是 B？')
    // 应答窗什么时候关，摆在问题旁边（挑刺客户第 3 轮：此前从通知点进来的人不知道这扇窗会关）
    expect(screen.getByTestId('run-awaiting-deadline')).toHaveTextContent('应答窗将于')
    expect(screen.getByTestId('run-awaiting-deadline').textContent).toMatch(
      /[0-9]{2}[-/.][0-9]{2} [0-9]{2}:[0-9]{2}/,
    )
    // 车票退为备用入口，不再是唯一出路
    expect(screen.queryByRole('button', { name: '去应答' })).toBeNull()
    expect(screen.getByRole('link', { name: /也可以去画布里应答/ })).toHaveAttribute(
      'href',
      `/workflows/flow-1/canvas?run=${RUN_ID}`,
    )
    await user.type(screen.getByRole('textbox', { name: '按计划 A 还是 B？' }), '选 A')
    await user.click(screen.getByRole('button', { name: '继续运行' }))
    await waitFor(() => expect(callsTo('/answer', 'POST')).toHaveLength(1))
    expect(callsTo('/answer', 'POST')[0]!.body).toEqual({ answer: '选 A' })
    expect(await screen.findByTestId('run-awaiting-sent')).toHaveTextContent(
      '已提交，等待流程继续…',
    )
  })

  it('挂起等输入（选择型）：options 摆成可点的卡片 + 输入框始终在场；读不到挂起载荷就退回车票', async () => {
    const user = userEvent.setup()
    checkpointReply = {
      status: 200,
      body: {
        success: true,
        data: {
          runId: RUN_ID,
          status: 'awaiting_input',
          completedNodeCount: 1,
          awaiting: {
            nodeId: 'gate',
            prompt: '放行吗？',
            inputType: 'confirm',
            options: ['放行', '驳回'],
          },
        },
      },
    }
    spansReply = {
      status: 200,
      body: spansEnvelope('awaiting_input', [span('gate', 'running')]),
    }
    const first = render(<RunDetail runId={RUN_ID} />)
    // 2026-12-29：不再是下拉——卡片点一下就填进输入框（可改），不点也能自己写
    const chips = await screen.findAllByTestId('answer-suggestion')
    expect(chips.map((c) => c.textContent)).toEqual(['放行', '驳回'])
    expect(screen.getByTestId('answer-suggestions')).toHaveAttribute('data-source', 'options')
    expect(screen.queryByRole('combobox')).toBeNull()
    // 自带选项 → 不去调推荐端点
    expect(callsTo('/answer-suggestions', 'GET')).toHaveLength(0)
    const box = screen.getByRole('textbox', { name: '放行吗？' }) as HTMLTextAreaElement
    expect(box.placeholder).toBe('其他（自己写）…')
    await user.click(chips[0]!)
    expect(box.value).toBe('放行')
    expect(chips[0]).toHaveAttribute('aria-pressed', 'true')
    // 点完还能改
    await user.clear(box)
    await user.type(box, '放行，但先看第二版')
    expect(box.value).toBe('放行，但先看第二版')
    expect(chips[0]).toHaveAttribute('aria-pressed', 'false')
    first.unmount()

    // 旧网关 / 端点出错：checkpoint 不是 awaiting_input → 车票
    checkpointReply = {
      status: 200,
      body: {
        success: true,
        data: { runId: RUN_ID, status: 'resumable', completedNodeCount: 1, awaiting: null },
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    const ticket = await screen.findByTestId('run-detail-awaiting')
    await waitFor(() => expect(ticket).toHaveTextContent('流程在等你的输入'))
    expect(screen.queryByTestId('run-awaiting-answer')).toBeNull()
  })

  it('挂起等输入（自由文本、节点没给选项）：按需拉推荐回答 → 点一条填进输入框（可改）→ 继续运行', async () => {
    const user = userEvent.setup()
    spansReply = {
      status: 200,
      body: spansEnvelope('awaiting_input', [span('gate', 'running')]),
    }
    checkpointReply = {
      status: 200,
      body: {
        success: true,
        data: {
          runId: RUN_ID,
          status: 'awaiting_input',
          completedNodeCount: 1,
          awaiting: {
            nodeId: 'gate',
            prompt: '请提供姓名、职业与风格偏好',
            inputType: 'text',
            options: [],
          },
        },
      },
    }
    suggestionsReply = {
      status: 200,
      body: {
        success: true,
        data: {
          source: 'generated',
          suggestions: [
            '姓名：李明；职业：前端工程师；风格：简约',
            '姓名：王芳；职业：设计师；风格：活泼',
          ],
        },
      },
    }
    render(<RunDetail runId={RUN_ID} />)
    await screen.findByTestId('run-awaiting-answer')
    // 先是「正在准备」的占位，推荐回来后摆成卡片
    const chips = await screen.findAllByTestId('answer-suggestion')
    expect(chips.map((c) => c.textContent)).toEqual([
      '姓名：李明；职业：前端工程师；风格：简约',
      '姓名：王芳；职业：设计师；风格：活泼',
    ])
    expect(screen.getByTestId('answer-suggestions')).toHaveAttribute('data-source', 'generated')
    expect(callsTo('/answer-suggestions', 'GET')).toHaveLength(1)
    // 没点之前输入框是空的、按钮禁用
    const box = screen.getByRole('textbox', {
      name: '请提供姓名、职业与风格偏好',
    }) as HTMLTextAreaElement
    expect(box.value).toBe('')
    expect(screen.getByRole('button', { name: '继续运行' })).toBeDisabled()
    await user.click(chips[0]!)
    expect(box.value).toBe('姓名：李明；职业：前端工程师；风格：简约')
    await user.type(box, '，博客也要')
    await user.click(screen.getByRole('button', { name: '继续运行' }))
    await waitFor(() => expect(callsTo('/answer', 'POST')).toHaveLength(1))
    expect(callsTo('/answer', 'POST')[0]!.body).toEqual({
      answer: '姓名：李明；职业：前端工程师；风格：简约，博客也要',
    })
  })

  it('推荐回答没准备出来（端点 502 / 旧网关 404）：不摆卡片，输入框照常能答', async () => {
    const user = userEvent.setup()
    spansReply = {
      status: 200,
      body: spansEnvelope('awaiting_input', [span('gate', 'running')]),
    }
    checkpointReply = {
      status: 200,
      body: {
        success: true,
        data: {
          runId: RUN_ID,
          status: 'awaiting_input',
          completedNodeCount: 1,
          awaiting: { nodeId: 'gate', prompt: '说说你的想法', inputType: 'text', options: [] },
        },
      },
    }
    suggestionsReply = { status: 502, body: { success: false, code: 'suggestion_failed' } }
    render(<RunDetail runId={RUN_ID} />)
    await screen.findByTestId('run-awaiting-answer')
    await waitFor(() => expect(callsTo('/answer-suggestions', 'GET')).toHaveLength(1))
    await waitFor(() => expect(screen.queryByTestId('answer-suggestions')).toBeNull())
    const box = screen.getByRole('textbox', { name: '说说你的想法' })
    await user.type(box, '自己写')
    await user.click(screen.getByRole('button', { name: '继续运行' }))
    await waitFor(() => expect(callsTo('/answer', 'POST')).toHaveLength(1))
  })

  it('「按意见修改并重跑」跳过来：页头有交代（改了什么，几个节点），点「知道了」收起；结果下有意见框', async () => {
    const user = userEvent.setup()
    saveReviseNote(RUN_ID, {
      fromRunId: 'run-0',
      changes: ['把「撰写」改成摘要', '加一节风险'],
      changedNodeIds: ['writer'],
    })
    render(<RunDetail runId={RUN_ID} />)
    const note = await screen.findByTestId('run-revise-note')
    expect(note).toHaveTextContent('已按你的意见修改了流程：把「撰写」改成摘要；加一节风险')
    expect(note).toHaveTextContent('改动了 1 个节点，其余复用了上次的结果')
    // 已结束的运行（流程还在、不是试运行）→ 结果下方有意见框
    expect(await screen.findByTestId('run-feedback')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '知道了' }))
    expect(screen.queryByTestId('run-revise-note')).not.toBeInTheDocument()
  })

  it('找不到：404 进空态，不装作在加载', async () => {
    metaReply = { status: 404, body: { success: false, error: 'run not found' } }
    render(<RunDetail runId={RUN_ID} />)
    expect(await screen.findByTestId('run-detail-missing')).toHaveTextContent('找不到这次运行')
    expect(screen.queryByTestId('run-detail')).not.toBeInTheDocument()
  })

  it('pickRunError：run 级错误 > 首个失败节点 > 元信息摘要', () => {
    const partial = (extra: Partial<RunNodeSpansResult>): RunNodeSpansResult => ({
      ok: true,
      httpStatus: 200,
      spans: [],
      runStatus: 'failed',
      runError: null,
      runDurationMs: null,
      runDirectoryId: null,
      runSource: null,
      runStopReason: null,
      lineageTokens: null,
      deliverables: null,
      ...extra,
    })
    expect(pickRunError(partial({ runError: '拓扑成环' }), meta({ error: '摘要' }))).toBe(
      '拓扑成环',
    )
    // 首个**失败的**节点（前面的成功节点不算）
    const failedSpan = { ...span('writer', 'failed', { error: '节点错误' }), input: null }
    expect(
      pickRunError(
        partial({ spans: [{ ...span('planner', 'done'), input: null }, failedSpan] }),
        meta({ error: '摘要' }),
      ),
    ).toBe('节点错误')
    expect(pickRunError(partial({}), meta({ error: '摘要' }))).toBe('摘要')
    expect(pickRunError(null, null)).toBeNull()
  })

  it('shouldShowInput：一句话生成的流程名就是那句话时不重复显示', () => {
    const sentence = '调研三个竞品的定价策略，给我一份对比报告'
    expect(shouldShowInput(sentence, sentence)).toBe(false)
    // 超过 60 字的句子被截成流程名 → 全句仍然值得显示
    const long = `${sentence}。${'再补一句背景说明，让整段话超过六十个字。'.repeat(4)}`
    expect(long.length).toBeGreaterThan(60)
    expect(shouldShowInput(long, long.slice(0, 60))).toBe(true)
    expect(shouldShowInput(null, '某流程')).toBe(false)
    expect(shouldShowInput('   ', '某流程')).toBe(false)
  })
})
