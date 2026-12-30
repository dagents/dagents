/**
 * budget.ts — 全局花费上限的数据层（设置 → 用量与成本，2026-12-26 产品走查）。
 *
 * 与 gateway `GET/PUT /api/v1/budget` 对齐的 typed model + 薄 fetch（新代码
 * 一律走 lib/api.ts 的 apiFetch）+ **纯**展示变换（输入框与上限互转、进度
 * 百分比、恢复时刻的人话）——纯函数不碰网络 / React，vitest 直接单测。
 *
 * 口径与网关 lib/run-budget.ts 一致，界面文案原样转述：只拦新的起跑（含续跑
 * 与应答），在途的运行照常跑完；窗口按网关本地日历，到点自动恢复；未计价
 * 的用量不计入（有这种行时已花是下限）。
 */
import { apiFetch } from '@/lib/api'
import { formatUsdPrecise } from '@/lib/usage-summary'

export type BudgetWindow = 'day' | 'month'

export interface BudgetLimits {
  /** 日历日上限（USD）；null = 不限。 */
  dailyUsd: number | null
  /** 日历月上限（USD）；null = 不限。 */
  monthlyUsd: number | null
}

/** 超限的那个窗口。 */
export interface ExceededWindow {
  window: BudgetWindow
  limitUsd: number
  spentUsd: number
  /** 窗口何时重置（ISO）——到点自动恢复。 */
  resetsAt: string
}

/** `GET /api/v1/budget` 的 data 形状。 */
export interface BudgetStatus {
  limits: BudgetLimits
  todayUsd: number
  monthUsd: number
  exceeded: ExceededWindow | null
  /** 本月窗口内未计价的记账条数：> 0 说明已花是下限。 */
  unpricedEvents: number
  resetsAt: { day: string; month: string }
}

export interface SaveBudgetInput {
  /** 省略的项保持原值；null = 不限。 */
  dailyUsd?: number | null
  monthlyUsd?: number | null
}

export async function fetchBudget(): Promise<BudgetStatus> {
  return apiFetch<BudgetStatus>('/api/budget', undefined, 'budget')
}

export async function saveBudgetLimits(
  input: SaveBudgetInput,
): Promise<{ limits: BudgetLimits; status: BudgetStatus }> {
  return apiFetch<{ limits: BudgetLimits; status: BudgetStatus }>(
    '/api/budget',
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    'save budget',
  )
}

// ─── 纯展示变换（单测钉住） ──────────────────────────────────────────────

/** 输入框里的上限上限值——与网关 BUDGET_USD_MAX 一致，超出在这里就报错。 */
export const BUDGET_USD_MAX = 1_000_000

/**
 * 输入框文本 → 上限。空串 = 不限（null）；合法的非负数字原样返回（0 照收：
 * 「一分钱不花」是用户可能真想要的设置）；其余（负数 / 非数字 / 超上限）→
 * 'invalid'，由界面给行内报错，不发请求。
 */
export function parseLimitInput(raw: string): number | null | 'invalid' {
  const text = raw.trim()
  if (!text) return null
  const value = Number(text)
  if (!Number.isFinite(value) || value < 0 || value > BUDGET_USD_MAX) return 'invalid'
  return value
}

/** 上限 → 输入框初值：不限给空串；数字去掉浮点噪音（5 → "5"，不是 "5.00"）。 */
export function limitInputValue(limit: number | null): string {
  return limit == null ? '' : String(limit)
}

/**
 * 已花的展示：账单页同款的精确口径（百美元以下四位小数——单次运行常常是
 * 几美分），但零就是 $0.00，不写成 $0.0000。
 */
export function formatSpend(value: number): string {
  return value === 0 ? '$0.00' : formatUsdPrecise(value)
}

/**
 * 上限的展示：用户填 5 就显示 $5、填 12.5 就显示 $12.5（至多两位小数）——
 * 上限是人填的整数居多，别用账单那套四位小数把它显示成 $5.0000。
 */
export function formatLimit(limit: number): string {
  return `$${Number(limit.toFixed(2))}`
}

/** 进度条的宽度百分比（0–100，封顶）；没设上限 → null（界面不画进度）。 */
export function budgetPct(limit: number | null, spent: number): number | null {
  if (limit == null) return null
  if (limit === 0) return spent > 0 ? 100 : 0
  return Math.min(100, Math.round((spent / limit) * 100))
}
/** `resetsAtMessage` 的产物：`key` 是自然键，渲染处 `t(key, params)`。 */
export interface ResetsAtMessage {
  key: string
  params: Record<string, string>
}

/**
 * 窗口终点的两套说法：设了上限是「恢复」，没设只是「重新计数」——同一个时刻，
 * 对用户是两件事。词表在这里按字面列出（词典卫生按字面找消费面）。
 */
const RESETS_KEYS = {
  resume: {
    imminent: '即将恢复',
    today: '{time} 恢复',
    later: '{date} {time} 恢复',
  },
  recount: {
    imminent: '即将重新计数',
    today: '{time} 重新计数',
    later: '{date} {time} 重新计数',
  },
} as const

export type ResetsVerb = keyof typeof RESETS_KEYS

/**
 * 窗口终点的人话：今天之内只说时刻；就是这一分钟说「即将」；更晚带上日期。
 * 时刻按浏览器本地时间显示。
 */
export function resetsAtMessage(
  iso: string,
  now: Date = new Date(),
  verb: ResetsVerb = 'resume',
): ResetsAtMessage {
  const keys = RESETS_KEYS[verb]
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return { key: keys.imminent, params: {} }
  const pad = (n: number): string => String(n).padStart(2, '0')
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`
  if (at.getTime() - now.getTime() < 60_000) return { key: keys.imminent, params: {} }
  const sameDay =
    at.getFullYear() === now.getFullYear() &&
    at.getMonth() === now.getMonth() &&
    at.getDate() === now.getDate()
  if (sameDay) return { key: keys.today, params: { time } }
  return {
    key: keys.later,
    params: { date: `${pad(at.getMonth() + 1)}-${pad(at.getDate())}`, time },
  }
}
