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
})
