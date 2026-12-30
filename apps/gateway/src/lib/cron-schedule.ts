/**
 * cron-schedule.ts —— 调度表达式的时间推算单源（croner 封装）。
 *
 * 只用 croner 的「推算」能力（nextRun / nextRuns），不让它排任何定时器：
 * 每个表达式建一个 paused、无回调的 Cron 实例——不注册到 scheduledJobs、
 * 不持有句柄，用完即弃。真正的触发由 lib/scheduler.ts 的 DB 游标驱动
 * （tick → 到期 → 原子认领 → 起跑），这样重启/多实例/停用都有确定语义。
 *
 * 时区：空串 = 网关进程本地时区；否则必须是 IANA 名称（Asia/Shanghai）。
 */
import { Cron } from 'croner'

/** 表达式可解析则返回 null，否则返回 croner 的原始报错（英文；给日志 / detail 用）。 */
export function describeCronError(expr: string, timezone = ''): string | null {
  try {
    void nextCronRuns(expr, new Date(), 1, timezone)
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}

export type CronIssueCode = 'invalid_timezone' | 'invalid_cron'
export type CronField = 'minute' | 'hour' | 'day' | 'month' | 'weekday'
/**
 * 表达式错在哪一种：段数 / 字段越界 / 认不了的字符 / 空段 / 范围反了 / 步长写法 /
 * 不支持的写法 / 认不出。控制台按它出译文（不必反解 message）。
 */
export type CronIssueReason =
  | 'parts_count'
  | 'field_range'
  | 'illegal_chars'
  | 'empty_entry'
  | 'range_order'
  | 'bad_step'
  | 'unsupported_syntax'
  | 'unparseable'

/** 五个字段各自允许的取值范围（weekday 的 0 与 7 都是周日）。 */
export const CRON_FIELD_RANGES: Record<CronField, { min: number; max: number }> = {
  minute: { min: 0, max: 59 },
  hour: { min: 0, max: 23 },
  day: { min: 1, max: 31 },
  month: { min: 1, max: 12 },
  weekday: { min: 0, max: 7 },
}

/** 校验结果里给译文用的参数（按 reason 取用，其余缺席）。 */
export interface CronIssueParams {
  /** parts_count：表达式现在有几段。 */
  count?: number
  /** field_range：哪个字段。 */
  field?: CronField
  /** illegal_chars：第几段（1 起）。 */
  index?: number
  /** illegal_chars / range_order / bad_step / unsupported_syntax：出错的那一段原文。 */
  text?: string
  /** invalid_timezone：不认识的时区名。 */
  timezone?: string
}

/**
 * 表达式 / 时区的校验结果：`code` + `reason` + `params` 供控制台出本地化译文，
 * `message` 是中文人话（日志 / 不认 reason 的旧控制台兜底），`detail` 是库的英文原文。
 */
export interface CronIssue {
  code: CronIssueCode
  reason: CronIssueReason
  params: CronIssueParams
  message: string
  detail?: string
}

const CRON_FIELD_ZH: Record<CronField, string> = {
  minute: '分钟',
  hour: '小时',
  day: '日',
  month: '月',
  weekday: '星期',
}

/** croner 报错里的字段名 → 五字段之一（它有 day of week / dayOfWeek / weekday 三种拼法）。 */
const CRON_FIELD_ALIASES: Record<string, CronField> = {
  minute: 'minute',
  hour: 'hour',
  day: 'day',
  month: 'month',
  dayofweek: 'weekday',
  weekday: 'weekday',
}

/**
 * 中文人话（控制台的中文词条是同一句；两边各一份是为了网关日志与不认 reason 的
 * 旧控制台都不依赖界面语言）。
 */
function cronIssueMessage(reason: CronIssueReason, p: CronIssueParams): string {
  switch (reason) {
    case 'parts_count':
      return `表达式要正好 5 段（分 时 日 月 周），用空格隔开——现在是 ${p.count ?? 0} 段；如「0 9 * * mon-fri」`
    case 'field_range': {
      const field = p.field ?? 'minute'
      const range = CRON_FIELD_RANGES[field]
      return `${CRON_FIELD_ZH[field]}字段超出范围（允许 ${range.min}–${range.max}）`
    }
    case 'illegal_chars':
      return `第 ${p.index ?? 0} 段「${p.text ?? ''}」有认不了的字符`
    case 'empty_entry':
      return '有一段是空的——多半是结尾多了逗号或空格'
    case 'range_order':
      return `范围的起点比终点大：「${p.text ?? ''}」`
    case 'bad_step':
      return `步长要写在通配符或范围上（如 */5、0-30/5），不能写「${p.text ?? ''}」`
    case 'unsupported_syntax':
      return `这种写法不支持：「${p.text ?? ''}」`
    default:
      return '表达式解析不了——请按「分 时 日 月 周」五段写，如「*/10 * * * *」'
  }
}

/** 把 croner 的英文报错归到一种 reason（认不出的模式 → unparseable，原文留在 detail）。 */
function classifyCronError(
  expr: string,
  raw: string,
): { reason: CronIssueReason; params: CronIssueParams } {
  const parts = expr.trim().split(/\s+/)
  if (/space separated parts/i.test(raw)) {
    return { reason: 'parts_count', params: { count: parts.length } }
  }
  const field =
    /Invalid value for (minute|hour|day of week|dayOfWeek|day_of_week|weekday|day|month)\b/i.exec(
      raw,
    )
  if (field) {
    return {
      reason: 'field_range',
      params: {
        field: CRON_FIELD_ALIASES[field[1].toLowerCase().replace(/[_ ]/g, '')] ?? 'weekday',
      },
    }
  }
  const entry = /entry (?:(\d+)|\w+) \(([^)]*)\) (contains illegal characters|is empty)/i.exec(raw)
  if (entry) {
    if (/is empty/i.test(entry[3])) return { reason: 'empty_entry', params: { text: entry[2] } }
    // croner 的 entry 序号按「补了秒位的数组」数：五段表达式的第 1 段是 entry 1，
    // 六 / 七段（自带秒位）才是 entry + 1
    const index = Number(entry[1])
    const segment = parts.length === 5 ? index : index + 1
    return {
      reason: 'illegal_chars',
      params: { index: segment, text: entry[2] || (parts[segment - 1] ?? '') },
    }
  }
  const quoted = /'([^']*)'/.exec(raw)?.[1] ?? ''
  if (/From value is larger than to value/i.test(raw)) {
    return { reason: 'range_order', params: { text: quoted } }
  }
  if (/stepping with numeric prefix/i.test(raw)) {
    return { reason: 'bad_step', params: { text: quoted } }
  }
  if (/Syntax error|illegal nth weekday|illegal lower range/i.test(raw)) {
    return {
      reason: 'unsupported_syntax',
      params: { text: quoted || raw.replace(/^.*?Syntax error,?\s*/i, '') },
    }
  }
  return { reason: 'unparseable', params: {} }
}

/**
 * 校验表达式 + 时区（2026-12-28，挑刺客户第 3 轮）：此前把 croner 的英文异常
 * （还是三层 Original error 嵌套的）原样递给对话框，坏时区还被标成「cron 表达式
 * 非法」——先验时区、再验表达式，各给 code 与一句怎么办。
 */
export function validateCron(expr: string, timezone = ''): CronIssue | null {
  if (!isValidTimezone(timezone)) {
    const params: CronIssueParams = { timezone }
    return {
      code: 'invalid_timezone',
      reason: 'unparseable',
      params,
      message: `时区名不认识：「${timezone}」。要填 IANA 名称（如 Asia/Shanghai），留空 = 网关本地时区`,
    }
  }
  try {
    void nextCronRuns(expr, new Date(), 1, timezone)
    return null
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    const { reason, params } = classifyCronError(expr, detail)
    return {
      code: 'invalid_cron',
      reason,
      params,
      message: cronIssueMessage(reason, params),
      detail,
    }
  }
}

/** 时区名是否有效（Intl 认不认）。空串恒有效（= 本地时区）。 */
export function isValidTimezone(timezone: string): boolean {
  if (timezone === '') return true
  try {
    void new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date())
    return true
  } catch {
    return false
  }
}

/**
 * 从 `from` 之后（不含）起的前 n 次触发时刻。表达式非法 / 时区非法时抛错
 * ——调用方要么事先用 describeCronError 校验过，要么就该让它响亮失败。
 */
export function nextCronRuns(expr: string, from: Date, count: number, timezone = ''): Date[] {
  const job = new Cron(expr, { paused: true, ...(timezone ? { timezone } : {}) })
  try {
    return job.nextRuns(count, from)
  } finally {
    job.stop()
  }
}

/** 下一次触发时刻（null = 永不触发，例如 cron 不可达的日期组合）。 */
export function nextCronRun(expr: string, from: Date, timezone = ''): Date | null {
  return nextCronRuns(expr, from, 1, timezone)[0] ?? null
}
