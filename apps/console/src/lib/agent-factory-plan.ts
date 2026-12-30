/**
 * agent-factory-plan.ts — 智能体工厂的纯逻辑（无 React、无 IO 依赖，可单测）。
 *
 * 阵容（roster）是一组圈选篮条目（RosterPick），按 selKey 去重、上限
 * MAX_ROSTER。这里只放规则本身：名单项 → 圈选篮的映射、增删/整队替换/
 * 失效成员剔除、随机点将取样、推荐阵容解析、阵容记忆（localStorage 键
 * dagents.factory.v1）的校验与序列化。提示文案由调用方
 * （components/agent-factory/use-agent-factory.ts）决定。
 *
 * 与 lib/agent-factory.ts 的分工：那边是 API client（suggest / compose 的
 * 请求形状与响应类型），这边不动网络。
 */
import type { FactorySelection, SuggestPick } from './agent-factory'
import type { AgentLibraryCatalog } from './agent-library'
import type { CatalogAgent } from './agents-catalog'

/** 圈选上限（与网关 MAX_ROSTER 对齐）。 */
export const MAX_ROSTER = 12

/** 阵容记忆键（任务 + 已圈选；刷新/重开不丢班子）。 */
export const FACTORY_STORAGE_KEY = 'dagents.factory.v1'

/** AI 点将缺省点将数。 */
export const SUGGEST_COUNT = 4

/** 「随便点将」每次最多补员数。 */
export const SHUFFLE_COUNT = 3

/** 名单来源：人格库条目（未启用会自动 slim 启用）/ 已启用 agent。 */
export type RosterSource = 'library' | 'agents'

/** 圈选篮里的一项（统一人格库条目与已启用 agent 的展示形状）。 */
export interface RosterPick {
  /** 去重键：'lib:<libraryId>' | 'agt:<agentId>'。 */
  selKey: string
  kind: RosterSource
  id: string
  name: string
  emoji: string | null
}

/** 阵容：selKey → 条目（纯函数只读，返回新 Map 表示变更）。 */
export type Roster = ReadonlyMap<string, RosterPick>

type LibraryEntry = AgentLibraryCatalog['entries'][number]

/** 名单来源 + id → 去重键。 */
export function rosterPickKey(kind: RosterSource, id: string): string {
  return `${kind === 'library' ? 'lib' : 'agt'}:${id}`
}

// ── 名单项 → 圈选篮的映射 ─────────────────────────────────────────────────

export function libraryEntryToPick(entry: Pick<LibraryEntry, 'id' | 'name' | 'emoji'>): RosterPick {
  return {
    selKey: rosterPickKey('library', entry.id),
    kind: 'library',
    id: entry.id,
    name: entry.name,
    emoji: entry.emoji,
  }
}

export function agentToPick(agent: Pick<CatalogAgent, 'id' | 'name'>): RosterPick {
  return {
    selKey: rosterPickKey('agents', agent.id),
    kind: 'agents',
    id: agent.id,
    name: agent.name,
    emoji: null,
  }
}

/** AI 点将结果 → 圈选篮条目（不去重；整队入篮时由 toRoster 兜底）。 */
export function suggestPicksToRoster(picks: ReadonlyArray<SuggestPick>): RosterPick[] {
  return picks.map((p) =>
    'libraryId' in p.selection
      ? libraryEntryToPick({ id: p.selection.libraryId, name: p.name, emoji: p.emoji })
      : agentToPick({ id: p.selection.agentId, name: p.name }),
  )
}

/** 阵容 → compose 的圈选载荷。 */
export function rosterSelections(roster: Roster): FactorySelection[] {
  return [...roster.values()].map((p) =>
    p.kind === 'library' ? { libraryId: p.id } : { agentId: p.id },
  )
}

// ── 阵容运算 ─────────────────────────────────────────────────────────────

/** 列表 → 阵容：按 selKey 去重（首条胜出），截到上限。 */
export function toRoster(
  items: ReadonlyArray<RosterPick>,
  cap = MAX_ROSTER,
): Map<string, RosterPick> {
  const roster = new Map<string, RosterPick>()
  for (const item of items) {
    if (roster.size >= cap) break
    if (roster.has(item.selKey)) continue
    roster.set(item.selKey, item)
  }
  return roster
}

/**
 * 切换圈选：已在阵容 → 移除；不在且未满 → 加入；已满 → 原样返回
 * （同一引用，React 跳过重渲染）。
 */
export function toggleRosterPick(roster: Roster, item: RosterPick): Roster {
  if (roster.has(item.selKey)) {
    const next = new Map(roster)
    next.delete(item.selKey)
    return next
  }
  if (roster.size >= MAX_ROSTER) return roster
  return new Map(roster).set(item.selKey, item)
}

/**
 * 批量加人：已在阵容的跳过，加到上限为止。返回新阵容与实际新增数
 * （一个没加到时返回原引用）。
 */
export function addRosterPicks(
  roster: Roster,
  items: ReadonlyArray<RosterPick>,
): { roster: Roster; added: number } {
  const next = new Map(roster)
  let added = 0
  for (const item of items) {
    if (next.size >= MAX_ROSTER) break
    if (next.has(item.selKey)) continue
    next.set(item.selKey, item)
    added++
  }
  return { roster: added === 0 ? roster : next, added }
}

/**
 * 剔除库里已不存在的人格成员 —— 阵容记忆里的库成员可能已不在库中
 * （上游改名 / 删条），留着会让 compose 404。已启用 agent 一侧不在此剔
 * （名单池两源各自独立）。无变化时返回原引用。
 */
export function pruneStalePicks(roster: Roster, libraryIds: ReadonlySet<string>): Roster {
  let next: Map<string, RosterPick> | null = null
  for (const [key, item] of roster) {
    if (item.kind !== 'library' || libraryIds.has(item.id)) continue
    next ??= new Map(roster)
    next.delete(key)
  }
  return next ?? roster
}

/**
 * 「随便点将」：从 pool 里等概率抽最多 count 个不在阵容中的候选
 * （候选洗牌后取前 n，Fisher–Yates）。random 可注入以便测试。
 */
export function drawRandomPicks(
  pool: ReadonlyArray<RosterPick>,
  roster: Roster,
  count = SHUFFLE_COUNT,
  random: () => number = Math.random,
): RosterPick[] {
  const candidates = pool.filter((p) => !roster.has(p.selKey))
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!]
  }
  return candidates.slice(0, Math.min(count, candidates.length))
}

// ── 阵容记忆（localStorage） ──────────────────────────────────────────────

export interface PersistedFactoryState {
  task: string
  picked: RosterPick[]
}

function isRosterSource(value: unknown): value is RosterSource {
  return value === 'library' || value === 'agents'
}

/**
 * 存储原文 → 记忆状态。形状不对 / JSON 解析失败一律返回 null（当作没有
 * 记忆，界面从空态起步）：条目逐个校验并归一（丢掉未知字段与坏条目，
 * selKey 由 kind + id 重新铸出，防手改存储伪造键）。
 */
export function parsePersistedState(raw: string | null): PersistedFactoryState | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const { task, picked } = parsed as { task?: unknown; picked?: unknown }
  if (typeof task !== 'string' || !Array.isArray(picked)) return null
  const items: RosterPick[] = []
  for (const entry of picked) {
    if (typeof entry !== 'object' || entry === null) continue
    const { kind, id, name, emoji } = entry as Record<string, unknown>
    if (!isRosterSource(kind) || typeof id !== 'string' || !id) continue
    if (typeof name !== 'string' || !name) continue
    items.push({
      selKey: rosterPickKey(kind, id),
      kind,
      id,
      name,
      emoji: typeof emoji === 'string' ? emoji : null,
    })
  }
  return { task, picked: [...toRoster(items).values()] }
}

export function serializePersistedState(state: PersistedFactoryState): string {
  return JSON.stringify(state)
}

/** 读阵容记忆；localStorage 不可用（隐私模式等）当作没有记忆。 */
export function loadPersistedState(): PersistedFactoryState | null {
  try {
    return parsePersistedState(window.localStorage.getItem(FACTORY_STORAGE_KEY))
  } catch {
    return null
  }
}

/** 写阵容记忆；失败静默（记忆是锦上添花，存储满/隐私模式不打扰）。 */
export function savePersistedState(state: PersistedFactoryState): void {
  try {
    window.localStorage.setItem(FACTORY_STORAGE_KEY, serializePersistedState(state))
  } catch {
    // 私隐模式/存储满：记忆是锦上添花，失败不打扰
  }
}

// ── 推荐阵容 / 示例任务 ───────────────────────────────────────────────────

/** 推荐阵容：经典多人格班子（成员按库 id 解析，缺员由调用方如实提示）。 */
export interface SquadPreset {
  id: string
  label: string
  emoji: string
  members: string[] // library ids
}

export const SQUAD_PRESETS: ReadonlyArray<SquadPreset> = [
  {
    id: 'discovery',
    label: '产品发现组',
    emoji: '🔍',
    members: [
      'product/trend-researcher',
      'design/ux-researcher',
      'engineering/backend-architect',
      'design/brand-guardian',
    ],
  },
  {
    id: 'landing',
    label: '落地页组',
    emoji: '🎯',
    members: [
      'marketing/content-creator',
      'design/ui-designer',
      'engineering/frontend-developer',
      'marketing/growth-hacker',
    ],
  },
  {
    id: 'writing',
    label: '写作质检组',
    emoji: '✍️',
    members: ['marketing/content-creator', 'testing/reality-checker'],
  },
]

/** 按库 id 解析推荐阵容：命中的转成圈选篮条目，缺员计数。 */
export function resolvePreset(
  preset: SquadPreset,
  entries: ReadonlyArray<LibraryEntry>,
): { picks: RosterPick[]; missing: number } {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const picks: RosterPick[] = []
  let missing = 0
  for (const id of preset.members) {
    const entry = byId.get(id)
    if (entry) picks.push(libraryEntryToPick(entry))
    else missing++
  }
  return { picks, missing }
}

/** 示例任务（i18n 键）：空态一键填入，比 placeholder 更进一步的引导。 */
export const EXAMPLE_TASKS: ReadonlyArray<string> = [
  '为一款新 SaaS 产品做发布策划：市场调研、文案与发布计划',
  '深度调研一个行业机会，输出一份有证据的研究报告',
  '把一份粗糙的产品想法打磨成可执行的 MVP 方案',
]
