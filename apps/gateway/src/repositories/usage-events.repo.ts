/**
 * usage-events.repo.ts — `usage_events` 表的只读聚合面。
 *
 * usage_events：账单真相源（workflow run 终态写一条；写侧在 usage-events.ts
 * 服务。表里另有已移除路径 —— chat / dispatch_task —— 留下的历史行，照样
 * 计入总量）。本层只做 SQL 聚合（totals / byDay / byFlow），不复算价格 ——
 * token 求和兼容 contracts 与 workflow 两种 usage 命名，cost 为 NUMERIC
 * 出参转 float8，unpricedTokens 单列「单价未知」的 token（priced=false，
 * 价格表更新后可回算重定价）—— 「不造假」原则的读侧表达。flow 名字
 * LEFT JOIN 取（无外键，删掉的 flow 置 null，不丢账）。
 *
 * 「按 Agent」聚合 2026-11-30 下线：agent_id 只有已移除的对话路径写过，
 * 工作流 run 记账不带 agent（节点级记账落地后再回来）。
 */
import { runQuery } from '@dagents/db'

/**
 * Token-sum SQL fragment over the `usage` jsonb — tolerates both usage shapes
 * (`inputTokens`/`prompt_tokens` for input, `outputTokens`/`completion_tokens`
 * for output). Values are written by our own `recordUsageEvent` writer, so
 * they are always JSON numbers.
 */
const TOKENS_SQL = `(
  COALESCE((u.usage->>'inputTokens')::numeric, 0) +
  COALESCE((u.usage->>'prompt_tokens')::numeric, 0) +
  COALESCE((u.usage->>'outputTokens')::numeric, 0) +
  COALESCE((u.usage->>'completion_tokens')::numeric, 0)
)`

/**
 * 「一个 run 的账单」聚合片段（runs 列表 / 站外 run 事件共用，别名固定：
 * 外层表 `r`，片段别名 `bill`）。产出三列：cost（USD，各执行段相加）/
 * tokens（输入 + 输出，不含缓存）/ priced（全部记账行都已计价）。没有
 * 记账行的 run 三列都是 NULL——null 与「未计价」是两件事，读侧别混。
 */
export const RUN_BILL_LATERAL_SQL = `LEFT JOIN LATERAL (
  SELECT CASE WHEN COUNT(*) = 0 THEN NULL
              ELSE COALESCE(SUM(u.cost), 0) END::float8 AS cost,
         CASE WHEN COUNT(*) = 0 THEN NULL
              ELSE COALESCE(SUM(COALESCE((u.usage->>'inputTokens')::numeric, 0)
                               + COALESCE((u.usage->>'outputTokens')::numeric, 0)), 0) END::float8 AS tokens,
         BOOL_AND(u.priced) AS priced
    FROM usage_events u
   WHERE u.run_id = r.id
) bill ON true`

/** 1. Totals: cost / events / tokens（priced 与 unpriced 分列）。 */
export async function getUsageTotals(days: number): Promise<{
  cost: number
  tokens: number
  unpricedTokens: number
  events: number
}[]> {
  const { records } = await runQuery<{
    cost: number
    tokens: number
    unpricedTokens: number
    events: number
  }>(
    `SELECT
       COALESCE(SUM(u.cost), 0)::float8 AS cost,
       COALESCE(SUM(CASE WHEN u.priced THEN ${TOKENS_SQL} ELSE 0 END), 0)::float8 AS tokens,
       COALESCE(SUM(CASE WHEN NOT u.priced THEN ${TOKENS_SQL} ELSE 0 END), 0)::float8 AS "unpricedTokens",
       COUNT(*)::int AS events
     FROM usage_events u
     WHERE u.created_at >= NOW() - ($1::int * INTERVAL '1 day')`,
    [days],
  )
  return records
}

/** 2. By day（账单页条形图；按会话时区取日界）。 */
export async function getUsageByDay(days: number): Promise<Array<{ date: string; cost: number; tokens: number }>> {
  const { records } = await runQuery<{ date: string; cost: number; tokens: number }>(
    `SELECT
       to_char(u.created_at, 'YYYY-MM-DD') AS date,
       COALESCE(SUM(u.cost), 0)::float8 AS cost,
       COALESCE(SUM(${TOKENS_SQL}), 0)::float8 AS tokens
     FROM usage_events u
     WHERE u.created_at >= NOW() - ($1::int * INTERVAL '1 day')
     GROUP BY 1
     ORDER BY 1 ASC`,
    [days],
  )
  return records
}

/** 3. By flow（usage_events.flow_id 是 TEXT，flows.id 是 UUID —— 转文本对齐）。 */
export async function getUsageByFlow(days: number): Promise<Array<{
  flowId: string
  flowName: string | null
  cost: number
  tokens: number
  /** 记账条数与最近一次用量时间（挑刺客户第 2 轮：已删流程的账单此前只剩一个名字都没有的行）。 */
  events: number
  lastUsedAt: string | null
}>> {
  const { records } = await runQuery<{
    flowId: string
    flowName: string | null
    cost: number
    tokens: number
    events: number
    lastUsedAt: string | null
  }>(
    `SELECT
       u.flow_id AS "flowId",
       f.name AS "flowName",
       COALESCE(SUM(u.cost), 0)::float8 AS cost,
       COALESCE(SUM(${TOKENS_SQL}), 0)::float8 AS tokens,
       COUNT(*)::int AS events,
       MAX(u.created_at) AS "lastUsedAt"
     FROM usage_events u
     LEFT JOIN flows f ON f.id::text = u.flow_id
     WHERE u.created_at >= NOW() - ($1::int * INTERVAL '1 day')
       AND u.flow_id IS NOT NULL
     GROUP BY u.flow_id, f.name
     ORDER BY cost DESC`,
    [days],
  )
  return records
}

/**
 * 4. 两个窗口各花了多少（全局花费刹车，lib/run-budget.ts）：`dayStart` 起 =
 *    今日已花，`monthStart` 起 = 本月已花。窗口起点由调用方按网关本地日历
 *    算好传进来（不靠会话时区取日界）。未计价的行 cost 为 NULL、不计入
 *    合计——所以另给 `unpricedEvents`：> 0 说明已花是下限。
 */
export async function getUsageCostInWindows(
  dayStart: Date,
  monthStart: Date,
): Promise<{ todayUsd: number; monthUsd: number; unpricedEvents: number }> {
  const { records } = await runQuery<{
    todayUsd: number
    monthUsd: number
    unpricedEvents: number
  }>(
    `SELECT
       COALESCE(SUM(u.cost) FILTER (WHERE u.created_at >= $1), 0)::float8 AS "todayUsd",
       COALESCE(SUM(u.cost), 0)::float8 AS "monthUsd",
       COUNT(*) FILTER (WHERE NOT u.priced)::int AS "unpricedEvents"
     FROM usage_events u
     WHERE u.created_at >= $2`,
    [dayStart, monthStart],
  )
  return records[0] ?? { todayUsd: 0, monthUsd: 0, unpricedEvents: 0 }
}
