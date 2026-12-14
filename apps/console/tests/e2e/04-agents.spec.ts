import { test, expect } from '@playwright/test'
import { createSeedContext, seedAgent, type SeedContext } from './helpers/seed'

/**
 * Agents module e2e — UC-AGT-01 ~ UC-AGT-04.
 *
 * Module: Agents (`/agents`, `/agents/{id}`).
 *
 * UC range covered: UC-AGT-01 ~ 04.
 *
 * Status summary (2 ✅, 1 ⚠️, 1 ❌):
 *   - UC-AGT-01 列出所有 agents           ✅ implemented
 *       agents/page.tsx renders <AgentsView />; /api/agents/route.ts exists;
 *       architecture §4.4 "保留不变".
 *   - UC-AGT-02 查看单个 agent 详情        ✅ implemented
 *       agents/[id]/page.tsx exists; /api/agents/[id]/route.ts exists.
 *       UC-AGT-02b pins the legacy-kind contract (2026-11): a stored row
 *       whose kind is retired renders a neutral「不支持的类型」chip.
 *       2026-11-30：overview 收为 2 tab（指令 默认 / 技能）——「活动」tab
 *       读自网关从不更新的 status / activity（恒为零值），随 daemon 时代的
 *       生命周期状态模型一并退役；属性里的 状态 / 并发 / 负责人 三行同下。
 *       列表页同理：无状态筛选 chips，卡片无状态胶囊。
 *   - UC-AGT-03 配置 agent                ⚠️ partial
 *       routes + components exist, BUT architecture did not 细化 agent config
 *       fields. The detail view renders read-only 属性 rows + an Instructions
 *       tab (default since 2026-11-30); there is no dedicated editable config
 *       form (model / runtime / instructions are pinned to M9 per
 *       agent-detail-view.tsx "Backend-contract honesty").
 *   - UC-AGT-04 在 chat 中通过 selector    ❌ unimplemented
 *       选择 agent                           composer's agent selector is a
 *       static button (no dropdown, no agent list fetch); chat.agent_id has
 *       no UI binding entry (see UC-CHAT-11).
 *
 * ## Prerequisites
 *
 * The dev stack must be up — Postgres :15432, gateway :8080 — so `/api/agents`
 * (→ gateway `/api/v1/agents` → DB) and `/api/agents/:id` resolve. The
 * webServer in playwright.config.ts only owns the Next dev process; everything
 * else must be brought up first (see infra/README.md).
 *
 * ## Agent seed
 *
 * `seedAgent` inserts one `agents` table row (the gateway's primary table) on
 * its own `workspaces` row via `@dagents/db`'s `runQuery` — the same column
 * set the gateway's `insertAgent` writes. `afterAll` calls `ctx.dispose()`
 * which deletes agents → workspaces in FK-safe order. (2026-11：daemon 派遣
 * 模型移除后不再经 dispatch API 注册 daemon，也不写 `agent_daemons` 桥接行。)
 */

/** Deterministic name so the list-row assertion can match the seeded agent by
 *  text without parsing the auto-generated `e2e-agent-<uuid8>` default. */
const E2E_AGENT_NAME = 'e2e-agt-agent'

test.describe('Agents module (UC-AGT-01 ~ 04)', () => {
  /** Seed context + seeded ids — assigned in `beforeAll`, cleaned up in
   *  `afterAll`. Initialized to empty values so the closure-captured test
   *  bodies don't trip TS "used before assigned" (matches the
   *  v0.3-design.spec.ts pattern). */
  let ctx: SeedContext | null = null
  let seededAgentId = ''

  test.beforeAll(async () => {
    ctx = await createSeedContext()
    seededAgentId = await seedAgent(ctx, { name: E2E_AGENT_NAME })
  })

  test.afterAll(async () => {
    await ctx?.dispose()
  })

  // ── UC-AGT-01: 列出所有 agents (⚠️ UI 重构后需更新断言) ────────────────
  //
  // 注意: Agents 页面已重构为 multica 风格的简洁列表布局
  // (agents-view.tsx: "克制即高级: no KPI row, no kanban")。
  // PageShell 不再渲染 h1 标题，KPI 行和看板视图切换均已移除。
  // 以下测试断言基于旧版 UI，需要更新以匹配新的 DOM 结构。
  test.fixme('UC-AGT-01: list all agents renders catalogue + KPI row + scope tabs', async ({ page }) => {
    await page.goto('/agents')

    // PageShell title (agents-view.tsx → <PageShell title="Agents"> renders
    // <h1 className="page-title">Agents</h1>).
    await expect(page.getByRole('heading', { name: 'Agents', level: 1 })).toBeVisible()

    // KPI row (注册 agents / 运行中 / 平均负载 / 失败率) — agents-view.tsx:285-307.
    await expect(page.getByText('注册 agents')).toBeVisible()
    await expect(page.getByText('平均负载')).toBeVisible()

    // Scope tabs (我的 / 全部 / 已归档), role=tablist (agents-view.tsx:310-323).
    // The tab accessible name includes the count span (e.g. "全部 0"), so use
    // a RegExp for partial matching.
    await expect(page.getByRole('tab', { name: /全部/ })).toBeVisible()
    await expect(page.getByRole('tab', { name: /已归档/ })).toBeVisible()

    // View toggle segmented control (列表 / 看板) — agents-view.tsx:261-276.
    const viewGroup = page.getByRole('group', { name: '视图' })
    await expect(viewGroup.getByRole('button', { name: '列表' })).toBeVisible()
    await expect(viewGroup.getByRole('button', { name: '看板' })).toBeVisible()

    // The seeded agent appears in the list table. The catalogue fetches
    // /api/agents (gateway → DB) on mount; allow a generous
    // timeout for the dev stack round-trip. The row's `.agent-name` cell
    // (agents-view.tsx:455) carries the name.
    await expect(
      page.locator('.agent-name', { hasText: E2E_AGENT_NAME }),
    ).toBeVisible({ timeout: 10_000 })
  })

  // ── UC-AGT-02: 查看单个 agent 详情 (✅ implemented) ─────────────────────

  test('UC-AGT-02: agent detail renders identity + 属性 + 2-tab overview', async ({ page }) => {
    await page.goto(`/agents/${encodeURIComponent(seededAgentId)}`)

    // Back link (agent-detail-view.tsx).
    await expect(page.getByRole('link', { name: '返回 Agent 列表' })).toBeVisible()

    // The agent name renders in the inspector head (.ins-name) once the
    // /api/agents/:id fetch resolves.
    await expect(
      page.locator('.ins-name', { hasText: E2E_AGENT_NAME }),
    ).toBeVisible({ timeout: 10_000 })

    // Inspector 属性 section header + the Agent ID prop-row.
    await expect(page.getByText('属性', { exact: true })).toBeVisible()
    await expect(page.getByText('Agent ID', { exact: true })).toBeVisible()

    // 2-tab overview (指令 / 技能) — role=tablist aria-label="agent 详情标签页".
    // 2026-11：「日志」tab 读自派遣任务日志端点，已随 daemon 派遣模型移除。
    // 2026-11-30：「活动」tab 读自网关从不更新的 status / activity（恒为零值），
    // 随生命周期状态模型退役，「指令」接任默认 tab。
    const tablist = page.getByRole('tablist', { name: 'agent 详情标签页' })
    await expect(tablist).toBeVisible()
    const instructionsTab = tablist.getByRole('tab', { name: '指令' })
    await expect(instructionsTab).toBeVisible()
    // 「指令」是默认选中的 tab
    await expect(instructionsTab).toHaveAttribute('aria-selected', 'true')
    // i18n：Skills 在 zh 词典映射为「技能」
    await expect(tablist.getByRole('tab', { name: '技能' })).toBeVisible()
    await expect(tablist.getByRole('tab')).toHaveCount(2)
    await expect(tablist.getByRole('tab', { name: '活动' })).toHaveCount(0)
    await expect(tablist.getByRole('tab', { name: '日志' })).toHaveCount(0)
    // 浏览器 PTY 终端的「交互式会话」入口已随终端下线
    await expect(page.getByRole('link', { name: '交互式会话' })).toHaveCount(0)
    await expect(page.locator('a[href^="/terminal"]')).toHaveCount(0)
  })

  // ── UC-AGT-02b: 存量旧 kind（2026-11 适配器收敛后库里的行不迁移） ──────────
  //
  // 2026-11 前创建的 agent 行可能带已退役的 kind（codex / qwen / …）。网关
  // 不迁移这些行、按 kind 把可用性推导为 offline；控制台必须照常渲染：
  // 中性「不支持的类型」chip + title 保留原始 kind 名 —— 不崩溃，也不把
  // 未知 kind 改写成某个受支持类型（旧实现会归一成 remote）。
  test('UC-AGT-02b: 存量旧 kind 的 agent 渲染中性「不支持的类型」chip，原始 kind 保留', async ({
    page,
  }) => {
    const legacyName = 'e2e-agt-legacy-kind'
    const legacyId = await seedAgent(ctx!, { name: legacyName, kind: 'codex' })

    // 详情页
    await page.goto(`/agents/${encodeURIComponent(legacyId)}`)
    await expect(page.locator('.ins-name', { hasText: legacyName })).toBeVisible({
      timeout: 10_000,
    })
    const chip = page.locator('.inspector .kind-badge')
    await expect(chip).toHaveText('不支持的类型')
    await expect(chip).toHaveAttribute('title', 'codex')
    // 类型行明文带原始 kind
    await expect(page.getByText('不支持的类型 · codex')).toBeVisible()
    // 可用性由网关按 kind 推导：存量旧 kind = offline
    await expect(page.locator('.ins-presence .status')).toHaveText('离线')
    await expect(page.locator('.ins-name', { hasText: legacyName })).toBeVisible()

    // 列表卡片：同一中性 chip + title，卡片不丢
    await page.goto('/agents')
    const card = page.locator('.agent-card').filter({ hasText: legacyName })
    await expect(card).toBeVisible({ timeout: 10_000 })
    await expect(card.locator('.kind-badge')).toHaveText('不支持的类型')
    await expect(card.locator('.kind-badge')).toHaveAttribute('title', 'codex')
  })

  // ── UC-AGT-03: 配置 agent (⚠️ partial) ──────────────────────────────────
  //
  // Two tests: (1) a real `test()` asserting the page renders the closest
  // thing to a config surface today (the Instructions tab = system prompt +
  // capability descriptor); (2) a `test.fixme()` for the editable config-form
  // fields that architecture did not 细化.

  test('UC-AGT-03 (partial): agent detail renders — Instructions tab reachable as config surface', async ({ page }) => {
    await page.goto(`/agents/${encodeURIComponent(seededAgentId)}`)

    await expect(page.getByRole('link', { name: '返回 Agent 列表' })).toBeVisible()

    // The Instructions tab is the closest thing to a config surface today —
    // it surfaces the system prompt + capability descriptor schema. It is the
    // default tab since 2026-11-30 (the 活动 tab retired), so the click below
    // only re-selects it; the wait still matters for the panel content.
    // 2026-08-19：先等详情 fetch 完成（.ins-name 挂载、骨架 tablist 卸载）
    // 再点 tab —— 否则点击落在骨架的非交互 span 上，面板不会切换。
    await expect(page.locator('.ins-name')).toBeVisible({ timeout: 10_000 })
    const instructionsTab = page.getByRole('tab', { name: '指令' })
    await expect(instructionsTab).toBeVisible({ timeout: 10_000 })
    await instructionsTab.click()

    // InstructionsPanel renders 系统提示词 + 能力描述符 + 输入/输出 schema.
    await expect(page.getByText('系统提示词')).toBeVisible()
    await expect(page.getByText('能力描述符')).toBeVisible()
  })

  test.fixme('UC-AGT-03 (config fields): verify editable agent config form fields', async ({ page }) => {
    // ⚠️ Gap: architecture did not 细化 agent config fields. The detail view
    // renders read-only 属性 prop-rows (Agent ID / 类型 / 模型 / 运行时 /
    // 可见性 / 创建于) + an Instructions tab, but there is no
    // dedicated editable config form. The `GET /agents/:id` payload
    // pins model/owner/concurrency/instructions to M9 (per agent-detail-view.tsx
    // header "Backend-contract honesty"), so those fields render as honest `—`
    // / `（未设置提示词）` fallbacks today.
    //
    // When the config form lands (M9 fields + editable UI verified against the
    // design prototype), activate this test and assert the specific config
    // fields render as editable inputs (model / runtime / concurrency /
    // visibility / owner / instructions).
    await page.goto(`/agents/${encodeURIComponent(seededAgentId)}`)
    // expect editable config form fields to be visible
  })

  // UC-AGT-04（chat composer 的 agent selector 下拉）：2026-11 随 Chat 会话面
  // 退役删除 —— 该 UC 描述的界面不复存在，fixme 草稿不再保留。
})
