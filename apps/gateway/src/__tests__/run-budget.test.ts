/**
 * run-budget —— 全局花费刹车（2026-12-26 产品走查）。
 *
 * 钉住四件事：
 *   ① 窗口按网关本地日历（今日零点 / 本月 1 日零点），终点即恢复时刻；
 *   ② 判定：已花 ≥ 上限即超、日历日优先、上限 0 恒超、留空永不超；
 *   ③ 账单读数（真库 dagents_gw_test）：窗口起点之前的行不计、未计价的行
 *      不计入金额但计入 unpricedEvents；
 *   ④ 上限落库往返与形状校验（坏值当「不限」）。
 *
 * 共享测试库里有别的用例在并行写 usage_events，所以金额断言一律用
 * 「插入前后的差值」而不是绝对值；上限只写很大的值（永不超限），免得
 * 这边的全局行把别的用例的运行拦成 402。也因为这个全局行，路由用例与
 * 仓储用例放在同一个文件里串行跑——两个文件各写各的会互相读到对方的上限。
 * 运行门 402 的用例在 budget-gate.test.ts（读数用替身，不碰这一行）。
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { app } from '../app.js'
import {
  budgetWindowEnd,
  budgetWindowStart,
  describeExceededWindow,
  findExceededWindow,
  getBudgetStatus,
  parseBudgetLimits,
  readBudgetLimits,
  saveBudgetLimits,
  type BudgetLimits,
} from '../lib/run-budget.js'
import { getUsageCostInWindows } from '../repositories/usage-events.repo.js'
import { deleteSetting, SETTING_KEYS } from '../repositories/app-settings.repo.js'

const RUN_ID = randomUUID()
/** 窗口外那一行的金额：大到「若被误计入」一眼可见。 */
const OLD_ROW_COST = 1_000_000_000

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  await deleteSetting(SETTING_KEYS.budget)
})

afterEach(async () => {
  await deleteSetting(SETTING_KEYS.budget)
})

afterAll(async () => {
  await runQuery(`DELETE FROM usage_events WHERE run_id = $1::uuid`, [RUN_ID]).catch(() => {})
  await deleteSetting(SETTING_KEYS.budget)
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

async function insertUsage(cost: number | null, priced: boolean, createdAt?: Date): Promise<void> {
  await runQuery(
    `INSERT INTO usage_events (id, source, run_id, usage, cost, priced, created_at)
     VALUES ($1::uuid, 'workflow_run', $2::uuid, '{"inputTokens":10,"outputTokens":5}'::jsonb,
             $3, $4, COALESCE($5, NOW()))`,
    [randomUUID(), RUN_ID, cost, priced, createdAt ?? null],
  )
}

describe('窗口按网关本地日历', () => {
  const now = new Date(2026, 11, 26, 15, 42, 5) // 2026-12-26 本地时间

  it('今日窗口 = 当天零点到明天零点', () => {
    expect(budgetWindowStart(now, 'day').getTime()).toBe(new Date(2026, 11, 26).getTime())
    expect(budgetWindowEnd(now, 'day').getTime()).toBe(new Date(2026, 11, 27).getTime())
  })

  it('本月窗口 = 当月 1 日零点到下月 1 日零点', () => {
    expect(budgetWindowStart(now, 'month').getTime()).toBe(new Date(2026, 11, 1).getTime())
    expect(budgetWindowEnd(now, 'month').getTime()).toBe(new Date(2027, 0, 1).getTime())
  })
})

describe('判定（findExceededWindow）', () => {
  const now = new Date(2026, 11, 26, 15, 42, 5)

  it('已花达到上限即超（≥，不是 >）', () => {
    const hit = findExceededWindow(
      { dailyUsd: 5, monthlyUsd: null },
      { todayUsd: 5, monthUsd: 30 },
      now,
    )
    expect(hit?.window).toBe('day')
    expect(hit?.limitUsd).toBe(5)
    expect(hit?.spentUsd).toBe(5)
    expect(hit?.resetsAt).toBe(new Date(2026, 11, 27).toISOString())
  })

  it('两个窗口都超时报日历日——先撞到的是更近的那道线，恢复也更早', () => {
    const hit = findExceededWindow(
      { dailyUsd: 5, monthlyUsd: 50 },
      { todayUsd: 6, monthUsd: 60 },
      now,
    )
    expect(hit?.window).toBe('day')
  })

  it('只有月超了 → 报月，恢复时刻是下月 1 日零点', () => {
    const hit = findExceededWindow(
      { dailyUsd: null, monthlyUsd: 50 },
      { todayUsd: 3, monthUsd: 50.5 },
      now,
    )
    expect(hit?.window).toBe('month')
    expect(hit?.spentUsd).toBe(50.5)
    expect(hit?.resetsAt).toBe(new Date(2027, 0, 1).toISOString())
  })

  it('留空 = 不限：一分钱不设限，花多少都不超', () => {
    expect(
      findExceededWindow(
        { dailyUsd: null, monthlyUsd: null },
        { todayUsd: 1e9, monthUsd: 1e9 },
        now,
      ),
    ).toBeNull()
  })

  it('上限 0 是真实上限：已花 0 也超（「一分钱不花」是用户可能真想要的设置）', () => {
    const hit = findExceededWindow(
      { dailyUsd: 0, monthlyUsd: null },
      { todayUsd: 0, monthUsd: 0 },
      now,
    )
    expect(hit?.window).toBe('day')
    expect(hit?.limitUsd).toBe(0)
  })

  it('没超 → null', () => {
    expect(
      findExceededWindow({ dailyUsd: 10, monthlyUsd: 100 }, { todayUsd: 9.99, monthUsd: 99 }, now),
    ).toBeNull()
  })
})

describe('说明文字', () => {
  it('说清窗口、上限、已花、何时恢复、在途不受影响', () => {
    const text = describeExceededWindow({
      window: 'day',
      limitUsd: 5,
      spentUsd: 5.32,
      resetsAt: new Date(2026, 11, 27).toISOString(),
    })
    expect(text).toContain('今日花费上限')
    expect(text).toContain('上限 $5.00')
    expect(text).toContain('已花 $5.32')
    expect(text).toContain('自动恢复')
    expect(text).toContain('在途的运行不受影响')
    expect(text).toContain('设置 → 用量与成本')
    expect(
      describeExceededWindow({
        window: 'month',
        limitUsd: 50,
        spentUsd: 60,
        resetsAt: new Date(2027, 0, 1).toISOString(),
      }),
    ).toContain('本月花费上限')
  })
})

describe('上限的形状校验与落库往返', () => {
  it('坏值当「不限」，不让一行脏数据锁死全部运行', () => {
    expect(parseBudgetLimits({ dailyUsd: 3, monthlyUsd: 12.5 })).toEqual({
      dailyUsd: 3,
      monthlyUsd: 12.5,
    })
    expect(parseBudgetLimits({ dailyUsd: -1, monthlyUsd: 'many' })).toEqual({
      dailyUsd: null,
      monthlyUsd: null,
    })
    expect(parseBudgetLimits({ dailyUsd: NaN, monthlyUsd: 2_000_000 })).toEqual({
      dailyUsd: null,
      monthlyUsd: null,
    })
    expect(parseBudgetLimits(null)).toEqual({ dailyUsd: null, monthlyUsd: null })
    expect(parseBudgetLimits({ dailyUsd: 0, monthlyUsd: null })).toEqual({
      dailyUsd: 0,
      monthlyUsd: null,
    })
  })

  it('没设置过 → 两项都是不限', async () => {
    expect(await readBudgetLimits()).toEqual({ dailyUsd: null, monthlyUsd: null })
  })

  it('保存后读回一致；保存时同样过形状校验', async () => {
    const saved = await saveBudgetLimits({ dailyUsd: 7.25, monthlyUsd: -3 } as BudgetLimits)
    expect(saved).toEqual({ dailyUsd: 7.25, monthlyUsd: null })
    expect(await readBudgetLimits()).toEqual({ dailyUsd: 7.25, monthlyUsd: null })
  })
})

describe('账单读数（真库）', () => {
  it('今日 / 本月已花只计窗口内、已计价的行；未计价的行计入 unpricedEvents', async () => {
    const now = new Date()
    const dayStart = budgetWindowStart(now, 'day')
    const monthStart = budgetWindowStart(now, 'month')
    const before = await getUsageCostInWindows(dayStart, monthStart)

    await insertUsage(1.5, true)
    await insertUsage(null, false)
    await insertUsage(OLD_ROW_COST, true, new Date(Date.now() - 40 * 24 * 3_600_000))

    const after = await getUsageCostInWindows(dayStart, monthStart)
    // 两个浮点合计相减（库里别的用例也在写账单）：1.5 可能差一个 ulp——留百万分之一美元的容差
    const EPS = 1e-6
    expect(after.todayUsd - before.todayUsd).toBeGreaterThanOrEqual(1.5 - EPS)
    expect(after.todayUsd - before.todayUsd).toBeLessThan(OLD_ROW_COST)
    expect(after.monthUsd - before.monthUsd).toBeGreaterThanOrEqual(1.5 - EPS)
    expect(after.monthUsd - before.monthUsd).toBeLessThan(OLD_ROW_COST)
    expect(after.unpricedEvents - before.unpricedEvents).toBeGreaterThanOrEqual(1)
  })

  it('getBudgetStatus：没设上限时不查账单、不超限；恢复时刻是两个窗口的终点', async () => {
    const now = new Date()
    const status = await getBudgetStatus(now)
    expect(status.limits).toEqual({ dailyUsd: null, monthlyUsd: null })
    expect(status.exceeded).toBeNull()
    expect(status.resetsAt.day).toBe(budgetWindowEnd(now, 'day').toISOString())
    expect(status.resetsAt.month).toBe(budgetWindowEnd(now, 'month').toISOString())
  })

  it('getBudgetStatus：设了（很大的）上限 → 回真实已花与未计价条数，不超限', async () => {
    await insertUsage(0.25, true)
    await saveBudgetLimits({ dailyUsd: 1_000_000, monthlyUsd: 1_000_000 })

    const status = await getBudgetStatus(undefined, { alwaysQuery: true })
    expect(status.limits).toEqual({ dailyUsd: 1_000_000, monthlyUsd: 1_000_000 })
    expect(status.exceeded).toBeNull()
    expect(status.todayUsd).toBeGreaterThanOrEqual(0.25)
    expect(status.monthUsd).toBeGreaterThanOrEqual(status.todayUsd)
    expect(typeof status.unpricedEvents).toBe('number')
  })
})

describe('路由 GET/PUT /api/v1/budget', () => {
  const put = (body: unknown): Promise<Response> =>
    Promise.resolve(
      app.request('/api/v1/budget', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  const get = (): Promise<Response> => Promise.resolve(app.request('/api/v1/budget'))

  it('GET：上限、今日 / 本月已花、恢复时刻；没设上限也回账单读数', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const body = (await res.json()) as { success: boolean; data: Record<string, unknown> }
    expect(body.success).toBe(true)
    expect(body.data.limits).toEqual({ dailyUsd: null, monthlyUsd: null })
    expect(body.data.exceeded).toBeNull()
    expect(typeof body.data.todayUsd).toBe('number')
    expect(typeof body.data.monthUsd).toBe('number')
    expect(typeof body.data.unpricedEvents).toBe('number')
    expect(Number.isNaN(Date.parse((body.data.resetsAt as { day: string }).day))).toBe(false)
  })

  it('PUT 非法值 → 400（负数 / 非数字 / 超上限），库里的上限不变', async () => {
    for (const bad of [{ dailyUsd: -1 }, { monthlyUsd: 'many' }, { dailyUsd: 2_000_000 }]) {
      const res = await put(bad)
      expect(res.status).toBe(400)
    }
    expect(await readBudgetLimits()).toEqual({ dailyUsd: null, monthlyUsd: null })
  })

  it('PUT：省略的项保持原值；0 照存；null = 不限', async () => {
    // 上限取很大的值：这张行是全局的，别的用例正在同一个库里起跑
    const res = await put({ dailyUsd: 12345.5 })
    expect(res.status).toBe(200)
    expect(await readBudgetLimits()).toEqual({ dailyUsd: 12345.5, monthlyUsd: null })

    const res2 = await put({ monthlyUsd: 0 })
    expect(res2.status).toBe(200)
    const saved = (await res2.json()) as { data: { limits: BudgetLimits } }
    expect(saved.data.limits).toEqual({ dailyUsd: 12345.5, monthlyUsd: 0 })

    const cleared = await put({ dailyUsd: null, monthlyUsd: null })
    expect(cleared.status).toBe(200)
    expect(await readBudgetLimits()).toEqual({ dailyUsd: null, monthlyUsd: null })
  })
})
