import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { createSeedContext, GATEWAY_BASE, seedFlow, type SeedContext } from './helpers/seed'
import { directReplyNode, linearFlow } from './helpers/flow-builder'

/**
 * 画布「Webhook」对话框 e2e（2026-11 后台工作流：入站 Webhook 触发）。
 *
 *   WB-01  启用 → 揭示一次性地址 → 从 UI 读出 path → 直接 POST 网关入口
 *          `E2E_GATEWAY_URL + path` → 202 → start→directReply 即时完成 →
 *          `/runs` 上出现来源为 Webhook 的运行
 *   WB-02  重新生成 token（旧地址 404）→ 停用 → 入口 409 → 重新启用 → 202
 *   WB-04  `?dialog=webhook` 深链直接打开对话框（与定时的 `?dialog=schedule` 对称）
 *
 * 入站触发面不经 console：外部系统打的是**网关**（`GATEWAY_BASE`）。
 * token 明文只在铸造回包里出现一次 —— 所以 path 只能从揭示面板读（WB-01），
 * 用例串行共享；WB-02 自己 rotate 出一个新地址来自洽。
 */

let ctx!: SeedContext
let flowId!: string
/** WB-01 揭示的首个地址；WB-02 用它验证「轮换后旧地址失效」。 */
let firstPath: string | null = null

/** 打开画布 → 点顶栏「Webhook」→ 等对话框（dev 模式画布路由首访冷编译，放宽）。 */
async function openWebhookDialog(page: Page) {
  await page.goto(`/workflows/${flowId}/canvas`)
  const button = page.getByTestId('canvas-webhook-btn')
  await expect(button).toBeVisible({ timeout: 60_000 })
  await button.click()
  const dialog = page.getByRole('dialog', { name: 'Webhook 触发' })
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  return dialog
}

async function runStatusOf(request: APIRequestContext, runId: string): Promise<string | null> {
  const res = await request.get(`/api/workflows/runs/${runId}/node-spans`)
  return ((await res.json()) as { data?: { runStatus?: string | null } }).data?.runStatus ?? null
}

/** 示例地址的 origin = 本控制台连接的网关（BFF `/api/gateway-info` 按 GATEWAY_URL 出、只认环回；
 *  2026-12-29 产品经理走查第 1 轮 P2-7：此前写死 127.0.0.1:8080，桌面版端口让位 / 多开一份网关时
 *  复制出去的就是错地址）。e2e 里控制台与用例的 GATEWAY_URL 同值。 */
const EXPECTED_ORIGIN = new URL(GATEWAY_BASE).origin

/** 读揭示面板上的 path（`/api/v1/hooks/<43 字符 token>`）。 */
async function readRevealedPath(dialog: Locator): Promise<string> {
  await expect(dialog.getByTestId('webhook-path')).toBeVisible({ timeout: 15_000 })
  const path = ((await dialog.getByTestId('webhook-path').textContent()) ?? '').trim()
  expect(path).toMatch(/^\/api\/v1\/hooks\/[A-Za-z0-9_-]{43}$/)
  return path
}

test.describe('画布「Webhook」对话框（WB）', () => {
  test.beforeAll(async ({ request }) => {
    ctx = await createSeedContext()
    flowId = await seedFlow(ctx, request, {
      name: `e2e-webhook-flow-${Date.now().toString(36)}`,
      flowData: linearFlow([directReplyNode('reply', { text: 'WEBHOOK-REPLY' })]),
    })
  })

  test.afterAll(async () => {
    // flow_webhooks 对 flows 是 ON DELETE CASCADE —— 删流程即清钩子
    await ctx?.dispose()
  })

  test('WB-01: enable → read the revealed path → POST the gateway ingest URL → 202 → a Webhook-sourced run shows on /runs', async ({
    page,
    request,
  }) => {
    const dialog = await openWebhookDialog(page)
    await expect(dialog.getByTestId('webhook-state')).toHaveText('未配置', { timeout: 15_000 })
    await expect(dialog.getByTestId('webhook-reveal')).toHaveCount(0)

    await dialog.getByTestId('webhook-enable').click()
    await expect(dialog.getByTestId('webhook-state')).toHaveText('已启用', { timeout: 15_000 })

    const path = await readRevealedPath(dialog)
    firstPath = path
    // 揭示面板：只显示一次的警示 + 可复制的 curl 示例——origin 是本控制台连接的网关
    // （不是写死的 8080），并明说经反向代理 / Docker 对外时要换成实际地址
    await expect(dialog.getByRole('alert')).toContainText('只显示这一次')
    await expect(dialog.getByTestId('webhook-curl')).toContainText(`${EXPECTED_ORIGIN}${path}`)
    await expect(dialog.getByTestId('webhook-curl')).toContainText('Idempotency-Key')
    await expect(dialog.getByTestId('webhook-origin-hint')).toContainText(EXPECTED_ORIGIN)
    await expect(dialog.getByTestId('webhook-origin-hint')).toContainText('反向代理')
    // 工具栏指示点：Webhook 已启用
    await expect(page.getByTestId('canvas-webhook-btn').locator('.canvas-trigger-dot')).toHaveCount(
      1,
      {
        timeout: 10_000,
      },
    )

    // 外部系统直打网关入口（JSON 对象的字符串 input 字段 = 运行输入）
    const res = await request.post(`${GATEWAY_BASE}${path}`, {
      data: { input: 'webhook-e2e-payload' },
    })
    expect(res.status()).toBe(202)
    const runId = ((await res.json()) as { data?: { runId?: string } }).data?.runId
    expect(runId).toBeTruthy()
    ctx.runIds.push(runId!)
    // start → directReply 即时完成
    await expect.poll(() => runStatusOf(request, runId!), { timeout: 20_000 }).toBe('completed')

    // /runs：来源 Webhook 的运行在列（手动 / 定时之外的第三种来源）
    await page.goto('/runs')
    const row = page.locator(`tr[data-run-id="${runId}"]`)
    await expect(row).toBeVisible({ timeout: 30_000 })
    await expect(row.locator('.runs-source')).toHaveText('Webhook')
    await expect(row.locator('.runs-status')).toHaveText('已完成')
    await expect(row.locator('.runs-preview')).toHaveText('webhook-e2e-payload')
  })

  test('WB-02: rotate issues a new URL (old one dies); disabled → 409; re-enabled → 202', async ({
    page,
    request,
  }) => {
    const dialog = await openWebhookDialog(page)
    await expect(dialog.getByTestId('webhook-state')).toHaveText('已启用', { timeout: 15_000 })
    // GET 永远不带 token：重开后没有揭示面板，只有「只显示一次」的说明
    await expect(dialog.getByTestId('webhook-reveal')).toHaveCount(0)
    await expect(dialog.getByTestId('webhook-path-hidden')).toContainText('只显示一次')
    // 调用约定常驻（挑刺客户第 3 轮）：幂等 / 限流说明 + 不含真 token 的调用示例
    await expect(dialog.getByTestId('webhook-guard-note')).toContainText('只起跑一次')
    await expect(dialog.getByTestId('webhook-guard-note')).toContainText('每分钟至多 30 次')
    await expect(dialog.getByTestId('webhook-curl-template')).toContainText('/api/v1/hooks/<token>')
    await expect(dialog.getByTestId('webhook-curl-template')).toContainText('Idempotency-Key')
    await expect(dialog.getByTestId('webhook-curl-template')).toContainText(EXPECTED_ORIGIN)
    await expect(dialog.getByTestId('webhook-curl')).toHaveCount(0)
    // WB-01 的那次触发已被记录
    await expect(dialog.getByTestId('webhook-last-triggered')).not.toContainText('尚未触发')

    // 重新生成 token（原生 confirm → accept）→ 新地址揭示
    page.once('dialog', (dialogEvent) => void dialogEvent.accept())
    await dialog.getByTestId('webhook-rotate').click()
    const path = await readRevealedPath(dialog)
    if (firstPath) {
      expect(path).not.toBe(firstPath)
      // 旧地址立即失效：token 哈希查不到 → 404
      const stale = await request.post(`${GATEWAY_BASE}${firstPath}`, { data: { input: 'stale' } })
      expect(stale.status()).toBe(404)
    }

    // 停用 → 入口 409（不再起新运行）
    await dialog.locator('label.switch').click()
    await expect(dialog.getByTestId('webhook-state')).toHaveText('已停用', { timeout: 15_000 })
    await expect(dialog.getByTestId('webhook-state')).toHaveAttribute('data-state', 'disabled')
    const off = await request.post(`${GATEWAY_BASE}${path}`, { data: { input: 'disabled-probe' } })
    expect(off.status()).toBe(409)

    // 重新启用：同一地址恢复有效
    await dialog.locator('label.switch').click()
    await expect(dialog.getByTestId('webhook-state')).toHaveText('已启用', { timeout: 15_000 })
    const on = await request.post(`${GATEWAY_BASE}${path}`, {
      data: { input: 'webhook-e2e-reenabled' },
    })
    expect(on.status()).toBe(202)
    ctx.runIds.push(((await on.json()) as { data: { runId: string } }).data.runId)
  })

  test('WB-03: duplicate deliveries (same Idempotency-Key) start the flow once and replay the first runId', async ({
    page,
    request,
  }) => {
    const dialog = await openWebhookDialog(page)
    page.once('dialog', (dialogEvent) => void dialogEvent.accept())
    await dialog.getByTestId('webhook-rotate').click()
    const path = await readRevealedPath(dialog)
    // 对话框把幂等键写进 curl 示例并说明重复投递保护
    await expect(dialog.getByTestId('webhook-curl')).toContainText('Idempotency-Key')
    await expect(dialog.getByTestId('webhook-guard-note')).toContainText('只起跑一次')

    const key = `e2e-delivery-${Date.now().toString(36)}`
    const first = await request.post(`${GATEWAY_BASE}${path}`, {
      headers: { 'idempotency-key': key },
      data: { input: 'webhook-e2e-idempotent' },
    })
    expect(first.status()).toBe(202)
    const firstBody = (await first.json()) as { data: { runId: string; replayed?: boolean } }
    expect(firstBody.data.replayed).toBeUndefined()
    ctx.runIds.push(firstBody.data.runId)

    // 发送方重试：同一个键 → 同一个 runId，没有起新运行
    const retry = await request.post(`${GATEWAY_BASE}${path}`, {
      headers: { 'Idempotency-Key': key },
      data: { input: 'webhook-e2e-idempotent' },
    })
    expect(retry.status()).toBe(202)
    expect(((await retry.json()) as { data: { runId: string; replayed?: boolean } }).data).toEqual({
      runId: firstBody.data.runId,
      replayed: true,
    })

    // 不同的投递各起各的
    const other = await request.post(`${GATEWAY_BASE}${path}`, {
      headers: { 'Idempotency-Key': `${key}-other` },
      data: { input: 'webhook-e2e-other' },
    })
    expect(other.status()).toBe(202)
    const otherBody = (await other.json()) as { data: { runId: string } }
    expect(otherBody.data.runId).not.toBe(firstBody.data.runId)
    ctx.runIds.push(otherBody.data.runId)

    // 重试没有起新运行：带这份输入的 run 只有一条
    const list = await request.get(`/api/runs?flowId=${flowId}&limit=50`)
    const rows = ((await list.json()) as { data: Array<{ runId: string; inputPreview: unknown }> })
      .data
    const delivered = rows.filter((r) =>
      JSON.stringify(r.inputPreview).includes('webhook-e2e-idempotent'),
    )
    expect(delivered.map((r) => r.runId)).toEqual([firstBody.data.runId])
  })
  test('WB-04: ?dialog=webhook 深链直接打开 Webhook 对话框（挑刺客户第 5 轮 P3-7：两个对话框同一次 portal 改造，此前只钉了定时那半边）', async ({
    page,
  }) => {
    await page.goto(`/workflows/${flowId}/canvas?dialog=webhook`)
    const dialog = page.getByRole('dialog', { name: 'Webhook 触发' })
    await expect(dialog).toBeVisible({ timeout: 60_000 })
    // 对话框 portal 到 body：留在顶栏按钮组里会被裁成一条（第 3 轮）——它要有真实高度
    const box = await dialog.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.height).toBeGreaterThan(120)
    // Esc 关得掉（深链只在挂载那一刻生效）
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })
})
