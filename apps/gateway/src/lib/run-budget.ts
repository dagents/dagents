/**
 * run-budget —— 全局花费刹车（2026-12-26 产品走查）。
 *
 * 无人值守的触发源（定时 / Webhook）会在没人看着的时候一遍遍起跑；流程本身
 * 没有总额上限，一次写错的 cron 或一个卡在循环里的流程能把账户刷爆。这里给
 * 整个网关一道总额闸：日历日 / 日历月各设一个美元上限，花到了就不再起新的运行。
 *
 * 口径（界面原样说给用户听）：
 *   - 只拦「新的起跑」——手动运行、续跑、应答、定时、Webhook 一视同仁；**在途的
 *     运行不杀**，跑完照常计费。试运行（fake LLM，零成本）豁免。
 *   - 已花 = usage_events.cost 自窗口起点起的合计（账单真相源，与账单页同一把
 *     尺子）。未计价的用量 cost 为空、不计入——有这种行时已花是下限。
 *   - 窗口按**网关进程的本地日历**（今日零点 / 本月 1 日零点），到点自动恢复。
 *   - 上限 0 是真实上限（一律不起跑），不是「不限」；不限 = 留空。
 *
 * 失败时放行（fail-open）：读上限或读账单出错只记日志——刹车是护栏，不该把
 * 一次数据库抖动放大成「所有运行都起不来」。
 */
import type { Context } from 'hono'
import { createLogger } from '@dagents/shared'
import { declareCounter } from './metrics.js'
import { fail } from './http.js'
import { getSetting, setSetting, SETTING_KEYS } from '../repositories/app-settings.repo.js'
import { getUsageCostInWindows } from '../repositories/usage-events.repo.js'

const log = createLogger({ svc: 'gateway:run-budget' })

export const BUDGET_REJECTED_TOTAL = declareCounter(
  'dagents_budget_rejected_total',
  'Run starts rejected with 402 because a spend budget was reached, by window',
  ['window'],
)

export type BudgetWindow = 'day' | 'month'

export interface BudgetLimits {
  /** 日历日上限（USD）；null = 不限。 */
  dailyUsd: number | null
  /** 日历月上限（USD）；null = 不限。 */
  monthlyUsd: number | null
}

/** 超限的那个窗口（日历日优先于日历月——先撞到的是更近的那道线）。 */
export interface ExceededWindow {
  window: BudgetWindow
  limitUsd: number
  spentUsd: number
  /** 窗口何时重置（ISO）——到点自动恢复。 */
  resetsAt: string
}

export interface BudgetStatus {
  limits: BudgetLimits
  todayUsd: number
  monthUsd: number
  /** null = 没超限，新的运行照常起跑。 */
  exceeded: ExceededWindow | null
  /** 本月窗口内未计价的记账条数：> 0 说明已花是下限。 */
  unpricedEvents: number
  resetsAt: { day: string; month: string }
}

/** 上限的合法范围（路由校验与落库前的兜底共用）。 */
export const BUDGET_USD_MAX = 1_000_000

const asLimit = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= BUDGET_USD_MAX
    ? value
    : null

/** 库里读出来的上限做一次形状校验：坏值当「不限」，不让一行脏数据锁死全部运行。 */
export function parseBudgetLimits(value: unknown): BudgetLimits {
  const raw = (value ?? {}) as Record<string, unknown>
  return { dailyUsd: asLimit(raw.dailyUsd), monthlyUsd: asLimit(raw.monthlyUsd) }
}

/** 窗口起点——网关本地日历的今日零点 / 本月 1 日零点。 */
export function budgetWindowStart(now: Date, window: BudgetWindow): Date {
  return window === 'day'
    ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
    : new Date(now.getFullYear(), now.getMonth(), 1)
}

/** 窗口终点（= 下一个窗口的起点）：到这一刻自动恢复。 */
export function budgetWindowEnd(now: Date, window: BudgetWindow): Date {
  return window === 'day'
    ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    : new Date(now.getFullYear(), now.getMonth() + 1, 1)
}

/**
 * 判定哪个窗口超限（纯函数）：已花 ≥ 上限即超。日历日优先。上限 0 恒超——
 * 「一分钱不花」是用户可能真想要的设置。
 */
export function findExceededWindow(
  limits: BudgetLimits,
  spent: { todayUsd: number; monthUsd: number },
  now: Date,
): ExceededWindow | null {
  if (limits.dailyUsd != null && spent.todayUsd >= limits.dailyUsd) {
    return {
      window: 'day',
      limitUsd: limits.dailyUsd,
      spentUsd: spent.todayUsd,
      resetsAt: budgetWindowEnd(now, 'day').toISOString(),
    }
  }
  if (limits.monthlyUsd != null && spent.monthUsd >= limits.monthlyUsd) {
    return {
      window: 'month',
      limitUsd: limits.monthlyUsd,
      spentUsd: spent.monthUsd,
      resetsAt: budgetWindowEnd(now, 'month').toISOString(),
    }
  }
  return null
}

export const NO_BUDGET_LIMITS: BudgetLimits = { dailyUsd: null, monthlyUsd: null }

export async function readBudgetLimits(): Promise<BudgetLimits> {
  try {
    const setting = await getSetting<BudgetLimits>(SETTING_KEYS.budget)
    return setting ? parseBudgetLimits(setting.value) : NO_BUDGET_LIMITS
  } catch (err) {
    log.warn('budget limits read failed — treating as unlimited', { error: String(err) })
    return NO_BUDGET_LIMITS
  }
}

async function readStatus(now: Date, opts: BudgetStatusOptions = {}): Promise<BudgetStatus> {
  const limits = await readBudgetLimits()
  if (!opts.alwaysQuery && limits.dailyUsd == null && limits.monthlyUsd == null) {
    // 没设上限就不查账单（本机模式的常态）：省掉每次起跑的一次聚合查询
    return {
      limits,
      todayUsd: 0,
      monthUsd: 0,
      exceeded: null,
      unpricedEvents: 0,
      resetsAt: {
        day: budgetWindowEnd(now, 'day').toISOString(),
        month: budgetWindowEnd(now, 'month').toISOString(),
      },
    }
  }
  let spent: { todayUsd: number; monthUsd: number; unpricedEvents: number }
  try {
    spent = await getUsageCostInWindows(
      budgetWindowStart(now, 'day'),
      budgetWindowStart(now, 'month'),
    )
  } catch (err) {
    log.warn('budget spend read failed — allowing starts (fail-open)', { error: String(err) })
    spent = { todayUsd: 0, monthUsd: 0, unpricedEvents: 0 }
  }
  return {
    limits,
    todayUsd: spent.todayUsd,
    monthUsd: spent.monthUsd,
    exceeded: findExceededWindow(limits, spent, now),
    unpricedEvents: spent.unpricedEvents,
    resetsAt: {
      day: budgetWindowEnd(now, 'day').toISOString(),
      month: budgetWindowEnd(now, 'month').toISOString(),
    },
  }
}

export interface BudgetStatusOptions {
  /** 没设上限也查账单（设置页要显示「今日 / 本月已花」）。 */
  alwaysQuery?: boolean
}

type StatusReader = (now: Date, opts?: BudgetStatusOptions) => Promise<BudgetStatus>
let statusReader: StatusReader = readStatus

/**
 * 当前预算状态（设置页读数与运行门判定同一个来源）。`now` 只为测试与调度
 * 语义的确定性而暴露。
 */
export async function getBudgetStatus(
  now: Date = new Date(),
  opts: BudgetStatusOptions = {},
): Promise<BudgetStatus> {
  return statusReader(now, opts)
}

/** 测试替身：换掉读数来源，免得为了测 402 去改共享测试库里的全局上限。 */
export function setBudgetStatusReaderForTest(reader: StatusReader | null): void {
  statusReader = reader ?? readStatus
}

/** 保存上限（设置页）：两项都写，传 null = 不限。 */
export async function saveBudgetLimits(limits: BudgetLimits): Promise<BudgetLimits> {
  const next = parseBudgetLimits(limits)
  await setSetting(SETTING_KEYS.budget, next, null)
  return next
}

const pad = (n: number): string => String(n).padStart(2, '0')
const usd = (value: number): string => `$${value.toFixed(2)}`
const WINDOW_LABEL: Record<BudgetWindow, string> = { day: '今日', month: '本月' }

/**
 * 402 的说明文字：哪个窗口、上限多少、已花多少、何时恢复、在途不受影响、
 * 去哪儿改。这段话会出现在控制台的每一处起跑报错、定时清单的上次结果和
 * 站外事件里——写全，别让用户猜。
 */
export function describeExceededWindow(exceeded: ExceededWindow): string {
  const at = new Date(exceeded.resetsAt)
  const local = `${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
  return `已达${WINDOW_LABEL[exceeded.window]}花费上限（上限 ${usd(exceeded.limitUsd)}，已花 ${usd(exceeded.spentUsd)}）——新的运行暂停起跑，到 ${local} 自动恢复；在途的运行不受影响。上限在「设置 → 用量与成本」里调整`
}

/**
 * 运行门的预算一档：超限返回 402 响应，没超返回 null（调用方接着走）。
 * 信封带机器可读的 `code: 'budget_exceeded'`——Webhook 调用方与控制台据此
 * 分流，不用解析中文文案。
 */
export async function budgetGateRejection(c: Context, now?: Date): Promise<Response | null> {
  const status = await getBudgetStatus(now)
  if (!status.exceeded) return null
  BUDGET_REJECTED_TOTAL.inc(1, { window: status.exceeded.window })
  log.info('run start rejected: spend budget reached', {
    window: status.exceeded.window,
    limitUsd: status.exceeded.limitUsd,
    spentUsd: status.exceeded.spentUsd,
  })
  return fail(c, 402, describeExceededWindow(status.exceeded), {
    code: 'budget_exceeded',
    budget: status.exceeded,
  })
}
