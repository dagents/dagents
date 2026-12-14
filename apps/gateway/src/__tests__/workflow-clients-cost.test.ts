/**
 * createCliLlmClient 的成本与真实模型透传（案例盈利轮）：
 *  1. chat / chatStream 的 usage 带 `cost` + `models`，`model` 是真实主模型
 *     （不再是合成名 `cli:<kind>`——价格表无从下手，主执行路径永远未计价）；
 *  2. 多模型一次调用：主模型 = token 最多者；
 *  3. 失败路径：已烧掉的用量与成本挂在错误对象上（引擎落 failed span）。
 */
import { describe, it, expect, vi } from 'vitest'

const scripted = vi.hoisted(() => ({
  events: [] as unknown[],
  result: null as unknown,
}))

vi.mock('@dagents/db', () => ({
  runQuery: vi.fn().mockResolvedValue({ records: [], affected: 1 }),
}))

vi.mock('@dagents/agent-adapters', () => ({
  createBackend: () => ({
    execute: () => ({
      events: (async function* () {
        for (const e of scripted.events) yield e
      })(),
      result: Promise.resolve(scripted.result),
    }),
  }),
}))

import { createCliLlmClient } from '../routes/workflow-clients.js'

const OPUS = {
  inputTokens: 12035,
  outputTokens: 2,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0.060225,
}

function client() {
  return createCliLlmClient('claude', undefined, 'run-cost-1')
}

describe('CLI client — 成本与真实模型', () => {
  it('chat：usage 带 cost / models，model = 真实主模型', async () => {
    scripted.events = [{ type: 'text', content: 'ok' }]
    scripted.result = {
      status: 'completed',
      output: 'ok',
      durationMs: 1,
      usage: { 'claude-opus-5': OPUS },
    }
    const out = await client().chat({ model: '', messages: [{ role: 'user', content: 'hi' }] })
    expect(out.model).toBe('claude-opus-5')
    expect(out.usage).toMatchObject({
      prompt_tokens: 12035,
      completion_tokens: 2,
      inputTokens: 12035,
      outputTokens: 2,
      cost: 0.060225,
    })
    expect(out.usage?.models?.['claude-opus-5']?.basis).toBe('reported')
  })

  it('一次调用跨多模型：主模型取 token 最多者，成本相加', async () => {
    scripted.events = [{ type: 'text', content: 'ok' }]
    scripted.result = {
      status: 'completed',
      output: 'ok',
      durationMs: 1,
      usage: {
        'claude-haiku-x': { inputTokens: 300, outputTokens: 12, costUsd: 0.0004 },
        'claude-opus-5': OPUS,
      },
    }
    const out = await client().chat({ model: '', messages: [{ role: 'user', content: 'hi' }] })
    expect(out.model).toBe('claude-opus-5')
    expect(out.usage?.cost).toBeCloseTo(0.060625)
  })

  it('没有用量可判时 model 退回路由名 cli:<kind>', async () => {
    scripted.events = [{ type: 'text', content: 'ok' }]
    scripted.result = { status: 'completed', output: 'ok', durationMs: 1, usage: {} }
    const out = await client().chat({ model: '', messages: [{ role: 'user', content: 'hi' }] })
    expect(out.model).toBe('cli:claude')
    expect(out.usage).toBeUndefined()
  })

  it('未完成：错误对象带着已烧的用量与成本', async () => {
    scripted.events = [{ type: 'text', content: 'partial' }]
    scripted.result = {
      status: 'timeout',
      output: 'partial',
      error: 'inactivity watchdog',
      durationMs: 1,
      usage: { 'claude-opus-5': OPUS },
    }
    let caught: (Error & { usage?: Record<string, unknown> }) | null = null
    try {
      await client().chat({ model: '', messages: [{ role: 'user', content: 'hi' }] })
    } catch (err) {
      caught = err as Error & { usage?: Record<string, unknown> }
    }
    expect(caught).not.toBeNull()
    expect(caught!.message).toContain('timeout')
    expect(caught!.usage).toMatchObject({ inputTokens: 12035, outputTokens: 2 })
    expect(caught!.usage?.cost).toBeCloseTo(0.060225)
  })

  it('chatStream：末个 usage chunk 同款形状 + 真实模型', async () => {
    scripted.events = [{ type: 'text', content: 'ok' }]
    scripted.result = {
      status: 'completed',
      output: 'ok',
      durationMs: 1,
      usage: { 'claude-opus-5': OPUS },
    }
    const chunks: Array<Record<string, unknown>> = []
    for await (const chunk of client().chatStream({
      model: '',
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      chunks.push(chunk as Record<string, unknown>)
    }
    const usageChunk = chunks.find((c) => c.usage != null)
    expect(usageChunk?.model).toBe('claude-opus-5')
    expect((usageChunk?.usage as Record<string, unknown>).cost).toBeCloseTo(0.060225)
  })
})
