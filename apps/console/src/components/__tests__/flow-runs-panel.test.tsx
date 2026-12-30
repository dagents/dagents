/**
 * FlowRunsPanel（卡片展开区的运行历史）——产品经理走查第 1 轮 P1-1 / P2-4：
 *   §1 每行有「打开」直达运行现场页（此前只有「画布旁观」，读结果得先看节点图）；
 *      流程已删的运行（flowId 为空）不再拼出 /workflows/null/canvas 的死链。
 *   §2 失败行的第二行先给人话结论（lib/run-error-explain），原文保留在悬停里；
 *      认不出的错误照旧是截断的原文。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'

const ROWS = [
  {
    runId: 'run-ok',
    flowId: 'flow-1',
    status: 'completed',
    source: 'canvas',
    startedAt: '2026-12-29T10:00:00.000Z',
    durationMs: 4200,
    inputPreview: '本周周报',
    input: '本周周报',
    error: null,
    createdAt: '2026-12-29T10:00:00.000Z',
  },
  {
    runId: 'run-boom',
    flowId: 'flow-1',
    status: 'failed',
    source: 'canvas',
    startedAt: '2026-12-29T09:00:00.000Z',
    durationMs: 800,
    inputPreview: '同步订单',
    input: '同步订单',
    error: 'custom function threw: upstream 503: service unavailable\n    at fn (vm.ts:1:1)',
    createdAt: '2026-12-29T09:00:00.000Z',
  },
  {
    // 流程已删：没有画布可去
    runId: 'run-orphan',
    flowId: null,
    status: 'failed',
    source: 'webhook',
    startedAt: '2026-12-28T09:00:00.000Z',
    durationMs: 100,
    inputPreview: null,
    input: null,
    error: 'something nobody has a rule for',
    createdAt: '2026-12-28T09:00:00.000Z',
  },
]

describe('FlowRunsPanel 行内入口与失败摘要', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => {
    originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      const body = url.startsWith('/api/runs')
        ? { success: true, data: ROWS }
        : { success: true, data: {} }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof globalThis.fetch
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('§1 每行「打开」→ /runs/<runId>；有流程的行另有「画布旁观」，没有流程的行不出死链', async () => {
    const { FlowRunsPanel } = await import('@/components/flow-runs-panel')
    const { container } = render(<FlowRunsPanel flowId="flow-1" />)
    const list = await screen.findByRole('list', { name: '运行记录' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(3)

    const ok = items[0]!
    expect(within(ok).getByRole('link', { name: '打开' }).getAttribute('href')).toBe('/runs/run-ok')
    expect(within(ok).getByRole('link', { name: '画布旁观' }).getAttribute('href')).toBe(
      '/workflows/flow-1/canvas?run=run-ok',
    )

    const orphan = items[2]!
    expect(within(orphan).getByRole('link', { name: '打开' }).getAttribute('href')).toBe(
      '/runs/run-orphan',
    )
    expect(within(orphan).queryByRole('link', { name: '画布旁观' })).toBeNull()
    expect(container.innerHTML).not.toContain('/workflows/null/')
  })

  it('§2 失败行先给人话结论，原文在悬停里；认不出的错误照旧截断原文', async () => {
    const { FlowRunsPanel } = await import('@/components/flow-runs-panel')
    render(<FlowRunsPanel flowId="flow-1" />)
    const list = await screen.findByRole('list', { name: '运行记录' })
    const items = within(list).getAllByRole('listitem')
    const boom = items[1]!.querySelector('.flow-runs-error') as HTMLElement
    expect(boom.textContent).toBe('自定义代码节点抛了异常：upstream 503: service unavailable')
    expect(boom.getAttribute('title')).toBe(ROWS[1]!.error)
    const orphan = items[2]!.querySelector('.flow-runs-error') as HTMLElement
    expect(orphan.textContent).toBe('something nobody has a rule for')
    // 成功行没有摘要行
    expect(items[0]!.querySelector('.flow-runs-error')).toBeNull()
  })
})
