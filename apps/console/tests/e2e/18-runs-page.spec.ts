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
 *   RN-05  行内看产出：已收尾的行可展开 → 终稿 + 按节点折叠的产出清单
 *          （2026-12-26 产品走查；在途 / 待输入的行没有展开钮）
 *   RN-06  删除运行记录：已收尾的行确认后删除、轨迹一并清掉；在途的行没有删除钮
 *   RN-07  清除已删除流程留下的运行记录（页首入口只在有孤儿时出现）
 *   RN-08  「加载更多」翻页：120 条运行 → 50 → 100 → 120 → 「已加载全部」
 *          （刷新在途时加长不丢行的语义由 runs-view 单测 §4 钉住）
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
  /** 种子表里的键（缺省 = status:source）；同状态同来源的第二条用它区分。 */
  key?: string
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
  {
    // RN-06 的删除对象（completed:canvas 那条别的用例还要用）
    id: randomUUID(),
    status: 'completed',
    source: 'canvas',
    agoSeconds: 45,
    input: 'runs-e2e-victim',
    key: 'victim',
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
      seeded[run.key ?? run.status + ':' + run.source] = run.id
      // 已收尾的行给结束时刻与耗时；在途 / 挂起的行留空（与真实运行同形）
      const settled = run.status === 'completed' || run.status === 'failed'
      await ctx.db.runQuery(
        `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                           finished_at, duration_ms, source, created_at)
         VALUES ($1::uuid, $2, $3::uuid, $4, $5::jsonb,
                 CASE WHEN $4 = 'completed' THEN '{"content":"ok"}'::jsonb END,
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
      // span 带上产出正文：行内看产出（RN-05）的产出清单靠它
      `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, output, started_at, finished_at, duration_ms)
       VALUES ($1::uuid, $2::uuid, 'reply', 'reply', 'directReplyAgentflow', 'done', '{"text":"RN-REPLY-OUT"}'::jsonb, NOW() - INTERVAL '25 seconds', NOW() - INTERVAL '24 seconds', 1000)`,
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

    // 流程名与「打开」都指向运行现场页（2026-12-29 挑刺客户第 3 轮：此前全落画布旁观，
    // 专门为看结果建的现场页只有首页一条路）；现场页上「查看是怎么做的」是回画布的票
    const done = seeded['completed:canvas']!
    await expect(rowOf(page, done).getByRole('link', { name: FLOW_NAME })).toHaveAttribute(
      'href',
      `/runs/${done}`,
    )
    await rowOf(page, done).getByRole('link', { name: '打开' }).click()
    await expect(page).toHaveURL(new RegExp(`/runs/${done}$`), { timeout: 30_000 })
    await expect(page.getByTestId('run-detail')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('run-detail-canvas')).toHaveAttribute(
      'href',
      `/workflows/${flowId}/canvas?run=${done}`,
    )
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

  test('RN-05: a settled row expands inline to its final output and per-node deliverables; live rows have no expander', async ({
    page,
  }) => {
    await page.goto('/runs')
    await expect(page.locator('table.runs-table')).toBeVisible({ timeout: 30_000 })
    const done = seeded['completed:canvas']!
    const failed = seeded['failed:canvas']!
    const doneRow = rowOf(page, done)

    // 在途 / 待输入：没有「交了什么」可看 → 没有展开钮；已收尾的行有
    await expect(rowOf(page, seeded['running:schedule']!).getByTestId('runs-expand')).toHaveCount(0)
    await expect(
      rowOf(page, seeded['awaiting_input:webhook']!).getByTestId('runs-expand'),
    ).toHaveCount(0)
    const expander = doneRow.getByTestId('runs-expand')
    await expect(expander).toBeVisible()
    await expect(expander).toHaveAttribute('aria-expanded', 'false')

    // 展开才取数（GET /api/runs/:id/result），终稿置顶 + 产出清单按节点折叠
    const resultReq = page.waitForRequest((r) => r.url().endsWith(`/api/runs/${done}/result`))
    await expander.click()
    await resultReq
    const detail = page.locator(`tr[data-run-detail="${done}"]`)
    await expect(detail).toBeVisible()
    await expect(expander).toHaveAttribute('aria-expanded', 'true')
    // 终稿 = runs.output 的正文（种子写的是 {"content":"ok"}）
    await expect(detail.getByTestId('runs-final-text')).toHaveText('ok')
    const group = detail.getByTestId('runs-delv-group')
    await expect(group).toHaveCount(1)
    await expect(group).toContainText('reply')
    await expect(group).toContainText('RN-REPLY-OUT')
    await expect(detail.getByRole('link', { name: '在画布中打开' })).toHaveAttribute(
      'href',
      `/workflows/${flowId}/canvas?run=${done}`,
    )

    // 收起：详情行撤掉；再展开用缓存（不再发请求）
    await expander.click()
    await expect(detail).toHaveCount(0)
    await expect(expander).toHaveAttribute('aria-expanded', 'false')
    const again = page
      .waitForRequest((r) => r.url().endsWith(`/api/runs/${done}/result`), { timeout: 3_000 })
      .then(
        () => true,
        () => false,
      )
    await expander.click()
    await expect(detail.getByTestId('runs-final-text')).toHaveText('ok')
    expect(await again).toBe(false)

    // 失败的运行也能展开：没有产出就直说，不留空白
    await rowOf(page, failed).getByTestId('runs-expand').click()
    await expect(page.locator(`tr[data-run-detail="${failed}"]`)).toContainText(
      '这次运行没有留下产出',
    )
  })

  test('RN-06: a settled run can be deleted after confirm (row + spans go, usage stays); live rows have no delete', async ({
    page,
  }) => {
    const victim = seeded['victim']!
    // 给它配一条 span 与一行账单：删记录清轨迹、账单保留
    await ctx.db.runQuery(
      `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, status)
       VALUES ($1::uuid, $2::uuid, 'reply', 'reply', 'done')`,
      [victim, flowId],
    )
    await ctx.db.runQuery(
      `INSERT INTO usage_events (id, source, run_id, usage, cost, priced, created_at)
       VALUES ($1::uuid, 'workflow_run', $2::uuid, '{"inputTokens":1,"outputTokens":1}'::jsonb, 0.01, true, now())`,
      [randomUUID(), victim],
    )

    await page.goto('/runs')
    await expect(page.locator('table.runs-table')).toBeVisible({ timeout: 30_000 })

    // 在途的行没有删除钮（网关对在途回 409 —— 入口就不给）
    await expect(rowOf(page, seeded['running:schedule']!).getByTestId('runs-delete')).toHaveCount(0)
    await expect(
      rowOf(page, seeded['awaiting_input:webhook']!).getByTestId('runs-delete'),
    ).toHaveCount(0)

    // 确认框点「取消」→ 行不动
    const keep = seeded['completed:canvas']!
    page.once('dialog', (d) => void d.dismiss())
    await rowOf(page, keep).getByTestId('runs-delete').click()
    await expect(rowOf(page, keep)).toBeVisible()

    // 确认 → DELETE /api/runs/:id → 行消失 + 回执
    page.once('dialog', (d) => void d.accept())
    const delReq = page.waitForRequest(
      (r) => r.method() === 'DELETE' && r.url().endsWith(`/api/runs/${victim}`),
    )
    await rowOf(page, victim).getByTestId('runs-delete').click()
    await delReq
    await expect(rowOf(page, victim)).toHaveCount(0)
    await expect(page.locator('.toast-container')).toContainText('已删除运行记录')

    // 库里：运行与轨迹清掉，账单行还在
    const runGone = await ctx.db.runQuery<{ n: number }>(
      `SELECT
         (SELECT count(*)::int FROM runs WHERE id = $1::uuid) +
         (SELECT count(*)::int FROM run_node_spans WHERE run_id = $1::uuid) AS n,
         (SELECT count(*)::int FROM usage_events WHERE run_id = $1::uuid) AS bills
       FROM (SELECT 1) one`,
      [victim],
    )
    expect(runGone.records[0]).toEqual({ n: 0, bills: 1 })
    await ctx.db.runQuery(`DELETE FROM usage_events WHERE run_id = $1::uuid`, [victim])
  })

  test('RN-07: runs whose flow is gone get a page-level 清除 entry; confirming removes them', async ({
    page,
    request,
  }) => {
    // 造一条孤儿：新流程 + 一条已收尾的运行，再删流程（不带级联 → 运行记录留下）
    const orphanFlowId = await seedFlow(ctx, request, {
      name: `${FLOW_NAME}-orphan`,
      flowData: linearFlow([directReplyNode('reply', { text: 'RN-ORPHAN' })]),
    })
    const orphanRunId = randomUUID()
    ctx.runIds.push(orphanRunId) // 断言失败时 dispose 兜底
    await ctx.db.runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, source)
       VALUES ($1::uuid, $2, $3::uuid, 'completed', '{"input":"runs-e2e-orphan"}'::jsonb,
               '{"content":"gone"}'::jsonb, 'canvas')`,
      [orphanRunId, `e2e-runs-${orphanRunId.slice(0, 8)}`, orphanFlowId],
    )
    const del = await request.delete(`/api/workflows/${orphanFlowId}`)
    expect(del.ok()).toBe(true)

    await page.goto('/runs')
    await expect(page.locator('table.runs-table')).toBeVisible({ timeout: 30_000 })
    const row = rowOf(page, orphanRunId)
    await expect(row).toContainText('（已删除的工作流）')
    // 流程没了 = 画布 404：行内不给「打开 / 重跑」这些死入口
    await expect(row.getByRole('link', { name: '打开' })).toHaveCount(0)
    await expect(row.getByRole('button', { name: '重跑' })).toHaveCount(0)

    // 页首清除入口带条数（共享库里可能还有别的孤儿，只断言 ≥ 1）
    const clean = page.getByTestId('runs-clean-orphans')
    await expect(clean).toBeVisible({ timeout: 15_000 })
    await expect(clean).toHaveText(/清除已删除流程的记录（\d+）/)

    page.once('dialog', (d) => void d.accept())
    const cleanReq = page.waitForRequest(
      (r) => r.method() === 'DELETE' && r.url().endsWith('/api/runs/orphans'),
    )
    await clean.click()
    await cleanReq
    await expect(row).toHaveCount(0)
    await expect(page.locator('.toast-container')).toContainText(/已清除 \d+ 条运行记录/)
    await expect(clean).toHaveCount(0)
  })
  test('RN-08: 加载更多 pages through 120 runs (50 → 100 → 120 → 已加载全部)', async ({
    page,
    request,
  }) => {
    // 独立流程 + 120 条已收尾的运行，按流程筛选后翻页不受共享库里其它运行的影响
    const manyFlowId = await seedFlow(ctx, request, {
      name: `${FLOW_NAME}-more`,
      flowData: linearFlow([directReplyNode('reply', { text: 'RN-MORE' })]),
    })
    const ids: string[] = []
    for (let i = 0; i < 120; i++) {
      const id = randomUUID()
      ids.push(id)
      await ctx.db.runQuery(
        `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                           finished_at, duration_ms, source, created_at)
         VALUES ($1::uuid, $2, $3::uuid, 'completed', '{"input":"more"}'::jsonb,
                 '{"content":"ok"}'::jsonb, NOW() - ($4 || ' seconds')::interval,
                 NOW() - ($4 || ' seconds')::interval + INTERVAL '1 second', 1000, 'canvas',
                 NOW() - ($4 || ' seconds')::interval)`,
        [id, `e2e-runs-${id.slice(0, 8)}`, manyFlowId, String(1000 + i * 10)],
      )
      ctx.runIds.push(id)
    }
    try {
      await page.goto('/runs')
      await expect(page.locator('table.runs-table')).toBeVisible({ timeout: 30_000 })
      const flowSelect = page.locator('.runs-filters select').last()
      await flowSelect.selectOption(manyFlowId)
      await expect(page.getByText('已加载 50 条')).toBeVisible({ timeout: 15_000 })
      expect(await page.locator('tr[data-run-id]').count()).toBe(50)

      const more = page.getByRole('button', { name: '加载更多' })
      await more.click()
      await expect(page.getByText('已加载 100 条')).toBeVisible({ timeout: 15_000 })
      expect(await page.locator('tr[data-run-id]').count()).toBe(100)
      await more.click()
      await expect(page.getByText('已加载 120 条')).toBeVisible({ timeout: 15_000 })
      expect(await page.locator('tr[data-run-id]').count()).toBe(120)
      await expect(page.getByText('已加载全部')).toBeVisible()
      await expect(more).toHaveCount(0)
      // 翻上去的页没有丢：第一页的第一行还在（最新在前）
      await expect(page.locator(`tr[data-run-id="${ids[0]}"]`)).toBeAttached()
    } finally {
      await ctx.db
        .runQuery(`DELETE FROM run_node_spans WHERE run_id = ANY($1::uuid[])`, [ids])
        .catch(() => {})
      await ctx.db.runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [ids])
      await request.delete(`/api/workflows/${manyFlowId}`)
    }
  })
})
