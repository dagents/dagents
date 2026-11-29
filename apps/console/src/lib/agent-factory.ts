/**
 * agent-factory.ts — 智能体工厂客户端（docs/agent-factory.md）。
 *
 * 圈选一批智能体（人格库条目 / 已启用 agent）→ gateway /agent-factory/compose
 * 产出结构化协作方案 + 确定性编译的 FlowData；优化轮带 feedback + 上一轮方案
 * 回传重生成；落库走标准 POST /api/workflows（compose 本身不落库，优化循环
 * 不产生垃圾 flow）。形状与 gateway routes/agent-factory.ts 的响应一一对应。
 */
import type { FlowData } from '@dagents/workflow'
import { apiFetch } from './api'

export interface FactoryMember {
  key: string
  agentId: string
  name: string
  kind: string
  emoji: string | null
  summary: string
  origin: 'library' | 'agents'
  libraryId: string | null
  enabledBefore: boolean
}

export interface FactoryStage {
  agentKey: string
  label: string
  role: string
  task: string
  parallelGroup?: number | null
}

export interface FactoryPlan {
  title: string
  strategy: string
  stages: FactoryStage[]
  reviewGate?: { question: string } | null
  optimizations: string[]
}

/** 圈选项：人格库条目（未启用会自动 slim 启用）或已启用 agent。 */
export type FactorySelection = { libraryId: string } | { agentId: string }

export interface ComposeResponse {
  plan: FactoryPlan
  flowData: FlowData
  members: FactoryMember[]
  unusedAgents: { key: string; name: string }[]
  warnings: { message: string }[]
  engine: string
  repairRounds: number
}

export interface ComposeInput {
  task: string
  selections: FactorySelection[]
  /** 优化轮：对上一轮方案的修改意见（需同时回传 previousPlan）。 */
  feedback?: string
  previousPlan?: FactoryPlan
}

/** 生成 / 优化协作方案（BFF → gateway /api/v1/agent-factory/compose）。 */
export async function composeAgentTeam(input: ComposeInput): Promise<ComposeResponse> {
  return apiFetch<ComposeResponse>(
    '/api/agent-factory/compose',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    'agent factory compose',
  )
}

// ── AI 点将（任务先行：说任务 → 自动圈一批干将）─────────────────────────────

export interface SuggestPick {
  selection: { libraryId: string } | { agentId: string }
  name: string
  emoji: string | null
  reason: string
}

export interface SuggestResponse {
  picks: SuggestPick[]
  droppedKeys: string[]
  engine: string
  repairRounds: number
}

/** AI 点将（BFF → gateway /api/v1/agent-factory/suggest）。 */
export async function suggestRoster(input: {
  task: string
  count?: number
}): Promise<SuggestResponse> {
  return apiFetch<SuggestResponse>(
    '/api/agent-factory/suggest',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
    'agent factory suggest',
  )
}
