import { describe, it, expect } from 'vitest'
import { DirectReplyNode } from './direct-reply.node.js'
import type { INodeData, IExecutionContext } from '../../types/index.js'

function makeNodeData(message: string): INodeData {
  return {
    id: 'n1',
    name: 'directReplyAgentflow',
    inputs: { directReplyMessage: message },
  }
}

function makeContext(opts: Partial<IExecutionContext> = {}): IExecutionContext {
  return {
    chatId: 'c1',
    runId: 'r1',
    state: {},
    isLastNode: false,
    ...opts,
  }
}

describe('DirectReplyNode', () => {
  it('returns the configured message as output.content', async () => {
    const node = new DirectReplyNode()
    const result = await node.run(makeNodeData('hello there'), '', makeContext())
    expect(result.output.content).toBe('hello there')
    expect(result.id).toBe('n1')
    expect(result.name).toBe('directReplyAgentflow')
  })

  it('returns the non-streamed output shape as the last node', async () => {
    const node = new DirectReplyNode()
    const result = await node.run(
      makeNodeData('last node message'),
      '',
      makeContext({ isLastNode: true }),
    )
    expect(result).toEqual({
      id: 'n1',
      name: 'directReplyAgentflow',
      input: { message: 'last node message' },
      output: { content: 'last node message' },
      state: {},
    })
  })

  it('handles empty message gracefully', async () => {
    const node = new DirectReplyNode()
    const result = await node.run(makeNodeData(''), '', makeContext())
    expect(result.output.content).toBe('')
  })

  it('has correct static metadata', () => {
    const node = new DirectReplyNode()
    expect(node.name).toBe('directReplyAgentflow')
    expect(node.type).toBe('DirectReply')
    expect(node.category).toBe('agent')
    expect(node.inputs).toHaveLength(1)
    expect(node.inputs[0].name).toBe('directReplyMessage')
  })
})
