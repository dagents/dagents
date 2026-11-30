/**
 * Agent-detail page domain model + pure derivations.
 *
 * The agent-detail page (apps/console/src/app/agents/[id]) renders a left
 * `.inspector` (identity head + presence pill + 属性 rows + Skills chip rail)
 * and a right `.overview` whose 2 tabs (Instructions / Skills) swap via click
 * + ArrowLeft/Right/Home/End. The page binds to a single `CatalogAgent`
 * (`fetchAgentDetail`): since 2026-11 the detail payload is the same shape as
 * a list item — the `agents` row's own columns.
 *
 * This module owns the PURE mapping from that payload to the page render
 * model. Pure = no network, no React, no `Date.now()` — the derivations stay
 * deterministic under vitest. Kept separate from the view so they are
 * unit-testable with no DOM.
 *
 * 2026-11：daemon 派遣模型移除后，详情页不再有「当前任务」（run / 进度 /
 * 已用时）、「最近活动」日志流、任务历史与成本汇总 —— 它们全部读自派遣
 * 上下文（dispatch tasks / runs / 日志端点），已随 daemon 一并删除；可用性
 * 不再由心跳推导，只读网关按 kind 给出的 `availability`。
 *
 * 2026-11-30：daemon 时代的生命周期状态 / 活动模型一并退役 —— 「活动」tab
 * （30 天总运行 / 成功率 / 失败次数 + 逐日曲线，读自网关从不更新的
 * `status` / `activity`，恒为零值）与 属性 里的 状态 / 并发 / 负责人 三行
 * 下线；「指令」成为默认 tab。
 */

import {
  type AgentAvailability,
  type CatalogAgent,
  type CatalogKind,
  kindBinary,
} from './agents-catalog'

/** The render model the agent-detail page consumes, normalized from the live
 *  `CatalogAgent` payload. */
export interface AgentDetailPageModel {
  // identity head
  id: string
  name: string
  /** Supported kind, or the unsupported marker (see `rawKind`). */
  kind: CatalogKind
  /** The stored kind name — shown as the kind chip's title when unsupported. */
  rawKind: string
  roles: string[]
  summary: string
  // presence
  availability: AgentAvailability
  // inspector 属性 rows
  model: string
  runtime: string
  visibility: 'workspace' | 'public' | 'archived'
  createdAt: string
  // descriptor (Instructions / Skills tabs)
  instructions: string
  inputSchema: string
  outputSchema: string
  skills: string[]
}

const VISIBILITY_LABEL: Record<string, 'workspace' | 'public' | 'archived'> = {
  public: 'public',
  workspace: 'workspace',
  private: 'workspace',
  archived: 'archived',
}

const AVAIL_LABEL: Record<AgentAvailability, string> = {
  online: '在线',
  offline: '离线',
}

/** Availability → `.status` modifier class for the presence pill (design's
 *  `avClass`: online→running, else idle). */
export function availabilityClass(av: AgentAvailability): string {
  return av === 'online' ? 'running' : 'idle'
}

/** Availability → Chinese label (design's `AVAIL_CN`). */
export function availabilityLabel(av: AgentAvailability): string {
  return AVAIL_LABEL[av]
}

/**
 * 运行时 row: the stored `runtime` column when set; otherwise the kind's
 *  default CLI binary (read-only info — the gateway resolves it from PATH by
 *  kind); `—` for an unsupported kind.
 */
export function runtimeLabel(runtime: string, kind: CatalogKind): string {
  return runtime || kindBinary(kind) || '—'
}

/** Map the live agent payload to the page render model. */
export function derivePageModel(agent: CatalogAgent): AgentDetailPageModel {
  const visibility: 'workspace' | 'public' | 'archived' = agent.visibility
    ? (VISIBILITY_LABEL[agent.visibility] ?? 'workspace')
    : 'workspace'
  return {
    id: agent.id,
    name: agent.name,
    kind: agent.kind,
    rawKind: agent.rawKind,
    roles: agent.roles,
    summary: agent.summary || '—',
    availability: agent.availability,
    model: agent.model || '—',
    runtime: runtimeLabel(agent.runtime, agent.kind),
    visibility,
    createdAt: agent.createdAt,
    instructions: agent.instructions || '（未设置提示词）',
    inputSchema: agent.inputSchema || '—',
    outputSchema: agent.outputSchema || '—',
    // skills: the top-level column, falling back to roles (tags) when unset.
    skills: agent.skills.length > 0 ? agent.skills : agent.roles,
  }
}
