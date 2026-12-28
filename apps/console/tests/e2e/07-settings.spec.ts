import { test, expect } from '@playwright/test'
import { createSeedContext, type SeedContext } from './helpers/seed'

/**
 * Settings module e2e — UC-SET-01 ~ UC-SET-06.
 *
 * ## Module
 *
 * Settings (`/settings`) — the tabbed admin surface rendered by
 * `app/settings/page.tsx` → `<SettingsView />` (components/settings-view.tsx).
 * A sticky left sub-nav (`role="tablist"` aria-label="设置分组") groups the
 * tabs — 通用 / 密钥 / 治理 — and switches the visible `<section>`; the
 * trailing 「规划中」 tab sits after the groups without a heading. Each tab
 * button carries the long label as visible text and a short name via
 * `aria-label` (TAB_A11Y); the active affordance is `aria-selected`.
 *
 * ## UC range & status summary (from gap-analysis)
 *
 *   UC-SET-01  管理 API Key        ✅ implemented  (live CRUD: LLM Provider 管理)
 *   UC-SET-02  配置默认模型        ⬇ withdrawn     (2026-11-30：设计占位 tab 撤下；非规划内功能，不设 tab)
 *   UC-SET-03  用量与成本          ✅ implemented  (2026-08-22 方案 D 账单页，live /api/usage/summary)
 *   UC-SET-04  配置通知            ✅ implemented  (桌面通知与提示音；站外通知 2026-12-26 起可在页内配置)
 *   UC-SET-05  规划中              ✅ implemented  (2026-08-22 方案 F：占位 tab 收拢；预算配额 2026-12-26 落地为 UC-SET-BUDGET)
 *   UC-SET-CLI CLI 运行时          ✅ implemented  (2026-11：kind 收敛到 claude / openclaw，表只剩两行)
 *   UC-SET-BUDGET 花费上限         ✅ implemented  (2026-12-26：日 / 月美元上限，超限拦新的起跑)
 *
 * Tally: 6 ✅ / 0 ⚠️ / 0 ❌ / 1 ⬇. Every tab is live-wired or the honest
 * 「规划中」 page — 设计占位 tab 与假数据全部撤下（占位假数据是开源产品的
 * 负资产），这些用例同时钉住「它们不再出现」。
 *
 * These tests verify the page renders, tabs switch and the live surfaces show
 * their structural contract — they do NOT verify deep data flow per tab.
 *
 * ## Prerequisites
 *
 * The dev stack must be up — Postgres :15432, gateway :8080 — so the provider
 * and usage proxies resolve. The webServer in playwright.config.ts only owns
 * the Next dev process; the rest must be brought up first (see infra/README.md).
 *
 * ## Seed
 *
 * `beforeAll` mints a `SeedContext` and seeds two `usage_events` rows for
 * UC-SET-03 (the billing cards render only when `summary.totals.events > 0` —
 * a clean DB shows the empty state instead). `afterAll` removes them and
 * disposes the context.
 */

test.describe('Settings module (UC-SET-01 ~ 06)', () => {
  /** Seed context — assigned in `beforeAll`, cleaned up in `afterAll`.
   *  Initialized to null so the closure-captured test bodies don't trip TS
   *  "used before assigned" (matches the v0.3-design.spec.ts pattern). */
  let ctx: SeedContext | null = null

  test.beforeAll(async () => {
    ctx = await createSeedContext()
    // UC-SET-03：账单卡的渲染条件是 summary.totals.events > 0——干净库里没有
    // usage_events 时整块让位给空态，「Token 用量」等卡永不出现（2026-10-05 CI
    // 首次确定性复跑暴露：此前本用例在开发机恒过是本地库有历史账单的巧合）。
    // 自种两行（已计价 + 未计价）让用例确定性成立；afterAll 清理。
    await ctx!.db.runQuery(`DELETE FROM usage_events WHERE model = 'e2e-usage-model'`)
    await ctx!.db.runQuery(
      `INSERT INTO usage_events (id, source, model, usage, cost, priced, created_at)
       VALUES
         (gen_random_uuid(), 'workflow_run', 'e2e-usage-model',
          '{"prompt_tokens":100,"completion_tokens":50,"total_tokens":150}'::jsonb,
          '0.012300', true, now()),
         (gen_random_uuid(), 'workflow_run', 'e2e-usage-model',
          '{"prompt_tokens":40,"completion_tokens":10,"total_tokens":50}'::jsonb,
          NULL, false, now())`,
    )
  })

  test.afterAll(async () => {
    await ctx?.db.runQuery(`DELETE FROM usage_events WHERE model = 'e2e-usage-model'`)
    await ctx?.dispose()
  })
  // UC-SET-BUDGET 会改全局的花费上限（app_settings.budget）：用例中途挂掉也不能
  // 把 0 上限留给后面的 spec——每个用例结束后兜底清回「不限」。
  test.afterEach(async ({ request }) => {
    await request.put('/api/budget', { data: { dailyUsd: null, monthlyUsd: null } })
  })

  test.beforeEach(async ({ page }) => {
    // Navigate to /settings first so a 500/404 on the page itself surfaces
    // clearly rather than as a missing-element timeout. The API Key tab is
    // the default active tab (SettingsView initial state: tab='keys').
    await page.goto('/settings')
  })

  // ── UC-SET-01: 管理 API Key (✅ implemented) ──────────────────────────────
  test('UC-SET-01: API Key tab renders token CRUD surface (default active tab)', async ({
    page,
  }) => {
    // The sub-nav tablist (role=tablist, aria-label="设置分组"). Assert
    // structural shape once here; per-tab tests below assert the switching.
    const tablist = page.getByRole('tablist', { name: '设置分组' })
    await expect(tablist).toBeVisible()
    // 三个分组 + 分组之外的尾部 tab；每个 tab 都接线（占位 tab 2026-11-30 全部撤下）
    for (const group of ['通用', '密钥', '治理']) {
      await expect(tablist.locator('.settings-grp', { hasText: group })).toBeVisible()
    }
    await expect(tablist.locator('.settings-grp')).toHaveCount(3)
    for (const shortName of ['LLM Provider', '通知', '规划中']) {
      await expect(tablist.getByRole('tab', { name: shortName, exact: true })).toBeVisible()
    }
    for (const gone of ['默认模型', '预算配额', '账户团队', '危险区']) {
      await expect(tablist.getByRole('tab', { name: gone, exact: true })).toHaveCount(0)
    }
    // 「未接入」降权后缀随占位机制一并消失
    await expect(tablist.getByText('未接入')).toHaveCount(0)

    // LLM Provider is the default active tab — aria-selected is the tab
    // mark it active (settings-view.tsx:116-117).
    const keysTab = tablist.getByRole('tab', { name: 'LLM Provider', exact: true })
    await expect(keysTab).toHaveAttribute('aria-selected', 'true')

    // The keys <section> (aria-label="LLM Provider 管理") renders the live CRUD
    // surface — toolbar (search + status filter chips + new-token CTA) and
    // the token table. Thead always renders; tbody swaps between
    // loading / error / empty / rows.
    const section = page.getByRole('region', { name: 'LLM Provider 管理' })
    await expect(section).toBeVisible()
    await expect(section.getByText('LLM Provider 管理', { exact: true })).toBeVisible()

    // 2026-08-19：不再断言具体 provider 名（dev 库内容随测试/使用变化），
    // 表头 + 工具栏即结构契约。

    // Toolbar（2026-08-19：Token CRUD 已换为 LLM Provider 管理）：搜索框 +
    // active/disabled 两个状态筛选 chip + 新建 Provider 按钮（状态态词条
    // 「已启用 / 已禁用」，与行内动作的「启用 / 禁用」分开）。
    await expect(section.getByLabel('搜索 Provider')).toBeVisible()
    for (const chip of ['已启用', '已禁用']) {
      await expect(section.getByRole('button', { name: chip, exact: true })).toBeVisible()
    }
    await expect(section.getByRole('button', { name: '+ 新建 Provider' })).toBeVisible()

    // Provider 表头（2026-08-19：Token 表已换为 Provider 表）
    for (const header of ['名称', '类型', 'Base URL', '默认模型', '状态', '操作']) {
      await expect(section.locator('th').filter({ hasText: header })).toBeVisible()
    }
  })

  // ── CLI 运行时 tab (✅ implemented；2026-11 kind 收敛) ─────────────────────
  test('UC-SET-CLI: CLI 运行时 tab lists exactly the two supported kinds with live install status', async ({
    page,
  }) => {
    const tablist = page.getByRole('tablist', { name: '设置分组' })
    const runtimesTab = tablist.getByRole('tab', { name: 'CLI 运行时', exact: true })

    await runtimesTab.click()
    await expect(runtimesTab).toHaveAttribute('aria-selected', 'true')

    const section = page.getByRole('region', { name: 'CLI 运行时' })
    await expect(section).toBeVisible()
    await expect(section.getByText('CLI 运行时', { exact: true })).toBeVisible()
    // 已安装计数胶囊只在检测回合（GET /api/v1/cli-runtimes）落地后渲染
    await expect(section.getByText(/\d+ 个已安装/)).toBeVisible({ timeout: 15_000 })

    // 表行 = 受支持的两类（claude / openclaw），不再罗列已退役的适配器 kind
    const rows = section.locator('tbody tr')
    await expect(rows).toHaveCount(2)
    await expect(rows.nth(0)).toContainText('Claude')
    await expect(rows.nth(1)).toContainText('OpenClaw')
    for (const row of await rows.all()) {
      await expect(row.locator('.status')).toHaveText(/^(已安装|未安装)$/)
    }
    // 列：名称 / 二进制 / 协议 / 状态 / 说明（「分组」列随多组 kind 目录移除）
    for (const header of ['名称', '二进制', '协议', '状态', '说明']) {
      await expect(section.getByRole('columnheader', { name: header })).toBeVisible()
    }
    await expect(section.getByRole('columnheader', { name: '分组' })).toHaveCount(0)
  })

  // ── UC-SET-02: 配置默认模型 → 2026-11-30 撤下（设计占位 tab；非规划内功能）。
  //    「不再出现」由 UC-SET-01 的 tab 清单断言把守，此处不设独立用例。

  // ── UC-SET-03: 用量与成本 (✅ implemented, live billing summary) ──────────
  test('UC-SET-03: 用量与成本 tab renders usage summary (实测账单，2026-08-22)', async ({
    page,
  }) => {
    const tablist = page.getByRole('tablist', { name: '设置分组' })
    const usageTab = tablist.getByRole('tab', { name: '用量与成本', exact: true })

    await usageTab.click()
    await expect(usageTab).toHaveAttribute('aria-selected', 'true')

    const section = page.getByRole('region', { name: '用量与成本' })
    await expect(section).toBeVisible()

    // 口径说明（不回填历史）+ 实测口径的统计卡（未计价 token 单列 = 不造假原则）。
    // timeout 15s：/api/usage/summary 在全量负载下偶发超 5s 默认窗（历史上
    // 间歇闪失即此因——隔离跑恒过），数据到达后断言即成立。
    await expect(
      section.getByText('按实测 token 用量与模型单价汇总的成本账单。数据自埋点上线起累计，历史执行不回填。'),
      undefined,
    ).toBeVisible({ timeout: 15_000 })
    await expect(section.getByText('Token 用量', { exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(section.getByText('未计价 Token', { exact: true })).toBeVisible({ timeout: 15_000 })

    // 两个维度区块：按天 / 按工作流（「按 Agent」2026-11-30 随对话路径下线 ——
    // usage_events.agent_id 只有已移除的对话路径写过，该表对新数据永远为空）。
    await expect(section.getByText('按天成本', { exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(section.getByText('按工作流', { exact: true })).toBeVisible({ timeout: 15_000 })
    // 列头带「最近用量」（2026-12-28：已删除的工作流聚合为一行，每行带最近一次用量日期）
    await expect(section.getByRole('columnheader', { name: '最近用量' })).toBeVisible()
    await expect(section.getByText('按 Agent', { exact: true })).toHaveCount(0)
    await expect(section.getByText('工作流运行的终态记账条数')).toBeVisible()
  })

  // ── UC-SET-04: 配置通知 (✅ implemented：桌面通知与提示音，已接线) ─────────
  test('UC-SET-04: 通知 tab renders the live desktop-notification card only', async ({ page }) => {
    const tablist = page.getByRole('tablist', { name: '设置分组' })
    const notifyTab = tablist.getByRole('tab', { name: '通知', exact: true })

    await notifyTab.click()
    await expect(notifyTab).toHaveAttribute('aria-selected', 'true')

    // 设置页的「通知」区块（toast 容器也是 role=region，按 section 元素限定）
    const section = page.locator('section.settings-section[aria-label="通知"]')
    await expect(section).toBeVisible()
    await expect(section.getByText('通知', { exact: true })).toBeVisible()

    // 已接线：桌面通知 / 通知声音 / 仅失焦时通知 三个开关 + 测试通知按钮
    await expect(section.getByText('桌面通知与提示音')).toBeVisible()
    // 开关是视觉隐藏的原生 checkbox + 可见的 .switch 轨道：断言三个开关在 DOM 里、可用，
    // 且可见的标题文字各出现一次
    const toggles = section.locator('.notif-toggle-row')
    await expect(toggles).toHaveCount(3)
    for (const label of ['桌面通知', '通知声音', '仅标签页失焦时通知']) {
      await expect(section.getByText(label, { exact: true })).toBeVisible()
    }
    for (const box of await section.getByRole('checkbox').all()) {
      await expect(box).toBeEnabled()
    }
    await expect(section.getByRole('button', { name: '测试通知' })).toBeVisible()

    // 设计占位的通知事件 / 渠道死开关列表已撤下，不再渲染没接线的开关
    for (const gone of ['通知事件', '通知渠道', 'Run 失败', '成本熔断', '占位 — 未接线']) {
      await expect(section.getByText(gone, { exact: true })).toHaveCount(0)
    }

    // 站外通知（2026-12-26）：此前只有一行「去改网关 .env 再重启」，现在是可保存的
    // 表单——地址、签名密钥（只写不读）、保存 / 清除 / 发送测试事件。不在这里真保存
    // （会改共享库里的全局出口）；往返由 notification-settings 单测与 BFF 测试钉住。
    await expect(section.getByTestId('run-events-form')).toBeVisible()
    // 干净的库里没有配置出口：状态徽章如实显示「未配置」，「发送测试事件」只在
    // 配置了出口之后才出现（点下去是一次真实投递，不该在没地址时露出来）
    await expect(section.getByTestId('run-events-status')).toHaveText('未配置', { timeout: 15_000 })
    await expect(section.getByRole('button', { name: '发送测试事件' })).toHaveCount(0)
    // 此前那一行「去改网关 .env 再重启」的提示随表单化退场
    await expect(section.getByText(/\.env/)).toHaveCount(0)
  })

  // ── UC-SET-05(+06): 规划中 (2026-08-22 方案 F：三个占位 tab 收拢) ─────────
  test('UC-SET-05: 规划中 tab lists deferred areas honestly (占位假数据清零)', async ({ page }) => {
    const tablist = page.getByRole('tablist', { name: '设置分组' })
    const plannedTab = tablist.getByRole('tab', { name: '规划中', exact: true })

    await plannedTab.click()
    await expect(plannedTab).toHaveAttribute('aria-selected', 'true')

    const section = page.getByRole('region', { name: '规划中' })
    await expect(section).toBeVisible()

    // 延后的领域逐条可见。预算配额 2026-12-26 落地为「用量与成本」里的花费上限
    // （UC-SET-BUDGET），不再列在规划中。
    await expect(section.getByText('预算与配额（成本熔断 / 月度告警）')).toHaveCount(0)
    await expect(section.getByText('账户与团队（多用户协作）')).toBeVisible()
    await expect(section.getByText('危险区（暂停全部 / 数据清理）')).toBeVisible()

    // 原占位假数据（假预算表 / 假成员名单）必须不复存在。
    await expect(section.getByText('全平台预算')).toHaveCount(0)
    await expect(section.getByText('团队 · 38 成员')).toHaveCount(0)
    await expect(page.getByText('饶哲')).toHaveCount(0)
  })

  // ── UC-SET-BUDGET: 花费上限 (✅ 2026-12-26：日 / 月美元上限，超限只拦新的起跑) ──
  test('UC-SET-BUDGET: 花费上限可读可存，超限时横幅说清窗口与恢复时刻', async ({
    page,
    request,
  }) => {
    // GET /api/budget 的 data 就是预算状态本身（limits / 今日本月已花 / exceeded）
    const readBudget = async (): Promise<{ dailyUsd: number | null; exceeded: unknown }> => {
      const res = await request.get('/api/budget')
      const body = (await res.json()) as {
        data: { limits: { dailyUsd: number | null }; exceeded: unknown }
      }
      return { dailyUsd: body.data.limits.dailyUsd, exceeded: body.data.exceeded }
    }
    const reset = async (): Promise<void> => {
      await request.put('/api/budget', { data: { dailyUsd: null, monthlyUsd: null } })
    }
    await reset()

    const tablist = page.getByRole('tablist', { name: '设置分组' })
    await tablist.getByRole('tab', { name: '用量与成本', exact: true }).click()
    const card = page.getByTestId('budget-settings')
    await expect(card).toBeVisible()
    // 两个窗口的读数 + 没改动时保存不可点
    await expect(card.getByTestId('budget-window-day')).toContainText('今日已花', { timeout: 15_000 })
    await expect(card.getByTestId('budget-window-month')).toContainText('本月已花')
    await expect(card.getByTestId('budget-save')).toBeDisabled()
    await expect(card.getByTestId('budget-banner')).toHaveCount(0)

    // 存：填一个很大的每日上限（共享库里别的 spec 还要起跑，不能真拦）→ PUT → 网关回读一致
    await card.getByLabel('每日上限（美元）').fill('999999')
    await expect(card.getByTestId('budget-save')).toBeEnabled()
    await card.getByTestId('budget-save').click()
    await expect(card.getByTestId('budget-window-day')).toContainText('$999999', { timeout: 15_000 })
    expect(await readBudget()).toEqual({ dailyUsd: 999999, exceeded: null })

    // 超限：直接经接口把每日上限压到 0（恒超）→ 刷新 → 横幅说清窗口 / 何时恢复 / 在途不受影响
    await request.put('/api/budget', { data: { dailyUsd: 0 } })
    await page.reload()
    await tablist.getByRole('tab', { name: '用量与成本', exact: true }).click()
    const banner = card.getByTestId('budget-banner')
    await expect(banner).toBeVisible({ timeout: 15_000 })
    await expect(banner).toContainText('今日花费上限已到')
    await expect(banner).toContainText('在途的运行不受影响')
    await expect(banner).toContainText(/(\d{2}:\d{2} 恢复|即将恢复)/)
    await expect(card.getByTestId('budget-window-day')).toHaveAttribute('data-over', 'true')
    expect((await readBudget()).exceeded).toMatchObject({ window: 'day', limitUsd: 0 })

    // 清：界面里清空每日上限 → 保存 → 横幅退场、网关回到不限
    await card.getByLabel('每日上限（美元）').fill('')
    await card.getByTestId('budget-save').click()
    await expect(banner).toHaveCount(0, { timeout: 15_000 })
    await expect(card.getByTestId('budget-window-day')).toContainText('不限')
    expect(await readBudget()).toEqual({ dailyUsd: null, exceeded: null })
  })

  // ── UC-SET-06: 危险区 → 已并入 UC-SET-05「规划中」（2026-08-22 方案 F 收拢）
})
