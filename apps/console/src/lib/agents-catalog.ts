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
 *   - **pure** mappers / derivations (`resolveKind`, `deriveStatus`,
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

/** Lifecycle status rendered in the list + detail inspector. `paused` / `done`
 *  are in the design's vocabulary; only the stored column is read. */
export type AgentStatus = 'running' | 'queued' | 'idle' | 'failed' | 'paused' | 'done'

const AGENT_STATUSES: readonly AgentStatus[] = [
  'running',
  'queued',
  'idle',
  'failed',
  'paused',
  'done',
]

/** 状态中文词条（t() 的 key，en 词典翻译）—— 列表卡片与详情 Inspector
 *  共用的单一来源。 */
export const AGENT_STATUS_LABEL: Record<AgentStatus, string> = {
  running: '运行',
  queued: '排队',
  idle: '空闲',
  failed: '失败',
  paused: '人工暂停',
  done: '完成',
}

/** Stored `agents.status` → the status vocabulary the UI renders. An unknown
 *  or missing value reads as `idle` (the honest "no lifecycle event" state). */
export function deriveStatus(status: unknown): AgentStatus {
  return typeof status === 'string' && (AGENT_STATUSES as readonly string[]).includes(status)
    ? (status as AgentStatus)
    : 'idle'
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

/** One day-bar in the 30-day activity sparkline. */
export interface AgentActivityBucket {
  total: number
  ok: number
  fail: number
}

/** The fixed window the sparkline axis assumes (30 天前 → 今天). */
export const ACTIVITY_BUCKET_COUNT = 30

const ZERO_BUCKET: AgentActivityBucket = { total: 0, ok: 0, fail: 0 }

/** Finite non-negative integer from a JSONB value, or `null` when absent. */
function count(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null
}

/** Coerce a JSONB value into a `string[]`, tolerating any stored shape. */
function toStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []
}

/**
 * Normalise the stored `activity` buckets to the fixed 30-day window the
 * sparkline axis assumes. Buckets are daily, oldest→newest (the design's
 * `buckets()` helper); `ok` is taken when stored, else derived as
 * `total - fail` — the same rule the gateway applies when stamping
 * `runCount` / `failCount`. A shorter array is left-aligned and zero-padded
 * (missing trailing days read as no activity); a longer one keeps the most
 * recent 30. Always returns exactly {@link ACTIVITY_BUCKET_COUNT} buckets.
 */
export function normalizeActivityBuckets(raw: unknown): AgentActivityBucket[] {
  const buckets: AgentActivityBucket[] = []
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue
      const b = entry as { total?: unknown; ok?: unknown; fail?: unknown }
      const total = count(b.total) ?? 0
      const fail = Math.min(total, count(b.fail) ?? 0)
      const storedOk = count(b.ok)
      buckets.push({ total, ok: storedOk ?? Math.max(0, total - fail), fail })
    }
  }
  const window = buckets.slice(-ACTIVITY_BUCKET_COUNT)
  while (window.length < ACTIVITY_BUCKET_COUNT) window.push(ZERO_BUCKET)
  return window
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
  status: AgentStatus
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
  /** 30 daily buckets, oldest→newest (see `normalizeActivityBuckets`). */
  activity: AgentActivityBucket[]
  runCount: number
  failCount: number
}

/** One agent as `GET /api/v1/agents` (list item) and
 *  `GET /api/v1/agents/:id` (`data.agent`) return it — the complete field set;
 *  the gateway sends nothing else. Text columns arrive as strings ('' when
 *  unset), never null. */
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
  /** Daily buckets oldest→newest; `ok` may be absent (derived then). */
  activity: { total: number; ok?: number; fail: number }[]
  /** Stored lifecycle status (running / queued / idle / failed / paused). */
  status: string
  /** Kind-derived on the gateway: `online` for supported kinds. */
  availability: string
  summary: string
  flow: string | null
  inputSchema: string
  outputSchema: string
  /** ISO timestamp. */
  created: string
  lastActiveDays: number
  runCount: number
  failCount: number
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
    status: deriveStatus(dto.status),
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
    activity: normalizeActivityBuckets(dto.activity),
    runCount: count(dto.runCount) ?? 0,
    failCount: count(dto.failCount) ?? 0,
  }
}

/** Filter model — single-select-within-group. */
export interface AgentFilters {
  kind: CatalogKind | null
  status: AgentStatus | null
  role: string | null
  /** Free-text over name / id / raw kind. */
  q: string
}

export const NO_FILTERS: AgentFilters = { kind: null, status: null, role: null, q: '' }

/** Apply the filter model to a fetched list (client-side, MVP-scale). */
export function filterAgents(agents: CatalogAgent[], filters: AgentFilters): CatalogAgent[] {
  const q = filters.q.trim().toLowerCase()
  return agents.filter((a) => {
    if (filters.kind && a.kind !== filters.kind) return false
    if (filters.status && a.status !== filters.status) return false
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
