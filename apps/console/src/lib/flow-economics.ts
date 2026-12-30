/**
 * flow-economics.ts —— 案例账本的浏览器侧（案例盈利轮 R5）。
 *
 * 口径在网关单源（apps/gateway/src/repositories/flow-economics.repo.ts）：成品 =
 * completed 的运行；成品率 = 成品 ÷ 已结束运行；总花销 = 已结束运行的账单之和
 * （失败照算）；单位成品成本 = 总花销 ÷ 成品数。这里只做边界归一与「如实说出
 * 来」：
 *   - 还没有已结束的运行 → 不显示成品率（不把「还没跑」说成 0%）；
 *   - 没有成品 → 不显示单位成本（不是 $0/份）；
 *   - 有未计价的运行 → 单位成本带「≥」（它是下限，不是成本）。
 * 两个读面（流程卡片面 / 展开区的案例账本）共用这里的文案函数。
 */
import { formatUsdPrecise } from '@/lib/usage-summary'

export interface FlowEconomics {
  settled: number
  active: number
  completed: number
  yieldRate: number | null
  cost: number
  costPerDeliverable: number | null
  wastedCost: number
  wastedShare: number
  avgDurationMs: number | null
  unpricedRuns: number
  priced: boolean
}

/** 成品率低于这个比例时按警示色显示（一半以上的运行没交付）。 */
export const LOW_YIELD = 0.5

function int(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : null
}

function ratio(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** 边界归一：网关 economics 对象 → FlowEconomics；不是对象或缺 settled → null。 */
export function normalizeFlowEconomics(raw: unknown): FlowEconomics | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const settled = int(r.settled)
  if (settled === null) return null
  const count = (v: unknown): number => int(v) ?? 0
  const money = (v: unknown): number | null => {
    const n = ratio(v)
    return n != null && n >= 0 ? n : null
  }
  return {
    settled,
    active: count(r.active),
    completed: count(r.completed),
    yieldRate: ratio(r.yieldRate),
    cost: money(r.cost) ?? 0,
    costPerDeliverable: money(r.costPerDeliverable),
    wastedCost: money(r.wastedCost) ?? 0,
    wastedShare: ratio(r.wastedShare) ?? 0,
    avgDurationMs: money(r.avgDurationMs),
    unpricedRuns: count(r.unpricedRuns),
    priced: typeof r.priced === 'boolean' ? r.priced : true,
  }
}

/** 成品率的整数百分数；没有已结束运行为 null。 */
export function yieldPercent(e: Pick<FlowEconomics, 'settled' | 'yieldRate'>): number | null {
  if (e.settled === 0 || e.yieldRate == null) return null
  return Math.round(e.yieldRate * 100)
}

/** 浪费占花销的整数百分数。 */
export function wastedPercent(e: Pick<FlowEconomics, 'wastedShare'>): number {
  return Math.round(e.wastedShare * 100)
}

/** 金额的「人读」写法（卡片 / 账本标题行）：正好 0 → `$0`；不足一分 → `<$0.01`；其余四位小数 / 两位。
 *  精确值永远在 title 里，排序与计算用原数。 */
export function usdHuman(value: number): string {
  if (value === 0) return '$0'
  if (value < 0.005) return '<$0.01'
  return formatUsdPrecise(value)
}

/** 单位成品成本的金额串（未计价时带 ≥）；没有成品为 null。
 *  未计价且已知部分不足一分 → null（2026-12-31 产品经理走查第 2 轮 P3-4：`≥$0.0000`
 *  读了等于没读——卡片改说「成本未计价」）。 */
export function unitCostLabel(
  e: Pick<FlowEconomics, 'costPerDeliverable' | 'priced'>,
): string | null {
  if (e.costPerDeliverable == null) return null
  if (!e.priced && e.costPerDeliverable < 0.005) return null
  const text = usdHuman(e.costPerDeliverable)
  return e.priced ? text : `≥${text}`
}
