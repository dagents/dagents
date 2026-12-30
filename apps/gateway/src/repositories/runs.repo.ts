/**
 * runs.repo.ts — `runs` + `run_node_spans` 两张表的数据访问层。
 *
 * runs：执行轨迹主档（一次工作流运行一行；pipeline_id 指向 flow）。
 * chat_id / agent_daemon_calls / path 是历史列（聊天面与 daemon 派遣模型
 * 已移除，存量行不迁移，读侧容忍）。run_node_spans：逐节点执行 span
 * （画布旁观 / 结果面板 / 终端视图的数据源；span-writer.ts 是它的增量写侧
 * 服务，本层提供批量补写与读路径）。
 */
import { runQuery, type NodeSpanStatus } from '@dagents/db'
import { RUN_BILL_LATERAL_SQL } from './usage-events.repo.js'

/**
 * 终态词表（R3 九态里已收尾的六种；pending / running / awaiting_input 不是）。
 * 保留清理（retention.ts）与用户删除运行记录（routes/runs.ts）共用——
 * 「哪些 run 可以删」只在这里定义一次。
 */
export const TERMINAL_RUN_STATUSES = [
  'completed',
  'failed',
  'cancelled',
  'partial_success',
  'budget_exceeded',
  'stopped',
] as const

export interface NodeSpanRow {
  node_id: string
  node_label: string | null
  node_type: string | null
  /** per-node 执行实例序号（R8，design-recover §1.3 标注列——不参与键）。 */
  ordinal: number
  status: string
  started_at: Date | string | null
  finished_at: Date | string | null
  duration_ms: number | null
  tokens: unknown
  cost: string | number | null
  error: string | null
  trace_id: string | null
  input: unknown
  output: unknown
}

/**
 * Map the executor's IExecutedNode.status or a persisted run_node_spans.status
 * onto the NodeSpanStatus domain used by the scheduler proxy. Kept consistent
 * with the scheduler's own status map.
 */
export function toNodeSpanStatus(raw: string): NodeSpanStatus {
  switch (raw) {
    case 'success':
    case 'done':
    case 'completed':
      return 'done'
    case 'fail':
    case 'failed':
    case 'error':
      return 'failed'
    case 'running':
    case 'INPROGRESS':
      return 'running'
    case 'cancel':
    case 'cancelled':
    case 'paused':
      return 'paused'
    // 2026-10-07 可恢复性地基（随写方批次改齐，design-recover §1.3）：
    // cached = 种子命中跳过执行的节点终态（引擎 cached 钩子回放）；
    // stopped = boot sweep 对悬空 running span 的收敛。DB CHECK 词表由
    // 1720000106200 一次放宽到位（三方共同前置）。
    case 'cached':
      return 'cached'
    case 'stopped':
      return 'stopped'
    // 2026-10-07 工程决策 9d（design-sharp §2.4）：声明型超限拒绝的节点
    // 终态——可重试黄警档（run 走 partial_success），与 failed 视觉区分。
    case 'rejected':
      return 'rejected'
    case 'STOPPED':
      return 'paused'
    default:
      return 'unknown'
  }
}

/** 画布旁观读路径：一个 run 的全部节点 span（按开始时间升序）。 */
export async function getRunNodeSpans(runId: string): Promise<NodeSpanRow[]> {
  const { records } = await runQuery<NodeSpanRow>(
    `SELECT node_id, node_label, node_type, ordinal, status, started_at, finished_at, duration_ms, tokens, cost, error, trace_id, input, output
       FROM run_node_spans
       WHERE run_id = $1
       ORDER BY COALESCE(started_at, created_at) ASC`,
    [runId],
  )
  return records
}

/** runs 行的状态/耗时（旁观端终态判断；无行 → null，端侧回退启发式）。
 *  2026-09-19 P0：附带 directory_id —— node-spans 响应的目录锚数据源。
 *  2026-10-07 R10：附带 source —— 结果面板「⚡ 试运行」标记条数据源。
 *  2026-10-07 R3（design-recover §3.5(c)）：附带 stop_reason —— console
 *  判「已中断（可恢复）」vs「已停止」的中止来源（interrupted/user）。 */
export async function getRunStatusAndDuration(
  runId: string,
): Promise<
  | {
      status: string
      duration_ms: number | null
      directory_id: string | null
      source: string | null
      stop_reason: string | null
      /** 谱系锚（R2.3 双口径）：非空 = resume/暖缓存 run——node-spans 端点
       *  据此计算谱系继承累计 token（前驱 usage_events SUM）。 */
      resumed_from_run_id: string | null
    }
  | null
> {
  const { records } = await runQuery<{
    status: string
    duration_ms: number | null
    directory_id: string | null
    source: string | null
    stop_reason: string | null
    resumed_from_run_id: string | null
  }>(
    `SELECT status, duration_ms, directory_id, source, stop_reason, resumed_from_run_id
       FROM runs WHERE id = $1`,
    [runId],
  )
  return records[0] ?? null
}

/** run 级失败原因（node-spans 响应的 runError 数据源）：执行器整体失败
 *  （如拓扑成环、启动即挂）不产生任何节点 span，错误只落在 checkpoint
 *  快照的 failedAt —— 不带出来的话，零 span 失败在前端无从解释。 */
export async function getRunError(runId: string): Promise<string | null> {
  const { records } = await runQuery<{ error: string | null }>(
    `SELECT snapshot->'failedAt'->>'error' AS error FROM run_checkpoints WHERE run_id = $1`,
    [runId],
  )
  return records[0]?.error ?? null
}

export interface RunHistoryRow {
  id: string
  flow_id: string | null
  flow_name: string | null
  status: string
  started_at: Date | null
  finished_at: Date | null
  duration_ms: number | null
  input: unknown
  chat_id: string | null
  created_at: Date
  first_error: string | null
  /** 2026-09-19 P0 数据链：运行的项目目录锚（终端入口数据源）。 */
  directory_id: string | null
  /** 2026-10-04 谱系：本 run 从哪个 run 断点续跑/应答回流而来（无 = 根运行）。 */
  resumed_from_run_id: string | null
  /** 2026-10-07 R10：触发来源（canvas/chat/trial/resume/answer；NULL = 迁移前旧行）。 */
  source: string | null
  /** 2026-10-07 R3（design-recover §3.3）：中止/失败来源（stopped/failed 行）。 */
  stop_reason: string | null
  /** 本 run 的账单汇总（usage_events 按 run_id 聚合，各执行段相加）。 */
  cost: number | null
  /** 全部记账行都已计价；无记账行 = null。 */
  priced: boolean | null
  /** 输入 + 输出 token 合计（不含缓存）；无记账行 = null。 */
  tokens: number | null
  /** 留有 resumable checkpoint（「续跑」入口的判据）。 */
  has_checkpoint: boolean
}

/**
 * 运行历史行的读源（列集只在这里定义一次）：运行页列表与单行读取
 * （GET /runs/:runId，运行现场页）共用——两处给控制台的行形状必须一致。
 * has_checkpoint（2026-12-28）：EXISTS 子查询，判据与 GET /checkpoint 的
 * resumable 同一口径——控制台此前对每个失败 / 中止行逐个探那个端点，绝大多数
 * 是 404（网络面板里一排红）。
 */
const RUN_HISTORY_SELECT_SQL = `SELECT r.id, r.pipeline_id AS flow_id, f.name AS flow_name,
            r.status, r.started_at, r.finished_at, r.duration_ms,
            r.input, r.chat_id, r.created_at, r.directory_id,
            r.resumed_from_run_id, r.source, r.stop_reason,
            EXISTS (SELECT 1 FROM run_checkpoints c
                     WHERE c.run_id = r.id AND c.status = 'resumable') AS has_checkpoint,
            (SELECT left(s.error, 160) FROM run_node_spans s
              WHERE s.run_id = r.id AND s.status = 'failed' AND s.error IS NOT NULL
              ORDER BY s.started_at ASC LIMIT 1) AS first_error,
            bill.cost, bill.priced, bill.tokens
       FROM runs r
       LEFT JOIN flows f ON f.id::text = r.pipeline_id
       ${RUN_BILL_LATERAL_SQL}`

/**
 * 跨 Flow 运行历史（Workflow-First 运行页）：可选状态/flow 过滤 + 失败摘要。
 *
 * 2026-10-07 R10 试运行隔离（design-sharp §1.1）：`source` 缺省（不传）时
 * 追加 `IS DISTINCT FROM 'trial' OR IS NULL`——正式历史视图零试运行混入
 * （FlowRunsPanel 拉本端点零改动即隔离，AC-R10-3 第一隔离面）；显式传
 * `{ includeTrial: true }` 或 `source: 'trial'` 才看得到试运行行。
 */
export async function listRunsHistory(opts: {
  status?: string
  /** 多状态过滤（任一命中）；与 status 并存时取并集。2026-11 运行页的状态分组。 */
  statuses?: string[]
  flowId?: string
  limit: number
  /** 跳过前 offset 行（「加载更多」）。缺省 0。 */
  offset?: number
  /** 显式正向过滤某个来源（'trial' 试运行历史显式查询用）。 */
  source?: string
  /** 缺省 false = 排除试运行行；true = 不过滤（管理/调试视图）。 */
  includeTrial?: boolean
}): Promise<RunHistoryRow[]> {
  const where: string[] = []
  const params: unknown[] = []
  const statuses = [...new Set([...(opts.status ? [opts.status] : []), ...(opts.statuses ?? [])])]
  if (statuses.length === 1) {
    params.push(statuses[0]!)
    where.push(`r.status = $${params.length}`)
  } else if (statuses.length > 1) {
    params.push(statuses)
    where.push(`r.status = ANY($${params.length}::text[])`)
  }
  if (opts.flowId) {
    params.push(opts.flowId)
    where.push(`r.pipeline_id = $${params.length}`)
  }
  if (opts.source) {
    params.push(opts.source)
    where.push(`r.source = $${params.length}`)
  } else if (!opts.includeTrial) {
    where.push(`(r.source IS DISTINCT FROM 'trial' OR r.source IS NULL)`)
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''

  params.push(opts.limit)
  const limitIdx = params.length
  params.push(Math.max(0, Math.trunc(opts.offset ?? 0)))
  const { records } = await runQuery<RunHistoryRow>(
    `${RUN_HISTORY_SELECT_SQL}
       ${whereSql}
      ORDER BY r.created_at DESC
      LIMIT $${limitIdx} OFFSET $${params.length}`,
    params,
  )
  return records
}

/**
 * 单行读取（运行现场页 GET /runs/:runId）。不过滤来源：试运行隔离的是
 * 「正式历史列表不混入」，按 id 直达一条自己知道 id 的运行不算泄露。无行 → null。
 */
export async function getRunHistoryRow(runId: string): Promise<RunHistoryRow | null> {
  const { records } = await runQuery<RunHistoryRow>(
    `${RUN_HISTORY_SELECT_SQL}
      WHERE r.id = $1::uuid`,
    [runId],
  )
  return records[0] ?? null
}

/**
 * 运行页角标的水位（2026-11 全局运行页）：进行中（pending/running）与待输入的
 * 数量。口径同正式历史——排除试运行。
 */
export async function countRunActivity(): Promise<RunActivityCounts> {
  const { records } = await runQuery<{
    active: string
    awaiting: string
    completed: string
    failed: string
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE r.status IN ('pending', 'running'))::text AS active,
       COUNT(*) FILTER (WHERE r.status = 'awaiting_input')::text AS awaiting,
       COUNT(*) FILTER (WHERE r.status = 'completed')::text AS completed,
       COUNT(*) FILTER (WHERE r.status IN ('failed', 'partial_success', 'budget_exceeded',
                                           'stopped', 'cancelled'))::text AS failed
     FROM runs r
     WHERE r.source IS DISTINCT FROM 'trial' OR r.source IS NULL`,
  )
  return {
    active: Number(records[0]?.active ?? 0),
    awaiting: Number(records[0]?.awaiting ?? 0),
    completed: Number(records[0]?.completed ?? 0),
    failed: Number(records[0]?.failed ?? 0),
  }
}

/**
 * 运行页四档分组的水位（排除试运行，口径同正式历史）。`failed` 与控制台「失败」组同一
 * 词表——未达成的终态都算（failed / partial_success / budget_exceeded / stopped / 存量
 * cancelled）。此前只有进行中 / 待输入两档有数，页头又把这两个数重复了一遍（挑刺客户第 5 轮）。
 */
export interface RunActivityCounts {
  active: number
  awaiting: number
  completed: number
  failed: number
}

export interface RunFlowSummaryRow {
  flow_id: string
  latest_status: string | null
  latest_run_id: string | null
  latest_at: Date | null
  run_count: string | number
  /**
   * 最近一次**留下了产出**的运行（2026-12-26 首页以结果为中心）：已收尾、非
   * 试运行（试运行产物隔离，不上卡片）、output 非空，按 created_at 取最新。
   * 最新一次运行失败时这里仍指向更早那次有产出的——卡片的状态徽章说「失败」，
   * 「上次产出」说上一次交了什么，两件事不互相冒充。没有 → 三项皆 null。
   */
  output_run_id: string | null
  /** 产出时间：收尾时刻，缺则取创建时刻。 */
  output_at: Date | null
  /** 已在 SQL 侧截短（OUTPUT_PREVIEW_SQL）的产出；正文提取仍走 toResultText。 */
  output: unknown
  /**
   * 等人应答的运行（2026-12-29 产品走查第 1 轮 P1-3）：最近一条 awaiting_input 的 id 与
   * 条数。最新一次已收尾不该把「有人在等你」盖掉——对无人值守主轴，漏应答 = 漏交付。
   * 没有 → null / 0。
   */
  awaiting_run_id: string | null
  awaiting_count: string | number
}

/**
 * 产出预览的保险丝：卡片只要两行字，而 runs.output 可能是几十 KB 的报告——摘要
 * 在有运行进行时每 3s 轮询一次，200 张卡整篇带走受不了。顶层字符串一律截到
 * 2000 字符，结构与键原样保留（extractDeliverableText 的几种形状都落在顶层
 * 字符串上）；整体超过 1 MiB 的只带 JSON 文本头。全文在运行现场页。
 */
const OUTPUT_PREVIEW_SQL = `CASE
            WHEN pg_column_size(s.output) > 1048576
              THEN jsonb_build_object('text', LEFT(s.output::text, 2000))
            WHEN jsonb_typeof(s.output) = 'string'
              THEN to_jsonb(LEFT(s.output #>> '{}', 2000))
            WHEN jsonb_typeof(s.output) = 'object' THEN (
              SELECT COALESCE(jsonb_object_agg(e.key,
                       CASE WHEN jsonb_typeof(e.value) = 'string'
                                 AND length(e.value #>> '{}') > 2000
                            THEN to_jsonb(LEFT(e.value #>> '{}', 2000))
                            ELSE e.value END), '{}'::jsonb)
                FROM jsonb_each(s.output) e)
            ELSE s.output
          END`

/** 批量每-flow 运行摘要（DISTINCT ON 取最新一条 + 次数聚合 + 最近一次有产出的运行）。 */
export async function summarizeRunsByFlow(flowIds: string[]): Promise<RunFlowSummaryRow[]> {
  const { records } = await runQuery<RunFlowSummaryRow>(
    `SELECT r.pipeline_id AS flow_id,
            latest.status AS latest_status,
            latest.id AS latest_run_id,
            latest.created_at AS latest_at,
            COUNT(r.id)::text AS run_count,
            produced.id AS output_run_id,
            produced.output_at,
            produced.output,
            waiting.id AS awaiting_run_id,
            COUNT(*) FILTER (WHERE r.status = 'awaiting_input')::text AS awaiting_count
       FROM runs r
       LEFT JOIN LATERAL (
         SELECT id, status, created_at FROM runs s
          WHERE s.pipeline_id = r.pipeline_id
          ORDER BY s.created_at DESC LIMIT 1
       ) latest ON true
       LEFT JOIN LATERAL (
         SELECT s.id FROM runs s
          WHERE s.pipeline_id = r.pipeline_id AND s.status = 'awaiting_input'
          ORDER BY s.created_at DESC LIMIT 1
       ) waiting ON true
       LEFT JOIN LATERAL (
         SELECT s.id,
                COALESCE(s.finished_at, s.created_at) AS output_at,
                ${OUTPUT_PREVIEW_SQL} AS output
           FROM runs s
          WHERE s.pipeline_id = r.pipeline_id
            AND s.status = ANY($2::text[])
            AND (s.source IS DISTINCT FROM 'trial' OR s.source IS NULL)
            AND s.output IS NOT NULL
            AND s.output <> 'null'::jsonb
          ORDER BY s.created_at DESC LIMIT 1
       ) produced ON true
      WHERE r.pipeline_id = ANY($1::text[])
      GROUP BY r.pipeline_id, latest.id, latest.status, latest.created_at,
               produced.id, produced.output_at, produced.output, waiting.id`,
    [flowIds, [...TERMINAL_RUN_STATUSES]],
  )
  return records
}

/**
 * 把一条运行里仍在进行中的 span 收尾为 stopped（带原因）。试运行停在 HumanInput
 * 时用（2026-12-31 产品经理走查第 3 轮 P2-3）：试运行没有应答语义，引擎返回
 * awaiting 后挂起节点的 span 还是 running——面板节点一直「执行中」计时。只动
 * 非终态 span；已有的 error 不覆盖。返回收尾的行数。
 */
export async function stopPendingRunSpans(runId: string, error: string): Promise<number> {
  const { affected } = await runQuery(
    `UPDATE run_node_spans
        SET status = 'stopped',
            finished_at = COALESCE(finished_at, NOW()),
            error = COALESCE(error, $2)
      WHERE run_id = $1::uuid AND status IN ('running', 'paused')`,
    [runId, error],
  )
  return affected ?? 0
}

/** 画布/chat 直跑的终态落库（upsert：异步模式先落的 running 行被更新为终态）。 */
export async function persistWorkflowRunRow(input: {
  runId: string
  flowId: string
  status: string
  inputJson: string
  /** SQL NULL（无 output）或 JSON 字符串 —— 调用方决定，原样入库。 */
  outputJson: string | null
  startedAt: Date
  finishedAt: Date
  durationMs: number
  /** 本次执行落库的成本（USD）——按段**累加**到 runs.cost：挂起→应答→续跑
   *  的同一个 run 各段相加，而不是后一段把前一段冲成 0。 */
  cost: number
  /** 2026-09-18：chat 触发的画布运行也落关联（应答回流 join 依赖）。 */
  chatId?: string | null
  /** 2026-09-19 P0 数据链：运行的项目目录锚（终端入口「一扇门」的数据源）。 */
  directoryId?: string | null
  /** 断点续跑谱系：新 run 行指向原 run（COALESCE 保已存值）。 */
  resumedFromRunId?: string | null
  /** 2026-10-07 R10：触发来源（canvas/trial/resume/answer…）；COALESCE 保已存值。 */
  source?: string | null
  /** 2026-10-07 R3（design-recover §3.3(c)）：中止/失败来源（stop_reason 列，
   *  五值词表见 RunStopReason）——stopped/failed 终态行携带，其余传 null。 */
  stopReason?: string | null
  /** 2026-10-07 R8（design-recover §3.6(b)）：persona 冻结快照 JSON（含可选
   *  sessions 会话映射）——终态行落库（running 先行行不落，冷启动无快照）。 */
  frozenAgentsJson?: string | null
  /** 2026-10-07 R8（§3.6(c)）：run 级模型快照 JSON（{ [nodeId]: resolvedModel }）。 */
  modelsJson?: string | null
}): Promise<void> {
  await runQuery(
    `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, finished_at, duration_ms, cost, chat_id, resumed_from_run_id, directory_id, source, stop_reason, frozen_agents, models)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::uuid, $13::uuid, $14, $15, $16::jsonb, $17::jsonb)
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       output = EXCLUDED.output,
       finished_at = EXCLUDED.finished_at,
       duration_ms = EXCLUDED.duration_ms,
       cost = runs.cost + EXCLUDED.cost,
       chat_id = COALESCE(EXCLUDED.chat_id, runs.chat_id),
       resumed_from_run_id = COALESCE(EXCLUDED.resumed_from_run_id, runs.resumed_from_run_id),
       directory_id = COALESCE(EXCLUDED.directory_id, runs.directory_id),
       source = COALESCE(EXCLUDED.source, runs.source),
       stop_reason = EXCLUDED.stop_reason,
       frozen_agents = COALESCE(EXCLUDED.frozen_agents, runs.frozen_agents),
       models = COALESCE(EXCLUDED.models, runs.models)`,
    [
      input.runId,
      input.runId,
      input.flowId,
      input.status,
      input.inputJson,
      input.outputJson,
      input.startedAt,
      input.finishedAt,
      input.durationMs,
      input.cost,
      input.chatId ?? null,
      input.resumedFromRunId ?? null,
      input.directoryId ?? null,
      input.source ?? null,
      input.stopReason ?? null,
      input.frozenAgentsJson ?? null,
      input.modelsJson ?? null,
    ],
  )
}

/** 异步模式的先行行：立即落 running（轮询终态依据 + 运行历史即时可见）。 */
export async function initAsyncWorkflowRunRow(input: {
  runId: string
  flowId: string
  inputJson: string
  startedAt: Date
  directoryId?: string | null
  /** 2026-10-07 R10：触发来源（画布直跑 'canvas' / 试运行 'trial'）。 */
  source?: string | null
}): Promise<void> {
  await runQuery(
    `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, duration_ms, cost, directory_id, source)
     VALUES ($1::uuid, $2::text, $3::uuid, 'running', $4, NULL, $5, NULL, 0, $6::uuid, $7)
     ON CONFLICT (id) DO NOTHING`,
    [
      input.runId,
      input.runId,
      input.flowId,
      input.inputJson,
      input.startedAt,
      input.directoryId ?? null,
      input.source ?? null,
    ],
  )
}

/** 事后批量补写节点 span（增量路径已实时写过的节点由调用方过滤）。 */
export interface NodeSpanInsertRow {
  run_id: string
  flow_id: string
  node_id: string
  node_label: string | null
  node_type: string | null
  status: NodeSpanStatus
  started_at: Date
  finished_at: Date
  duration_ms: number
  tokens: string | null
  cost: number | null
  error: string | null
  input: string | null
  output: string | null
}

export async function insertNodeSpansBatch(rows: NodeSpanInsertRow[]): Promise<void> {
  if (rows.length === 0) return
  const spanPlaceholders: string[] = []
  const spanValues: unknown[] = []
  let i = 1
  for (const row of rows) {
    // 14 columns: run_id, flow_id, node_id, node_label, node_type, status,
    // started_at, finished_at, duration_ms, tokens, cost, error, input, output
    spanPlaceholders.push(
      `($${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++}, $${i++})`,
    )
    spanValues.push(
      row.run_id,
      row.flow_id,
      row.node_id,
      row.node_label,
      row.node_type,
      row.status,
      row.started_at,
      row.finished_at,
      row.duration_ms,
      row.tokens,
      row.cost,
      row.error,
      row.input,
      row.output,
    )
  }
  await runQuery(
    `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, node_type, status, started_at, finished_at, duration_ms, tokens, cost, error, input, output)
     VALUES ${spanPlaceholders.join(', ')}
     ON CONFLICT DO NOTHING`,
    spanValues,
  )
}

/** Langfuse 导出成功后把 trace id 盖到尚未标记的 span 上。 */
export async function stampRunSpansTraceId(traceId: string, runId: string): Promise<void> {
  await runQuery(`UPDATE run_node_spans SET trace_id = $1 WHERE run_id = $2 AND trace_id IS NULL`, [
    traceId,
    runId,
  ])
}

// ── 运行页：行内看产出 / 删除运行记录（2026-12-26 产品走查） ─────────────

/** 行内看产出的读源：终稿（runs.output）+ 归属 + 状态；无行 → null。 */
export async function getRunResultSource(runId: string): Promise<{
  status: string
  pipeline_id: string
  flow_name: string | null
  output: unknown
} | null> {
  const { records } = await runQuery<{
    status: string
    pipeline_id: string
    flow_name: string | null
    output: unknown
  }>(
    `SELECT r.status, r.pipeline_id, f.name AS flow_name, r.output
       FROM runs r
       LEFT JOIN flows f ON f.id::text = r.pipeline_id
      WHERE r.id = $1::uuid`,
    [runId],
  )
  return records[0] ?? null
}

/** 删除前的判据读源：状态 + 归属；无行 → null。 */
export async function getRunRowStatus(
  runId: string,
): Promise<{ status: string; pipeline_id: string } | null> {
  const { records } = await runQuery<{ status: string; pipeline_id: string }>(
    `SELECT status, pipeline_id FROM runs WHERE id = $1::uuid`,
    [runId],
  )
  return records[0] ?? null
}

/** 某流程下已收尾的 run id（删流程级联删除的对象）；在途的不在其中。 */
export async function listTerminalRunIdsByFlow(flowId: string): Promise<string[]> {
  const { records } = await runQuery<{ id: string }>(
    `SELECT id FROM runs
      WHERE pipeline_id = $1 AND status = ANY($2::text[])`,
    [flowId, [...TERMINAL_RUN_STATUSES]],
  )
  return records.map((r) => r.id)
}

/** 某流程下仍在途（排队 / 运行 / 待输入）的 run 数——级联删除时如实报告留下的部分。 */
export async function countActiveRunsByFlow(flowId: string): Promise<number> {
  const { records } = await runQuery<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM runs
      WHERE pipeline_id = $1 AND status IN ('pending', 'running', 'awaiting_input')`,
    [flowId],
  )
  return records[0]?.n ?? 0
}

/**
 * 流程已不存在的终态 run id（runs.pipeline_id 是 TEXT、无外键——删流程后它的
 * 运行记录会留下来成为「已删除的 Flow」行）。运行页「清除已删除流程的记录」
 * 的删除对象。
 */
export async function listOrphanTerminalRunIds(): Promise<string[]> {
  const { records } = await runQuery<{ id: string }>(
    `SELECT r.id FROM runs r
      WHERE r.status = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM flows f WHERE f.id::text = r.pipeline_id)`,
    [[...ORPHAN_COLLECTABLE_RUN_STATUSES]],
  )
  return records.map((r) => r.id)
}

/** 孤儿终态 run 数（运行页那个按钮旁边显示的条数；无外键全表扫，运行页量级无碍）。 */
export async function countOrphanTerminalRuns(): Promise<number> {
  const { records } = await runQuery<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM runs r
      WHERE r.status = ANY($1::text[])
        AND NOT EXISTS (SELECT 1 FROM flows f WHERE f.id::text = r.pipeline_id)`,
    [[...ORPHAN_COLLECTABLE_RUN_STATUSES]],
  )
  return records[0]?.n ?? 0
}

/**
 * 孤儿清理可收走的状态：终态 + **挂起等输入**。流程删了以后挂起的运行谁也应答
 * 不了（answer 要读流程），此前它既不在孤儿计数里、也删不掉（DELETE 对非终态 409），
 * 只能等 24h 应答窗超时——挑刺客户第 3 轮实测的「三路全堵」之一。
 * running / pending 的孤儿不动：执行还在跑，收尾后自然变成可收的终态。
 */
const ORPHAN_COLLECTABLE_RUN_STATUSES: ReadonlySet<string> = new Set([
  ...TERMINAL_RUN_STATUSES,
  'awaiting_input',
])
