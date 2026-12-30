/**
 * 人格成员解析单源（模板实例化与工厂 roster 共用）。
 *
 * 「复用已启用行 → 未启用则从人格库 slim 启用」这段逻辑此前在团队模板、
 * 流程模板管线、工厂三处各写一份，且宿主 kind 的取法互不相同（字面量
 * 'claude' / 白名单首位 / 建议 kind）。收敛后：一个函数、一种 kind 策略
 * （personaHostKind），依赖可注入供单测。
 */
import type { AgentLibraryEntry } from '../agent-library-registry.js'
import { findInstantiatedRows, insertLibraryAgent } from '../agent-library-instantiate.js'
import type { PersonaProfile } from '../persona-compiler.js'
import { personaHostKind } from './agent-kinds.js'

export interface EnabledPersona {
  agentId: string
  /** false = 本次自动启用（控制台展示「新启用」角标）。 */
  enabledBefore: boolean
}

/** 自动启用失败：带上人格条目，调用方据其决定降级还是显式失败。 */
export class PersonaEnableError extends Error {
  constructor(
    readonly entry: { id: string; name: string },
    readonly cause: unknown,
  ) {
    super(`persona「${entry.name}」auto-enable failed: ${String(cause)}`)
    this.name = 'PersonaEnableError'
  }
}

export interface PersonaEnableDeps {
  findInstantiatedRows(libraryIds: string[]): Promise<Map<string, { id: string }>>
  insertLibraryAgent: typeof insertLibraryAgent
}

const defaultDeps: PersonaEnableDeps = { findInstantiatedRows, insertLibraryAgent }

/**
 * 解析一批人格条目的 agent 行：已启用 → 复用；未启用 → 自动启用。
 * 返回 libraryId → { agentId, enabledBefore }；插入失败抛 PersonaEnableError。
 */
export async function ensurePersonasEnabled(
  entries: readonly AgentLibraryEntry[],
  deps: PersonaEnableDeps = defaultDeps,
  opts: { profile?: PersonaProfile } = {},
): Promise<Map<string, EnabledPersona>> {
  const result = new Map<string, EnabledPersona>()
  if (entries.length === 0) return result

  const existing = await deps.findInstantiatedRows(entries.map((e) => e.id))
  for (const entry of entries) {
    const row = existing.get(entry.id)
    if (row) {
      result.set(entry.id, { agentId: row.id, enabledBefore: true })
      continue
    }
    try {
      const agentId = await deps.insertLibraryAgent(entry, {
        profile: opts.profile ?? 'slim',
        kind: personaHostKind(entry),
      })
      result.set(entry.id, { agentId, enabledBefore: false })
    } catch (err) {
      throw new PersonaEnableError(entry, err)
    }
  }
  return result
}
