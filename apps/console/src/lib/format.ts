/**
 * Shared formatting utilities — single source for time / token / byte / id
 * formatting across the console. Before this module each view carried its own
 * copy (three timeAgo ladders, raw UTC slice bugs); new code must import from
 * here instead of redefining local helpers.
 *
 * `formatTokens` 是 token 计数的唯一格式器（小写 k、M 档）。挑刺客户第 5 轮：这里曾躺着
 * 一个没人用的「大写 K、无 M 档」版本，而真正在跑的另有两套（用量页一套、轨迹徽章一套——
 * 徽章把 180 万显示成 `1800.0k`）。现在用量页（经 usage-summary 的 re-export）与徽章
 * （`formatTokensBadge`）都走这一个。
 *
 * All time helpers parse ISO strings and render in the *user's local
 * timezone* — never slice raw ISO strings (that shows UTC and drifts by the
 * UTC offset).
 */

type TFn = (key: string, params?: Record<string, string | number>) => string

/**
 * 本地日期部分：同年内只给「月-日」（紧凑），**跨年才带年份**——保留期关掉
 * （`DAGENTS_RETENTION_DAYS=0`）的实例里，去年 12 月的运行与今年 12 月的运行不能长得
 * 一样（挑刺客户第 5 轮 P3-8）。
 */
function localDatePart(d: Date): string {
  const sameYear = d.getFullYear() === new Date().getFullYear()
  return d.toLocaleDateString(
    [],
    sameYear
      ? { month: '2-digit', day: '2-digit' }
      : { year: 'numeric', month: '2-digit', day: '2-digit' },
  )
}

/** 本地时间部分（24 小时制）。 */
function localTimePart(d: Date): string {
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
}

/** Local date + HH:MM for run/log tables (date omitted same-day is NOT
 * desired here — run history spans days, keep the date; other years add the year). */
export function formatDateTime(dateStr: string): string {
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return dateStr
  // hourCycle h23（PRD FR-10）：空 locale 数组会回落浏览器默认，实测解析成
  // 12 小时制 —— 中文界面出现「09:04 PM」。统一 24 小时制。
  return `${localDatePart(d)} ${localTimePart(d)}`
}

/** Absolute ISO + local string for hover titles on relative times. */
export function timeTitle(iso: string): string {
  return `${new Date(iso).toLocaleString()}`
}

/**
 * Unified relative-time ladder: 刚刚 → n 分钟前 → n 小时前 → n 天前 (≤7d) →
 * absolute MM-DD HH:MM. Older-than-a-week falls back to an absolute stamp
 * because "30 天前" carries no actionable information. 跨年的绝对时间带年份。
 */
export function timeAgo(dateStr: string | null, t: TFn): string {
  if (!dateStr) return '—'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return '—'
  const diff = Date.now() - d.getTime()
  if (diff < 60_000) return t('刚刚')
  if (diff < 3_600_000) return t('{n} 分钟前', { n: Math.floor(diff / 60_000) })
  if (diff < 86_400_000) return t('{n} 小时前', { n: Math.floor(diff / 3_600_000) })
  if (diff < 7 * 86_400_000) return t('{n} 天前', { n: Math.floor(diff / 86_400_000) })
  return `${localDatePart(d)} ${localTimePart(d)}`
}

/**
 * Token counts with k / M suffixes（12,340 → 「12.3k」、1,800,000 → 「1.8M」）；0 → 「0」；
 * null / undefined / 非有限 → '—'.
 */
export function formatTokens(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value < 1000) return String(Math.round(value))
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k`
  return `${(value / 1_000_000).toFixed(1)}M`
}

/** Durations: sub-second in ms, seconds to 1m, then minutes with one decimal. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${(ms / 60_000).toFixed(1)}m`
}

/** Byte sizes with KB/MB tiers. */
export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

/** Middle-truncate long ids so head and tail stay identifiable. */
export function truncateMiddle(id: string, head = 8, tail = 4): string {
  if (id.length <= head + tail + 1) return id
  return `${id.slice(0, head)}…${id.slice(-tail)}`
}
