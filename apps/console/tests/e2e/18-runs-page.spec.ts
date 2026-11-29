import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createSeedContext, seedFlow, type SeedContext } from './helpers/seed'
import { directReplyNode, linearFlow } from './helpers/flow-builder'

/**
 * 全局运行页 `/runs` e2e（2026-11 后台工作流；编号 18 —— 2026-08-30 退役的
 * 运行历史页编号，随页面回归复用）。
 *
 *   RN-01  行渲染：最新在前、九态状态词、来源 chip、失败原因摘要；流程名 /
 *          「打开」→ 画布旁观 `?run=`
 *   RN-02  状态分组筛选（进行中 = pending + running；待输入；失败）与来源筛选
 *          → 查询串如实带到 `/api/runs`
 *   RN-03  侧栏「运行」项在 /runs 上高亮（精确匹配），有在途运行时带进行中角标；
 *          从首页点侧栏可到 /runs
 *   RN-04  实时刷新：页面开着时别处起跑一个运行 → 通配 run-updated 帧 →
 *          不刷新页面即出现并收敛到终态（WS 不通时退化为 10s 轮询，超时放宽）
 *
 * 种子：start → directReply 流程（零外部依赖）+ 直接插 runs 行模拟不同状态 /
 * 来源的运行（含一条 source=trial —— 试运行不在缺省视图里：缺省不带 source
 * 参数 = 网关缺省口径排除试运行，经「试运行」筛选项显式查）。
 * 在途运行（running / awaiting_input）是插出来的假行：boot sweep 只在网关启动
 * 时清扫，不会在用例期间改动它们；dispose 统一清理。
 */

const FLOW_NAME = `e2e-runs-page-${Date.now().toString(36)}`

interface SeededRun {
  id: string
  status: string
  source: string
  agoSeconds: number
  input: string
  error?: string
}

let ctx!: SeedContext
let flowId!: string
const seeded: Record<string, string> = {}

const RUNS: SeededRun[] = [
  {
    id: randomUUID(),
    status: 'awaiting_input',
    source: 'webhook',
    agoSeconds: 10,
    input: 'runs-e2e-awaiting',
  },
  {
    id: randomUUID(),
    status: 'running',
    source: 'schedule',
    agoSeconds: 20,
    input: 'runs-e2e-running',
  },
  {
    id: randomUUID(),
    status: 'completed',
    source: 'canvas',
    agoSeconds: 30,
    input: 'runs-e2e-completed',
  },
  {
    id: randomUUID(),
    status: 'failed',
    source: 'canvas',
    agoSeconds: 40,
    input: 'runs-e2e-failed',
    error: 'e2e 节点炸了：mock failure',
  },
  {
    id: randomUUID(),
    status: 'completed',
    source: 'trial',
    agoSeconds: 50,
    input: 'runs-e2e-trial',
  },
]

const rowOf = (page: Page, runId: string) => page.locator(`tr[data-run-id="${runId}"]`)

test.describe('全局运行页 /runs（RN）', () => {
  test.beforeAll(async ({ request }) => {
    ctx = await createSeedContext()
    flowId = await seedFlow(ctx, request, {
      name: FLOW_NAME,
      flowData: linearFlow([directReplyNode('reply', { text: 'RN-REPLY' })]),
    })
    for (const run of RUNS) {
      seeded[run.status + ':' + run.source] = run.id
      // 已收尾的行给结束时刻与耗时；在途 / 挂起的行留空（与真实运行同形）
      const settled = run.status === 'completed' || run.status === 'failed'
      await ctx.db.runQuery(
        `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                           finished_at, duration_ms, source, created_at)
         VALUES ($1::uuid, $2, $3::uuid, $4, $5::jsonb, '{"content":"ok"}'::jsonb,
                 NOW() - ($6 || ' seconds')::interval,
                 CASE WHEN $7::boolean
                      THEN NOW() - ($6 || ' seconds')::interval + INTERVAL '5 seconds' END,
                 CASE WHEN $7::boolean THEN 5000 END,
                 $8, NOW() - ($6 || ' seconds')::interval)`,
        [
          run.id,
          `e2e-runs-${run.id.slice(0, 8)}`,
          flowId,
          run.status,
          JSON.stringify({ input: run.input }),
          String(run.agoSeconds),
          settled,
          run.source,
        ],
      )
      ctx.runIds.push(run.id)
    }
    // 已完成运行配一条 span：画布旁观靠它渲染结果面板；失败运行的错误摘要来自首个 failed span
    await ctx.db.runQuery(
      `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, started_at, finished_at, duration_ms)
       VALUES ($1::uuid, $2::uuid, 'reply', 'reply', 'directReplyAgentflow', 'done', NOW() - INTERVAL '25 seconds', NOW() - INTERVAL '24 seconds', 1000)`,
      [seeded['completed:canvas'], flowId],
    )
    await ctx.db.runQuery(
      `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, error, started_at, finished_at, duration_ms)
       VALUES ($1::uuid, $2::uuid, 'reply', 'reply', 'directReplyAgentflow', 'failed', $3, NOW() - INTERVAL '35 seconds', NOW() - INTERVAL '35 seconds', 30)`,
      [seeded['failed:canvas'], flowId, RUNS[3]!.error ?? 'boom'],
    )
  })

  test.afterAll(async () => {
    await ctx?.dispose()
  })

  test('RN-01: rows render newest-first with status / source chips; flow link and 打开 go to the canvas with ?run=', async ({
    page,
  }) => {
    await page.goto('/runs')
    const table = page.locator('table.runs-table')
    await expect(table).toBeVisible({ timeout: 30_000 })

    for (const run of RUNS) {
      if (run.source === 'trial') continue // 试运行不在缺省视图（下文单独断言）
      await expect(rowOf(page, run.id)).toBeVisible({ timeout: 15_000 })
    }
    await expect(rowOf(page, seeded['completed:trial']!)).toHaveCount(0)

    // 状态 chip：九态词（挂起 / 在途 / 完成 / 失败）
    const statusOf = (id: string) => rowOf(page, id).locator('.runs-status')
    await expect(statusOf(seeded['awaiting_input:webhook']!)).toHaveText('等待输入')
    await expect(statusOf(seeded['running:schedule']!)).toHaveText('运行中')
    await expect(statusOf(seeded['completed:canvas']!)).toHaveText('已完成')
    await expect(statusOf(seeded['failed:canvas']!)).toHaveText('失败')
    await expect(statusOf(seeded['awaiting_input:webhook']!)).toHaveAttribute(
      'data-status',
      'awaiting_input',
    )

    // 来源 chip：手动 / 定时 / Webhook / 试运行
    const sourceOf = (id: string) => rowOf(page, id).locator('.runs-source')
    await expect(sourceOf(seeded['completed:canvas']!)).toHaveText('手动')
    await expect(sourceOf(seeded['running:schedule']!)).toHaveText('定时')
    await expect(sourceOf(seeded['awaiting_input:webhook']!)).toHaveText('Webhook')

    // 输入预览 + 失败原因摘要
    await expect(rowOf(page, seeded['completed:canvas']!).locator('.runs-preview')).toHaveText(
      'runs-e2e-completed',
    )
    await expect(rowOf(page, seeded['failed:canvas']!).locator('.runs-error')).toContainText(
      'e2e 节点炸了',
    )

    // 行内动作随状态：挂起 → 去应答；在途 → 打开 + 取消；已收尾 → 打开 + 重跑
    await expect(
      rowOf(page, seeded['awaiting_input:webhook']!).getByRole('link', { name: '去应答' }),
    ).toBeVisible()
    await expect(
      rowOf(page, seeded['running:schedule']!).getByRole('button', { name: '取消' }),
    ).toBeVisible()
    await expect(
      rowOf(page, seeded['completed:canvas']!).getByRole('button', { name: '重跑' }),
    ).toBeVisible()

    // 最新在前（种子集合内部的相对顺序；期间可能有别的运行插队，只比这三条）
    const order = await table
      .locator('tbody tr[data-run-id]')
      .evaluateAll((trs) => trs.map((tr) => tr.getAttribute('data-run-id') ?? ''))
    const iAwait = order.indexOf(seeded['awaiting_input:webhook']!)
    const iRun = order.indexOf(seeded['running:schedule']!)
    const iDone = order.indexOf(seeded['completed:canvas']!)
    expect(iAwait).toBeGreaterThanOrEqual(0)
    expect(iAwait).toBeLessThan(iRun)
    expect(iRun).toBeLessThan(iDone)

    // 流程名与「打开」都指向画布旁观；点进去结果面板自动打开
    const done = seeded['completed:canvas']!
    await expect(rowOf(page, done).getByRole('link', { name: FLOW_NAME })).toHaveAttribute(
      'href',
      new RegExp(`/workflows/${flowId}/canvas\\?run=${done}$`),
    )
    await rowOf(page, done).getByRole('link', { name: '打开' }).click()
    await expect(page).toHaveURL(new RegExp(`/workflows/${flowId}/canvas\\?run=${done}`), {
      timeout: 30_000,
    })
    await expect(page.locator('.canvas-results-panel')).toBeVisible({ timeout: 30_000 })
  })

  test('RN-02: status-group and source filters narrow the rows and reach /api/runs as query params', async ({
    page,
  }) => {
    await page.goto('/runs')
    await expect(page.locator('table.runs-table')).toBeVisible({ timeout: 30_000 })
    const runRow = rowOf(page, seeded['running:schedule']!)
    const doneRow = rowOf(page, seeded['completed:canvas']!)
    const failRow = rowOf(page, seeded['failed:canvas']!)
    const awaitRow = rowOf(page, seeded['awaiting_input:webhook']!)

    // 进行中 = pending + running → status=pending,running
    const activeReq = page.waitForRequest(
      (r) => r.url().includes('/api/runs?') && r.url().includes('status=pending%2Crunning'),
    )
    await page.getByRole('tab', { name: /进行中/ }).click()
    await activeReq
    await expect(page.getByRole('tab', { name: /进行中/ })).toHaveAttribute('aria-selected', 'true')
    await expect(runRow).toBeVisible()
    await expect(doneRow).toHaveCount(0)
    await expect(failRow).toHaveCount(0)

    // 待输入
    await page.getByRole('tab', { name: /待输入/ }).click()
    await expect(awaitRow).toBeVisible({ timeout: 15_000 })
    await expect(runRow).toHaveCount(0)

    // 失败：failed / partial_success / budget_exceeded / stopped
    const failedReq = page.waitForRequest(
      (r) => r.url().includes('/api/runs?') && r.url().includes('status=failed%2Cpartial_success'),
    )
    await page.getByRole('tab', { name: '失败' }).click()
    await failedReq
    await expect(failRow).toBeVisible({ timeout: 15_000 })
    await expect(doneRow).toHaveCount(0)

    // 来源：定时 → source=schedule（回到「全部」分组再筛；断言写成「种子行在 /
    // 不在」而非精确条数 —— 共享 dev 库里可能有别的来源行）
    await page.getByRole('tab', { name: '全部' }).click()
    await expect(doneRow).toBeVisible({ timeout: 15_000 })
    const sourceReq = page.waitForRequest(
      (r) => r.url().includes('/api/runs?') && r.url().includes('source=schedule'),
    )
    await page.getByRole('button', { name: '定时', exact: true }).click()
    await sourceReq
    await expect(page.getByRole('button', { name: '定时', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(runRow).toBeVisible({ timeout: 15_000 })
    await expect(doneRow).toHaveCount(0)

    // 来源回到「全部来源」→ 请求不带 source 参数（网关缺省口径：排除试运行）
    const allReq = page.waitForRequest(
      (r) => r.url().includes('/api/runs?') && !r.url().includes('source='),
    )
    await page.getByRole('button', { name: '全部来源' }).click()
    await allReq
    await expect(doneRow).toBeVisible({ timeout: 15_000 })
    await expect(rowOf(page, seeded['completed:trial']!)).toHaveCount(0)
    await expect(page.getByRole('button', { name: '全部来源' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    // 试运行只经「试运行」筛选项显式可见（source=trial）
    const trialReq = page.waitForRequest(
      (r) => r.url().includes('/api/runs?') && r.url().includes('source=trial'),
    )
    await page.getByRole('button', { name: '试运行', exact: true }).click()
    await trialReq
    const trialRow = rowOf(page, seeded['completed:trial']!)
    await expect(trialRow).toBeVisible({ timeout: 15_000 })
    await expect(trialRow.locator('.runs-status')).toHaveText('已完成')
    await expect(trialRow.locator('.runs-source')).toHaveText('试运行')
    await expect(doneRow).toHaveCount(0)
    await expect(page.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('button', { name: '试运行', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  test('RN-03: sidebar 运行 entry is active on /runs and carries the in-progress badge', async ({
    page,
  }) => {
    await page.goto('/runs')
    const nav = page.getByRole('navigation', { name: '主导航' })
    const link = nav.locator('a.app-nav-item[href="/runs"]')
    await expect(link).toBeVisible({ timeout: 15_000 })

    // 精确匹配高亮；工作流项不点亮
    await expect(link).toHaveAttribute('aria-current', 'page')
    await expect(link).toHaveClass(/active/)
    await expect(nav.locator('a.app-nav-item[href="/"]')).not.toHaveAttribute(
      'aria-current',
      'page',
    )

    // 种子有一条 running（非试运行）→ 角标出现且计数 ≥ 1（共享 dev 库里可能有别的在途运行）
    const badge = link.getByTestId('nav-active-runs')
    await expect(badge).toBeVisible({ timeout: 15_000 })
    const count = Number.parseInt((await badge.textContent()) ?? '', 10)
    expect(Number.isFinite(count)).toBe(true)
    expect(count).toBeGreaterThanOrEqual(1)

    // 从首页经侧栏进入 /runs
    await page.goto('/')
    await nav.locator('a.app-nav-item[href="/runs"]').click()
    await expect(page).toHaveURL(/\/runs$/, { timeout: 15_000 })
    await expect(link).toHaveAttribute('aria-current', 'page')
  })

  test('RN-04: a run started elsewhere appears on the open page without a reload and settles to completed', async ({
    page,
    request,
  }) => {
    await page.goto('/runs')
    await expect(page.locator('table.runs-table')).toBeVisible({ timeout: 30_000 })

    const res = await request.post(`/api/workflows/${flowId}/run?async=1`, {
      data: { input: 'runs-e2e-live-probe' },
    })
    expect(res.ok()).toBe(true)
    const runId = ((await res.json()) as { data?: { runId?: string } }).data?.runId
    expect(runId).toBeTruthy()
    ctx.runIds.push(runId!)

    // 通配 run-updated 帧 → 防抖重拉；WS 不通时退化为 10s 轮询 —— 20s 内两种路径都该出现
    const row = rowOf(page, runId!)
    await expect(row).toBeVisible({ timeout: 20_000 })
    await expect(row.locator('.runs-preview')).toHaveText('runs-e2e-live-probe')
    await expect(row.locator('.runs-source')).toHaveText('手动')
    // start → directReply 即时完成；再一帧（或下一拍轮询）把状态收敛
    await expect(row.locator('.runs-status')).toHaveText('已完成', { timeout: 20_000 })
    expect(page.url()).toMatch(/\/runs$/)
  })
})
