/**
 * GenerateFlowDialog —— 「说需求 → 直接出结果」（2026-12-26）。
 *
 * 钉住三岔路口：生成 → 落库之后，
 *   ① 生成并运行   → 用这句话当输入起跑（带工作目录）→ 落到运行现场页 /runs/:runId；
 *   ② 起跑被拒     → 流程不白建：回画布 ?created=1，并把运行门给的原因说出来；
 *   ③ 只生成       → 旧路径：不起跑，直接进画布。
 * 以及生成失败时留在对话框里（不建流程、不起跑、不跳转）。fetch 按 URL 打桩并
 * 记录每次调用，钉住请求形态；`next/navigation` 的 router 与 toast 打桩捕获。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
}))

const toastSpy = vi.hoisted(() => ({
  show: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}))
vi.mock('@/components/toast', () => ({ useToast: () => toastSpy }))

import { GenerateFlowDialog } from '@/components/generate-flow-dialog'

const SENTENCE = '调研三个竞品的定价策略，给我一份对比报告'

const GENERATED_FLOW = {
  nodes: [
    {
      id: 'n1',
      type: 'customNode',
      position: { x: 0, y: 0 },
      data: { name: 'LLM', type: 'llm', inputs: {} },
    },
  ],
  edges: [],
}

interface Call {
  url: string
  method: string
  body: unknown
  headers: Record<string, string>
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

describe('GenerateFlowDialog（说需求 → 直接出结果）', () => {
  let originalFetch: typeof globalThis.fetch
  let calls: Call[]
  let runReply: { status: number; body: unknown }
  let generatorReply: { status: number; body: unknown }
  /** 项目目录清单；空数组 = 一个目录都没登记过的新用户 */
  let dirItems: Array<{ id: string; path: string; name: string }>
  /** 系统选择框选中的路径；null = 用户取消 */
  let pickedPath: string | null
  const onClose = vi.fn()
  const onCreated = vi.fn()

  beforeEach(() => {
    originalFetch = globalThis.fetch
    calls = []
    runReply = { status: 200, body: { success: true, data: { runId: 'run-1', async: true } } }
    dirItems = [
      { id: 'd1', path: '/p/alpha', name: 'alpha' },
      { id: 'd2', path: '/p/beta', name: 'beta' },
    ]
    pickedPath = '/p/gamma'
    generatorReply = {
      status: 200,
      body: { success: true, data: { flowData: GENERATED_FLOW, bindings: null } },
    }
    pushMock.mockReset()
    onClose.mockReset()
    onCreated.mockReset()
    for (const fn of Object.values(toastSpy)) fn.mockReset()
    window.localStorage.removeItem('dagents.canvas.runDir')
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : null,
        headers: (init?.headers ?? {}) as Record<string, string>,
      })
      if (url === '/api/directories' && method === 'GET') {
        return json(200, { success: true, data: { items: dirItems } })
      }
      if (url === '/api/directories/pick') {
        return json(200, { success: true, data: { path: pickedPath } })
      }
      if (url === '/api/directories' && method === 'POST') {
        const body = init?.body ? (JSON.parse(String(init.body)) as { path: string }) : null
        return json(200, {
          success: true,
          data: { directory: { id: 'd3', path: body?.path ?? '', name: 'gamma' } },
        })
      }
      if (url === '/api/flow-generator') return json(generatorReply.status, generatorReply.body)
      if (url === '/api/workflows' && method === 'POST') {
        return json(200, { success: true, data: { flow: { id: 'flow-1' } } })
      }
      if (url === '/api/workflows/flow-1/run?async=1') return json(runReply.status, runReply.body)
      return json(404, { success: false, error: `not stubbed: ${method} ${url}` })
    }) as typeof globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    window.localStorage.removeItem('dagents.canvas.runDir')
  })

  const runCalls = (): Call[] => calls.filter((c) => c.url.endsWith('/run?async=1'))
  const createCalls = (): Call[] =>
    calls.filter((c) => c.url === '/api/workflows' && c.method === 'POST')

  async function typeAndSubmit(label: string): Promise<void> {
    const user = userEvent.setup()
    render(<GenerateFlowDialog open onClose={onClose} onCreated={onCreated} />)
    await screen.findByPlaceholderText('例如：调研三个竞品的定价策略，给我一份对比报告')
    // 工作目录清单到位后再提交（缺省值由它决定）
    await screen.findByTestId('genflow-directory')
    await user.type(
      screen.getByPlaceholderText('例如：调研三个竞品的定价策略，给我一份对比报告'),
      SENTENCE,
    )
    await user.click(screen.getByRole('button', { name: label }))
  }

  it('生成并运行：落库后用这句话当输入、带工作目录起跑，落到运行现场页', async () => {
    await typeAndSubmit('生成并运行')
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/runs/run-1'))

    expect(onCreated).toHaveBeenCalledWith('flow-1')
    expect(onClose).toHaveBeenCalled()
    // 流程名 = 这句话的前 60 字（既有约定不变）
    expect((createCalls()[0]!.body as { name: string }).name).toBe(SENTENCE.slice(0, 60))
    // 起跑请求：输入就是用户说的那句话；目录缺省取清单第一个；带预生成 x-run-id
    expect(runCalls()).toHaveLength(1)
    const run = runCalls()[0]!
    expect(run.body).toEqual({ input: SENTENCE, directoryId: 'd1' })
    expect(run.headers['x-run-id']).toMatch(/[0-9a-f-]{36}/)
    // 起跑被拒才有 toast；顺利起跑不弹
    expect(toastSpy.warning).not.toHaveBeenCalled()
  })

  it('工作目录：记忆值还在清单里就用它（与运行对话框同一个「运行目录」）', async () => {
    window.localStorage.setItem('dagents.canvas.runDir', 'd2')
    await typeAndSubmit('生成并运行')
    await waitFor(() => expect(runCalls()).toHaveLength(1))
    expect((runCalls()[0]!.body as { directoryId: string }).directoryId).toBe('d2')
  })

  it('起跑被运行门拒绝：流程不白建——回画布 ?created=1，并把原因说出来', async () => {
    runReply = {
      status: 402,
      body: { success: false, error: '今日花费已达上限（$5）', code: 'budget_exceeded' },
    }
    await typeAndSubmit('生成并运行')
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/workflows/flow-1/canvas?created=1'))
    expect(pushMock).not.toHaveBeenCalledWith('/runs/run-1')
    expect(onCreated).toHaveBeenCalledWith('flow-1')
    expect(toastSpy.warning).toHaveBeenCalledTimes(1)
    expect(String(toastSpy.warning.mock.calls[0]![0])).toContain('今日花费已达上限（$5）')
  })

  it('只生成，先看画布：不起跑，直接进画布（想先审流程的人有路可走）', async () => {
    await typeAndSubmit('只生成，先看画布')
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/workflows/flow-1/canvas?created=1'))
    expect(createCalls()).toHaveLength(1)
    expect(runCalls()).toHaveLength(0)
    expect(toastSpy.warning).not.toHaveBeenCalled()
  })

  /** 就绪状态的两个来源（/api/cli-runtimes + /api/llm-providers）叠在套件桩上；
   *  返回「两路都打过了」的计数（「沉默」要等探测凑齐才能断言）。 */
  function stubReadiness(ready: boolean): { fetched: () => number } {
    const base = globalThis.fetch
    let n = 0
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/cli-runtimes') {
        n++
        return json(200, {
          success: true,
          data: {
            deployment: 'native',
            runtimes: [{ kind: 'claude', available: ready, path: null }],
          },
        })
      }
      if (url === '/api/llm-providers') {
        n++
        return json(200, { success: true, data: { providers: [] } })
      }
      return base(input, init)
    }) as typeof globalThis.fetch
    return { fetched: () => n }
  }

  // ── 产品经理走查第 3 轮 P1：人话层要在真链路上送达 ──

  it('打开时 CLI 与 Provider 皆无 → 提交前就预警 +「去设置」落 CLI 运行时页；不拦提交', async () => {
    stubReadiness(false)
    render(<GenerateFlowDialog open onClose={onClose} onCreated={onCreated} />)
    const warn = await screen.findByTestId('genflow-readiness')
    expect(warn).toHaveTextContent('现在生成一定失败')
    expect(within(warn).getByRole('link', { name: '去设置' })).toHaveAttribute(
      'href',
      '/settings?tab=runtimes',
    )
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('有模型（CLI 或 Provider 任一就绪）→ 不出预警（沉默即健康）', async () => {
    const readiness = stubReadiness(true)
    render(<GenerateFlowDialog open onClose={onClose} onCreated={onCreated} />)
    await screen.findByTestId('genflow-directory')
    // 两路探测都回来之后仍然没有预警，才算「沉默」
    await waitFor(() => expect(readiness.fetched()).toBeGreaterThanOrEqual(2))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByTestId('genflow-readiness')).toBeNull()
  })

  it('生成失败信封带 stage: llm 且本机没有模型 → 人话「模型根本没被调用」+「去设置」；Docker 落 Provider 页', async () => {
    stubReadiness(false)
    generatorReply = {
      status: 502,
      body: {
        success: false,
        error: '工作流生成失败: Error: CLI 生成失败：claude spawn failed: spawn claude ENOENT',
        stage: 'llm',
      },
    }
    await typeAndSubmit('生成并运行')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('claude spawn failed')
    expect(alert).toHaveTextContent('模型根本没被调用')
    expect(within(alert).getByRole('link', { name: '去设置' })).toHaveAttribute(
      'href',
      '/settings?tab=runtimes',
    )
    expect(createCalls()).toHaveLength(0)
  })

  it('生成失败信封带 stage: validation → 「把需求说具体」，没有去处按钮', async () => {
    generatorReply = {
      status: 422,
      body: { success: false, error: '生成的流程未通过校验：存在环', stage: 'validation' },
    }
    await typeAndSubmit('生成并运行')
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('试试把需求说具体一点')
    expect(within(alert).queryByRole('link')).toBeNull()
  })

  it('生成失败：留在对话框里显示原因——不建流程、不起跑、不跳转', async () => {
    generatorReply = {
      status: 422,
      body: { success: false, error: '生成的流程未通过校验：存在环' },
    }
    await typeAndSubmit('生成并运行')
    expect(await screen.findByRole('alert')).toHaveTextContent('生成的流程未通过校验：存在环')
    expect(pushMock).not.toHaveBeenCalled()
    expect(createCalls()).toHaveLength(0)
    expect(runCalls()).toHaveLength(0)
    expect(onCreated).not.toHaveBeenCalled()
    // 失败后按钮恢复可点（可以改了描述再试）
    expect(screen.getByRole('button', { name: '生成并运行' })).toBeEnabled()
  })
  describe('GenerateFlowDialog · 项目目录在对话框里就地添加（2026-12-29）', () => {
    it('一个目录都没登记：目录区照样在场——下拉停在「无目录」，旁边就是「添加目录」', async () => {
      dirItems = []
      const user = userEvent.setup()
      render(<GenerateFlowDialog open onClose={onClose} onCreated={onCreated} />)
      const select = (await screen.findByTestId('genflow-directory')) as HTMLSelectElement
      // 此前零目录时整段不渲染：新用户不知道有「项目目录」这回事
      expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
        '（无目录 — Agent 在网关目录运行）',
      ])
      expect(screen.getByTestId('dir-select-add')).toBeInTheDocument()
      expect(screen.getByText('项目目录')).toBeInTheDocument()
      // 不点添加直接跑：不带目录
      await user.type(
        screen.getByPlaceholderText('例如：调研三个竞品的定价策略，给我一份对比报告'),
        SENTENCE,
      )
      await user.click(screen.getByRole('button', { name: '生成并运行' }))
      await waitFor(() => expect(runCalls()).toHaveLength(1))
      // 请求体里没有 directoryId 键
      expect((runCalls()[0]!.body as { directoryId?: string }).directoryId).toBeUndefined()
    })

    it('点「添加目录」→ 系统选择框 → 登记：下拉选中新目录、记住它，随后起跑就带着它', async () => {
      const user = userEvent.setup()
      render(<GenerateFlowDialog open onClose={onClose} onCreated={onCreated} />)
      const select = (await screen.findByTestId('genflow-directory')) as HTMLSelectElement
      expect(select.value).toBe('d1')
      await user.click(screen.getByTestId('dir-select-add'))
      await waitFor(() => expect(select.value).toBe('d3'))
      const post = calls.find((c) => c.url === '/api/directories' && c.method === 'POST')
      expect(post?.body).toEqual({ path: '/p/gamma' })
      expect(window.localStorage.getItem('dagents.canvas.runDir')).toBe('d3')
      // 新目录出现在下拉里
      // 第一项是「（无目录…）」占位
      expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'd3', 'd1', 'd2'])
      await user.type(
        screen.getByPlaceholderText('例如：调研三个竞品的定价策略，给我一份对比报告'),
        SENTENCE,
      )
      await user.click(screen.getByRole('button', { name: '生成并运行' }))
      await waitFor(() => expect(runCalls()).toHaveLength(1))
      expect((runCalls()[0]!.body as { directoryId: string }).directoryId).toBe('d3')
    })

    it('系统选择框里取消：什么都不发生（不登记、选择不变）', async () => {
      pickedPath = null
      const user = userEvent.setup()
      render(<GenerateFlowDialog open onClose={onClose} onCreated={onCreated} />)
      const select = (await screen.findByTestId('genflow-directory')) as HTMLSelectElement
      await user.click(screen.getByTestId('dir-select-add'))
      await waitFor(() => expect(calls.some((c) => c.url === '/api/directories/pick')).toBe(true))
      await waitFor(() => expect(screen.getByTestId('dir-select-add')).toBeEnabled())
      expect(calls.some((c) => c.url === '/api/directories' && c.method === 'POST')).toBe(false)
      expect(select.value).toBe('d1')
    })
  })
})
