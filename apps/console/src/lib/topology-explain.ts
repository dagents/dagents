/**
 * topology-explain.ts —— 拓扑诊断的人话层（挑刺客户第 2 轮，2026-12-28）。
 *
 * `validateFlowTopology` 的 message 是英文机器串且带裸节点 id（「node
 * "llmAgentflow_0" is not connected…」），此前画布保存 toast 直接把它拼在
 * 中文前缀后面。这里按诊断的机器可读 `code` 出译文，并把节点 id 换成节点在
 * 画布上的名字；认不出的 code（权限声明等其它校验器）原样给 repair ?? message。
 *
 * 与 `run-error-explain.ts` 同一个原则：措辞集中在这一个文件 + i18n 词典，
 * 组件里不写 if。
 */
import type { TopologyError, TopologyWarning } from '@dagents/workflow'

export type TopologyIssue = TopologyError | TopologyWarning

export interface ExplainContext {
  /** 节点 id → 画布上的名字（找不到回落 id）。 */
  nodeLabel: (id: string) => string
  t: (key: string, params?: Record<string, string | number>) => string
}

/** 从画布文档建 nodeLabel 解析器：label 为空回落 id。 */
export function nodeLabelResolver(
  nodes: ReadonlyArray<{ id: string; data?: { label?: unknown } }>,
): (id: string) => string {
  const labels = new Map<string, string>()
  for (const n of nodes) {
    if (typeof n.data?.label === 'string' && n.data.label) labels.set(n.id, n.data.label)
  }
  return (id) => labels.get(id) ?? id
}

/** 单条诊断 → 人话。 */
export function explainTopologyIssue(issue: TopologyIssue, ctx: ExplainContext): string {
  const { t, nodeLabel } = ctx
  const name = (id?: string): string => (id ? nodeLabel(id) : '')
  switch (issue.code) {
    case 'invalid-flow-data':
      return t('流程数据读不出来：{detail}', {
        detail: issue.message.replace(/^invalid flow data:\s*/, ''),
      })
    case 'no-nodes':
      return t('流程还是空的，没有节点')
    case 'missing-node-type':
      return t('节点「{name}」没有类型，引擎不知道怎么跑', { name: name(issue.node) })
    case 'unknown-node-type':
      return t('节点「{name}」的类型「{type}」引擎不认识', {
        name: name(issue.node),
        type: issue.type ?? '',
      })
    case 'no-start':
      return t('没有「开始」节点，不知道从哪儿起跑')
    case 'multiple-start':
      return t('「开始」节点只能有一个，现在有：{names}', {
        names: (issue.nodes ?? []).map(nodeLabel).join('、'),
      })
    case 'dangling-edge':
      return t('有连线指向不存在的节点')
    case 'cycle':
      return t('成环了：{path}——引擎只跑有向无环图，连线不能回指上游；要「循环直到」请用迭代节点', {
        path: (issue.path ?? []).map(nodeLabel).join(' → '),
      })
    case 'agent-unbound':
      return t('Agent 节点「{name}」还没选 Agent，执行会失败', { name: name(issue.node) })
    case 'unknown-template-root':
      return t('节点「{name}」引用了不存在的变量 {vars}，运行时会原样留着', {
        name: name(issue.node),
        vars: (issue.vars ?? []).map((v) => `{{${v}}}`).join('、'),
      })
    case 'unconnected-node':
      return t('节点「{name}」没连线，运行时会被跳过', { name: name(issue.node) })
    default:
      return ('repair' in issue ? issue.repair : undefined) ?? issue.message
  }
}

/** 诊断清单 → 人话清单（保留顺序）。 */
export function explainTopologyIssues(
  issues: ReadonlyArray<TopologyIssue>,
  ctx: ExplainContext,
): string[] {
  return issues.map((issue) => explainTopologyIssue(issue, ctx))
}
