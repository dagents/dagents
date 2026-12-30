/**
 * flow-triggers.ts —— 后台工作流的两个无人值守触发源（流程级 cron 调度 / 入站
 * Webhook）的浏览器客户端 + 纯函数（2026-11）。
 *
 * 数据路径：浏览器 → console BFF → gateway
 *   - `/api/v1/workflows/:id/schedules`（GET 清单 / POST 新建）
 *   - `/api/v1/schedules/preview`（cron 即时预览）、`/api/v1/schedules/:id`（PATCH / DELETE）
 *   - `/api/v1/workflows/:id/webhook`（GET / PUT / DELETE）
 *
 * 三条契约要点：
 *   - 网关信封是 `{ success, data }`，`data` 里是具名容器（`{ schedules }` /
 *     `{ schedule }` / `{ webhook }`）—— `unwrapEnvelope` 解包后再取容器。
 *   - 管理类 400 是 `{ success:false, error, detail }`，`detail` 是顶层兄弟字段
 *     （不是嵌在 error 里）。`apiFetch` 的错误文案只保留 detail —— 这里补出
 *     结构化的 `TriggerApiError`（reason + detail 两段），对话框内联两行展示。
 *   - cron 校验失败带机器字段 `code` + `reason` + `params`（预览回包与 400 信封
 *     都有）：措辞在 `cronIssueText` 按 reason 出、过 t()，网关的中文人话与解析库
 *     的英文原文都不当正文直出（挑刺客户第 3 轮）。
 *   - Webhook 的 token / path **只在铸造那一刻**的 PUT 回包里出现（首次配置或
 *     `rotate:true`；网关只存 sha-256），GET 永远不带 —— 类型上就是可选字段。
 *
 * 入站触发面不经 console：外部系统直接打网关 `POST <gateway>/api/v1/hooks/<token>`。
 * console 不知道网关的对外地址，`buildWebhookCurl` 只把「本机默认地址」当示例，
 * 不臆造 origin。
 */

import { ApiError, unwrapEnvelope } from '@/lib/api'

/** 网关对调度输入的体积上限（按 JSON.stringify 后的字符数计）。 */
export const SCHEDULE_INPUT_MAX_CHARS = 16_000
export const SCHEDULE_NAME_MAX_CHARS = 80
export const SCHEDULE_CRON_MAX_CHARS = 120
/** 本机模式的网关默认地址 —— 仅作 curl 示例的占位 origin，不代表实际部署。 */
export const DEFAULT_GATEWAY_ORIGIN_HINT = 'http://127.0.0.1:8080'

/** 错过的触发怎么办：skip = 不补跑；run_once = 恢复后补跑一次（7 天内）。 */
export type ScheduleCatchUp = 'skip' | 'run_once'
/** 上一轮仍在进行时：skip = 跳过本次；allow = 照常并行起跑。 */
export type ScheduleOverlap = 'skip' | 'allow'

export interface FlowSchedule {
  id: string
  flowId: string
  name: string
  cron: string
  /** IANA 名称；空串 = 网关本地时区。 */
  timezone: string
  /** 起跑时作为 run 输入（本对话框始终写字符串；历史行可能是任意 JSON）。 */
  input: unknown
  directoryId: string | null
  enabled: boolean
  /** 调度器游标；停用时为 null。 */
  nextRunAt: string | null
  lastRunAt: string | null
  lastRunId: string | null
  /**
   * started = 准点起跑；catch_up = 错过后补跑；skipped = 网关停机期间错过、
   * 不补跑；skipped_overlap = 上一轮仍在进行、跳过；skipped_budget = 花费
   * 上限已到、跳过（窗口重置后自然恢复）；failed = 起跑被拒或异常。
   */
  lastStatus: ScheduleLastStatus | null
  lastError: string | null
  catchUp: ScheduleCatchUp
  overlap: ScheduleOverlap
  createdAt: string
  updatedAt: string
}

export type ScheduleLastStatus =
  'started' | 'catch_up' | 'skipped' | 'skipped_overlap' | 'skipped_budget' | 'failed'

export interface ScheduleInput {
  name?: string
  cron: string
  timezone?: string
  /** 运行输入（字符串）。留空 = 不带（起跑时无输入）。 */
  input?: string
  directoryId?: string | null
  enabled?: boolean
  /** 缺省 skip（不补跑）。 */
  catchUp?: ScheduleCatchUp
  /** 缺省 skip（上一轮没跑完就跳过本次）。 */
  overlap?: ScheduleOverlap
}

export type SchedulePatch = Partial<ScheduleInput>

/** cron 校验失败的机器码（网关 `code`）。 */
export type CronIssueCode = 'invalid_timezone' | 'invalid_cron' | 'never_triggers'

/**
 * cron / 时区校验失败的结构化原因（挑刺客户第 3 轮）：`reason` + `params` 供
 * `cronIssueText` 出本地化译文——网关的人话只有中文，EN 界面按它出英文；认不出
 * reason（旧网关）回落 `error` 原文。
 */
export interface CronIssue {
  /** 旧网关不带 code —— 此时回落 `error` 原文。 */
  code?: CronIssueCode | null
  reason?: string | null
  params?: Record<string, string | number> | null
  /** 网关的中文人话（旧网关 / 认不出 reason 时兜底）。 */
  error: string | null
  /** 解析库的英文原文（只做悬停 / 技术细节，不当正文）。 */
  detail?: string | null
}

export interface CronPreview extends CronIssue {
  valid: boolean
  /** 未来 5 次触发时刻（ISO，升序）；非法时为空数组。 */
  next: string[]
}

export interface FlowWebhook {
  flowId: string
  enabled: boolean
  directoryId: string | null
  lastTriggeredAt: string | null
  createdAt: string
  updatedAt: string
  /** 明文 token —— 仅铸造回包携带，且只此一次。 */
  token?: string
  /** 入站路径 `/api/v1/hooks/<token>`（相对网关地址）—— 仅铸造回包携带。 */
  path?: string
}

export interface WebhookPutBody {
  enabled: boolean
  directoryId?: string | null
  /** 换一个新 token（旧的立即失效）；首次配置无需显式传。 */
  rotate?: boolean
}

// ── 错误 ───────────────────────────────────────────────────────────────────

/**
 * 触发源接口的错误：带网关的两段式原因（一级 error + 二级 detail），以及 cron
 * 校验的机器字段（code / reason / params——译文按它们出，见 cronIssueText）。
 */
export class TriggerApiError extends ApiError {
  /** 网关的一级原因（如「cron 表达式非法」）；非 JSON 错误体时为 null。 */
  readonly reason: string | null
  /** 网关的二级说明（如具体解析错误）；无则 null。 */
  readonly detail: string | null
  /** 机器码（invalid_timezone / invalid_cron / never_triggers…）；无则 null。 */
  readonly code: string | null
  /** cron 错误的细分原因与参数（随 code 一起来）；无则 null / 空对象。 */
  readonly cause: string | null
  readonly params: Record<string, string | number>

  constructor(
    label: string,
    status: number,
    reason: string | null,
    detail: string | null,
    extra: { code?: string | null; reason?: unknown; params?: unknown } = {},
  ) {
    super(
      reason ? (detail ? `${reason}：${detail}` : reason) : `${label} failed (${status})`,
      status,
    )
    this.name = 'TriggerApiError'
    this.reason = reason
    this.detail = detail
    this.code = extra.code ?? null
    this.cause = str(extra.reason)
    this.params = normalizeParams(extra.params)
  }
}

function normalizeParams(v: unknown): Record<string, string | number> {
  if (!v || typeof v !== 'object') return {}
  const out: Record<string, string | number> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (typeof val === 'string' || typeof val === 'number') out[k] = val
  }
  return out
}

/** 表单里的一条说明（自然键 = i18n key + 插值参数）。 */
export interface TextIssue {
  key: string
  params: Record<string, string | number>
}

const CRON_ISSUE_LABEL: Record<CronIssueCode, string> = {
  invalid_timezone: '时区名非法',
  invalid_cron: 'cron 表达式非法',
  never_triggers: '该 cron 表达式不会触发',
}

/**
 * 字段越界的整句（自然键 = i18n key；不拼「分钟」+「字段超出范围」——「小时 / 分钟 /
 * 星期」这几个词在别处是单位 / 复数标签，译文不同，拆开成整句各走各的词条）。
 */
const CRON_FIELD_RANGE_TEXT: Record<string, string> = {
  minute: '分钟字段超出范围（允许 0–59）',
  hour: '小时字段超出范围（允许 0–23）',
  day: '日字段超出范围（允许 1–31）',
  month: '月字段超出范围（允许 1–12）',
  weekday: '星期字段超出范围（允许 0–7）',
}

type TFn = (key: string, params?: Record<string, string | number>) => string

/**
 * cron / 时区校验失败 → 本地化人话（按网关的 code + reason + params 出，不反解中文）。
 * `technical` 是解析库的英文原文（认出 reason 时才有，供悬停 / 折叠）；认不出的
 * code / reason 原样给网关的 `error`。
 */
export function cronIssueText(
  issue: CronIssue,
  t: TFn,
): { text: string; technical: string | null } {
  const p = issue.params ?? {}
  const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v) || 0)
  const txt = (v: unknown): string => (v == null ? '' : String(v))
  const technical = txt(issue.detail) || null
  switch (issue.code) {
    case 'invalid_timezone':
      return {
        text: t(
          '时区名不认识：「{zone}」——要填 IANA 名称（如 Asia/Shanghai），留空 = 网关本地时区',
          {
            zone: txt(p.timezone),
          },
        ),
        technical,
      }
    case 'never_triggers':
      return { text: t('该表达式不会触发'), technical }
    case 'invalid_cron':
      switch (issue.reason) {
        case 'parts_count':
          return {
            text: t('表达式要正好 5 段（分 时 日 月 周），用空格隔开——现在是 {n} 段', {
              n: num(p.count),
            }),
            technical,
          }
        case 'field_range':
          return {
            text: t(CRON_FIELD_RANGE_TEXT[txt(p.field)] ?? CRON_FIELD_RANGE_TEXT.weekday),
            technical,
          }
        case 'illegal_chars':
          return {
            text: t('第 {n} 段「{text}」有认不了的字符', { n: num(p.index), text: txt(p.text) }),
            technical,
          }
        case 'empty_entry':
          return { text: t('有一段是空的——多半是结尾多了逗号或空格'), technical }
        case 'range_order':
          return { text: t('范围的起点比终点大：「{text}」', { text: txt(p.text) }), technical }
        case 'bad_step':
          return {
            text: t('步长要写在通配符或范围上（如 */5、0-30/5），不能写「{text}」', {
              text: txt(p.text),
            }),
            technical,
          }
        case 'unsupported_syntax':
          return { text: t('这种写法不支持：「{text}」', { text: txt(p.text) }), technical }
        case 'unparseable':
          return {
            text: t('表达式解析不了——按「分 时 日 月 周」五段写，如「*/10 * * * *」'),
            technical,
          }
        default:
          return { text: issue.error ?? t('cron 表达式非法'), technical }
      }
    default:
      return { text: issue.error ?? t('cron 表达式非法'), technical }
  }
}

/** 触发源接口错误信封里 cron 校验的三个机器字段（缺则 undefined）。 */
function cronExtraOf(body: ErrorEnvelope | null): {
  code?: string
  reason?: unknown
  params?: unknown
} {
  const code = str(body?.code)
  if (!code) return {}
  return { code, reason: body?.reason, params: body?.params }
}

/**
 * 任意抛出物 → 触发源错误视图（网络异常 / 非 TriggerApiError 也归一成两段式）。
 * 带 cron 机器码的 400：一级是码的本地化标签、二级是按 reason 出的人话（网关的
 * 中文原文不再直出）；其余照旧给网关的 error + detail。
 */
export function describeTriggerError(err: unknown, fallback: string, t?: TFn): TriggerErrorView {
  if (err instanceof TriggerApiError) {
    const code = err.code as CronIssueCode | null
    if (t && code && code in CRON_ISSUE_LABEL) {
      return {
        reason: t(CRON_ISSUE_LABEL[code]),
        detail: cronIssueText({ code, reason: err.cause, params: err.params, error: err.detail }, t)
          .text,
      }
    }
    return { reason: err.reason ?? fallback, detail: err.detail }
  }
  if (err instanceof ApiError) return { reason: err.message, detail: null }
  if (err instanceof Error) return { reason: err.message, detail: null }
  return { reason: fallback, detail: null }
}

export interface TriggerErrorView {
  reason: string
  detail: string | null
}

interface ErrorEnvelope {
  success?: boolean
  error?: unknown
  detail?: unknown
  code?: unknown
  reason?: unknown
  params?: unknown
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

async function request<T>(path: string, init: RequestInit | undefined, label: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, { cache: 'no-store', ...init })
  } catch (err) {
    throw new TriggerApiError(label, 0, err instanceof Error ? err.message : String(err), null)
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ErrorEnvelope | null
    throw new TriggerApiError(
      label,
      res.status,
      str(body?.error),
      str(body?.detail),
      cronExtraOf(body),
    )
  }
  return unwrapEnvelope<T>(res, label)
}

const JSON_HEADERS = { 'content-type': 'application/json' }

// ── 纯函数 ─────────────────────────────────────────────────────────────────

/** 调度输入的计费口径（与网关一致：JSON.stringify 后的字符数）。 */
export function scheduleInputChars(input: unknown): number {
  return JSON.stringify(input ?? null)?.length ?? 0
}

/** 运行输入超限的可读原因（自然键 + 参数）；未超限返回 null。 */
export function scheduleInputError(input: string): TextIssue | null {
  const chars = scheduleInputChars(input || null)
  return chars > SCHEDULE_INPUT_MAX_CHARS
    ? {
        key: '运行输入过大（{chars} 字符，上限 {limit}）',
        params: { chars, limit: SCHEDULE_INPUT_MAX_CHARS },
      }
    : null
}

/** cron 的本地快速校验（空 / 超长）；语义是否成立交给网关预览裁决。 */
export function quickCronError(cron: string): TextIssue | null {
  const trimmed = cron.trim()
  if (!trimmed) return { key: '请填写 cron 表达式', params: {} }
  if (trimmed.length > SCHEDULE_CRON_MAX_CHARS)
    return {
      key: 'cron 表达式过长（上限 {limit} 字符）',
      params: { limit: SCHEDULE_CRON_MAX_CHARS },
    }
  return null
}

/** cron 预览的请求键 —— 输入没变就不重发预览（防抖之外的去重）。 */
export function previewKey(cron: string, timezone: string): string {
  return `${cron.trim()}\u0000${timezone.trim()}`
}

/** 浏览器的 IANA 时区（如 Asia/Shanghai）；取不到给空串 = 网关本地时区。 */
export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone ?? ''
  } catch {
    return ''
  }
}

/** 是否存在启用中的调度（画布工具栏「定时」按钮的指示点）。 */
export function hasEnabledSchedule(schedules: readonly Pick<FlowSchedule, 'enabled'>[]): boolean {
  return schedules.some((s) => s.enabled)
}

/** 调度输入的展示文本：字符串原样，其余 JSON 序列化，空值给空串。 */
export function scheduleInputText(input: unknown): string {
  if (input == null) return ''
  if (typeof input === 'string') return input
  try {
    return JSON.stringify(input)
  } catch {
    return String(input)
  }
}

const LAST_STATUSES: readonly ScheduleLastStatus[] = [
  'started',
  'catch_up',
  'skipped',
  'skipped_overlap',
  'skipped_budget',
  'failed',
]

/** 上次触发结果的显示词（自然键 = i18n key）；从未触发为 null。 */
export function scheduleLastStatusLabel(status: FlowSchedule['lastStatus']): string | null {
  if (status === 'started') return '已起跑'
  if (status === 'catch_up') return '补跑'
  if (status === 'skipped' || status === 'skipped_overlap') return '已跳过'
  // 预算这一种不叫「已跳过」：它意味着之后的每一次都会被拦，直到窗口重置或改上限
  if (status === 'skipped_budget') return '预算已超，未起跑'
  if (status === 'failed') return '起跑失败'
  return null
}

/**
 * 「没起跑」的原因说明（自然键 = i18n key），处置各不相同——网关停机期间
 * 错过（去开补跑）/ 上一轮仍在进行（去看上一轮为什么没完）/ 花费上限已到
 * （去「用量与成本」改上限，或等窗口重置）。其余状态无说明。
 */
export function scheduleLastStatusNote(status: FlowSchedule['lastStatus']): string | null {
  if (status === 'skipped') return '（网关停机期间错过，不补跑）'
  if (status === 'skipped_overlap') return '（上一轮仍在进行，没有叠新一轮）'
  if (status === 'skipped_budget') return '（花费已达上限，新的运行暂停起跑）'
  return null
}

/** 网关本地时区的说明（timezone 为空时显示）。 */
export function timezoneLabel(timezone: string, fallback: string): string {
  return timezone.trim() || fallback
}

/** 画布记住的运行目录（`dagents.canvas.runDir`）—— 新建触发源的缺省目录：
 *  与「运行」对话框同一个「运行目录」概念，用户设一次两边生效。取不到给空串。 */
export function rememberedRunDirId(directories: readonly { id: string }[]): string {
  if (typeof window === 'undefined') return ''
  try {
    const remembered = window.localStorage.getItem('dagents.canvas.runDir')
    return remembered && directories.some((d) => d.id === remembered) ? remembered : ''
  } catch {
    return '' // localStorage 不可用 —— 不预选
  }
}

/**
 * 新建触发源（定时 / Webhook）的缺省目录：画布记住的 → 目录清单里的第一个 → 空串。
 * 与「运行」对话框同一条规则（flows-view：无记忆时回落 dirs[0]）。此前这里只认
 * 记忆值，没有记忆就落到「无目录」——Agent 会在网关程序自己的目录里读写文件，
 * 无人值守的运行尤其不该这么起步（2026-12-26 产品走查）。
 */
export function defaultTriggerDirId(directories: readonly { id: string }[]): string {
  return rememberedRunDirId(directories) || directories[0]?.id || ''
}

/**
 * 触发时刻的展示串（MM-DD HH:MM，24 小时制，浏览器 locale）。`timeZone` 非空时
 * 按调度自己的时区显示 —— 网关回的是绝对时刻（ISO），浏览器本地时区与调度
 * 时区不同的话，「0 9 * * *」会显示成别的小时数，对写 cron 的人是误导。
 * 非法时区名（用户还在输入）回落浏览器本地时区。
 */
export function formatTriggerTime(iso: string | null | undefined, timeZone = ''): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const opts: Intl.DateTimeFormatOptions = {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }
  const zone = timeZone.trim()
  try {
    return new Intl.DateTimeFormat(undefined, zone ? { ...opts, timeZone: zone } : opts).format(d)
  } catch {
    return new Intl.DateTimeFormat(undefined, opts).format(d)
  }
}

/**
 * 入站调用示例（curl）。`origin` 只应来自调用方明确给出的提示值 —— console
 * 并不知道网关的对外地址，本机模式以 `http://127.0.0.1:8080` 作示例。
 */
export function buildWebhookCurl(
  path: string,
  origin: string = DEFAULT_GATEWAY_ORIGIN_HINT,
): string {
  const base = origin.trim().replace(/\/+$/, '')
  const url = path.startsWith('http://') || path.startsWith('https://') ? path : `${base}${path}`
  // Idempotency-Key（案例盈利轮 R6）：外部系统的投递是 at-least-once，重试带同一个键
  // 只起跑一次——示例里直接给出这个头，让调用方照着写就不会重复交付。
  return `curl -X POST ${url} -H 'content-type: application/json' -H 'Idempotency-Key: <事件唯一 ID>' -d '{"input":"…"}'`
}

/** 边界归一：网关 schedule 行 → FlowSchedule（字段缺席取空值，布尔强制归一）。 */
export function normalizeSchedule(raw: unknown): FlowSchedule | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  const lastStatus = str(r.lastStatus)
  const catchUp = str(r.catchUp)
  const overlap = str(r.overlap)
  return {
    id: r.id,
    flowId: str(r.flowId) ?? '',
    name: str(r.name) ?? '',
    cron: str(r.cron) ?? '',
    timezone: str(r.timezone) ?? '',
    input: r.input ?? null,
    directoryId: str(r.directoryId),
    enabled: r.enabled === true,
    nextRunAt: str(r.nextRunAt),
    lastRunAt: str(r.lastRunAt),
    lastRunId: str(r.lastRunId),
    lastStatus: LAST_STATUSES.find((s) => s === lastStatus) ?? null,
    lastError: str(r.lastError),
    // 两条交付策略缺席（更旧的网关）/ 异常值一律回落缺省，与网关读侧同款
    catchUp: catchUp === 'run_once' ? 'run_once' : 'skip',
    overlap: overlap === 'allow' ? 'allow' : 'skip',
    createdAt: str(r.createdAt) ?? '',
    updatedAt: str(r.updatedAt) ?? '',
  }
}

/** 边界归一：网关 webhook 行 → FlowWebhook；token/path 只在回包带了才带上。 */
export function normalizeWebhook(raw: unknown): FlowWebhook | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  return {
    flowId: str(r.flowId) ?? '',
    enabled: r.enabled === true,
    directoryId: str(r.directoryId),
    lastTriggeredAt: str(r.lastTriggeredAt),
    createdAt: str(r.createdAt) ?? '',
    updatedAt: str(r.updatedAt) ?? '',
    ...(str(r.token) ? { token: str(r.token)! } : {}),
    ...(str(r.path) ? { path: str(r.path)! } : {}),
  }
}

/**
 * 新建请求体。名称 / 时区空串照送（网关 zod 给的默认值就是空串）；运行输入
 * 留空则不带字段（起跑时 `input: null`，运行入口按无输入处理）。
 */
export function buildScheduleBody(input: ScheduleInput): Record<string, unknown> {
  const text = input.input ?? ''
  return {
    cron: input.cron.trim(),
    name: (input.name ?? '').trim(),
    timezone: (input.timezone ?? '').trim(),
    ...(text.trim() ? { input: text } : {}),
    directoryId: input.directoryId || null,
    enabled: input.enabled ?? true,
    catchUp: input.catchUp ?? 'skip',
    overlap: input.overlap ?? 'skip',
  }
}

/**
 * 更新请求体：只带显式提供的字段（PATCH 语义 —— 漏发的字段网关保持原值，
 * 所以绝不能用新建体的「补默认值」形态，否则一次启用开关就会抹掉名称/时区/目录）。
 */
export function buildSchedulePatch(patch: SchedulePatch): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (patch.cron !== undefined) out.cron = patch.cron.trim()
  if (patch.name !== undefined) out.name = patch.name.trim()
  if (patch.timezone !== undefined) out.timezone = patch.timezone.trim()
  // 输入清空 = 显式送空串（运行入口把空串与缺席同等对待）
  if (patch.input !== undefined) out.input = patch.input
  if (patch.directoryId !== undefined) out.directoryId = patch.directoryId || null
  if (patch.enabled !== undefined) out.enabled = patch.enabled
  if (patch.catchUp !== undefined) out.catchUp = patch.catchUp
  if (patch.overlap !== undefined) out.overlap = patch.overlap
  return out
}

// ── 客户端 ─────────────────────────────────────────────────────────────────

const schedulesPath = (flowId: string): string =>
  `/api/workflows/${encodeURIComponent(flowId)}/schedules`
const webhookPath = (flowId: string): string =>
  `/api/workflows/${encodeURIComponent(flowId)}/webhook`
const schedulePath = (id: string): string => `/api/schedules/${encodeURIComponent(id)}`

export async function listSchedules(flowId: string, signal?: AbortSignal): Promise<FlowSchedule[]> {
  const data = await request<{ schedules?: unknown }>(
    schedulesPath(flowId),
    { signal },
    'schedule list',
  )
  return (Array.isArray(data?.schedules) ? data.schedules : [])
    .map(normalizeSchedule)
    .filter((s): s is FlowSchedule => s != null)
}

export async function createSchedule(flowId: string, body: ScheduleInput): Promise<FlowSchedule> {
  const data = await request<{ schedule?: unknown }>(
    schedulesPath(flowId),
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(buildScheduleBody(body)) },
    'schedule create',
  )
  const schedule = normalizeSchedule(data?.schedule)
  if (!schedule) throw new TriggerApiError('schedule create', 200, null, null)
  return schedule
}

/** cron 即时预览。非法表达式网关回 200 + `valid:false`（不是错误）。 */
export async function previewCron(
  cron: string,
  timezone = '',
  signal?: AbortSignal,
): Promise<CronPreview> {
  const data = await request<{
    valid?: unknown
    next?: unknown
    error?: unknown
    code?: unknown
    reason?: unknown
    params?: unknown
    detail?: unknown
  }>(
    '/api/schedules/preview',
    {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ cron: cron.trim(), timezone: timezone.trim() }),
      signal,
    },
    'cron preview',
  )
  const next = Array.isArray(data?.next)
    ? data.next.filter((v): v is string => typeof v === 'string')
    : []
  const code = str(data?.code)
  return {
    valid: data?.valid === true && next.length > 0,
    next,
    error: str(data?.error),
    code:
      code === 'invalid_timezone' || code === 'invalid_cron' || code === 'never_triggers'
        ? code
        : undefined,
    reason: str(data?.reason),
    params: normalizeParams(data?.params),
    detail: str(data?.detail),
  }
}

export async function updateSchedule(id: string, patch: SchedulePatch): Promise<FlowSchedule> {
  const data = await request<{ schedule?: unknown }>(
    schedulePath(id),
    {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: JSON.stringify(buildSchedulePatch(patch)),
    },
    'schedule update',
  )
  const schedule = normalizeSchedule(data?.schedule)
  if (!schedule) throw new TriggerApiError('schedule update', 200, null, null)
  return schedule
}

export async function deleteSchedule(id: string): Promise<void> {
  await request<{ id?: string; deleted?: boolean }>(
    schedulePath(id),
    { method: 'DELETE' },
    'schedule delete',
  )
}

/** 未配置时返回 null（网关回 `{ webhook: null }`）。 */
export async function getWebhook(
  flowId: string,
  signal?: AbortSignal,
): Promise<FlowWebhook | null> {
  const data = await request<{ webhook?: unknown }>(webhookPath(flowId), { signal }, 'webhook get')
  return normalizeWebhook(data?.webhook)
}

/** 启用 / 停用 / 改目录；首次配置或 `rotate` 时回包带一次性的 token + path。 */
export async function putWebhook(flowId: string, body: WebhookPutBody): Promise<FlowWebhook> {
  const data = await request<{ webhook?: unknown }>(
    webhookPath(flowId),
    { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(body) },
    'webhook put',
  )
  const webhook = normalizeWebhook(data?.webhook)
  if (!webhook) throw new TriggerApiError('webhook put', 200, null, null)
  return webhook
}

export async function deleteWebhook(flowId: string): Promise<void> {
  await request<{ flowId?: string; deleted?: boolean }>(
    webhookPath(flowId),
    { method: 'DELETE' },
    'webhook delete',
  )
}
