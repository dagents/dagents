/**
 * usage-summary · 「按 Flow」展示行整理（挑刺客户第 2 轮）。
 *
 *   §1 已删除流程聚合为一行（成本 / token / 条数相加、取最近一次用量）
 *   §2 活流程一行一个，整体按成本降序（聚合行同样参与排序）
 *   §3 没有已删除流程时不造空聚合行；旧网关缺 events / lastUsedAt 也不崩
 *   §4 formatUsageDate：ISO → 本地日期，空值 / 坏值给「—」
 */
import { describe, it, expect } from 'vitest'
import {
  USAGE_FLOW_ROWS_FOLD,
  formatUsageDate,
  usageFlowRows,
  type UsageByFlow,
} from '@/lib/usage-summary'

const row = (o: Partial<UsageByFlow> & Pick<UsageByFlow, 'cost' | 'tokens'>): UsageByFlow => ({
  flowId: `id-${Math.random()}`,
  flowName: null,
  ...o,
})

describe('usageFlowRows', () => {
  it('§1 已删除流程聚合成一行', () => {
    const rows = usageFlowRows([
      row({
        flowId: 'a',
        flowName: null,
        cost: 14.37,
        tokens: 1000,
        events: 3,
        lastUsedAt: '2026-12-20T10:00:00Z',
      }),
      row({
        flowId: 'b',
        flowName: null,
        cost: 0.32,
        tokens: 500,
        events: 1,
        lastUsedAt: '2026-12-25T10:00:00Z',
      }),
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      deletedCount: 2,
      cost: 14.69,
      tokens: 1500,
      events: 4,
      lastUsedAt: '2026-12-25T10:00:00Z',
      name: null,
    })
  })

  it('§2 活流程一行一个、按成本降序，聚合行同样参与排序', () => {
    const rows = usageFlowRows([
      row({ flowId: 'live-cheap', flowName: '便宜的', cost: 0.5, tokens: 10 }),
      row({ flowId: 'd1', flowName: null, cost: 2, tokens: 10 }),
      row({ flowId: 'live-dear', flowName: '贵的', cost: 9, tokens: 10 }),
      row({ flowId: 'd2', flowName: null, cost: 1, tokens: 10 }),
    ])
    expect(rows.map((r) => r.name)).toEqual(['贵的', null, '便宜的'])
    expect(rows[1].deletedCount).toBe(2)
    expect(rows[0]).toMatchObject({ deletedCount: 0, key: 'live-dear' })
  })

  it('§3 没有已删除流程不造空行；缺 events / lastUsedAt（旧网关）照常', () => {
    const rows = usageFlowRows([row({ flowId: 'x', flowName: '只有我', cost: 1, tokens: 1 })])
    expect(rows).toEqual([
      {
        key: 'x',
        name: '只有我',
        deletedCount: 0,
        cost: 1,
        tokens: 1,
        events: 0,
        lastUsedAt: null,
      },
    ])
    expect(usageFlowRows([])).toEqual([])
    expect(USAGE_FLOW_ROWS_FOLD).toBe(20)
  })
})

describe('formatUsageDate', () => {
  it('§4 日期部分 / 空值 / 坏值', () => {
    const d = new Date(2026, 11, 20, 10, 0, 0)
    expect(formatUsageDate(d.toISOString())).toBe('2026-12-20')
    expect(formatUsageDate(null)).toBe('—')
    expect(formatUsageDate('not-a-date')).toBe('—')
  })
})
