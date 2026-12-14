import { test, expect } from '@playwright/test'

/**
 * Home (/) e2e —— Workflow-First IA 的首页契约（UC-CHAT-01 / 01b）。
 *
 * PRD docs/prd-workflow-first.md（评审 D2）：`/` = Flows 工作台。Chat 会话面
 * （FAB 悬浮副驾 / 侧栏会话树 / `/chats/[id]`）2026-11 整体退役 —— 本文件原
 * 名 01-chat-home.spec.ts，其中的 FAB 副驾旅程（原 UC-CHAT-02 ~ 06）随之删除，
 * 只保留 flows-home 断言。UC 编号沿用归档 gap-analysis 的原始编号（那边的
 * UC-CHAT-01 本义就是「首页 = 工作流工作台」），便于与历史用例表对照。
 *
 *   UC-CHAT-01   首页 = 工作流工作台（主导航 + 工具栏三入口），且不再有聊天入口
 *   UC-CHAT-01b  零 Flow 时展示 Hero 四入口（拦截 /api/workflows 模拟；2026-11
 *                协作收敛：AI 组队 / 从模板开始 / 一句话生成 / 空白画布）
 *
 * 纯只读冒烟，不触库 —— 无 seed context。
 */

const HOME_URL = '/'

test.describe('Home — Workflow-First IA (UC-CHAT-01 / 01b)', () => {
  // ── UC-CHAT-01: 首页 = 工作流工作台 ─────────────────────────────────────

  test('UC-CHAT-01: home renders the Flows workbench (nav active + toolbar entries)', async ({
    page,
  }) => {
    await page.goto(HOME_URL)

    // 主导航在位，工作流为当前页
    await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole('link', { name: '工作流', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    // 工具栏三入口（模板 / 一句话生成 / 新建）。一句话生成取 first：零 Flow
    // 机器上空态 Hero 也有同名入口（可访问名带副标题），两个按钮会撞 strict。
    await expect(page.getByRole('button', { name: '从模板创建' })).toBeVisible()
    await expect(page.getByRole('button', { name: '一句话生成' }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: '新建 Flow' })).toBeVisible()
    // Chat 会话面已退役：悬浮副驾入口不再渲染（上面的正向断言已证明页面
    // 完成挂载，这条负向断言不是空过）
    await expect(page.getByRole('button', { name: '打开聊天' })).toHaveCount(0)
  })

  // ── UC-CHAT-01b: 零 Flow → Hero 四入口（新用户首屏）────────────────────

  test('UC-CHAT-01b: zero-flow home shows the hero with four entry points', async ({ page }) => {
    // 拦截 workflows 列表为空 —— 模拟新用户（dev 库有存量 Flow）。
    await page.route(/\/api\/workflows(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { flows: [], total: 0 } }),
      })
    })

    await page.goto(HOME_URL)

    await expect(page.locator('.flows-hero')).toBeVisible({ timeout: 10_000 })
    await expect(page.locator('.flows-hero-title')).toContainText('把你的 Agent 团队编成一条流程')
    const hero = page.locator('.flows-hero')
    // 入口按钮的可访问名含副标题（title+desc 拼接）—— 作用域已消歧，不做 exact。
    // 2026-11 协作收敛：四入口 = AI 组队 / 从模板开始 / 一句话生成 / 空白画布
    // （原「从团队场景开始」入口退役；接线细节见 19-workflow-first-ia IA-05）。
    for (const label of ['AI 组队', '从模板开始', '一句话生成', '空白画布']) {
      await expect(hero.getByRole('button', { name: label })).toBeVisible()
    }
    await expect(hero.getByRole('button', { name: '从团队场景开始' })).toHaveCount(0)
  })
})
