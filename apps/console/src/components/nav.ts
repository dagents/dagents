/**
 * Primary navigation model — the single source for both the app sidebar
 * (`app-nav-sidebar.tsx`) and the ⌘K command palette (`command-palette.tsx`).
 *
 * `label` is the Chinese i18n key (the en dictionary translates it).
 * `keywords` extends palette matching with English aliases, since the label
 * itself is Chinese. `exact` marks routes that must not prefix-match (`/`
 * would otherwise match every route).
 */

import type { IconName } from './icon'

export interface NavItem {
  href: string
  label: string
  icon: IconName
  /** Extra palette search aliases (the label itself is always matched). */
  keywords?: string
  /** Exact-match active state (`/` would prefix-match every route). */
  exact?: boolean
}

export const NAV_ITEMS: readonly NavItem[] = [
  { href: '/', label: '工作流', icon: 'flows', exact: true, keywords: 'flow flows workflow' },
  // 2026-11 后台工作流：全局运行页回归主导航（紧随工作流）。前缀匹配——
  // /runs/:runId 是它的子路由（运行现场页），站在某次运行里也点亮「运行」。
  {
    href: '/runs',
    label: '运行',
    icon: 'terminal',
    keywords: 'run runs history 运行记录',
  },
  { href: '/agents', label: '智能体', icon: 'agents', keywords: 'agent agents' },
  { href: '/factory', label: '工厂', icon: 'lab', keywords: 'factory team' },
  { href: '/skills', label: '技能', icon: 'zap', keywords: 'skill skills' },
]

/**
 * Active-state rule shared by the sidebar links and the palette. Accepts a
 * bare href for one-off links (e.g. the settings footer).
 */
export function isActive(
  pathname: string,
  item: string | Pick<NavItem, 'href' | 'exact'>,
): boolean {
  const { href, exact } = typeof item === 'string' ? { href: item, exact: false } : item
  if (exact || href === '/') return pathname === href
  return pathname === href || pathname.startsWith(`${href}/`)
}
