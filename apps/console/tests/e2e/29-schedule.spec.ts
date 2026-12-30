import { test, expect, type Page } from '@playwright/test'
import { createSeedContext, seedFlow, type SeedContext } from './helpers/seed'
import { directReplyNode, linearFlow } from './helpers/flow-builder'

/**
 * 画布「定时」对话框 e2e（2026-11 后台工作流：流程级 cron 调度）。
 *
 *   SC-01  非法 cron → 内联校验错误（提交禁用）；合法 cron → 未来 5 次预览
 *   SC-02  新建 → 入清单且「下次运行」在未来 → 停用清空游标 → 删除移除
 *   SC-03  交付策略（案例盈利轮 R4）：两个开关的缺省值 → 进网关行 → 清单行标签 →
 *          编辑回填与改写（catch_up / overlap 真库往返）
 *   SC-04  校验报错是人话不是库原文（挑刺客户第 3 轮）：坏时区 / 字段越界 → 内联
 *          中文人话（无 CronPattern / Original error）；API 的 code + reason + params
 *   SC-05  「上次没起来」在两个日常面上可见（挑刺客户第 3 轮）：首页卡片异常标签 →
 *          深链直接打开「定时」对话框；运行页水位链接；对话框行如实标注
 *   SC-06  手机视口下两个触发对话框可用（挂在 body 上，不被顶栏按钮组的裁切 /
 *          渐隐盖掉，文案折行）—— 第 3 轮复核时发现此前在 ≤768px 根本打不开
 *
 * 流程用 start → directReply（零外部依赖）。cron 取「10 小时后的整点」——
 * 游标离现在足够远，用例期间不会被调度器的 30s tick 真的点着。
 * 「下次运行」在 UI 上是格式化时刻，未来性经网关清单接口（nextRunAt）断言。
 */

let ctx!: SeedContext
let flowId!: string
const SCHEDULE_NAME = `e2e-定时-${Date.now().toString(36)}`

interface ScheduleRow {
  id: string
  name: string
  enabled: boolean
  nextRunAt: string | null
  catchUp?: string
  overlap?: string
}

/** 10 小时后的整点（每天）：下一次触发至少在 9 小时之外。 */
function cronTenHoursOut(): string {
  const hour = (new Date().getHours() + 10) % 24
  return `0 ${hour} * * *`
}

/** 打开画布 → 点顶栏「定时」→ 等对话框（dev 模式画布路由首访冷编译，放宽）。 */
async function openScheduleDialog(page: Page) {
  await page.goto(`/workflows/${flowId}/canvas`)
  const button = page.getByTestId('canvas-schedule-btn')
  await expect(button).toBeVisible({ timeout: 60_000 })
  await button.click()
  const dialog = page.getByRole('dialog', { name: '定时触发' })
  await expect(dialog).toBeVisible({ timeout: 15_000 })
  return dialog
}

test.describe('画布「定时」对话框（SC）', () => {
  test.beforeAll(async ({ request }) => {
    ctx = await createSeedContext()
    flowId = await seedFlow(ctx, request, {
      name: `e2e-schedule-flow-${Date.now().toString(36)}`,
      flowData: linearFlow([directReplyNode('reply', { text: 'SCHEDULE-REPLY' })]),
    })
  })

  test.afterAll(async () => {
    // flow_schedules 对 flows 是 ON DELETE CASCADE —— 删流程即清调度
    await ctx?.dispose()
  })

  test('SC-01: an invalid cron shows the inline validation error; a valid one previews the next 5 runs', async ({
    page,
  }) => {
    const dialog = await openScheduleDialog(page)
    // 该流程尚无调度 → 新建表单自动摊开；空表达式不算错（只有提示）
    const preview = dialog.getByTestId('cron-preview')
    await expect(dialog.getByTestId('schedule-form')).toBeVisible()
    await expect(preview).toContainText('即时预览')
    await expect(preview).toHaveAttribute('data-state', 'idle')

    const cron = dialog.getByLabel('cron 表达式')
    await cron.fill('every tuesday')
    await expect(preview).toHaveAttribute('data-state', 'invalid', { timeout: 10_000 })
    await expect(preview.getByRole('alert')).not.toHaveText(/^\s*$/)
    await expect(cron).toHaveAttribute('aria-invalid', 'true')
    await expect(dialog.getByRole('button', { name: '创建' })).toBeDisabled()

    await cron.fill(cronTenHoursOut())
    await expect(preview).toHaveAttribute('data-state', 'valid', { timeout: 10_000 })
    await expect(dialog.getByTestId('cron-preview-list').locator('li')).toHaveCount(5)
    await expect(preview.getByRole('alert')).toHaveCount(0)
    await expect(dialog.getByRole('button', { name: '创建' })).toBeEnabled()
  })

  test('SC-02: create → listed with a future next run → toggle off clears it → delete removes it', async ({
    page,
    request,
  }) => {
    const dialog = await openScheduleDialog(page)
    const cron = cronTenHoursOut()
    await dialog.getByLabel('名称').fill(SCHEDULE_NAME)
    await dialog.getByLabel('cron 表达式').fill(cron)
    await expect(dialog.getByTestId('cron-preview')).toHaveAttribute('data-state', 'valid', {
      timeout: 10_000,
    })
    await dialog.getByLabel('运行输入').fill('每日简报')
    await dialog.getByRole('button', { name: '创建' }).click()

    // 入清单：启用中、带下次运行、从未触发
    const item = dialog.locator('.sched-item').filter({ hasText: SCHEDULE_NAME })
    await expect(item).toBeVisible({ timeout: 15_000 })
    await expect(item).toHaveAttribute('data-enabled', 'true')
    await expect(item.locator('.sched-cron')).toHaveText(cron)
    const next = item.getByTestId('sched-next')
    await expect(next).not.toHaveText('已停用')
    await expect(next).not.toHaveText('—')
    await expect(item.getByTestId('sched-last')).toHaveText('从未触发')

    const listSchedules = async (): Promise<ScheduleRow[]> => {
      const res = await request.get(`/api/workflows/${flowId}/schedules`)
      return ((await res.json()) as { data?: { schedules?: ScheduleRow[] } }).data?.schedules ?? []
    }
    const created = (await listSchedules()).find((s) => s.name === SCHEDULE_NAME)
    expect(created?.enabled).toBe(true)
    expect(new Date(created?.nextRunAt ?? 0).getTime()).toBeGreaterThan(Date.now())

    // 工具栏指示点：该流程有启用中的调度
    await expect(
      page.getByTestId('canvas-schedule-btn').locator('.canvas-trigger-dot'),
    ).toHaveCount(1, {
      timeout: 10_000,
    })

    // 停用：游标清空（UI「已停用」+ 网关 nextRunAt = null）
    // 开关的原生 checkbox 是视觉隐藏的（0×0）—— 点它的 label（含可见的 track）来拨动
    await item.locator('label.sched-switch').click()
    await expect(next).toHaveText('已停用', { timeout: 15_000 })
    await expect(item).toHaveAttribute('data-enabled', 'false')
    expect((await listSchedules()).find((s) => s.id === created?.id)?.nextRunAt).toBeNull()

    // 删除（原生 confirm → accept）
    page.once('dialog', (dialogEvent) => void dialogEvent.accept())
    await item.getByRole('button', { name: '删除' }).click()
    await expect(item).toHaveCount(0, { timeout: 15_000 })
    await expect(dialog.getByText('还没有定时配置。')).toBeVisible()
    expect((await listSchedules()).some((s) => s.id === created?.id)).toBe(false)
    await expect(
      page.getByTestId('canvas-schedule-btn').locator('.canvas-trigger-dot'),
    ).toHaveCount(0, {
      timeout: 10_000,
    })
  })

  test('SC-03: delivery policies (catch-up / overlap) round-trip through the gateway and show as row tags', async ({
    page,
    request,
  }) => {
    const dialog = await openScheduleDialog(page)
    await expect(dialog.getByTestId('schedule-form')).toBeVisible()
    // 缺省 = 网关缺省：不补跑、上一轮没跑完就跳过本次
    const catchUp = dialog.getByTestId('sched-catch-up')
    const overlapSkip = dialog.getByTestId('sched-overlap-skip')
    await expect(catchUp).not.toBeChecked()
    await expect(overlapSkip).toBeChecked()

    const listSchedules = async (): Promise<ScheduleRow[]> => {
      const res = await request.get(`/api/workflows/${flowId}/schedules`)
      return ((await res.json()) as { data?: { schedules?: ScheduleRow[] } }).data?.schedules ?? []
    }
    const row = async (): Promise<ScheduleRow | undefined> =>
      (await listSchedules()).find((s) => s.name === SCHEDULE_NAME)

    // 开关的原生 checkbox 视觉隐藏（0×0）—— 点它的 label 来拨动
    const switchLabel = (testId: string) =>
      dialog.locator('label.sched-form-switch', { has: page.getByTestId(testId) })

    await dialog.getByLabel('名称').fill(SCHEDULE_NAME)
    await dialog.getByLabel('cron 表达式').fill(cronTenHoursOut())
    await expect(dialog.getByTestId('cron-preview')).toHaveAttribute('data-state', 'valid', {
      timeout: 10_000,
    })
    await switchLabel('sched-catch-up').click()
    await dialog.getByRole('button', { name: '创建' }).click()

    const item = dialog.locator('.sched-item').filter({ hasText: SCHEDULE_NAME })
    await expect(item).toBeVisible({ timeout: 15_000 })
    await expect(item.getByTestId('sched-tag-catch-up')).toHaveText('错过补跑')
    await expect(item.getByTestId('sched-tag-overlap')).toHaveCount(0)
    expect(await row()).toMatchObject({ catchUp: 'run_once', overlap: 'skip' })

    // 编辑：回填现值 → 关掉补跑、允许并行 → 两条都随 PATCH 落库，标签跟着变
    await item.getByRole('button', { name: '编辑' }).click()
    await expect(catchUp).toBeChecked()
    await expect(overlapSkip).toBeChecked()
    await switchLabel('sched-catch-up').click()
    await switchLabel('sched-overlap-skip').click()
    await dialog.getByRole('button', { name: '保存' }).click()
    await expect(item.getByTestId('sched-tag-overlap')).toHaveText('允许并行', {
      timeout: 15_000,
    })
    await expect(item.getByTestId('sched-tag-catch-up')).toHaveCount(0)
    expect(await row()).toMatchObject({ catchUp: 'skip', overlap: 'allow' })

    page.once('dialog', (dialogEvent) => void dialogEvent.accept())
    await item.getByRole('button', { name: '删除' }).click()
    await expect(item).toHaveCount(0, { timeout: 15_000 })
    expect((await listSchedules()).some((s) => s.name === SCHEDULE_NAME)).toBe(false)
  })

  test('SC-04: validation errors are human sentences (not croner raw text); API carries code + reason + params', async ({
    page,
    request,
  }) => {
    // API：坏时区 → code invalid_timezone（不再标成「cron 表达式非法」）；字段越界 → invalid_cron + reason
    const badTz = (await (
      await request.post('/api/schedules/preview', {
        data: { cron: '0 9 * * *', timezone: 'Mars/Olympus' },
      })
    ).json()) as { data: Record<string, unknown> }
    expect(badTz.data.code).toBe('invalid_timezone')
    expect(badTz.data.params).toEqual({ timezone: 'Mars/Olympus' })
    expect(String(badTz.data.error)).toContain('Asia/Shanghai')
    const badField = (await (
      await request.post('/api/schedules/preview', {
        data: { cron: '61 * * * *', timezone: '' },
      })
    ).json()) as { data: Record<string, unknown> }
    expect(badField.data).toMatchObject({
      valid: false,
      code: 'invalid_cron',
      reason: 'field_range',
    })
    expect(badField.data.params).toEqual({ field: 'minute' })
    const createBadTz = await request.post(`/api/workflows/${flowId}/schedules`, {
      data: { cron: '0 9 * * *', timezone: 'Mars/Olympus' },
    })
    expect(createBadTz.status()).toBe(400)
    const rejected = (await createBadTz.json()) as { code?: string; error?: string }
    expect(rejected.code).toBe('invalid_timezone')
    expect(rejected.error).toContain('时区')

    // UI：坏时区 → 一句怎么办的中文人话；库的英文原文只进悬停（title），不当正文
    const dialog = await openScheduleDialog(page)
    await expect(dialog.getByTestId('schedule-form')).toBeVisible()
    const preview = dialog.getByTestId('cron-preview')
    const alert = preview.getByRole('alert')
    await dialog.getByLabel('时区').fill('Mars/Olympus')
    await dialog.getByLabel('cron 表达式').fill('0 9 * * *')
    await expect(preview).toHaveAttribute('data-state', 'invalid', { timeout: 10_000 })
    await expect(alert).toContainText('时区名不认识')
    await expect(alert).toContainText('Asia/Shanghai')
    await expect(alert).not.toContainText('CronPattern')
    await expect(alert).not.toContainText('Original error')
    await expect(dialog.getByRole('button', { name: '创建' })).toBeDisabled()

    // 字段越界：点名哪个字段、允许范围
    await dialog.getByLabel('时区').fill('')
    await dialog.getByLabel('cron 表达式').fill('* 25 * * *')
    await expect(alert).toContainText('小时字段超出范围（允许 0–23）', { timeout: 10_000 })
    await expect(alert).toHaveAttribute('title', /CronPattern/)

    // 段数不对：说清现在是几段
    await dialog.getByLabel('cron 表达式').fill('every tuesday')
    await expect(alert).toContainText('正好 5 段', { timeout: 10_000 })
    await expect(alert).toContainText('现在是 2 段')
  })

  test('SC-05: a schedule that did not start is visible on the home card (deep link) and on the runs page', async ({
    page,
    request,
  }) => {
    // 建一条调度，再直接写行模拟一次被预算拒绝的 tick（调度器的 last_status 回写）
    const created = (await (
      await request.post(`/api/workflows/${flowId}/schedules`, {
        data: { cron: cronTenHoursOut(), name: `${SCHEDULE_NAME}-budget` },
      })
    ).json()) as { data?: { schedule?: ScheduleRow } }
    const scheduleId = created.data?.schedule?.id
    expect(scheduleId).toBeTruthy()
    await ctx.db.runQuery(
      `UPDATE flow_schedules SET last_status = 'skipped_budget', last_error = $2, last_run_at = now()
       WHERE id = $1::uuid`,
      [scheduleId, '已达今日花费上限（上限 $0.00，已花 $0.00）——新的运行暂停起跑'],
    )
    try {
      // 首页卡片：异常标签（与「下次」各说各的），点它深链到画布并直接打开「定时」对话框
      await page.goto('/')
      const card = page.locator(`.flow-card[data-flow-id="${flowId}"]`)
      const issue = card.getByTestId('flow-card-schedule-issue')
      await expect(issue).toBeVisible({ timeout: 30_000 })
      await expect(issue).toHaveText(/上次没起来 · 花费已达上限/)
      await expect(issue).toHaveAttribute('title', /花费上限/)
      await issue.click()
      await expect(page).toHaveURL(new RegExp(`/workflows/${flowId}/canvas\\?dialog=schedule$`))
      const dialog = page.getByRole('dialog', { name: '定时触发' })
      await expect(dialog).toBeVisible({ timeout: 30_000 })
      const item = dialog.locator('.sched-item').filter({ hasText: `${SCHEDULE_NAME}-budget` })
      await expect(item.getByTestId('sched-last')).toContainText('预算已超，未起跑')
      await expect(item).toContainText('花费已达上限，新的运行暂停起跑')

      // 运行页：水位区一条「N 条定时上次没起来」，点它回首页（调度在流程卡片上管）
      await page.goto('/runs')
      const watermark = page.getByTestId('runs-schedule-issues')
      await expect(watermark).toBeVisible({ timeout: 30_000 })
      await expect(watermark).toHaveText(/\d+ 条定时上次没起来/)
      await watermark.click()
      await expect(page).toHaveURL(/\/$/)
    } finally {
      await ctx.db.runQuery(`DELETE FROM flow_schedules WHERE id = $1::uuid`, [scheduleId])
    }
  })

  test('SC-06: both trigger dialogs are usable on a phone viewport (mounted outside the header strip)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const dialog = await openScheduleDialog(page)
    await expect(dialog.getByText('还没有定时配置。')).toBeVisible()
    // 整个对话框落在视口内、有真实高度（此前被顶栏按钮组的 overflow + mask 裁成标题下的一条）
    const box = (await dialog.boundingBox())!
    expect(box.y).toBeGreaterThan(40)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    expect(box.height).toBeGreaterThan(200)
    // 说明文案折行（不继承顶栏按钮的 nowrap）
    expect(await dialog.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('normal')
    await dialog.getByRole('button', { name: '关闭' }).first().click()
    await expect(dialog).toHaveCount(0)

    await page.getByTestId('canvas-webhook-btn').click()
    const wh = page.getByRole('dialog', { name: 'Webhook 触发' })
    await expect(wh).toBeVisible()
    const whBox = (await wh.boundingBox())!
    expect(whBox.y).toBeGreaterThan(40)
    expect(whBox.x + whBox.width).toBeLessThanOrEqual(390)
    expect(whBox.height).toBeGreaterThan(300)
    expect(await wh.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('normal')
    // 未配置态：说明 + 请求体映射两段都在对话框宽度内（不横向溢出）
    const hint = wh.getByText('请求体若是含字符串 input 字段的 JSON 对象')
    const hintBox = (await hint.boundingBox())!
    expect(hintBox.x + hintBox.width).toBeLessThanOrEqual(whBox.x + whBox.width)
    expect(hintBox.height).toBeGreaterThan(20) // 折成了多行
  })
})
