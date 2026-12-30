/**
 * agents.repo.ts — `agents` 表（平台 Agent 主档）的数据访问层。
 *
 * agents：v0.3 域模型的编辑器字段 1:1 落列（instructions/skills/visibility/
 * concurrency/model/runtime/owner_id/status/availability/activity/summary/
 * input_schema/output_schema + library_meta 人格库溯源）。
 *
 * 2026-11：daemon 派遣模型移除后，agent = `agents` 表的一行、按 kind 在本机
 * 经 CLI 执行。此前目录读路径 LEFT JOIN `agent_daemons` + `daemons` +
 * `dispatch_tasks` 拼出的「运行时上下文」（daemon 在线状态 / 最新派遣任务 /
 * 区域 / 负载）与创建时写的 `agent_daemons` 桥接行（存从未被运行时使用的
 * executable_path）一并删除。`availability` 不再是 daemon 心跳的派生物：
 * kind 受支持即 online，存量旧 kind 如实 offline。
 */
import { runQuery } from '@dagents/db'
import { isSupportedAgentKind } from '../lib/agent-kinds.js'

/**
 * snake_case row shape from pg for an `agents` row joined to its owner member.
 *
 * `roles` / `skills` / `activity` are JSONB arrays (parsed by the pg driver).
 * `owner_display` is the resolved human name from `workspace_members`; NULL
 * when the owner has no member row, in which case the route falls back to the
 * raw `owner_id` text so the design's `负责人` prop-row always renders a value.
 */
export interface AgentRow {
  id: string
  name: string
  kind: string
  roles: unknown
  instructions: string
  skills: unknown
  visibility: string
  concurrency: number
  model: string
  runtime: string
  owner_id: string
  owner_display: string | null
  status: string
  activity: unknown
  summary: string
  input_schema: string
  output_schema: string
  flow_id: string | null
  created_at: Date
  updated_at: Date
}

/** Coerce a JSONB value into a `string[]`, tolerating any stored shape. */
function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.filter((s): s is string => typeof s === 'string')
}

/** Coerce the JSONB `activity` into the design's `{total,ok,fail}[]` shape. */
function toActivity(raw: unknown): Array<{ total: number; ok: number; fail: number }> {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((b): b is Record<string, unknown> => b !== null && typeof b === 'object')
    .map((b) => {
      const total = typeof b.total === 'number' && Number.isFinite(b.total) ? b.total : 0
      const fail = typeof b.fail === 'number' && Number.isFinite(b.fail) ? b.fail : 0
      // `ok` is stored explicitly when present; otherwise derive `total - fail`
      // (the design's `buckets()` helper sets `ok = total - fail`, so the two
      // are always consistent — deriving keeps the contract honest if a row
      // was written with only `total` + `fail`).
      const ok =
        typeof b.ok === 'number' && Number.isFinite(b.ok) ? b.ok : Math.max(0, total - fail)
      return { total, ok, fail }
    })
}

/** ISO string for a pg `timestamptz` that arrives as a Date or string. */
function toIso(d: Date | string | null | undefined): string | null {
  if (d === null || d === undefined) return null
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString()
}

/**
 * Map a raw `agents` row to the design's single-agent object shape
 * (`design/js/agents-data.js`).
 *
 * The design's derived fields (`runCount` / `failCount`) are stamped here from
 * `activity` exactly as `agents-data.js` stamps them client-side — the 30-day
 * total run count + total fail count. `lastActiveDays` is not tracked in the
 * schema today (no "last activity" column); it defaults to 0.
 *
 * `availability` 由 kind 推导（见文件头）：受支持的 CLI kind = online。
 */
export function toAgentDto(row: AgentRow): Record<string, unknown> {
  const activity = toActivity(row.activity)
  const runCount = activity.reduce((s, b) => s + b.total, 0)
  const failCount = activity.reduce((s, b) => s + b.fail, 0)
  const roles = toStringArray(row.roles)

  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    roles,
    instructions: row.instructions,
    skills: toStringArray(row.skills),
    visibility: row.visibility,
    concurrency: row.concurrency,
    model: row.model,
    runtime: row.runtime,
    owner: row.owner_display ?? row.owner_id,
    activity,
    status: row.status,
    availability: isSupportedAgentKind(row.kind) ? 'online' : 'offline',
    summary: row.summary,
    flow: row.flow_id ?? null,
    inputSchema: row.input_schema,
    outputSchema: row.output_schema,
    created: toIso(row.created_at) ?? '',
    lastActiveDays: 0,
    runCount,
    failCount,
    // 能力描述符（与 console agents-catalog 的 parseCapability 同布局）：
    // 此前存于 agent_daemons 桥接行，现由 agents 列直接投影——同一份数据。
    capability: {
      summary: row.summary,
      tags: roles,
      inputSchema: row.input_schema,
      outputSchema: row.output_schema,
    },
  }
}

/** Shared column list + owner-member LEFT JOIN for list + detail. */
const AGENT_COLUMNS = `
  a.id, a.name, a.kind, a.roles, a.instructions, a.skills,
  a.visibility, a.concurrency, a.model, a.runtime, a.owner_id,
  a.status, a.activity,
  a.summary, a.input_schema, a.output_schema,
  a.flow_id, a.created_at, a.updated_at,
  m.display_name AS owner_display
`
const AGENT_FROM = `
  FROM agents a
  LEFT JOIN workspace_members m
    ON m.workspace_id = a.workspace_id AND m.member_id = a.owner_id`

/** 目录列表（created_at 倒序）。 */
export async function listAgentsWithRuntime(limit: number): Promise<AgentRow[]> {
  const { records } = await runQuery<AgentRow>(
    `SELECT ${AGENT_COLUMNS} ${AGENT_FROM}
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $1`,
    [limit],
  )
  return records
}

/** 单 agent 详情行（与列表同形状）。 */
export async function getAgentDetailRow(id: string): Promise<AgentRow | null> {
  const { records } = await runQuery<AgentRow>(
    `SELECT ${AGENT_COLUMNS} ${AGENT_FROM} WHERE a.id = $1`,
    [id],
  )
  return records[0] ?? null
}

/** PATCH 白名单列（顺序即 SET 构建顺序）。skills 单独走 jsonb cast。 */
export interface UpdateAgentPatch {
  visibility?: unknown
  name?: unknown
  instructions?: unknown
  model?: unknown
  summary?: unknown
  status?: unknown
  /** 已通过路由层校验的字符串数组；此处去重 + stringify。 */
  skills?: string[]
}

/** 动态 PATCH：只写提供的列。返回 'missing' 表示无此行（路由转 404）。 */
export async function updateAgentFields(
  id: string,
  patch: UpdateAgentPatch,
): Promise<'updated' | 'missing'> {
  const allowed: Array<[keyof UpdateAgentPatch, string]> = [
    ['visibility', 'visibility'],
    ['name', 'name'],
    ['instructions', 'instructions'],
    ['model', 'model'],
    ['summary', 'summary'],
    ['status', 'status'],
  ]

  const sets: string[] = []
  const params: unknown[] = []
  for (const [key, col] of allowed) {
    if (patch[key] !== undefined) {
      params.push(patch[key])
      sets.push(`${col} = $${params.length}`)
    }
  }

  // skills 是 jsonb 字符串数组（本地技能注册表里的 kebab-case 名称）。
  // 单独处理：需要去重 + ::jsonb cast。
  if (patch.skills !== undefined) {
    params.push(JSON.stringify([...new Set(patch.skills)]))
    sets.push(`skills = $${params.length}::jsonb`)
  }

  sets.push(`updated_at = NOW()`)
  params.push(id)

  const { records } = await runQuery<{ id: string }>(
    `UPDATE agents SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING id`,
    params,
  )
  return records[0] ? 'updated' : 'missing'
}

/** 删除 agent。返回 false = 无此行（404）。 */
export async function deleteAgent(id: string): Promise<boolean> {
  const { records } = await runQuery<{ id: string }>(
    `DELETE FROM agents WHERE id = $1 RETURNING id`,
    [id],
  )
  return !!records[0]
}

/** POST / 的完整创建输入（路由层负责 zod 校验）。 */
export interface CreateAgentInput {
  id: string
  workspaceId: string
  name: string
  kind: string
  ownerId: string
  instructions: string
  skills: string[]
  roles: string[]
  model: string
  runtime: string
  visibility: string
  concurrency: number
  status: string
  summary: string
  inputSchema: string
  outputSchema: string
}

/**
 * 创建平台 agent（`agents` 表一行；按 kind 在本机经 CLI 执行）。
 * `daemon_id` 列保留但恒为 NULL（存量列，不写迁移）；availability 落 online
 * ——本机 CLI agent 没有在线/离线之分，读侧由 kind 推导。
 */
export async function insertAgent(input: CreateAgentInput): Promise<void> {
  await runQuery(
    `INSERT INTO agents (id, workspace_id, name, kind, roles, instructions, skills,
                         visibility, concurrency, model, runtime, owner_id,
                         status, availability, activity, summary, input_schema, output_schema,
                         daemon_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb,
             $8, $9, $10, $11, $12,
             $13, 'online', '[]'::jsonb, $14, $15, $16,
             NULL)`,
    [
      input.id,
      input.workspaceId,
      input.name,
      input.kind,
      JSON.stringify(input.roles),
      input.instructions,
      JSON.stringify(input.skills),
      input.visibility,
      input.concurrency,
      input.model,
      input.runtime,
      input.ownerId,
      input.status,
      input.summary,
      input.inputSchema,
      input.outputSchema,
    ],
  )
}

/** 人格库 drift 清单：所有带 library_meta 溯源的已启用行。 */
export async function listLibraryAgentRows(): Promise<
  Array<{ id: string; name: string; instructions: string | null; library_meta: unknown }>
> {
  const { records } = await runQuery<
    { id: string; name: string; instructions: string | null; library_meta: unknown }
  >(
    `SELECT id, name, instructions, library_meta FROM agents
      WHERE library_meta IS NOT NULL AND library_meta->>'id' IS NOT NULL
      ORDER BY name`,
  )
  return records
}

/** reimport：按最新库文件覆盖 instructions + 溯源（id/引用不变）。 */
export async function updateAgentReimport(
  rowId: string,
  input: { instructions: string; summary: string; libraryMetaJson: string },
): Promise<void> {
  await runQuery(
    `UPDATE agents
        SET instructions = $1, summary = $2, library_meta = $3::jsonb, updated_at = NOW()
      WHERE id = $4::uuid`,
    [input.instructions, input.summary, input.libraryMetaJson, rowId],
  )
}

/** 模板抽取的 agentId → 人格名映射（只认 library 溯源的 agent，设计 D2）。 */
export async function findAgentNamesByLibrary(
  agentIds: string[],
): Promise<Array<{ id: string; name: string }>> {
  const { records } = await runQuery<{ id: string; name: string }>(
    `SELECT id, name FROM agents
      WHERE id = ANY($1::uuid[]) AND library_meta->>'id' IS NOT NULL`,
    [agentIds],
  )
  return records
}
