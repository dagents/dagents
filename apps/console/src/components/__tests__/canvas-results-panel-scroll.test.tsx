import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'
import type { DeliverableItem } from '@dagents/contracts'
import type { RunNodeSpan } from '@/lib/node-spans'
import { CanvasResultsPanel } from '@/components/canvas/canvas-results-panel'

/**
 * CanvasResultsPanel 的「定位到产出」（2026-12-26 产品走查）。
 *
 * 此前打开一次已结束的运行，摘要视图停在最上面——先看到的是入口节点，终稿在
 * 最底下要自己滚。现在：已结束的运行在摘要视图首次渲染时把视线带到产出
 * （有产出清单卡滚到卡；小 run 不出卡就滚到最后一行）；运行中的行为不变
 * （跟随 running 行）；每个 run 只做一次。
 *
 * jsdom 没有 scrollIntoView——打桩记录「谁被滚了」。
 */

function spanOf(nodeId: string, status: string): RunNodeSpan {
  return {
    nodeId,
    nodeLabel: nodeId,
    nodeType: null,
    ordinal: 0,
    status,
    error: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    tokens: null,
    cost: null,
    traceId: null,
    input: null,
    output: status === 'done' ? { text: `out of ${nodeId}` } : null,
  }
}

function deliverable(nodeId: string): DeliverableItem {
  return {
    nodeId,
    nodeLabel: nodeId,
    nodeType: null,
    ordinal: 0,
    status: 'done',
    tokens: null,
    output: { text: `out of ${nodeId}` },
    inheritedFromRunId: null,
    subflowName: null,
  }
}

function renderPanel(props: {
  runState: 'done' | 'running' | 'failed'
  spans: RunNodeSpan[]
  deliverables: DeliverableItem[] | null
  runId?: string
}): ReturnType<typeof render> {
  return render(
    <CanvasResultsPanel
      runState={props.runState}
      spans={props.spans}
      totalNodes={props.spans.length}
      topoOrder={new Map(props.spans.map((s, i) => [s.nodeId, i]))}
      flowNodes={props.spans.map((s) => ({ id: s.nodeId, label: s.nodeId }))}
      runId={props.runId ?? 'run-1'}
      deliverables={props.deliverables}
      runLive={{ mode: 'off', sections: [], trace: null }}
      inputSupported={false}
      resumeInfo={null}
      awaitingInfo={null}
      onClose={() => {}}
      onRerun={() => {}}
      onResume={() => {}}
      onCancel={() => {}}
      onSend={async () => 'not_running'}
      onSubmitAnswer={async () => false}
    />,
  )
}

let scrollSpy: ReturnType<typeof vi.fn>
let original: typeof Element.prototype.scrollIntoView

beforeEach(() => {
  original = Element.prototype.scrollIntoView
  scrollSpy = vi.fn()
  Element.prototype.scrollIntoView = scrollSpy
})

afterEach(() => {
  Element.prototype.scrollIntoView = original
})

/** 被滚过的元素按出现顺序（vi.fn 的 this 记在 mock.contexts 里）。 */
function scrolledElements(): Element[] {
  return scrollSpy.mock.contexts as Element[]
}

describe('CanvasResultsPanel — 已结束的运行定位到产出', () => {
  it('小 run（不出产出清单卡）：滚到最后一行——终稿多半在最深的那个节点', () => {
    const { container } = renderPanel({
      runState: 'done',
      spans: [spanOf('a', 'done'), spanOf('b', 'done')],
      deliverables: null,
    })
    const rows = [...container.querySelectorAll('.canvas-result-row')]
    expect(rows).toHaveLength(2)
    expect(scrolledElements()).toEqual([rows[1]])
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'nearest' })
  })

  it('出了产出清单卡（≥4 项）：滚到卡，而不是最后一行', () => {
    const { container } = renderPanel({
      runState: 'done',
      spans: ['a', 'b', 'c', 'd'].map((id) => spanOf(id, 'done')),
      deliverables: ['a', 'b', 'c', 'd'].map(deliverable),
    })
    const card = container.querySelector('.canvas-deliverables-card')
    expect(card).not.toBeNull()
    expect(scrolledElements()).toEqual([card])
  })

  it('运行中的行为不变：只跟随 running 行，不做「定位到产出」', () => {
    const { container } = renderPanel({
      runState: 'running',
      spans: [spanOf('a', 'done'), spanOf('b', 'running'), spanOf('c', 'pending' as string)],
      deliverables: null,
    })
    const running = container.querySelector('.canvas-result-row.status-running')
    const last = [...container.querySelectorAll('.canvas-result-row')].at(-1)
    expect(running).not.toBeNull()
    expect(scrolledElements()).toContain(running)
    expect(scrolledElements()).not.toContain(last)
  })

  it('失败的运行同样定位（已完成部分的产出对用户仍有价值），只做一次', () => {
    const { container } = renderPanel({
      runState: 'failed',
      spans: [spanOf('a', 'done'), spanOf('b', 'failed')],
      deliverables: null,
    })
    const rows = [...container.querySelectorAll('.canvas-result-row')]
    expect(scrolledElements()).toEqual([rows[1]])
  })
})
