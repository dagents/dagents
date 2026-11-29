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
  { href: '/agents', label: '智能体', icon: 'agents', keywords: 'agent agents' },
  { href: '/factory', label: '工厂', icon: 'lab', keywords: 'factory team' },
  { href: '/skills', label: '技能', icon: 'zap', keywords: 'skill skills' },
  { href: '/terminal', label: '终端', icon: 'terminal', keywords: 'terminal shell' },
  { href: '/daemons', label: '守护进程', icon: 'daemons', keywords: 'daemon daemons' },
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
