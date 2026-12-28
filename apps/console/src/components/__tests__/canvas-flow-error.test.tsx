/**
 * 画布页「找不到这个工作流 / 加载失败」空态（2026-12-28）：
 *
 *   §1 找不到 —— 人话 + 出口回工作流页（此前是裸 id 与一个回 /flows 的链接，
 *      样式类 .not-found 只随智能体详情页加载，画布页上根本不生效）
 *   §2 加载失败 —— 写出原因，「刷新」走 router.refresh
 *   §3 英文界面不夹中文
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { I18nProvider } from '@/i18n'
import { CanvasFlowError } from '@/components/canvas/canvas-flow-error'

const mocks = vi.hoisted(() => ({ refresh: vi.fn() }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}))

function renderAt(locale: 'zh' | 'en', el: React.ReactElement): void {
  window.localStorage.setItem('dagents.locale', locale)
  render(<I18nProvider>{el}</I18nProvider>)
}

describe('CanvasFlowError', () => {
  it('§1 找不到：人话 + 出口回工作流页，不再把 id 怼在页面上', () => {
    renderAt('zh', <CanvasFlowError kind="not-found" />)
    const box = screen.getByTestId('canvas-flow-error')
    expect(box).toHaveTextContent('找不到这个工作流')
    expect(box).toHaveTextContent('它可能已被删除，或链接不对。')
    expect(box).not.toHaveTextContent('Flow')
    expect(screen.getByRole('link', { name: '回到工作流' })).toHaveAttribute('href', '/')
  })

  it('§2 加载失败：写出原因，「刷新」触发 router.refresh', () => {
    renderAt('zh', <CanvasFlowError kind="failed" detail="HTTP 502" />)
    const box = screen.getByTestId('canvas-flow-error')
    expect(box).toHaveAttribute('role', 'alert')
    expect(box).toHaveTextContent('工作流加载失败')
    expect(box).toHaveTextContent('加载失败：HTTP 502。请刷新重试。')
    expect(screen.queryByRole('link', { name: '回到工作流' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
  })

  it('§3 英文界面不夹中文', async () => {
    renderAt('en', <CanvasFlowError kind="not-found" />)
    const box = screen.getByTestId('canvas-flow-error')
    await waitFor(() => expect(box).toHaveTextContent('Workflow not found'))
    expect(box).toHaveTextContent('It may have been deleted, or the link is wrong.')
    expect(screen.getByRole('link', { name: 'Back to workflows' })).toHaveAttribute('href', '/')
  })
})
