/**
 * runStructuredLlm — 结构化 LLM 调用的单源修复循环（flow-generator 的
 * 工作流生成 / agent-factory 的协作方案与 AI 点将三处共用）。
 */
import { describe, it, expect } from 'vitest'
import {
  runStructuredLlm,
  buildStructuredRepairInstruction,
  type StructuredMessage,
} from '../lib/structured-llm.js'

/** 按调用次序返回预置输出，并记录每轮收到的消息。 */
function engineScripted(outputs: string[], engineUsed = 'test') {
  const seen: StructuredMessage[][] = []
  let i = 0
  const callEngine = async (messages: StructuredMessage[]) => {
    seen.push(messages)
    const text = outputs[Math.min(i, outputs.length - 1)]!
    i += 1
    return { text, engineUsed }
  }
  return { callEngine, seen }
}

const parseIntVerdict = (text: string) => {
  const n = Number(text)
  return Number.isFinite(n)
    ? { ok: true as const, value: n }
    : { ok: false as const, errors: [`not a number: ${text}`] }
}
const initial: StructuredMessage[] = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'u' },
]

describe('runStructuredLlm', () => {
  it('首轮即合格：一次引擎调用，零修复轮', async () => {
    const engine = engineScripted(['42'])
    const result = await runStructuredLlm({
      callEngine: engine.callEngine,
      messages: initial,
      parse: parseIntVerdict,
      repairInstruction: (errors) => errors.join('; '),
    })
    expect(result).toMatchObject({
      ok: true,
      value: 42,
      repairRounds: 0,
      engineUsed: 'test',
      rawText: '42',
    })
    expect(engine.seen).toHaveLength(1)
    expect(engine.seen[0]).toEqual(initial)
  })

  it('首轮不合格 → 把错误清单喂回同一引擎修复一轮 → 复检通过', async () => {
    const engine = engineScripted(['nope', '7'])
    const result = await runStructuredLlm({
      callEngine: engine.callEngine,
      messages: initial,
      parse: parseIntVerdict,
      repairInstruction: (errors) => `fix: ${errors.join('|')}`,
    })
    expect(result).toMatchObject({ ok: true, value: 7, repairRounds: 1 })
    expect(engine.seen).toHaveLength(2)
    // 修复轮消息 = 原消息 + 上一轮输出回显 + 修复指令
    expect(engine.seen[1]).toEqual([
      ...initial,
      { role: 'assistant', content: 'nope' },
      { role: 'user', content: 'fix: not a number: nope' },
    ])
    // 原消息数组不被改动
    expect(initial).toHaveLength(2)
  })

  it('修复后仍不合格：达到上限即显式失败，不再追加调用', async () => {
    const engine = engineScripted(['a', 'b', 'c'])
    const result = await runStructuredLlm({
      callEngine: engine.callEngine,
      messages: initial,
      parse: parseIntVerdict,
      repairInstruction: () => 'fix',
      maxRepairRounds: 1,
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.errors).toEqual(['not a number: b'])
      expect(result.repairRounds).toBe(1)
    }
    expect(engine.seen).toHaveLength(2)
  })

  it('maxRepairRounds 放宽到 2：第三轮才合格', async () => {
    const engine = engineScripted(['x', 'y', '3'])
    const repairs: number[] = []
    const result = await runStructuredLlm({
      callEngine: engine.callEngine,
      messages: initial,
      parse: parseIntVerdict,
      repairInstruction: () => 'fix',
      maxRepairRounds: 2,
      onRepair: ({ round }) => repairs.push(round),
    })
    expect(result).toMatchObject({ ok: true, value: 3, repairRounds: 2 })
    expect(repairs).toEqual([1, 2])
  })

  it('引擎抛错不在这里吞——原样抛给调用方映射 stage=llm', async () => {
    await expect(
      runStructuredLlm({
        callEngine: async () => {
          throw new Error('cli down')
        },
        messages: initial,
        parse: parseIntVerdict,
        repairInstruction: () => 'fix',
      }),
    ).rejects.toThrow('cli down')
  })

  it('回传给修复轮的上一轮输出截断到 8000 字符', async () => {
    const huge = 'x'.repeat(10_000)
    const engine = engineScripted([huge, '1'])
    await runStructuredLlm({
      callEngine: engine.callEngine,
      messages: initial,
      parse: parseIntVerdict,
      repairInstruction: () => 'fix',
    })
    const echo = engine.seen[1]!.at(-2)!
    expect(echo.role).toBe('assistant')
    expect(echo.content).toHaveLength(8000)
  })
})

describe('buildStructuredRepairInstruction', () => {
  it('编号错误清单 + 只输出 JSON 本体，产物名进首句与重出指令', () => {
    const text = buildStructuredRepairInstruction(
      ['缺少 start 节点', '[n2] 边引用不存在的节点'],
      '工作流',
    )
    expect(text).toContain('你刚才生成的工作流 JSON 未通过平台校验')
    expect(text).toContain('1. 缺少 start 节点')
    expect(text).toContain('2. [n2] 边引用不存在的节点')
    expect(text).toContain('重新输出完整的工作流 JSON')
    expect(text).toContain('只输出 JSON 本体')
  })
})
