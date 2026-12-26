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

  // 2026-11 后台工作流：全局运行页回归主导航，紧跟工作流。
  // 2026-12-26 起不再精确匹配：/runs/:runId（运行现场页）是它的子路由。
  it('/runs sits right after the workflows home and prefix-matches its run pages', () => {
    const hrefs = NAV_ITEMS.map((i) => i.href)
    expect(hrefs[0]).toBe('/')
    expect(hrefs[1]).toBe('/runs')
    const runs = NAV_ITEMS.find((i) => i.href === '/runs')
    expect(runs?.exact).toBeUndefined()
    expect(runs?.label).toBe('运行')
    // 「运行」不落回 2026-08-30 退役的旧名（08-sidebar-nav 钉住导航里没有「运行历史」）
    expect(runs?.label).not.toBe('运行历史')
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

  it('/runs highlights on the list and on a single run page; siblings stay dark', () => {
    for (const item of NAV_ITEMS) {
      expect(isActive(item.href, item), item.href).toBe(true)
    }
    const runs = NAV_ITEMS.find((i) => i.href === '/runs')
    expect(runs).toBeDefined()
    expect(isActive('/runs', runs!)).toBe(true)
    // 运行现场页（说需求 → 直接出结果的落点）站在「运行」下面
    expect(isActive('/runs/6f1c2a34-0000-4000-8000-000000000001', runs!)).toBe(true)
    // 前缀只认整段：/runs-x 不是它的子路由
    expect(isActive('/runs-x', runs!)).toBe(false)
    // 兄弟路由互不点亮
    expect(isActive('/', runs!)).toBe(false)
    expect(isActive('/agents', runs!)).toBe(false)
  })
})
