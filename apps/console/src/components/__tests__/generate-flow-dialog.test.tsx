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
import { render, screen, waitFor } from '@testing-library/react'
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
  const onClose = vi.fn()
  const onCreated = vi.fn()

  beforeEach(() => {
    originalFetch = globalThis.fetch
    calls = []
    runReply = { status: 200, body: { success: true, data: { runId: 'run-1', async: true } } }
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
      if (url === '/api/directories') {
        return json(200, {
          success: true,
          data: {
            items: [
              { id: 'd1', path: '/p/alpha', name: 'alpha' },
              { id: 'd2', path: '/p/beta', name: 'beta' },
            ],
          },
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
})
