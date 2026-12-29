/**
 * budget 路由 —— 全局花费上限的读写（设置页 → 用量与成本，2026-12-26）。
 *
 * `GET /api/v1/budget` —— 上限、今日 / 本月已花、是否已超、何时恢复。没设上限
 * 也回读数：设置页要在表单旁边显示「今天已经花了多少」，用户才知道该填多少。
 * `PUT /api/v1/budget` —— `{ dailyUsd?, monthlyUsd? }`（USD）。省略的项保持
 * 原值；null = 不限；0 是真实上限（一律不起新的运行）。
 *
 * 判定与口径见 lib/run-budget.ts。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { createLogger } from '@dagents/shared'
import { fail, ok } from '../lib/http.js'
import { recordAudit } from '../audit.js'
import {
  BUDGET_USD_MAX,
  getBudgetStatus,
  readBudgetLimits,
  saveBudgetLimits,
} from '../lib/run-budget.js'

const log = createLogger({ svc: 'gateway:budget' })

export const budgetRoutes = new Hono()

const limit = z.number().min(0).max(BUDGET_USD_MAX).nullable().optional()
const budgetBody = z.object({ dailyUsd: limit, monthlyUsd: limit })

budgetRoutes.get('/', async (c) => {
  try {
    return ok(c, await getBudgetStatus(undefined, { alwaysQuery: true }))
  } catch (err) {
    log.error('budget status read failed', { error: String(err) })
    return fail(c, 500, '读取花费上限失败')
  }
})

budgetRoutes.put('/', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const parsed = budgetBody.safeParse(body)
  if (!parsed.success) {
    return fail(c, 400, `上限须是 0 到 ${BUDGET_USD_MAX} 之间的美元金额（留空 = 不限）`, {
      detail: parsed.error.message,
    })
  }
  try {
    const current = await readBudgetLimits()
    const limits = await saveBudgetLimits({
      dailyUsd: parsed.data.dailyUsd === undefined ? current.dailyUsd : parsed.data.dailyUsd,
      monthlyUsd:
        parsed.data.monthlyUsd === undefined ? current.monthlyUsd : parsed.data.monthlyUsd,
    })
    // 审计（挑刺客户第 4 轮）：花费上限是护栏，谁把它调没的要查得到
    await recordAudit(c, {
      action: 'app_settings.budget_update',
      target: { type: 'app_settings', id: 'budget' },
      detail: { before: current, after: limits },
    })
    return ok(c, { limits, status: await getBudgetStatus(undefined, { alwaysQuery: true }) })
  } catch (err) {
    log.error('budget limits save failed', { error: String(err) })
    return fail(c, 500, '保存花费上限失败')
  }
})
