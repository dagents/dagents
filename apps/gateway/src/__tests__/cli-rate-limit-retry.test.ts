import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  isRateLimitError,
  rateLimitBackoffMs,
  rateLimitRetryPolicy,
} from '../lib/cli-rate-limit-retry.js'

/**
 * CLI 限流重试策略（案例盈利轮 R9）：8 路并行实测里模型代理对账户限速
 * （HTTP 429 / [1302] 速率限制），一期整期作废。这里钉住「只认限流、预算有限、
 * 退避递增且封顶」。
 */
describe('isRateLimitError', () => {
  it('认得出各家代理的限流措辞', () => {
    const real =
      'CLI agent 未完成（failed）：API Error: Request rejected (429) · [1302][您的账户已达到速率限制，请您控制请求频率]'
    expect(isRateLimitError(real)).toBe(true)
    expect(isRateLimitError('MCP error -429: Rate limit reached for requests')).toBe(true)
    expect(isRateLimitError('rate_limit_error: too many requests')).toBe(true)
    expect(isRateLimitError('请求过于频繁，请稍后重试')).toBe(true)
    expect(isRateLimitError('API Error: 529 overloaded_error')).toBe(true)
  })

  it('其余失败不是限流——超时、鉴权、配置错误重试无意义', () => {
    expect(isRateLimitError('CLI agent 未完成（timeout）：inactivity 300s')).toBe(false)
    expect(isRateLimitError('API Error: 401 invalid api key')).toBe(false)
    expect(isRateLimitError('API Error: 400 max_tokens exceeded')).toBe(false)
    expect(isRateLimitError('请求被拒绝：4290 号参数不合法')).toBe(false) // 429 必须是独立的数
    expect(isRateLimitError('')).toBe(false)
    expect(isRateLimitError(null)).toBe(false)
    expect(isRateLimitError(undefined)).toBe(false)
  })
})

describe('rateLimitRetryPolicy（env 每次调用时读）', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('缺省：最多再试 3 次，基准等待 20 秒', () => {
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_RETRIES', '')
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS', '')
    expect(rateLimitRetryPolicy()).toMatchObject({ maxRetries: 3, baseDelayMs: 20_000 })
  })

  it('可调；非法值回落缺省，重试次数可为 0（关闭）', () => {
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_RETRIES', '0')
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS', '500')
    expect(rateLimitRetryPolicy()).toMatchObject({ maxRetries: 0, baseDelayMs: 500 })
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_RETRIES', 'abc')
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS', '-1')
    expect(rateLimitRetryPolicy()).toMatchObject({ maxRetries: 3, baseDelayMs: 20_000 })
  })
})

describe('rateLimitBackoffMs', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('限流 → 退避递增（基准 ×2^k，±30% jitter），封顶', () => {
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_RETRIES', '6')
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS', '10000')
    const err = new Error('API Error: Request rejected (429)')
    const d1 = rateLimitBackoffMs(err, 0)!
    const d2 = rateLimitBackoffMs(err, 1)!
    const d3 = rateLimitBackoffMs(err, 2)!
    const d6 = rateLimitBackoffMs(err, 5)!
    expect(d1).toBeGreaterThanOrEqual(7000)
    expect(d1).toBeLessThanOrEqual(13000)
    expect(d2).toBeGreaterThanOrEqual(14000)
    expect(d2).toBeLessThanOrEqual(26000)
    expect(d3).toBeGreaterThanOrEqual(28000)
    expect(d3).toBeLessThanOrEqual(52000)
    expect(d6).toBeLessThanOrEqual(120_000) // 2^5 × 10s = 320s → 封顶 120s
  })

  it('预算用尽 → null；不是限流 → null', () => {
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_RETRIES', '2')
    const limited = new Error('429 too many requests')
    expect(rateLimitBackoffMs(limited, 0)).not.toBeNull()
    expect(rateLimitBackoffMs(limited, 1)).not.toBeNull()
    expect(rateLimitBackoffMs(limited, 2)).toBeNull()
    expect(rateLimitBackoffMs(new Error('CLI agent 未完成（timeout）'), 0)).toBeNull()
    expect(rateLimitBackoffMs('429', 0)).not.toBeNull() // 非 Error 也按文本判
    expect(rateLimitBackoffMs(undefined, 0)).toBeNull()
  })
})
