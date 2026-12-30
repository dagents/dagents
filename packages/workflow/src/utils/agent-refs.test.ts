import { describe, it, expect } from 'vitest'
import { findAgentReferences, isPlatformAgentNode, readNodeAgentId } from './agent-refs.js'

describe('findAgentReferences', () => {
  const agentId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'

  it('returns empty for non-object / missing nodes', () => {
    expect(findAgentReferences(null, agentId)).toEqual([])
    expect(findAgentReferences(undefined, agentId)).toEqual([])
    expect(findAgentReferences({}, agentId)).toEqual([])
    expect(findAgentReferences({ nodes: 'bad' }, agentId)).toEqual([])
  })

  it('finds reference in the canonical canvas shape (type customNode + data.name)', () => {
    // 画布今天保存的形态——此前节点类型判断只认 vendor 形态，这类节点被整段跳过。
    const flow = {
      nodes: [
        { id: 'node-c1', type: 'customNode', data: { name: 'platformAgentAgentflow', inputs: { agentId } } },
        { id: 'node-c2', type: 'customNode', data: { name: 'llmAgentflow', inputs: { agentId } } },
      ],
    }
    expect(findAgentReferences(flow, agentId)).toEqual(['node-c1'])
  })

  it('finds reference from data.inputs.agentId', () => {
    const flow = {
      nodes: [
        {
          id: 'node-1',
          type: 'platformAgentAgentflow',
          data: { inputs: { agentId } },
        },
      ],
    }
    expect(findAgentReferences(flow, agentId)).toEqual(['node-1'])
  })

  it('finds reference from flattened data.agentId', () => {
    const flow = {
      nodes: [
        {
          id: 'node-2',
          name: 'platformAgentAgentflow',
          data: { agentId },
        },
      ],
    }
    expect(findAgentReferences(flow, agentId)).toEqual(['node-2'])
  })

  it('ignores non-platform-agent nodes', () => {
    const flow = {
      nodes: [
        { id: 'node-3', type: 'llmAgentflow', data: { inputs: { model: 'x' } } },
      ],
    }
    expect(findAgentReferences(flow, agentId)).toEqual([])
  })

  it('returns multiple matches', () => {
    const flow = {
      nodes: [
        { id: 'n1', type: 'platformAgentAgentflow', data: { inputs: { agentId } } },
        { id: 'n2', type: 'platformAgentAgentflow', data: { agentId } },
        { id: 'n3', type: 'platformAgentAgentflow', data: { inputs: { agentId: 'other' } } },
      ],
    }
    expect(findAgentReferences(flow, agentId)).toEqual(['n1', 'n2'])
  })
})

describe('isPlatformAgentNode', () => {
  it('recognises all three stored shapes and rejects the rest', () => {
    expect(isPlatformAgentNode({ type: 'platformAgentAgentflow' })).toBe(true)
    expect(isPlatformAgentNode({ name: 'platformAgentAgentflow' })).toBe(true)
    expect(isPlatformAgentNode({ type: 'customNode', data: { name: 'platformAgentAgentflow' } })).toBe(true)
    expect(isPlatformAgentNode({ type: 'customNode', data: { name: 'llmAgentflow' } })).toBe(false)
    expect(isPlatformAgentNode(null)).toBe(false)
    expect(isPlatformAgentNode('x')).toBe(false)
  })
})

describe('readNodeAgentId', () => {
  it('prefers data.inputs.agentId and falls back to flattened data.agentId', () => {
    expect(readNodeAgentId({ data: { inputs: { agentId: 'nested' }, agentId: 'flat' } })).toBe('nested')
    expect(readNodeAgentId({ data: { agentId: 'flat' } })).toBe('flat')
  })

  it('returns undefined for unbound / empty / malformed nodes', () => {
    expect(readNodeAgentId({ data: { inputs: { agentId: '' } } })).toBeUndefined()
    expect(readNodeAgentId({ data: { name: 'llmAgentflow' } })).toBeUndefined()
    expect(readNodeAgentId({ data: 'not-an-object' })).toBeUndefined()
    expect(readNodeAgentId(undefined)).toBeUndefined()
  })
})
