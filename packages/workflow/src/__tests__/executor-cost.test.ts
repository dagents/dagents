import { describe, it, expect } from 'vitest'
import { DagExecutor } from '../engine/executor.js'
import { NodeRegistry } from '../engine/node-registry.js'
import type {
  INode,
  INodeData,
  INodeOutput,
  IExecutionContext,
  ITokenUsage,
} from '../types/index.js'
import type { FlowData } from '../types/flow.js'

/**
 * 引擎成本透传（案例盈利轮）：宿主在节点 usage 上报的 `cost` 落到
 * `IExecutedNode.cost`——此前引擎恒写 null，span / 账单 / runs.cost 全线
 * 为 0 的根因之一。失败节点同样透传（被看门狗清理的 CLI 调用把已烧的
 * 用量挂在错误对象上）。
 */

const PRICED: ITokenUsage = {
  prompt_tokens: 100,
  completion_tokens: 20,
  total_tokens: 120,
  inputTokens: 100,
  outputTokens: 20,
  cost: 0.0125,
  models: { 'm-1': { inputTokens: 100, outputTokens: 20, cost: 0.0125, basis: 'reported' } },
}

function nodeReporting(name: string, usage: ITokenUsage): INode {
  return {
    label: name,
    name,
    version: 1,
    type: name,
    category: 'Test',
    color: '#000',
    inputs: [],
    async run(
      nodeData: INodeData,
      _input: unknown,
      _options: IExecutionContext,
    ): Promise<INodeOutput> {
      return { id: nodeData.id, name, input: {}, output: { content: 'ok' }, usage }
    },
  }
}

/** 失败节点：错误对象上挂着已烧掉的用量（gateway CLI 客户端的失败路径协议）。 */
function nodeFailingWithUsage(name: string, usage: ITokenUsage): INode {
  return {
    label: name,
    name,
    version: 1,
    type: name,
    category: 'Test',
    color: '#000',
    inputs: [],
    async run(
      nodeData: INodeData,
      _input: unknown,
      _options: IExecutionContext,
    ): Promise<INodeOutput> {
      throw Object.assign(new Error('burned then failed'), { usage })
    },
  }
}

function flow(...names: string[]): FlowData {
  return {
    nodes: names.map((n) => ({ id: n, data: { name: n } })),
    edges: names.slice(1).map((n, i) => ({ id: `e${i}`, source: names[i]!, target: n })),
  }
}

async function run(nodes: INode[], ...names: string[]) {
  const registry = new NodeRegistry()
  for (const n of nodes) registry.register(n)
  const executor = new DagExecutor(registry)
  return executor.execute(flow(...names), 'seed', {
    chatId: 'c1',
    runId: 'r1',
    state: {},
    isLastNode: false,
  })
}

describe('DagExecutor — 节点成本透传', () => {
  it('usage.cost 落到 executed.cost，usage 对象原样保留（含 models 明细）', async () => {
    const result = await run([nodeReporting('pricedNode', PRICED)], 'pricedNode')
    const en = result.executedNodes.find((n) => n.nodeId === 'pricedNode')!
    expect(en.cost).toBeCloseTo(0.0125)
    expect(en.tokens).toEqual(PRICED)
  })

  it('未计价的 usage → cost 为 null', async () => {
    const unpriced: ITokenUsage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 }
    const result = await run([nodeReporting('unpricedNode', unpriced)], 'unpricedNode')
    expect(result.executedNodes[0]!.cost).toBeNull()
  })

  it('失败节点把错误对象上的用量与成本一并落账', async () => {
    const result = await run([nodeFailingWithUsage('burn', PRICED)], 'burn')
    expect(result.status).toBe('failed')
    const en = result.executedNodes[0]!
    expect(en.status).toBe('failed')
    expect(en.cost).toBeCloseTo(0.0125)
    expect(en.tokens).toEqual(PRICED)
  })

  it('不带 usage 的节点 → tokens 与 cost 都是 null（非 LLM 节点现状不变）', async () => {
    const result = await run([nodeReporting('bare', undefined as unknown as ITokenUsage)], 'bare')
    expect(result.executedNodes[0]!.tokens).toBeNull()
    expect(result.executedNodes[0]!.cost).toBeNull()
  })
})
