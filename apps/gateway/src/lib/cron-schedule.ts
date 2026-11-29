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

/** 表达式可解析则返回 null，否则返回给用户看的错误原因。 */
export function describeCronError(expr: string, timezone = ''): string | null {
  try {
    void nextCronRuns(expr, new Date(), 1, timezone)
    return null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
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
