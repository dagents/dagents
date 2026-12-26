/**
 * ResultViewer 的 Markdown 全屏（2026-12-26）：正文像 Markdown 时全屏按渲染后的版面
 * 读，头部可切回原文，复制始终是原始文本；不像 Markdown 的（纯文本 / JSON）与
 * 没开 markdown 的调用方照旧原文显示、没有切换按钮。
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ResultViewer } from '@/components/result-viewer'

const DOC = '# 审查结论\n\n**放行**，附 3 项修订。\n\n- 修订一\n- 修订二'

afterEach(() => {
  vi.restoreAllMocks()
})

const openViewer = async (
  user: ReturnType<typeof userEvent.setup>,
  title: string,
): Promise<HTMLElement> => {
  await user.click(screen.getByRole('button', { name: `查看全文：${title}` }))
  return screen.getByRole('dialog', { name: title })
}

describe('ResultViewer（Markdown 全屏）', () => {
  it('markdown 模式 + 像 Markdown：全屏按渲染版面显示，可切回原文，复制的是原始文本', async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(
      <ResultViewer title="审查" text={DOC} markdown>
        <pre>{DOC}</pre>
      </ResultViewer>,
    )
    const dialog = await openViewer(user, '审查')
    const rendered = within(dialog).getByTestId('rv-body-rendered')
    expect(within(rendered).getByRole('heading', { level: 1 })).toHaveTextContent('审查结论')
    expect(within(rendered).getAllByRole('listitem')).toHaveLength(2)
    expect(rendered.textContent).not.toContain('**')

    // 切到原文：看到的是带记号的原始文本
    await user.click(within(dialog).getByTestId('rv-view-toggle'))
    expect(within(dialog).queryByTestId('rv-body-rendered')).toBeNull()
    expect(dialog.textContent).toContain('# 审查结论')
    expect(dialog.textContent).toContain('**放行**')
    // 再切回渲染
    await user.click(within(dialog).getByTestId('rv-view-toggle'))
    expect(within(dialog).getByTestId('rv-body-rendered')).toBeInTheDocument()

    // 复制永远是原始文本
    await user.click(within(dialog).getByRole('button', { name: '复制' }))
    expect(writeText).toHaveBeenCalledWith(DOC)
  })

  it('markdown 模式但正文不像 Markdown（纯文本 / JSON）：照旧原文，没有切换按钮', async () => {
    const user = userEvent.setup()
    const json = '{"text":"要点 **加粗**"}'
    render(
      <>
        <ResultViewer title="纯文本" text="对比报告：竞品 A 最便宜" markdown>
          <span>x</span>
        </ResultViewer>
        <ResultViewer title="JSON" text={json} markdown>
          <span>x</span>
        </ResultViewer>
      </>,
    )
    const plain = await openViewer(user, '纯文本')
    expect(plain.textContent).toContain('对比报告：竞品 A 最便宜')
    expect(within(plain).queryByTestId('rv-view-toggle')).toBeNull()
    await user.keyboard('{Escape}')
    const jsonDialog = await openViewer(user, 'JSON')
    expect(jsonDialog.textContent).toContain('{"text":"要点 **加粗**"}')
    expect(within(jsonDialog).queryByTestId('rv-body-rendered')).toBeNull()
  })

  it('没开 markdown 的调用方：行为与以前一致（原文、无切换按钮）', async () => {
    const user = userEvent.setup()
    render(
      <ResultViewer title="产出" text={DOC}>
        <span>一行预览</span>
      </ResultViewer>,
    )
    const dialog = await openViewer(user, '产出')
    expect(dialog.textContent).toContain('# 审查结论')
    expect(within(dialog).queryByTestId('rv-view-toggle')).toBeNull()
    expect(within(dialog).queryByTestId('rv-body-rendered')).toBeNull()
  })
})
