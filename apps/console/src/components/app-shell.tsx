'use client'

/**
 * AppShell —— 全局应用壳（Workflow-First IA，docs/prd-workflow-first.md）。
 *
 * AppNavSidebar（工作流 / Agents / 工厂 / 技能 主导航 +
 * ⌘K 入口 + 设置页脚；项目目录管理在 /settings「项目目录」tab）。
 * 共用层：命令面板（⌘K）、快捷键帮助（?）、移动端抽屉；主内容区与折叠
 * 持久化（od:chat-sidebar —— 历史存储键，不随组件改名而迁移）不变。
 * Chat 会话面（悬浮副驾 / /chats/[id] / 侧栏会话树）已于 2026-11 整体
 * 退役 —— DOM 类名仍沿用 chat-layout-* / chat-nav-* 体系（避免全量机械
 * 改名），样式文件 chat-layout.css 同理由本组件 import。
 */
import { useState, useCallback, useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { AppNavSidebar } from '@/components/app-nav-sidebar'
import { CommandPalette } from '@/components/command-palette'
import { KeyboardShortcuts } from '@/components/keyboard-shortcuts'
import { useRunEventNotifications } from '@/lib/use-run-event-notifications'
import '@/styles/chat-layout.css'

const COLLAPSE_KEY = 'od:chat-sidebar'

export function AppShell({ children }: { children: React.ReactNode }): React.ReactElement {
  const pathname = usePathname() // subscribe to route changes so the layout re-renders per page
  const [collapsed, setCollapsed] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  // null = 首帧未定（SSR 水合安全）：渲染旧壳占位，挂载后立即校正
  // Mobile drawer (<768px). The CSS side (off-canvas + `sidebar-open` class)
  // existed already; this state is the missing JS trigger that makes the
  // sidebar REACHABLE on narrow viewports.
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  // 任何 run 的完成 / 失败 / 等待输入都走通知链（通配订阅，挂一次）
  useRunEventNotifications()

  useEffect(() => {
    setCollapsed(localStorage.getItem(COLLAPSE_KEY) === 'collapsed')
  }, [])

  // Navigating from the drawer closes it — the destination page owns the
  // viewport again (covers both nav links and the settings footer).
  useEffect(() => {
    setMobileNavOpen(false)
  }, [pathname])

  // Global Cmd/Ctrl+K to open the command palette. Mounted once at the
  // layout root so it works on every route. Prevents the browser default
  // (often a page search bar) when the palette is mounted.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 可见入口（侧栏「搜索… ⌘K」按钮）通过该事件请求打开 —— palette 状态
  // 属于布局，按钮在侧栏深处，用 DOM 事件桥避免层层透传 props。
  useEffect(() => {
    const onOpen = (): void => setPaletteOpen(true)
    window.addEventListener('dagents:palette-open', onOpen)
    return () => window.removeEventListener('dagents:palette-open', onOpen)
  }, [])

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev
      localStorage.setItem(COLLAPSE_KEY, next ? 'collapsed' : 'open')
      return next
    })
  }, [])

  return (
    <div className={`chat-layout${mobileNavOpen ? ' sidebar-open' : ''}`}>
      {/* Mobile-only hamburger. Desktop hides it via CSS; when the drawer is
          open the backdrop (higher z) covers it, so no toggling needed. */}
      <button
        type="button"
        className="chat-mobile-nav-toggle"
        aria-label="打开导航"
        onClick={() => setMobileNavOpen(true)}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <path d="M3 6h18M3 12h18M3 18h18" />
        </svg>
      </button>
      {mobileNavOpen && (
        <button
          type="button"
          className="chat-layout-backdrop"
          aria-label="关闭导航"
          onClick={() => setMobileNavOpen(false)}
        />
      )}
      <aside className={`chat-layout-sidebar${collapsed ? ' collapsed' : ''}`}>
        <AppNavSidebar collapsed={collapsed} onToggle={toggleCollapsed} />
      </aside>
      <div className="chat-layout-main">
        <div className="chat-layout-content">
          {children}
        </div>
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <KeyboardShortcuts />
    </div>
  )
}
