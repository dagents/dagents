import { describe, it, expect } from 'vitest'
import { formatUsdPrecise } from '@/lib/usage-summary'
import { runFreshCost } from '@/lib/run-tokens'
import type { RunNodeSpan } from '@/lib/node-spans'

/**
 * 结果面板的成本派生（案例盈利轮）：本次新增 = 非 cached 且带 token 的 span
 * 的 cost 合计；带 token 却没有 cost 的节点把 unpriced 置位。
 */

function span(partial: Partial<RunNodeSpan>): RunNodeSpan {
  return {
    nodeId: partial.nodeId ?? 'n',
    nodeLabel: null,
    nodeType: null,
    ordinal: 0,
    status: partial.status ?? 'done',
    error: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    tokens: null,
    cost: null,
    traceId: null,
    input: null,
    output: null,
    ...partial,
  } as RunNodeSpan
}

describe('runFreshCost', () => {
  it('非 cached 节点的 cost 相加；cached（复用前驱产出）不计入本次新增', () => {
    const cost = runFreshCost([
      span({ nodeId: 'a', tokens: { inputTokens: 10, outputTokens: 2 }, cost: 0.0125 }),
      span({ nodeId: 'b', tokens: { prompt_tokens: 5, completion_tokens: 5 }, cost: 0.0075 }),
      span({
        nodeId: 'seed',
        status: 'cached',
        tokens: { inputTokens: 999, outputTokens: 999 },
        cost: 0.9,
      }),
      span({ nodeId: 'local', tokens: null }),
    ])
    expect(cost).toEqual({ cost: 0.02, unpriced: false })
  })

  it('带 token 却没有 cost 的节点 → unpriced（旧数据的真实状态：从未计价过）', () => {
    const cost = runFreshCost([
      span({ nodeId: 'a', tokens: { inputTokens: 10, outputTokens: 2 } }),
      span({ nodeId: 'b', tokens: { inputTokens: 1, outputTokens: 1 }, cost: 0.001 }),
    ])
    expect(cost).toEqual({ cost: 0.001, unpriced: true })
  })

  it('没有带 token 的节点 → null（不渲染）', () => {
    expect(runFreshCost([])).toBeNull()
    expect(runFreshCost([span({ nodeId: 'a', tokens: null })])).toBeNull()
    expect(
      runFreshCost([
        span({ nodeId: 'seed', status: 'cached', tokens: { inputTokens: 9 }, cost: 0.5 }),
      ]),
    ).toBeNull()
  })
})

describe('formatUsdPrecise', () => {
  it('单次运行给四位小数；百美元以上回落两位', () => {
    expect(formatUsdPrecise(0.06314)).toBe('$0.0631')
    expect(formatUsdPrecise(0)).toBe('$0.0000')
    expect(formatUsdPrecise(123.456)).toBe('$123.46')
    expect(formatUsdPrecise(null)).toBe('—')
  })
})
