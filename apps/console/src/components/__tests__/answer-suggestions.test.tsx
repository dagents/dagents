/**
 * answer-suggestions（可点的选项 / 推荐回答，2026-12-29）单测。
 *
 * 钉住：
 *   §1 节点自带 options → 立刻是它们（source: options），不调推荐端点
 *   §2 checkpoint 里已带着推荐（生成过）→ 立刻给（source: cached），不调端点
 *   §3 什么都没有 → 调一次端点：途中「正在准备」，回来后摆成卡片；点一条 → onPick(全文)
 *   §4 端点失败 / 旧网关 → 卡片区整个消失（输入框照常，由调用方负责）
 *   §5 不在等输入（awaiting = null）→ 什么都不做；换 run 不串
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { AnswerSuggestionChips, useAnswerSuggestions } from '@/components/answer-suggestions'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

let originalFetch: typeof globalThis.fetch
const calls: string[] = []
let reply: () => Response

beforeEach(() => {
  calls.length = 0
  reply = () =>
    jsonResponse({
      success: true,
      data: {
        source: 'generated',
        suggestions: ['省事版：李明 / 前端 / 简约', '王芳 / 设计师 / 活泼'],
      },
    })
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input))
    return reply()
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('useAnswerSuggestions', () => {
  it('§1 节点自带 options：立刻就是它们，不调端点', () => {
    const { result } = renderHook(() =>
      useAnswerSuggestions('r1', { options: ['放行', '驳回'], suggestions: [] }),
    )
    expect(result.current).toEqual({
      suggestions: ['放行', '驳回'],
      loading: false,
      source: 'options',
    })
    expect(calls).toEqual([])
  })

  it('§2 checkpoint 已带推荐：立刻给，不调端点', () => {
    const { result } = renderHook(() =>
      useAnswerSuggestions('r1', { options: [], suggestions: ['已生成过的'] }),
    )
    expect(result.current).toEqual({
      suggestions: ['已生成过的'],
      loading: false,
      source: 'cached',
    })
    expect(calls).toEqual([])
  })

  it('§3 什么都没有：调一次端点，回来后给推荐', async () => {
    const { result } = renderHook(() =>
      useAnswerSuggestions('r1', { options: [], suggestions: [] }),
    )
    await waitFor(() => expect(result.current.suggestions).toHaveLength(2))
    expect(result.current.source).toBe('generated')
    expect(result.current.loading).toBe(false)
    expect(calls).toEqual(['/api/workflows/runs/r1/answer-suggestions'])
  })

  it('§4 端点失败：loading 落回 false、没有推荐', async () => {
    reply = () => jsonResponse({ success: false, code: 'suggestion_failed' }, 502)
    const { result } = renderHook(() =>
      useAnswerSuggestions('r1', { options: [], suggestions: [] }),
    )
    await waitFor(() => expect(calls).toHaveLength(1))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.suggestions).toEqual([])
  })

  it('§5 不在等输入：不调端点；换 run 后旧结果不串', async () => {
    const { result, rerender } = renderHook(
      ({ runId }: { runId: string | null }) =>
        useAnswerSuggestions(runId, { options: [], suggestions: [] }),
      { initialProps: { runId: null as string | null } },
    )
    expect(result.current.suggestions).toEqual([])
    expect(calls).toEqual([])
    rerender({ runId: 'r2' })
    await waitFor(() => expect(result.current.suggestions).toHaveLength(2))
    expect(calls).toEqual(['/api/workflows/runs/r2/answer-suggestions'])
    rerender({ runId: 'r3' })
    // r3 还没回来：不拿 r2 的推荐充数
    expect(result.current.suggestions).toEqual([])
    expect(calls).toHaveLength(2)
  })
})

describe('AnswerSuggestionChips', () => {
  it('每条一张卡片（全文 + title），点一下 onPick(全文)；与 active 一致的高亮', () => {
    const onPick = vi.fn()
    render(
      <AnswerSuggestionChips
        suggestions={['甲', '乙']}
        active="乙"
        onPick={onPick}
        source="options"
      />,
    )
    const chips = screen.getAllByTestId('answer-suggestion')
    expect(chips.map((c) => c.textContent)).toEqual(['甲', '乙'])
    expect(chips[1]).toHaveAttribute('aria-pressed', 'true')
    expect(chips[0]).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByTestId('answer-suggestions')).toHaveAttribute('data-source', 'options')
    expect(screen.getByText('点一个填入，也可在下面自己写')).toBeInTheDocument()
    fireEvent.click(chips[0]!)
    expect(onPick).toHaveBeenCalledWith('甲')
  })

  it('推荐回答（非选项）：标题是「推荐回答」；loading 且还没有内容时只出一行「正在准备」', () => {
    const { rerender } = render(
      <AnswerSuggestionChips
        suggestions={['省事版：李明']}
        active=""
        onPick={() => {}}
        source="generated"
      />,
    )
    expect(screen.getByText('推荐回答')).toBeInTheDocument()
    expect(screen.getByText('点一条填入，可再改')).toBeInTheDocument()
    rerender(
      <AnswerSuggestionChips suggestions={[]} active="" onPick={() => {}} loading source={null} />,
    )
    expect(screen.getByText('正在准备几个推荐回答…')).toBeInTheDocument()
    expect(screen.queryAllByTestId('answer-suggestion')).toHaveLength(0)
  })

  it('既没有推荐也不在准备：什么都不渲染', () => {
    render(<AnswerSuggestionChips suggestions={[]} active="" onPick={() => {}} source={null} />)
    expect(screen.queryByTestId('answer-suggestions')).toBeNull()
  })

  it('disabled：卡片不可点', () => {
    const onPick = vi.fn()
    render(
      <AnswerSuggestionChips
        suggestions={['甲']}
        active=""
        onPick={onPick}
        source="options"
        disabled
      />,
    )
    const chip = screen.getByTestId('answer-suggestion')
    expect(chip).toBeDisabled()
    act(() => {
      fireEvent.click(chip)
    })
    expect(onPick).not.toHaveBeenCalled()
  })
})
