import { test, expect, type Page } from '@playwright/test'
import { createSeedContext, seedFlow, type SeedContext } from './helpers/seed'
import { directReplyNode, flow, humanInputNode, startNode, edge } from './helpers/flow-builder'

/**
 * 产品经理走查第 3 轮（收口轮）的回归钉（2026-12-31，编号 35）。
 *
 * 这轮的硬伤集中在一个模式：**人话层写了、但没接进真实链路**（P1 的 BFF 丢 stage、
 * P3 的 tab 锚点不存在），外加配置态的三处自相矛盾 / 死路。全部零模型：
 *
 *   PM3-01 没有模型时「一句话生成」：提交前就预警；失败态的人话与「去设置」送达
 *          （BFF 透传 stage 由 route.test.ts 钉住；这里钉对话框从 BFF 形状的信封到界面）。
 *   PM3-02 Provider 空态：CLI 与 Provider 皆无时不再说「不配置也能跑」，给「查看 CLI 运行时」。
 *   PM3-03 手机上深链进设置，选中的 tab 自动滚进视野（tab 按钮带 id）。
 *   PM3-04 CLI 运行时页就地给安装命令 + 指南；首启横幅的「去设置」落到这一页。
 *   PM3-05 试运行撞上没预供答案的 HumanInput → 收尾为「已停止」，标记条说清为什么停。
 *   PM3-06 花费到上限被拒 → 横幅只说一遍，网关原文折在「技术细节」里。
 *   PM3-07 模板确认框点「去设置」→ 回首页直接重开那张模板的确认框。
 */

let ctx!: SeedContext
/** PM3-05：带 HumanInput 的流程。 */
let trialFlowId!: string
/** PM3-06：一条能正常起跑的流程（被预算拦下）。 */
let plainFlowId!: string

/** 把「现在能不能跑模型」的两个来源桩成「皆无」——本机 / CI 不必有特定环境。 */
async function stubNoModel(page: Page): Promise<void> {
  await page.route('**/api/cli-runtimes', (route) =>
    route.fulfill({
      status: 200,
      json: {
        success: true,
        data: {
          deployment: 'native',
          runtimes: [
            { kind: 'claude', binary: 'claude', available: false, path: null },
            { kind: 'openclaw', binary: 'openclaw', available: false, path: null },
          ],
        },
      },
    }),
  )
  await page.route('**/api/llm-providers', (route) =>
    route.fulfill({ status: 200, json: { success: true, data: { providers: [] } } }),
  )
}

test.beforeAll(async ({ request }) => {
  ctx = await createSeedContext()
  const stamp = Date.now().toString(36)
  trialFlowId = await seedFlow(ctx, request, {
    name: `e2e-pm3-trial-${stamp}`,
    flowData: flow(
      [
        startNode('start'),
        humanInputNode('ask', { prompt: '想调研哪个市场？', inputType: 'text' }),
        directReplyNode('reply', { text: '不会到这里' }),
      ],
      [edge('start', 'ask'), edge('ask', 'reply')],
    ),
  })
  plainFlowId = await seedFlow(ctx, request, {
    name: `e2e-pm3-plain-${stamp}`,
    flowData: flow(
      [startNode('start'), directReplyNode('reply', { text: 'PM3-PLAIN' })],
      [edge('start', 'reply')],
    ),
  })
})

test.afterAll(async () => {
  await ctx?.dispose()
})

test.describe('产品经理走查第 3 轮（PM3）', () => {
  test('PM3-01: 没有模型时「一句话生成」—— 提交前预警；失败态的人话与「去设置」都送达', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await stubNoModel(page)
    // 失败回包 = BFF 现在的形状（stage 原样）。BFF 这一跳由
    // app/api/flow-generator/route.test.ts 钉住；这里钉的是「信封 → 界面」
    await page.route('**/api/flow-generator', (route) =>
      route.fulfill({
        status: 502,
        json: {
          success: false,
          error: '工作流生成失败: Error: CLI 生成失败：claude spawn failed: spawn claude ENOENT',
          message: '工作流生成失败: Error: CLI 生成失败：claude spawn failed: spawn claude ENOENT',
          stage: 'llm',
        },
      }),
    )
    await page.goto('/')
    await page.locator('.flow-cards').waitFor({ timeout: 30_000 })
    await page.getByRole('button', { name: '一句话生成' }).click()
    const dialog = page.getByRole('dialog', { name: '一句话生成工作流' })
    await expect(dialog).toBeVisible()
    // 提交之前就说：现在生成一定失败 + 去处（此前要等失败，失败态又没有按钮）
    const warn = dialog.getByTestId('genflow-readiness')
    await expect(warn).toContainText('现在生成一定失败', { timeout: 15_000 })
    await expect(warn.getByRole('link', { name: '去设置' })).toHaveAttribute(
      'href',
      '/settings?tab=runtimes',
    )
    // 仍可提交 → 失败态按 stage 出人话
    await dialog
      .getByPlaceholder('例如：调研三个竞品的定价策略，给我一份对比报告')
      .fill('写一份周报汇总')
    await dialog.getByRole('button', { name: '生成并运行' }).click()
    const alert = dialog.getByRole('alert')
    await expect(alert).toContainText('claude spawn failed', { timeout: 15_000 })
    await expect(alert).toContainText('模型根本没被调用')
    await expect(alert.getByRole('link', { name: '去设置' })).toHaveAttribute(
      'href',
      '/settings?tab=runtimes',
    )
    // 没建流程、没跳页
    expect(page.url()).toMatch(/\/$/)
  })

  test('PM3-02: Provider 空态 —— CLI 与 Provider 皆无时不再说「不配置也能跑」', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await stubNoModel(page)
    await page.goto('/settings?tab=keys')
    await expect(page.getByText('先配一个 LLM Provider（或装好 CLI）才能跑')).toBeVisible({
      timeout: 30_000,
    })
    await expect(page.getByText('不配置也能跑')).toHaveCount(0)
    await page.getByRole('button', { name: '查看 CLI 运行时' }).click()
    await expect(page.getByRole('region', { name: 'CLI 运行时' })).toBeVisible()
  })

  test('PM3-03: 手机上深链进设置，选中的 tab 自动滚进视野（tab 按钮带 id）', async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/settings?tab=audit')
    await expect(page.locator('#audit')).toHaveAttribute('aria-selected', 'true', {
      timeout: 30_000,
    })
    // 此前：选中的 tab 在 594px 处、可视区只有 350px——选中态完全在视口外
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const el = document.getElementById('audit')
            const nav = el?.closest('.settings-nav')
            if (!el || !nav) return { scrollable: false, visible: false, scrollLeft: 0 }
            const r = el.getBoundingClientRect()
            const n = nav.getBoundingClientRect()
            return {
              scrollable: nav.scrollWidth > nav.clientWidth,
              visible: r.left >= n.left - 1 && r.right <= n.right + 1,
              scrollLeft: nav.scrollLeft,
            }
          }),
        { timeout: 15_000 },
      )
      .toMatchObject({ scrollable: true, visible: true })
  })

  test('PM3-04: CLI 运行时页就地给安装命令与指南；首启横幅的「去设置」落到这一页', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await stubNoModel(page)
    await page.goto('/')
    const link = page.getByTestId('readiness-settings-link')
    await expect(link).toHaveAttribute('href', '/settings?tab=runtimes', { timeout: 30_000 })
    await link.click()
    const region = page.getByRole('region', { name: 'CLI 运行时' })
    await expect(region).toBeVisible({ timeout: 30_000 })
    const claude = region.getByTestId('cli-install-claude')
    await expect(claude).toContainText('npm install -g @anthropic-ai/claude-code@latest')
    await expect(claude.getByRole('link', { name: /安装指南/ })).toHaveAttribute(
      'href',
      'https://code.claude.com/docs/en/setup',
    )
    await expect(claude.getByRole('link', { name: /安装指南/ })).toHaveAttribute('target', '_blank')
    // 不想装 CLI 的另一条路：切回 Provider tab
    await page.getByRole('button', { name: '去配 LLM Provider' }).click()
    await expect(page.getByRole('tab', { name: 'LLM Provider' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  })

  test('PM3-05: 试运行撞上没预供答案的 HumanInput → 收尾为「已停止」，标记条说清为什么停；顶栏按钮恢复', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000)
    const res = await request.post(`/api/workflows/${trialFlowId}/trial`, {
      data: { input: '试一下' },
    })
    expect(res.status()).toBe(200)
    const runId = ((await res.json()) as { data: { runId: string } }).data.runId
    // 此前落 awaiting_input：一个没人能应答、cancel 也够不着的僵尸
    await expect
      .poll(
        async () =>
          (
            (await (await request.get(`/api/workflows/runs/${runId}/node-spans`)).json()) as {
              data?: { runStatus?: string | null }
            }
          ).data?.runStatus ?? null,
        { timeout: 30_000 },
      )
      .toBe('stopped')

    await page.goto(`/workflows/${trialFlowId}/canvas?run=${runId}`)
    const note = page.getByTestId('trial-stopped-at-input')
    await expect(note).toContainText('试运行停在「等待输入」节点', { timeout: 60_000 })
    await expect(note).toContainText('试运行不支持应答')
    await expect(note).toContainText('预供答案')
    await expect(page.locator('.canvas-results-meta-state')).toHaveText('已停止')
    // 顶栏按钮恢复可用（此前 awaiting 态全禁用，唯一出路是离开页面）
    await expect(page.getByRole('button', { name: /试运行/ })).toBeEnabled({ timeout: 30_000 })
    // 没有残留的「执行中」节点
    await expect(page.locator('.canvas-delv-pending-tag.running')).toHaveCount(0)
  })

  test('PM3-06: 花费到上限被拒 → 横幅只说一遍，网关原文折在「技术细节」里', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000)
    await request.put('/api/budget', { data: { dailyUsd: 0 } })
    try {
      await page.goto('/')
      const card = page.locator(`.flow-card[data-flow-id="${plainFlowId}"]`)
      await expect(card).toBeVisible({ timeout: 30_000 })
      await card.getByTitle('运行此工作流').click()
      const dialog = page.getByRole('dialog', { name: '运行输入' })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: '开始运行' }).click()
      const banner = page.getByTestId('run-gate-rejection')
      await expect(banner).toContainText('已达今日花费上限', { timeout: 15_000 })
      // 人话只出现一次
      await expect(banner.locator('.flow-run-reject-text')).toHaveCount(1)
      await expect(banner.locator('.flow-run-reject-text')).toContainText('自动恢复')
      // 网关原文在折叠里（此前当第二行平铺——同一句连出两遍、日期一处带年一处不带）
      const tech = banner.locator('details.flow-run-reject-tech')
      await expect(tech).toHaveCount(1)
      await expect(tech).not.toHaveAttribute('open', '')
      await tech.locator('summary').click()
      await expect(tech).toHaveAttribute('open', '')
    } finally {
      await request.put('/api/budget', { data: { dailyUsd: null, monthlyUsd: null } })
    }
  })

  test('PM3-07: 模板确认框点「去设置」→ 回首页直接重开那张模板的确认框', async ({ page }) => {
    test.setTimeout(120_000)
    await stubNoModel(page)
    await page.goto('/')
    await page.locator('.flow-cards').waitFor({ timeout: 30_000 })
    await page.getByRole('button', { name: '从模板创建' }).click()
    const gallery = page.getByRole('dialog', { name: '从模板创建工作流' })
    await expect(gallery).toBeVisible()
    const card = gallery.locator('.ftpl-card').first()
    await card.click()
    // 没有模型 → 确认框出「去设置」（记下「刚才是哪张」）
    const goSettings = gallery.getByTestId('ftpl-go-settings')
    await expect(goSettings).toBeVisible({ timeout: 15_000 })
    const name = (await gallery.locator('.alib-confirm-name').innerText()).trim()
    expect(name.length).toBeGreaterThan(0)
    await goSettings.click()
    await expect(page).toHaveURL(/\/settings\?tab=keys/, { timeout: 30_000 })
    // 配完（本例不真配）回首页：确认框已经开着，还是那张模板
    await page.goBack()
    await expect(page.getByRole('dialog', { name: '从模板创建工作流' })).toBeVisible({
      timeout: 60_000,
    })
    await expect(page.locator('.alib-confirm-name')).toHaveText(name)
  })
})
