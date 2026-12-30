/**
 * 跨 Flow 运行历史（PRD F5，docs/prd-workflow-first.md）。
 *
 * `GET /api/v1/runs?limit&offset&status&source&flowId` —— Workflow-First IA 的运行历史页
 * 数据源：runs 表按时间倒序，LEFT JOIN flows 取名字；失败原因摘要列从
 * run_node_spans 聚合（首个 failed 节点的 error 截断 160 字）。chat_id
 * 非空 → 触发源 chat，否则 canvas/API（`source` 列是真相源，chat_id 派生
 * 退位为混跑窗口兜底；2026-11 起含 schedule / webhook 两个无人值守来源）。
 *
 * `GET /api/v1/runs/stats` —— 四档分组的水位（进行中 / 待输入 / 已完成 / 失败；侧栏角标只用进行中）。
 *
 * 运行页行内看产出与删除运行记录（2026-12-26 产品走查——此前想看一次运行
 * 交了什么、想清掉一条记录，都得进画布）：
 *   `GET    /api/v1/runs/:runId/result` —— 终稿 + 产出清单（不带过程）；
 *   `DELETE /api/v1/runs/:runId`        —— 删一条已收尾的运行（在途 409）；
 *   `DELETE /api/v1/runs/orphans`       —— 清除已删流程留下的运行记录。
 * 删除只动执行轨迹（runs / spans / journal / checkpoints）；账单 usage_events
 * 与审计 audit_log 不删——成本历史不因删记录而改写。
 *
 * 运行现场页（2026-12-26，说需求 → 直接出结果的落点）另读一条运行的元信息：
 *   `GET    /api/v1/runs/:runId`        —— 与列表行同一形状的单行。
 */
import { Hono } from 'hono'
import { createLogger } from '@dagents/shared'
import { extractDeliverableText, type DeliverableItem } from '@dagents/contracts'
import {
  TERMINAL_RUN_STATUSES,
  countOrphanTerminalRuns,
  countRunActivity,
  getRunHistoryRow,
  getRunResultSource,
  getRunRowStatus,
  listOrphanTerminalRunIds,
  listRunsHistory,
  summarizeRunsByFlow,
  type RunHistoryRow,
} from '../repositories/runs.repo.js'
import { getRunDeliverables } from '../repositories/run-deliverables.repo.js'
import { countScheduleIssues, summarizeTriggersByFlow } from '../repositories/flow-triggers.repo.js'
import { buildOutputPreview } from '../lib/output-preview.js'
import { ok, fail, UUID_RE } from '../lib/http.js'
import { stat } from 'node:fs/promises'
import { getDirectoryPath } from '../repositories/directories.repo.js'
import {
  RUN_FILE_CONTENT_MAX_BYTES,
  RunFileError,
  readRunFile,
  resolveRunFilesContext,
  scanRunFiles,
} from '../lib/run-files.js'
import { getFlowEconomics } from '../repositories/flow-economics.repo.js'
import { deleteOrphanRunArtifacts, deleteRunsByIds } from '../retention.js'
import { executionRegistry } from '../execution-registry.js'
import { recordAudit } from '../audit.js'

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

/** 运行历史行 → 控制台 RunItem。列表与单行读取（运行现场页）同一份映射。 */
function toRunItemDto(r: RunHistoryRow): Record<string, unknown> {
  return {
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
    // 留有 resumable checkpoint（2026-12-28）：控制台据此直接决定「续跑」入口
    // 出不出现，不再对候选行逐个探 GET /checkpoint（没有的行回 404）。
    hasResumableCheckpoint: r.has_checkpoint ?? null,
  }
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
      data: records.map(toRunItemDto),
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

// ── 行内看产出（2026-12-26） ──────────────────────────────────────────────

/** 一段产出正文的上限（字符）：运行页行内是「看一眼、复制走」，全文在画布。 */
const RESULT_TEXT_CAP = 60_000
/** 产出清单最多带多少项（防御：病态迭代体不让单次响应无限膨胀）。 */
/** 有终稿但不算「全部完成」的终态——结果面的 finalNote 记 `partial`。 */
const FINAL_PARTIAL_STATUSES: ReadonlySet<string> = new Set([
  'partial_success',
  'budget_exceeded',
  'stopped',
  'cancelled',
  'failed',
])

const RESULT_ITEMS_CAP = 200

export interface ResultText {
  text: string
  /** 超出上限被截断（全文在画布 / node-spans）。 */
  truncated: boolean
  /** 截断前的全长（字符）。 */
  chars: number
}

/**
 * 任意产出 → 正文：text/content 直出（提取单源 extractDeliverableText，
 * 与画布产出清单同一口径），不是文本的对象退回格式化 JSON。
 */
export function toResultText(output: unknown): ResultText | null {
  const direct = extractDeliverableText(
    output as Record<string, unknown> | string | null | undefined,
  )
  let text: string | null = direct
  // 没有任何字段的对象没有可读正文（别把「{}」当产出显示）
  if (!text && output != null && typeof output === 'object' && Object.keys(output).length > 0) {
    try {
      text = JSON.stringify(output, null, 2)
    } catch {
      text = null
    }
  }
  if (!text) return null
  return {
    text: text.length > RESULT_TEXT_CAP ? text.slice(0, RESULT_TEXT_CAP) : text,
    truncated: text.length > RESULT_TEXT_CAP,
    chars: text.length,
  }
}

function deliverableText(item: DeliverableItem): ResultText | null {
  return toResultText(item.output)
}

runsRoutes.get('/:runId/result', async (c) => {
  const runId = c.req.param('runId')
  if (!UUID_RE.test(runId)) return fail(c, 400, 'invalid run id', { runId })
  try {
    const source = await getRunResultSource(runId)
    if (!source) return fail(c, 404, 'run not found', { runId })
    const live = ['pending', 'running', 'awaiting_input'].includes(source.status)
    // 运行未结束就不查产出清单：过程中间态对「这次交了什么」没有意义，等收尾再看
    const deliverables = live ? [] : (await getRunDeliverables(runId)).items
    const final = toResultText(source.output)
    return ok(c, {
      runId,
      flowId: source.pipeline_id,
      flowName: source.flow_name,
      status: source.status,
      final,
      // running = 运行还没结束（终稿要等收尾）；none = 已结束但没有终稿
      //（流程没有标 finalOutput 的节点，或零产出）；null = 有终稿
      // partial = 有终稿但运行没全部完成（部分成功 / 预算停机 / 中止）：终稿来自已完成的
      // 节点，界面要戴着状态帽展示，不能和「已完成」的终稿长得一样（挑刺客户第 4 轮）
      finalNote: live ? 'running' : !final ? 'none' : FINAL_PARTIAL_STATUSES.has(source.status) ? 'partial' : null,
      deliverables: deliverables.slice(0, RESULT_ITEMS_CAP).map((item) => ({
        nodeId: item.nodeId,
        nodeLabel: item.nodeLabel,
        ordinal: item.ordinal,
        status: item.status,
        subflowName: item.subflowName,
        text: deliverableText(item),
      })),
      deliverablesTruncated: deliverables.length > RESULT_ITEMS_CAP,
    })
  } catch (err) {
    log.error('run result query failed', {
      runId,
      error: err instanceof Error ? err.message : String(err),
    })
    return fail(c, 500, '运行产出读取失败')
  }
})

// ── 删除运行记录（2026-12-26） ────────────────────────────────────────────

/** 在途判据：库里的状态非终态，或本进程里还挂着它的执行句柄。 */
function isRunInFlight(status: string, runId: string): boolean {
  return (
    !TERMINAL_RUN_STATUSES.includes(status as (typeof TERMINAL_RUN_STATUSES)[number]) ||
    executionRegistry.getByRun(runId) !== undefined
  )
}

runsRoutes.delete('/orphans', async (c) => {
  try {
    const ids = await listOrphanTerminalRunIds()
    const deleted = await deleteRunsByIds(ids)
    // run 行早已不在的轨迹碎片顺手一并回收（与保留清理同一函数）
    await deleteOrphanRunArtifacts()
    await recordAudit(c, {
      action: 'runs.delete_orphans',
      target: { type: 'workflow', id: 'orphan-runs' },
      detail: { deleted },
    })
    return ok(c, { deleted })
  } catch (err) {
    log.error('orphan runs delete failed', { error: String(err) })
    return fail(c, 500, '清除已删除流程的运行记录失败')
  }
})

runsRoutes.delete('/:runId', async (c) => {
  const runId = c.req.param('runId')
  if (!UUID_RE.test(runId)) return fail(c, 400, 'invalid run id', { runId })
  try {
    const row = await getRunRowStatus(runId)
    if (!row) return fail(c, 404, 'run not found', { runId })
    if (isRunInFlight(row.status, runId)) {
      return fail(c, 409, '运行仍在进行（或正在等待输入）——先取消，收尾后再删除', {
        runId,
        code: 'run_in_flight',
      })
    }
    const deleted = await deleteRunsByIds([runId])
    if (deleted === 0) return fail(c, 404, 'run not found', { runId })
    await recordAudit(c, {
      action: 'run.delete',
      target: { type: 'run', id: runId },
      detail: { flowId: row.pipeline_id, status: row.status },
    })
    return ok(c, { runId, deleted: true })
  } catch (err) {
    log.error('run delete failed', {
      runId,
      error: err instanceof Error ? err.message : String(err),
    })
    return fail(c, 500, '删除运行记录失败')
  }
})

/** 孤儿终态 run 数——运行页「清除已删除流程的记录」按钮旁的条数。 */
runsRoutes.get('/orphans/count', async (c) => {
  try {
    return ok(c, { count: await countOrphanTerminalRuns() })
  } catch (err) {
    log.error('orphan runs count failed', { error: String(err) })
    return fail(c, 500, '统计已删除流程的运行记录失败')
  }
})

/**
 * GET /stats —— 全局运行页的水位：进行中 / 待输入 / 已完成 / 失败四档的 run 数
 * （排除试运行，口径同正式历史；侧栏角标只用 active）。轮询 + WS 通配帧触发刷新。
 */
runsRoutes.get('/stats', async (c) => {
  try {
    const [activity, scheduleIssues] = await Promise.all([
      countRunActivity(),
      countScheduleIssues().catch(() => 0),
    ])
    // scheduleIssues：启用中、上次没起来（失败 / 预算超限）的调度数——运行页页头
    // 的一条水位（挑刺客户第 3 轮：调度「昨晚没跑」此前在运行页毫无痕迹）
    return ok(c, { ...activity, scheduleIssues })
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
 *
 * 首页以结果为中心（2026-12-26）再带两组——卡片此前只说「跑过几次、成没成」，
 * 不说**交了什么**、下次**什么时候自己跑**：
 *   - `latestOutputRunId` / `latestOutputAt` / `latestOutputPreview`：最近一次
 *     留下产出的运行（已收尾、非试运行）及其两行预览（lib/output-preview.ts）；
 *     没有 → 三项皆 null。最新一次失败时仍指向更早那次有产出的——状态徽章与
 *     「上次产出」各说各的。
 *   - `scheduleCount` / `scheduleName` / `scheduleCron` / `scheduleTimezone` /
 *     `nextRunAt` / `webhookEnabled`：启用中的触发源（flow-triggers.repo 的
 *     summarizeTriggersByFlow）；没配触发源 → 0 / null / false。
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
    const triggers = await summarizeTriggersByFlow(flowIds)
    const withTriggers = (id: string): Record<string, unknown> => {
      const t = triggers.get(id)
      return {
        scheduleCount: Number(t?.schedule_count ?? 0),
        scheduleName: t?.schedule_name ?? null,
        scheduleCron: t?.schedule_cron ?? null,
        scheduleTimezone: t?.schedule_timezone ?? null,
        nextRunAt: t?.next_run_at ?? null,
        webhookEnabled: t?.webhook_enabled === true,
        // 上次没起来（预算超限 / 起跑失败）的调度：卡片标签变黄 + 悬停原因
        scheduleLastStatus: t?.schedule_last_status ?? null,
        scheduleLastError: t?.schedule_last_error ?? null,
        scheduleLastRunAt: t?.schedule_last_run_at ?? null,
      }
    }
    const byFlow = new Map(
      records.map((r) => [
        r.flow_id,
        {
          flowId: r.flow_id,
          latestStatus: r.latest_status,
          latestRunId: r.latest_run_id,
          latestRunAt: r.latest_at,
          runCount: Number(r.run_count),
          latestOutputRunId: r.output_run_id,
          latestOutputAt: r.output_at,
          latestOutputPreview: buildOutputPreview(toResultText(r.output)?.text),
          // 等人应答的运行（2026-12-29）：卡片徽章旁「N 条等待输入 · 去应答」直达那条运行
          awaitingRunId: r.awaiting_run_id,
          awaitingCount: Number(r.awaiting_count ?? 0),
          ...(economics.has(r.flow_id) ? { economics: economics.get(r.flow_id) } : {}),
          ...withTriggers(r.flow_id),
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
            latestOutputRunId: null,
            latestOutputAt: null,
            latestOutputPreview: null,
            awaitingRunId: null,
            awaitingCount: 0,
            ...(economics.has(id) ? { economics: economics.get(id) } : {}),
            ...withTriggers(id),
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

// ── 运行期间改动的文件（2026-12-26） ──────────────────────────────────────
//
// 引擎不记文件改动：清单是「修改时间落在这次运行的时间段里」的文件（lib/run-files.ts，
// 有界扫描、跳过依赖与构建目录）。两条路由都必须注册在 GET /:runId **之前**——
// Hono 按注册顺序匹配，`/:runId` 抢前会把 `/:runId/files` 当成 runId。

/** 文件扫描依赖（测试替换 stat / 目录解析，不碰真目录）。 */
export const runFilesDeps = {
  getRun: getRunHistoryRow,
  isTerminal: (status: string): boolean =>
    (TERMINAL_RUN_STATUSES as readonly string[]).includes(status),
  getDirectoryPath,
  stat: (path: string) => stat(path),
  scan: scanRunFiles,
  read: readRunFile,
}

type RunFilesEnvelope = {
  run: RunHistoryRow
  ctx: Awaited<ReturnType<typeof resolveRunFilesContext>>
}

/** 这次运行能不能扫文件：运行不存在 → null；前提不满足 → ctx.available=false。 */
async function loadRunFilesContext(runId: string): Promise<RunFilesEnvelope | null> {
  const run = await runFilesDeps.getRun(runId)
  if (!run) return null
  const ctx = await resolveRunFilesContext(
    {
      status: run.status,
      directoryId: run.directory_id,
      startedAt: run.started_at,
      finishedAt: run.finished_at,
    },
    runFilesDeps,
  )
  return { run, ctx }
}

/**
 * GET /:runId/files —— 运行期间改动的文件清单。前提不满足也回 200：
 * `available:false` + `reason`（not_finished / no_directory / directory_unregistered /
 * directory_missing，后者带 detail = 登记的路径）是「这次运行改了什么」这个问题
 * 的一个如实答案，页面照着说，不当成读取失败。
 */
runsRoutes.get('/:runId/files', async (c) => {
  const runId = c.req.param('runId')
  if (!UUID_RE.test(runId)) return fail(c, 400, 'invalid run id', { runId })
  try {
    const loaded = await loadRunFilesContext(runId)
    if (!loaded) return fail(c, 404, 'run not found', { runId })
    const { ctx } = loaded
    if (!ctx.available) {
      return ok(c, {
        runId,
        available: false,
        reason: ctx.reason,
        ...(ctx.detail ? { detail: ctx.detail } : {}),
      })
    }
    const scanned = await runFilesDeps.scan({ root: ctx.root, window: ctx.window })
    return ok(c, {
      runId,
      available: true,
      window: {
        from: new Date(ctx.window.from).toISOString(),
        to: new Date(ctx.window.to).toISOString(),
      },
      files: scanned.files,
      truncated: scanned.truncated,
    })
  } catch (err) {
    log.error('run files scan failed', {
      runId,
      error: err instanceof Error ? err.message : String(err),
    })
    return fail(c, 500, '运行文件清单读取失败')
  }
})

/**
 * GET /:runId/files/content?path=<目录内的相对路径> —— 读其中一个文件的正文
 * （256KB 截断）。只能读到窗口内的 markdown / 文本：路径不合法 400、不在这次
 * 运行改动的范围里 404、不给预览的类型 415。
 */
runsRoutes.get('/:runId/files/content', async (c) => {
  const runId = c.req.param('runId')
  if (!UUID_RE.test(runId)) return fail(c, 400, 'invalid run id', { runId })
  const path = c.req.query('path') ?? ''
  try {
    const loaded = await loadRunFilesContext(runId)
    if (!loaded) return fail(c, 404, 'run not found', { runId })
    const { ctx } = loaded
    if (!ctx.available) return fail(c, 404, '这次运行没有可读的项目目录', { code: ctx.reason })
    const file = await runFilesDeps.read({
      root: ctx.root,
      relative: path,
      window: ctx.window,
      maxBytes: RUN_FILE_CONTENT_MAX_BYTES,
    })
    return ok(c, { runId, ...file })
  } catch (err) {
    if (err instanceof RunFileError) {
      const status =
        err.code === 'invalid_path' || err.code === 'path_outside_directory'
          ? 400
          : err.code === 'not_in_window' || err.code === 'file_not_found'
            ? 404
            : 415
      return fail(c, status, err.message, { code: err.code })
    }
    log.error('run file read failed', {
      runId,
      path,
      error: err instanceof Error ? err.message : String(err),
    })
    return fail(c, 500, '运行文件读取失败')
  }
})

// ── 单行读取（运行现场页，2026-12-26） ────────────────────────────────────

/**
 * GET /:runId —— 一条运行的元信息（与列表行同一形状）：运行现场页
 * （console `/runs/:runId`）据此写「问的是什么、跑成没跑成、花了多少」。
 *
 * 必须注册在全部静态 GET 路径**之后**：Hono 按注册顺序匹配，`/:runId` 若
 * 排在 `/stats` 前面，侧栏水位会被读成「invalid run id」。
 */
runsRoutes.get('/:runId', async (c) => {
  const runId = c.req.param('runId')
  if (!UUID_RE.test(runId)) return fail(c, 400, 'invalid run id', { runId })
  try {
    const row = await getRunHistoryRow(runId)
    if (!row) return fail(c, 404, 'run not found', { runId })
    return ok(c, toRunItemDto(row))
  } catch (err) {
    log.error('run detail query failed', {
      runId,
      error: err instanceof Error ? err.message : String(err),
    })
    return fail(c, 500, '运行读取失败')
  }
})
