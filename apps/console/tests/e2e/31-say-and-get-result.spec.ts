import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createSeedContext,
  mockLlmCalls,
  resetMockLlm,
  seedDirectory,
  seedFlow,
  seedMockLlmProvider,
  setMockLlmScript,
  type SeedContext,
} from './helpers/seed'
import { directReplyNode, humanInputNode, linearFlow } from './helpers/flow-builder'

/**
 * 说需求 → 直接出结果（2026-12-26，编号 31）。
 *
 * 此前三个免画布入口（模板 / 工厂 / 一句话生成）都把人摁在画布上。现在
 * 「一句话生成」= 生成 → 落库 → 用这句话当输入直接起跑 → 落到运行现场页
 * `/runs/:runId`。画布退为「查看是怎么做的」。
 *
 *   SR-01  一句话生成 → 生成并运行：落到运行现场页，收尾后终稿在上、「查看过程」
 *          折叠在下；侧栏「运行」在这个子路由上点亮
 *   SR-02  起跑被运行门拒绝（402 预算）：流程不白建——回画布 ?created=1，toast
 *          说出原因
 *   SR-03  「只生成，先看画布」：不起跑，直接进画布
 *   SR-04  运行现场页的另外两种形态：运行中（在跑的节点 + 停止）、失败（原因）；
 *          不存在的 id 进「找不到」空态
 *   SR-05  再跑一次：同输入 + 暖缓存起一条新运行，落到它的现场页
 *   SR-06  对结果提意见：走**真实的**网关修改管线（模型由 Mock LLM 的脚本顶替）——
 *          旧结构进版本快照、流程被改、同输入 + 暖缓存重跑、新运行页头有交代
 *   SR-07  首页卡片以结果为中心：上次产出两行预览，点进那次运行的现场页
 *   SR-08  首页卡片带触发源：挂了定时的流程显示「定时 · 下次 …」，摘下就没有
 *   SR-09  页头的项目目录名 +「打开目录」菜单（2026-12-26）：打开器清单与打开
 *          动作都走路由桩——CI 的 ubuntu 上没有桌面，不能真去开窗口
 *   SR-10  运行期间改动的文件（2026-12-26）：真临时目录里、运行时段内写入的 md
 *          被真网关列出，点开按渲染读；时段外的文件不列、也读不到
 *   SR-12  节点没给选项 → 按需生成推荐回答（2026-12-29）：引擎钉在 Mock Provider，
 *          真网关生成、存 checkpoint；点一条填入可改 → 继续运行
 *   SR-11  挂起等输入 → 现场页直接应答（2026-12-28）：问题 + 选项就在本页，选一个
 *          「继续运行」→ 同 runId 原地续跑到已完成、终稿出现（零模型流程，真网关）
 *
 * 种子：生成这一步用 Playwright 路由桩顶替（Mock LLM 回不出合法的流程 JSON），
 * 返回一条 start → directReply 的零依赖流程；**落库、起跑、运行现场页全是真的**。
 * 运行中 / 失败两条运行是直接插的 runs 行（与 18-runs-page 同款）。
 */

const SENTENCE = `调研三个竞品的定价策略，给我一份对比报告 ${Date.now().toString(36)}`
const FINAL_TEXT = '对比报告：竞品 A 最便宜'
const GENERATOR_REPLY = {
  success: true,
  data: {
    flowData: linearFlow([directReplyNode('reply', { text: FINAL_TEXT })]),
    bindings: null,
  },
}

let ctx!: SeedContext
let seededFlowId!: string
let runningRunId!: string
let failedRunId!: string
/** SR-09：登记了项目目录的已完成运行，与目录登记已被注销的一条。 */
let dirRunId!: string
let goneDirRunId!: string
let dirId!: string
const DIR_NAME = 'E2E 三步开发链沙箱'
const DIR_PATH = '/e2e/projects/three-step-dev'
/** SR-09 的打开器桩：一个 IDE + 文件管理器，网关在 macOS 上。 */
const OPENERS_STUB = {
  success: true,
  data: {
    deployment: 'native',
    platform: 'darwin',
    openers: [
      { id: 'vscode', kind: 'ide', label: 'Visual Studio Code' },
      { id: 'files', kind: 'files', label: 'Files' },
    ],
  },
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const RUN_PAGE_RE = new RegExp(`/runs/(${UUID})$`)
/** 画布落点。对话框推的是 `?created=1`（首跑提示条来源，单测钉住）；画布挂载后会把
 *  这个一次性参数从地址栏清掉——e2e 只断言落在这次生成的流程画布上。 */
const CANVAS_RE = new RegExp(`/workflows/(${UUID})/canvas(?:\\?.*)?$`)

/** 等这一次「建流程」的响应，返回 flowId。 */
function waitForFlowCreated(page: Page): Promise<string> {
  return page
    .waitForResponse((r) => r.request().method() === 'POST' && /\/api\/workflows$/.test(r.url()))
    .then(async (res) => {
      expect(res.ok()).toBe(true)
      return ((await res.json()) as { data: { flow: { id: string } } }).data.flow.id
    })
}

function registerCreatedFlow(flowId: string): void {
  if (!ctx.flowIds.includes(flowId)) ctx.flowIds.push(flowId)
}

/** 从当前 URL 取 runId（并登记给 dispose 清理）。 */
async function runIdOf(page: Page): Promise<string> {
  await expect(page).toHaveURL(RUN_PAGE_RE, { timeout: 30_000 })
  const runId = page.url().match(RUN_PAGE_RE)![1]!
  if (!ctx.runIds.includes(runId)) ctx.runIds.push(runId)
  return runId
}

test.describe('说需求 → 直接出结果（SR）', () => {
  test.beforeAll(async ({ request }) => {
    ctx = await createSeedContext()
    seededFlowId = await seedFlow(ctx, request, {
      name: `e2e-say-result-${Date.now().toString(36)}`,
      flowData: linearFlow([directReplyNode('reply', { text: FINAL_TEXT })]),
    })
    runningRunId = randomUUID()
    failedRunId = randomUUID()
    await ctx.db.runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, started_at, source)
       VALUES ($1::uuid, $2, $3::uuid, 'running', '{"input":"e2e-say-running"}'::jsonb, NOW(), 'canvas')`,
      [runningRunId, `e2e-say-${runningRunId.slice(0, 8)}`, seededFlowId],
    )
    await ctx.db.runQuery(
      `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, started_at)
       VALUES ($1::uuid, $2::uuid, 'reply', '撰稿', 'directReplyAgentflow', 'running', NOW())`,
      [runningRunId, seededFlowId],
    )
    await ctx.db.runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                         finished_at, duration_ms, source)
       VALUES ($1::uuid, $2, $3::uuid, 'failed', '{"input":"e2e-say-failed"}'::jsonb, NULL,
               NOW() - INTERVAL '40 seconds', NOW() - INTERVAL '39 seconds', 1000, 'canvas')`,
      [failedRunId, `e2e-say-${failedRunId.slice(0, 8)}`, seededFlowId],
    )
    await ctx.db.runQuery(
      `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, error, started_at)
       VALUES ($1::uuid, $2::uuid, 'reply', '撰稿', 'directReplyAgentflow', 'failed', 'e2e 节点炸了：boom', NOW())`,
      [failedRunId, seededFlowId],
    )
    dirId = await seedDirectory(ctx, { name: DIR_NAME, path: DIR_PATH })
    dirRunId = randomUUID()
    goneDirRunId = randomUUID()
    // 两条已完成运行：一条登记了上面这个目录；另一条登记的目录 id 在表里不存在
    // （runs.directory_id 没有外键——删除目录登记后留下的就是这种运行）
    for (const [id, directory] of [
      [dirRunId, dirId],
      [goneDirRunId, randomUUID()],
    ] as const) {
      await ctx.db.runQuery(
        `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                           finished_at, duration_ms, source, directory_id)
         VALUES ($1::uuid, $2, $3::uuid, 'completed', '{"input":"e2e-say-dir"}'::jsonb,
                 $4::jsonb, NOW() - INTERVAL '3 minutes', NOW() - INTERVAL '1 minute', 120000,
                 'canvas', $5::uuid)`,
        [
          id,
          `e2e-say-${id.slice(0, 8)}`,
          seededFlowId,
          JSON.stringify({ text: FINAL_TEXT }),
          directory,
        ],
      )
    }
    ctx.runIds.push(runningRunId, failedRunId, dirRunId, goneDirRunId)
  })

  test.afterAll(async () => {
    await ctx?.dispose()
  })

  /** 首页打开「一句话生成」并填入这句话（生成器一律走路由桩）。 */
  async function openGenerateDialog(page: Page): Promise<ReturnType<Page['getByRole']>> {
    await page.route('**/api/flow-generator', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(GENERATOR_REPLY),
      }),
    )
    await page.goto('/')
    await page.getByRole('button', { name: '一句话生成' }).first().click()
    const dialog = page.getByRole('dialog', { name: '一句话生成工作流' })
    await expect(dialog).toBeVisible({ timeout: 15_000 })
    await dialog.getByPlaceholder('例如：调研三个竞品的定价策略，给我一份对比报告').fill(SENTENCE)
    return dialog
  }

  test('SR-01: 生成并运行 → 落到运行现场页：收尾后终稿在上、过程折叠在下，「运行」点亮', async ({
    page,
  }) => {
    const dialog = await openGenerateDialog(page)
    const created = waitForFlowCreated(page)
    await dialog.getByRole('button', { name: '生成并运行' }).click()
    // 流程是这一次真实建出来的 —— 登记给 dispose（dispose 按 flow 清它的 runs）
    await registerCreatedFlow(await created)

    await expect(page.getByTestId('run-detail')).toBeVisible({ timeout: 30_000 })
    const runId = await runIdOf(page)
    // 标题就是那句话（流程名 = 句子前 60 字）；这句话同时是运行输入。
    // 元信息是另一个请求：首次编译 / 冷启动时它比页面晚到，标题先显示「运行」
    await expect(page.getByTestId('run-detail-title')).toHaveText(SENTENCE, { timeout: 30_000 })
    // directReply 流程即时收尾：状态翻到已完成，终稿出现
    await expect(page.getByTestId('run-detail-status')).toHaveText('已完成', { timeout: 30_000 })
    await expect(page.getByTestId('runs-final-text')).toContainText(FINAL_TEXT)
    // 输入与流程名是同一句话 → 不重复显示
    await expect(page.getByTestId('run-detail-input')).toHaveCount(0)

    // 过程默认折叠，摘要带节点数；展开后有终端
    const process = page.getByTestId('run-detail-process')
    await expect(process).not.toHaveAttribute('open')
    await expect(process.locator('.rd-process-summary')).toContainText('查看过程')
    await process.locator('.rd-process-summary').click()
    await expect(process.locator('.run-terminal')).toBeVisible()

    // 画布旁观是「查看是怎么做的」，指向这次运行
    await expect(page.getByTestId('run-detail-canvas')).toHaveAttribute(
      'href',
      new RegExp(`/workflows/${UUID}/canvas\\?run=${runId}$`),
    )
    // 运行现场页是「运行」的子路由：侧栏在这里点亮「运行」，不点亮「工作流」
    const nav = page.getByRole('navigation', { name: '主导航' })
    await expect(nav.getByRole('link', { name: '运行', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    )
    await expect(nav.getByRole('link', { name: '工作流', exact: true })).not.toHaveAttribute(
      'aria-current',
    )
  })

  test('SR-02: 起跑被运行门拒绝（402 预算）→ 流程不白建：回画布 ?created=1 并说出原因', async ({
    page,
  }) => {
    let startCalls = 0
    await page.route('**/api/workflows/*/run?async=1', async (route) => {
      startCalls += 1
      await route.fulfill({
        status: 402,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: '今日花费已达上限（$5）',
          code: 'budget_exceeded',
        }),
      })
    })
    const dialog = await openGenerateDialog(page)
    const created = waitForFlowCreated(page)
    await dialog.getByRole('button', { name: '生成并运行' }).click()
    // 流程确实建出来了：登记给 dispose（画布加载后会把 ?created=1 从地址栏清掉，
    // id 从建流程的响应里取，不读 URL）
    await registerCreatedFlow(await created)

    await expect(page).toHaveURL(CANVAS_RE, { timeout: 30_000 })
    expect(startCalls).toBe(1)
    // 原因如实说出（不是「失败了」三个字）
    await expect(page.getByText(/今日花费已达上限（\$5）/)).toBeVisible({ timeout: 15_000 })
  })

  test('SR-03: 只生成，先看画布 → 不起跑，直接进画布', async ({ page }) => {
    let startCalls = 0
    page.on('request', (req) => {
      if (req.method() === 'POST' && /\/run\?async=1$/.test(req.url())) startCalls += 1
    })
    const dialog = await openGenerateDialog(page)
    const created = waitForFlowCreated(page)
    await dialog.getByRole('button', { name: '只生成，先看画布' }).click()
    await registerCreatedFlow(await created)

    await expect(page).toHaveURL(CANVAS_RE, { timeout: 30_000 })
    // 落在画布上，且全程没有发起任何运行
    await expect(page.locator('.react-flow')).toBeVisible({ timeout: 30_000 })
    expect(startCalls).toBe(0)
  })

  test('SR-04: 运行现场页 —— 运行中（在跑的节点 + 停止）、失败（原因）、找不到', async ({
    page,
  }) => {
    await page.goto(`/runs/${runningRunId}`)
    const detail = page.getByTestId('run-detail')
    await expect(detail).toBeVisible({ timeout: 30_000 })
    await expect(detail).toHaveAttribute('data-status', 'running')
    await expect(page.getByTestId('run-detail-status')).toHaveText('运行中')
    await expect(page.getByTestId('run-detail-running-nodes')).toContainText('撰稿')
    await expect(page.getByTestId('run-detail-cancel')).toBeVisible()
    // 没收尾：没有结果区、没有「再跑一次」
    await expect(page.getByTestId('run-detail-settled')).toHaveCount(0)
    await expect(page.getByTestId('run-detail-rerun')).toHaveCount(0)

    await page.goto(`/runs/${failedRunId}`)
    await expect(page.getByTestId('run-detail-status')).toHaveText('失败', { timeout: 30_000 })
    const errorBox = page.getByTestId('run-detail-error')
    await expect(errorBox).toContainText('运行没跑成')
    await expect(errorBox).toContainText('e2e 节点炸了：boom')
    await expect(page.getByTestId('run-detail-rerun')).toBeVisible()

    await page.goto(`/runs/00000000-0000-4000-8000-00000000dead`)
    await expect(page.getByTestId('run-detail-missing')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('run-detail-missing')).toContainText('找不到这次运行')
  })

  test('SR-05: 再跑一次 → 同输入 + 暖缓存起一条新运行，落到它的现场页', async ({
    page,
    request,
  }) => {
    // 起一条真实的运行（种子流程：start → directReply）
    const started = await request.post(`/api/workflows/${seededFlowId}/run?async=1`, {
      data: { input: 'e2e-say-rerun' },
    })
    expect(started.ok()).toBe(true)
    const firstRunId = ((await started.json()) as { data: { runId: string } }).data.runId
    ctx.runIds.push(firstRunId)

    await page.goto(`/runs/${firstRunId}`)
    await expect(page.getByTestId('run-detail-status')).toHaveText('已完成', { timeout: 30_000 })
    await expect(page.getByTestId('runs-final-text')).toContainText(FINAL_TEXT)

    const rerunBodies: unknown[] = []
    page.on('request', (req) => {
      if (req.method() === 'POST' && /\/run\?async=1$/.test(req.url())) {
        rerunBodies.push(JSON.parse(req.postData() ?? 'null'))
      }
    })
    const rerunStarted = page.waitForResponse(
      (r) => r.request().method() === 'POST' && /\/run\?async=1$/.test(r.url()),
    )
    await page.getByTestId('run-detail-rerun').click()
    const secondRunId = ((await (await rerunStarted).json()) as { data: { runId: string } }).data
      .runId
    expect(secondRunId).not.toBe(firstRunId)
    ctx.runIds.push(secondRunId)
    // 落到新运行的现场页（当前页的 URL 也匹配 /runs/:id —— 以新 runId 为准等跳转）
    await expect(page).toHaveURL(new RegExp(`/runs/${secondRunId}$`), { timeout: 30_000 })
    expect(rerunBodies).toEqual([{ input: 'e2e-say-rerun', warmFromRunId: firstRunId }])
    // 新运行同样收尾出终稿（页面按新 runId 重挂，没有串上一条的状态）
    await expect(page.getByTestId('run-detail-status')).toHaveText('已完成', { timeout: 30_000 })
    await expect(page.getByTestId('runs-final-text')).toContainText(FINAL_TEXT)
  })

  test('SR-06: 对结果提意见 → 真实修改管线：版本快照 + 流程被改 + 暖缓存重跑 + 新运行页有交代', async ({
    page,
    request,
  }) => {
    // 本机若有 claude CLI，网关的修改会走 CLI（慢、花钱、不确定）——请求经浏览器
    // 出去时指定 Mock Provider 作引擎，管线其余部分全是真的
    const providerId = await seedMockLlmProvider(ctx)
    const REVISED_TEXT = '对比报告（修订版）：竞品 A 最便宜，补了一节风险提示'
    await setMockLlmScript({
      rules: [
        {
          match: { systemContains: '按意见修改' },
          respond: {
            text: JSON.stringify({
              flow: linearFlow([directReplyNode('reply', { text: REVISED_TEXT })]),
              changes: ['把结尾改成一句话结论', '加一节风险提示'],
            }),
          },
        },
      ],
    })
    await page.route('**/api/workflows/*/revise', async (route) => {
      const body = JSON.parse(route.request().postData() ?? '{}') as Record<string, unknown>
      await route.continue({
        postData: JSON.stringify({ ...body, selectedChatModel: `${providerId}::e2e-mock` }),
      })
    })

    const started = await request.post(`/api/workflows/${seededFlowId}/run?async=1`, {
      data: { input: 'e2e-say-feedback' },
    })
    const firstRunId = ((await started.json()) as { data: { runId: string } }).data.runId
    ctx.runIds.push(firstRunId)
    await page.goto(`/runs/${firstRunId}`)
    await expect(page.getByTestId('runs-final-text')).toContainText(FINAL_TEXT, {
      timeout: 30_000,
    })

    const rerunStarted = page.waitForResponse(
      (r) => r.request().method() === 'POST' && /\/run\?async=1$/.test(r.url()),
    )
    await page.getByTestId('run-feedback-input').fill('结尾加一句话结论，再补一节风险提示')
    await page.getByTestId('run-feedback-submit').click()
    const secondRunId = ((await (await rerunStarted).json()) as { data: { runId: string } }).data
      .runId
    ctx.runIds.push(secondRunId)

    // 落到新运行的现场页：页头交代改了什么，终稿已经是修订后的
    await expect(page).toHaveURL(new RegExp(`/runs/${secondRunId}$`), { timeout: 30_000 })
    const note = page.getByTestId('run-revise-note')
    await expect(note).toContainText('已按你的意见修改了流程')
    await expect(note).toContainText('把结尾改成一句话结论；加一节风险提示')
    await expect(page.getByTestId('run-detail-status')).toHaveText('已完成', { timeout: 30_000 })
    await expect(page.getByTestId('runs-final-text')).toContainText(REVISED_TEXT)

    // 模型拿到了意见与上一次的结果
    const calls = await mockLlmCalls()
    const lastUser = JSON.stringify(
      (calls.at(-1) as { messages?: Array<{ role: string }> })?.messages ?? '',
    )
    expect(lastUser).toContain('结尾加一句话结论')
    expect(lastUser).toContain(FINAL_TEXT)

    // 流程确实被改了，旧结构在版本快照里（画布的版本历史可回滚）
    const gateway = process.env.E2E_GATEWAY_URL ?? 'http://localhost:8080'
    const flow = (await (
      await request.get(`${gateway}/api/v1/workflows/${seededFlowId}`)
    ).json()) as {
      data: { flow: { flowData: { nodes: Array<{ data: { directReplyMessage?: string } }> } } }
    }
    expect(flow.data.flow.flowData.nodes.map((n) => n.data.directReplyMessage)).toContain(
      REVISED_TEXT,
    )
    // 版本快照存的是修改前的结构：回滚过去，流程恢复原样（画布「版本历史」里就是这个动作）
    const versions = (await (
      await request.get(`${gateway}/api/v1/workflows/${seededFlowId}/versions`)
    ).json()) as { data: { versions: Array<{ id: string }> } }
    expect(versions.data.versions).toHaveLength(1)
    const restored = await request.post(
      `${gateway}/api/v1/workflows/${seededFlowId}/versions/${versions.data.versions[0]!.id}/restore`,
    )
    expect(restored.ok()).toBe(true)
    const afterRestore = (await (
      await request.get(`${gateway}/api/v1/workflows/${seededFlowId}`)
    ).json()) as {
      data: { flow: { flowData: { nodes: Array<{ data: { directReplyMessage?: string } }> } } }
    }
    expect(afterRestore.data.flow.flowData.nodes.map((n) => n.data.directReplyMessage)).toContain(
      FINAL_TEXT,
    )
    await resetMockLlm()
  })

  test('SR-07: 首页卡片以结果为中心 —— 上次产出两行预览，点进那次运行的现场页', async ({
    page,
    request,
  }) => {
    // 起一条真实的运行（种子流程：start → directReply，即时收尾）
    const started = await request.post(`/api/workflows/${seededFlowId}/run?async=1`, {
      data: { input: 'e2e-say-home-card' },
    })
    expect(started.ok()).toBe(true)
    const runId = ((await started.json()) as { data: { runId: string } }).data.runId
    ctx.runIds.push(runId)

    await page.goto('/')
    const card = page.locator(`.flow-card[data-flow-id="${seededFlowId}"]`)
    const output = card.getByTestId('flow-card-latest-output')
    // 同一个流程此前几次运行也交过东西——以「指向这次运行」为准等摘要追上来
    await expect(output).toHaveAttribute('href', `/runs/${runId}`, { timeout: 30_000 })
    await expect(output).toContainText('上次产出')
    await expect(output).toContainText(FINAL_TEXT)
    // 预览是卡头的兄弟，不在「点开运行记录」的按钮里
    expect(await output.evaluate((el) => el.closest('[role="button"]') === null)).toBe(true)
    // 卡片没有展开（点预览之前），点预览 → 运行现场页
    await expect(card).not.toHaveClass(/expanded/)
    await output.click()
    await expect(page).toHaveURL(new RegExp(`/runs/${runId}$`), { timeout: 30_000 })
    await expect(page.getByTestId('runs-final-text')).toContainText(FINAL_TEXT)
  })

  test('SR-08: 首页卡片带触发源 —— 挂了定时的流程显示「定时 · 下次 …」，摘下就没有', async ({
    page,
    request,
  }) => {
    const gateway = process.env.E2E_GATEWAY_URL ?? 'http://localhost:8080'
    const card = page.locator(`.flow-card[data-flow-id="${seededFlowId}"]`)
    await page.goto('/')
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card.getByTestId('flow-card-next-run')).toHaveCount(0)

    // 每天 05:00（UTC）：挂上 → 卡片说下次几点（按调度自己的时区）
    const created = await request.post(`/api/workflows/${seededFlowId}/schedules`, {
      data: {
        name: 'e2e-home-card-schedule',
        cron: '0 5 * * *',
        timezone: 'UTC',
        input: '',
        enabled: true,
      },
    })
    expect(created.ok()).toBe(true)
    const scheduleId = ((await created.json()) as { data: { schedule: { id: string } } }).data
      .schedule.id
    try {
      await page.reload()
      const chip = card.getByTestId('flow-card-next-run')
      await expect(chip).toHaveText(/^定时 · 下次 (今天|明天) 05:00$/, { timeout: 30_000 })
      await expect(chip).toHaveAttribute(
        'title',
        /^e2e-home-card-schedule · 0 5 \* \* \*（UTC） · 下次运行 /,
      )
    } finally {
      const removed = await request.delete(`${gateway}/api/v1/schedules/${scheduleId}`)
      expect(removed.ok()).toBe(true)
    }
    // 摘下之后卡片不再说它有定时
    await page.reload()
    await expect(card).toBeVisible({ timeout: 30_000 })
    await expect(card.getByTestId('flow-card-next-run')).toHaveCount(0)
  })

  test('SR-09: 页头的项目目录名 +「打开目录」菜单 —— 只传目录 id；目录登记已注销时如实说明', async ({
    page,
  }) => {
    await page.route('**/api/directories/openers', (route) => route.fulfill({ json: OPENERS_STUB }))
    const opens: Array<{ url: string; body: unknown }> = []
    await page.route('**/api/directories/*/open', async (route) => {
      opens.push({ url: route.request().url(), body: route.request().postDataJSON() })
      await route.fulfill({
        json: { success: true, data: { opened: true, opener: 'files', path: DIR_PATH } },
      })
    })

    await page.goto(`/runs/${dirRunId}`)
    await expect(page.getByTestId('runs-final-text')).toContainText(FINAL_TEXT, {
      timeout: 30_000,
    })
    // 元信息行：目录名，悬停是全路径
    const chip = page.getByTestId('run-detail-directory')
    await expect(chip).toHaveText(DIR_NAME)
    await expect(chip).toHaveAttribute('title', DIR_PATH)

    // 打开目录：IDE 在前、文件管理器在后（按网关所在机器的平台叫名字）
    await page.getByTestId('dir-open-trigger').click()
    const menu = page.getByTestId('dir-open-menu')
    await expect(menu.getByRole('menuitem')).toHaveText([
      '用 Visual Studio Code 打开',
      '在访达中打开',
    ])
    await menu.getByRole('menuitem', { name: '在访达中打开' }).click()
    await expect(menu).toHaveCount(0)
    await expect.poll(() => opens.length).toBe(1)
    // 目录只按 id 交给网关，请求里没有路径
    expect(opens[0]!.url.endsWith(`/api/directories/${dirId}/open`)).toBe(true)
    expect(opens[0]!.body).toEqual({ opener: 'files' })

    // 目录登记已被注销的运行：页头如实写出来，不给一个点了只会失败的按钮
    await page.goto(`/runs/${goneDirRunId}`)
    await expect(page.getByTestId('run-detail-directory')).toHaveText('项目目录已删除')
    await expect(page.getByTestId('dir-open-trigger')).toHaveCount(0)
  })

  test('SR-10: 运行期间改动的文件 —— 运行时段内写入的 md 被列出、点开按渲染读；时段外的不列也读不到', async ({
    page,
    request,
  }) => {
    const tmp = await mkdtemp(join(tmpdir(), 'e2e-run-files-'))
    try {
      const filesDirId = await seedDirectory(ctx, {
        name: `E2E 改动文件 ${Date.now().toString(36)}`,
        path: tmp,
      })
      // 运行跑在 [5 分钟前, 30 秒前]：需求文档是运行期间写的，README 早就有了
      const now = Date.now()
      const inRun = new Date(now - 5 * 60_000)
      const runEnd = new Date(now - 30_000)
      await mkdir(join(tmp, 'docs'))
      await writeFile(
        join(tmp, 'docs', 'requirements.md'),
        '# 需求文档\n\n## 验收\n三条命令各跑一遍。\n',
      )
      await writeFile(join(tmp, 'README.md'), '# 早就有的\n')
      await utimes(
        join(tmp, 'docs', 'requirements.md'),
        (now - 60_000) / 1000,
        (now - 60_000) / 1000,
      )
      await utimes(join(tmp, 'README.md'), (now - 86_400_000) / 1000, (now - 86_400_000) / 1000)
      const filesRunId = randomUUID()
      await ctx.db.runQuery(
        `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                           finished_at, duration_ms, source, directory_id)
         VALUES ($1::uuid, $2, $3::uuid, 'completed', '{"input":"e2e-say-files"}'::jsonb,
                 $4::jsonb, $5, $6, 270000, 'canvas', $7::uuid)`,
        [
          filesRunId,
          `e2e-say-${filesRunId.slice(0, 8)}`,
          seededFlowId,
          JSON.stringify({ text: FINAL_TEXT }),
          inRun,
          runEnd,
          filesDirId,
        ],
      )
      ctx.runIds.push(filesRunId)

      await page.goto(`/runs/${filesRunId}`)
      await expect(page.getByTestId('runs-final-text')).toContainText(FINAL_TEXT, {
        timeout: 30_000,
      })
      const section = page.getByTestId('run-files')
      await expect(section).toBeVisible()
      await expect(section).toContainText('运行期间改动的文件')
      // 只列运行期间改的那一个；早就有的 README 不在
      await expect(section.getByTestId('run-file-row')).toHaveCount(1)
      await expect(section.getByTestId('run-file-row')).toContainText('docs/requirements.md')

      // 点开：按 Markdown 渲染（标题成形，不是带 # 的原文）
      await section.getByTitle('docs/requirements.md').click()
      const preview = page.getByTestId('run-file-preview')
      await expect(preview.getByRole('heading', { level: 2, name: '验收' })).toBeVisible()
      await expect(preview).toContainText('三条命令各跑一遍')

      // 时段外的文件读不到：这个接口不是项目目录的任意读口
      const outside = await request.get(
        `/api/runs/${filesRunId}/files/content?path=${encodeURIComponent('README.md')}`,
      )
      expect(outside.status()).toBe(404)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  test('SR-11: 挂起等输入 → 现场页直接应答：问题与选项就在本页，「继续运行」后原地续跑到已完成', async ({
    page,
    request,
  }) => {
    // 零模型流程：start → humanInput（选择型）→ directReply，真网关真挂起
    const flowId = await seedFlow(ctx, request, {
      name: `e2e-say-await-${Date.now().toString(36)}`,
      flowData: linearFlow([
        humanInputNode('gate', {
          prompt: '终稿用哪种语气？',
          inputType: 'select',
          options: ['正式', '轻松'],
        }),
        directReplyNode('reply', { text: FINAL_TEXT }),
      ]),
    })
    const start = await request.post(`/api/workflows/${flowId}/run?async=1`, {
      data: { input: '开始' },
    })
    expect(start.status()).toBe(200)
    const runId = ((await start.json()) as { data: { runId: string } }).data.runId
    ctx.runIds.push(runId)
    await expect
      .poll(
        async () =>
          (
            (await (await request.get(`/api/workflows/runs/${runId}/checkpoint`)).json()) as {
              data?: { status?: string }
            }
          ).data?.status ?? '',
        { timeout: 30_000 },
      )
      .toBe('awaiting_input')

    await page.goto(`/runs/${runId}`)
    const box = page.getByTestId('run-awaiting-answer')
    await expect(box).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('run-detail-status')).toHaveText('等待输入')
    // 问题是挂起节点的那句话；选择型的候选项来自 checkpoint——2026-12-29 起摆成可点的
    // 卡片（不再是下拉），输入框始终在场（「其他」自己写）
    await expect(box).toContainText('终稿用哪种语气？')
    const chips = box.getByTestId('answer-suggestion')
    await expect(chips).toHaveText(['正式', '轻松'])
    await expect(page.getByTestId('answer-suggestions')).toHaveAttribute('data-source', 'options')
    await expect(box.getByRole('combobox')).toHaveCount(0)
    expect(await box.getByRole('textbox').getAttribute('placeholder')).toBe('其他（自己写）…')
    // 自带选项 → 不去调推荐端点
    await expect
      .poll(async () => {
        const cp = (await (
          await request.get(`/api/workflows/runs/${runId}/checkpoint`)
        ).json()) as {
          data?: { awaiting?: { suggestions?: unknown } }
        }
        return cp.data?.awaiting?.suggestions ?? null
      })
      .toBeNull()
    // 没选之前「继续运行」按不动；「去画布」退为一行备用入口，不再是唯一出路
    const continueBtn = box.getByRole('button', { name: '继续运行' })
    await expect(continueBtn).toBeDisabled()
    await expect(page.getByRole('button', { name: '去应答' })).toHaveCount(0)
    await expect(page.getByRole('link', { name: /也可以去画布里应答/ })).toHaveAttribute(
      'href',
      new RegExp(`/workflows/${UUID}/canvas\\?run=${runId}$`),
    )

    await chips.filter({ hasText: '轻松' }).click()
    await expect(chips.filter({ hasText: '轻松' })).toHaveAttribute('aria-pressed', 'true')
    expect(await box.getByRole('textbox').inputValue()).toBe('轻松')
    const answered = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().endsWith(`/workflows/runs/${runId}/answer`),
    )
    await continueBtn.click()
    expect((await answered).postDataJSON()).toEqual({ answer: '轻松' })
    // 同 runId 原地续跑：等待输入 → 已完成，终稿出现
    await expect(page.getByTestId('run-detail-status')).toHaveText('已完成', { timeout: 30_000 })
    await expect(page.getByTestId('runs-final-text')).toContainText(FINAL_TEXT)
    const meta = (await (await request.get(`/api/runs/${runId}`)).json()) as {
      data: { status: string }
    }
    expect(meta.data.status).toBe('completed')
  })

  test('SR-12: 节点没给选项 → 按需生成推荐回答，点一条填入（可改）→ 继续运行；再打开走缓存', async ({
    page,
    request,
  }) => {
    // 本机若有 claude CLI，网关会真去调模型（慢、花钱、不确定）——推荐端点的请求经浏览器
    // 出去时带上 ?model=<Mock Provider>，引擎钉在 Mock 上；管线其余部分全是真的
    const providerId = await seedMockLlmProvider(ctx)
    await setMockLlmScript({
      rules: [
        {
          match: { systemContains: '推荐回答' },
          respond: {
            text: JSON.stringify({
              suggestions: [
                '姓名：李明；职业：前端工程师；风格：简约',
                '姓名：王芳；职业：设计师；风格：活泼',
              ],
            }),
          },
        },
      ],
    })
    await page.route(/\/answer-suggestions(\?.*)?$/, async (route) => {
      const url = new URL(route.request().url())
      url.searchParams.set('model', `${providerId}::e2e-mock`)
      await route.continue({ url: url.toString() })
    })
    // 零模型流程：start → humanInput（自由文本、无 options）→ directReply
    const flowId = await seedFlow(ctx, request, {
      name: `e2e-say-suggest-${Date.now().toString(36)}`,
      flowData: linearFlow([
        humanInputNode('brief', { prompt: '请提供姓名、职业与风格偏好', inputType: 'text' }),
        directReplyNode('reply', { text: '{{brief.output}}' }),
      ]),
    })
    const started = await request.post(`/api/workflows/${flowId}/run?async=1`, {
      data: { input: '做一个个人网站吧' },
    })
    const runId = ((await started.json()) as { data: { runId: string } }).data.runId
    ctx.runIds.push(runId)
    await expect
      .poll(
        async () =>
          (
            (await (await request.get(`/api/workflows/runs/${runId}/checkpoint`)).json()) as {
              data?: { status?: string }
            }
          ).data?.status ?? '',
        { timeout: 30_000 },
      )
      .toBe('awaiting_input')

    await page.goto(`/runs/${runId}`)
    const box = page.getByTestId('run-awaiting-answer')
    await expect(box).toBeVisible({ timeout: 30_000 })
    // 推荐回来后摆成卡片（source: generated）；输入框先是空的、按钮按不动
    const chips = box.getByTestId('answer-suggestion')
    await expect(chips).toHaveCount(2, { timeout: 30_000 })
    expect(await chips.allInnerTexts()).toEqual([
      '姓名：李明；职业：前端工程师；风格：简约',
      '姓名：王芳；职业：设计师；风格：活泼',
    ])
    await expect(page.getByTestId('answer-suggestions')).toHaveAttribute('data-source', 'generated')
    const textarea = box.getByRole('textbox')
    await expect(textarea).toHaveValue('')
    const continueBtn = box.getByRole('button', { name: '继续运行' })
    await expect(continueBtn).toBeDisabled()
    // 网关把推荐存进了 checkpoint（之后再打开不重算）
    const cp = (await (await request.get(`/api/workflows/runs/${runId}/checkpoint`)).json()) as {
      data?: { awaiting?: { suggestions?: string[] } }
    }
    expect(cp.data?.awaiting?.suggestions).toHaveLength(2)

    // 点一条 → 填入 → 还能改 → 继续运行：应答就是改过的那条
    await chips.first().click()
    await expect(textarea).toHaveValue('姓名：李明；职业：前端工程师；风格：简约')
    await textarea.fill('姓名：李明；职业：前端工程师；风格：简约；再加一个博客')
    await expect(chips.first()).toHaveAttribute('aria-pressed', 'false')
    const answered = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().endsWith(`/workflows/runs/${runId}/answer`),
    )
    await continueBtn.click()
    expect((await answered).postDataJSON()).toEqual({
      answer: '姓名：李明；职业：前端工程师；风格：简约；再加一个博客',
    })
    await expect(page.getByTestId('run-detail-status')).toHaveText('已完成', { timeout: 30_000 })
    await expect(page.getByTestId('runs-final-text')).toContainText('再加一个博客')
    // 这次生成的用量记了账（usage_events 永不删；按 runId 反查）
    // timeout 15s：全量负载下 /api/usage/summary 偶发超 5s 默认窗（见 07-settings 同款注释）
    const usage = (await (
      await request.get(`/api/usage/summary?days=1`, { timeout: 15_000 })
    ).json()) as {
      data?: { byFlow?: Array<{ flowId: string; events: number }> }
    }
    expect(usage.data?.byFlow?.find((f) => f.flowId === flowId)?.events ?? 0).toBeGreaterThan(0)
  })
})
