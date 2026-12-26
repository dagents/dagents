/**
 * cron-schedule —— croner 推算封装：表达式校验、时区校验、未来触发时刻。
 */
import { describe, it, expect } from 'vitest'
import {
  describeCronError,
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
