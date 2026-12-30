import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { createSeedContext, GATEWAY_BASE, seedFlow, type SeedContext } from './helpers/seed'
import {
  customFunctionNode,
  directReplyNode,
  flow,
  humanInputNode,
  httpNode,
  startNode,
  edge,
} from './helpers/flow-builder'

/**
 * 路径缩短与信息可见（产品经理走查第 1 轮，2026-12-29，编号 33）。
 *
 * 每条都是「今天要点几下才看得到」的回归钉——全部零模型（directReply /
 * customFunction / humanInput），不依赖 CLI 与 mock LLM：
 *
 *   PP-01  首页起跑被运行门拒绝：运行对话框提交**之前**就说哪个节点没声明域名（预检）；
 *          提交后横幅 = 是什么 + 修法 + 「要改的节点：抓汇率」（画布上的名字）+
 *          「去画布修」直达那个节点——画布直接打开它的检查器（`?node=` 用过即清）。
 *   PP-02  挂起等输入不再被「最近一次已收尾」盖掉：首页卡片出「有运行在等你应答」，
 *          点进那条运行的现场页应答框，答完原地续跑。
 *   PP-03  失败的运行：现场页说出是哪个节点出的错 + 人话结论，「去画布改这个节点」
 *          直达检查器（不必在画布里找哪个节点红）。
 *   PP-04  画布旁观的页头有「运行现场页」——画布 ↔ 现场页此前是单向桥。
 *   PP-05  首页卡片的「定时」「Webhook」标签可点——直达画布的对应对话框（此前改时间
 *          要绕四步）。
 */

let ctx!: SeedContext
/** PP-01：http 节点没声明域名（运行门默认 enforce → 起跑被拒）。 */
let undeclaredFlowId!: string
/** PP-02：挂起等输入。 */
let awaitingFlowId!: string
let awaitingRunId!: string
/** PP-03：函数抛错。 */
let failingFlowId!: string
let failingRunId!: string
/** PP-04 / PP-05：直接回复 + 定时 + Webhook。 */
let plainFlowId!: string
let plainRunId!: string
let scheduleId: string | null = null

const HTTP_URL = 'https://api.example.invalid/latest'

test.beforeAll(async ({ request }) => {
  ctx = await createSeedContext()
  undeclaredFlowId = await seedFlow(ctx, request, {
    name: `e2e-pp01-undeclared-${Date.now().toString(36)}`,
    flowData: flow(
      [startNode('start'), httpNode('http1', { url: HTTP_URL, method: 'GET' })],
      [edge('start', 'http1')],
    ),
  })
  awaitingFlowId = await seedFlow(ctx, request, {
    name: `e2e-pp02-awaiting-${Date.now().toString(36)}`,
    flowData: flow(
      [
        startNode('start'),
        humanInputNode('ask', { prompt: '想调研哪个市场？', inputType: 'text' }),
        directReplyNode('reply', { text: '调研范围：{{ask.output}}' }),
      ],
      [edge('start', 'ask'), edge('ask', 'reply')],
    ),
  })
  failingFlowId = await seedFlow(ctx, request, {
    name: `e2e-pp03-failing-${Date.now().toString(36)}`,
    flowData: flow(
      [
        startNode('start'),
        customFunctionNode('boom', {
          code: 'throw new Error("upstream 503: service unavailable")',
        }),
        directReplyNode('reply', { text: '不会到这里' }),
      ],
      [edge('start', 'boom'), edge('boom', 'reply')],
    ),
  })
  plainFlowId = await seedFlow(ctx, request, {
    name: `e2e-pp04-plain-${Date.now().toString(36)}`,
    flowData: flow(
      [startNode('start'), directReplyNode('reply', { text: 'PP-PLAIN-OK' })],
      [edge('start', 'reply')],
    ),
  })

  // PP-02 的挂起运行（起跑后停在 humanInput）；PP-03 的失败运行；PP-04 的一条完成运行
  const start = async (flowId: string, input: string): Promise<string> => {
    const res = await request.post(`/api/workflows/${flowId}/run?async=1`, { data: { input } })
    expect(res.status()).toBe(200)
    const runId = ((await res.json()) as { data: { runId: string } }).data.runId
    ctx.runIds.push(runId)
    return runId
  }
  awaitingRunId = await start(awaitingFlowId, '帮我做一份竞品调研')
  failingRunId = await start(failingFlowId, '同步今天的订单')
  plainRunId = await start(plainFlowId, 'plain')
})

test.afterAll(async () => {
  if (scheduleId) {
    const removed = await fetch(`${GATEWAY_BASE}/api/v1/schedules/${scheduleId}`, {
      method: 'DELETE',
    })
    expect(removed.ok).toBe(true)
  }
  await ctx?.dispose()
})

async function runStatusOf(request: APIRequestContext, runId: string): Promise<string | null> {
  const res = await request.get(`/api/workflows/runs/${runId}/node-spans`)
  return ((await res.json()) as { data?: { runStatus?: string | null } }).data?.runStatus ?? null
}

/** 画布检查器里某个控件的当前值（input / textarea）包含 expected。 */
async function inspectorHasValue(page: Page, expected: string): Promise<boolean> {
  return page.locator('.fc-inspector').evaluate((root, want) => {
    const fields = Array.from(
      root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'),
    )
    return fields.some((f) => f.value.includes(want))
  }, expected)
}

test.describe('路径缩短与信息可见（PP）', () => {
  test('PP-01: 运行门拒绝 —— 对话框预检 → 横幅说清是什么 / 怎么修 / 哪个节点 → 去画布修直达检查器', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await page.goto('/')
    const card = page.locator(`.flow-card[data-flow-id="${undeclaredFlowId}"]`)
    await expect(card).toBeVisible({ timeout: 30_000 })
    await card.getByTitle('运行此工作流').click()
    const dialog = page.getByRole('dialog', { name: '运行输入' })
    await expect(dialog).toBeVisible()
    // 预检（2026-12-29 产品经理走查第 1 轮 P1-2）：提交之前就说哪个节点没声明、会被拒
    await expect(dialog.getByTestId('run-perm-undeclared')).toContainText('起跑会被运行门拒绝', {
      timeout: 15_000,
    })
    // 引擎语法折进「高级」：普通用户先看到的是「这是这次运行的输入」
    await expect(dialog).toContainText('这是这次运行的输入')
    await expect(dialog.locator('details.run-dialog-advanced')).toHaveJSProperty('open', false)

    // 仍然可以提交（也许用户想看网关怎么说）→ 被拒 → 横幅
    await dialog.getByRole('button', { name: '开始运行' }).click()
    const banner = page.getByTestId('run-gate-rejection')
    await expect(banner).toBeVisible({ timeout: 15_000 })
    await expect(banner).toContainText('未声明 allowedDomains')
    await expect(banner).toContainText('要改的节点：')
    await expect(banner).toContainText('域名清单')
    const fix = banner.getByRole('link', { name: '去画布修' })
    await expect(fix).toHaveAttribute(
      'href',
      new RegExp(`/workflows/${undeclaredFlowId}/canvas\\?node=`),
    )
    // 没有跳页：人还在首页（此前失败后对话框一关什么都没有，像「点了没反应」）
    expect(page.url()).toMatch(/\/$/)

    // 去画布修 → 检查器直接开在那个节点上（URL 的 ?node= 用过即清，刷新不再重开）
    await fix.click()
    await expect(page.locator('.fc-root')).toBeVisible({ timeout: 60_000 })
    await expect(page.locator('.fc-inspector')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.fc-node.is-selected')).toHaveCount(1)
    await expect
      .poll(() => inspectorHasValue(page, 'api.example.invalid'), { timeout: 15_000 })
      .toBe(true)
    await expect(page).not.toHaveURL(/node=/)
    // 画布页头的「运行现场页」只在这条流程有可看的运行时出现——这条没跑起来，不出
    await expect(page.getByTestId('canvas-run-page-link')).toHaveCount(0)
  })

  test('PP-02: 挂起等输入 —— 首页卡片「有运行在等你应答」直达应答框；答完原地续跑', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000)
    await expect
      .poll(
        async () =>
          (
            (await (
              await request.get(`/api/workflows/runs/${awaitingRunId}/checkpoint`)
            ).json()) as {
              data?: { status?: string }
            }
          ).data?.status ?? '',
        { timeout: 30_000 },
      )
      .toBe('awaiting_input')
    // 推荐回答按需生成会调模型——本例钉的是路径，不是推荐；桩掉，输入框照常
    await page.route(/\/answer-suggestions(\?.*)?$/, (route) =>
      route.fulfill({ status: 502, json: { success: false, error: 'stubbed' } }),
    )

    await page.goto('/')
    const card = page.locator(`.flow-card[data-flow-id="${awaitingFlowId}"]`)
    await expect(card).toBeVisible({ timeout: 30_000 })
    const tag = card.getByTestId('flow-card-awaiting')
    await expect(tag).toHaveText('有运行在等你应答', { timeout: 30_000 })
    await expect(tag).toHaveAttribute('href', `/runs/${awaitingRunId}`)
    await tag.click()
    await expect(page).toHaveURL(new RegExp(`/runs/${awaitingRunId}$`), { timeout: 60_000 })
    const box = page.getByTestId('run-awaiting-answer')
    await expect(box).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('run-detail-status')).toHaveText('等待输入')
    // 推荐失败只是没有卡片：输入框在场、能提交（fail-open）
    await expect(box.getByRole('textbox')).toBeVisible()
    await expect(box.getByTestId('answer-suggestion')).toHaveCount(0)

    await box.getByRole('textbox').fill('东南亚电商市场，预算 5 万')
    await box.getByRole('button', { name: '继续运行' }).click()
    await expect(page.getByTestId('run-detail-status')).toHaveText('已完成', { timeout: 30_000 })
    await expect(page.getByTestId('runs-final-text')).toContainText('调研范围：东南亚电商市场')

    // 首页卡片不再说「在等你」
    await page.goto('/')
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card.getByTestId('flow-card-awaiting')).toHaveCount(0, { timeout: 30_000 })
  })

  test('PP-03: 失败的运行 —— 现场页说哪个节点出错 + 人话结论，「去画布改这个节点」直达检查器', async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000)
    await expect.poll(() => runStatusOf(request, failingRunId), { timeout: 30_000 }).toBe('failed')
    await page.goto(`/runs/${failingRunId}`)
    await expect(page.getByTestId('run-detail-status')).toHaveText('失败', { timeout: 60_000 })
    // 人话层（lib/run-error-explain，P2-4）：函数抛错 + 像是上游暂时不可用 → 直接重跑
    await expect(page.getByTestId('run-detail-error-title')).toHaveText(
      '自定义代码节点抛了异常：upstream 503: service unavailable',
    )
    await expect(page.getByTestId('run-detail-error')).toContainText('可以直接重跑')
    // 哪个节点（P2-5）+ 直达
    const nodeRow = page.getByTestId('run-detail-error-node')
    await expect(nodeRow).toContainText('出错节点：')
    const fix = nodeRow.getByRole('link', { name: '去画布改这个节点' })
    await expect(fix).toHaveAttribute(
      'href',
      new RegExp(`/workflows/${failingFlowId}/canvas\\?run=${failingRunId}&node=boom$`),
    )
    await fix.click()
    await expect(page.locator('.fc-root')).toBeVisible({ timeout: 60_000 })
    await expect(page.locator('.fc-inspector')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.fc-node.is-selected')).toHaveCount(1)
    await expect(page).not.toHaveURL(/node=/)
    // 旁观的还是这次运行（?run= 没被 ?node= 的清理带走）
    await expect(page).toHaveURL(new RegExp(`run=${failingRunId}`))
  })

  test('PP-04: 画布旁观的页头有「运行现场页」——画布 ↔ 现场页双向可达', async ({ page }) => {
    test.setTimeout(90_000)
    await page.goto(`/workflows/${plainFlowId}/canvas?run=${plainRunId}`)
    const link = page.getByTestId('canvas-run-page-link')
    await expect(link).toBeVisible({ timeout: 60_000 })
    await expect(link).toHaveAttribute('href', `/runs/${plainRunId}`)
    await link.click()
    await expect(page).toHaveURL(new RegExp(`/runs/${plainRunId}$`), { timeout: 30_000 })
    await expect(page.getByTestId('run-detail-status')).toHaveText('已完成', { timeout: 30_000 })
    await expect(page.getByTestId('runs-final-text')).toContainText('PP-PLAIN-OK')
    // 现场页回画布的那条桥还在（「查看是怎么做的」）
    await expect(page.getByTestId('run-detail-canvas')).toHaveAttribute(
      'href',
      `/workflows/${plainFlowId}/canvas?run=${plainRunId}`,
    )
  })

  test('PP-05: 首页卡片的「定时」「Webhook」标签可点 —— 直达画布的对应对话框', async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000)
    const created = await request.post(`/api/workflows/${plainFlowId}/schedules`, {
      data: {
        name: 'e2e-pp05-schedule',
        cron: '0 9 * * 1-5',
        timezone: 'Asia/Shanghai',
        input: '',
        enabled: true,
      },
    })
    expect(created.ok()).toBe(true)
    scheduleId = ((await created.json()) as { data: { schedule: { id: string } } }).data.schedule.id
    const hook = await request.put(`/api/workflows/${plainFlowId}/webhook`, {
      data: { enabled: true },
    })
    expect(hook.ok()).toBe(true)

    await page.goto('/')
    const card = page.locator(`.flow-card[data-flow-id="${plainFlowId}"]`)
    await expect(card).toBeVisible({ timeout: 30_000 })

    // 定时标签：可点，直达画布的定时对话框
    const sched = card.getByTestId('flow-card-next-run')
    await expect(sched).toHaveAttribute(
      'href',
      `/workflows/${plainFlowId}/canvas?dialog=schedule`,
      { timeout: 30_000 },
    )
    await sched.click()
    await expect(page.locator('.fc-root')).toBeVisible({ timeout: 60_000 })
    const scheduleDialog = page.getByRole('dialog', { name: '定时触发' })
    await expect(scheduleDialog).toBeVisible({ timeout: 30_000 })
    await expect(scheduleDialog).toContainText('e2e-pp05-schedule')

    // Webhook 标签：同理
    await page.goto('/')
    await expect(card).toBeVisible({ timeout: 30_000 })
    const webhook = card.getByTestId('flow-card-webhook')
    await expect(webhook).toHaveAttribute(
      'href',
      `/workflows/${plainFlowId}/canvas?dialog=webhook`,
      { timeout: 30_000 },
    )
    await webhook.click()
    await expect(page.locator('.fc-root')).toBeVisible({ timeout: 60_000 })
    await expect(page.getByRole('dialog', { name: 'Webhook 触发' })).toBeVisible({
      timeout: 30_000,
    })
  })
})
