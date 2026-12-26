/**
 * 主导航的「运行」项（2026-11 全局运行页回归主导航）：
 *
 *   §1 位置与路由 —— 紧随工作流、href=/runs
 *   §2 选中态精确匹配 —— /runs 点亮、/runs/… 与兄弟路由不点亮
 *   §3 进行中角标 —— 水位 > 0 才渲染、>99 折成 99+、折叠 rail 用角点
 *   §4 ⌘K 命令面板自动收录 /runs（命令集与侧栏同源 NAV_ITEMS，两处不会漂移）
 *
 * useRunActivity 被替身接管（真实现会开 WS + 轮询 /api/runs/stats，
 * 纯逻辑已在 lib/__tests__/use-run-activity.test.ts 钉住）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { AppNavSidebar } from '@/components/app-nav-sidebar'
import { CommandPalette } from '@/components/command-palette'
import { I18nProvider } from '@/i18n'

const mocks = vi.hoisted(() => ({
  pathname: '/' as string,
  push: vi.fn(),
  activity: { stats: { active: 0, awaiting: 0 }, loaded: false, tick: 0, connected: true },
}))

vi.mock('next/navigation', () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: mocks.push }),
}))

vi.mock('@/lib/use-run-activity', () => ({
  useRunActivity: () => mocks.activity,
}))

function navLinks(): HTMLAnchorElement[] {
  return Array.from(
    document.querySelectorAll<HTMLAnchorElement>('nav.app-nav-section a.app-nav-item'),
  )
}

function setActivity(active: number, loaded = true): void {
  mocks.activity = { stats: { active, awaiting: 0 }, loaded, tick: 0, connected: true }
}

beforeEach(() => {
  mocks.pathname = '/'
  mocks.push.mockReset()
  setActivity(0, false)
  localStorage.removeItem('dagents.locale')
})

afterEach(() => {
  localStorage.removeItem('dagents.locale')
})

describe('AppNavSidebar — 「运行」导航项', () => {
  it('§1 紧随工作流：主导航第二项 = /runs「运行」', () => {
    render(<AppNavSidebar collapsed={false} onToggle={() => {}} />)
    const links = navLinks()
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/',
      '/runs',
      '/agents',
      '/factory',
      '/skills',
    ])
    expect(within(links[1]!).getByText('运行')).toBeInTheDocument()
  })

  it('§2 /runs 上只有「运行」项带 aria-current=page', () => {
    mocks.pathname = '/runs'
    render(<AppNavSidebar collapsed={false} onToggle={() => {}} />)
    const links = navLinks()
    expect(links[1]!).toHaveAttribute('aria-current', 'page')
    expect(links[1]!).toHaveClass('active')
    for (const [i, a] of links.entries()) {
      if (i === 1) continue
      expect(a).not.toHaveAttribute('aria-current')
    }
  })

  it('§2 前缀匹配：/runs/:runId（运行现场页）也点亮「运行」且只有它；首页只点亮「工作流」', () => {
    // 2026-12-26：/runs/:runId 成为「运行」的子路由（说需求 → 直接出结果的落点）
    mocks.pathname = '/runs/6f1c2a34-0000-4000-8000-000000000001'
    const { unmount } = render(<AppNavSidebar collapsed={false} onToggle={() => {}} />)
    const inRun = navLinks()
    expect(inRun[1]!).toHaveAttribute('aria-current', 'page')
    for (const [i, a] of inRun.entries()) {
      if (i === 1) continue
      expect(a).not.toHaveAttribute('aria-current')
    }
    unmount()

    mocks.pathname = '/'
    render(<AppNavSidebar collapsed={false} onToggle={() => {}} />)
    const links = navLinks()
    expect(links[0]).toHaveAttribute('aria-current', 'page')
    expect(links[1]).not.toHaveAttribute('aria-current')
  })

  it('§3 水位未加载或为 0 时不渲染角标', () => {
    setActivity(0, false)
    const { unmount } = render(<AppNavSidebar collapsed={false} onToggle={() => {}} />)
    expect(screen.queryByTestId('nav-active-runs')).not.toBeInTheDocument()
    unmount()

    setActivity(0, true)
    render(<AppNavSidebar collapsed={false} onToggle={() => {}} />)
    expect(screen.queryByTestId('nav-active-runs')).not.toBeInTheDocument()
  })

  it('§3 水位 > 0：角标显示进行中数，title 同步；>99 折成 99+', () => {
    setActivity(3)
    const { unmount } = render(<AppNavSidebar collapsed={false} onToggle={() => {}} />)
    const badge = screen.getByTestId('nav-active-runs')
    expect(badge).toHaveTextContent('3')
    expect(navLinks()[1]).toHaveAttribute('title', '运行 · 3 个进行中')
    unmount()

    setActivity(120)
    render(<AppNavSidebar collapsed={false} onToggle={() => {}} />)
    expect(screen.getByTestId('nav-active-runs')).toHaveTextContent('99+')
  })

  it('§3 折叠 rail：不出计数，图标上挂一枚角点', () => {
    setActivity(2)
    render(<AppNavSidebar collapsed onToggle={() => {}} />)
    expect(screen.queryByTestId('nav-active-runs')).not.toBeInTheDocument()
    expect(navLinks()[1]!.querySelector('.app-nav-badge-dot')).not.toBeNull()
    // 折叠态本来就不渲染文字标签
    expect(navLinks()[1]!.querySelector('.app-nav-item-label')).toBeNull()
  })

  it('§3b EN：导航标签经 t() 翻译（运行 → Run）', async () => {
    localStorage.setItem('dagents.locale', 'en')
    render(
      <I18nProvider>
        <AppNavSidebar collapsed={false} onToggle={() => {}} />
      </I18nProvider>,
    )
    // 首帧 zh-CN（与 SSR 一致）；Provider 挂载后读到偏好再切到 en
    const links = navLinks()
    expect(await within(links[1]!).findByText('Run')).toBeInTheDocument()
    expect(within(links[1]!).queryByText('运行')).not.toBeInTheDocument()
  })
})

describe('CommandPalette — 自动收录 /runs', () => {
  beforeEach(() => {
    // jsdom 没有 scrollIntoView（面板把选中项滚入视口）
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
  })

  it('§4 命令面板里有「运行」页，点击跳 /runs 并关闭', () => {
    const onClose = vi.fn()
    render(<CommandPalette open onClose={onClose} />)
    const item = screen.getByRole('button', { name: /运行/ })
    expect(item).toBeInTheDocument()
    fireEvent.click(item)
    expect(mocks.push).toHaveBeenCalledWith('/runs')
    expect(onClose).toHaveBeenCalled()
  })

  it('§4 搜索 "runs" 命中「运行」（keywords 别名）', () => {
    render(<CommandPalette open onClose={() => {}} />)
    const input = screen.getByPlaceholderText('搜索页面或操作…')
    fireEvent.change(input, { target: { value: 'runs' } })
    expect(screen.getByRole('button', { name: /运行/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /技能/ })).not.toBeInTheDocument()
  })
})
