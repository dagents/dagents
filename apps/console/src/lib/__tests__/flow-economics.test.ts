import { describe, it, expect } from 'vitest'
import {
  LOW_YIELD,
  normalizeFlowEconomics,
  unitCostLabel,
  usdHuman,
  wastedPercent,
  yieldPercent,
} from '@/lib/flow-economics'
import { flows as enFlows } from '@/i18n/en/flows'

/**
 * 案例账本的浏览器侧纯函数（案例盈利轮 R5）：边界归一 + 「如实说出来」——
 * 还没跑不显示 0%、没有成品不显示 $0/份、未计价带 ≥。
 */
const base = {
  settled: 4,
  active: 0,
  completed: 3,
  yieldRate: 0.75,
  cost: 0.65,
  costPerDeliverable: 0.216667,
  wastedCost: 0.15,
  wastedShare: 0.230769,
  avgDurationMs: 4200,
  unpricedRuns: 0,
  priced: true,
}

describe('normalizeFlowEconomics', () => {
  it('整行原样；缺省字段取空值；异常值归一', () => {
    expect(normalizeFlowEconomics(base)).toEqual(base)
    expect(normalizeFlowEconomics({ settled: 2 })).toEqual({
      settled: 2,
      active: 0,
      completed: 0,
      yieldRate: null,
      cost: 0,
      costPerDeliverable: null,
      wastedCost: 0,
      wastedShare: 0,
      avgDurationMs: null,
      unpricedRuns: 0,
      priced: true,
    })
    // 负数 / NaN 不是钱，也不是计数
    expect(
      normalizeFlowEconomics({ ...base, cost: -1, completed: Number.NaN, active: -3 }),
    ).toMatchObject({ cost: 0, completed: 0, active: 0 })
  })

  it('不是对象 / 缺 settled → null', () => {
    expect(normalizeFlowEconomics(null)).toBeNull()
    expect(normalizeFlowEconomics('x')).toBeNull()
    expect(normalizeFlowEconomics({ cost: 1 })).toBeNull()
  })
})

describe('yieldPercent / wastedPercent / unitCostLabel', () => {
  it('成品率取整百分数；没有已结束运行 → null（不显示 0%）', () => {
    expect(yieldPercent(base)).toBe(75)
    expect(yieldPercent({ settled: 0, yieldRate: null })).toBeNull()
    expect(yieldPercent({ settled: 3, yieldRate: 0.3333 })).toBe(33)
  })

  it('浪费占比取整；零浪费是 0', () => {
    expect(wastedPercent(base)).toBe(23)
    expect(wastedPercent({ wastedShare: 0 })).toBe(0)
    expect(wastedPercent({ wastedShare: 0.6667 })).toBe(67)
  })

  it('单位成品成本：百美元以下四位小数；没有成品 → null；未计价带 ≥', () => {
    expect(unitCostLabel(base)).toBe('$0.2167')
    expect(unitCostLabel({ ...base, costPerDeliverable: null })).toBeNull()
    expect(unitCostLabel({ ...base, priced: false })).toBe('≥$0.2167')
    expect(unitCostLabel({ ...base, costPerDeliverable: 240 })).toBe('$240.00')
    // 2026-12-31 产品经理走查第 2 轮 P3-4：精确到噪声的读数改成人读
    expect(unitCostLabel({ ...base, costPerDeliverable: 0 })).toBe('$0')
    expect(unitCostLabel({ ...base, costPerDeliverable: 0.0042 })).toBe('<$0.01')
    // 未计价且已知部分不足一分：不说「≥$0.0000」，交 null 让卡片改说「成本未计价」
    expect(unitCostLabel({ ...base, priced: false, costPerDeliverable: 0 })).toBeNull()
    expect(unitCostLabel({ ...base, priced: false, costPerDeliverable: 0.003 })).toBeNull()
    expect(usdHuman(0.06314)).toBe('$0.0631')
    expect(usdHuman(123.456)).toBe('$123.46')
  })

  it('警示线是一半：低于它 is-low（与组件的 class 判定同一常量）', () => {
    expect(LOW_YIELD).toBe(0.5)
  })
})

describe('词条', () => {
  it('卡片面与账本用到的自然键都在 en 词典里', () => {
    for (const key of [
      '成品率 {rate}',
      '{cost}/份',
      '{n} 次运行未计价——单位成本是下限',
      '成品 = 完成的运行；成品率 = 成品 ÷ 已结束运行',
      '总花销',
      '总花销 ÷ 成品数',
      '案例账本',
      '成品',
      '{done} / {total} 次',
      '成品率',
      '单位成品成本',
      '浪费',
      '（{rate}）',
      '平均出品',
      '{n} 次运行未计价（更早的运行或模型没有价格）——花销与单位成本是下限',
      '{n} 次运行在途，未计入',
    ]) {
      expect(enFlows[key], key).toBeTruthy()
    }
  })
})
