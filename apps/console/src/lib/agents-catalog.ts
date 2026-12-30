/**
 * Agents catalogue client + domain mapping.
 *
 * The Agents 管理页 / agent 详情页 / 智能体工厂 talk to the console's own
 * `/api/agents/*` proxy routes (which forward to the gateway's unified
 * `GET /api/v1/agents[/:id]`). The gateway reads the `agents` table and returns
 * one design-aligned DTO per row — the same shape for list items and for
 * `GET /api/v1/agents/:id` (`{ data: { agent } }`). This module owns:
 *   - the typed domain model the views render (`CatalogAgent`) and the wire
 *     shape it is mapped from (`AgentDto`)
 *   - thin `fetch` wrappers (`fetchAgents` / `fetchAgentDetail` / `createAgent`)
 *     that throw on non-2xx
 *   - **pure** mappers / derivations (`resolveKind`, `deriveAvailability`,
 *     `mapDtoToCatalogAgent`, `filterAgents`). Pure = no network, no React —
 *     so they are unit-testable with no jsdom.
 *
 * Kinds: the platform runs `claude` and `openclaw` locally (`AgentType` in
 * `@dagents/contracts` is the single source; this module re-exports it as
 * {@link AgentKind}). `agents.kind` is free TEXT in the DB, and rows created
 * before the 2026-11 adapter clean-up may carry a kind that is no longer
 * runnable. Those rows are NOT normalised away: `resolveKind` maps them to the
 * explicit {@link UNSUPPORTED_KIND} marker while `rawKind` keeps the stored
 * name, so the UI renders a neutral「不支持的类型」chip and the row stays
 * findable by search. There is no daemon any more — nothing here is derived
 * from a host / heartbeat / dispatch task.
 *
 * 2026-11-30：daemon 时代的「生命周期状态 / 活动」模型随本次收口一并退役。
 * `agents.status` 网关从不更新（恒为 idle）、`agents.activity` 从不写入
 * （恒为空），派生出的状态筛选 / 卡片状态胶囊 / 30 天活动曲线全是永远
 * 零值的占位。本模块不再读这两个字段（网关 DTO 照发，控制台不读）。
 */

import type { AgentType } from '@dagents/contracts'
import { apiFetch } from '@/lib/api'

/** The agent kinds the platform can run locally — `@dagents/contracts`
 *  `AgentType` verbatim (the gateway validates creates against the same
 *  whitelist). */
export type AgentKind = AgentType

/** Marker for a stored row whose `kind` is no longer runnable (legacy adapter
 *  kinds removed 2026-11). The DB row is left untouched; the UI shows a
 *  neutral chip and keeps the stored name in `rawKind`. */
export const UNSUPPORTED_KIND = 'unsupported' as const

/** A kind as the catalogue models it: a runnable kind, or the explicit
 *  unsupported marker. */
export type CatalogKind = AgentKind | typeof UNSUPPORTED_KIND

/** Wire protocol the CLI speaks — surfaced in the settings runtimes table. */
export type AgentProtocol = 'stream-json' | 'plain-text'

/** Static display metadata for each supported {@link AgentKind}. Single source
 *  of truth shared by the agents list (label), the create-agent dialog
 *  (label / hint / binary), and the settings CLI runtimes table. */
export interface AgentKindMeta {
  kind: AgentKind
  /** Short display name (fits the filter chip + table cell). */
  label: string
  /** One-line description (create dialog hint + settings table description). */
  hint: string
  /** CLI binary the gateway resolves from PATH by kind. Read-only info: the
   *  path is not configurable (`executablePath` was never used at runtime). */
  binary: string
  /** Wire protocol the CLI speaks. */
  protocol: AgentProtocol
}

/** Per-kind metadata, keyed by kind. Declared as a `Record<AgentKind, …>`
 *  literal so adding a kind to `AgentType` is a compile error here until its
 *  metadata exists. */
const AGENT_KIND_MAP: Record<AgentKind, AgentKindMeta> = {
  claude: {
    kind: 'claude',
    label: 'Claude',
    hint: 'Anthropic Claude CLI',
    binary: 'claude',
    protocol: 'stream-json',
  },
  openclaw: {
    kind: 'openclaw',
    label: 'OpenClaw',
    hint: '开源 agent 引擎',
    binary: 'openclaw',
    protocol: 'plain-text',
  },
}

/** All supported kinds with display metadata, in canonical display order
 *  (key order of {@link AGENT_KIND_MAP}). */
export const AGENT_KINDS: readonly AgentKindMeta[] = Object.values(AGENT_KIND_MAP)

/** 缺省宿主 kind —— 新建表单的默认值、人格建议值不受支持时的回落（与网关
 *  `DEFAULT_AGENT_KIND` 同值）。 */
export const DEFAULT_AGENT_KIND: AgentKind = 'claude'

/** Neutral chip text for a kind the platform can no longer run (rendered
 *  through `t()`; the raw kind name is carried separately as the title). */
export const UNSUPPORTED_KIND_LABEL = '不支持的类型'

/** Is `kind` one the platform can run? Mirrors the gateway whitelist exactly
 *  (case-sensitive, own-property) so the two sides never disagree about which
 *  rows are unsupported. */
export function isSupportedKind(kind: unknown): kind is AgentKind {
  return typeof kind === 'string' && Object.hasOwn(AGENT_KIND_MAP, kind)
}

/** Resolve a stored `kind` text to a catalogue kind: a supported kind passes
 *  through; anything else (legacy adapter kinds, empty, garbage) becomes the
 *  explicit unsupported marker — never a runnable kind. */
export function resolveKind(kind: unknown): CatalogKind {
  return isSupportedKind(kind) ? kind : UNSUPPORTED_KIND
}

/** Display metadata for a supported kind. */
export function kindMeta(kind: AgentKind): AgentKindMeta {
  return AGENT_KIND_MAP[kind]
}

/** Display label for a kind — the catalogue label, or the neutral unsupported
 *  text. Callers render it through `t()`. */
export function kindLabel(kind: CatalogKind): string {
  return kind === UNSUPPORTED_KIND ? UNSUPPORTED_KIND_LABEL : AGENT_KIND_MAP[kind].label
}

/** Default CLI binary for a kind, or `''` when the kind is unsupported. */
export function kindBinary(kind: CatalogKind): string {
  return kind === UNSUPPORTED_KIND ? '' : AGENT_KIND_MAP[kind].binary
}

/** Presence pill. The gateway derives `availability` from the kind
 *  (`online` for supported kinds, `offline` for legacy ones); the console only
 *  reads it — there is no daemon heartbeat behind it. */
export type AgentAvailability = 'online' | 'offline'

/** Gateway `availability` → the presence pill. Anything but an explicit
 *  `online` reads offline — presence is never invented. */
export function deriveAvailability(availability: unknown): AgentAvailability {
  return availability === 'online' ? 'online' : 'offline'
}

/** Finite non-negative integer from a JSONB value, or `null` when absent. */
function count(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null
}

/** Coerce a JSONB value into a `string[]`, tolerating any stored shape. */
function toStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []
}

/** One row of the agents catalogue — the domain model the views render. */
export interface CatalogAgent {
  id: string
  name: string
  /** Supported kind, or {@link UNSUPPORTED_KIND} for a legacy row. */
  kind: CatalogKind
  /** The stored `agents.kind` text verbatim (equals `kind` when supported). */
  rawKind: string
  /** Role tags (`tags`). */
  roles: string[]
  availability: AgentAvailability
  /** Stored `runtime` column, plain text ('' when unset) — not derived. */
  runtime: string
  /** `workspace` / `public` / `archived`; null when unset. */
  visibility: string | null
  /** ISO timestamp ('' when the gateway sent none). */
  createdAt: string
  model: string
  owner: string
  concurrency: number
  instructions: string
  summary: string
  skills: string[]
  inputSchema: string
  outputSchema: string
}

/** The agent fields the console reads off `GET /api/v1/agents` (list item) and
 *  `GET /api/v1/agents/:id` (`data.agent`). Not the complete wire shape: the
 *  gateway also sends `status` / `activity` / `runCount` / `failCount`, which
 *  it never updates (see the module note) and the console no longer reads.
 *  Text columns arrive as strings ('' when unset), never null. */
export interface AgentDto {
  id: string
  name: string
  /** Free TEXT — a supported kind, or a legacy value the gateway cannot run. */
  kind: string
  roles: string[]
  instructions: string
  skills: string[]
  visibility: string
  concurrency: number
  model: string
  runtime: string
  owner: string
  /** Kind-derived on the gateway: `online` for supported kinds. */
  availability: string
  summary: string
  flow: string | null
  inputSchema: string
  outputSchema: string
  /** ISO timestamp. */
  created: string
  lastActiveDays: number
  /** Projection of the same columns (summary / roles / schemas) in the
   *  design's descriptor shape. */
  capability: {
    summary: string
    tags: string[]
    inputSchema: string
    outputSchema: string
  }
}

/** Map a gateway DTO to the catalogue domain model. JSONB-sourced arrays are
 *  coerced defensively so a legacy row renders instead of crashing. */
export function mapDtoToCatalogAgent(dto: AgentDto): CatalogAgent {
  return {
    id: dto.id,
    name: dto.name,
    kind: resolveKind(dto.kind),
    rawKind: typeof dto.kind === 'string' ? dto.kind : '',
    roles: toStringArray(dto.roles),
    availability: deriveAvailability(dto.availability),
    runtime: dto.runtime ?? '',
    visibility: dto.visibility ?? null,
    createdAt: dto.created ?? '',
    model: dto.model ?? '',
    owner: dto.owner ?? '',
    concurrency: count(dto.concurrency) ?? 0,
    instructions: dto.instructions ?? '',
    summary: dto.summary ?? '',
    skills: toStringArray(dto.skills),
    inputSchema: dto.inputSchema ?? '',
    outputSchema: dto.outputSchema ?? '',
  }
}

/** Filter model — single-select-within-group. */
export interface AgentFilters {
  kind: CatalogKind | null
  role: string | null
  /** Free-text over name / id / raw kind. */
  q: string
}

export const NO_FILTERS: AgentFilters = { kind: null, role: null, q: '' }

/** Apply the filter model to a fetched list (client-side, MVP-scale). */
export function filterAgents(agents: CatalogAgent[], filters: AgentFilters): CatalogAgent[] {
  const q = filters.q.trim().toLowerCase()
  return agents.filter((a) => {
    if (filters.kind && a.kind !== filters.kind) return false
    if (filters.role && !a.roles.includes(filters.role)) return false
    if (q) {
      const hay = `${a.name} ${a.id} ${a.rawKind}`.toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
}

// ─── fetch wrappers ──────────────────────────────────────────────────────

/** Fetch + map the agents list. Returns the domain agents (filters applied by caller). */
export async function fetchAgents(): Promise<{ agents: CatalogAgent[]; truncated: boolean }> {
  const data = await apiFetch<{ agents: AgentDto[]; truncated: boolean }>(
    '/api/agents',
    undefined,
    'agents list',
  )
  return { agents: (data.agents ?? []).map(mapDtoToCatalogAgent), truncated: data.truncated }
}

/** 仍在引用某个 Agent 的工作流（删除预检 / 409 明细共用一个形状，网关单源 scanAgentReferences）。 */
export interface AgentFlowReference {
  flowId: string
  flowName: string
  /** 引用它的画布节点 id。 */
  nodeIds: string[]
  /** 节点在画布上的名字（与 nodeIds 同序；旧网关不回这个字段）。 */
  nodeLabels?: string[]
}

/**
 * 删除前预检：`GET /api/v1/agents/:id/references` → 还在引用这个 Agent 的工作流。
 * 读不到就当「未知」（调用方放行，DELETE 自己还会 409）——护栏不该放大成「删不了」。
 */
export async function fetchAgentReferences(id: string): Promise<AgentFlowReference[]> {
  const data = await apiFetch<{ references: AgentFlowReference[] }>(
    `/api/agents/${encodeURIComponent(id)}/references`,
    undefined,
    'agent references',
  )
  return data.references ?? []
}

/** 从 DELETE 的 409 响应体里取引用明细（网关 `fail` 把 extra 摊在信封顶层：`{ success, error, references, hint }`）。 */
export function referencesFromDeleteResponse(body: unknown): AgentFlowReference[] | null {
  const refs = (body as { references?: unknown } | null)?.references
  if (!Array.isArray(refs)) return null
  return refs.filter(
    (r): r is AgentFlowReference =>
      !!r && typeof r === 'object' && typeof (r as AgentFlowReference).flowId === 'string',
  )
}

/** Fetch + map one agent (`GET /api/v1/agents/:id` → `{ data: { agent } }`). */
export async function fetchAgentDetail(id: string): Promise<CatalogAgent> {
  const data = await apiFetch<{ agent: AgentDto }>(
    `/api/agents/${encodeURIComponent(id)}`,
    undefined,
    'agent detail',
  )
  return mapDtoToCatalogAgent(data.agent)
}

// ─── create-agent (dialog backing) ──────────────────────────────────────

/** Request body for createAgent — the fields the dialog sends of gateway
 *  `POST /api/v1/agents`. `kind` must be a supported kind (the gateway rejects
 *  anything else with 400). There is no daemon binding and no executable path:
 *  the CLI binary is resolved from PATH by kind. */
export interface CreateAgentRequest {
  name: string
  kind: AgentKind
  /** Owner id. 本机模式无登录，固定 'local'（与 gateway 默认值一致）。 */
  ownerId?: string
  visibility?: 'workspace' | 'public'
  summary?: string
  /** Role tags (gateway POST `roles` field). */
  roles?: string[]
}

/** Create a new agent. Returns the new agent's id. */
export async function createAgent(req: CreateAgentRequest): Promise<string> {
  const data = await apiFetch<{ id: string }>(
    '/api/agents',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) },
    'create agent',
  )
  return data.id
}
