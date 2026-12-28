/**
 * 节点类型的展示名单源（2026-12-28 产品走查）：面板 / 新建节点缺省名 / 模板预览 /
 * 检查器同一个名字。
 *   §1 十类节点都有界面名键；模板预览的 kind（去 Agentflow 后缀）解析到同一个键
 *   §2 未知类型：退回注册表 label，再退回原名；分类未知退回键本身
 *   §3 归一化：没有 label 的节点用 labelFor（编辑器注入 t()），显式 label 不动
 */
import { describe, it, expect } from 'vitest'
import {
  NODE_TYPE_LABELS,
  knownNodeTypeLabel,
  nodeCategoryLabel,
  nodeTypeLabel,
  nodeTypeLabelOfKind,
} from './node-spec'
import { CANVAS_NODES } from '@dagents/workflow'
import { normalizeDocument } from '../model/normalize'

describe('node-spec 展示名单源', () => {
  it('§1 注册表的每个节点都有界面名；kind 与注册名解析到同一个键', () => {
    for (const meta of CANVAS_NODES) {
      expect(NODE_TYPE_LABELS[meta.name], meta.name).toBeTruthy()
    }
    expect(nodeTypeLabel('directReplyAgentflow')).toBe('直接回复')
    expect(nodeTypeLabelOfKind('directReply')).toBe('直接回复')
    expect(nodeTypeLabelOfKind('platformAgent')).toBe('Agent (CLI)')
    expect(nodeTypeLabelOfKind('start')).toBe('开始')
  })

  it('§2 未知类型不乱猜', () => {
    expect(knownNodeTypeLabel('mysteryAgentflow')).toBeUndefined()
    expect(nodeTypeLabel('mysteryAgentflow')).toBe('mysteryAgentflow')
    expect(nodeTypeLabelOfKind('mystery')).toBe('mysteryAgentflow')
    expect(nodeCategoryLabel('start')).toBe('入口')
    expect(nodeCategoryLabel('whatever')).toBe('whatever')
  })

  it('§3 归一化：缺 label 的节点走 labelFor；显式 label 原样保留', () => {
    const doc = normalizeDocument(
      {
        nodes: [
          {
            id: 'a',
            type: 'customNode',
            position: { x: 0, y: 0 },
            data: { name: 'startAgentflow' },
          },
          {
            id: 'b',
            type: 'customNode',
            position: { x: 0, y: 0 },
            data: { name: 'directReplyAgentflow', label: '给用户的答复' },
          },
        ],
        edges: [],
      },
      (name) => (name === 'startAgentflow' ? 'Start' : undefined),
    )
    expect(doc.nodes[0]!.data.label).toBe('Start')
    expect(doc.nodes[1]!.data.label).toBe('给用户的答复')
    // 缺省 labelFor = 自然键
    expect(
      normalizeDocument({
        nodes: [
          { id: 'c', type: 'customNode', position: { x: 0, y: 0 }, data: { name: 'llmAgentflow' } },
        ],
        edges: [],
      }).nodes[0]!.data.label,
    ).toBe('LLM')
  })
})
