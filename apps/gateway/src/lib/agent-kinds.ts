/**
 * Agent kinds the gateway can host locally (CLI runtimes) — the single
 * whitelist for persona instantiation and kind validation. Lives in lib/ so
 * persona / template / factory modules do not have to import the inline
 * executor that happens to run them.
 */

export const INLINE_SUPPORTED_KINDS = [
  'claude',
  'codex',
  'qwen',
  'copilot',
  'opencode',
  'codebuddy',
  'cursor',
  'deveco',
  'antigravity',
  'openclaw',
  'pi',
  'hermes',
  'kimi',
  'kiro',
  'grok',
  'qoder',
  'traecli',
] as const

export type InlineAgentKind = (typeof INLINE_SUPPORTED_KINDS)[number]

/** 缺省宿主：人格 frontmatter 未建议、或建议值不在白名单时使用。 */
export const DEFAULT_AGENT_KIND: InlineAgentKind = 'claude'

/**
 * 人格宿主 kind（单点策略，模板实例化与工厂 roster 共用）：frontmatter
 * 建议值在白名单内则采纳，否则缺省 claude。工作流里的 platformAgent 节点
 * 一律经 claude 档执行，kind 只影响直接调用该 agent 的路径。
 */
export function personaHostKind(entry: {
  suggestedKind: string | null | undefined
}): InlineAgentKind {
  const suggested = entry.suggestedKind
  if (suggested && (INLINE_SUPPORTED_KINDS as readonly string[]).includes(suggested)) {
    return suggested as InlineAgentKind
  }
  return DEFAULT_AGENT_KIND
}
