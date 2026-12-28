/**
 * usage-summary.ts — 账单页数据层（方案 D / AD-3，Settings → 用量与成本）。
 *
 * 与 gateway `GET /api/v1/usage/summary` 对齐的 typed domain model +
 * thin fetch wrapper（throw on non-2xx，镜像 agents-catalog.ts 的模式）+
 * **纯** 展示变换（`formatUsd` / `formatTokens` / `dayBars`）—— 纯函数
 * 不碰网络 / React，vitest node 环境直接单测（matching
 * agents-catalog.test.ts）。数字一律来自 gateway 聚合，前端不再折算。
 */

/** 汇总口径下的总量（美元 / token / 未计价 token / 事件数）。 */
export interface UsageTotals {
  cost: number
  tokens: number
  /** 单价未知（priced=false）的 token —— 价格表补齐后可回算。 */
  unpricedTokens: number
  events: number
}

/** 按天一行（YYYY-MM-DD，会话时区）。 */
export interface UsageByDay {
  date: string
  cost: number
  tokens: number
}

/** 按 Flow 一行（flowName 为 null = flow 已删除）。 */
export interface UsageByFlow {
  flowId?: string
  flowName?: string | null
  cost: number
  tokens: number
  /** 记账条数与最近一次用量时间（旧网关不回这两个字段）。 */
  events?: number
  lastUsedAt?: string | null
}

/** 「按 Flow」表的展示行：活流程一行一个，已删除流程聚合成一行。 */
export interface UsageFlowRow {
  key: string
  name: string | null
  /** 聚合的已删除流程条数（0 = 活流程）。 */
  deletedCount: number
  cost: number
  tokens: number
  events: number
  lastUsedAt: string | null
}

/** 「按 Flow」表超过这么多行先折叠（挑刺客户第 2 轮：清理过运行记录的库上曾退化成 307 行「（已删除）」）。 */
export const USAGE_FLOW_ROWS_FOLD = 20

/**
 * 把网关的 byFlow 行整理成展示行（纯函数）：
 * - 已删除流程（flowName 为 null）的每一行都叫「（已删除）」，逐行渲染既认不出
 *   也没法追溯 —— 聚合成一行「已删除的 N 个流程」，成本 / token / 条数相加、
 *   取最近一次用量时间；
 * - 其余按成本降序（聚合行也参与排序，贵就排前面）。
 */
export function usageFlowRows(byFlow: UsageByFlow[]): UsageFlowRow[] {
  const rows: UsageFlowRow[] = []
  const deleted = { count: 0, cost: 0, tokens: 0, events: 0, lastUsedAt: null as string | null }
  for (const f of byFlow) {
    const lastUsedAt = f.lastUsedAt ?? null
    if (f.flowName) {
      rows.push({
        key: f.flowId ?? f.flowName,
        name: f.flowName,
        deletedCount: 0,
        cost: f.cost,
        tokens: f.tokens,
        events: f.events ?? 0,
        lastUsedAt,
      })
      continue
    }
    deleted.count += 1
    deleted.cost += f.cost
    deleted.tokens += f.tokens
    deleted.events += f.events ?? 0
    if (lastUsedAt && (!deleted.lastUsedAt || lastUsedAt > deleted.lastUsedAt)) {
      deleted.lastUsedAt = lastUsedAt
    }
  }
  if (deleted.count > 0) {
    rows.push({
      key: '__deleted__',
      name: null,
      deletedCount: deleted.count,
      cost: deleted.cost,
      tokens: deleted.tokens,
      events: deleted.events,
      lastUsedAt: deleted.lastUsedAt,
    })
  }
  return rows.sort((a, b) => b.cost - a.cost)
}

/** 用量时间的日期部分（ISO → YYYY-MM-DD）；没有时间给「—」。 */
export function formatUsageDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** `GET /api/v1/usage/summary` 的 data 形状。 */
export interface UsageSummary {
  totals: UsageTotals
  byDay: UsageByDay[]
  byFlow: UsageByFlow[]
}

interface Envelope<T> {
  success: boolean
  data?: T
  error?: string
}

/** Fetch the billing summary. Throws on non-2xx / non-success envelope. */
export async function fetchUsageSummary(days: number): Promise<UsageSummary> {
  const res = await fetch(`/api/usage/summary?days=${days}`, { cache: 'no-store' })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`usage summary failed (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`)
  }
  const body = (await res.json()) as Envelope<UsageSummary>
  if (!body.success || body.data === undefined) {
    throw new Error(`usage summary failed: ${body.error ?? 'unknown error'}`)
  }
  return body.data
}

// ─── 纯展示变换（unit-tested） ──────────────────────────────────────────

/**
 * Format a USD amount. `< $0.01` shows `$0.01`（账单页不显示 $0.00 的
 * 真实花费）；null/undefined/NaN → '—'.
 */
export function formatUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value > 0 && value < 0.005) return '<$0.01'
  return `$${value.toFixed(2)}`
}

/**
 * 单次 run 的成本（案例盈利轮）：账单页的两位小数对单次运行太粗（一次
 * LLM 调用常常是几美分）——百美元以下给四位小数，以上回落两位。
 */
export function formatUsdPrecise(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  return value >= 100 ? `$${value.toFixed(2)}` : `$${value.toFixed(4)}`
}

/**
 * Format a token count with k/M suffixes（12,340 → 「12.3k」）。0 → 「0」；
 * null/undefined → '—'.
 */
export function formatTokens(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value < 1000) return String(Math.round(value))
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k`
  return `${(value / 1_000_000).toFixed(1)}M`
}

/** One bar in the byDay chart（宽度按最大日成本归一）。 */
export interface DayBar {
  date: string
  /** Formatted USD cost of the day. */
  costLabel: string
  /** Bar width as a percentage of the window's max daily cost (0–100). */
  pct: number
}

/**
 * Turn byDay rows into bar-chart rows: width normalized to the max daily
 * cost in the window (max → 100%). Days with zero cost keep a hairline 0 so
 * the chart shows gaps honestly rather than fabricating data.
 */
export function dayBars(byDay: UsageByDay[]): DayBar[] {
  const max = byDay.reduce((m, d) => Math.max(m, d.cost), 0)
  return byDay.map((d) => ({
    date: d.date,
    costLabel: formatUsd(d.cost),
    pct: max > 0 ? Math.max(d.cost > 0 ? 1 : 0, Math.round((d.cost / max) * 100)) : 0,
  }))
}
