/**
 * topology-explain —— 拓扑诊断的人话层（挑刺客户第 2 轮）。
 *   §1 按 code 出中文译文，节点 id 换成画布上的名字
 *   §2 认不出的 code（权限声明等其它校验器）原样给 repair ?? message
 *   §3 环路 / 多个开始：结构化定位（path / nodes）也换名字
 *   §4 真·校验器产出走一遍（不是手造的 issue）
 */
import { describe, it, expect } from 'vitest'
import { validateFlowTopology } from '@dagents/workflow'
import {
  explainTopologyIssue,
  explainTopologyIssues,
  nodeLabelResolver,
} from '@/lib/topology-explain'

const t = (key: string, params?: Record<string, string | number>) =>
  params ? key.replace(/\{(\w+)\}/g, (_, k) => String(params[k])) : key

describe('explainTopologyIssue', () => {
  const nodes = [
    { id: 'start_0', data: { label: '开始' } },
    { id: 'llmAgentflow_0', data: { label: '调研取证' } },
  ]
  const ctx = { nodeLabel: nodeLabelResolver(nodes), t }

  it('§1 裸 id 换成节点名，中文译文', () => {
    expect(
      explainTopologyIssue(
        { code: 'unconnected-node', node: 'llmAgentflow_0', message: 'node "llmAgentflow_0" …' },
        ctx,
      ),
    ).toBe('节点「调研取证」没连线，运行时会被跳过')
    expect(
      explainTopologyIssue(
        { code: 'unknown-node-type', node: 'x_9', type: 'fooAgentflow', message: 'unknown…' },
        ctx,
      ),
    ).toBe('节点「x_9」的类型「fooAgentflow」引擎不认识')
  })

  it('§2 认不出的 code：repair 优先，其次 message', () => {
    expect(
      explainTopologyIssue(
        { node: 'a', message: 'machine text', repair: '选一个 Agent', severity: 'repairable' },
        ctx,
      ),
    ).toBe('选一个 Agent')
    expect(explainTopologyIssue({ node: 'a', message: 'machine text' }, ctx)).toBe('machine text')
    expect(explainTopologyIssue({ node: 'a', message: 'raw warning' }, ctx)).toBe('raw warning')
  })

  it('§3 环路与多个开始的结构化定位也换名字', () => {
    expect(
      explainTopologyIssue(
        {
          code: 'cycle',
          node: 'start_0',
          path: ['start_0', 'llmAgentflow_0', 'start_0'],
          message: 'cycle detected…',
        },
        ctx,
      ),
    ).toBe(
      '成环了：开始 → 调研取证 → 开始——引擎只跑有向无环图，连线不能回指上游；要「循环直到」请用迭代节点',
    )
    expect(
      explainTopologyIssue(
        { code: 'multiple-start', nodes: ['start_0'], message: 'multiple…' },
        ctx,
      ),
    ).toBe('「开始」节点只能有一个，现在有：开始')
  })

  it('§4 真校验器：孤立 LLM 节点的 warning 出人话、不含裸 id', () => {
    const result = validateFlowTopology({
      nodes: [
        { id: 'start_0', type: 'flowNode', data: { name: 'startAgentflow', label: '开始' } },
        {
          id: 'llmAgentflow_0',
          type: 'flowNode',
          data: { name: 'llmAgentflow', label: '调研取证' },
        },
      ],
      edges: [],
    })
    const texts = explainTopologyIssues(result.warnings, ctx)
    expect(texts).toEqual(['节点「调研取证」没连线，运行时会被跳过'])
    expect(texts[0]).not.toContain('llmAgentflow_0')
  })
})
