import { describe, it, expect } from 'vitest'
import {
  WEEKDAYS_MONDAY_FIRST,
  cronToPreset,
  presetToCron,
  type SchedulePreset,
} from '@/lib/schedule-presets'

/**
 * 「重复方式」与 cron 表达式的互转（2026-12-26 产品走查）。钉住两件事：
 *   1. 选择 → 表达式的形状正是五字段 cron 认的那种（网关 croner 直接能跑）；
 *   2. 表达式 → 选择是保守的：只认自己生成的那几种形状，别的一律「自定义」——
 *      宁可少认，不要把用户手写的表达式改写成别的东西。
 */
describe('presetToCron — 选择 → 表达式', () => {
  it('每天 09:00 / 18:30', () => {
    expect(presetToCron({ kind: 'daily', time: '09:00' })).toBe('0 9 * * *')
    expect(presetToCron({ kind: 'daily', time: '18:30' })).toBe('30 18 * * *')
  })

  it('每周：星期去重排序，时间在前', () => {
    expect(presetToCron({ kind: 'weekly', weekdays: [3, 1], time: '08:00' })).toBe('0 8 * * 1,3')
    expect(presetToCron({ kind: 'weekly', weekdays: [0, 6, 0], time: '23:59' })).toBe(
      '59 23 * * 0,6',
    )
  })

  it('每隔 N 小时走整点；每隔 N 分钟走分钟位', () => {
    expect(presetToCron({ kind: 'interval', every: 6, unit: 'hours' })).toBe('0 */6 * * *')
    expect(presetToCron({ kind: 'interval', every: 15, unit: 'minutes' })).toBe('*/15 * * * *')
  })

  it('凑不出合法表达式时返回 null（没选星期 / 时间清空 / 间隔越界）', () => {
    expect(presetToCron({ kind: 'weekly', weekdays: [], time: '09:00' })).toBeNull()
    expect(presetToCron({ kind: 'daily', time: '' })).toBeNull()
    expect(presetToCron({ kind: 'interval', every: 0, unit: 'hours' })).toBeNull()
    expect(presetToCron({ kind: 'interval', every: 24, unit: 'hours' })).toBeNull()
    expect(presetToCron({ kind: 'interval', every: 60, unit: 'minutes' })).toBeNull()
    expect(presetToCron({ kind: 'custom' })).toBeNull()
  })
})

describe('cronToPreset — 表达式 → 选择', () => {
  it('认得出自己生成的三种形状', () => {
    expect(cronToPreset('0 9 * * *')).toEqual({ kind: 'daily', time: '09:00' })
    expect(cronToPreset('30 18 * * 1,3')).toEqual({
      kind: 'weekly',
      weekdays: [1, 3],
      time: '18:30',
    })
    expect(cronToPreset('0 8 * * 5')).toEqual({ kind: 'weekly', weekdays: [5], time: '08:00' })
    expect(cronToPreset('*/15 * * * *')).toEqual({ kind: 'interval', every: 15, unit: 'minutes' })
    expect(cronToPreset('0 */2 * * *')).toEqual({ kind: 'interval', every: 2, unit: 'hours' })
  })

  it('空白与大小写无关的规范化：多余空格不影响识别', () => {
    expect(cronToPreset('  0   9  *  *  *  ')).toEqual({ kind: 'daily', time: '09:00' })
  })

  it('其余一律自定义：空串、区间、7 表示周日、月份、步长与列表混写、非法时刻', () => {
    for (const expr of [
      '',
      'every tuesday',
      '0 9 * * 1-5',
      '0 9 * * 7',
      '0 9 1 * *',
      '0 9,18 * * *',
      '5/* * * * *',
      '0 */2 * * 1',
      '70 9 * * *',
      '0 9 * * * *',
    ]) {
      expect(cronToPreset(expr), expr).toEqual({ kind: 'custom' })
    }
  })

  it('往返一致：预设 → 表达式 → 预设不丢信息', () => {
    const presets: SchedulePreset[] = [
      { kind: 'daily', time: '07:05' },
      { kind: 'weekly', weekdays: [0, 2, 4], time: '21:00' },
      { kind: 'interval', every: 3, unit: 'hours' },
      { kind: 'interval', every: 20, unit: 'minutes' },
    ]
    for (const preset of presets) {
      expect(cronToPreset(presetToCron(preset)!), JSON.stringify(preset)).toEqual(preset)
    }
  })
})

describe('星期表', () => {
  it('周一到周日排列，七个值各出现一次', () => {
    expect(WEEKDAYS_MONDAY_FIRST).toEqual([1, 2, 3, 4, 5, 6, 0])
    expect(new Set(WEEKDAYS_MONDAY_FIRST).size).toBe(7)
  })
})
