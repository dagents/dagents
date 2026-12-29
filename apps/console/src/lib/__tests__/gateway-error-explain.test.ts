/**
 * gateway-error-explain —— 网关拒绝信封的人话层（挑刺客户第 3 轮）。
 *   §1 预算 402：按 code + 窗口读数出本地化文案（EN 界面不再是网关的中文原文）
 *   §2 其它已知 code 各有译文；网关原文降为技术细节
 *   §3 认不出的 code / 没读数：原样给网关原文
 *   §4 gatewayErrorText：带 code 的 ApiError / RunStartError 走人话，其余保留 message
 */
import { describe, it, expect } from 'vitest'
import { ApiError } from '@/lib/api'
import { en } from '@/i18n/en'
import { explainGatewayRejection, gatewayErrorText } from '@/lib/gateway-error-explain'

const zh = (k: string, p?: Record<string, string | number>) =>
  p ? k.replace(/\{(\w+)\}/g, (_, x) => String(p[x])) : k
const enT = (k: string, p?: Record<string, string | number>) => {
  const base = (en as Record<string, string>)[k] ?? k
  return p ? base.replace(/\{(\w+)\}/g, (_, x) => String(p[x])) : base
}

describe('explainGatewayRejection', () => {
  const budget = {
    window: 'day',
    limitUsd: 0,
    spentUsd: 0,
    resetsAt: '2026-12-29T16:00:00.000Z',
  }

  it('§1 预算 402 按读数出文案，中英各有各的', () => {
    const z = explainGatewayRejection(
      { status: 402, code: 'budget_exceeded', error: '已达今日花费上限（…）', data: budget },
      zh,
    )
    expect(z.text).toContain('已达今日花费上限（上限 $0.00，已花 $0.00）')
    expect(z.text).toContain('设置 → 用量与成本')
    expect(z.technical).toContain('已达今日花费上限')
    const e = explainGatewayRejection(
      { status: 402, code: 'budget_exceeded', error: '已达今日花费上限（…）', data: budget },
      enT,
    )
    expect(e.text).toMatch(/^Today’s spending limit reached \(limit \$0\.00, spent \$0\.00\)/)
    expect(e.text).not.toMatch(/[\u4e00-\u9fff]/)
    const m = explainGatewayRejection(
      { status: 402, code: 'budget_exceeded', error: 'x', data: { ...budget, window: 'month' } },
      zh,
    )
    expect(m.text).toContain('本月花费上限')
  })

  it('§2 其它已知 code 各有译文，原文进技术细节', () => {
    expect(explainGatewayRejection({ code: 'run_in_flight', error: 'raw' }, zh)).toEqual({
      text: '运行仍在进行（或正在等待输入）——先取消，收尾后再删除',
      technical: 'raw',
    })
    expect(explainGatewayRejection({ code: 'no_active_execution', error: 'raw' }, enT).text).toBe(
      'This run has already ended — there is nothing to cancel',
    )
    expect(explainGatewayRejection({ code: 'rate_limited', error: 'raw' }, zh).text).toContain(
      '每分钟至多 30 次',
    )
    expect(explainGatewayRejection({ code: 'payload_too_large', error: 'raw' }, zh).text).toContain(
      '64KB',
    )
  })

  it('§3 认不出的 code / 预算缺读数 → 原样', () => {
    expect(
      explainGatewayRejection({ status: 418, code: 'teapot', error: 'short and stout' }, zh),
    ).toEqual({
      text: 'short and stout',
      technical: null,
    })
    expect(
      explainGatewayRejection(
        { status: 402, code: 'budget_exceeded', error: '已达今日花费上限' },
        zh,
      ).text,
    ).toBe('已达今日花费上限')
    expect(explainGatewayRejection({ status: 500 }, zh).text).toBe('HTTP 500')
  })

  it('§4 gatewayErrorText', () => {
    const known = new ApiError('run cancel failed (409): no active execution for this run', 409, {
      code: 'no_active_execution',
    })
    expect(gatewayErrorText(known, zh)).toBe('这条运行已经结束了，没有可取消的执行')
    const unknown = new ApiError('run resume failed (409): run is not resumable', 409)
    expect(gatewayErrorText(unknown, zh)).toBe('run resume failed (409): run is not resumable')
    expect(gatewayErrorText(new Error('boom'), zh)).toBe('boom')
    expect(gatewayErrorText('plain', zh)).toBe('plain')
  })
})
