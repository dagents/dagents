/**
 * cron-schedule —— croner 推算封装：表达式校验、时区校验、未来触发时刻。
 */
import { describe, it, expect } from 'vitest'
import {
  describeCronError,
  validateCron,
  isValidTimezone,
  nextCronRun,
  nextCronRuns,
} from '../lib/cron-schedule.js'

const T = (iso: string): Date => new Date(iso)

describe('nextCronRuns', () => {
  it('每 5 分钟：从参考时刻之后（不含）起逐次推算', () => {
    const runs = nextCronRuns('*/5 * * * *', T('2026-11-29T10:02:00Z'), 3)
    expect(runs.map((d) => d.toISOString())).toEqual([
      '2026-11-29T10:05:00.000Z',
      '2026-11-29T10:10:00.000Z',
      '2026-11-29T10:15:00.000Z',
    ])
  })

  it('工作日 9 点（IANA 时区）：周六起算 → 下周一/二/三', () => {
    const runs = nextCronRuns('0 9 * * mon-fri', T('2026-11-28T16:00:00Z'), 3, 'Asia/Shanghai')
    expect(runs.map((d) => d.toISOString())).toEqual([
      '2026-11-30T01:00:00.000Z',
      '2026-12-01T01:00:00.000Z',
      '2026-12-02T01:00:00.000Z',
    ])
  })

  it('同一表达式、不同时区 → 不同的绝对时刻', () => {
    const from = T('2026-11-29T12:00:00Z')
    const ny = nextCronRun('0 9 * * *', from, 'America/New_York')
    const tokyo = nextCronRun('0 9 * * *', from, 'Asia/Tokyo')
    expect(ny!.toISOString()).toBe('2026-11-29T14:00:00.000Z')
    expect(tokyo!.toISOString()).toBe('2026-11-30T00:00:00.000Z')
  })

  it('非法表达式抛错（调用方须事先校验）', () => {
    expect(() => nextCronRuns('not a cron', new Date(), 1)).toThrow()
    expect(() => nextCronRuns('99 * * * *', new Date(), 1)).toThrow(/minute/)
  })

  it('控制台「重复方式」选择器生成的四种形状 croner 都认，且时刻语义正确（2026-12-26）', () => {
    // 起算点 2026-12-26（周六）00:00 上海时间；星期位用数字列表（1 = 周一、3 = 周三）
    const from = T('2026-12-25T16:00:00Z')
    const next = (cron: string): string | undefined =>
      nextCronRun(cron, from, 'Asia/Shanghai')?.toISOString()
    expect(next('30 18 * * *')).toBe('2026-12-26T10:30:00.000Z') // 当天 18:30
    expect(next('0 8 * * 1,3')).toBe('2026-12-28T00:00:00.000Z') // 下周一 08:00
    expect(next('*/15 * * * *')).toBe('2026-12-25T16:15:00.000Z') // 15 分钟后
    expect(next('0 */6 * * *')).toBe('2026-12-25T22:00:00.000Z') // 当天 06:00
  })
})

describe('describeCronError', () => {
  it('合法表达式 → null；非法 → 带原因的文案', () => {
    expect(describeCronError('*/5 * * * *')).toBeNull()
    expect(describeCronError('0 9 * * mon-fri', 'Asia/Shanghai')).toBeNull()
    expect(describeCronError('every tuesday')).toMatch(/invalid/i)
    expect(describeCronError('61 * * * *')).toMatch(/minute/i)
  })

  it('非法时区同样报错（而不是静默按本地时区跑）', () => {
    expect(describeCronError('0 9 * * *', 'Mars/Olympus_Mons')).toBeTruthy()
  })
})

describe('isValidTimezone', () => {
  it('空串 = 本地时区，恒有效；IANA 名称有效；乱写无效', () => {
    expect(isValidTimezone('')).toBe(true)
    expect(isValidTimezone('Asia/Shanghai')).toBe(true)
    expect(isValidTimezone('UTC')).toBe(true)
    expect(isValidTimezone('Not/AZone')).toBe(false)
  })
})

/** 校验结果带 code + reason + params + 中文人话（挑刺客户第 3 轮：此前对话框直出 croner 的英文异常）。 */
describe('validateCron', () => {
  it('合法表达式 / 合法时区 → null', () => {
    expect(validateCron('*/5 * * * *')).toBeNull()
    expect(validateCron('0 9 * * mon-fri', 'Asia/Shanghai')).toBeNull()
  })

  it('坏时区先报时区（不被 croner 的异常带偏成表达式问题），带上时区名', () => {
    const issue = validateCron('0 9 * * *', 'Mars/Olympus_Mons')
    expect(issue?.code).toBe('invalid_timezone')
    expect(issue?.params).toEqual({ timezone: 'Mars/Olympus_Mons' })
    expect(issue?.message).toContain('Asia/Shanghai')
    expect(issue?.message).toContain('Mars/Olympus_Mons')
    // 时区错误不带库的原文（没走到 croner）
    expect(issue?.detail).toBeUndefined()
  })

  it('croner 的每类报错各归一种 reason（译文按 reason 出，不反解中文）', () => {
    expect(validateCron('every tuesday')).toMatchObject({
      code: 'invalid_cron',
      reason: 'parts_count',
      params: { count: 2 },
    })
    expect(validateCron('61 * * * *')).toMatchObject({
      reason: 'field_range',
      params: { field: 'minute' },
    })
    expect(validateCron('* 25 * * *')?.params).toEqual({ field: 'hour' })
    expect(validateCron('0 9 32 * *')?.params).toEqual({ field: 'day' })
    expect(validateCron('0 9 * 13 *')?.params).toEqual({ field: 'month' })
    // croner 对星期字段有 day of week / dayOfWeek / weekday 三种拼法
    expect(validateCron('0 9 * * 8')?.params).toEqual({ field: 'weekday' })
    expect(validateCron('0 9 * * * foo')).toMatchObject({
      reason: 'illegal_chars',
      params: { index: 6, text: 'foo' },
    })
    expect(validateCron('*/x * * * *')?.params).toEqual({ index: 1, text: '*/x' })
    expect(validateCron('0 9 * * *,')?.reason).toBe('empty_entry')
    expect(validateCron('5-1 * * * *')).toMatchObject({
      reason: 'range_order',
      params: { text: '5-1' },
    })
    expect(validateCron('60/5 * * * *')).toMatchObject({
      reason: 'bad_step',
      params: { text: '60/5' },
    })
    expect(validateCron('0 9 * * * #')?.reason).toBe('unsupported_syntax')
    expect(validateCron('-1 * * * *')?.reason).toBe('unsupported_syntax')
  })

  it('人话是中文且点名出错处；库的英文原文只在 detail 里', () => {
    const cases: Array<[string, RegExp]> = [
      ['every tuesday', /5 段.*现在是 2 段/],
      ['61 * * * *', /分钟.*0–59/],
      ['* 25 * * *', /小时.*0–23/],
      ['0 9 * * * foo', /第 6 段「foo」/],
      ['0 9 * * *,', /空的/],
      ['5-1 * * * *', /「5-1」/],
    ]
    for (const [expr, re] of cases) {
      const issue = validateCron(expr)
      expect(issue?.message, expr).toMatch(re)
      expect(/[A-Za-z]{4,}\s[A-Za-z]{4,}/.test(issue?.message ?? ''), expr).toBe(false)
      expect(issue?.detail, expr).toMatch(/CronPattern/)
    }
  })
})
