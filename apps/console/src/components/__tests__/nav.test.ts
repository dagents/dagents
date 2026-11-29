/**
 * Navigation model — the sidebar and the ⌘K palette both render NAV_ITEMS,
 * so the two surfaces cannot drift apart (the palette used to carry its own
 * hand-maintained list: no /factory, a duplicate /flows).
 */
import { describe, it, expect } from 'vitest'
import { NAV_ITEMS, isActive } from '@/components/nav'

describe('NAV_ITEMS', () => {
  it('hrefs are unique absolute app paths', () => {
    const hrefs = NAV_ITEMS.map((i) => i.href)
    expect(new Set(hrefs).size).toBe(hrefs.length)
    for (const href of hrefs) expect(href.startsWith('/')).toBe(true)
  })

  it('the flows home is the exact-match root route', () => {
    const home = NAV_ITEMS.find((i) => i.href === '/')
    expect(home?.exact).toBe(true)
  })

  // Written as absence (not an exact list) so adding entries later stays free.
  it('has no browser-terminal or daemon-fleet entries (both removed 2026-11)', () => {
    const hrefs = NAV_ITEMS.map((i) => i.href)
    expect(hrefs).not.toContain('/terminal')
    expect(hrefs).not.toContain('/daemons')
    for (const item of NAV_ITEMS) {
      expect(item.label).not.toMatch(/终端|守护进程/)
      expect(item.icon).not.toMatch(/^daemons$/)
    }
  })
})

describe('isActive', () => {
  const home = { href: '/', exact: true }
  const agents = { href: '/agents' }

  it('exact routes only match themselves', () => {
    expect(isActive('/', home)).toBe(true)
    expect(isActive('/agents', home)).toBe(false)
  })

  it('section routes match themselves and their children, not siblings', () => {
    expect(isActive('/agents', agents)).toBe(true)
    expect(isActive('/agents/123', agents)).toBe(true)
    expect(isActive('/agents-x', agents)).toBe(false)
    expect(isActive('/', agents)).toBe(false)
  })
})
