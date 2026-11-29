import { test, expect } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import {
  createSeedContext,
  seedMockLlmProvider,
  seedFlow,
  seedPlatformAgent,
  resetMockLlm,
  setMockLlmScript,
  DISPATCH_BASE,
  type SeedContext,
} from './helpers/seed'
import { linearFlow, parallelFlow, llmNode, platformAgentNode } from './helpers/flow-builder'

/**
 * 15 — 浏览器 UI 旅程（Tier C，docs/e2e-test-plan.md §5.4 UI-01~08）。
 *
 * 覆盖取舍（与计划对照）：
 *  - UI-03 画布拖拽/连线：按计划 §10 的脆弱性取舍只做「画布编辑器可达」
 *    冒烟（05-agentflows 已有 canvas 编辑按钮用例），深层交互留手工；
 *  - UI-06 嵌套字段归一化：契约层已由 WF-08 覆盖，浏览器侧不重复；
 *  - UI-07 Agent 快速创建：依赖本机安装 CLI（环境相关），由 04-agents
 *    的非执行态用例覆盖，此处不冒 CLI spawn 风险。
 *  - UI-04（Chat 页 FlowSelector 绑定 flow → 发送走流）：2026-11 随 Chat
 *    会话面退役删除 —— flow 不再「绑定到会话」，运行入口是列表「运行」/
 *    画布。UI-05 同批改走画布旁观（见该用例注释）。
 */

test.describe('浏览器 UI 旅程（Tier C：UI）', () => {
  let ctx: SeedContext

  test.beforeAll(async () => {
    ctx = await createSeedContext()
    await seedMockLlmProvider(ctx)
    await resetMockLlm()
  })
  test.afterAll(async () => {
    await ctx?.dispose()
  })

  test('UI-01: flows 页 新建 → 画布 → 运行', async ({ page, request }) => {
    // 最长 UI 旅程（新建→画布→返回→运行→旁观跳转），dev 负载下全程可超
    // 默认 30s 整测预算（UC-FLW-02 同款放宽先例）
    test.setTimeout(90_000)
    // 2026-11：`/flows` 已是 `/`（Flows 工作台）的别名重定向 —— 直接走 `/`。
    await page.goto('/')
    await expect(page.locator('.flow-cards')).toBeVisible({ timeout: 15_000 })

    // 新建 Flow 对话框 → 命名创建
    await page.getByRole('button', { name: '新建 Flow' }).first().click()
    const dialog = page.locator('[aria-label="新建 Flow"]')
    await expect(dialog).toBeVisible()
    await dialog.locator('input').first().fill('e2e-ui01-journey')
    await dialog.getByRole('button', { name: /创建/ }).click()

    // 创建成功 → 自动跳画布编辑器
    await page.waitForURL(/\/workflows\/[0-9a-f-]+\/canvas/, { timeout: 15_000 })
    // 画布编辑器外壳渲染（自研 Canvas Kit 根节点）
    await expect(page.locator('.fc-root')).toBeVisible({ timeout: 15_000 })

    // 回 flows 列表 → 卡片出现 → 运行（先开输入对话框，2026-08-29 起
    // 输入/目录在这里收集）→ 开始运行 → 异步立即跳画布旁观（2026-08-30
    // 三方协商：详情页退役，run 的家 = 画布旁观）
    await page.goto('/')
    const card = page.locator('.flow-card').filter({ hasText: 'e2e-ui01-journey' }).first()
    await expect(card).toBeVisible({ timeout: 15_000 })
    await card.getByTitle('运行此 flow').click()
    const runDialog = page.locator('.modal-dialog.open')
    await expect(runDialog).toBeVisible()
    await runDialog.getByRole('button', { name: '开始运行' }).click()
    await page.waitForURL(/\/canvas\?run=/, { timeout: 30_000 })
    // 记下 id 供 dispose 清理（卡片链接或运行记录都带 id；从 URL 之外拿不到，用 API 反查）
    const list = await request.get('/api/workflows')
    const flows = ((await list.json()).data?.flows ?? []) as Array<{ id: string; name: string }>
    ctx.flowIds.push(...flows.filter((f) => f.name === 'e2e-ui01-journey').map((f) => f.id))
  })

  test('UI-02: canvas watch renders the run — badges + results panel', async ({ page, request }) => {
    await setMockLlmScript({ fallback: { text: 'UI02-OUT' } })
    const flowId = await seedFlow(ctx, request, {
      name: 'e2e-ui02-detail',
      flowData: linearFlow([
        llmNode('llm1', { systemPrompt: 'You are UI-02.', prompt: 'p' }),
      ]),
    })
    const run = await request.post(`/api/workflows/${flowId}/run`, { data: { input: 'ui02' } })
    const runId = run.headers()['x-run-id'] as string
    ctx.runIds.push(runId)
    expect(run.status()).toBe(200)

    // 画布旁观（2026-08-30：详情页退役，?run= 直达是 run 的唯一回看形态）
    await page.goto(`/workflows/${flowId}/canvas?run=${runId}`)
    // 画布外壳 + 结果面板自动打开（旁观即看流）。'llm1' 定位到结果列表行
    // 标签（.canvas-result-label）——R6 渐进产物聚合区（.canvas-delv-name）
    // 也会显示同名节点，getByText 会撞 strict mode。
    await expect(page.locator('.canvas-results-panel')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.canvas-results-panel .canvas-result-label', { hasText: 'llm1' })).toBeVisible()

    // 边必须真实可绘制（2026-09-06 回归钉）：per-edge svg 曾因绝对定位
    // shrink-to-fit 塌缩为 0 宽 —— DOM 里边全在、屏幕上一条线都没有。
    // 断言边层 svg 的渲染宽度非零（上漆前提）。
    const edgeSvgBox = await page
      .locator('.react-flow__edges svg')
      .first()
      .evaluate((el) => el.getBoundingClientRect().width)
    expect(edgeSvgBox).toBeGreaterThan(100)
  })

  test('UI-05: 浏览器旁观多 Agent flow —— 汇总节点产出进入结果面板', async ({ page, request }) => {
    await setMockLlmScript({
      rules: [
        { match: { systemContains: 'ROLE:UI-P1' }, respond: { text: 'UI05-P1' } },
        { match: { systemContains: 'ROLE:UI-P2' }, respond: { text: 'UI05-P2' } },
        { match: { systemContains: 'You are UI-SUM' }, respond: { text: 'UI05-FINAL-汇总' } },
      ],
      fallback: { text: 'mock: unexpected' },
    })
    const agentId = await seedPlatformAgent(ctx, { name: 'ui05-crew', instructions: 'AGENT-BASE-UI05' })
    const flowId = await seedFlow(ctx, request, {
      name: 'e2e-ui05-multi',
      flowData: parallelFlow(
        [
          [platformAgentNode('p1', { agentId, systemPrompt: 'ROLE:UI-P1' })],
          [platformAgentNode('p2', { agentId, systemPrompt: 'ROLE:UI-P2' })],
        ],
        llmNode('sum', { systemPrompt: 'You are UI-SUM.', prompt: '汇总' }),
      ),
    })
    // 2026-11：本用例原经 Chat 会话触发（seedChatBoundToFlow + /chats/:id 里发送），
    // 断言助手回复含汇总体。会话面退役后 run 的唯一家是画布旁观 —— 改为先经
    // API 同步跑完（UI-02 同款），再打开 ?run= 断言汇总节点产出（mock 的
    // UI05-FINAL-汇总）落在结果面板的产出清单里；协作证据（P1/P2/sum 三路
    // 各收到什么 prompt）由 12-multi-agent 的 mockLlmCalls 钉，这里不重复。
    const run = await request.post(`/api/workflows/${flowId}/run`, { data: { input: '多 Agent 开工' } })
    const runId = run.headers()['x-run-id'] as string
    ctx.runIds.push(runId)
    expect(run.status()).toBe(200)

    await page.goto(`/workflows/${flowId}/canvas?run=${runId}`)
    await page.waitForSelector('.canvas-deliverables-card', { timeout: 30_000 })
    // 节点名 span 带 title={nodeId}（26-run-deliverables 同款定位）
    await expect(page.locator('.canvas-delv-name[title="sum"]')).toBeVisible()
    await expect(page.locator('.canvas-deliverables-card')).toContainText('UI05-FINAL-汇总')
  })

  test('UI-08: Daemons 注册/心跳/删除（激活 06-daemons 可测部分）', async ({ request }) => {
    // 注册（真实 dispatch API 路径）
    const reg = await request.post(`${DISPATCH_BASE}/daemons/register`, {
      data: {
        daemonLabel: `e2e-ui08-${Date.now()}`,
        capabilities: [{ agentType: 'claude', tags: ['e2e'] }],
      },
    })
    expect(reg.status()).toBe(200)
    const regBody = await reg.json()
    const daemonId = regBody.data?.daemonId as string
    ctx.daemonIds.push(daemonId)
    expect(daemonId).toBeTruthy()

    // 列表可见
    const list = await request.get(`${DISPATCH_BASE}/daemons`)
    expect(list.status()).toBe(200)
    const ids = ((await list.json()).data?.daemons ?? []).map((d: { id: string }) => d.id)
    expect(ids).toContain(daemonId)

    // 删除生效
    const del = await request.delete(`${DISPATCH_BASE}/daemons/${daemonId}`)
    expect([200, 204]).toContain(del.status())
    const list2 = await request.get(`${DISPATCH_BASE}/daemons`)
    const ids2 = ((await list2.json()).data?.daemons ?? []).map((d: { id: string }) => d.id)
    expect(ids2).not.toContain(daemonId)
    ctx.daemonIds = ctx.daemonIds.filter((id) => id !== daemonId)
  })
})
