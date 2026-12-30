import { Hono } from 'hono'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { createLogger } from '@dagents/shared'
import type { AgentType } from '@dagents/contracts'
import { findAgentReferences } from '@dagents/workflow'
import {
  listAgentsWithRuntime,
  getAgentDetailRow,
  updateAgentFields,
  deleteAgent,
  insertAgent,
  toAgentDto,
  type AgentRow,
} from '../repositories/agents.repo.js'
import { listFlowsContainingText } from '../repositories/workflows.repo.js'
import { displayNameSchema } from '../lib/display-text.js'
import { SUPPORTED_AGENT_KINDS } from '../lib/agent-kinds.js'
import { ok, fail, UUID_RE } from '../lib/http.js'
import { recordAudit } from '../audit.js'

/**
 * `/api/v1/agents/*` — Agent catalogue API（plan v0.3-M9.1 / 后端契约 1）。
 *
 * The Agents 管理页 + agent-detail 页 render the agent catalogue. Field model:
 *   id / name / kind / roles[] / instructions / skills[] / visibility /
 *   concurrency / model / runtime / owner / activity[{total,ok,fail}] /
 *   status / availability / summary / flow / inputSchema / outputSchema /
 *   created / lastActiveDays / runCount / failCount / capability.
 *
 * The data lives in the platform-owned `agents` table: one row per agent with
 * the editorial fields stored 1:1 as top-level columns. `owner` resolves to a
 * human display name via a LEFT JOIN on `workspace_members(member_id)`; an
 * owner with no member row surfaces as the raw `owner_id` text.
 *
 * 2026-11：daemon 派遣模型移除——agent 是 `agents` 表的一行、按 kind 在本机经
 * CLI 执行。此前随 daemon 而来的 `daemonId` / `executablePath`（运行时从未
 * 使用）/ `GET /:id/logs`（派遣任务日志）/ 详情里的 tasks·runs 派遣上下文
 * 一并删除；`availability` 改由 kind 推导（受支持 = online）。
 *
 * All reads are parameterised raw SQL via the repositories layer, returning
 * the standard `{ success, data }` envelope. No filters are pushed into SQL —
 * the catalogue is small, so kind/status/role filtering happens client-side.
 *
 * Auth: none — the gateway runs open (local-machine service).
 */

export const agentsRoutes = new Hono()

const log = createLogger({ svc: 'gateway:agents' })

/** Guard against an unbounded full-table scan if the catalogue ever grows. */
const LIST_LIMIT = 500
// Fetch one more row than the cap so `truncated` is honest about *exactly* the
// cap (fetching `LIST_LIMIT` rows and flagging on `>=` would mis-flag a result
// set that is *exactly* the cap as truncated). The `id DESC` tiebreaker after
// `created_at DESC` keeps ordering deterministic, so the list page is stable
// across paginated re-queries.
const LIST_FETCH = LIST_LIMIT + 1

/** Default workspace for local-dev / no-SSO mode. */
const DEFAULT_WORKSPACE_ID = '00000000-0000-4000-8000-000000000001'

/**
 * GET /api/v1/agents — list agents, newest-first.
 *
 * Returns `{ agents, truncated }`. `truncated` is true only when the
 * LIST_LIMIT cap was overflowed (the query fetches one past the cap).
 */
agentsRoutes.get('/', async (c) => {
  let rows: AgentRow[]
  try {
    rows = await listAgentsWithRuntime(LIST_FETCH)
  } catch (err) {
    // The agents table may not exist yet on a fresh DB before the domain
    // migration runs; surface a 502 (infrastructure) rather than a 500 leaking
    // the pg error stack (which can carry the connection string).
    log.error('agents list query failed', { error: String(err) })
    return fail(c, 502, 'agents list failed')
  }

  const truncated = rows.length > LIST_LIMIT
  const visible = truncated ? rows.slice(0, LIST_LIMIT) : rows

  return ok(c, {
    agents: visible.map(toAgentDto),
    truncated,
  })
})

/**
 * GET /api/v1/agents/:id — full agent detail (same shape as the list items).
 * 400 on a malformed id, 404 when no row matches.
 */
agentsRoutes.get('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid agent id', { id })
  }

  let row: AgentRow | null
  try {
    row = await getAgentDetailRow(id)
  } catch (err) {
    log.error('agent detail query failed', { id, error: String(err) })
    return fail(c, 502, 'agent detail failed')
  }

  if (!row) {
    return fail(c, 404, 'agent not found', { id })
  }

  return ok(c, { agent: toAgentDto(row) })
})

/**
 * Reference shape for the delete-blocked response — one entry per flow that
 * embeds a Platform Agent node bound to the agent being deleted.
 */
interface AgentFlowReference {
  flowId: string
  flowName: string
  /** The canvas node instance ids referencing this agent. */
  nodeIds: string[]
  /** 节点在画布上的名字（与 nodeIds 同序；没有 label 时回落 id）——删除确认框直接给人看。 */
  nodeLabels: string[]
}

/** 扫描所有仍引用该 agent 的流程（LIKE 预筛 + 应用层精确判定）；出错返回 null（调用方回 502）。 */
async function scanAgentReferences(id: string): Promise<AgentFlowReference[] | null> {
  let flowRows: Awaited<ReturnType<typeof listFlowsContainingText>>
  try {
    // A cheap SQL LIKE prefilter narrows the scan to flows whose JSONB actually
    // contains the id（引用必含 id 字面量）；精确判定仍在应用层做。
    flowRows = await listFlowsContainingText(id)
  } catch (err) {
    log.error('agent reference scan failed', { id, error: String(err) })
    return null
  }

  const references: AgentFlowReference[] = []
  for (const f of flowRows) {
    const nodeIds = findAgentReferences(f.flow_data, id)
    if (nodeIds.length === 0) continue
    const nodes = Array.isArray((f.flow_data as { nodes?: unknown })?.nodes)
      ? ((f.flow_data as { nodes: unknown[] }).nodes as Array<{
          id?: unknown
          data?: { label?: unknown }
        }>)
      : []
    const labelById = new Map<string, string>()
    for (const n of nodes) {
      if (typeof n.id === 'string' && typeof n.data?.label === 'string' && n.data.label) {
        labelById.set(n.id, n.data.label)
      }
    }
    references.push({
      flowId: f.id,
      flowName: f.name,
      nodeIds,
      nodeLabels: nodeIds.map((nid) => labelById.get(nid) ?? nid),
    })
  }
  return references
}

/**
 * GET /api/v1/agents/:id/references — 删除前的预检：哪些流程还在引用这个 agent。
 *
 * 形状与 DELETE 被 409 拦下时的 `references` 相同（单源 `scanAgentReferences`），
 * 控制台的删除确认框据此在用户点「确认删除」之前就把「被哪些工作流引用」摆出来。
 */
agentsRoutes.get('/:id/references', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid agent id', { id })
  }
  const references = await scanAgentReferences(id)
  if (references === null) {
    return fail(c, 502, 'agent reference scan failed')
  }
  return ok(c, { references })
})

/**
 * DELETE /api/v1/agents/:id — delete an agent, blocked while any flow still
 * references it via a Platform Agent node.
 *
 * The flow→agent reference is a JSONB string value inside `flows.flow_data`
 * (no DB-level FK), so deletion is guarded in application code: we scan every
 * flow's `flow_data` for Platform Agent nodes bound to this agent id and, if
 * any are found, return 409 with the reference list. Reference scanning is
 * delegated to `@dagents/workflow` (`findAgentReferences`，认画布标准形态）。
 *
 * 400 on a malformed id, 404 when no agent row matches, 409 when blocked.
 * On success returns `{ id, deleted: true }`.
 */
agentsRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid agent id', { id })
  }

  const references = await scanAgentReferences(id)
  if (references === null) {
    return fail(c, 502, 'agent delete reference scan failed')
  }

  if (references.length > 0) {
    return fail(c, 409, 'agent is referenced by one or more flows', {
      references,
      hint: 'Remove or rebind the Platform Agent nodes referencing this agent before deleting.',
    })
  }

  try {
    const deleted = await deleteAgent(id)
    if (!deleted) {
      return fail(c, 404, 'agent not found', { id })
    }
  } catch (err) {
    log.error('agent delete failed', { id, error: String(err) })
    return fail(c, 502, 'agent delete failed')
  }

  log.info('agent deleted', { id })
  await recordAudit(c, { action: 'agent.delete', target: { type: 'agent', id } })
  return ok(c, { id, deleted: true })
})

/**
 * PATCH /api/v1/agents/:id — update an agent's mutable fields.
 *
 * Supports `visibility`, `name`, `instructions`, `model`, `summary`, `status`
 * and `skills`. Only the provided fields are written; omitted fields are left
 * unchanged. 400 on a malformed id, 404 when no agent row matches.
 */
agentsRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid agent id', { id })
  }

  let body: Record<string, unknown>
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid JSON body')
  }

  // Whitelist updatable columns; 只收集 body 里出现的键（undefined 视同缺省）。
  const patch: Parameters<typeof updateAgentFields>[1] = {}
  if ('visibility' in body) patch.visibility = body.visibility
  if ('name' in body) patch.name = body.name
  if ('instructions' in body) patch.instructions = body.instructions
  if ('model' in body) patch.model = body.model
  if ('summary' in body) patch.summary = body.summary
  if ('status' in body) patch.status = body.status

  // skills 是 jsonb 字符串数组（本地技能注册表里的 kebab-case 名称）。
  if ('skills' in body) {
    const skills = body.skills
    if (!Array.isArray(skills) || !skills.every((s) => typeof s === 'string' && s.length > 0)) {
      return fail(c, 400, 'skills must be a non-empty array of strings')
    }
    patch.skills = skills as string[]
  }

  if (Object.keys(patch).length === 0) {
    return fail(c, 400, 'no updatable fields provided')
  }

  try {
    const outcome = await updateAgentFields(id, patch)
    if (outcome === 'missing') {
      return fail(c, 404, 'agent not found', { id })
    }
  } catch (err) {
    log.error('agent patch failed', { id, error: String(err) })
    return fail(c, 502, 'agent update failed')
  }

  log.info('agent updated', { id, fields: Object.keys(patch) })
  // 审计（挑刺客户第 4 轮）：Agent 的 instructions / skills / model 改动要留痕（不带正文）
  await recordAudit(c, {
    action: 'agent.update',
    target: { type: 'agent', id },
    detail: { changedFields: Object.keys(patch) },
  })
  return ok(c, { id, updated: true })
})

/**
 * POST /api/v1/agents — create an agent（`agents` 表一行，按 kind 在本机经
 * CLI 执行）。kind 限定为受支持的 CLI 类型（见 lib/agent-kinds）。
 * Returns `{ id }` on success.
 */
const createAgentSchema = z.object({
  name: displayNameSchema({ max: 128 }),
  kind: z.enum(SUPPORTED_AGENT_KINDS as [AgentType, ...AgentType[]]),
  workspaceId: z.string().uuid().optional().default(DEFAULT_WORKSPACE_ID),
  ownerId: z.string().min(1).max(128).optional().default('local'),
  instructions: z.string().max(8000).optional().default(''),
  skills: z.array(z.string()).optional().default([]),
  roles: z.array(z.string()).optional().default([]),
  model: z.string().max(128).optional().default(''),
  runtime: z.string().max(128).optional().default(''),
  visibility: z.enum(['workspace', 'public']).optional().default('workspace'),
  concurrency: z.number().int().min(1).max(64).optional().default(1),
  status: z.enum(['running', 'queued', 'idle', 'failed', 'paused']).optional().default('idle'),
  summary: z.string().max(2000).optional().default(''),
  inputSchema: z.string().max(4000).optional().default(''),
  outputSchema: z.string().max(4000).optional().default(''),
})

agentsRoutes.post('/', async (c) => {
  let parsed: z.infer<typeof createAgentSchema>
  try {
    parsed = createAgentSchema.parse(await c.req.json())
  } catch (err) {
    return fail(c, 400, 'invalid create body', { detail: String(err) })
  }

  const id = randomUUID()

  try {
    await insertAgent({
      id,
      workspaceId: parsed.workspaceId,
      name: parsed.name,
      kind: parsed.kind,
      ownerId: parsed.ownerId,
      instructions: parsed.instructions,
      skills: parsed.skills,
      roles: parsed.roles,
      model: parsed.model,
      runtime: parsed.runtime,
      visibility: parsed.visibility,
      concurrency: parsed.concurrency,
      status: parsed.status,
      summary: parsed.summary,
      inputSchema: parsed.inputSchema,
      outputSchema: parsed.outputSchema,
    })
  } catch (err) {
    log.error('agent create failed', { id, error: String(err) })
    return fail(c, 502, 'agent create failed', { detail: 'insert failed — see gateway logs' })
  }

  log.info('agent created', { id, kind: parsed.kind })
  await recordAudit(c, {
    action: 'agent.create',
    target: { type: 'agent', id },
    detail: { name: parsed.name, kind: parsed.kind, model: parsed.model || null },
  })
  return ok(c, { id })
})
