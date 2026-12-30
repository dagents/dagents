import { test, expect } from '@playwright/test'
import {
  createSeedContext,
  seedAgent,
  seedFlow,
  seedMockLlmProvider,
  type SeedContext,
} from './helpers/seed'
import { platformAgentNode, startNode, edge, flow } from './helpers/flow-builder'

/**
 * 产品经理走查第 2 轮的回归钉（2026-12-31，编号 34）——主线之外的面：
 *
 *   PM2-01 「现在能不能跑模型」的判定读对了信封（此前 hasProvider 恒 false：配好 Provider
 *          首页横幅照样说「未配置 LLM Provider」）。
 *   PM2-02 Agent 详情页常驻「使用它的流程」：有引用列流程、可点去画布。
 *   PM2-03 审计日志：删除流程的行在目标列显示名字；「动作类型」动词 chip 筛得出删除类。
 *   PM2-04 工厂：名单池没加载完就点预设，加载完自动套用（不再静默丢掉那一下）。
 */

let ctx!: SeedContext

test.beforeAll(async () => {
  ctx = await createSeedContext()
})

test.afterAll(async () => {
  await ctx?.dispose()
})

test.describe('产品经理走查第 2 轮（PM2）', () => {
  test('PM2-01: 配了启用的 Provider → 首页不再出「未检测到 CLI 运行时 / 未配置 Provider」横幅；停用它 → 横幅回来', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000)
    const providerId = await seedMockLlmProvider(ctx)
    const bannerText = '未检测到任何 CLI 运行时，也未配置 LLM Provider'

    await page.goto('/')
    await page.locator('.flow-cards').waitFor({ timeout: 30_000 })
    // 判定是挂载后异步读的：给它一点时间，然后断言横幅没出现
    await page.waitForTimeout(1500)
    await expect(page.getByText(bannerText)).toHaveCount(0)

    // 停用 → 刷新 → 横幅回来（停用的 Provider 不算就绪）
    const off = await request.patch(`/api/llm-providers/${providerId}`, {
      data: { status: 'disabled' },
    })
    expect(off.ok()).toBe(true)
    await page.reload()
    await page.locator('.flow-cards').waitFor({ timeout: 30_000 })
    await expect(page.getByText(bannerText)).toBeVisible({ timeout: 15_000 })

    const on = await request.patch(`/api/llm-providers/${providerId}`, {
      data: { status: 'active' },
    })
    expect(on.ok()).toBe(true)
    await page.reload()
    await page.locator('.flow-cards').waitFor({ timeout: 30_000 })
    await page.waitForTimeout(1500)
    await expect(page.getByText(bannerText)).toHaveCount(0)
  })

  test('PM2-02: Agent 详情页「使用它的流程」——列出引用它的流程，点进去是那个流程的画布', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000)
    const agentId = await seedAgent(ctx, { name: `e2e-pm2-agent-${Date.now().toString(36)}` })
    const flowId = await seedFlow(ctx, request, {
      name: `e2e-pm2-agentref-${Date.now().toString(36)}`,
      flowData: flow(
        [startNode('start'), platformAgentNode('worker', { agentId, systemPrompt: 'PM2' })],
        [edge('start', 'worker')],
      ),
    })
    await page.goto(`/agents/${agentId}`)
    const section = page.getByTestId('agent-usage-refs')
    await expect(section).toBeVisible({ timeout: 30_000 })
    await expect(section).toContainText('1 个流程在用')
    const link = section.getByRole('link', { name: /e2e-pm2-agentref-/ })
    await expect(link).toHaveAttribute('href', `/workflows/${flowId}/canvas`)
    await link.click()
    await expect(page).toHaveURL(new RegExp(`/workflows/${flowId}/canvas`), { timeout: 60_000 })
  })

  test('PM2-03: 审计日志——删流程的行显示名字；「动作类型 · 删除」只剩删除类', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000)
    const flowId = await seedFlow(ctx, request, {
      name: `e2e-pm2-audit-${Date.now().toString(36)}`,
      flowData: flow([startNode('start')], []),
    })
    const res = await request.delete(`/api/workflows/${flowId}?deleteRuns=1`)
    expect(res.status()).toBe(200)
    ctx.flowIds.push(flowId)

    await page.goto('/settings?tab=audit')
    const table = page.locator('.audit-table')
    await expect(table).toBeVisible({ timeout: 30_000 })
    const row = table
      .locator('tbody tr', { hasText: 'workflow.delete' })
      .filter({ hasText: 'e2e-pm2-audit-' })
      .first()
    await expect(row).toBeVisible({ timeout: 30_000 })
    // 目标列：名字在 UUID 前缀旁（此前只有一个 UUID 前缀）
    const target = row.locator('.audit-cell-target')
    await expect(target.locator('.audit-target-name')).toHaveText(/e2e-pm2-audit-/)
    await expect(target.locator('.audit-target-id')).toContainText(flowId.slice(0, 8))

    // 动作类型：删除 → 只剩删除类（run.cancel / workflow.create 之类都不在）
    const group = page.getByRole('group', { name: '按动作类型筛选' })
    await group.getByRole('button', { name: '删除' }).click()
    // 等删除类的行渲染出来（筛选变化会重拉一次）
    await expect(page.locator('.audit-table tbody tr .audit-action-name').first()).toBeVisible({
      timeout: 15_000,
    })
    await expect(row).toBeVisible({ timeout: 15_000 })
    const actions = await page.locator('.audit-table tbody tr .audit-action-name').allInnerTexts()
    expect(actions.length).toBeGreaterThan(0)
    for (const a of actions) expect(a).toMatch(/delete|remove|revoke/i)
    // 精确动作的候选下拉里就是这些动作
    const options = await page
      .locator('#audit-action-options option')
      .evaluateAll((els) => els.map((e) => e.getAttribute('value')))
    expect(options.sort()).toEqual([...new Set(actions.map((a) => a.trim()))].sort())
  })

  test('PM2-04: 工厂——名单池没加载完就点预设，加载完自动套用（不再静默丢掉）', async ({ page }) => {
    test.setTimeout(90_000)
    // 让名单池慢一点到达，确保点击发生在加载完成之前
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**/api/agent-library**', async (route) => {
      await gate
      await route.continue()
    })
    await page.goto('/factory')
    const chip = page.locator('.af-chip', { hasText: '产品发现组' }).first()
    await chip.waitFor({ timeout: 30_000 })
    await chip.click()
    // 点击有回执：说「加载完会自动套用」，而不是什么都没有
    await expect(page.getByText(/加载完会自动套用/)).toBeVisible({ timeout: 10_000 })
    release()
    await expect(page.getByText(/已套用「/)).toBeVisible({ timeout: 30_000 })
  })
})
