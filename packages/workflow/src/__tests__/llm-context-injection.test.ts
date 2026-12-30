import { describe, it, expect, beforeEach } from 'vitest'
import { DagExecutor } from '../engine/executor.js'
import { NodeRegistry } from '../engine/node-registry.js'
import { StartNode } from '../nodes/start/start.node.js'
import { LLMNode } from '../nodes/llm/llm.node.js'
import type { IExecutionContext } from '../types/index.js'
import type { FlowData } from '../types/flow.js'

/**
 * P2a 注入语义 + P1a 预算：LLM 节点收「flow 上下文块 + 节点 system」，
 * user 正文带上游输入；contextBudget 对账挂进输出（span 可查）。
 */

function makeCaptureClient() {
  const calls: Array<{ messages: Array<{ role: string; content: string }> }> = []
  const client = {
    chat: async (params: { messages: Array<{ role: string; content: string }> }) => {
      calls.push({ messages: params.messages })
      return { text: '回复正文', usage: { total_tokens: 3 } }
    },
  }
  return { calls, client }
}

const node = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'customNode',
  position: { x: 0, y: 0 },
  data: { name, label: id, ...extra },
})

describe('LLM 节点上下文注入（P2a flow 上下文 + P1a 上下文预算）', () => {
  let registry: NodeRegistry
  let cap: ReturnType<typeof makeCaptureClient>
  beforeEach(() => {
    registry = new NodeRegistry()
    registry.register(new StartNode())
    registry.register(new LLMNode())
    cap = makeCaptureClient()
  })

  const flow = (extra: Record<string, unknown>): FlowData => ({
    nodes: [
      node('s', 'startAgentflow'),
      node('l', 'llmAgentflow', { model: 'm', prompt: '做事', ...extra }),
    ],
    edges: [{ id: 'e1', source: 's', target: 'l' }],
  })

  it('flow 上下文块先于 user 消息注入，user 正文带上游输入，对账挂进输出', async () => {
    const result = await new DagExecutor(registry).execute(flow({}), '上游产出', {
      chatId: 'c',
      runId: 'r',
      state: {},
      isLastNode: true,
      llmClient: cap.client as unknown as IExecutionContext['llmClient'],
      flowContext: 'FLOW-CTX-BODY',
    })
    expect(result.status).toBe('success')
    const msgs = cap.calls[0]!.messages
    const contents = msgs.map((m) => m.content)
    expect(contents.some((c) => c.includes('【流程上下文】') && c.includes('FLOW-CTX-BODY'))).toBe(
      true,
    )
    // 顺序：flow 上下文 + system 在前，user 最后
    const flowIdx = contents.findIndex((c) => c.includes('FLOW-CTX-BODY'))
    const userIdx = contents.findIndex((c) => c.includes('做事'))
    expect(flowIdx).toBeLessThan(userIdx)
    // user 正文带上游输入
    expect(cap.calls[0]!.messages[msgs.length - 1]!.content).toContain('上游产出')
    // 对账账目在输出上
    const out = result.finalOutput as Record<string, unknown>
    expect((out.contextBudget as { inputChars: number }).inputChars).toBeGreaterThan(0)
  })

  it('contextCap 生效：上游输入被裁且对账留痕', async () => {
    const big = 'X'.repeat(5000)
    const result = await new DagExecutor(registry).execute(flow({ contextCap: 300 }), big, {
      chatId: 'c',
      runId: 'r',
      state: {},
      isLastNode: true,
      llmClient: cap.client as unknown as IExecutionContext['llmClient'],
    })
    expect(result.status).toBe('success')
    const out = result.finalOutput as { contextBudget: { capChars: number; inputChars: number } }
    expect(out.contextBudget.capChars).toBe(300)
    expect(out.contextBudget.inputChars).toBeLessThan(big.length)
    const userMsg = cap.calls[0]!.messages[cap.calls[0]!.messages.length - 1]!.content
    expect(userMsg).toContain('截断')
  })
})
