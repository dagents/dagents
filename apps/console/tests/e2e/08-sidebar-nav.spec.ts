import { test, expect, type Page } from '@playwright/test'

/**
 * Sidebar navigation e2e — UC-NAV-01 ~ 07（Workflow-First IA，PRD
 * docs/prd-workflow-first.md 评审 D2；2026-11 随 Chat 会话面退役改写）。
 *
 * 侧栏（app-nav-sidebar.tsx）= 三段：主导航（工作流 / 智能体 / 工厂 / 技能）+
 * 全局命令面板入口（⌘K）+ 设置页脚。模板不占导航位（入口在工作流工具栏
 * 「从模板创建」）；单流程的运行历史同理（在 flow 卡片展开区 FlowRunsPanel）
 * ——全局运行页 `/runs` 于 2026-11 随「后台工作流」回归主导航（标签「运行」，
 * 见 18-runs-page RN-03）；项目目录的增删改在 /settings「项目目录」tab
 * （03-directories）。会话历史树与 FAB 副驾已随 Chat 会话面退役 —— 原
 * UC-NAV-05（项目分组会话树）/ UC-NAV-06（FAB 历史抽屉）删除，编号由下面的
 * 主导航项 / ⌘K 入口两个用例接替。2026-11：浏览器终端（/terminal）与
 * 守护进程（/daemons）两个导航项随功能下线 —— UC-NAV-05 同时钉住它们的缺席。
 *
 *   UC-NAV-01  折叠/展开侧栏（跨刷新持久化）；页脚始终钉在侧栏底部
 *   UC-NAV-02  主导航切换（工作流 → 技能 → 智能体；「运行历史」不是导航项）
 *   UC-NAV-03  模板入口 = 工作流工具栏「从模板创建」按钮（无 /templates 路由）
 *   UC-NAV-04  当前页 aria-current 标记
 *   UC-NAV-05  主导航渲染工作流主场的一级入口；侧栏无会话树
 *   UC-NAV-06  侧栏 ⌘K 按钮打开命令面板（占位符不再提「对话」）
 *   UC-NAV-07  设置入口可达（页脚钉底）
 */

/**
 * 断言页脚贴在侧栏外底边（≤1px）。会话树删除前是树（flex:1）把页脚顶到底；
 * 树没了之后由 .chat-nav-footer 的 margin-top:auto 承担 —— 这条钉住该回归。
 */
async function expectFooterPinnedToBottom(page: Page): Promise<void> {
  const sidebar = page.locator('.chat-layout-sidebar')
  const footer = page.locator('.chat-nav-footer')
  await expect(footer).toBeVisible()
  const [s, f] = await Promise.all([sidebar.boundingBox(), footer.boundingBox()])
  if (!s || !f) throw new Error('sidebar / footer has no layout box')
  expect(Math.abs(s.y + s.height - (f.y + f.height))).toBeLessThanOrEqual(1)
}

test.describe('Sidebar navigation — Workflow-First IA (UC-NAV-01 ~ 07)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
  })

  // ── UC-NAV-01: 折叠/展开（持久化）───────────────────────────────────────

  test('UC-NAV-01: collapse and expand the sidebar (persists across reload; footer stays pinned)', async ({ page }) => {
    const sidebar = page.locator('.chat-layout-sidebar')
    const collapseBtn = page.getByLabel('折叠侧栏', { exact: true })
    await expect(collapseBtn).toBeVisible({ timeout: 10_000 })
    await expect(sidebar).not.toHaveClass(/collapsed/)
    await expectFooterPinnedToBottom(page)

    await collapseBtn.click()
    const expandBtn = page.getByLabel('展开侧栏', { exact: true })
    await expect(expandBtn).toBeVisible()
    await expect(sidebar).toHaveClass(/collapsed/)
    // 折叠 rail 态同样钉底（此前折叠态页脚紧跟 ⌘K 图标，与展开态不一致）
    await expectFooterPinnedToBottom(page)

    await page.reload()
    await expect(sidebar).toBeVisible()
    await expect(sidebar).toHaveClass(/collapsed/)

    await expandBtn.click()
    await expect(sidebar).not.toHaveClass(/collapsed/)
    await expectFooterPinnedToBottom(page)
  })

  // ── UC-NAV-02: 主导航切换 ────────────────────────────────────────────────

  test('UC-NAV-02: switch primary nav (workflows → skills → agents)', async ({ page }) => {
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 10_000 })

    // 「运行历史」不是导航项（全局运行页 2026-11 回归后的标签是「运行」，
    // 由 18-runs-page RN-03 覆盖；这里只钉旧名不复活）
    await expect(page.locator('.app-nav-item', { hasText: '运行历史' })).toHaveCount(0)

    await page.getByRole('link', { name: '技能', exact: true }).click()
    await expect(page).toHaveURL(/\/skills$/, { timeout: 15_000 })

    await page.getByRole('link', { name: '智能体', exact: true }).click()
    await expect(page).toHaveURL(/\/agents$/, { timeout: 15_000 })
  })

  // ── UC-NAV-03: 模板入口 = 工作流工具栏按钮（/templates 路由已删）─────────

  test('UC-NAV-03: toolbar template button opens the gallery (no dedicated nav item)', async ({ page }) => {
    await page.goto('/')
    // 导航里不再有模板项
    await expect(page.locator('.app-nav-item', { hasText: '模板' })).toHaveCount(0)
    // 入口收敛到工具栏「从模板创建」→ 同一画廊对话框
    await page.getByRole('button', { name: '从模板创建' }).click()
    await expect(page.locator('.ftpl-dialog')).toBeVisible({ timeout: 10_000 })
  })

  // ── UC-NAV-04: 当前页 aria-current ───────────────────────────────────────

  test('UC-NAV-04: active nav item carries aria-current=page', async ({ page }) => {
    const agents = page.getByRole('link', { name: '智能体', exact: true })
    await expect(agents).toBeVisible({ timeout: 10_000 })
    await agents.click()
    await expect(page.getByRole('link', { name: '智能体', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(page.getByRole('link', { name: '技能', exact: true })).not.toHaveAttribute(
      'aria-current',
      'page',
    )
  })

  // ── UC-NAV-05: 主导航项（无会话树）─────────────────────────────────────

  test('UC-NAV-05: primary nav renders the workflow-first entries as links; no session tree', async ({ page }) => {
    const nav = page.getByRole('navigation', { name: '主导航' })
    await expect(nav).toBeVisible({ timeout: 10_000 })

    // 工作流主场的一级入口（断言写成「这四个必须在」而非全量相等 ——
    // 后续加导航项不必回头改本用例）
    const expected: ReadonlyArray<readonly [string, string]> = [
      ['工作流', '/'],
      ['智能体', '/agents'],
      ['工厂', '/factory'],
      ['技能', '/skills'],
    ]
    for (const [label, href] of expected) {
      await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute('href', href)
    }
    // 每个导航项都带文字标签（折叠态由 CSS 隐藏，TSX 在展开态渲染）
    expect(await nav.locator('a.app-nav-item .app-nav-item-label').count()).toBeGreaterThanOrEqual(
      expected.length,
    )

    // 2026-11：浏览器终端 / 守护进程随功能下线 —— 导航里不再有这两个入口
    await expect(nav.getByRole('link', { name: '终端', exact: true })).toHaveCount(0)
    await expect(nav.getByRole('link', { name: '守护进程', exact: true })).toHaveCount(0)
    await expect(nav.locator('a.app-nav-item[href="/terminal"]')).toHaveCount(0)
    await expect(nav.locator('a.app-nav-item[href="/daemons"]')).toHaveCount(0)

    // 会话历史树已随 Chat 会话面退役：目录分组 / 会话浏览器容器都不再渲染
    await expect(page.locator('.chat-nav-dir-group, .chat-nav-browser')).toHaveCount(0)
  })

  // ── UC-NAV-06: ⌘K 入口打开命令面板 ─────────────────────────────────────

  test('UC-NAV-06: the sidebar ⌘K button opens the command palette (no chat search)', async ({ page }) => {
    await page.getByRole('button', { name: '搜索或跳转' }).click()
    const palette = page.getByRole('dialog', { name: '命令面板' })
    await expect(palette).toBeVisible()

    const input = palette.getByPlaceholder('搜索页面或操作…')
    await expect(input).toBeFocused()
    await input.fill('工作流')
    await expect(palette.getByRole('button', { name: /工作流/ }).first()).toBeVisible()
  })

  // ── UC-NAV-07: 设置入口 ──────────────────────────────────────────────────

  test('UC-NAV-07: settings entry (footer pinned to the sidebar bottom) navigates to /settings', async ({ page }) => {
    await expectFooterPinnedToBottom(page)
    await page.getByRole('link', { name: '设置', exact: true }).click()
    await expect(page).toHaveURL(/\/settings$/, { timeout: 15_000 })
  })
})
