/**
 * workflows.repo.ts — `flows` 表的数据访问层。
 *
 * flows：工作流主档（name / description / flow_data JSONB（节点+边+视口）/
 * status draft|published|archived）。画布 CRUD、运行入口读流、模板实例化
 * 落 draft、@flow 按名解析都走这里。布局自动保存走独立 merge 语义
 * （只动 position/viewport，不触碰节点配置）。
 */
import { runQuery } from '@dagents/db'
import { sanitizeDisplayName, sanitizeFlowJson } from '../lib/display-text.js'

export interface FlowRow {
  id: string
  name: string
  description: string | null
  flow_data: unknown
  status: string
  created_at: Date
  updated_at: Date
  /** flow 级上下文文件（P2a，2026-10-04）：注入 LLM/Agent 节点 system。 */
  context_md?: string | null
}

/**
 * 列表投影行：不含 flow_data 全文。完整画布文档（节点+边+布局+视口）单份
 * 可达数十 KB，此前列表查询逐行拖全量 JSONB 进 gateway 仅为数节点数；
 * 现在节点数在 SQL 侧计算（语义：nodes 缺失或非数组一律计 0）。
 */
export interface FlowListItemRow {
  id: string
  name: string
  description: string | null
  status: string
  node_count: number
  created_at: Date
  updated_at: Date
}

export function normalizeFlowListItem(r: FlowListItemRow) {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    status: r.status,
    nodeCount: r.node_count ?? 0,
    updatedAt:
      r.updated_at instanceof Date
        ? r.updated_at.toISOString()
        : new Date(r.updated_at).toISOString(),
  }
}

export function normalizeFlowDetail(r: FlowRow) {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    flowData: r.flow_data,
    status: r.status,
    contextMd: r.context_md ?? null,
    createdAt:
      r.created_at instanceof Date
        ? r.created_at.toISOString()
        : new Date(r.created_at).toISOString(),
    updatedAt:
      r.updated_at instanceof Date
        ? r.updated_at.toISOString()
        : new Date(r.updated_at).toISOString(),
  }
}

export async function listFlows(status?: string): Promise<FlowListItemRow[]> {
  let sql = `SELECT id, name, description, status,
               CASE WHEN jsonb_typeof(flow_data->'nodes') = 'array'
                    THEN jsonb_array_length(flow_data->'nodes')
                    ELSE 0
               END AS node_count,
               created_at, updated_at
             FROM flows`
  const params: unknown[] = []
  if (status) {
    params.push(status)
    sql += ` WHERE status = $${params.length}`
  }
  sql += ` ORDER BY updated_at DESC`
  const { records } = await runQuery<FlowListItemRow>(sql, params)
  return records
}

export async function getFlowById(id: string): Promise<FlowRow | null> {
  const { records } = await runQuery<FlowRow>(
    `SELECT id, name, description, flow_data, status, created_at, updated_at, context_md
       FROM flows
       WHERE id = $1`,
    [id],
  )
  return records[0] ?? null
}

export async function createFlow(input: {
  name: string
  description?: string | null
  flowDataJson: string
  status?: string
}): Promise<FlowRow | null> {
  const { records } = await runQuery<FlowRow>(
    `INSERT INTO flows (name, description, flow_data, status)
     VALUES ($1, $2, $3, $4)
     RETURNING id, name, description, flow_data, status, created_at, updated_at`,
    [
      sanitizeDisplayName(input.name),
      input.description ?? null,
      sanitizeFlowJson(input.flowDataJson),
      input.status ?? 'draft',
    ],
  )
  return records[0] ?? null
}

/** 模板 / @workflow / 团队场景共用的 draft 落库（返回新 flow id）。 */
export async function insertDraftFlow(
  name: string,
  description: string,
  flowDataJson: string,
): Promise<string> {
  const { records } = await runQuery<{ id: string }>(
    `INSERT INTO flows (name, description, flow_data, status)
     VALUES ($1, $2, $3, 'draft')
     RETURNING id`,
    [sanitizeDisplayName(name), description, sanitizeFlowJson(flowDataJson)],
  )
  return records[0].id
}

/** PATCH 动态更新：只写提供的列（name → description → flowData → status）。 */
export async function updateFlowFields(
  id: string,
  patch: {
    name?: string
    description?: string
    flowDataJson?: string
    status?: string
    contextMd?: string | null
  },
): Promise<FlowRow | null> {
  const sets: string[] = []
  const params: unknown[] = []

  // 名字卫生（挑刺客户第 4 轮 #9）：这里是流程写盘的唯一收口——路由、生成器、模板实例化、
  // 智能体工厂都经这里，控制符在此剥一次即可，不必每个调用方各记一遍
  if (patch.name !== undefined) {
    params.push(sanitizeDisplayName(patch.name))
    sets.push(`name = $${params.length}`)
  }
  if (patch.description !== undefined) {
    params.push(patch.description)
    sets.push(`description = $${params.length}`)
  }
  if (patch.flowDataJson !== undefined) {
    params.push(sanitizeFlowJson(patch.flowDataJson))
    sets.push(`flow_data = $${params.length}`)
  }
  if (patch.contextMd !== undefined) {
    params.push(patch.contextMd)
    sets.push(`context_md = $${params.length}`)
  }
  if (patch.status !== undefined) {
    params.push(patch.status)
    sets.push(`status = $${params.length}`)
  }

  params.push(id)
  const idParam = `$${params.length}`

  const { records } = await runQuery<FlowRow>(
    `UPDATE flows
     SET ${sets.join(', ')}, updated_at = NOW()
     WHERE id = ${idParam}
     RETURNING id, name, description, flow_data, status, created_at, updated_at`,
    params,
  )
  return records[0] ?? null
}

/** 布局静默保存：merge 后的 flow_data 整体写回（merge 逻辑在路由层）。 */
export async function updateFlowLayout(id: string, flowDataJson: string): Promise<void> {
  await runQuery(`UPDATE flows SET flow_data = $1::jsonb, updated_at = NOW() WHERE id = $2`, [
    flowDataJson,
    id,
  ])
}

/** 删流程，带回被删的那一行（id + 名字）：审计日志要记「删了哪一个」——删完就查不到
 *  名字了，此前 audit 里只剩一个 UUID（2026-12-31 产品经理走查第 2 轮 P3-1）。 */
export async function deleteFlow(id: string): Promise<{ id: string; name: string } | null> {
  const { records } = await runQuery<{ id: string; name: string }>(
    `DELETE FROM flows WHERE id = $1 RETURNING id, name`,
    [id],
  )
  const row = records[0]
  return row ? { id: row.id, name: row.name } : null
}

/**
 * Agent 删除的引用预筛：flow_data 里出现该 id 字面量的 flow（LIKE 预筛，
 * 精确判定由应用层 findAgentReferences 做 —— 兼容两种存储形态）。
 */
export async function listFlowsContainingText(
  id: string,
): Promise<Array<{ id: string; name: string; flow_data: unknown }>> {
  const { records } = await runQuery<{ id: string; name: string; flow_data: unknown }>(
    `SELECT id, name, flow_data FROM flows WHERE flow_data::text LIKE '%' || $1 || '%'`,
    [id],
  )
  return records
}

/** 模板抽取源：画布「另存为模板」读取的 flow 摘要。 */
export async function getFlowForTemplateExtract(
  flowId: string,
): Promise<{ name: string; description: string | null; flow_data: unknown } | null> {
  const { records } = await runQuery<{
    name: string
    description: string | null
    flow_data: unknown
  }>(`SELECT name, description, flow_data FROM flows WHERE id = $1::uuid`, [flowId])
  return records[0] ?? null
}
