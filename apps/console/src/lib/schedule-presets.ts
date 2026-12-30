/**
 * schedule-presets.ts —— 定时触发的「重复方式」与 cron 表达式之间的换算（纯函数）。
 *
 * 产品走查（2026-12-26）：定时对话框只有一格 cron 表达式。会写 cron 的人不需要
 * 帮助，不会写的人面对「0 9 * * *」只能去查资料。这里把最常见的三种重复方式
 * （每天某个时刻 / 每周某几天 / 每隔 N 小时或分钟）与五字段 cron 互转：
 *
 *   - `presetToCron`：选择 → 表达式（控件每次变化都调，写回 cron 输入框）；
 *   - `cronToPreset`：表达式 → 选择（输入框每次变化都调，决定哪一项亮着）。
 *
 * 「重复方式」因此不是第二份状态，而是 cron 表达式的派生视图：手改表达式时
 * 选中的方式自动跟着变，对不上任何预设就是「自定义」。表达式始终是唯一真相，
 * 提交 / 预览 / 校验都还是走原来那一条路。
 *
 * 只认五字段 cron（croner 的模式）。星期按 cron 的约定：0 = 周日，1 = 周一 …
 * 6 = 周六（界面按周一到周日排列，见 WEEKDAYS_MONDAY_FIRST）。
 */

/** cron 的星期取值：0 = 周日。 */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6

export interface DailyPreset {
  kind: 'daily'
  /** `HH:MM`，24 小时制。 */
  time: string
}

export interface WeeklyPreset {
  kind: 'weekly'
  weekdays: Weekday[]
  time: string
}

export interface IntervalPreset {
  kind: 'interval'
  every: number
  unit: 'hours' | 'minutes'
}

export interface CustomPreset {
  kind: 'custom'
}

export type SchedulePreset = DailyPreset | WeeklyPreset | IntervalPreset | CustomPreset
export type PresetKind = SchedulePreset['kind']

/** 界面里的星期顺序：周一 → 周日。 */
export const WEEKDAYS_MONDAY_FIRST: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 0]

/** 星期的中文名。值是中文，作 i18n 的自然键——渲染处 `t(WEEKDAY_LABEL[d])`。 */
export const WEEKDAY_LABEL: Record<Weekday, string> = {
  0: '周日',
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
}

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/

function parseTime(time: string): { hour: number; minute: number } | null {
  const m = TIME_RE.exec(time.trim())
  if (!m) return null
  return { hour: Number(m[1]), minute: Number(m[2]) }
}

function isWeekday(value: number): value is Weekday {
  return Number.isInteger(value) && value >= 0 && value <= 6
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 选择 → 表达式。返回 null = 这组选择还凑不出合法表达式（没选星期、时间清空了…）。 */
export function presetToCron(preset: SchedulePreset): string | null {
  switch (preset.kind) {
    case 'daily': {
      const t = parseTime(preset.time)
      return t ? `${t.minute} ${t.hour} * * *` : null
    }
    case 'weekly': {
      const t = parseTime(preset.time)
      const days = [...new Set(preset.weekdays.filter(isWeekday))].sort((a, b) => a - b)
      if (!t || days.length === 0) return null
      return `${t.minute} ${t.hour} * * ${days.join(',')}`
    }
    case 'interval': {
      if (!Number.isInteger(preset.every) || preset.every < 1) return null
      if (preset.every > (preset.unit === 'minutes' ? 59 : 23)) return null
      return preset.unit === 'minutes' ? `*/${preset.every} * * * *` : `0 */${preset.every} * * *`
    }
    case 'custom':
      return null
  }
}

/**
 * 表达式 → 选择。认得出的四种形状（星号 = 任意值，步长 = 「每 N」）：
 *   分 时 * * *         每天
 *   分 时 * * d[,d…]    每周（d 是 0–6 的列表，不含区间与 7）
 *   分钟位步长 N        每隔 N 分钟（其余位是星号）
 *   0 时位步长 N        每隔 N 小时（从整点 0 起）
 * 其余一律「自定义」——宁可少认，不要把用户的表达式改写成别的东西。空串也是自定义。
 */
export function cronToPreset(cron: string): SchedulePreset {
  const expr = cron.trim().replace(/\s+/g, ' ')
  if (!expr) return { kind: 'custom' }

  // cron 的前两位是「分 时」——HH:MM 里小时在后一位
  let m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(expr)
  if (m) {
    const time = `${pad(Number(m[2]))}:${pad(Number(m[1]))}`
    return parseTime(time) ? { kind: 'daily', time } : { kind: 'custom' }
  }

  m = /^(\d{1,2}) (\d{1,2}) \* \* ([0-6](?:,[0-6])*)$/.exec(expr)
  if (m) {
    const time = `${pad(Number(m[2]))}:${pad(Number(m[1]))}`
    if (!parseTime(time)) return { kind: 'custom' }
    const days = [...new Set(m[3].split(',').map(Number))].filter(isWeekday).sort((a, b) => a - b)
    return { kind: 'weekly', weekdays: days, time }
  }

  m = /^\*\/(\d{1,2}) \* \* \* \*$/.exec(expr)
  if (m) {
    const every = Number(m[1])
    if (every >= 1 && every <= 59) return { kind: 'interval', every, unit: 'minutes' }
  }

  m = /^0 \*\/(\d{1,2}) \* \* \*$/.exec(expr)
  if (m) {
    const every = Number(m[1])
    if (every >= 1 && every <= 23) return { kind: 'interval', every, unit: 'hours' }
  }

  return { kind: 'custom' }
}
