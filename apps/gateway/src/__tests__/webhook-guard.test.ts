/**
 * 入站 Webhook 的起跑前护栏（案例盈利轮 R6）——纯函数 / 进程内结构，不触 DB：
 *  - 投递标识：通用 Idempotency-Key + GitHub / GitLab 的 delivery 头；畸形的不参与；
 *  - 幂等：窗口内重复返回同一个 runId 且不再起跑；并发的同一投递汇到一次起跑；
 *    起跑失败不留痕（下一次重试是真正的重试）；到期与表满淘汰；
 *  - 限流：每 key 每分钟固定窗口，超限给出 Retry-After 秒数；0 = 关闭。
 */
import { describe, it, expect, vi } from 'vitest'
import {
  createDeliveryDeduper,
  createRateLimiter,
  DEFAULT_WEBHOOK_RATE_PER_MINUTE,
  deliveryKey,
  resetWebhookGuard,
  webhookGuard,
  webhookRatePerMinute,
} from '../lib/webhook-guard.js'

const headerOf =
  (headers: Record<string, string>) =>
  (name: string): string | undefined =>
    headers[name.toLowerCase()]

describe('deliveryKey（投递标识）', () => {
  it('取第一个在场的标识头：Idempotency-Key 优先，其次 GitHub / GitLab 的 delivery 头', () => {
    expect(deliveryKey(headerOf({ 'idempotency-key': 'evt-1' }))).toBe('idempotency-key:evt-1')
    expect(deliveryKey(headerOf({ 'x-github-delivery': 'd-72' }))).toBe('x-github-delivery:d-72')
    expect(deliveryKey(headerOf({ 'x-gitlab-event-uuid': 'u-9' }))).toBe('x-gitlab-event-uuid:u-9')
    expect(
      deliveryKey(headerOf({ 'idempotency-key': 'first', 'x-github-delivery': 'second' })),
    ).toBe('idempotency-key:first')
    // 首选头为空时顺延到下一个
    expect(deliveryKey(headerOf({ 'idempotency-key': '  ', 'x-github-delivery': 'd-1' }))).toBe(
      'x-github-delivery:d-1',
    )
  })

  it('没有 / 畸形（含空白、不可见字符、超长）→ null，不参与幂等', () => {
    expect(deliveryKey(headerOf({}))).toBeNull()
    expect(deliveryKey(headerOf({ 'idempotency-key': 'a b' }))).toBeNull()
    expect(deliveryKey(headerOf({ 'idempotency-key': 'a\tb' }))).toBeNull()
    expect(deliveryKey(headerOf({ 'idempotency-key': 'x'.repeat(201) }))).toBeNull()
    // 允许标识里出现这类字符（CommonMark 风格的 UUID / 路径都合法）
    expect(
      deliveryKey(headerOf({ 'idempotency-key': '72b87998-1d6f-11e5-8a3a-9f4a1e3b4b5a' })),
    ).toContain('72b87998')
  })
})

describe('createDeliveryDeduper（幂等）', () => {
  it('窗口内重复：返回第一次的 runId，task 只跑一次', async () => {
    const dedupe = createDeliveryDeduper()
    let started = 0
    const task = async (): Promise<string> => {
      started += 1
      return `run-${started}`
    }
    expect(await dedupe.run('k', task)).toEqual({ runId: 'run-1', replayed: false })
    expect(await dedupe.run('k', task)).toEqual({ runId: 'run-1', replayed: true })
    expect(await dedupe.run('k', task)).toEqual({ runId: 'run-1', replayed: true })
    expect(started).toBe(1)
    // 不同的投递标识各起各的
    expect(await dedupe.run('k2', task)).toEqual({ runId: 'run-2', replayed: false })
  })

  it('并发的同一投递（第一次还没拿到 runId）汇到同一次起跑', async () => {
    const dedupe = createDeliveryDeduper()
    let started = 0
    let release!: (runId: string) => void
    const gate = new Promise<string>((resolve) => {
      release = resolve
    })
    const task = (): Promise<string> => {
      started += 1
      return gate
    }
    const first = dedupe.run('k', task)
    const second = dedupe.run('k', task)
    const third = dedupe.run('k', task)
    expect(started).toBe(1)
    release('run-1')
    expect(await first).toEqual({ runId: 'run-1', replayed: false })
    expect(await second).toEqual({ runId: 'run-1', replayed: true })
    expect(await third).toEqual({ runId: 'run-1', replayed: true })
  })

  it('起跑失败不留痕：调用方拿到错误，下一次重试是真正的重试', async () => {
    const dedupe = createDeliveryDeduper()
    let attempt = 0
    const flaky = async (): Promise<string> => {
      attempt += 1
      if (attempt === 1) throw new Error('run gate full (429)')
      return `run-${attempt}`
    }
    await expect(dedupe.run('k', flaky)).rejects.toThrow('run gate full')
    expect(dedupe.size).toBe(0)
    expect(await dedupe.run('k', flaky)).toEqual({ runId: 'run-2', replayed: false })
  })

  it('并发的等待者不会因为起跑失败留下 unhandledRejection', async () => {
    const dedupe = createDeliveryDeduper()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const boom = dedupe.run('k', async () => {
        throw new Error('boom')
      })
      const waiter = dedupe.run('k', async () => 'never')
      await expect(boom).rejects.toThrow('boom')
      await expect(waiter).rejects.toThrow('boom')
      await new Promise((r) => setTimeout(r, 10))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('到期即忘；表满先淘汰最老的（即便还没到期）', async () => {
    let now = 1_000
    const clock = (): number => now
    const dedupe = createDeliveryDeduper({ ttlMs: 1_000, now: clock })
    await dedupe.run('k', async () => 'run-1')
    now += 999
    expect(await dedupe.run('k', async () => 'run-2')).toEqual({ runId: 'run-1', replayed: true })
    now += 1 // 恰好到期
    expect(await dedupe.run('k', async () => 'run-3')).toEqual({ runId: 'run-3', replayed: false })

    const tiny = createDeliveryDeduper({ ttlMs: 60_000, max: 2, now: clock })
    await tiny.run('a', async () => 'run-a')
    await tiny.run('b', async () => 'run-b')
    expect(tiny.size).toBe(2)
    await tiny.run('c', async () => 'run-c')
    expect(tiny.size).toBe(2)
    expect(await tiny.run('a', async () => 'run-a2')).toEqual({ runId: 'run-a2', replayed: false })
    // a 重新入表又把最老的 b 挤了出去；b 再入表把 c 挤出去——表始终不超过上限
    expect(await tiny.run('b', async () => 'run-b2')).toEqual({ runId: 'run-b2', replayed: false })
    expect(await tiny.run('c', async () => 'run-c2')).toEqual({ runId: 'run-c2', replayed: false })
    expect(tiny.size).toBe(2)
  })
})

describe('createRateLimiter（限流）', () => {
  it('每分钟至多 N 次；超限给出到窗口结束的秒数；窗口滚过后重新计数', () => {
    let now = 0
    const clock = (): number => now
    const limiter = createRateLimiter({ perMinute: 2, now: clock })
    expect(limiter.take('hook-1')).toEqual({ ok: true })
    expect(limiter.take('hook-1')).toEqual({ ok: true })
    now = 20_000
    expect(limiter.take('hook-1')).toEqual({ ok: false, retryAfterSec: 40 })
    // 不同钩子互不影响
    expect(limiter.take('hook-2')).toEqual({ ok: true })
    now = 60_000 // 窗口滚过
    expect(limiter.take('hook-1')).toEqual({ ok: true })
  })

  it('perMinute = 0 关闭限流；缺省 30', () => {
    const off = createRateLimiter({ perMinute: 0 })
    for (let i = 0; i < 500; i++) expect(off.take('h')).toEqual({ ok: true })
    const dflt = createRateLimiter({ now: () => 0 })
    for (let i = 0; i < DEFAULT_WEBHOOK_RATE_PER_MINUTE; i++) expect(dflt.take('h').ok).toBe(true)
    expect(dflt.take('h').ok).toBe(false)
  })
})

describe('webhookRatePerMinute / resetWebhookGuard（环境变量与单例）', () => {
  it('非法值回落缺省；0 = 关闭；小数截断', () => {
    delete process.env.DAGENTS_WEBHOOK_RATE_PER_MINUTE
    expect(webhookRatePerMinute()).toBe(30)
    for (const bad of ['abc', '-5', 'NaN']) {
      process.env.DAGENTS_WEBHOOK_RATE_PER_MINUTE = bad
      expect(webhookRatePerMinute()).toBe(30)
    }
    process.env.DAGENTS_WEBHOOK_RATE_PER_MINUTE = '0'
    expect(webhookRatePerMinute()).toBe(0)
    process.env.DAGENTS_WEBHOOK_RATE_PER_MINUTE = '4.9'
    expect(webhookRatePerMinute()).toBe(4)
    delete process.env.DAGENTS_WEBHOOK_RATE_PER_MINUTE
  })

  it('单例复用；reset 丢弃幂等表与限流窗口', async () => {
    const a = resetWebhookGuard({ perMinute: 1 })
    expect(webhookGuard()).toBe(a)
    await a.dedupe.run('k', async () => 'run-1')
    expect(a.rate.take('h')).toEqual({ ok: true })
    expect(a.rate.take('h').ok).toBe(false)
    const b = resetWebhookGuard({ perMinute: 1 })
    expect(b.dedupe.size).toBe(0)
    expect(b.rate.take('h')).toEqual({ ok: true })
  })
})
