/**
 * flow-economics.repo.ts —— 案例账本（案例盈利轮 R5）：按流程聚合「成品率 /
 * 总花销 / 单位成品成本 / 浪费」。
 *
 * docs/case-profit.md 的三个可测量的量里，前两个此前只能导出 /runs 行手算。
 * 口径在这里**单源**，卡片面（POST /runs/summary 批量）与流程分析
 * （GET /workflows/:id/analytics）都从这里取——同一把尺子量两处：
 *
 *   - **范围**：该流程的正式运行。试运行（source='trial'）本就不进历史与账单，
 *     排除。
 *   - **成品** = `status = 'completed'` 的 run（partial_success / stopped / failed /
 *     budget_exceeded 都不算交付）。**成品率** = 成品 ÷ **已结束**运行——九态里
 *     去掉 pending / running / awaiting_input 三个在途态：在途的还没输，不计分母。
 *     按运行行计：失败后续跑完成算「1 份成品 / 2 次运行」，即「这次交付要人搭手」。
 *   - **总花销** = 已结束运行的账单（usage_events，AD-3 成本唯一真相源）之和——
 *     失败的 run 照样烧钱，照算。**浪费** = 其中非成品运行的花销。
 *     **单位成品成本** = 总花销 ÷ 成品数；没有成品 = null（不是 0，也不是 ∞）。
 *   - **未计价** = 有用量记录但 priced=false 的 run 数（R2 之前的运行、或模型
 *     不在价格表且厂商未上报金额）。此时总花销是**下限**——读侧必须说出来，
 *     不能把一个偏小的数当成成本。
 */
import { runQuery } from '@dagents/db'
import { RUN_BILL_LATERAL_SQL } from './usage-events.repo.js'

/** 在途三态：还没输的运行不进成品率分母与花销。 */
const ACTIVE_STATUSES = `('pending', 'running', 'awaiting_input')`

export interface FlowEconomics {
  /** 已结束的运行数（成品率的分母）。 */
  settled: number
  /** 在途运行数（pending / running / awaiting_input）——不计入任何比率。 */
  active: number
  /** 成品数 = completed 的运行。 */
  completed: number
  /** 成品率（0–1）；没有已结束运行为 null。 */
  yieldRate: number | null
  /** 已结束运行的总花销（USD）。 */
  cost: number
  /** 单位成品成本 = 总花销 ÷ 成品数；没有成品为 null。 */
  costPerDeliverable: number | null
  /** 非成品运行的花销——烧了钱但没交付。 */
  wastedCost: number
  /** 浪费占总花销的比例（0–1）；总花销为 0 时是 0。 */
  wastedShare: number
  /** 成品的平均耗时（ms）；没有成品为 null。 */
  avgDurationMs: number | null
  /** 有用量但未计价的运行数。 */
  unpricedRuns: number
  /** 总花销是否完整（没有未计价的运行）。false 时 cost / costPerDeliverable 是下限。 */
  priced: boolean
}

interface EconomicsRow {
  flow_id: string
  settled: number | string
  active: number | string
  completed: number | string
  cost: number | string | null
  wasted_cost: number | string | null
  unpriced_runs: number | string
  avg_duration_ms: number | string | null
}

/**
 * 一条 SQL 量完（只读聚合，零新表）。账单列来自 RUN_BILL_LATERAL_SQL——与
 * /runs 行的 cost / priced 同一个表达式，账本与逐行账单逐项可对。
 */
export const FLOW_ECONOMICS_SQL = `SELECT r.pipeline_id AS flow_id,
       count(*) FILTER (WHERE r.status NOT IN ${ACTIVE_STATUSES})::int AS settled,
       count(*) FILTER (WHERE r.status IN ${ACTIVE_STATUSES})::int AS active,
       count(*) FILTER (WHERE r.status = 'completed')::int AS completed,
       COALESCE(sum(bill.cost) FILTER (WHERE r.status NOT IN ${ACTIVE_STATUSES}), 0)::float8 AS cost,
       COALESCE(sum(bill.cost) FILTER (WHERE r.status <> 'completed' AND r.status NOT IN ${ACTIVE_STATUSES}), 0)::float8 AS wasted_cost,
       count(*) FILTER (WHERE NOT COALESCE(bill.priced, true))::int AS unpriced_runs,
       avg(r.duration_ms) FILTER (WHERE r.status = 'completed')::float8 AS avg_duration_ms
  FROM runs r
  ${RUN_BILL_LATERAL_SQL}
 WHERE r.pipeline_id = ANY($1::text[])
   AND r.source IS DISTINCT FROM 'trial'
 GROUP BY r.pipeline_id`

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6
}

function num(v: number | string | null | undefined): number {
  return v == null ? 0 : Number(v)
}

/** 没有任何运行的流程（或读侧缺失）的空账本——所有比率为 null / 0。 */
export function emptyFlowEconomics(): FlowEconomics {
  return {
    settled: 0,
    active: 0,
    completed: 0,
    yieldRate: null,
    cost: 0,
    costPerDeliverable: null,
    wastedCost: 0,
    wastedShare: 0,
    avgDurationMs: null,
    unpricedRuns: 0,
    priced: true,
  }
}

/** 聚合行 → 账本（纯函数；比率与舍入只在这里发生）。 */
export function deriveFlowEconomics(row: Omit<EconomicsRow, 'flow_id'>): FlowEconomics {
  const settled = num(row.settled)
  const completed = num(row.completed)
  const cost = round6(num(row.cost))
  const wastedCost = round6(num(row.wasted_cost))
  const avg = num(row.avg_duration_ms)
  const unpricedRuns = num(row.unpriced_runs)
  return {
    settled,
    active: num(row.active),
    completed,
    yieldRate: settled > 0 ? completed / settled : null,
    cost,
    costPerDeliverable: completed > 0 ? round6(cost / completed) : null,
    wastedCost,
    wastedShare: cost > 0 ? wastedCost / cost : 0,
    avgDurationMs: row.avg_duration_ms == null ? null : Math.round(avg),
    unpricedRuns,
    priced: unpricedRuns === 0,
  }
}

/**
 * 批量取账本（≤200 个流程一次查询）。返回 Map——没有运行的流程不在里面
 * （调用方按需补 emptyFlowEconomics）。
 */
export async function getFlowEconomics(
  flowIds: readonly string[],
): Promise<Map<string, FlowEconomics>> {
  if (flowIds.length === 0) return new Map()
  const { records } = await runQuery<EconomicsRow>(FLOW_ECONOMICS_SQL, [[...flowIds]])
  return new Map(records.map((r) => [r.flow_id, deriveFlowEconomics(r)]))
}
