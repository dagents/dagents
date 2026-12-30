/**
 * RunFeedback —— 运行现场页的「对结果提意见」（2026-12-26）。
 *
 * 钉住一条主路与三个如实分支：
 *   改了   → POST revise（带 basedOnRunId）→ 用同一个输入 + 暖缓存起跑 → 给新运行
 *            留交接条 → 落到它的现场页；
 *   不用改 → 不起跑（暖缓存重跑只会原样再来一遍），提示把意见说具体；
 *   改失败 → 流程没动，校验错误清单留在框下；
 *   改好了但起跑被拒 → 说清「流程已改好、只是没起来」。
 * fetch 按 URL 打桩并记录调用；router / toast 打桩捕获。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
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

import { RunFeedback } from '@/components/run-feedback'
import { takeReviseNote } from '@/lib/runs'

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('RunFeedback（对结果提意见）', () => {
  let originalFetch: typeof globalThis.fetch
  let calls: Array<{ url: string; method: string; body: any }>
  let reviseReply: { status: number; body: unknown }
  let startReply: { status: number; body: unknown }

  beforeEach(() => {
    originalFetch = globalThis.fetch
    calls = []
    pushMock.mockReset()
    for (const fn of Object.values(toastSpy)) fn.mockReset()
    window.sessionStorage.clear()
    reviseReply = {
      status: 200,
      body: {
        success: true,
        data: {
          status: 'revised',
          changes: ['把「撰写」节点改成 500 字以内的摘要'],
          changedNodeIds: ['writer'],
        },
      },
    }
    startReply = { status: 200, body: { success: true, data: { runId: 'run-2', async: true } } }
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : null,
      })
      if (url.endsWith('/revise')) return json(reviseReply.status, reviseReply.body)
      if (url.endsWith('/run?async=1')) return json(startReply.status, startReply.body)
      return json(404, { success: false, error: 'not stubbed' })
    }) as typeof globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    window.sessionStorage.clear()
  })

  const reviseCalls = () => calls.filter((c) => c.url.endsWith('/revise'))
  const startCalls = () => calls.filter((c) => c.url.endsWith('/run?async=1'))

  async function typeFeedback(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    render(
      <RunFeedback
        runId="run-1"
        flowId="flow-1"
        input="调研三个竞品"
        directoryId="d1"
        failed={false}
      />,
    )
    await user.type(screen.getByTestId('run-feedback-input'), '太长了，压到 500 字以内')
  }

  it('改了：按意见修改（带上这次运行）→ 同输入 + 暖缓存起跑 → 留交接条 → 落到新运行的现场页', async () => {
    const user = userEvent.setup()
    await typeFeedback(user)
    await user.click(screen.getByTestId('run-feedback-submit'))

    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/runs/run-2'))
    expect(reviseCalls()).toHaveLength(1)
    expect(reviseCalls()[0]!.body).toEqual({
      feedback: '太长了，压到 500 字以内',
      basedOnRunId: 'run-1',
    })
    // 同一个输入与目录，暖缓存指向这次运行
    expect(startCalls()).toHaveLength(1)
    expect(startCalls()[0]!.body).toEqual({
      input: '调研三个竞品',
      directoryId: 'd1',
      warmFromRunId: 'run-1',
    })
    expect(takeReviseNote('run-2')).toEqual({
      fromRunId: 'run-1',
      changes: ['把「撰写」节点改成 500 字以内的摘要'],
      changedNodeIds: ['writer'],
    })
  })

  it('空意见不能提交；⌘⏎ 提交', async () => {
    const user = userEvent.setup()
    render(<RunFeedback runId="run-1" flowId="flow-1" input={null} directoryId={null} failed />)
    expect(screen.getByTestId('run-feedback-submit')).toBeDisabled()
    expect(screen.getByText('没跑成？说说哪里不对，我改了流程再跑一遍')).toBeInTheDocument()
    await user.type(screen.getByTestId('run-feedback-input'), '第二步总失败{Meta>}{Enter}{/Meta}')
    await waitFor(() => expect(reviseCalls()).toHaveLength(1))
    expect(reviseCalls()[0]!.body).toEqual({ feedback: '第二步总失败', basedOnRunId: 'run-1' })
    // 没有输入 / 目录 → 起跑请求只带暖缓存
    await waitFor(() => expect(startCalls()[0]!.body).toEqual({ warmFromRunId: 'run-1' }))
  })

  it('模型判断不用改：不起跑、不跳转，提示把意见说具体', async () => {
    reviseReply = {
      status: 200,
      body: {
        success: true,
        data: { status: 'unchanged', changes: ['流程无需修改'], changedNodeIds: [] },
      },
    }
    const user = userEvent.setup()
    await typeFeedback(user)
    await user.click(screen.getByTestId('run-feedback-submit'))
    expect(await screen.findByTestId('run-feedback-unchanged')).toBeInTheDocument()
    expect(startCalls()).toHaveLength(0)
    expect(pushMock).not.toHaveBeenCalled()
    // 意见框恢复可用，可以改了再提
    expect(screen.getByTestId('run-feedback-submit')).toBeEnabled()
  })

  it('改出来的流程没过校验：流程没动，错误清单留在框下，不起跑', async () => {
    reviseReply = {
      status: 422,
      body: {
        success: false,
        error: '按意见修改后的工作流未通过结构校验（已尝试一轮自动修复）',
        stage: 'validation',
        validationErrors: ['[writer] systemPrompt 不能为空'],
      },
    }
    const user = userEvent.setup()
    await typeFeedback(user)
    await user.click(screen.getByTestId('run-feedback-submit'))
    expect(await screen.findByTestId('run-feedback-error')).toHaveTextContent(
      '改出来的流程没通过校验（已自动修复一轮）：[writer] systemPrompt 不能为空',
    )
    expect(startCalls()).toHaveLength(0)
    expect(pushMock).not.toHaveBeenCalled()
  })

  it('改好了但起跑被运行门拒绝（402 预算）：说清「已改好、只是没起来」', async () => {
    startReply = {
      status: 402,
      body: { success: false, error: '今日花费已达上限（$5）', code: 'budget_exceeded' },
    }
    const user = userEvent.setup()
    await typeFeedback(user)
    await user.click(screen.getByTestId('run-feedback-submit'))
    expect(await screen.findByTestId('run-feedback-error')).toHaveTextContent(
      '流程已按你的意见改好了，但没能起跑：今日花费已达上限（$5）',
    )
    expect(pushMock).not.toHaveBeenCalled()
  })

  /** 就绪状态的两个来源叠在套件桩上（产品经理走查第 3 轮 P1）。 */
  function stubReadiness(ready: boolean): void {
    const base = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/cli-runtimes') {
        return json(200, {
          success: true,
          data: {
            deployment: 'native',
            runtimes: [{ kind: 'claude', available: ready, path: null }],
          },
        })
      }
      if (url === '/api/llm-providers') {
        return json(200, { success: true, data: { providers: [] } })
      }
      return base(input, init)
    }) as typeof globalThis.fetch
  }

  it('模型挂了（502）：如实带出原因', async () => {
    reviseReply = {
      status: 502,
      body: { success: false, error: '按意见修改失败: Error: rate limit exceeded', stage: 'llm' },
    }
    const user = userEvent.setup()
    await typeFeedback(user)
    await user.click(screen.getByTestId('run-feedback-submit'))
    expect(await screen.findByTestId('run-feedback-error')).toHaveTextContent(
      '没能按意见修改：按意见修改失败',
    )
    expect(startCalls()).toHaveLength(0)
  })

  // ── 产品经理走查第 3 轮 P1：模型这一跳没成时复用生成失败的人话层 ──

  it('模型挂了且本机根本没有模型 → 人话「模型根本没被调用」+「去设置」落 CLI 运行时页', async () => {
    stubReadiness(false)
    reviseReply = {
      status: 502,
      body: {
        success: false,
        error: '按意见修改失败: Error: CLI 生成失败：claude spawn failed: spawn claude ENOENT',
        stage: 'llm',
      },
    }
    const user = userEvent.setup()
    await typeFeedback(user)
    await user.click(screen.getByTestId('run-feedback-submit'))
    expect(await screen.findByTestId('run-feedback-error')).toHaveTextContent(
      '没能按意见修改：按意见修改失败',
    )
    expect(await screen.findByTestId('run-feedback-hint')).toHaveTextContent('模型根本没被调用')
    expect(screen.getByTestId('run-feedback-action')).toHaveAttribute(
      'href',
      '/settings?tab=runtimes',
    )
    expect(screen.getByTestId('run-feedback-action')).toHaveTextContent('去设置')
  })

  it('模型挂了但本机有模型 → 「这次没答上来」的去向（不是「根本没模型」）', async () => {
    stubReadiness(true)
    reviseReply = {
      status: 502,
      body: { success: false, error: '按意见修改失败: Error: rate limit exceeded', stage: 'llm' },
    }
    const user = userEvent.setup()
    await typeFeedback(user)
    await user.click(screen.getByTestId('run-feedback-submit'))
    const hint = await screen.findByTestId('run-feedback-hint')
    expect(hint).toHaveTextContent('模型这次没答上来')
    expect(hint).not.toHaveTextContent('模型根本没被调用')
  })

  it('网关不可达（kind=gateway，没有 stage）：只留原文，不出人话层', async () => {
    const base = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/revise')) throw new TypeError('Failed to fetch')
      return base(input, init)
    }) as typeof globalThis.fetch
    const user = userEvent.setup()
    await typeFeedback(user)
    await user.click(screen.getByTestId('run-feedback-submit'))
    expect(await screen.findByTestId('run-feedback-error')).toHaveTextContent('修改服务不可达')
    expect(screen.queryByTestId('run-feedback-hint')).toBeNull()
    expect(screen.queryByTestId('run-feedback-action')).toBeNull()
  })
})
