/**
 * Agent kinds the gateway can run locally — the single whitelist for kind
 * validation and persona instantiation. Mirrors the adapters that have
 * real-CLI regression coverage (`@dagents/contracts` `AgentType`).
 *
 * 2026-11：收敛到 claude + openclaw。存量 agents 行里的旧 kind 不迁移——
 * isSupportedAgentKind 对它们返回 false，读侧如实呈现（availability offline、
 * 控制台「不支持的类型」chip），创建/启用入口直接拒绝。
 */
import type { AgentType } from '@dagents/contracts'

export const SUPPORTED_AGENT_KINDS: readonly AgentType[] = ['claude', 'openclaw']

/** 缺省宿主：人格 frontmatter 未建议、或建议值不受支持时使用。 */
export const DEFAULT_AGENT_KIND: AgentType = 'claude'

export function isSupportedAgentKind(kind: unknown): kind is AgentType {
  return typeof kind === 'string' && (SUPPORTED_AGENT_KINDS as readonly string[]).includes(kind)
}

/**
 * 人格宿主 kind（单点策略，模板实例化与工厂 roster 共用）：frontmatter
 * 建议值受支持则采纳，否则缺省 claude。工作流里的 platformAgent 节点一律
 * 经 claude 档执行，kind 只影响直接调用该 agent 的路径。
 */
export function personaHostKind(entry: { suggestedKind: string | null | undefined }): AgentType {
  const suggested = entry.suggestedKind
  if (isSupportedAgentKind(suggested)) return suggested
  return DEFAULT_AGENT_KIND
}
