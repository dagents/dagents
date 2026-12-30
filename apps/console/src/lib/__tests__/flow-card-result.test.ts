/**
 * flow-card-result.ts —— 流程卡片「上次产出 + 下次触发」的纯逻辑。
 *
 *   §1 边界归一：摘要行的两组新字段缺席 / 类型不对时取 null / 零值（旧网关、
 *      摘要被吞都不报错，卡片不加那一行）；
 *   §2 「下次」的说法：按**调度自己的时区**算日历（与定时对话框同一个口径），
 *      今天 / 明天 / 本周内给星期 / 更远给日期；到点给「等调度器起跑」。
 */
import { describe, it, expect } from 'vitest'
import {
  hasTriggerInfo,
  nextRunWhen,
  nextRunWhenLabel,
  awaitingText,
  normalizeAwaiting,
  normalizeLatestOutput,
  normalizeTriggerInfo,
  scheduleIssueText,
  scheduleTitle,
} from '@/lib/flow-card-result'

const t = (key: string, params?: Record<string, string | number>): string =>
  params ? key.replace(/\{(\w+)\}/g, (_m, k: string) => String(params[k])) : key

/** 2026-12-26 17:00 UTC = 上海 12-27 01:00、纽约 12-26 12:00。 */
const NOW = Date.parse('2026-12-26T17:00:00Z')

describe('§1 边界归一', () => {
  it('上次产出：运行 id + 预览齐全才算；预览是空白、缺 id、时间非法都如实降级', () => {
    expect(
      normalizeLatestOutput({
        latestOutputRunId: 'r-1',
        latestOutputAt: '2026-12-26T10:00:00.000Z',
        latestOutputPreview: '本周竞品定价对比 三个竞品里…',
      }),
    ).toEqual({
      runId: 'r-1',
      at: '2026-12-26T10:00:00.000Z',
      preview: '本周竞品定价对比 三个竞品里…',
    })
    expect(
      normalizeLatestOutput({ latestOutputRunId: 'r-1', latestOutputPreview: '   ' }),
    ).toBeNull()
    expect(normalizeLatestOutput({ latestOutputPreview: '有预览没有运行 id' })).toBeNull()
    expect(normalizeLatestOutput({ latestOutputRunId: 'r-1' })).toBeNull()
    expect(normalizeLatestOutput(null)).toBeNull()
    // 时间非法 → 不显示相对时间，但预览照给
    expect(
      normalizeLatestOutput({
        latestOutputRunId: 'r-1',
        latestOutputPreview: 'x',
        latestOutputAt: '不是时间',
      }),
    ).toEqual({
      runId: 'r-1',
      at: null,
      preview: 'x',
    })
  })

  it('触发源：字段缺席 / 类型不对一律零值；合法值逐字保留', () => {
    expect(normalizeTriggerInfo(undefined)).toEqual({
      scheduleCount: 0,
      scheduleName: null,
      scheduleCron: null,
      scheduleTimezone: null,
      nextRunAt: null,
      webhookEnabled: false,
      scheduleIssue: null,
    })
    expect(
      normalizeTriggerInfo({ scheduleCount: 'abc', scheduleName: '', webhookEnabled: 'yes' }),
    ).toMatchObject({ scheduleCount: 0, scheduleName: null, webhookEnabled: false })
    expect(
      normalizeTriggerInfo({
        scheduleCount: '2',
        scheduleName: '每周一',
        scheduleCron: '0 8 * * 1',
        scheduleTimezone: 'Asia/Shanghai',
        nextRunAt: '2026-12-28T00:00:00.000Z',
        webhookEnabled: true,
      }),
    ).toEqual({
      scheduleCount: 2,
      scheduleName: '每周一',
      scheduleCron: '0 8 * * 1',
      scheduleTimezone: 'Asia/Shanghai',
      nextRunAt: '2026-12-28T00:00:00.000Z',
      webhookEnabled: true,
      scheduleIssue: null,
    })
  })

  it('上次没起来：failed / skipped_budget 归一成 issue；其它状态与坏值 = null；文案按状态出', () => {
    const issue = normalizeTriggerInfo({
      scheduleLastStatus: 'skipped_budget',
      scheduleLastError: '已达今日花费上限',
      scheduleLastRunAt: '2026-12-29T01:00:00.000Z',
    }).scheduleIssue
    expect(issue).toEqual({
      status: 'skipped_budget',
      error: '已达今日花费上限',
      at: '2026-12-29T01:00:00.000Z',
    })
    expect(normalizeTriggerInfo({ scheduleLastStatus: 'started' }).scheduleIssue).toBeNull()
    expect(normalizeTriggerInfo({ scheduleLastStatus: 42 }).scheduleIssue).toBeNull()
    // 重叠保护跳过也是「这一期没交付」（2026-12-29 产品走查第 1 轮 P3-8）
    expect(normalizeTriggerInfo({ scheduleLastStatus: 'skipped_overlap' }).scheduleIssue).toEqual({
      status: 'skipped_overlap',
      error: null,
      at: null,
    })
    expect(
      scheduleIssueText({ status: 'skipped_overlap', error: null, at: null }, (k: string) => k)
        .label,
    ).toBe('上次跳过 · 上一轮没跑完')
    const t = (k: string) => k
    expect(scheduleIssueText(issue!, t).label).toBe('上次没起来 · 花费已达上限')
    expect(scheduleIssueText({ status: 'failed', error: 'boom', at: null }, t)).toEqual({
      label: '上次起跑失败',
      title: 'boom',
    })
  })

  it('§1c 等人应答（2026-12-29 产品走查第 1 轮 P1-3）：awaitingCount > 0 才有标签，文案按条数出', () => {
    const t = (k: string, p?: Record<string, string | number>) =>
      p ? k.replace('{n}', String(p.n)) : k
    expect(normalizeAwaiting({})).toBeNull()
    expect(normalizeAwaiting({ awaitingCount: 0, awaitingRunId: 'r1' })).toBeNull()
    expect(normalizeAwaiting({ awaitingCount: '2', awaitingRunId: 'r2' })).toEqual({
      runId: 'r2',
      count: 2,
    })
    // 只有条数、没有 runId（旧网关）：数据归一保留，组件不出标签（没地方去）
    expect(normalizeAwaiting({ awaitingCount: 1 })).toEqual({ runId: null, count: 1 })
    expect(awaitingText({ runId: 'r2', count: 2 }, t).label).toBe('2 条运行在等你应答')
    expect(awaitingText({ runId: 'r2', count: 1 }, t).label).toBe('有运行在等你应答')
  })

  it('hasTriggerInfo：没有启用调度也没开 Webhook = 没什么可说的', () => {
    expect(hasTriggerInfo(null)).toBe(false)
    expect(hasTriggerInfo(normalizeTriggerInfo({}))).toBe(false)
    expect(hasTriggerInfo(normalizeTriggerInfo({ scheduleCount: 1 }))).toBe(true)
    expect(hasTriggerInfo(normalizeTriggerInfo({ webhookEnabled: true }))).toBe(true)
  })
})

describe('§2 「下次」的说法', () => {
  it('同一个时刻在不同调度时区里是不同的日历日：上海「今天」、UTC「明天」', () => {
    expect(nextRunWhen('2026-12-27T01:30:00Z', NOW, 'Asia/Shanghai')).toEqual({
      kind: 'today',
      time: '09:30',
    })
    expect(nextRunWhen('2026-12-27T01:30:00Z', NOW, 'UTC')).toEqual({
      kind: 'tomorrow',
      time: '01:30',
    })
    expect(nextRunWhen('2026-12-27T01:30:00Z', NOW, 'America/New_York')).toEqual({
      kind: 'today',
      time: '20:30',
    })
  })

  it('本周内给星期（24 小时制），更远给日期；不合法的时区回落本地', () => {
    expect(nextRunWhen('2026-12-30T01:30:00Z', NOW, 'UTC')).toMatchObject({
      kind: 'weekday',
      time: '01:30',
    })
    expect(nextRunWhen('2027-01-20T01:30:00Z', NOW, 'UTC')).toEqual({
      kind: 'date',
      text: '01-20 01:30',
    })
    expect(nextRunWhen('2026-12-27T01:30:00Z', NOW, '火星/奥林匹斯山')).toEqual(
      expect.objectContaining({ kind: expect.stringMatching(/^(today|tomorrow|weekday|date)$/) }),
    )
  })

  it('游标已到（留一分钟余量）→ 等调度器起跑；差一分多钟还不算到点', () => {
    expect(nextRunWhen(new Date(NOW).toISOString(), NOW, 'UTC')).toEqual({ kind: 'due' })
    expect(nextRunWhen(new Date(NOW + 30_000).toISOString(), NOW, 'UTC')).toEqual({ kind: 'due' })
    expect(nextRunWhen(new Date(NOW + 90_000).toISOString(), NOW, 'UTC')).not.toEqual({
      kind: 'due',
    })
  })

  it('文案：今天 / 明天 / 星期带时间；到点没有「下次」可说', () => {
    expect(nextRunWhenLabel({ kind: 'today', time: '09:30' }, t)).toBe('今天 09:30')
    expect(nextRunWhenLabel({ kind: 'tomorrow', time: '01:30' }, t)).toBe('明天 01:30')
    expect(nextRunWhenLabel({ kind: 'weekday', weekday: '周六', time: '08:00' }, t)).toBe(
      '周六 08:00',
    )
    expect(nextRunWhenLabel({ kind: 'date', text: '01-20 01:30' }, t)).toBe('01-20 01:30')
    expect(nextRunWhenLabel({ kind: 'due' }, t)).toBe('')
  })

  it('悬停说明：调度名 · cron（时区）· 下次运行的完整时刻；没给时区就说网关本地', () => {
    const info = normalizeTriggerInfo({
      scheduleCount: 1,
      scheduleName: '每周一',
      scheduleCron: '0 8 * * 1',
      scheduleTimezone: 'Asia/Shanghai',
      nextRunAt: '2026-12-28T00:00:00.000Z',
    })
    const title = scheduleTitle(info, t)
    expect(title).toContain('每周一')
    expect(title).toContain('0 8 * * 1')
    expect(title).toContain('Asia/Shanghai')
    expect(title).toContain('下次运行 ')
    expect(
      scheduleTitle(normalizeTriggerInfo({ scheduleCount: 1, scheduleCron: '0 9 * * *' }), t),
    ).toContain('网关本地时区')
  })
})
