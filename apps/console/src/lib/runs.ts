/**
 * runs.ts —— 全局运行页（`/runs`，2026-11 后台工作流）的数据层：类型化客户端 +
 * 纯函数（状态分组 / 来源词表 / 查询串 / 显示派生）。
 *
 * 数据路径：浏览器 → console BFF `/api/runs`（薄代理）→ gateway
 * `GET /api/v1/runs`。网关信封是 `{ success, data: RunItem[], offset, hasMore }`
 * —— `data` 是**数组**，分页信标 `offset` / `hasMore` 是信封的兄弟字段而不是
 * `data` 的成员，所以这里不能走 `apiFetch` 的「只取 data」解包。
 *
 * 纯函数零 DOM / 零网络，全部有单测（`__tests__/runs.test.ts`）：
 *   - `RUN_STATUS_GROUPS`：状态分组（全部 / 进行中 / 待输入 / 已完成 / 失败）
 *   - `RUN_SOURCE_FILTERS` + `RUN_SOURCE_LABEL`：来源筛选项与显示标签
 *   - `buildRunsQueryString`：分组 → 逗号分隔的 `status=`、来源、flowId、分页
 *   - `runStatusLabel` / `runStatusTone`：状态词与色调（词表单源 run-status.ts）
 *
 * 两个契约缺口在这里收口（都不新增端点）：
 *   1. 「续跑」= `resume` ∪ `answer` 两个来源词，而网关 `source=` 只收单值 ——
 *      `fetchRunsPage` 对该筛选项各取前 offset+limit 条后按时间归并再切窗口；
 *   2. 网关单次 `limit` 上限 200 —— 重拉已加载范围（live 刷新）按 200 分窗顺序拉齐。
 */

import { ApiError, apiFetch } from '@/lib/api'
import { STATUS_LABEL, STOP_REASON_LABEL } from '@/lib/run-status'
import { formatUsdPrecise } from '@/lib/usage-summary'

/** 「加载更多」页大小（网关单窗上限 200，取 50 平衡首屏与翻页）。 */
export const RUNS_PAGE_SIZE = 50
/** 网关单次请求的行数上限（`limit` 超出会被钳到 200）。 */
export const RUNS_MAX_WINDOW = 200

/** run 状态九态（与 DB CHECK / gateway 词表同源；cancelled 是存量读旧词）。 */
export const RUN_STATUSES = [
  'pending',
  'running',
  'awaiting_input',
  'completed',
  'partial_success',
  'budget_exceeded',
  'failed',
  'stopped',
  'cancelled',
] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

/** 触发来源词表（gateway `GET /api/v1/runs` 的 `RUN_SOURCES` 同源）。 */
export const RUN_SOURCES = [
  'canvas',
  'chat',
  'trial',
  'resume',
  'answer',
  'schedule',
  'webhook',
] as const
export type RunSource = (typeof RUN_SOURCES)[number]

/** `GET /api/v1/runs` 的一行（网关 `runs.ts` 的 RunItem 逐字段对应）。 */
export interface RunItem {
  runId: string
  flowId: string
  /** LEFT JOIN flows —— 流程已删时为 null。 */
  flowName: string | null
  status: string
  /** 来源列是真相源；混跑窗口的兜底派生值（canvas/chat）同样落在这里。 */
  source: string
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  /** 输入预览（前 80 字符）。 */
  inputPreview: string | null
  /** 运行输入全文（至多 8000 字符；重跑预填的数据源）。 */
  input: string | null
  /** 首个失败节点的错误摘要（≤160 字符）。 */
  error: string | null
  directoryId: string | null
  createdAt: string
  /** 谱系：断点续跑 / 暖缓存重跑指向的前驱 run（null = 根运行）。 */
  resumedFromRunId: string | null
  /** 中止 / 失败来源（user / interrupted / superseded / model / provider）。 */
  stopReason: string | null
  /** 本 run 的成本（USD，各执行段相加）；null = 没有记账行（试运行 / 纯本地节点）。 */
  cost: number | null
  /** 全部记账行都已计价；false = 有 token 但单价未知；null = 无记账行。 */
  priced: boolean | null
  /** 输入 + 输出 token 合计（不含缓存）；null = 无记账行。 */
  tokens: number | null
  /**
   * 留有 resumable checkpoint（网关 2026-12-28 起随行给出）：true = 有续跑入口、
   * false = 没有；缺席 / null = 旧网关，控制台退回逐个探 GET /checkpoint。
   */
  hasResumableCheckpoint?: boolean | null
}

/** `GET /api/v1/runs/stats` 的水位（排除试运行）。 */
export interface RunStats {
  /** pending + running。 */
  active: number
  /** awaiting_input。 */
  awaiting: number
  /** 已完成的 run 数（运行页「已完成」分组的计数；旧网关不带 → 分组 tab 不显示计数）。 */
  completed?: number
  /** 「失败」分组的计数，与 `RUN_STATUS_GROUPS.failed` 同词表（未达成的终态都算）。 */
  failed?: number
  /** 启用中、上次没起来（失败 / 花费超限）的调度数（旧网关不带 = 0）。 */
  scheduleIssues: number
}

// ── 状态分组 ───────────────────────────────────────────────────────────────

export type RunStatusGroupKey = 'all' | 'active' | 'awaiting' | 'completed' | 'failed'

export interface RunStatusGroup {
  key: RunStatusGroupKey
  /** 自然键 = i18n key。 */
  label: string
  /** 该分组命中的状态；空数组 = 不过滤（全部）。 */
  statuses: readonly RunStatus[]
}

/**
 * 运行页的状态分组。「失败」组按产品口径把未达成的终态都收进来：
 * failed / partial_success / budget_exceeded / stopped，外加存量读旧的
 * cancelled（与 stopped 同义 —— 写新读旧的双读期里不该从任何分组里漏掉）。
 */
export const RUN_STATUS_GROUPS: readonly RunStatusGroup[] = [
  { key: 'all', label: '全部', statuses: [] },
  { key: 'active', label: '进行中', statuses: ['pending', 'running'] },
  { key: 'awaiting', label: '待输入', statuses: ['awaiting_input'] },
  { key: 'completed', label: '已完成', statuses: ['completed'] },
  {
    key: 'failed',
    label: '失败',
    statuses: ['failed', 'partial_success', 'budget_exceeded', 'stopped', 'cancelled'],
  },
]

/** 取分组定义；未知 key 回落「全部」（防御 URL / 存储里的坏值）。 */
export function runStatusGroup(key: string): RunStatusGroup {
  return RUN_STATUS_GROUPS.find((g) => g.key === key) ?? RUN_STATUS_GROUPS[0]!
}

/** 分组 → `status=` 过滤值（全部 = 空数组 = 不过滤）。 */
export function statusesForGroup(key: string): readonly string[] {
  return runStatusGroup(key).statuses
}

// ── 来源 ───────────────────────────────────────────────────────────────────

/**
 * 来源显示标签（自然键 = i18n key）。resume 与 answer 同显「续跑」——
 * 两者都是从前驱 run 接力（断点续跑 / 挂起应答回流），对用户是同一件事。
 */
export const RUN_SOURCE_LABEL: Record<RunSource, string> = {
  canvas: '手动',
  schedule: '定时',
  webhook: 'Webhook',
  trial: '试运行',
  resume: '续跑',
  answer: '续跑',
  chat: '历史',
}

/** 来源 → 显示标签；词表外的值原样显示（不猜、不吞）。 */
export function runSourceLabel(source: string | null | undefined): string {
  if (!source) return '—'
  return (RUN_SOURCE_LABEL as Record<string, string>)[source] ?? source
}

/**
 * 来源筛选项。`resumed` 是客户端归并组（resume ∪ answer）；`all` 显式带
 * `source=all` —— 网关缺省排除试运行，而「试运行」是本页的可筛来源之一，
 * 缺省视图若不含它，「全部来源」就不是其余各项的并集。
 */
export type RunSourceFilter = 'all' | 'resumed' | RunSource

export interface RunSourceFilterOption {
  value: RunSourceFilter
  /** 自然键 = i18n key。 */
  label: string
}

export const RUN_SOURCE_FILTERS: readonly RunSourceFilterOption[] = [
  { value: 'all', label: '全部来源' },
  { value: 'canvas', label: '手动' },
  { value: 'schedule', label: '定时' },
  { value: 'webhook', label: 'Webhook' },
  { value: 'trial', label: '试运行' },
  { value: 'resumed', label: '续跑' },
  { value: 'chat', label: '历史' },
]

/**
 * 筛选项 → 网关 `source=` 取值（一个或多个）。
 *
 * 「全部来源」= 空串 = 请求不带 `source` 参数，即网关的缺省口径：**排除试运行**
 * （试运行产物本就与正式历史隔离，见 R10）。要看试运行得点「试运行」筛选项
 * （`source=trial`）；网关另有 `source=all` 的管理视图口径，本页不暴露。
 */
export function sourceQueryValues(filter: RunSourceFilter): string[] {
  if (filter === 'all') return ['']
  if (filter === 'resumed') return ['resume', 'answer']
  return [filter]
}

// ── 过滤条件 + 查询串 ──────────────────────────────────────────────────────

/** 运行页当前的过滤条件（纯数据，可直接进依赖数组）。 */
export interface RunsFilter {
  statuses: readonly string[]
  source: RunSourceFilter
  flowId: string | null
}

/** 分组 key + 来源 + 流程 → 过滤条件（组件 state 的单一出口）。 */
export function buildRunsFilter(
  opts: {
    group?: string
    source?: RunSourceFilter
    flowId?: string | null
  } = {},
): RunsFilter {
  const group = runStatusGroup(opts.group ?? 'all')
  return {
    statuses: group.statuses,
    source: opts.source ?? 'all',
    flowId: opts.flowId?.trim() ? opts.flowId.trim() : null,
  }
}

export interface RunsQueryParts {
  /** 多状态过滤；空数组 = 不过滤。词表外的值静默丢弃（与网关同语义）。 */
  statuses?: readonly string[]
  /** 单个来源值；空串/缺省 = 不带该参数（网关缺省口径，排除试运行）。 */
  source?: string
  flowId?: string | null
  limit: number
  offset: number
}

/**
 * 过滤条件 → gateway `GET /api/v1/runs` 的查询串。
 * `status` 逗号分隔（网关按九态词表过滤）；`limit` 钳到 [1, 200]、`offset`
 * 钳到非负整数 —— 越界值网关会自己兜，但 URL 里出现 `NaN` / 负数没有意义。
 */
export function buildRunsQueryString(parts: RunsQueryParts): string {
  const params = new URLSearchParams()
  const known = RUN_STATUSES as readonly string[]
  const statuses = [...new Set((parts.statuses ?? []).filter((s) => known.includes(s)))]
  if (statuses.length > 0) params.set('status', statuses.join(','))
  if (parts.source) params.set('source', parts.source)
  const flowId = parts.flowId?.trim()
  if (flowId) params.set('flowId', flowId)
  params.set('limit', String(clampRun(parts.limit, 1, RUNS_MAX_WINDOW)))
  params.set(
    'offset',
    String(Number.isFinite(parts.offset) ? Math.max(0, Math.trunc(parts.offset)) : 0),
  )
  return params.toString()
}

function clampRun(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

// ── 显示派生 ───────────────────────────────────────────────────────────────

/** 状态色调（runs-view.css 的 `.runs-st-<tone>` 一一对应）。 */
export type RunStatusTone = 'live' | 'waiting' | 'ok' | 'warn' | 'fail' | 'neutral'

/**
 * 状态 → 色调。R3 裁决（AC-R3-4）：stopped / cancelled 是中性态而非失败红 ——
 * 「用户主动停止」与「跑挂了」必须一眼可分；partial_success / budget_exceeded
 * 各自如实成 warn 档，不折进 failed。
 */
export function runStatusTone(status: string): RunStatusTone {
  switch (status) {
    case 'pending':
    case 'running':
      return 'live'
    case 'awaiting_input':
      return 'waiting'
    case 'completed':
      return 'ok'
    case 'partial_success':
    case 'budget_exceeded':
      return 'warn'
    case 'failed':
      return 'fail'
    case 'stopped':
    case 'cancelled':
      return 'neutral'
    default:
      return 'neutral'
  }
}

/** 首页卡片 / 流程列表的状态徽章：点色沿用 shell.css 的 `.status.<cls>`，词走运行页同一张表
 *  （此前只有 运行中 / 失败 / 已取消 三档，partial_success / stopped / 待输入 / 预算停机全落进
 *  「已完成」——一次被守卫拒绝的运行在卡片上就是绿点，挑刺客户第 4 轮）。 */
export function runStatusBadge(status: string | null | undefined): { cls: string; label: string } {
  switch (status) {
    case 'pending':
    case 'running':
      return { cls: 'running', label: STATUS_LABEL[status] }
    case 'awaiting_input':
      return { cls: 'paused', label: STATUS_LABEL.awaiting_input }
    case 'failed':
      return { cls: 'failed', label: STATUS_LABEL.failed }
    case 'partial_success':
    case 'budget_exceeded':
      return { cls: 'draining', label: STATUS_LABEL[status] }
    case 'stopped':
    case 'cancelled':
      return { cls: 'offline', label: STATUS_LABEL[status] }
    default:
      return { cls: 'done', label: STATUS_LABEL.completed }
  }
}

/** 状态显示词（自然键 = i18n key）。stopped 行在中止来源有独立词时优先用它
 *  （「已中断」/「已被新执行取代」比基词「已停止」信息量大）；其余回落
 *  `STATUS_LABEL`，词表外原样返回。 */
export function runStatusLabel(status: string, stopReason?: string | null): string {
  if ((status === 'stopped' || status === 'cancelled') && stopReason) {
    const specific = STOP_REASON_LABEL[stopReason]
    if (specific && specific !== STATUS_LABEL[status]) return specific
  }
  return STATUS_LABEL[status] ?? status
}

/** 进行中（排队 + 运行）：轮询 / 取消入口的判据。 */
export function isLiveRun(run: Pick<RunItem, 'status'>): boolean {
  return run.status === 'pending' || run.status === 'running'
}

export function isAwaitingRun(run: Pick<RunItem, 'status'>): boolean {
  return run.status === 'awaiting_input'
}

/** 可取消：在途（排队 / 运行）或挂起等输入 —— 网关 409 只在无活执行时返回。 */
export function canCancelRun(run: Pick<RunItem, 'status'>): boolean {
  return isLiveRun(run) || isAwaitingRun(run)
}

/** 已收尾且可能留有 resumable checkpoint 的终态 —— 「续跑」入口的候选
 *  （行上带 hasResumableCheckpoint 时直接判；旧网关不带，才对这批行逐个
 *  GET /checkpoint 探测）。 */
export function isResumeCandidate(run: Pick<RunItem, 'status'>): boolean {
  return (
    run.status === 'failed' ||
    run.status === 'partial_success' ||
    run.status === 'budget_exceeded' ||
    run.status === 'stopped' ||
    run.status === 'cancelled'
  )
}

/** 已收尾（非在途、非挂起）——「重跑」入口的判据。 */
export function isSettledRun(run: Pick<RunItem, 'status'>): boolean {
  return !isLiveRun(run) && !isAwaitingRun(run)
}

/**
 * 运行的家：画布旁观视图（`/workflows/:flowId/canvas?run=:runId`）—— 与
 * use-task-notification 的 `canvasRunHref` / flows-view / flow-runs-panel 同形。
 * 那边的 flowId 可缺（帧不带 flowId 时返回 null）；这里 flowId 是 RunItem 的
 * 必有字段，直接给确定串。
 */
export function runCanvasHref(flowId: string, runId: string): string {
  return `/workflows/${encodeURIComponent(flowId)}/canvas?run=${encodeURIComponent(runId)}`
}

/**
 * 运行的现场页（`/runs/:runId`，2026-12-26）：说需求 → 直接出结果的落点——
 * 运行中看直播、结束后看产出；画布旁观（runCanvasHref）是「查看是怎么做的」。
 */
export function runPageHref(runId: string): string {
  return `/runs/${encodeURIComponent(runId)}`
}

/** 归并两个来源窗口：按创建时间倒序（网关 `ORDER BY created_at DESC` 同序），
 *  同刻并列按 runId 倒序 —— 归并结果不依赖请求返回的先后。 */
export function mergeRunsNewestFirst(rows: readonly RunItem[]): RunItem[] {
  return [...rows].sort((a, b) => {
    const byTime = b.createdAt.localeCompare(a.createdAt)
    return byTime !== 0 ? byTime : b.runId.localeCompare(a.runId)
  })
}

/** 边界归一：网关行 → RunItem。缺 runId / status / createdAt 的坏行丢弃
 *  （列表不该被一条畸形行整体拖挂）；其余字段缺席取 null / 空值。 */
export function normalizeRunItem(raw: unknown): RunItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const runId = str(r.runId)
  const status = str(r.status)
  const createdAt = str(r.createdAt)
  if (!runId || !status || !createdAt) return null
  return {
    runId,
    flowId: str(r.flowId) ?? '',
    flowName: str(r.flowName),
    status,
    source: str(r.source) ?? 'canvas',
    startedAt: str(r.startedAt),
    finishedAt: str(r.finishedAt),
    durationMs: num(r.durationMs),
    inputPreview: str(r.inputPreview),
    input: str(r.input),
    error: str(r.error),
    directoryId: str(r.directoryId),
    createdAt,
    resumedFromRunId: str(r.resumedFromRunId),
    stopReason: str(r.stopReason),
    cost: num(r.cost),
    priced: typeof r.priced === 'boolean' ? r.priced : null,
    tokens: num(r.tokens),
    // 旧网关的行没有这个字段：保持原形状（不加键）
    ...(typeof r.hasResumableCheckpoint === 'boolean'
      ? { hasResumableCheckpoint: r.hasResumableCheckpoint }
      : {}),
  }
}

/**
 * 运行行的成本展示（案例盈利轮）：null = 没有记账行，不渲染；`unpriced`
 * = 有 token 但单价未知（文案是 i18n key，渲染处过 t()）。
 */
export function runCostLabel(
  run: Pick<RunItem, 'cost' | 'priced'>,
): { text: string; unpriced: boolean } | null {
  if (run.cost == null || run.priced == null) return null
  if (!run.priced) return { text: '未计价', unpriced: true }
  return { text: formatUsdPrecise(run.cost), unpriced: false }
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

// ── 客户端 ─────────────────────────────────────────────────────────────────

export interface RunsPage {
  rows: RunItem[]
  offset: number
  hasMore: boolean
}

interface RunsEnvelope {
  success?: boolean
  data?: unknown
  offset?: number
  hasMore?: boolean
  error?: string
}

/** 取单个来源的一个窗口 `[offset, offset + limit)`。 */
async function fetchRunsWindow(
  filter: RunsFilter,
  source: string,
  limit: number,
  offset: number,
  signal?: AbortSignal,
): Promise<RunsPage> {
  const qs = buildRunsQueryString({
    statuses: filter.statuses,
    source,
    flowId: filter.flowId,
    limit,
    offset,
  })
  const res = await fetch(`/api/runs?${qs}`, { cache: 'no-store', signal })
  const body = (await res.json().catch(() => null)) as RunsEnvelope | null
  if (!res.ok || !body?.success || !Array.isArray(body.data)) {
    const detail = body?.error ? `: ${body.error}` : ''
    throw new ApiError(`runs list failed (${res.status})${detail}`, res.status)
  }
  const rows = body.data.map(normalizeRunItem).filter((r): r is RunItem => r != null)
  return { rows, offset, hasMore: body.hasMore ?? rows.length === limit }
}

/** 某来源的前 `count` 行（按网关单窗上限分窗顺序拉齐；短窗即止）。 */
async function fetchSourceTop(
  filter: RunsFilter,
  source: string,
  count: number,
  signal?: AbortSignal,
): Promise<{ rows: RunItem[]; hasMore: boolean }> {
  const rows: RunItem[] = []
  let hasMore = true
  while (rows.length < count && hasMore) {
    const page = await fetchRunsWindow(
      filter,
      source,
      Math.min(RUNS_MAX_WINDOW, count - rows.length),
      rows.length,
      signal,
    )
    if (page.rows.length === 0) {
      hasMore = false
      break
    }
    rows.push(...page.rows)
    hasMore = page.hasMore
  }
  return { rows, hasMore }
}

/**
 * 取一个分页窗口 `[offset, offset + limit)`。「续跑」筛选项是两个来源的
 * 客户端归并：并集的第 `[offset, offset+limit)` 行 = 各取前 offset+limit 行
 * 归并后再切 —— 归并窗口的头部在数学上就是并集的头部，所以结果精确。
 */
export async function fetchRunsPage(
  filter: RunsFilter,
  limit: number,
  offset: number,
  signal?: AbortSignal,
): Promise<RunsPage> {
  const sources = sourceQueryValues(filter.source)
  const safeLimit = clampRun(limit, 1, RUNS_MAX_WINDOW)
  const safeOffset = Math.max(0, Math.trunc(offset))
  if (sources.length === 1) {
    return fetchRunsWindow(filter, sources[0]!, safeLimit, safeOffset, signal)
  }
  const span = safeOffset + safeLimit
  const top = await fetchRunsTop(filter, span, signal)
  return { rows: top.rows.slice(safeOffset, span), offset: safeOffset, hasMore: top.hasMore }
}

/** 取过滤结果的前 `count` 行 —— live 刷新重拉「已加载范围」用（替换整表，
 *  不追加）。`offset` 恒 0。 */
export async function fetchRunsTop(
  filter: RunsFilter,
  count: number,
  signal?: AbortSignal,
): Promise<RunsPage> {
  const safeCount = Math.max(0, Math.trunc(count))
  if (safeCount === 0) return { rows: [], offset: 0, hasMore: false }
  const sources = sourceQueryValues(filter.source)
  if (sources.length === 1) {
    const head = await fetchSourceTop(filter, sources[0]!, safeCount, signal)
    return { rows: head.rows, offset: 0, hasMore: head.hasMore }
  }
  const parts = await Promise.all(sources.map((s) => fetchSourceTop(filter, s, safeCount, signal)))
  const total = parts.reduce((n, p) => n + p.rows.length, 0)
  const merged = mergeRunsNewestFirst(parts.flatMap((p) => p.rows)).slice(0, safeCount)
  return {
    rows: merged,
    offset: 0,
    hasMore: total > safeCount || parts.some((p) => p.hasMore),
  }
}

/** 运行水位（侧栏角标 + 运行页分组计数）。失败抛 `ApiError`，调用方决定静默。 */
export async function fetchRunStats(signal?: AbortSignal): Promise<RunStats> {
  const data = await apiFetch<RunStats>('/api/runs/stats', { signal }, 'run stats')
  const clamp = (value: unknown): number => Math.max(0, Math.trunc(Number(value ?? 0)))
  // completed / failed：新网关才回（运行页四档分组的计数）；旧网关缺席就保持缺席，
  // 别补成 0——那会让「已完成 0」在旧网关上成了假话
  return {
    active: clamp(data?.active),
    awaiting: clamp(data?.awaiting),
    scheduleIssues: clamp(data?.scheduleIssues),
    ...(data?.completed != null ? { completed: clamp(data.completed) } : {}),
    ...(data?.failed != null ? { failed: clamp(data.failed) } : {}),
  }
}

// ── 单 run 动作（全部走既有 BFF 路由，不新增端点）─────────────────────────

/** checkpoint 端点的一行（resumable / awaiting_input / terminal…）。 */
export interface RunCheckpointInfo {
  runId: string
  status: string
  completedNodeCount: number
  /** 挂起载荷（仅 awaiting_input 时非空）。options = 选择型问题的候选项（非选择型为空）；
   *  deadlineAt = 应答窗关闭时刻（网关在挂起载荷里带着；过期自动收敛为失败）；
   *  suggestions = 没有options 时按需生成的推荐回答（2026-12-29；生成过一次网关就存下来，
   *  旧网关 / 还没生成 → 空）。 */
  awaiting: {
    nodeId: string
    prompt: string
    inputType: string
    options: string[]
    deadlineAt: string | null
    suggestions: string[]
  } | null
}

/** 边界归一：checkpoint 信封的 `data` → RunCheckpointInfo。 */
export function normalizeRunCheckpoint(runId: string, raw: unknown): RunCheckpointInfo {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const awaiting = (r.awaiting && typeof r.awaiting === 'object' ? r.awaiting : null) as Record<
    string,
    unknown
  > | null
  return {
    runId: str(r.runId) ?? runId,
    status: str(r.status) ?? '',
    completedNodeCount: num(r.completedNodeCount) ?? 0,
    awaiting: awaiting
      ? {
          nodeId: str(awaiting.nodeId) ?? '',
          prompt: str(awaiting.prompt) ?? '',
          inputType: str(awaiting.inputType) ?? 'text',
          options: Array.isArray(awaiting.options)
            ? awaiting.options.filter((o): o is string => typeof o === 'string')
            : [],
          deadlineAt: str(awaiting.deadlineAt) ?? null,
          suggestions: Array.isArray(awaiting.suggestions)
            ? awaiting.suggestions.filter((x): x is string => typeof x === 'string' && !!x.trim())
            : [],
        }
      : null,
  }
}

/** 推荐回答的来源：options = 节点自带的选项（界面摆成卡片，不生成）；cached / generated =
 *  没有选项时按需生成的推荐（网关存进 checkpoint，之后走缓存）。 */
export type AnswerSuggestionSource = 'options' | 'cached' | 'generated'

export interface AnswerSuggestionsResult {
  suggestions: string[]
  source: AnswerSuggestionSource
}

/**
 * 挂起应答的推荐回答（2026-12-29）。`null` = 没有推荐可用（run 不在等输入 / 网关生成
 * 失败 / 旧网关没有这个端点）——调用方只是不摆卡片，文本框照常。
 */
export async function fetchAnswerSuggestions(
  runId: string,
  signal?: AbortSignal,
): Promise<AnswerSuggestionsResult | null> {
  let res: Response
  try {
    res = await fetch(`/api/workflows/runs/${encodeURIComponent(runId)}/answer-suggestions`, {
      cache: 'no-store',
      signal,
    })
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err
    return null
  }
  if (!res.ok) return null
  const body = (await res.json().catch(() => null)) as {
    success?: boolean
    data?: { suggestions?: unknown; source?: unknown }
  } | null
  const data = body?.success ? body.data : null
  const list = data?.suggestions
  if (!Array.isArray(list)) return null
  const suggestions = list.filter((x): x is string => typeof x === 'string' && !!x.trim())
  const source: AnswerSuggestionSource =
    data?.source === 'options' || data?.source === 'cached' ? data.source : 'generated'
  return { suggestions, source }
}

/**
 * 探测一个 run 的 checkpoint。`null` = 没有 checkpoint（404：从未落盘 / 试运行
 * / 已被 retention 清掉）—— 等价于「不可续跑」，不是错误。
 */
export async function fetchRunCheckpoint(runId: string): Promise<RunCheckpointInfo | null> {
  const res = await fetch(`/api/workflows/runs/${encodeURIComponent(runId)}/checkpoint`, {
    cache: 'no-store',
  })
  if (res.status === 404) return null
  const body = (await res.json().catch(() => null)) as {
    success?: boolean
    data?: unknown
    error?: string
  } | null
  if (!res.ok || !body?.success || !body.data) {
    throw new ApiError(
      `run checkpoint failed (${res.status})${body?.error ? `: ${body.error}` : ''}`,
      res.status,
    )
  }
  return normalizeRunCheckpoint(runId, body.data)
}

// ── 行内看产出 / 删除运行记录（2026-12-26 产品走查） ──────────────────────

/** 一段产出正文：超长被网关截断（全文在画布 / node-spans）。 */
export interface RunResultText {
  text: string
  truncated: boolean
  /** 截断前的全长（字符）。 */
  chars: number
}

/** 产出清单的一项（按节点实例）；正文已由网关提取——与画布产出清单同一口径。 */
export interface RunResultItem {
  nodeId: string
  nodeLabel: string | null
  ordinal: number
  status: string
  subflowName: string | null
  text: RunResultText | null
}

/** `GET /api/v1/runs/:runId/result` 的 data：一次运行交了什么，不带过程。 */
export interface RunResult {
  runId: string
  flowId: string
  flowName: string | null
  status: string
  /** 终稿（流程 finalOutput 节点的产出，或最深处节点的产出）。 */
  final: RunResultText | null
  /** running = 运行还没结束；none = 已结束但没有终稿；partial = 有终稿但运行没全部
   *  完成（终稿来自已完成的节点）；null = 有终稿。 */
  finalNote: 'running' | 'none' | 'partial' | null
  deliverables: RunResultItem[]
  deliverablesTruncated: boolean
}

export async function fetchRunResult(runId: string): Promise<RunResult> {
  return apiFetch<RunResult>(
    `/api/runs/${encodeURIComponent(runId)}/result`,
    undefined,
    'run result',
  )
}

/**
 * 删除一条已收尾的运行记录（网关对在途 / 待输入的 run 回 409）。只删执行
 * 轨迹——账单与审计保留。
 */
export async function deleteRun(runId: string): Promise<void> {
  await apiFetch<unknown>(
    `/api/runs/${encodeURIComponent(runId)}`,
    { method: 'DELETE' },
    'run delete',
  )
}

/** 流程已被删除、却还留在运行页里的运行记录条数。 */
export async function fetchOrphanRunCount(): Promise<number> {
  const data = await apiFetch<{ count: number }>('/api/runs/orphans', undefined, 'orphan run count')
  return data.count
}

/** 清除已删流程留下的运行记录；返回删除条数。 */
export async function deleteOrphanRuns(): Promise<number> {
  const data = await apiFetch<{ deleted: number }>(
    '/api/runs/orphans',
    { method: 'DELETE' },
    'orphan runs delete',
  )
  return data.deleted
}

/** 取消一个在途 / 挂起的 run（网关对无活执行的 run 回 409）。 */
export async function cancelRun(runId: string): Promise<void> {
  await apiFetch<unknown>(
    `/api/workflows/runs/${encodeURIComponent(runId)}/cancel`,
    { method: 'POST' },
    'run cancel',
  )
}

/** 断点续跑：返回新 runId（谱系指向 `runId`）。输入 / 目录缺省沿用前驱。 */
export async function resumeRun(runId: string): Promise<string> {
  const data = await apiFetch<{ runId?: string }>(
    `/api/workflows/runs/${encodeURIComponent(runId)}/resume`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    },
    'run resume',
  )
  if (!data?.runId) throw new ApiError('run resume failed: no run id returned', 200)
  return data.runId
}

/**
 * 暖缓存重跑：沿谱系链导入前驱输出为种子（未受影响子图零调用），返回新 runId。
 * 与结果面板「暖缓存重跑」同一请求形态（`warmFromRunId` + `?async=1`）；客户端
 * 预生成 `x-run-id`，网关回包缺 runId 时以它兜底（画布直跑同款）。
 */
export async function rerunRunWarm(
  flowId: string,
  opts: { input?: string | null; directoryId?: string | null; warmFromRunId: string },
  makeId: () => string = () => crypto.randomUUID(),
): Promise<string> {
  const clientRunId = makeId()
  const { res, body } = await postRunStart(
    flowId,
    {
      ...(opts.input?.trim() ? { input: opts.input.trim() } : {}),
      ...(opts.directoryId ? { directoryId: opts.directoryId } : {}),
      warmFromRunId: opts.warmFromRunId,
    },
    clientRunId,
  )
  if (!res.ok || !body?.success) {
    throw new RunStartError(
      `run rerun failed (${res.status})${body?.error ? `: ${body.error}` : ''}`,
      res.status,
      body?.error ?? `HTTP ${res.status}`,
      body?.code ?? null,
      body?.budget ?? null,
    )
  }
  return body.data?.runId ?? res.headers.get('x-run-id') ?? clientRunId
}

/** 起跑请求的信封：成功 `{ success, data: { runId } }`；被拒 `{ success, error, code?, budget? }`。 */
interface RunStartEnvelope {
  success?: boolean
  error?: string
  /** 运行门的机器可读码（如 budget_exceeded）；没有则缺席。 */
  code?: string
  /** 402 时随行的花费窗口读数（人话层据此出本地化文案）。 */
  budget?: unknown
  data?: { runId?: string }
}

/** 起跑请求（`?async=1` + 预生成 `x-run-id`）——startRun 与 rerunRunWarm 同一形态。 */
async function postRunStart(
  flowId: string,
  body: Record<string, string>,
  clientRunId: string,
): Promise<{ res: Response; body: RunStartEnvelope | null }> {
  const res = await fetch(`/api/workflows/${encodeURIComponent(flowId)}/run?async=1`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-run-id': clientRunId },
    cache: 'no-store',
    body: JSON.stringify(body),
  })
  return { res, body: (await res.json().catch(() => null)) as RunStartEnvelope | null }
}

/**
 * 起跑被拒：`reason` 是给用户看的原因（网关 error 原文），`code` 是运行门的
 * 机器可读码（如 budget_exceeded；没有则 null），`status` 是 HTTP 状态码。
 */
export class RunStartError extends ApiError {
  readonly reason: string
  readonly code: string | null
  constructor(
    message: string,
    status: number,
    reason: string,
    code: string | null,
    data: unknown = null,
  ) {
    super(message, status, { code, data })
    this.name = 'RunStartError'
    this.reason = reason
    this.code = code
  }
}

/**
 * 起跑一次运行（异步模式：网关先落一行、后台执行、立即回 runId）。被运行门
 * 拒绝（预算 402 / 并发闸 429 / 权限与拓扑 422…）抛 `RunStartError`——调用方
 * 据此决定回退到哪、怎么向用户解释（一句话生成的「没起来就退回画布」）。
 */
export async function startRun(
  flowId: string,
  opts: {
    input?: string | null
    directoryId?: string | null
    /** 暖缓存：沿谱系导入这条运行的输出为种子（「按意见修改并重跑」——没改的节点不重跑）。 */
    warmFromRunId?: string | null
  },
  makeId: () => string = () => crypto.randomUUID(),
): Promise<string> {
  const clientRunId = makeId()
  const { res, body } = await postRunStart(
    flowId,
    {
      ...(opts.input?.trim() ? { input: opts.input.trim() } : {}),
      ...(opts.directoryId ? { directoryId: opts.directoryId } : {}),
      ...(opts.warmFromRunId ? { warmFromRunId: opts.warmFromRunId } : {}),
    },
    clientRunId,
  )
  if (!res.ok || !body?.success) {
    const reason = body?.error ?? `HTTP ${res.status}`
    throw new RunStartError(
      `run start failed (${res.status}): ${reason}`,
      res.status,
      reason,
      body?.code ?? null,
      body?.budget ?? null,
    )
  }
  return body.data?.runId ?? res.headers.get('x-run-id') ?? clientRunId
}

// ── 单行读取（运行现场页，2026-12-26） ────────────────────────────────────

/** 一条运行的元信息（与运行页列表行同一形状）；不存在 → ApiError(404)。 */
export async function fetchRunItem(runId: string, signal?: AbortSignal): Promise<RunItem> {
  const data = await apiFetch<unknown>(
    `/api/runs/${encodeURIComponent(runId)}`,
    signal ? { signal } : undefined,
    'run detail',
  )
  const item = normalizeRunItem(data)
  if (!item) throw new ApiError('run detail failed: malformed row', 200)
  return item
}

// ── 「按意见修改后重跑」的交接条（2026-12-26） ─────────────────────────────

export interface ReviseNote {
  /** 改的是哪一次运行的结果。 */
  fromRunId: string
  /** 给用户看的改动说明（模型给的）。 */
  changes: string[]
  /** 确实变了的节点；不在这里的节点重跑时复用了上次的结果。 */
  changedNodeIds: string[]
}

const REVISE_NOTE_PREFIX = 'dagents.run.reviseNote.'

/**
 * 给下一条运行的现场页留话（「已按你的意见修改了流程：…」）。sessionStorage：
 * 只在本标签页、这次会话里有效——换台设备打开同一个链接的人没提过意见，不该看到。
 */
export function saveReviseNote(runId: string, note: ReviseNote): void {
  try {
    window.sessionStorage.setItem(REVISE_NOTE_PREFIX + runId, JSON.stringify(note))
  } catch {
    /* 存不下就不显示交接条，不影响运行 */
  }
}

/** 取走留给这条运行的交代：读一次即清（刷新页面不该再弹一遍）；坏值当没有。 */
export function takeReviseNote(runId: string): ReviseNote | null {
  try {
    const key = REVISE_NOTE_PREFIX + runId
    const raw = window.sessionStorage.getItem(key)
    if (raw == null) return null
    window.sessionStorage.removeItem(key)
    const note = JSON.parse(raw) as Partial<ReviseNote> | null
    const strings = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    if (!note || typeof note.fromRunId !== 'string') return null
    return {
      fromRunId: note.fromRunId,
      changes: strings(note.changes),
      changedNodeIds: strings(note.changedNodeIds),
    }
  } catch {
    return null
  }
}
