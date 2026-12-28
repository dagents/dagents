import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { app } from '../app.js'
import { AppDataSource, runQuery } from '@dagents/db'
import { randomUUID } from 'node:crypto'

/**
 * Acceptance test for v0.3-M9.1 / 后端契约 1 (GET /agents/:id response shape).
 *
 * Source of truth: `design/js/agents-data.js` — the design's single-agent
 * object. The acceptance bar (plan M9.1): the detail response contains every
 * design field, with `summary` / `activity` / `owner` naming aligned (not
 * nested under a `capability` sub-object, not `owner_id`).
 *
 * Drives the gateway via Hono's in-process `app.request()` against the real
 * dagents Postgres (the platform-owned `agents` + `workspaces` +
 * `workspace_members` tables created by the domain migration). Each test seeds
 * its own workspace + agent (+ optional owner member) and wipes them so
 * assertions are on the rows this test wrote — never the shared dev rows other
 * suites rely on. `agents` has NO FK cascade to `workspaces` (no `REFERENCES`,
 * no `ON DELETE CASCADE` — `pg_constraint` returns 0 FK rows on the table), so
 * `cleanupSeeded()` deletes the seeded agents explicitly *before* the
 * workspaces; deleting the workspace first would orphan the agent rows and
 * leak them into the shared dev DB. (`workspace_members` / `workspace_flows`
 * DO cascade on workspace delete, so only `agents` needs the explicit pass.)
 *
 * 2026-11：daemon 派遣模型移除——run-context 的 daemon 派生字段（region /
 * daemon / run / load / cost / progress / elapsed）与详情里的 tasks·runs
 * 不再存在；`availability` 改由 kind 推导（受支持 = online，存量旧 kind =
 * offline）；创建只接受受支持的 CLI kind。
 *
 * Coverage:
 * - GET /:id returns every agent field (编辑器字段 + 派生字段 + capability)，
 *   with summary/activity/owner top-level and correctly typed；不含 daemon 时代的派生字段
 * - `activity` buckets coerce to `{total,ok,fail}` (ok derived = total - fail)
 * - `owner` resolves to the member's display_name when an owner member row
 *   exists, else falls back to the raw owner_id
 * - `runCount` / `failCount` are stamped from `activity` (design L228-231)
 * - 400 on a malformed id, 404 when no row matches
 * - GET / lists design-shaped agents + a `truncated` flag
 */

const PG_URL =
  process.env.POSTGRES_URL ?? 'postgresql://dagents:dagents_dev@localhost:15432/dagents'

beforeAll(async () => {
  // `@dagents/db`'s DataSource captures POSTGRES_URL at module construction; set
  // it defensively for the dev stack remap (:15432), matching lab.test.ts.
  process.env.POSTGRES_URL ??= PG_URL
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
})

afterAll(async () => {
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

afterEach(async () => {
  await cleanupSeeded()
})

// Track the ids this test seeded so afterEach can wipe just them (never the
// shared dev rows). `agents` has no FK cascade to `workspaces`, so
// `cleanupSeeded` deletes the seeded agents by `workspace_id` first, then the
// workspaces — the order matters: deleting the workspace first would orphan the
// agents (workspace row gone, agents row left).
let seededWorkspaceIds: string[] = []

async function cleanupSeeded(): Promise<void> {
  if (seededWorkspaceIds.length === 0) return
  // `agents` has no `workspace_id REFERENCES workspaces` / `ON DELETE CASCADE`
  // (verified: 0 FK rows on `public.agents`), so deleting the workspace alone
  // would leak orphan agent rows into the shared dev DB. Delete this test's
  // agents explicitly first, then the workspace (which cascades its members/
  // flows rows).
  await runQuery(`DELETE FROM agents WHERE workspace_id = ANY($1::uuid[])`, [
    seededWorkspaceIds,
  ])
  await runQuery(`DELETE FROM workspaces WHERE id = ANY($1::uuid[])`, [seededWorkspaceIds])
  seededWorkspaceIds = []
}

interface SeedAgentOpts {
  name?: string
  kind?: string
  roles?: string[]
  instructions?: string
  skills?: string[]
  visibility?: string
  concurrency?: number
  model?: string
  runtime?: string
  ownerId?: string
  status?: string
  availability?: string
  activity?: Array<{ total: number; ok?: number; fail: number }>
  summary?: string
  inputSchema?: string
  outputSchema?: string
  /** When set, a workspace_members row is seeded so `owner` resolves to it. */
  ownerDisplayName?: string
}

/** Insert a workspace + an agent row, returning both ids for cleanup/assertion. */
async function seedAgent(opts: SeedAgentOpts = {}): Promise<{ workspaceId: string; agentId: string }> {
  const workspaceId = randomUUID()
  await runQuery(
    `INSERT INTO workspaces (id, name, description, owner_user_id, status, quota, glyph)
     VALUES ($1, $2, NULL, NULL, 'active', '{}'::jsonb, 'W')`,
    [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
  )
  seededWorkspaceIds.push(workspaceId)

  if (opts.ownerDisplayName && opts.ownerId) {
    await runQuery(
      `INSERT INTO workspace_members (workspace_id, member_id, display_name, initial, role)
       VALUES ($1, $2, $3, $4, 'owner')`,
      [workspaceId, opts.ownerId, opts.ownerDisplayName, opts.ownerDisplayName!.slice(0, 1)],
    )
  }

  const agentId = randomUUID()
  await runQuery(
    `INSERT INTO agents (id, workspace_id, name, kind, roles, instructions, skills,
                         visibility, concurrency, model, runtime, owner_id,
                         status, availability, activity,
                         summary, input_schema, output_schema)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::jsonb,
             $8, $9, $10, $11, $12,
             $13, $14, $15::jsonb,
             $16, $17, $18)`,
    [
      agentId,
      workspaceId,
      opts.name ?? '论文阅读 · reader-04',
      opts.kind ?? 'claude',
      JSON.stringify(opts.roles ?? ['reader', 'analysis']),
      opts.instructions ?? '你是一名资深科研阅读 agent。',
      JSON.stringify(opts.skills ?? ['arxiv-parse', 'pdf-extract']),
      opts.visibility ?? 'workspace',
      opts.concurrency ?? 4,
      opts.model ?? 'claude-sonnet-4',
      opts.runtime ?? 'claude-code · daemon-09',
      opts.ownerId ?? '林敏',
      opts.status ?? 'running',
      opts.availability ?? 'online',
      JSON.stringify(opts.activity ?? [{ total: 3, fail: 0 }]),
      opts.summary ?? '阅读论文并抽取核心论点、方法、可复现实验清单。',
      opts.inputSchema ?? '{pdf_uri, focus?}',
      opts.outputSchema ?? '{summary, claims[], refs[]}',
    ],
  )
  return { workspaceId, agentId }
}

/** The agent object's field set（编辑器字段 + 派生字段 + capability 投影）。 */
const DESIGN_FIELDS = [
  'id', 'name', 'kind', 'roles', 'instructions', 'skills', 'visibility',
  'concurrency', 'model', 'runtime', 'owner', 'activity', 'status',
  'availability', 'summary',
  'flow', 'inputSchema', 'outputSchema', 'created', 'lastActiveDays', 'runCount',
  'failCount', 'capability',
] as const

/** daemon 时代的派生字段——随 daemon 派遣模型移除，响应里不得再出现。 */
const REMOVED_FIELDS = [
  'region', 'daemon', 'run', 'load', 'cost', 'progress', 'elapsed',
  'daemon_label', 'daemon_status', 'last_heartbeat_at', 'daemon_capabilities',
  'task_id', 'run_id', 'task_status', 'usage', 'duration_ms', 'task_created_at',
  'finished_at', 'elapsedMs', 'capability_descriptor', 'executable_path',
] as const

describe('GET /api/v1/agents/:id — design-aligned shape (M9.1 acceptance)', () => {
  it('returns every design field with summary/activity/owner top-level', async () => {
    const { agentId } = await seedAgent()

    const res = await app.request(`/api/v1/agents/${agentId}`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { success: boolean; data: { agent: Record<string, unknown> } }
    expect(body.success).toBe(true)

    const agent = body.data.agent
    // Every agent field is present.
    for (const field of DESIGN_FIELDS) {
      expect(agent).toHaveProperty(field)
    }
    // …and none of the daemon-era derived fields survive.
    for (const field of REMOVED_FIELDS) {
      expect(agent).not.toHaveProperty(field)
    }
    expect(Object.keys(body.data)).toEqual(['agent']) // no tasks / runs arrays
    expect(agent.capability).toEqual({
      summary: '阅读论文并抽取核心论点、方法、可复现实验清单。',
      tags: ['reader', 'analysis'],
      inputSchema: '{pdf_uri, focus?}',
      outputSchema: '{summary, claims[], refs[]}',
    })

    // Naming alignment: summary / activity / owner are top-level (not nested
    // under a capability sub-object, not owner_id).
    expect(typeof agent.summary).toBe('string')
    expect(agent.summary).toBe('阅读论文并抽取核心论点、方法、可复现实验清单。')
    expect(Array.isArray(agent.activity)).toBe(true)
    expect(typeof agent.owner).toBe('string')
    expect(agent.owner).toBe('林敏') // raw owner_id fallback (no member row)

    // Enum values align with the design's unions.
    expect(agent.kind).toBe('claude')
    expect(agent.status).toBe('running')
    expect(agent.availability).toBe('online')
    expect(agent.visibility).toBe('workspace')

    // Typed fields from the design.
    expect(agent.concurrency).toBe(4)
    expect(agent.model).toBe('claude-sonnet-4')
    expect(agent.runtime).toBe('claude-code · daemon-09')
    expect(Array.isArray(agent.roles)).toBe(true)
    expect(agent.roles).toEqual(['reader', 'analysis'])
    expect(Array.isArray(agent.skills)).toBe(true)
    expect(agent.skills).toEqual(['arxiv-parse', 'pdf-extract'])
    expect(typeof agent.instructions).toBe('string')
    expect(agent.instructions).toBe('你是一名资深科研阅读 agent。')
    expect(typeof agent.inputSchema).toBe('string')
    expect(typeof agent.outputSchema).toBe('string')
    expect(typeof agent.created).toBe('string') // ISO string
  })

  it('coerces activity buckets to {total,ok,fail} (ok derived = total - fail)', async () => {
    const { agentId } = await seedAgent({
      activity: [
        { total: 5, fail: 1 },
        { total: 3, ok: 2, fail: 1 },
      ],
    })

    const res = await app.request(`/api/v1/agents/${agentId}`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { data: { agent: { activity: Array<{ total: number; ok: number; fail: number }> } } }
    const activity = body.data.agent.activity

    expect(activity).toHaveLength(2)
    // bucket without `ok` → derived as total - fail
    expect(activity[0]).toEqual({ total: 5, ok: 4, fail: 1 })
    // bucket with explicit `ok` → preserved
    expect(activity[1]).toEqual({ total: 3, ok: 2, fail: 1 })
  })

  it('stamps runCount/failCount from activity (design agents-data.js:228-231)', async () => {
    const { agentId } = await seedAgent({
      activity: [
        { total: 5, fail: 1 },
        { total: 3, fail: 1 },
        { total: 2, fail: 0 },
      ],
    })

    const res = await app.request(`/api/v1/agents/${agentId}`)
    const body = (await res.json()) as { data: { agent: { runCount: number; failCount: number } } }
    expect(body.data.agent.runCount).toBe(10) // 5 + 3 + 2
    expect(body.data.agent.failCount).toBe(2) // 1 + 1 + 0
  })

  it('resolves owner to the member display_name when an owner member exists', async () => {
    const { agentId } = await seedAgent({
      ownerId: 'u1',
      ownerDisplayName: '林敏',
    })

    const res = await app.request(`/api/v1/agents/${agentId}`)
    const body = (await res.json()) as { data: { agent: { owner: string } } }
    expect(body.data.agent.owner).toBe('林敏') // display_name, not the raw 'u1'
  })

  it('availability is derived from the kind: legacy kinds read offline even when stored online', async () => {
    const { agentId } = await seedAgent({ kind: 'codex', availability: 'online' })
    const res = await app.request(`/api/v1/agents/${agentId}`)
    const body = (await res.json()) as { data: { agent: { availability: string } } }
    expect(body.data.agent.availability).toBe('offline')

    const supported = await seedAgent({ kind: 'openclaw', availability: 'offline' })
    const res2 = await app.request(`/api/v1/agents/${supported.agentId}`)
    const body2 = (await res2.json()) as { data: { agent: { availability: string } } }
    expect(body2.data.agent.availability).toBe('online')
  })

  it('400s on a malformed agent id', async () => {
    const res = await app.request('/api/v1/agents/not-a-uuid')
    expect(res.status).toBe(400)
    const body = (await res.json()) as { success: boolean; error: string }
    expect(body.success).toBe(false)
    expect(body.error).toBe('invalid agent id')
  })

  it('404s when no agent matches the id', async () => {
    const res = await app.request(`/api/v1/agents/00000000-0000-4000-8000-000000000000`)
    expect(res.status).toBe(404)
    const body = (await res.json()) as { success: boolean; error: string }
    expect(body.success).toBe(false)
    expect(body.error).toBe('agent not found')
  })
})

describe('GET /api/v1/agents — list (design-aligned shape)', () => {
  it('lists design-shaped agents + a truncated flag', async () => {
    const { agentId } = await seedAgent({ name: 'list-agent' })

    const res = await app.request('/api/v1/agents')
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      success: boolean
      data: { agents: Record<string, unknown>[]; truncated: boolean }
    }
    expect(body.success).toBe(true)
    expect(typeof body.data.truncated).toBe('boolean')

    const seeded = body.data.agents.find((a) => a.id === agentId)
    expect(seeded).toBeDefined()
    // The list emits the same shape as the detail route.
    for (const field of DESIGN_FIELDS) {
      expect(seeded).toHaveProperty(field)
    }
    for (const field of REMOVED_FIELDS) {
      expect(seeded).not.toHaveProperty(field)
    }
    expect(seeded!.summary).toBe('阅读论文并抽取核心论点、方法、可复现实验清单。')
    expect(seeded!.owner).toBe('林敏')
  })
})

describe('POST /api/v1/agents — kind 白名单', () => {
  it('rejects kinds without an adapter (400) and the legacy prompt/remote kinds', async () => {
    for (const kind of ['codex', 'qwen', 'gemini', 'prompt', 'remote', 'nope']) {
      const res = await app.request('/api/v1/agents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: `x-${kind}`, kind }),
      })
      expect(res.status, kind).toBe(400)
    }
  })

  it('creates a claude agent without daemon/executable fields', async () => {
    const workspaceId = randomUUID()
    await runQuery(
      `INSERT INTO workspaces (id, name, description, owner_user_id, status, quota, glyph)
       VALUES ($1, 'ws-create', NULL, NULL, 'active', '{}'::jsonb, 'W')`,
      [workspaceId],
    )
    seededWorkspaceIds.push(workspaceId)
    const res = await app.request('/api/v1/agents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'created-claude', kind: 'claude', workspaceId }),
    })
    expect(res.status).toBe(200)
    const id = ((await res.json()) as { data: { id: string } }).data.id
    const get = await app.request(`/api/v1/agents/${id}`)
    const agent = ((await get.json()) as { data: { agent: Record<string, unknown> } }).data.agent
    expect(agent.kind).toBe('claude')
    expect(agent.availability).toBe('online')
    expect(agent.capability).toMatchObject({ summary: '', tags: [] })
  })
})

describe('PATCH /api/v1/agents/:id — skills（本地技能导入）', () => {
  afterEach(async () => {
    await cleanupSeeded()
  })

  it('replaces + dedupes skills and persists to the row', async () => {
    const { agentId } = await seedAgent()
    const res = await app.request(`/api/v1/agents/${agentId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skills: ['agent-reach', 'gstack', 'agent-reach'] }),
    })
    expect(res.status).toBe(200)

    // GET 回读确认落库
    const get = await app.request(`/api/v1/agents/${agentId}`)
    expect(get.status).toBe(200)
    const body = (await get.json()) as { data: { agent: { skills: string[] } } }
    expect(body.data.agent.skills).toEqual(['agent-reach', 'gstack'])
  })

  it('400 when skills is not a string array', async () => {
    const { agentId } = await seedAgent()
    const res = await app.request(`/api/v1/agents/${agentId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skills: 'agent-reach' }),
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { error: string }
    expect(body.error).toMatch(/skills must be/)
  })

  it('empty skills array clears the mounts', async () => {
    const { agentId } = await seedAgent()
    const res = await app.request(`/api/v1/agents/${agentId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ skills: [] }),
    })
    expect(res.status).toBe(200)
    const get = await app.request(`/api/v1/agents/${agentId}`)
    const body = (await get.json()) as { data: { agent: { skills: string[] } } }
    expect(body.data.agent.skills).toEqual([])
  })
})

/**
 * 引用预检（挑刺客户第 2 轮）：`GET /agents/:id/references` 与 DELETE 被 409 拦下时的
 * `references` 同形（单源 scanAgentReferences），并带节点在画布上的名字。
 */
describe('GET /api/v1/agents/:id/references — 删除前预检', () => {
  const seededFlowIds: string[] = []
  afterEach(async () => {
    if (seededFlowIds.length === 0) return
    await runQuery(`DELETE FROM flows WHERE id = ANY($1::uuid[])`, [seededFlowIds.splice(0)])
  })

  it('列出引用它的工作流 + 节点名；没被引用回空数组；坏 id 400', async () => {
    const { agentId } = await seedAgent()
    const other = await seedAgent({ name: '没被引用的' })
    const flowId = randomUUID()
    seededFlowIds.push(flowId)
    await runQuery(
      `INSERT INTO flows (id, name, description, flow_data, status)
       VALUES ($1::uuid, 'refs-test-flow', '', $2::jsonb, 'draft')`,
      [
        flowId,
        JSON.stringify({
          nodes: [
            { id: 'start_0', type: 'flowNode', data: { name: 'startAgentflow', label: '开始' } },
            {
              id: 'n1',
              type: 'flowNode',
              data: { name: 'platformAgentAgentflow', label: '调研取证', agentId },
            },
          ],
          edges: [],
        }),
      ],
    )

    const res = await app.request(`/api/v1/agents/${agentId}/references`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: { references: Array<Record<string, unknown>> }
    }
    expect(body.data.references).toEqual([
      { flowId, flowName: 'refs-test-flow', nodeIds: ['n1'], nodeLabels: ['调研取证'] },
    ])

    const none = await app.request(`/api/v1/agents/${other.agentId}/references`)
    expect(none.status).toBe(200)
    expect(((await none.json()) as { data: { references: unknown[] } }).data.references).toEqual([])

    const bad = await app.request('/api/v1/agents/not-a-uuid/references')
    expect(bad.status).toBe(400)
  })

  it('DELETE 被引用时 409 的 references 也带节点名', async () => {
    const { agentId } = await seedAgent()
    const flowId = randomUUID()
    seededFlowIds.push(flowId)
    await runQuery(
      `INSERT INTO flows (id, name, description, flow_data, status)
       VALUES ($1::uuid, 'refs-test-flow-2', '', $2::jsonb, 'draft')`,
      [
        flowId,
        JSON.stringify({
          nodes: [
            {
              id: 'n9',
              type: 'flowNode',
              data: { name: 'platformAgentAgentflow', label: '核查员', agentId },
            },
          ],
          edges: [],
        }),
      ],
    )
    const res = await app.request(`/api/v1/agents/${agentId}`, { method: 'DELETE' })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { references: Array<Record<string, unknown>> }
    expect(body.references[0]).toMatchObject({ nodeIds: ['n9'], nodeLabels: ['核查员'] })
  })
})
