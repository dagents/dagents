/**
 * flow-card-result.ts —— 流程卡片「以结果为中心」那一行的数据边界与文案纯函数
 * （2026-12-26 首页以结果为中心）。
 *
 * 数据来自 POST /api/runs/summary 的每一行（网关 routes/runs.ts）：
 *   - latestOutput*：最近一次**留下产出**的运行 + 两行预览（最新一次失败时仍
 *     指向更早那次有产出的——状态徽章与「上次产出」各说各的）；
 *   - 触发源：启用调度里最早的游标（nextRunAt）与它的名字 / cron / 时区，
 *     Webhook 是否启用。
 * 旧网关、或摘要接口没带这些字段时一律归一成 null / 零值——卡片不加这一行，
 * 不报错、不摆占位骨架（摘要失败不阻塞列表是既有口径）。
 *
 * 「下次」的说法按调度自己的时区算日历（与定时对话框的 formatTriggerTime 同
 * 一个时区口径）：今天 / 明天 / 本周内给星期，再远给日期。
 */
import { formatTriggerTime } from '@/lib/flow-triggers'

type TFn = (key: string, params?: Record<string, string | number>) => string

export interface FlowLatestOutput {
  runId: string
  /** 产出时间（ISO）；网关没给 = null，卡片不显示相对时间。 */
  at: string | null
  preview: string
}

export interface FlowTriggerInfo {
  /** 启用中的调度数（停用的不算——它不会起跑）。 */
  scheduleCount: number
  /** 游标最早的那条调度（卡片上显示它的名字，悬停说明带 cron 与时区）。 */
  scheduleName: string | null
  scheduleCron: string | null
  /** IANA 时区名；空 / null = 网关进程本地时区。 */
  scheduleTimezone: string | null
  /** 启用调度里最早的游标；没有启用中的调度 = null。 */
  nextRunAt: string | null
  webhookEnabled: boolean
  /**
   * 启用中的调度最近一次「没起来」（起跑失败 / 花费已达上限被跳过 / 上一轮没完被重叠
   * 保护跳过）。null = 上次正常。挑刺客户第 3 轮：预算超限、起跑失败此前只在画布的
   * 定时对话框里可见，首页毫无痕迹。
   */
  scheduleIssue: FlowScheduleIssue | null
}

export interface FlowScheduleIssue {
  status: 'failed' | 'skipped_budget' | 'skipped_overlap'
  /** 网关记下的原因（可能是中文原文）；没有 = null。 */
  error: string | null
  /** 那次触发的时间（ISO）；没有 = null。 */
  at: string | null
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
}

function nonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

function isoOrNull(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null
  return Number.isNaN(new Date(v).getTime()) ? null : v
}

/** 边界归一：摘要行 → 上次产出。没有可点的运行、或预览是空的 → null。 */
export function normalizeLatestOutput(raw: unknown): FlowLatestOutput | null {
  const r = asRecord(raw)
  const runId = nonEmptyString(r.latestOutputRunId)
  const preview = nonEmptyString(r.latestOutputPreview)?.trim() ?? ''
  if (!runId || !preview) return null
  return { runId, at: isoOrNull(r.latestOutputAt), preview }
}

/** 边界归一：摘要行 → 触发源。字段缺席 / 类型不对一律取零值。 */
export function normalizeTriggerInfo(raw: unknown): FlowTriggerInfo {
  const r = asRecord(raw)
  return {
    scheduleCount: Math.max(0, Math.trunc(Number(r.scheduleCount) || 0)),
    scheduleName: nonEmptyString(r.scheduleName),
    scheduleCron: nonEmptyString(r.scheduleCron),
    scheduleTimezone: nonEmptyString(r.scheduleTimezone),
    nextRunAt: isoOrNull(r.nextRunAt),
    webhookEnabled: r.webhookEnabled === true,
    scheduleIssue: normalizeScheduleIssue(r),
  }
}

function normalizeScheduleIssue(r: Record<string, unknown>): FlowScheduleIssue | null {
  const status = r.scheduleLastStatus
  if (status !== 'failed' && status !== 'skipped_budget' && status !== 'skipped_overlap')
    return null
  return { status, error: nonEmptyString(r.scheduleLastError), at: isoOrNull(r.scheduleLastRunAt) }
}

/** 等人应答的运行（2026-12-29 产品走查第 1 轮 P1-3）：最近一条的 id + 条数。 */
export interface FlowAwaitingInfo {
  runId: string | null
  count: number
}

/** 边界归一：摘要行 → 等待输入。没有 awaiting_input 的运行 → null（卡片不出标签）。 */
export function normalizeAwaiting(raw: unknown): FlowAwaitingInfo | null {
  const r = asRecord(raw)
  const count = Math.max(0, Math.trunc(Number(r.awaitingCount) || 0))
  if (count === 0) return null
  return { runId: nonEmptyString(r.awaitingRunId), count }
}

/** 「等待输入」标签：一句 + 悬停说明。 */
export function awaitingText(info: FlowAwaitingInfo, t: TFn): { label: string; title: string } {
  return {
    label: info.count > 1 ? t('{n} 条运行在等你应答', { n: info.count }) : t('有运行在等你应答'),
    title: t('流程停在「等待输入」——应答后它会从这里接着跑；不去应答，24 小时后自动结束'),
  }
}

/** 「上次没起来」的说法：标签一句 + 悬停说明（预算的那种给本地化人话，起跑失败给网关原文）。 */
export function scheduleIssueText(
  issue: FlowScheduleIssue,
  t: TFn,
): { label: string; title: string } {
  if (issue.status === 'skipped_budget') {
    return {
      label: t('上次没起来 · 花费已达上限'),
      title: t('上一次定时触发被花费上限拦下了，没有起跑；上限在「设置 → 用量与成本」里调整'),
    }
  }
  if (issue.status === 'skipped_overlap') {
    // 产品经理走查第 1 轮 P3-8：重叠保护跳过 = 这一期没交付，和失败同级的事实——
    // 此前琥珀标签只认 failed / skipped_budget，首页对它毫无表示
    return {
      label: t('上次跳过 · 上一轮没跑完'),
      title: t(
        '上一次定时触发时上一轮还没结束（含在等你应答），重叠保护没有起新的一轮；想每期都跑就在定时对话框里关掉重叠保护或拉长间隔',
      ),
    }
  }
  return { label: t('上次起跑失败'), title: issue.error ?? t('上一次定时触发没能起跑') }
}

/** 有没有任何值得说的触发源（都没有就不渲染那一组标签）。 */
export function hasTriggerInfo(info: FlowTriggerInfo | null | undefined): boolean {
  return !!info && (info.scheduleCount > 0 || info.webhookEnabled)
}

export type NextRunWhen =
  /** 游标已到：调度器 30 秒一拍，下一拍认领。 */
  | { kind: 'due' }
  | { kind: 'today'; time: string }
  | { kind: 'tomorrow'; time: string }
  | { kind: 'weekday'; weekday: string; time: string }
  | { kind: 'date'; text: string }

interface ZoneParts {
  /** `YYYY-MM-DD`（该时区的日历日） */
  date: string
  /** `HH:MM`（24 小时制） */
  time: string
  weekday: string
}

function zoneParts(d: Date, timeZone: string): ZoneParts {
  const opts: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }
  const zone = timeZone.trim()
  let fmt: Intl.DateTimeFormat
  try {
    fmt = new Intl.DateTimeFormat(undefined, zone ? { ...opts, timeZone: zone } : opts)
  } catch {
    fmt = new Intl.DateTimeFormat(undefined, opts)
  }
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    fmt.formatToParts(d).find((p) => p.type === type)?.value ?? ''
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    time: `${get('hour')}:${get('minute')}`,
    weekday: get('weekday'),
  }
}

/**
 * 「下次什么时候」按调度时区的日历归类。`now` 由调用方传入（卡片每分钟对一次
 * 表）——纯函数，单测不必拨系统时间。
 */
export function nextRunWhen(iso: string, now: number, timeZone = ''): NextRunWhen {
  const at = new Date(iso).getTime()
  const target = zoneParts(new Date(at), timeZone)
  // 留一分钟余量：游标是秒精度、卡片是一分钟对一次表，别在到点前显示「已到点」
  if (at <= now + 60_000) return { kind: 'due' }
  if (target.date === zoneParts(new Date(now), timeZone).date)
    return { kind: 'today', time: target.time }
  if (target.date === zoneParts(new Date(now + 86_400_000), timeZone).date) {
    return { kind: 'tomorrow', time: target.time }
  }
  if (at - now < 7 * 86_400_000)
    return { kind: 'weekday', weekday: target.weekday, time: target.time }
  return { kind: 'date', text: `${target.date.slice(5)} ${target.time}` }
}

/** 「下次 {when}」里的 {when}。 */
export function nextRunWhenLabel(when: NextRunWhen, t: TFn): string {
  switch (when.kind) {
    case 'due':
      return ''
    case 'today':
      return t('今天 {time}', { time: when.time })
    case 'tomorrow':
      return t('明天 {time}', { time: when.time })
    case 'weekday':
      return t('{weekday} {time}', { weekday: when.weekday, time: when.time })
    case 'date':
      return when.text
  }
}

/** 定时标签的悬停说明：哪条调度、什么表达式、哪个时区、下次的完整时刻。 */
export function scheduleTitle(info: FlowTriggerInfo, t: TFn): string {
  const zone = info.scheduleTimezone || ''
  const cron = info.scheduleCron ? `${info.scheduleCron}（${zone || t('网关本地时区')}）` : ''
  const head = [info.scheduleName, cron].filter(Boolean).join(' · ')
  const next = info.nextRunAt ? `${t('下次运行')} ${formatTriggerTime(info.nextRunAt, zone)}` : ''
  return [head, next].filter(Boolean).join(' · ') || t('定时')
}
