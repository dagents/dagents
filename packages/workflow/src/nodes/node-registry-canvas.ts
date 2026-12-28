import type { INodeParams } from '../types/node.js'
// 调色板新建节点的缺省档位（产品缺省 medium，见 thinking-level.ts）；只是取值单源，
// 不牵入执行代码——这份元数据前端要能单独 import。
import { DEFAULT_THINKING_LEVEL } from '../utils/thinking-level.js'

/**
 * Canvas node metadata — describes a node for the frontend editor.
 *
 * Used by the node panel, properties panel, and drag-and-drop canvas.
 * Separate from the runtime `INode` interface so the frontend can import
 * metadata without pulling in execution code.
 */
export interface CanvasNodeMeta {
  name: string
  label: string
  category: string
  color: string
  icon: string
  description?: string
  inputs: INodeParams[]
  outputs?: { name: string; label: string }[]
  defaultData: Record<string, unknown>
}

/**
 * Node category definitions — shared between metadata and the UI.
 */
export const NODE_CATEGORIES = {
  start: {
    label: 'Start',
    color: '#10b981',
  },
  agent: {
    label: 'Agent',
    color: '#8b5cf6',
  },
  logic: {
    label: 'Logic',
    color: '#f59e0b',
  },
  tools: {
    label: 'Tools',
    color: '#3b82f6',
  },
  flow: {
    label: 'Flow Control',
    color: '#ec4899',
  },
} as const

/**
 * Canvas node metadata — 10 nodes, CLI-agent-centric (D8 精简 2026-09-05；
 * 2026-10-04 复活 executeFlow 子流程节点——引擎侧 DB-free，宿主注入执行器).
 *
 * platformAgent is the hero node (a real CLI agent from the agents table);
 * everything else is minimal orchestration scaffolding. Removed types:
 * agent / tool / conditionAgent / loop / executeFlow / retriever — see
 * docs/canvas-replacement-architecture.md §D8.
 */
export const CANVAS_NODES: CanvasNodeMeta[] = [
  {
    name: 'startAgentflow',
    label: 'Start',
    category: 'start',
    color: '#10b981',
    icon: 'Play',
    description: 'Entry point of an agent flow',
    inputs: [
      {
        label: 'Variables',
        name: 'variables',
        type: 'json',
        description: 'Initial variables for the flow',
        default: {},
        rows: 4,
      },
    ],
    defaultData: {
      variables: {},
    },
  },
  {
    name: 'platformAgentAgentflow',
    label: 'Agent (CLI)',
    category: 'agent',
    color: '#8b5cf6',
    icon: 'Bot',
    description: '引用平台上的 Agent，使用其指令和模型配置进行推理',
    inputs: [
      {
        label: 'Agent',
        name: 'agentId',
        type: 'string',
        required: true,
        description: '平台 Agent ID（UUID）',
      },
      {
        label: '任务指令',
        name: 'systemPrompt',
        type: 'code',
        rows: 4,
        acceptVariable: true,
        description: '节点级任务指令，追加在 Agent 自身 instructions 之后',
      },
      {
        label: 'Max Iterations',
        name: 'maxIterations',
        type: 'number',
        default: 10,
        min: 1,
        step: 1,
        description: 'Agent 自主工具循环的最大轮数；到上限即停，产出可能不完整。留空用 10',
      },
      {
        label: '思考档位',
        name: 'thinkingLevel',
        type: 'options',
        options: [
          { label: '运行时默认', name: 'default' },
          { label: 'low', name: 'low' },
          { label: 'medium', name: 'medium' },
          { label: 'high', name: 'high' },
          { label: 'xhigh', name: 'xhigh' },
          { label: 'max', name: 'max' },
        ],
        default: 'default',
        description:
          '推理投入档位（CLI 即 --effort）。缺省用运行时默认；机械性的整理、改写用 low / medium 快得多也便宜得多，核查、推理类再往上调',
      },
      {
        label: 'Output Schema (JSON)',
        name: 'outputSchema',
        type: 'json',
        rows: 6,
        default: '',
        description:
          '可选 JSON Schema：要求 Agent 最终交付符合该结构的 JSON。三值裁决——合规收下（输出带 json 字段）/ 违规回喂修复 / 未交付追问；预算 3 次交互内仍不合规则节点诚实失败',
      },
      {
        label: '失败隔离',
        name: 'isolateFailure',
        type: 'boolean',
        default: false,
        description:
          '开启后本节点失败只剪枝其下游分支，run 以 partial_success 收尾——不拖垮其他分支',
      },
      {
        label: '指定为最终输出',
        name: 'finalOutput',
        type: 'boolean',
        default: false,
        description: '开启后本节点输出压过「拓扑最深节点」默认，成为 run 的最终输出',
      },
    ],
    defaultData: {
      agentId: '',
      systemPrompt: '',
      maxIterations: 10,
      thinkingLevel: DEFAULT_THINKING_LEVEL,
      outputSchema: '',
      isolateFailure: false,
      finalOutput: false,
    },
  },
  {
    name: 'llmAgentflow',
    label: 'LLM',
    category: 'agent',
    color: '#8b5cf6',
    icon: 'Brain',
    description: 'Large language model call',
    inputs: [
      {
        label: 'Model',
        name: 'model',
        type: 'options',
        required: true,
        options: [],
      },
      {
        label: 'System Prompt',
        name: 'systemPrompt',
        type: 'code',
        rows: 4,
        acceptVariable: true,
      },
      {
        label: 'Prompt',
        name: 'prompt',
        type: 'code',
        rows: 4,
        required: true,
        acceptVariable: true,
      },
      {
        label: 'Temperature',
        name: 'temperature',
        type: 'number',
        default: 0.7,
        min: 0,
        max: 2,
        step: 0.1,
        description: '采样随机性：0 最确定，越大越发散（常用 0–1）。留空用 0.7',
      },
      {
        label: '思考档位',
        name: 'thinkingLevel',
        type: 'options',
        options: [
          { label: '运行时默认', name: 'default' },
          { label: 'low', name: 'low' },
          { label: 'medium', name: 'medium' },
          { label: 'high', name: 'high' },
          { label: 'xhigh', name: 'xhigh' },
          { label: 'max', name: 'max' },
        ],
        default: 'default',
        description:
          '推理投入档位（CLI 即 --effort）。缺省用运行时默认；机械性的整理、改写用 low / medium 快得多也便宜得多，核查、推理类再往上调',
      },
      {
        label: 'Output Schema (JSON)',
        name: 'outputSchema',
        type: 'json',
        rows: 6,
        default: '',
        description:
          '可选 JSON Schema：要求只输出符合结构的 JSON（输出带 json 字段；做一轮格式修复重试；禁用流式）',
      },
      {
        label: '上下文预算（字符）',
        name: 'contextCap',
        type: 'number',
        default: 0,
        min: 0,
        step: 1024,
        description:
          '本节点上下文总预算（字符，0=默认 131072）——常驻不裁，超限截上游输入（对账进 span）',
      },
      {
        label: '失败隔离',
        name: 'isolateFailure',
        type: 'boolean',
        default: false,
        description:
          '开启后本节点失败只剪枝其下游分支，run 以 partial_success 收尾——不拖垮其他分支',
      },
      {
        label: '指定为最终输出',
        name: 'finalOutput',
        type: 'boolean',
        default: false,
        description: '开启后本节点输出压过「拓扑最深节点」默认，成为 run 的最终输出',
      },
    ],
    defaultData: {
      model: '',
      systemPrompt: '',
      prompt: '',
      temperature: 0.7,
      thinkingLevel: DEFAULT_THINKING_LEVEL,
      outputSchema: '',
      isolateFailure: false,
      finalOutput: false,
    },
  },
  {
    name: 'httpAgentflow',
    label: 'HTTP',
    category: 'tools',
    color: '#3b82f6',
    icon: 'Globe',
    description: 'Make an HTTP request',
    inputs: [
      {
        label: 'Method',
        name: 'method',
        type: 'options',
        options: [
          { label: 'GET', name: 'GET' },
          { label: 'POST', name: 'POST' },
          { label: 'PUT', name: 'PUT' },
          { label: 'DELETE', name: 'DELETE' },
        ],
        default: 'GET',
      },
      {
        label: 'URL',
        name: 'url',
        type: 'string',
        required: true,
        acceptVariable: true,
      },
      {
        label: 'Headers',
        name: 'headers',
        type: 'json',
        rows: 4,
        acceptVariable: true,
      },
      {
        label: 'Body',
        name: 'body',
        type: 'json',
        rows: 4,
        acceptVariable: true,
      },
      {
        label: '域名清单',
        name: 'allowedDomains',
        type: 'json',
        rows: 3,
        description:
          'JSON 字符串数组（如 ["api.github.com"]）——请求与重定向的每个目标域名必须在列；留空 = 未声明（过渡期放行，网关 enforce 后拒绝）',
      },
    ],
    outputs: [
      { name: 'data', label: 'Data' },
      { name: 'status', label: 'Status' },
    ],
    defaultData: {
      method: 'GET',
      url: '',
      headers: {},
      body: {},
      allowedDomains: '',
    },
  },
  {
    name: 'conditionAgentflow',
    label: 'Condition',
    category: 'logic',
    color: '#f59e0b',
    icon: 'GitBranch',
    description: 'Branch based on conditions',
    inputs: [
      {
        label: 'Conditions',
        name: 'conditions',
        type: 'json',
        rows: 6,
        description: 'Array of condition rules (OR logic)',
      },
      {
        label: 'Default Output',
        name: 'defaultOutput',
        type: 'string',
        default: 'false',
      },
    ],
    outputs: [
      { name: 'true', label: 'True' },
      { name: 'false', label: 'False' },
    ],
    defaultData: {
      conditions: [],
      defaultOutput: 'false',
    },
  },
  {
    name: 'iterationAgentflow',
    label: 'Iteration',
    category: 'flow',
    color: '#ec4899',
    icon: 'Repeat',
    description: 'Run the loop body once per item of a JSON array',
    inputs: [
      {
        label: 'Items',
        name: 'items',
        type: 'string',
        acceptVariable: true,
        description: 'JSON array — the body connected to the Iteration anchor runs once per item',
      },
      {
        label: 'Concurrency',
        name: 'concurrency',
        type: 'number',
        default: 1,
        min: 1,
        max: 8,
        step: 1,
        description: '逐项并行度（默认 1 = 串行；2-8 各项独立并行，体内嵌套迭代自动回退串行）',
      },
      {
        label: 'While Condition',
        name: 'whileCondition',
        type: 'code',
        rows: 2,
        default: '',
        description:
          '可选 JS 表达式（如 $input.approved === true）——每项完成后求值，真值即停止剩余项（「循环直到 X」，仍受上限保护）',
      },
    ],
    outputs: [
      { name: 'iteration', label: 'Iteration Body' },
      { name: 'result', label: 'Result' },
    ],
    defaultData: {
      items: '',
      concurrency: 1,
      whileCondition: '',
    },
  },
  {
    name: 'executeFlowAgentflow',
    label: 'Subflow',
    category: 'flow',
    color: '#ec4899',
    icon: 'GitBranch',
    description: 'Run another flow as a subflow — shares this run’s agents and tools',
    inputs: [
      {
        label: 'Flow ID',
        name: 'targetFlowId',
        type: 'string',
        acceptVariable: true,
        required: true,
        description: '目标流程 id（打开目标画布，URL /workflows/<id>/canvas 中的 id）',
      },
      {
        label: 'Input',
        name: 'input',
        type: 'code',
        rows: 3,
        default: '',
        description: '传给子流程的输入（支持模板变量）；留空透传上游输出',
      },
    ],
    outputs: [{ name: 'output', label: 'Subflow Output' }],
    defaultData: {
      targetFlowId: '',
      input: '',
    },
  },
  {
    name: 'humanInputAgentflow',
    label: 'Human Input',
    category: 'flow',
    color: '#ec4899',
    icon: 'User',
    description: 'Pause the flow and wait for the user to answer in the run panel',
    inputs: [
      {
        label: 'Prompt',
        name: 'prompt',
        type: 'string',
        acceptVariable: true,
      },
      {
        label: 'Input Type',
        name: 'inputType',
        type: 'options',
        options: [
          { label: 'Text', name: 'text' },
          { label: 'Select', name: 'select' },
          { label: 'Confirm', name: 'confirm' },
        ],
        default: 'text',
      },
      {
        label: 'Options',
        name: 'options',
        type: 'json',
        description: 'Choices for inputType=select',
      },
    ],
    outputs: [{ name: 'response', label: 'Response' }],
    defaultData: {
      prompt: '',
      inputType: 'text',
      options: [],
    },
  },
  {
    name: 'directReplyAgentflow',
    label: 'Direct Reply',
    category: 'agent',
    color: '#8b5cf6',
    icon: 'MessageSquare',
    description: 'Send a direct reply to the user',
    inputs: [
      {
        label: 'Text',
        name: 'text',
        type: 'code',
        rows: 4,
        acceptVariable: true,
      },
    ],
    outputs: [{ name: 'text', label: 'Text' }],
    defaultData: {
      text: '',
    },
  },
  {
    name: 'customFunctionAgentflow',
    label: 'Custom Function',
    category: 'tools',
    color: '#3b82f6',
    icon: 'Code',
    description: 'Execute custom JavaScript code',
    inputs: [
      {
        label: 'Code',
        name: 'code',
        type: 'code',
        rows: 10,
      },
      {
        label: 'Parameters',
        name: 'parameters',
        type: 'json',
        rows: 4,
      },
      {
        label: '命令白名单',
        name: 'allowedCommands',
        type: 'json',
        rows: 3,
        description:
          'JSON 字符串数组（如 ["git","rg"]）——声明后代码内可用 $exec(cmd, args) 执行白名单命令；留空 = $exec 不可用',
      },
    ],
    outputs: [{ name: 'result', label: 'Result' }],
    defaultData: {
      code: '',
      parameters: {},
      allowedCommands: '',
    },
  },
]

/**
 * Look up a canvas node's metadata by its type name.
 *
 * @param name - The node type name (e.g. 'startAgentflow')
 * @returns The node metadata, or undefined if not found
 */
export function getNodeMeta(name: string): CanvasNodeMeta | undefined {
  return CANVAS_NODES.find((node) => node.name === name)
}

/**
 * Group canvas nodes by category.
 *
 * @returns A record mapping category keys to arrays of node metadata
 */
export function getNodesByCategory(): Record<string, CanvasNodeMeta[]> {
  const grouped: Record<string, CanvasNodeMeta[]> = {}
  for (const node of CANVAS_NODES) {
    if (!grouped[node.category]) {
      grouped[node.category] = []
    }
    grouped[node.category].push(node)
  }
  return grouped
}
