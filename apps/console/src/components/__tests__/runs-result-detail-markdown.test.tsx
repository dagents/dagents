/**
 * RunResultDetail 的 markdown 模式（运行现场页，2026-12-26）：节点产出里像 Markdown
 * 的正文按渲染读（Agent 写的设计文档 / 审查报告带着 `**` 和 `#` 没法读），纯文本与
 * JSON 仍是原样的 <pre>；不带 markdown 的运行页展开行完全不变。
 */
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RunResultDetail, type LoadedRunResult } from '@/components/runs-result-detail'
import type { RunResult, RunResultItem } from '@/lib/runs'

const REVIEW =
  '# 审查结论\n\n**放行**，附 3 项修订。\n\n| 项 | 结论 |\n| --- | --- |\n| 算法 | 通过 |\n\n- 修订一\n- 修订二'

function item(nodeId: string, label: string | null, text: string): RunResultItem {
  return {
    nodeId,
    nodeLabel: label,
    ordinal: 0,
    status: 'done',
    subflowName: null,
    text: { text, truncated: false, chars: text.length },
  }
}

function result(): RunResult {
  return {
    runId: 'r1',
    flowId: 'f1',
    flowName: '三步开发链',
    status: 'completed',
    final: { text: '✅ 三步开发链执行完成', truncated: false, chars: 12 },
    finalNote: null,
    deliverables: [
      item('review', '代码审查', REVIEW),
      item('reply', 'Direct Reply', '✅ 三步开发链执行完成'),
      item('plan', '实现方案', '{"modules":["core","cli"],"ok":true}'),
    ],
    deliverablesTruncated: false,
  }
}

const ready: LoadedRunResult = { state: 'ready', result: result() }

/** 展开某个节点分组（<details> 的 summary）。 */
async function expand(label: string): Promise<HTMLElement> {
  const user = userEvent.setup()
  const group = screen.getAllByTestId('runs-delv-group').find((g) => g.textContent?.includes(label))
  if (!group) throw new Error(`no group for ${label}`)
  await user.click(within(group).getByText(label))
  return group
}

describe('RunResultDetail（markdown 模式）', () => {
  it('像 Markdown 的节点产出按渲染显示：标题 / 表格 / 列表成形，看不到记号', async () => {
    render(<RunResultDetail loaded={ready} flowId="f1" flowName="三步开发链" runId="r1" markdown />)
    const group = await expand('代码审查')
    const rendered = within(group).getByTestId('markdown-view')
    expect(within(rendered).getByRole('heading', { level: 1 })).toHaveTextContent('审查结论')
    expect(within(rendered).getByRole('table')).toBeInTheDocument()
    expect(within(rendered).getAllByRole('listitem')).toHaveLength(2)
    expect(rendered.textContent).not.toContain('**')
    expect(group.querySelector('.runs-result-pre')).toBeNull()
  })

  it('纯文本与 JSON 节点产出仍是原样的 <pre>', async () => {
    render(<RunResultDetail loaded={ready} flowId="f1" flowName="三步开发链" runId="r1" markdown />)
    const reply = await expand('Direct Reply')
    expect(reply.querySelector('pre.runs-result-pre')!.textContent).toBe('✅ 三步开发链执行完成')
    expect(within(reply).queryByTestId('markdown-view')).toBeNull()
    const plan = await expand('实现方案')
    expect(plan.querySelector('pre.runs-result-pre')!.textContent).toContain('{"modules"')
    expect(within(plan).queryByTestId('markdown-view')).toBeNull()
  })

  it('不带 markdown（运行页展开行）：Markdown 正文也保持原文', async () => {
    render(<RunResultDetail loaded={ready} flowId="f1" flowName="三步开发链" runId="r1" />)
    const group = await expand('代码审查')
    expect(group.querySelector('pre.runs-result-pre')!.textContent).toContain('# 审查结论')
    expect(within(group).queryByTestId('markdown-view')).toBeNull()
  })

  it('节点产出的全屏查看也能按渲染读（放大角标 → 渲染版面）', async () => {
    const user = userEvent.setup()
    render(<RunResultDetail loaded={ready} flowId="f1" flowName="三步开发链" runId="r1" markdown />)
    await expand('代码审查')
    await user.click(screen.getByRole('button', { name: '查看全文：代码审查' }))
    const dialog = screen.getByRole('dialog', { name: '代码审查' })
    expect(within(dialog).getByTestId('rv-body-rendered')).toBeInTheDocument()
  })
})
