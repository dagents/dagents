/**
 * 节点规格适配层 —— `@dagents/workflow` 的 CANVAS_NODES（唯一单源）到画布
 * 消费形态的薄适配。不在 workflow 包里加任何东西；console 专属的关注点
 * （出句柄解析、分类展示）都在这层完成。
 */

import {
  CANVAS_NODES,
  NODE_CATEGORIES,
  type CanvasNodeMeta,
  type INodeParams,
} from '@dagents/workflow'
import { DEFAULT_OUTPUT_ID } from '../model/flow-document'

export interface OutputAnchorSpec {
  /** 句柄 id = 分支路由的 sourceHandle 值（执行语义）。 */
  id: string
  label: string
}

export interface NodeSpec {
  name: string
  label: string
  category: string
  categoryLabel: string
  color: string
  /** registry/icons.tsx 的图标键。 */
  icon: string
  description?: string
  inputs: INodeParams[]
  outputs: OutputAnchorSpec[]
  defaultData: Record<string, unknown>
}

export const NODE_SPECS: NodeSpec[] = CANVAS_NODES.map((meta) => toSpec(meta))

const SPEC_BY_NAME = new Map(NODE_SPECS.map((s) => [s.name, s]))

export function getSpec(name: string): NodeSpec | undefined {
  return SPEC_BY_NAME.get(name)
}

/**
 * 节点说明的界面文案（自然键，渲染处走 t()）。引擎注册表的 description 是
 * 面向开发者的中英混排文案，画布节点卡 / 节点面板按 locale 显示这里的产品文案；
 * 引擎新增而这里没收的节点回退注册表原文。
 */
export const NODE_DESCRIPTIONS: Record<string, string> = {
  startAgentflow: '工作流入口节点',
  platformAgentAgentflow: '引用平台上的 Agent，使用其指令和模型配置进行推理',
  llmAgentflow: '大语言模型调用',
  httpAgentflow: '发起 HTTP 请求',
  conditionAgentflow: '基于条件的分支',
  iterationAgentflow: '遍历列表项，逐项执行循环体',
  executeFlowAgentflow: '执行子工作流（共享本次运行的智能体与技能）',
  humanInputAgentflow: '暂停等待人工输入',
  directReplyAgentflow: '直接回复用户',
  customFunctionAgentflow: '执行自定义 JavaScript 代码',
}

/** 节点说明的界面文案键（无说明的节点返回 undefined）。 */
export function nodeDescription(spec: NodeSpec): string | undefined {
  return NODE_DESCRIPTIONS[spec.name] ?? spec.description
}

/**
 * 节点类型的界面名（自然键，渲染处走 t()）——**展示名单源**（2026-12-28 产品走查）：
 * 此前同一个类型三处三个名字：面板用注册表的英文 label（Direct Reply / Human Input）、
 * 新建节点的缺省名也是它、模板预览又是小写注册名（directReply / platformAgent）。
 * 面板 / 新建节点缺省名 / 模板预览 / 检查器都从这里取；引擎新增而这里没收的节点
 * 回退注册表 label。
 */
export const NODE_TYPE_LABELS: Record<string, string> = {
  startAgentflow: '开始',
  platformAgentAgentflow: 'Agent (CLI)',
  llmAgentflow: 'LLM',
  httpAgentflow: 'HTTP 请求',
  conditionAgentflow: '条件分支',
  iterationAgentflow: '循环',
  executeFlowAgentflow: '子流程',
  humanInputAgentflow: '人工输入',
  directReplyAgentflow: '直接回复',
  customFunctionAgentflow: '自定义函数',
}

/** 分类的界面名（自然键）；注册表的分类 label 也是英文（Flow Control）。 */
export const NODE_CATEGORY_LABELS: Record<string, string> = {
  start: '入口',
  agent: '智能体',
  logic: '逻辑',
  tools: '工具',
  flow: '流程控制',
}

/** 已知类型的界面名键（收了的类型给自然键，没收的给注册表 label）；未知类型 undefined。 */
export function knownNodeTypeLabel(name: string): string | undefined {
  return NODE_TYPE_LABELS[name] ?? SPEC_BY_NAME.get(name)?.label
}

/** 注册名 → 界面名键（未知节点退回原名）。 */
export function nodeTypeLabel(name: string): string {
  return knownNodeTypeLabel(name) ?? name
}

/**
 * 节点在界面上的名字。缺省名是建节点那一刻按当时语言固化进数据的（「开始」「LLM」），
 * 之后切语言不跟着走——EN 界面里旧流程的节点还叫「开始」（挑刺客户第 2 轮）。
 * label 等于类型缺省名（中文键或注册表英文 label）时按当前语言译；用户改过名的原样。
 */
export function displayNodeLabel(
  label: string,
  type: string,
  t: (key: string) => string,
): string {
  const key = knownNodeTypeLabel(type)
  if (!key) return label
  const en = SPEC_BY_NAME.get(type)?.label
  return label === key || label === en ? t(key) : label
}

/** 模板预览的 kind（网关给的是注册名去掉 Agentflow 后缀，如 directReply）→ 同一个界面名。 */
export function nodeTypeLabelOfKind(kind: string): string {
  return nodeTypeLabel(/Agentflow$/.test(kind) ? kind : `${kind}Agentflow`)
}

/** 分类键 → 界面名键（未知回退键本身）。 */
export function nodeCategoryLabel(key: string): string {
  return NODE_CATEGORY_LABELS[key] ?? key
}

/** 出句柄锚点列表；未知节点退化为单一默认锚点（渲染占位卡用）。 */
export function anchorsOf(name: string): OutputAnchorSpec[] {
  return SPEC_BY_NAME.get(name)?.outputs ?? [{ id: DEFAULT_OUTPUT_ID, label: 'Output' }]
}

function toSpec(meta: CanvasNodeMeta): NodeSpec {
  const outputs =
    meta.outputs && meta.outputs.length > 0
      ? meta.outputs.map((o) => ({ id: o.name, label: o.label }))
      : [{ id: DEFAULT_OUTPUT_ID, label: 'Output' }]
  return {
    name: meta.name,
    label: meta.label,
    category: meta.category,
    categoryLabel: NODE_CATEGORIES[meta.category as keyof typeof NODE_CATEGORIES]?.label ?? meta.category,
    color: meta.color,
    icon: meta.icon,
    ...(meta.description ? { description: meta.description } : {}),
    inputs: meta.inputs,
    outputs,
    defaultData: meta.defaultData,
  }
}

/** 面板分组：保持注册表顺序的类目列表（空类目自动隐藏）。 */
export function specGroups(): { key: string; label: string; specs: NodeSpec[] }[] {
  const groups: { key: string; label: string; specs: NodeSpec[] }[] = []
  for (const spec of NODE_SPECS) {
    let g = groups.find((x) => x.key === spec.category)
    if (!g) {
      g = { key: spec.category, label: spec.categoryLabel, specs: [] }
      groups.push(g)
    }
    g.specs.push(spec)
  }
  return groups
}
