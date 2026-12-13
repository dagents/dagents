/**
 * 跨 Flow 运行历史（PRD F5，docs/prd-workflow-first.md）。
 *
 * `GET /api/v1/runs?limit&offset&status&source&flowId` —— Workflow-First IA 的运行历史页
 * 数据源：runs 表按时间倒序，LEFT JOIN flows 取名字；失败原因摘要列从
 * run_node_spans 聚合（首个 failed 节点的 error 截断 160 字）。chat_id
 * 非空 → 触发源 chat，否则 canvas/API（`source` 列是真相源，chat_id 派生
 * 退位为混跑窗口兜底；2026-11 起含 schedule / webhook 两个无人值守来源）。
 *
 * `GET /api/v1/runs/stats` —— 运行中 / 待输入的水位（全局运行页角标）。
 */
import { Hono } from 'hono'
import { createLogger } from '@dagents/shared'
import {
  countRunActivity,
  listRunsHistory,
  summarizeRunsByFlow,
  type RunHistoryRow,
} from '../repositories/runs.repo.js'
import { ok, fail, UUID_RE } from '../lib/http.js'
import { getFlowEconomics } from '../repositories/flow-economics.repo.js'

const log = createLogger({ svc: 'gateway:runs' })

/**
 * 运行状态九态（与 @dagents/db RunStatus 同词表）。`?status=` 逗号分隔可传多个
 * （运行页的状态分组），不在词表里的值静默丢弃——此前写死的四值白名单会把
 * partial_success / budget_exceeded / stopped / awaiting_input 静默过滤掉。
 */
const RUN_STATUSES = new Set([
  'pending',
  'running',
  'awaiting_input',
  'completed',
  'partial_success',
  'budget_exceeded',
  'failed',
  'stopped',
  'cancelled', // 存量词（写新读旧）
])

/** 触发来源词表：canvas（手动）/ chat（历史）/ trial / resume / answer / schedule / webhook。 */
const RUN_SOURCES = new Set(['canvas', 'chat', 'trial', 'resume', 'answer', 'schedule', 'webhook'])

const MAX_OFFSET = 100_000

export const runsRoutes = new Hono()

/**
 * 输入预览提取：runs.input 是 JSONB —— 运行请求体常见形态
 * `{"input":"..."}`，直接透传对象会让消费端（FlowRunsPanel 等）显示
 * '—'。字符串 / `{input: string}` 都解出文本并截断；其余（null/复杂
 * 对象）返回 null。
 */
function extractInputPreview(input: unknown): string | null {
  if (typeof input === 'string') return input.slice(0, 80) || null
  if (input && typeof input === 'object') {
    const inner = (input as { input?: unknown }).input
    if (typeof inner === 'string' && inner.length > 0) return inner.slice(0, 80)
  }
  return null
}

/**
 * 运行输入全文（2026-09-08 可操作终端 §4.2）：重跑（⬆ 语义）的预填数据源
 * —— inputPreview 只够列表展示（80 字）。保险丝 8k 字符：防病态大输入
 * 撑爆列表载荷；正常用户输入远低于此。
 */
function extractInputFull(input: unknown): string | null {
  const s =
    typeof input === 'string'
      ? input
      : input && typeof input === 'object'
        ? (input as { input?: unknown }).input
        : null
  return typeof s === 'string' && s.length > 0 ? s.slice(0, 8_000) : null
}

runsRoutes.get('/', async (c) => {
  const limitRaw = Number(c.req.query('limit') ?? 50)
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, Math.floor(limitRaw)), 200) : 50
  const offsetRaw = Number(c.req.query('offset') ?? 0)
  const offset = Number.isFinite(offsetRaw)
    ? Math.min(Math.max(0, Math.trunc(offsetRaw)), MAX_OFFSET)
    : 0
  const flowId = c.req.query('flowId')
  // 2026-10-07 R10：来源过滤——`?source=trial` 正向查试运行历史（走部分
  // 索引）；缺省排除试运行行（design-sharp §1.1 读面口径，FlowRunsPanel
  // 拉本端点零改动即隔离，AC-R10-3 第一隔离面）。2026-11 起新增 schedule /
  // webhook 两个无人值守来源；`?source=all` 不过滤（管理视图）。
  const sourceRaw = c.req.query('source')
  // `?status=running,awaiting_input`：逗号分隔的多状态过滤（2026-11 运行页分组）。
  const statuses = (c.req.query('status') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => RUN_STATUSES.has(s))

  try {
    const records: RunHistoryRow[] = await listRunsHistory({
      statuses: statuses.length > 0 ? statuses : undefined,
      flowId: flowId && UUID_RE.test(flowId) ? flowId : undefined,
      limit,
      offset,
      includeTrial: sourceRaw === 'all',
      source: sourceRaw && RUN_SOURCES.has(sourceRaw) ? sourceRaw : undefined,
    })

    // 信封保持 data = 数组（FlowRunsPanel 等既有消费方零改动）；分页信标
    // 放在信封的兄弟字段上。
    return c.json({
      success: true,
      data: records.map((r) => ({
        runId: r.id,
        flowId: r.flow_id,
        flowName: r.flow_name,
        status: r.status,
        // 2026-10-07 R10：source 列成为真相源，chat_id 派生退位为混跑窗口
        // 兜底（迁移 1720000106000 已一次性回填存量行）。
        source: r.source ?? (r.chat_id ? 'chat' : 'canvas'),
        startedAt: r.started_at,
        finishedAt: r.finished_at,
        durationMs: r.duration_ms,
        inputPreview: extractInputPreview(r.input),
        input: extractInputFull(r.input),
        error: r.first_error,
        directoryId: r.directory_id ?? null,
        createdAt: r.created_at,
        // 谱系（2026-10-04）：断点续跑/应答回流的母 run id——无 = 根运行。
        resumedFromRunId: r.resumed_from_run_id ?? null,
        // 中止/失败来源（R3 五值词表；运行页据此区分「用户取消」与「网关重启中断」）。
        stopReason: r.stop_reason ?? null,
        // 账单（案例盈利轮）：本 run 的成本 / 是否全部计价 / token 合计。
        // cost=null = 没有记账行（试运行 / 纯本地节点）；priced=false = 有
        // token 但单价未知（界面标「未计价」，不冒充 $0）。
        cost: r.cost ?? null,
        priced: r.priced ?? null,
        tokens: r.tokens ?? null,
      })),
      offset,
      // 返回条数等于 limit 时可能还有下一页（「加载更多」据此决定是否继续）。
      hasMore: records.length === limit,
    })
  } catch (err) {
    // err.message 可能携带连接串/表名等内部细节 —— 日志留全文，回包只给类别（2026-09-17 评审修复）
    log.error('runs list query failed', { error: err instanceof Error ? err.message : String(err) })
    return fail(c, 500, '运行历史查询失败')
  }
})

/**
 * GET /stats —— 全局运行页侧栏角标的水位：进行中 / 待输入的 run 数
 * （排除试运行，口径同正式历史）。轮询 + WS 通配帧触发刷新。
 */
runsRoutes.get('/stats', async (c) => {
  try {
    return ok(c, await countRunActivity())
  } catch (err) {
    log.error('runs stats query failed', {
      error: err instanceof Error ? err.message : String(err),
    })
    return fail(c, 500, '运行统计查询失败')
  }
})

/**
 * POST /summary — 批量每-flow 运行摘要（PRD FR-04 / 决议 D5）。
 *
 * 列表页 35 张卡片逐卡 `?flowId=` 懒加载是 N+1；徽章数据（最近一次状态 /
 * 次数 / 最近时间）应该一次请求拉齐。DISTINCT ON 单查询取每流最新一条
 * run，次数用子查询聚合。body: `{ flowIds: string[] }`（≤200 个）。
 * 每行另带 `economics`（案例账本：成品率 / 单位成品成本；没有运行的流程不带）。
 */
runsRoutes.post('/summary', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const rawIds = (body as { flowIds?: unknown })?.flowIds
  if (!Array.isArray(rawIds) || rawIds.length === 0) {
    return fail(c, 400, 'flowIds must be a non-empty array')
  }
  const flowIds = [
    ...new Set(rawIds.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v))),
  ].slice(0, 200)
  if (flowIds.length === 0) return ok(c, { summaries: [] })

  try {
    const records = await summarizeRunsByFlow(flowIds)
    // 案例账本（案例盈利轮 R5）：卡片面一眼可见的成品率 / 单位成品成本。
    // 口径单源 flow-economics.repo（与 /workflows/:id/analytics 同一段 SQL）。
    const economics = await getFlowEconomics(flowIds)
    const byFlow = new Map(
      records.map((r) => [
        r.flow_id,
        {
          flowId: r.flow_id,
          latestStatus: r.latest_status,
          latestRunId: r.latest_run_id,
          latestRunAt: r.latest_at,
          runCount: Number(r.run_count),
          ...(economics.has(r.flow_id) ? { economics: economics.get(r.flow_id) } : {}),
        },
      ]),
    )
    return ok(c, {
      summaries: flowIds.map(
        (id) =>
          byFlow.get(id) ?? {
            flowId: id,
            latestStatus: null,
            latestRunId: null,
            latestRunAt: null,
            runCount: 0,
            ...(economics.has(id) ? { economics: economics.get(id) } : {}),
          },
      ),
    })
  } catch (err) {
    log.error('runs summary query failed', {
      error: err instanceof Error ? err.message : String(err),
    })
    return fail(c, 500, '运行摘要查询失败')
  }
})
