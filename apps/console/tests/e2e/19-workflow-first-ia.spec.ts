import { test, expect } from '@playwright/test'
import { createSeedContext, seedFlow, type SeedContext } from './helpers/seed'
import { linearFlow, llmNode, directReplyNode } from './helpers/flow-builder'

/**
 * 19 — Workflow-First IA 冒烟（PRD docs/prd-workflow-first.md，2026-08-29）。
 *
 * 覆盖 PRD 验收标准里未落入既有 spec 的新表面：
 *   IA-01  flow 卡片展开区的运行历史（2026-08-30 用户裁决：/runs 页已
 *         删，历史进卡片 FlowRunsPanel）：种子 run 出现（状态/触发源/
 *         画布旁观入口）
 *   IA-02  画布页 FAB 避让 minimap（D5）：fab 带 canvas 偏移类
 *   IA-03  画布顶栏「一句话生成」入口存在（F7 三入口之一，行为由
 *         WF 系列与 17 号覆盖，这里只钉入口可达）
 *   IA-04  （已删）IA 回滚通道 —— 双壳 2026-09-06 退役，`/` 不再回到
 *         聊天主页（P3 观察期的回滚保证）
 *   IA-05  零 Flow 空态 Hero 的四入口接线（2026-11 协作收敛：AI 组队 →
 *         /factory；从模板开始 → 模板库·团队分类；模板卡 → 直达该模板——
 *         此前所有模板卡都落到同一个 teams tab 入口）
 */

let ctx!: SeedContext

/** Hero 模板横滑卡的确定样本（拦截 /api/flow-templates，不依赖网关库状态）。 */
const heroTemplate = (id: string, name: string, category: string) => ({
  id,
  name,
  description: `${name}：e2e 样本`,
  icon: '🧪',
  category,
  source: 'builtin',
  nodeCount: 3,
  agentRefs: [],
  paramNames: [],
  params: [],
  layers: [],
})

const HERO_TEMPLATES = [
  heroTemplate('builtin/dev-three-step', '三步开发链', 'dev'),
  heroTemplate('builtin/team-startup-mvp', '创业 MVP 构建', 'team'),
  heroTemplate('builtin/content-pipeline', '内容流水线', 'content'),
  heroTemplate('builtin/team-marketing-launch', '营销活动发布', 'team'),
]

test.describe('Workflow-First IA smoke (IA-01 ~ IA-03 + IA-05（IA-04 回滚通道已随双壳退役删除，2026-09-06）)', () => {
  test.beforeAll(async () => {
    ctx = await createSeedContext()
  })

  test.afterAll(async () => {
    await ctx?.dispose()
  })

  test('IA-01: flow card expand shows per-flow run history (runs panel)', async ({
    page,
    request,
  }) => {
    const flowName = `e2e-ia-runs-${Date.now().toString(36)}`
    const flowId = await seedFlow(ctx, request, {
      name: flowName,
      flowData: linearFlow([
        llmNode('llm1', { systemPrompt: 'You are IA-01.', prompt: 'p' }),
        directReplyNode('reply', { text: 'IA01-FINAL' }),
      ]),
    })
    // 插 runs 行模拟历史 —— 面板只读展示，不执行
    const { records } = await ctx.db.runQuery<{ id: string }>(
      `INSERT INTO runs (identifier, pipeline_id, status, input, output, started_at, finished_at, duration_ms)
       VALUES ('ia-run-smoke', $1::uuid, 'completed', '{"input":"smoke"}', '{"content":"ok"}', NOW() - INTERVAL '1 hour', NOW() - INTERVAL '55 minutes', 300000)
       RETURNING id`,
      [flowId],
    )
    const runId = records[0]!.id
    ctx.runIds.push(runId)
    // 配套 span 行（真实运行的 span-writer 都会写；旁观面板靠它渲染行）
    await ctx.db.runQuery(
      `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, started_at, finished_at, duration_ms)
       VALUES ($1::uuid, $2::uuid, 'llm1', 'llm1', 'llmAgentflow', 'done', NOW() - INTERVAL '1 hour', NOW() - INTERVAL '59 minutes', 60000)`,
      [runId, flowId],
    )

    await page.goto('/')
    // 展开种子 flow 卡片（data-toggle 是卡片头的展开开关）
    const card = page.locator('.flow-card').filter({ hasText: flowName })
    await expect(card).toBeVisible({ timeout: 15_000 })
    await card.locator('[data-toggle]').first().click()

    // 展开区出现该 run 的紧凑行（与其它 spec 并行时放宽等待）
    const row = card.locator('.flow-runs-row').filter({ hasText: 'smoke' })
    await expect(row).toBeVisible({ timeout: 20_000 })
    await expect(row).toContainText('已完成')

    // 收起方向（2026-09-06 补钉）：.flow-runs 的显隐曾在 flows.css 与
    // flow-runs.css 两处同优先级互搏、靠 CSS 加载顺序定胜负 —— 顺序翻转
    // 后面板收不起。断言收起后面板真实隐藏（display:none），不只看 class。
    await card.locator('[data-toggle]').first().click()
    await expect(card).not.toHaveClass(/expanded/)
    await expect(card.locator('.flow-runs')).toBeHidden()
    await card.locator('[data-toggle]').first().click()
    await expect(card.locator('.flow-runs-row').filter({ hasText: 'smoke' })).toBeVisible()
    // 画布旁观入口（?run= 直达）
    await expect(row.getByRole('link', { name: '画布旁观' })).toHaveAttribute(
      'href',
      new RegExp(`/workflows/${flowId}/canvas\\?run=${runId}`),
    )

    // 点进旁观：结果面板自动打开（2026-08-30 —— 否则流式 live tail
    // 默认不可见，徽章亮着面板却关着）
    await row.getByRole('link', { name: '画布旁观' }).click()
    await expect(page.locator('.canvas-results-panel')).toBeVisible({ timeout: 15_000 })
  })

  test('IA-02: FAB on canvas page carries the minimap-avoidance offset (D5)', async ({
    page,
    request,
  }) => {
    const flowId = await seedFlow(ctx, request, {
      name: `e2e-ia-fab-${Date.now().toString(36)}`,
      flowData: linearFlow([directReplyNode('reply', { text: 'IA02' })]),
    })
    await page.goto(`/workflows/${flowId}/canvas`)
    // 画布加载较重，FAB 出现即断言避让类在位
    const fab = page.getByRole('button', { name: '打开聊天' })
    await expect(fab).toBeVisible({ timeout: 30_000 })
    await expect(fab).toHaveClass(/fab-canvas-offset/)
  })

  test('IA-03: Flows toolbar exposes the one-sentence generation entry (F7)', async ({ page }) => {
    await page.goto('/')
    const btn = page.getByRole('button', { name: '一句话生成', exact: true }).first()
    await expect(btn).toBeVisible({ timeout: 10_000 })
    await btn.click()
    // 对话框打开（生成服务本身由 11/17 号与 mock 钉住，这里只钉入口）
    await expect(page.getByRole('dialog', { name: '一句话生成工作流' })).toBeVisible()
  })

  test('IA-05: zero-flow hero — four entries wired, template cards lead to their own template', async ({
    page,
  }) => {
    // 拦截 workflows 列表为空（新用户）+ 内置模板目录（确定样本：按分类轮转取样）。
    await page.route(/\/api\/workflows(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { flows: [], total: 0 } }),
      })
    })
    await page.route(/\/api\/flow-templates(\?.*)?$/, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { templates: HERO_TEMPLATES } }),
      })
    })

    await page.goto('/')
    const hero = page.locator('.flows-hero')
    await expect(hero).toBeVisible({ timeout: 10_000 })
    // 入口按钮的可访问名含副标题（title+desc 拼接）—— 作用域已消歧，不做 exact
    for (const label of ['AI 组队', '从模板开始', '一句话生成', '空白画布']) {
      await expect(hero.getByRole('button', { name: label })).toBeVisible()
    }
    // 原「从团队场景开始」入口（落到 teams tab）已随协作收敛退役
    await expect(hero.getByRole('button', { name: '从团队场景开始' })).toHaveCount(0)

    const gallery = page.getByRole('dialog', { name: '从模板创建工作流' })

    // 「从模板开始」→ 模板库 tab + 团队分类筛选（原 teams tab 的语义落点）
    await hero.getByRole('button', { name: '从模板开始' }).click()
    await expect(gallery).toBeVisible()
    await expect(gallery.getByRole('tab', { name: '模板库' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    const chips = gallery.getByRole('tablist', { name: '模板分类' })
    await expect(chips.getByRole('tab', { name: /^团队/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await gallery.getByRole('button', { name: '取消', exact: true }).click()
    await expect(gallery).toBeHidden()

    // 模板横滑卡：每张卡直达**该**模板的确认步（名称输入框预填 = 所点的模板）
    const strip = hero.locator('.flows-hero-tpl-card')
    await expect(strip).toHaveCount(4)
    for (const name of ['创业 MVP 构建', '营销活动发布']) {
      await strip.filter({ hasText: name }).click()
      await expect(gallery).toBeVisible()
      await expect(gallery.getByLabel('新工作流名称')).toHaveValue(name)
      await gallery.getByRole('button', { name: '关闭', exact: true }).click()
      await expect(gallery).toBeHidden()
    }

    // 「AI 组队」→ 智能体工厂
    await hero.getByRole('button', { name: 'AI 组队' }).click()
    await expect(page).toHaveURL(/\/factory$/)
    await expect(page.getByRole('heading', { name: '智能体工厂' })).toBeVisible({
      timeout: 15_000,
    })
  })
})
