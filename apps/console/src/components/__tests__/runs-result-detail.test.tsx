import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  RunResultDetail,
  groupRunResultItems,
  previewLine,
  type LoadedRunResult,
} from '@/components/runs-result-detail'
import type { RunResult, RunResultItem } from '@/lib/runs'

/**
 * RunResultDetail（运行页展开行，2026-12-26 产品走查）：「这次运行交了什么」
 * 的纯逻辑与渲染——终稿置顶、产出按节点分行且含终稿的行排最前、超长标注、
 * 空产出的诚实提示、全屏查看入口。
 */

function item(nodeId: string, text: string, over: Partial<RunResultItem> = {}): RunResultItem {
  return {
    nodeId,
    nodeLabel: nodeId === 'a' ? '调研' : nodeId === 'f' ? '终稿' : null,
    ordinal: 0,
    status: 'done',
    subflowName: null,
    text: { text, truncated: false, chars: text.length },
    ...over,
  }
}

function result(over: Partial<RunResult> = {}): RunResult {
  return {
    runId: 'r1',
    flowId: 'f1',
    flowName: 'Alpha',
    status: 'completed',
    final: { text: '终稿正文', truncated: false, chars: 4 },
    finalNote: null,
    deliverables: [item('a', '调研笔记'), item('f', '终稿正文')],
    deliverablesTruncated: false,
    ...over,
  }
}

const ready = (r: RunResult): LoadedRunResult => ({ state: 'ready', result: r })

afterEach(() => {
  vi.restoreAllMocks()
})

describe('groupRunResultItems（纯逻辑）', () => {
  it('按节点分行；含终稿的行排最前，其余保持服务端顺序；同节点多实例按 ordinal 排', () => {
    const groups = groupRunResultItems(
      [
        item('z', '后写的节点'),
        item('a', '第一项', { ordinal: 2 }),
        item('f', '终稿正文'),
        item('a', '第零项', { ordinal: 0 }),
        item('a', '第一项', { ordinal: 1 }),
      ],
      '终稿正文',
    )
    expect(groups.map((g) => g.nodeId)).toEqual(['f', 'z', 'a'])
    expect(groups[2]!.items.map((i) => i.ordinal)).toEqual([0, 1, 2])
    expect(groups[2]!.label).toBe('调研')
    // 没有 label 的行回退 nodeId
    expect(groups[1]!.label).toBe('z')
  })

  it('没有终稿时不重排；空清单给空数组', () => {
    expect(
      groupRunResultItems([item('b', 'x'), item('a', 'y')], null).map((g) => g.nodeId),
    ).toEqual(['b', 'a'])
    expect(groupRunResultItems([], null)).toEqual([])
  })
})

describe('previewLine', () => {
  it('压掉换行与连续空白、截到 120 字加省略号；空值给空串', () => {
    expect(previewLine('第一行\n  第二行\t有  空格')).toBe('第一行 第二行 有 空格')
    const long = '字'.repeat(200)
    expect(previewLine(long)).toBe(`${'字'.repeat(120)}…`)
    expect(previewLine('')).toBe('')
    expect(previewLine(null)).toBe('')
  })
})

describe('RunResultDetail（渲染）', () => {
  it('终稿置顶（可全屏查看）；产出清单按节点折叠、终稿那行带标记；有「在画布中打开」', async () => {
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    render(<RunResultDetail loaded={ready(result())} flowId="f1" flowName="Alpha" runId="r1" />)
    expect(screen.getByTestId('runs-final-text')).toHaveTextContent('终稿正文')
    expect(screen.getAllByTestId('runs-delv-group').map((g) => g.textContent)).toEqual([
      expect.stringContaining('终稿'),
      expect.stringContaining('调研'),
    ])
    const groups = screen.getAllByTestId('runs-delv-group')
    // 产出清单默认折叠（标题行带预览），终稿本身已在最上面摊开
    expect(groups[0]).not.toHaveAttribute('open')
    // 终稿那一行：节点名 + 「终稿」标记两处文字
    expect(within(groups[0]!).getAllByText('终稿')).toHaveLength(2)
    expect(within(groups[0]!).getByText('终稿', { selector: '.chip' })).toBeInTheDocument()
    expect(groups[1]).toHaveTextContent('调研笔记')
    expect(screen.getByRole('link', { name: '在画布中打开' })).toHaveAttribute(
      'href',
      '/workflows/f1/canvas?run=r1',
    )

    // 展开一个节点 → 该节点的正文可全屏查看
    await user.click(within(groups[1]!).getByText('调研'))
    expect(groups[1]).toHaveAttribute('open')
    await user.click(within(groups[1]!).getByRole('button', { name: '查看全文：调研' }))
    expect(screen.getByRole('dialog', { name: '调研' })).toBeInTheDocument()
  })

  it('终稿超长被网关截断：标注「只显示前 n 字（共 m 字）——全文在画布里」', () => {
    const long = 'x'.repeat(60_000)
    render(
      <RunResultDetail
        loaded={ready(
          result({
            final: { text: long, truncated: true, chars: 90_000 },
            deliverables: [],
          }),
        )}
        flowId="f1"
        flowName="Alpha"
        runId="r1"
      />,
    )
    expect(screen.getByText(/只显示前 60,000 字（共 90,000 字）——全文在画布里/)).toBeInTheDocument()
  })

  it('有终稿但运行没全部完成（finalNote = partial）：终稿戴状态帽，不冒充「已完成」', () => {
    render(
      <RunResultDetail
        loaded={ready(result({ status: 'partial_success', finalNote: 'partial' }))}
        flowId="f1"
        flowName="Alpha"
        runId="r1"
      />,
    )
    const cap = screen.getByTestId('runs-final-partial')
    expect(cap).toHaveTextContent('没有全部完成 · 部分成功')
    expect(cap.getAttribute('title')).toMatch(/没有全部完成/)
    expect(screen.getByTestId('runs-final-text')).toHaveTextContent('终稿正文')
  })

  it('已结束但没有产出：直说，不留空白', () => {
    render(
      <RunResultDetail
        loaded={ready(result({ final: null, finalNote: 'none', deliverables: [] }))}
        flowId="f1"
        flowName="Alpha"
        runId="r1"
      />,
    )
    expect(screen.getByText(/这次运行没有留下产出/)).toBeInTheDocument()
    expect(screen.queryByTestId('runs-final-text')).toBeNull()
  })

  it('加载中 / 取失败的两种状态', () => {
    const a = render(
      <RunResultDetail loaded={{ state: 'loading' }} flowId="f1" flowName="Alpha" runId="r1" />,
    )
    expect(screen.getByText('加载产出…')).toBeInTheDocument()
    a.unmount()
    render(
      <RunResultDetail
        loaded={{ state: 'error', error: 'gateway unavailable' }}
        flowId="f1"
        flowName="Alpha"
        runId="r1"
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('读取产出失败：gateway unavailable')
  })

  it('流程已删（flowName 为 null）：仍有产出可看，画布入口照旧按 flowId 拼', () => {
    render(
      <RunResultDetail
        loaded={ready(result({ flowName: null }))}
        flowId="f1"
        flowName={null}
        runId="r1"
      />,
    )
    expect(screen.getByTestId('runs-final-text')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '在画布中打开' })).toHaveAttribute(
      'href',
      '/workflows/f1/canvas?run=r1',
    )
  })
})
