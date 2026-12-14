/**
 * createCliLlmClient 的限流重试（案例盈利轮 R9）。
 *
 * 8 路并行实测：模型代理对账户限速（HTTP 429 / [1302] 速率限制），一期在调研阶段
 * 整期作废——CLI 自己重试几次后放弃，错误一路冒到节点。现在：
 *  - chat：限流 → 等待后整段重跑，失败那次的用量累进最终账单（不丢账）；
 *  - 非限流失败（超时等）不重试，如实上抛；
 *  - 预算用尽 → 上抛最后一次的错误，挂在错误上的用量仍是全量；
 *  - chatStream：只在还没吐出任何增量前重试（已 yield 后重跑会重复输出）；
 *  - 等待期间外部取消立即中断。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'

const scripted = vi.hoisted(() => ({
  /** 逐次调用的脚本：每次 execute 取一项；取空后回放一次成功。 */
  attempts: [] as Array<{ events: unknown[]; result: unknown }>,
  calls: [] as Array<Record<string, unknown>>,
}))

vi.mock('@dagents/db', () => ({
  runQuery: vi.fn().mockResolvedValue({ records: [], affected: 1 }),
}))

vi.mock('@dagents/agent-adapters', () => ({
  createBackend: () => ({
    execute: (_prompt: string, opts: Record<string, unknown>) => {
      scripted.calls.push(opts)
      const next = scripted.attempts.shift() ?? {
        events: [{ type: 'text', content: 'ok' }],
        result: done(1),
      }
      return {
        events: (async function* () {
          for (const e of next.events) yield e
        })(),
        result: Promise.resolve(next.result),
      }
    },
  }),
}))

import { createCliLlmClient } from '../routes/workflow-clients.js'

const usageOf = (inputTokens: number) => ({
  'claude-opus-5': {
    inputTokens,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.0001,
  },
})
const done = (inputTokens: number, output = 'ok'): unknown => ({
  status: 'completed',
  output,
  durationMs: 1,
  usage: usageOf(inputTokens),
})
const rateLimited = (inputTokens: number): unknown => ({
  status: 'failed',
  output: '',
  durationMs: 1,
  usage: usageOf(inputTokens),
  error: 'API Error: Request rejected (429) · [1302][您的账户已达到速率限制，请您控制请求频率]',
})
const timedOut = (inputTokens: number): unknown => ({
  status: 'timeout',
  output: '',
  durationMs: 1,
  usage: usageOf(inputTokens),
  error: 'inactivity timeout',
})

const params = (over: Record<string, unknown> = {}) => ({
  model: '',
  messages: [{ role: 'user', content: 'hi' }],
  nodeId: 'n1',
  ...over,
})

describe('CLI client — 模型侧限流重试', () => {
  afterEach(() => {
    scripted.attempts = []
    scripted.calls = []
    vi.unstubAllEnvs()
  })

  it('chat：首次限流 → 等待后重跑；正文取成功那次，用量把失败那次也记上；过程流留痕', async () => {
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS', '1')
    scripted.attempts = [
      { events: [{ type: 'text', content: '半截' }], result: rateLimited(1000) },
      { events: [{ type: 'text', content: '完整结果' }], result: done(2000, '完整结果') },
    ]
    const deltas: Array<{ type: string; label?: string }> = []
    const onDelta = (d: { type: string; label?: string }) => {
      deltas.push(d)
    }
    const out = await createCliLlmClient('claude', undefined, 'run-rl-1').chat(params({ onDelta }))
    expect(scripted.calls).toHaveLength(2)
    expect(out.text).toBe('完整结果')
    expect(out.usage?.inputTokens).toBe(3000)
    expect(out.usage?.cost).toBeCloseTo(0.0002, 9)
    expect(deltas.some((d) => d.type === 'activity' && /限流/.test(d.label ?? ''))).toBe(true)
  })

  it('非限流失败不重试（超时重跑没有意义），如实上抛', async () => {
    scripted.attempts = [{ events: [], result: timedOut(500) }]
    await expect(createCliLlmClient('claude').chat(params())).rejects.toThrow(/未完成（timeout）/)
    expect(scripted.calls).toHaveLength(1)
  })

  it('预算用尽：上抛最后一次的限流错误，挂在错误上的用量是三次的全量', async () => {
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_RETRIES', '2')
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS', '1')
    scripted.attempts = [
      { events: [], result: rateLimited(100) },
      { events: [], result: rateLimited(200) },
      { events: [], result: rateLimited(400) },
    ]
    const err: Error & { usage?: { inputTokens?: number } } = await createCliLlmClient('claude')
      .chat(params())
      .catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toMatch(/429/)
    expect(scripted.calls).toHaveLength(3)
    expect(err.usage?.inputTokens).toBe(700)
  })

  it('重试次数设 0 = 关闭', async () => {
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_RETRIES', '0')
    scripted.attempts = [{ events: [], result: rateLimited(100) }]
    await expect(createCliLlmClient('claude').chat(params())).rejects.toThrow(/429/)
    expect(scripted.calls).toHaveLength(1)
  })

  it('chatStream：首增量前限流 → 重试；已吐出增量后失败 → 不重跑，如实上抛', async () => {
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS', '1')
    // 首增量前失败：重跑，消费端只看到成功那次的增量
    scripted.attempts = [
      { events: [], result: rateLimited(100) },
      { events: [{ type: 'text', content: 'B' }], result: done(200, 'B') },
    ]
    let acc = ''
    let usageIn: number | undefined
    for await (const c of createCliLlmClient('claude').chatStream(params())) {
      if (c.delta) acc += c.delta
      if (c.usage) usageIn = c.usage.inputTokens
    }
    expect(acc).toBe('B')
    expect(usageIn).toBe(300)
    expect(scripted.calls).toHaveLength(2)
    // 已 yield 后失败：重跑会重复输出——诚实上抛
    scripted.attempts = [{ events: [{ type: 'text', content: 'A' }], result: rateLimited(100) }]
    acc = ''
    await expect(async () => {
      for await (const c of createCliLlmClient('claude').chatStream(params())) {
        if (c.delta) acc += c.delta
      }
    }).rejects.toThrow(/429/)
    expect(acc).toBe('A')
    expect(scripted.calls).toHaveLength(3)
  })

  it('等待期间外部取消：立即中断，不再重跑', async () => {
    vi.stubEnv('DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS', '60000')
    scripted.attempts = [{ events: [], result: rateLimited(100) }]
    const ac = new AbortController()
    const pending = createCliLlmClient('claude').chat(params({ signal: ac.signal }))
    setTimeout(() => ac.abort(), 30)
    await expect(pending).rejects.toThrow()
    expect(scripted.calls).toHaveLength(1)
  })
})
