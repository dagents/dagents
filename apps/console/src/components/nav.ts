/**
 * Navigation model for the ⌘K command palette.
 *
 * Ported from design/js/app.js `NAV` — the top-level pages grouped into
 * sections, with the same ids/labels/href/badge the design sidebar rendered.
 * `href` is the app-router path; `id` selects the active icon; `badge` is the
 * optional mono counter on the right.
 *
 * The sidebar's own items live in `app-nav-sidebar.tsx` (`navItems`).
 */

import type { IconName } from './icon'

export interface NavItem {
  id: string
  label: string
  href: string
  icon: IconName
  badge?: string
}

export interface NavSection {
  section: string
  items: NavItem[]
}

export const NAV: readonly NavSection[] = [
  {
    section: '',
    items: [
      { id: 'agents', label: 'Agent', href: '/agents', icon: 'agents' },
      { id: 'skills', label: '技能', href: '/skills', icon: 'zap' },
      { id: 'flows', label: 'Flow', href: '/flows', icon: 'flows' },
      { id: 'terminal', label: '终端', href: '/terminal', icon: 'terminal' },
      { id: 'daemons', label: 'Daemon', href: '/daemons', icon: 'daemons' },
    ],
  },
] as const
