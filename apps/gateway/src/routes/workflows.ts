import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { NodeSpanStatus } from '@dagents/db'
import { createLogger } from '@dagents/shared'
import { exportRunTraceToLangfuse, isLangfuseConfigured } from '@dagents/shared/langfuse'
import {
  CANVAS_NODES,
  type FlowData,
  type ExecutionResult,
  validatePermissionDeclarations,
  extractFlowPermissions,
  httpDomainPolicy,
  validateFlowTopology,
  isExecutionFatalError,
} from '@dagents/workflow'
import { displayNameSchema } from '../lib/display-text.js'
import { trustedRunSource } from '../lib/run-triggers.js'
import { notifyRunStarted, notifyRunUpdated } from '../lib/run-notify.js'
// R4 指标（metrics.ts 统一声明；warn 过渡期缺席放行计数）
import { permissionUndeclaredHttpRunsTotal } from '../lib/metrics.js'
import { sendToRunNode, runHasLiveSinks } from './workflow-clients.js'
import {
  assembleWorkflowEngine,
  toRunStatus,
  classifyAbortReason,
  snapshotFlowAgents,
} from './workflow-engine-service.js'
import { buildWarmCacheSeed } from './warm-cache.js'
import { runLineageChain, lineageTokensSpent } from '../lineage.js'
import { collectRunSessions } from './workflow-clients.js'
import { makePersistentHumanInputResolver, makeCheckpointHook } from './resume-execution.js'
import { checkpointAwaitingWindowMs } from '../repositories/run-checkpoints.repo.js'
import { recordAudit } from '../audit.js'
import { executionRegistry, type ExecutionHandle } from '../execution-registry.js'
import {
  aggregateExecutedNodesUsage,
  recordUsageEvent,
  rollupPrimaryModel,
} from '../usage-events.js'
import {
  listFlows,
  getFlowById,
  createFlow,
  updateFlowFields,
  updateFlowLayout,
  deleteFlow,
  normalizeFlowListItem,
  normalizeFlowDetail,
  type FlowListItemRow,
  type FlowRow,
} from '../repositories/workflows.repo.js'
import { getDirectoryPath } from '../repositories/directories.repo.js'
import { emptyFlowEconomics, getFlowEconomics } from '../repositories/flow-economics.repo.js'
import {
  getRunDeliverables,
  buildRunDeliverables,
  deliverablesCounter,
} from '../repositories/run-deliverables.repo.js'
import {
  getRunNodeSpans,
  getRunStatusAndDuration,
  getRunError,
  persistWorkflowRunRow,
  initAsyncWorkflowRunRow,
  insertNodeSpansBatch,
  stampRunSpansTraceId,
  toNodeSpanStatus,
  listTerminalRunIdsByFlow,
  countActiveRunsByFlow,
  getRunResultSource,
} from '../repositories/runs.repo.js'
import { ok, fail, UUID_RE } from '../lib/http.js'
import { notifyRunFinished } from '../lib/run-notify.js'
import { emitRunEvent } from '../lib/run-events-webhook.js'
import { runQuery } from '@dagents/db'
import {
  tryAcquireRunSlot,
  recordRunFinished,
  runGateStats,
  MAX_CONCURRENT_RUNS,
} from '../lib/run-gate.js'
import { budgetGateRejection } from '../lib/run-budget.js'
import { deleteRunsByIds } from '../retention.js'
import {
  snapshotFlowVersion,
  listFlowVersions,
  restoreFlowVersion,
} from '../repositories/flow-versions.repo.js'
import { reviseFlow } from './flow-generator.js'
import { toResultText } from './runs.js'

export const workflowsRoutes = new Hono()

const log = createLogger({ svc: 'gateway:workflows' })

const createBodySchema = z.object({
  name: displayNameSchema(),
  description: z.string().optional(),
  flowData: z.record(z.string(), z.unknown()).optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
})

const updateBodySchema = z.object({
  name: displayNameSchema().optional(),
  description: z.string().optional(),
  flowData: z.record(z.string(), z.unknown()).optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
  /** flow 级上下文（P2a）：null = 清空。 */
  contextMd: z.string().max(131_072).nullable().optional(),
})

/** 按意见修改的请求体（对结果提意见，2026-12-26）。 */
const reviseBodySchema = z.object({
  feedback: z.string().trim().min(1).max(4000),
  /** 反馈针对的那次运行——它的产出会连同意见一起交给模型；必须是本流程的运行。 */
  basedOnRunId: z.string().uuid().optional(),
  selectedChatModel: z.string().optional(),
})

workflowsRoutes.get('/', async (c) => {
  const status = c.req.query('status')

  let rows: FlowListItemRow[]
  try {
    rows = await listFlows(status)
  } catch (err) {
    log.error('workflow list query failed', { error: String(err) })
    return fail(c, 502, 'workflow list failed')
  }

  return ok(c, {
    flows: rows.map((r) => normalizeFlowListItem(r)),
  })
})

workflowsRoutes.get('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid flow id', { id })
  }

  let row: FlowRow | null
  try {
    row = await getFlowById(id)
  } catch (err) {
    log.error('workflow detail query failed', { id, error: String(err) })
    return fail(c, 502, 'workflow detail failed')
  }
  if (!row) {
    return fail(c, 404, 'flow not found', { id })
  }

  return ok(c, { flow: normalizeFlowDetail(row) })
})

workflowsRoutes.post('/', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const parsed = createBodySchema.safeParse(body)
  if (!parsed.success) {
    return fail(c, 400, 'invalid body', { detail: parsed.error.message })
  }
  const data = parsed.data

  // R4 保存门（2026-10-07）：只拒权限声明非法（allowedDomains/allowedCommands
  // 形状/条目），不跑全量拓扑校验——草稿自由（环可存不可跑）是现状语义，
  // 本门不扩大拒绝面。invalid 由拓扑校验器（console 保存干跑标红）与运行门
  // 双层兜底，改 JSON 绕不过。
  if (data.flowData !== undefined) {
    const permErrors = validatePermissionDeclarations(data.flowData)
    if (permErrors.length > 0) {
      return fail(c, 422, 'flow 权限声明非法', { errors: permErrors })
    }
  }

  let row: FlowRow | null
  try {
    row = await createFlow({
      name: data.name,
      description: data.description ?? null,
      flowDataJson: JSON.stringify(data.flowData ?? { nodes: [], edges: [] }),
      status: data.status ?? 'draft',
    })
  } catch (err) {
    log.error('workflow create failed', { error: String(err) })
    return fail(c, 502, 'workflow create failed')
  }
  if (!row) {
    return fail(c, 502, 'workflow create failed')
  }

  await recordAudit(c, {
    action: 'workflow.create',
    target: { type: 'workflow', id: row.id },
    detail: { name: data.name, status: data.status ?? 'draft' },
  })

  return ok(c, { flow: normalizeFlowDetail(row) })
})

workflowsRoutes.put('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid flow id', { id })
  }

  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const parsed = updateBodySchema.safeParse(body)
  if (!parsed.success) {
    return fail(c, 400, 'invalid body', { detail: parsed.error.message })
  }
  const data = parsed.data

  // R4 保存门（同 POST /：只拒声明非法，不扩大拒绝面）
  if (data.flowData !== undefined) {
    const permErrors = validatePermissionDeclarations(data.flowData)
    if (permErrors.length > 0) {
      return fail(c, 422, 'flow 权限声明非法', { errors: permErrors })
    }
  }

  const hasUpdates =
    data.name !== undefined ||
    data.description !== undefined ||
    data.flowData !== undefined ||
    data.status !== undefined ||
    data.contextMd !== undefined

  if (!hasUpdates) {
    let existing: FlowRow | null
    try {
      existing = await getFlowById(id)
    } catch (err) {
      log.error('workflow detail query failed', { id, error: String(err) })
      return fail(c, 502, 'workflow update failed')
    }
    if (!existing) {
      return fail(c, 404, 'flow not found', { id })
    }
    return ok(c, { flow: normalizeFlowDetail(existing) })
  }

  let row: FlowRow | null
  try {
    // 版本快照（2026-10-04）：结构变更前把**被覆盖的旧结构**存档——保存
    // 前先读当前值（更新本身原子，快照失败不阻塞保存）。
    if (data.flowData !== undefined) {
      const existing = await getFlowById(id).catch(() => null)
      if (existing?.flow_data) {
        await snapshotFlowVersion(
          id,
          existing.name,
          existing.flow_data,
          existing.context_md ?? null,
        )
      }
    }
    row = await updateFlowFields(id, {
      name: data.name,
      description: data.description,
      flowDataJson: data.flowData !== undefined ? JSON.stringify(data.flowData) : undefined,
      status: data.status,
      contextMd: data.contextMd,
    })
  } catch (err) {
    log.error('workflow update failed', { id, error: String(err) })
    return fail(c, 502, 'workflow update failed')
  }
  if (!row) {
    return fail(c, 404, 'flow not found', { id })
  }

  const updateDetail: Record<string, unknown> = {}
  if (data.name !== undefined) updateDetail.name = data.name
  if (data.status !== undefined) updateDetail.status = data.status
  if (data.description !== undefined) updateDetail.description = data.description

  await recordAudit(c, {
    action: 'workflow.update',
    target: { type: 'workflow', id },
    detail: updateDetail,
  })

  return ok(c, { flow: normalizeFlowDetail(row) })
})

// ── 按意见修改（2026-12-26：说需求 → 直接出结果 → 对结果提意见） ──────────

/**
 * POST /:id/revise —— 用户对一次运行的结果提意见，按意见修改**这个流程**
 * （不是另建一个），随后由控制台用同一个输入 + 暖缓存重跑：没改的节点复用
 * 上次结果，只有受意见影响的节点重新执行。
 *
 * 与 PUT 同一套保存纪律：结构变更前先给旧结构存版本快照（画布的版本历史里
 * 可回滚），权限声明门在管线的结构校验里已经过。图没变就如实回 unchanged，
 * 不存空版本。模型失败 / 校验不过 → 流程一字不动。
 */
workflowsRoutes.post('/:id/revise', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) return fail(c, 400, 'invalid flow id', { id })
  const parsed = reviseBodySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return fail(c, 400, 'invalid body', { detail: parsed.error.message })
  }
  const { feedback, basedOnRunId, selectedChatModel } = parsed.data

  let existing: FlowRow | null
  try {
    existing = await getFlowById(id)
  } catch (err) {
    log.error('workflow detail query failed', { id, error: String(err) })
    return fail(c, 502, 'workflow update failed')
  }
  if (!existing) return fail(c, 404, 'flow not found', { id })
  const flowData = existing.flow_data
  if (!flowData || typeof flowData !== 'object' || !Array.isArray((flowData as FlowData).nodes)) {
    return fail(c, 422, '流程结构读不出来——请先到画布里保存一次', { id })
  }

  // 反馈针对的那次运行：产出正文（截断）连同意见一起交给模型，它才知道「结果」是什么
  let resultText: string | null = null
  if (basedOnRunId) {
    const source = await getRunResultSource(basedOnRunId).catch(() => null)
    if (!source) return fail(c, 404, 'run not found', { runId: basedOnRunId })
    if (source.pipeline_id !== id) {
      return fail(c, 422, '这次运行不属于该流程', { runId: basedOnRunId })
    }
    resultText = toResultText(source.output)?.text ?? null
  }

  const result = await reviseFlow({
    flowId: id,
    flowName: existing.name,
    currentFlow: flowData as FlowData,
    feedback,
    resultText,
    selectedChatModel,
  })

  if (result.status === 'failed') {
    if (result.stage === 'validation') {
      return fail(c, 422, result.error, {
        stage: result.stage,
        validationErrors: result.validationErrors,
        engine: result.engineUsed,
        repairRounds: result.repairRounds,
      })
    }
    if (result.stage === 'too_large') return fail(c, 422, result.error, { stage: result.stage })
    return fail(c, 502, `按意见修改失败: ${result.error}`, {
      stage: result.stage,
      engine: result.engineUsed,
    })
  }
  if (result.status === 'unchanged') {
    return ok(c, {
      status: 'unchanged',
      changes: result.changes,
      engine: result.engineUsed,
      repairRounds: result.repairRounds,
      flow: normalizeFlowDetail(existing),
    })
  }

  try {
    await snapshotFlowVersion(id, existing.name, existing.flow_data, existing.context_md ?? null)
    const row = await updateFlowFields(id, { flowDataJson: JSON.stringify(result.flowData) })
    if (!row) return fail(c, 404, 'flow not found', { id })
    await recordAudit(c, {
      action: 'workflow.revise',
      target: { type: 'workflow', id },
      detail: {
        feedback,
        basedOnRunId: basedOnRunId ?? null,
        changes: result.changes,
        changedNodeIds: result.changedNodeIds,
        engine: result.engineUsed,
      },
    })
    return ok(c, {
      status: 'revised',
      flow: normalizeFlowDetail(row),
      changes: result.changes,
      changedNodeIds: result.changedNodeIds,
      warnings: result.warnings,
      engine: result.engineUsed,
      repairRounds: result.repairRounds,
    })
  } catch (err) {
    log.error('workflow revise save failed', { id, error: String(err) })
    return fail(c, 502, 'workflow update failed')
  }
})

/**
 * 布局自动保存（2026-09-06 画布优化）：拖拽停/视口停后 debounce 静默
 * PATCH —— 只 merge `flow_data` 里已有节点的 position 与顶层 viewport，
 * 不触碰节点配置（尊重草稿自由：配置编辑仍走显式保存管线）。
 * 画布刷新不再回退到旧布局。
 */
const layoutBodySchema = z.object({
  positions: z.record(z.string(), z.object({ x: z.number(), y: z.number() })).optional(),
  viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number() }).optional(),
})

workflowsRoutes.put('/:id/layout', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid flow id', { id })
  }
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const parsed = layoutBodySchema.safeParse(body)
  if (!parsed.success) {
    return fail(c, 400, 'invalid body', { detail: parsed.error.message })
  }
  const { positions, viewport } = parsed.data
  if (!positions && !viewport) {
    return fail(c, 400, 'empty layout body')
  }

  let row: FlowRow | null
  try {
    row = await getFlowById(id)
  } catch (err) {
    log.error('workflow layout read failed', { id, error: String(err) })
    return fail(c, 502, 'workflow layout update failed')
  }
  if (!row) {
    return fail(c, 404, 'flow not found', { id })
  }

  // 服务端 merge：只更新已存在节点的坐标（未知 id 静默忽略 —— 客户端
  // 可能拿着删除前的快照），viewport 整体替换；其余字段一字不动。
  let flowData: Record<string, unknown>
  try {
    flowData = (row.flow_data ?? {}) as Record<string, unknown>
  } catch {
    flowData = {}
  }
  let appliedPositions = 0
  if (positions && Array.isArray(flowData.nodes)) {
    flowData.nodes = (flowData.nodes as Array<Record<string, unknown>>).map((n) => {
      const p = n.id != null ? positions[String(n.id)] : undefined
      if (!p) return n
      appliedPositions += 1
      return { ...n, position: { x: Math.round(p.x), y: Math.round(p.y) } }
    })
  }
  if (viewport) {
    flowData.viewport = {
      x: Math.round(viewport.x),
      y: Math.round(viewport.y),
      zoom: viewport.zoom,
    }
  }

  try {
    await updateFlowLayout(id, JSON.stringify(flowData))
  } catch (err) {
    log.error('workflow layout update failed', { id, error: String(err) })
    return fail(c, 502, 'workflow layout update failed')
  }

  // 布局是无语义的视觉调整，不进审计日志（会淹没真正的 workflow.update）。
  return ok(c, { appliedPositions, viewport: viewport ?? null })
})

workflowsRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid flow id', { id })
  }

  let deleted: { id: string; name: string } | null
  try {
    deleted = await deleteFlow(id)
  } catch (err) {
    log.error('workflow delete failed', { id, error: String(err) })
    return fail(c, 502, 'workflow delete failed')
  }
  if (!deleted) {
    return fail(c, 404, 'flow not found', { id })
  }
  const deletedId = deleted.id

  // 级联删除运行记录（2026-12-26）：`?deleteRuns=1` 时把这个流程下已收尾的
  // 运行一并删掉——runs.pipeline_id 没有外键，不删就永远留在运行页里顶着
  // 「已删除的 Flow」。账单 usage_events 不动；在途的运行也留着（收尾后可在
  // 运行页删），响应里如实报留下的条数。级联失败不回滚流程删除（流程已经
  // 没了），记日志并把 runsDeleted 报成 0——用户在运行页还看得到这些行。
  const deleteRuns = c.req.query('deleteRuns') === '1'
  let runsDeleted = 0
  let runsKept = 0
  if (deleteRuns) {
    try {
      runsDeleted = await deleteRunsByIds(await listTerminalRunIdsByFlow(deletedId))
      runsKept = await countActiveRunsByFlow(deletedId)
    } catch (err) {
      log.warn('workflow runs cascade delete failed — flow deleted, runs kept', {
        id: deletedId,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  await recordAudit(c, {
    action: 'workflow.delete',
    target: { type: 'workflow', id: deletedId },
    // 被删流程的名字进审计（2026-12-31 产品经理走查第 2 轮 P3-1）：删除是「最需要知道是哪一个」
    // 的事件，此前详情里只有 runsDeleted / runsKept，目标列只有一个 UUID 前缀。
    detail: {
      name: deleted.name,
      ...(deleteRuns ? { deleteRuns: true, runsDeleted, runsKept } : {}),
    },
  })

  return ok(c, {
    deleted: true,
    id: deletedId,
    ...(deleteRuns ? { runsDeleted, runsKept } : {}),
  })
})

const runBodySchema = z.object({
  input: z.unknown().optional(),
  chatId: z.string().optional(),
  state: z.record(z.string(), z.unknown()).optional(),
  /** 项目目录 —— CLI 兜底执行的工作目录（画布运行必选语境）。 */
  directoryId: z.string().uuid().optional(),
  /** run 级 token 预算（2026-10-04）：累计用量越线即停，终态 budget_exceeded。 */
  tokenBudget: z.number().int().positive().max(100_000_000).optional(),
  /**
   * 暖缓存重跑（2026-10-07 R2，design-recover §3.7(a)）：被重跑的 run id
   * ——console「暖缓存重跑」入口传当前 runId（谱系书写 + 沿链 (nodeId,
   * inputHash) 种子匹配）；「全新重跑」不传（缺省 = 零缓存零谱系）。
   */
  warmFromRunId: z.string().uuid().optional(),
})

const MAX_RUN_ID_LEN = 128

/**
 * POST /:id/run — Execute a workflow using the internal @dagents/workflow engine.
 *
 * Reads the flow_data from the flows table, builds a NodeRegistry with all
 * available nodes, creates a DagExecutor, and runs the workflow.
 *
 * Returns { success: true, data: { output, executedNodes, state } } on success
 * or { success: false, error: '...' } on failure.
 */
workflowsRoutes.post('/:id/run', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid flow id', { id })
  }

  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const parsed = runBodySchema.safeParse(body)
  if (!parsed.success) {
    return fail(c, 400, 'invalid body', { detail: parsed.error.message })
  }
  const data = parsed.data

  let row: FlowRow | null
  try {
    row = await getFlowById(id)
  } catch (err) {
    log.error('workflow detail query failed', { id, error: String(err) })
    return fail(c, 502, 'workflow execution failed')
  }
  if (!row) {
    return fail(c, 404, 'flow not found', { id })
  }

  const flowData = row.flow_data as FlowData
  if (!flowData || !Array.isArray(flowData.nodes) || !Array.isArray(flowData.edges)) {
    return fail(c, 400, 'invalid flow data', { id })
  }

  // 触发来源（2026-11 后台工作流）：调度 / Webhook 经进程内请求携带内部口令
  // （lib/run-triggers.ts）时记为对应来源；外部请求一律按手动运行 canvas。
  const triggerSource = trustedRunSource(c.req) ?? 'canvas'

  // R4 运行门（2026-10-07）：① 声明非法 → 422（invalid = deny-all 的提前
  // 失败；节点层守卫是最终不变量，这里把「跑到才炸」提前到提交时）；
  // ② enforce 策略下存在未声明 allowedDomains 的 http 节点 → 400（缺席即拒
  // 的提前失败）；warn 过渡期放行 + 计数（NFR-6 不静默，翻转时点的观测锚点）。
  // resume / answer / chat @flow 路径不加重复 preflight——节点层守卫天然覆盖
  // 全部执行路径（含子流程递归装配）。
  const permErrors = validatePermissionDeclarations(flowData)
  if (permErrors.length > 0) {
    return fail(c, 422, 'flow 权限声明非法', { errors: permErrors })
  }
  const flowPermissions = extractFlowPermissions(flowData)
  if (flowPermissions.undeclaredHttp.length > 0) {
    if (httpDomainPolicy() === 'enforce') {
      return fail(c, 400, '存在未声明 allowedDomains 的 HTTP 节点（网关已启用 enforce 策略）', {
        nodes: flowPermissions.undeclaredHttp,
        hint: '在画布节点配置「域名清单」声明，格式 ["api.github.com"]',
      })
    }
    permissionUndeclaredHttpRunsTotal.inc()
  }
  // 运行前拓扑预检（2026-11 协作收敛）：只拦**执行必然失败**的结构错误——
  // 环 / 悬空边 / 节点类型缺失或未知（isExecutionFatalError）。此前这类 flow
  // 要进执行器才以「零 span 失败」收场；现在提前到提交时，错误带节点/边定位，
  // 与保存面同一校验器。编辑约定类诊断（空流程 / 缺 start / 多个 start）
  // 不拦——引擎从入度 0 的源节点起跑、空流程确定性空跑，都是既有契约
  // （e2e ED-01b / WF-01），保存面照常标红提示。定时 / Webhook 触发的无人
  // 值守运行同样经此门。
  const topology = validateFlowTopology(flowData)
  const fatalErrors = topology.ok ? [] : topology.errors.filter(isExecutionFatalError)
  if (fatalErrors.length > 0) {
    return fail(c, 422, '工作流结构无法执行——请先在画布修正（成环 / 悬空连线 / 未知节点类型）', {
      errors: fatalErrors.map((e) => ({
        code: e.code,
        message: e.message,
        ...(e.node ? { node: e.node } : {}),
        ...(e.edge ? { edge: e.edge } : {}),
      })),
    })
  }
  // 全局花费刹车（2026-12-26）：日 / 月上限花到了就不再起新的运行——手动、
  // 续跑、定时、Webhook 走到这里的都一样；在途的运行不杀。放在审计之前：
  // 没起跑的 run 不该留下 workflow.run 的审计行。响应 402 + code 供调用方分流。
  const budgetRejection = await budgetGateRejection(c)
  if (budgetRejection) return budgetRejection

  // 审计（只记闭合集非空的 run，低频不淹审计日志）：声明了命令/域名清单的
  // run 是权限敏感操作，留档「谁在何时以什么声明面跑了哪个 flow」。
  if (flowPermissions.commandNodes.length > 0 || flowPermissions.domainNodes.length > 0) {
    await recordAudit(c, {
      action: 'workflow.run',
      target: { type: 'workflow', id },
      detail: {
        permissions: {
          commandNodes: flowPermissions.commandNodes.map((n) => ({
            node: n.nodeId,
            commands: n.commands,
          })),
          domainNodes: flowPermissions.domainNodes.map((n) => ({
            node: n.nodeId,
            domains: n.domains,
          })),
          undeclaredHttp: flowPermissions.undeclaredHttp.length,
        },
      },
    })
  }

  // x-run-id 必须是 UUID：runs.id 是 UUID 列，任何非 UUID 值都会让 INSERT
  // 静默失败（被 catch 吞成 warn）——运行历史/取消级联/chat 关联全部失效
  // 且调用方不知情（2026-09-17 评审修复）。
  const rawRunId = c.req.header('x-run-id')?.trim()
  const runId = rawRunId && UUID_RE.test(rawRunId) ? rawRunId : randomUUID()
  if (rawRunId && !UUID_RE.test(rawRunId)) {
    log.warn('ignoring non-UUID x-run-id header (runs.id is a uuid column)', { id, rawRunId })
  }
  const chatId = data.chatId ?? randomUUID()
  const startInput = typeof data.input === 'string' ? data.input : ''

  // run 并发闸（稳定性专项 2026-10-04）：达上限诚实 429——排队的 run 在
  // 「已启动却永远 running」的视角下是谎言；拒绝 + 提示取消闲置运行才是
  // 诚实背压。release 在 runAndPersist 的 finally 收口（与 unregister 同点）。
  const releaseRunSlot = tryAcquireRunSlot()
  if (!releaseRunSlot) {
    return fail(c, 429, `并发运行已达上限（${MAX_CONCURRENT_RUNS()}）——请取消闲置运行或稍后重试`, {
      active: runGateStats().active,
    })
  }

  // 解析项目目录 → CLI 工作目录（directoryId 缺省/查不到时 CLI 用网关进程 cwd）
  let runCwd: string | undefined
  if (data.directoryId) {
    try {
      const path = await getDirectoryPath(data.directoryId)
      if (path) runCwd = path
      else
        log.warn('run directory not found — CLI falls back to gateway cwd', {
          id,
          directoryId: data.directoryId,
        })
    } catch (err) {
      log.warn('run directory lookup failed — CLI falls back to gateway cwd', {
        id,
        error: String(err),
      })
    }
  }

  const startedAt = new Date()
  // persona 冻结快照（R8 §3.6(b)，AC-R8-2）：run 创建期读一次 agents 行——
  // run 执行中改人格不再影响本 run；终态行落 runs.frozen_agents（含会话
  // 映射，跨进程 resume 重挂用）。读取失败回落实时 fetcher（行为不变）。
  const frozenAgents = await snapshotFlowAgents(flowData)
  // 引擎装配单一来源（与 chat 流式 / @flow 路径共用；此前三处复制漂移）
  const { executor, spanWriter, live, journal, nodeLabelById, nodeTypeById, baseOptions } =
    assembleWorkflowEngine({
      flowData,
      runId,
      flowId: id,
      cwd: runCwd,
      logger: log,
      flowContextMd: row.context_md ?? null,
      ...(frozenAgents ? { frozenAgents } : {}),
    })
  // Non-interactive run: HumanInput answers may be pre-supplied via the
  // request's state.humanInputs map (keyed by prompt); a missing answer
  // suspends the run (awaiting_input) until answered on the canvas.
  const humanInputsRaw = (data.state ?? {}).humanInputs
  const humanInputs: Record<string, string> =
    typeof humanInputsRaw === 'object' && humanInputsRaw !== null && !Array.isArray(humanInputsRaw)
      ? (humanInputsRaw as Record<string, string>)
      : {}
  // 持久 HumanInput（P2）：预供答案命中即答；无则挂起（awaiting）而非失败
  const humanInputResolver = makePersistentHumanInputResolver(humanInputs)
  // 断点续跑：波次/迭代粒度快照（失败后可从断点续跑）
  const checkpointHook = makeCheckpointHook({ checkpointRunId: runId, flowId: id, flowData })

  // 暖缓存种子（2026-10-07 R2，§3.7(d)）：「暖缓存重跑」携带 warmFromRunId
  // ——沿谱系链 (nodeId, inputHash) 匹配导入前驱输出为种子，未受影响子图
  // 零调用命中；全 miss / 链断返回 null（全量执行，不报错——R2.6 诚实
  // miss）。「全新重跑」不传（缺省）——零缓存零谱系。
  let warmResumeOptions: Awaited<ReturnType<typeof buildWarmCacheSeed>> = null
  if (data.warmFromRunId) {
    warmResumeOptions = await buildWarmCacheSeed({
      warmFromRunId: data.warmFromRunId,
      flowData,
      startInput: data.input,
      chatId,
    }).catch((err: unknown) => {
      log.warn('warm cache seed build failed — running cold', {
        id,
        warmFromRunId: data.warmFromRunId,
        error: err instanceof Error ? err.message : String(err),
      })
      return null
    })
  }

  // 闭包（runAndPersist）内赋值、闭包外（同步响应）读取：
  // `!` 明确赋值断言 + runStatus 用 string（TS 无法跨闭包收窄）
  type RunResultAwaiting = { nodeId: string; prompt: string; inputType: string; options: unknown[] }
  type RunResultShape = Omit<ExecutionResult, 'awaiting'> & { awaiting?: RunResultAwaiting }
  let result!: RunResultShape
  let finishedAt = new Date()
  let durationMs = 0
  let runStatus: string = 'running'
  // R3（§3.3）：终态中止来源随 runs 行/runEnd 帧/同步响应透出（闭包外可读）。
  let runStopReason: string | undefined
  // Cancellation handle (spec D4): workflow runs register by runId —
  // POST /workflows/runs/:runId/cancel aborts the engine signal.
  const abort = new AbortController()
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const execHandle: ExecutionHandle = {
    runId,
    kind: 'workflow-run',
    startedAt: startedAt.getTime(),
    abort: (reason?: string) => abort.abort(new Error(reason ?? 'cancelled by caller')),
    // 运行中插话（2026-09-08 可操作终端）：abort 的姊妹控制动词 —— 经
    // workflow-clients 的汇点表路由到目标节点的活 CLI 会话。
    sendToNode: (nodeId: string, text: string, ordinal?: number) =>
      sendToRunNode(runId, nodeId, text, ordinal),
    done,
  }
  executionRegistry.register(execHandle)
  // 运行页实时刷新：起跑即发一帧 run-updated（非终态，不触发完成通知）。
  notifyRunStarted({ runId, flowId: id })

  /** 执行 + 全部落库（runs 终态行 / usage / 批量 spans / Langfuse）。
   *  同步路径 await 它；异步路径（?async=1）void 它 —— 客户端靠轮询
   *  node-spans + runStatus 获得终态，不再受代理层超时影响。 */
  const runAndPersist = async (): Promise<void> => {
    try {
      result = await executor.execute(flowData, data.input, {
        ...baseOptions,
        chatId,
        runId,
        state: data.state ?? {},
        isLastNode: true,
        startInput,
        signal: abort.signal,
        humanInputResolver,
        onCheckpoint: checkpointHook,
        ...(data.tokenBudget != null ? { tokenBudget: data.tokenBudget } : {}),
        // 暖缓存种子（R2 §3.7(d)）：命中子图以 cached 终态短路（引擎种子
        // 跳过机制 + cached 钩子回放，地基 §3.1(c)2）。
        ...(warmResumeOptions ? { resume: warmResumeOptions } : {}),
      })
    } catch (err) {
      log.error('workflow execution failed', { id, error: String(err) })
      // 异常也置 failed 终态 —— 否则异步轮询方会永远看到 running
      result = {
        status: 'failed',
        finalOutput: null,
        executedNodes: [],
        state: {},
        error: String(err),
      }
    } finally {
      resolveDone()
      executionRegistry.unregister(execHandle)
      releaseRunSlot()
      // 终态计数（与 run-gate 的 started 计数成对——成功率的分子分母同源）。
      // 挂在 finally：后续落库步骤再抛错也不会丢这一笔。
      // 2026-10-07 R3：经 toRunStatus 单源（cancelled→stopped 写新，指标
      // 标签自动带新词——recordRunFinished 的 status 字符串透传）。
      recordRunFinished(
        result.status === 'awaiting' ? 'awaiting_input' : toRunStatus(result.status).status,
      )
      // journal 收口（R7）：flush delta 微批（write-behind 尾部落库）。
      journal.close()
    }
    // 节点终态先于 run 终态落库（span-writer.flush 的契约）：通知点开的人
    // 看到的 spans 必须与 runs 行同一刻——否则出错节点还亮着「运行中」
    await spanWriter.flush()
    // 持久挂起（P2 §6.3）：不判失败 —— checkpoint awaiting + runs awaiting_input
    if (result.status === 'awaiting' && result.awaiting) {
      // 经钩子串行链写 awaiting —— 直连 upsert 会被在途波次快照后发覆盖。
      // 应答窗用持久轨专属缺省 24h（checkpointAwaitingWindowMs）——人工验收
      // 要给人充分时间；过短会进死胡同（answer 409 + resume 拒绝 awaiting 态）。
      const deadlineAt = new Date(Date.now() + checkpointAwaitingWindowMs()).toISOString()
      checkpointHook.suspend({ ...result.awaiting, deadlineAt })
      runStatus = 'awaiting_input'
      // 运行页即时翻「待输入」（终态完成通知不走这条：awaiting 不算完成）
      notifyRunUpdated({ runId, flowId: id, status: 'awaiting_input' })
    }

    // 终态 checkpoint 收敛（经钩子串行链：快照 failedAt 与 status 合并一次写，
    // 杜绝迟到波次快照覆盖终态字段的竞态）
    if (result.status !== 'awaiting') {
      checkpointHook.terminalize(
        result.status === 'success' ? 'terminal' : 'resumable',
        result.status !== 'success' && result.error
          ? {
              nodeId: result.executedNodes.find((n) => n.status === 'failed')?.nodeId ?? '',
              error: result.error,
            }
          : undefined,
      )
    }

    finishedAt = new Date()
    durationMs = Math.round(finishedAt.getTime() - startedAt.getTime())
    // 引擎状态 → runs 行（2026-10-07 R3 §3.3：单源映射 + superseded 归属；
    // cancelled→stopped 写新，存量 cancelled 行读侧双读——NFR-1）。
    const { status: mapped, stopReason } = toRunStatus(result.status, {
      superseded: classifyAbortReason(abort.signal) === 'superseded',
    })
    runStatus = result.status === 'awaiting' ? 'awaiting_input' : mapped
    runStopReason = stopReason
    // 运行实时终端：settle 即上报终态帧（SSE 观看者收 runEnd 后关流）；
    // stopReason 随帧（客户端过滤 superseded 通知，R3.5）。
    live.finish(runStatus, stopReason)
    // run 完成通知（R9b）：单点发射 + 进程内幂等 claim + superseded 抑制
    // （chat @flow 路径走既有 chat:done，不在此接——避免双通知）。
    notifyRunFinished({ runId, flowId: id, status: runStatus, stopReason })

    // AD-3（方案 D b 路径）：run 级用量聚合 —— sum 各节点 tokens，cost 只在
    // 所有 token 节点都有价格时成立（引擎目前 cost 恒 null → priced=false，
    // 「未计价 token」在账单页单列）。三个终态（completed/failed/cancelled）
    // 都入账；没有 token 的 run 由 recordUsageEvent 自行跳过。
    const usageRollup = aggregateExecutedNodesUsage(result.executedNodes)

    try {
      // Persist a single `runs` row so the run id is authoritative in the DB
      // (scheduler proxy paths resolve a run id → spans from this table too).
      // `cost` 消灭死列：写入聚合成本。列是 NOT NULL，无价格时写 0 ——
      // 「未计价」的诚实标记在 usage_events.priced，runs.cost 只是去规格化
      // 汇总（账单页只读 usage_events）。
      await persistWorkflowRunRow({
        runId,
        flowId: id,
        status: runStatus,
        // runs.input 形状（R3.4）：带预算的 run 把 tokenBudget 并进 input
        // 载荷（{input, tokenBudget}）——resume 缺省沿用前驱预算的读取面
        // （extractInput*/originalTokenBudget 对 .input 的读取不受影响）。
        inputJson:
          data.tokenBudget != null
            ? JSON.stringify({ input: data.input ?? null, tokenBudget: data.tokenBudget })
            : JSON.stringify(data.input ?? null),
        outputJson: JSON.stringify(result.finalOutput ?? null),
        startedAt,
        finishedAt,
        durationMs,
        cost: usageRollup.cost ?? 0,
        chatId: chatId || null,
        directoryId: data.directoryId ?? null,
        // 2026-10-07 R10：触发来源实写（此前读面按 chat_id 派生——迁移后
        // source 列成为真相源，读面派生退位为 COALESCE 兜底）。
        source: triggerSource,
        // 2026-10-07 R3（§3.3(c)）：stop_reason 落库（stopped: user/superseded）。
        stopReason: stopReason ?? null,
        // 2026-10-07 R2（§3.7(a)）：暖缓存重跑写谱系指向被重跑 run——
        // 谱系列从 resume 专用升格为暖缓存第一等公民；「全新重跑」不写。
        resumedFromRunId: warmResumeOptions?.seedSource?.fromRunId ?? null,
        // 2026-10-07 R8（§3.6(b)）：persona 冻结快照 + 会话映射（chat 收尾
        // 采集的 deriveSessionId → 后端真实会话 id，跨进程 resume 重挂查表）。
        frozenAgentsJson: frozenAgents
          ? JSON.stringify({ ...frozenAgents, sessions: collectRunSessions(runId) })
          : null,
        // 2026-10-07 R8（§3.6(c)）：run 级模型快照 { [nodeId]: resolvedModel }。
        modelsJson: (() => {
          const modelsMap: Record<string, string> = {}
          for (const en of result.executedNodes) {
            if (en.resolvedModel) modelsMap[en.nodeId] = en.resolvedModel
          }
          return Object.keys(modelsMap).length > 0 ? JSON.stringify(modelsMap) : null
        })(),
      })
    } catch (err) {
      log.warn('persist runs row failed, spans still written below', {
        id,
        runId,
        error: String(err),
      })
    }

    // 账单真相源（AD-3）：workflow run 终态各写一条 usage_events。
    // model（R8 §3.6(c)）：rollup 主模型（用量最大节点的 resolvedModel）——
    // 账单页每节点实际模型可查（AC-R8-4；此前 workflow 路径恒空）。
    await recordUsageEvent({
      source: 'workflow_run',
      runId,
      flowId: id,
      usage: usageRollup.usage,
      cost: usageRollup.cost,
      model: rollupPrimaryModel(result.executedNodes),
    })

    // Persist one run_node_spans row per executed node so the canvas /
    // inspector can paint node status + read duration. Nodes the executor never
    // reached (e.g. early-return / skipped branch) are not written — the canvas
    // leaves them `idle`.
    try {
      const spanRows: Parameters<typeof insertNodeSpansBatch>[0] = []
      for (const en of result.executedNodes) {
        // 增量路径已实时写过（画布进度轮询的数据源），只补子流程节点等遗漏项
        if (spanWriter.writtenNodes.has(en.nodeId)) continue
        const started = en.startedAt ? new Date(en.startedAt) : startedAt
        const finished = en.endedAt ? new Date(en.endedAt) : finishedAt
        const durMs = Math.max(0, finished.getTime() - started.getTime())
        const status: NodeSpanStatus =
          en.status === 'success'
            ? 'done'
            : en.status === 'failed'
              ? 'failed'
              : en.status === 'rejected'
                ? 'rejected'
                : en.status === 'cached'
                  ? 'cached'
                  : en.status === 'running'
                    ? 'running'
                    : en.status === 'cancelled'
                      ? 'paused'
                      : 'unknown'
        spanRows.push({
          run_id: runId,
          flow_id: id,
          node_id: en.nodeId,
          node_label: nodeLabelById.get(en.nodeId) ?? null,
          node_type: nodeTypeById.get(en.nodeId) ?? null,
          status,
          started_at: started,
          finished_at: finished,
          duration_ms: durMs,
          tokens: en.tokens ? JSON.stringify(en.tokens) : null,
          cost: en.cost ?? null,
          error: en.error ?? null,
          input: Object.keys(en.input ?? {}).length > 0 ? JSON.stringify(en.input) : null,
          output: Object.keys(en.output ?? {}).length > 0 ? JSON.stringify(en.output) : null,
        })
      }
      await insertNodeSpansBatch(spanRows)
    } catch (err) {
      log.warn('persist run_node_spans failed', { id, runId, error: String(err) })
    }

    // Export the run's node trace to Langfuse (v2 ingestion API — see
    // @dagents/shared/langfuse). Off unless LANGFUSE_* env keys are set; a
    // failed export never fails the run. On success the trace id (== runId)
    // is stamped onto the spans for end-to-end correlation.
    if (isLangfuseConfigured()) {
      const langfuse = await exportRunTraceToLangfuse({
        runId,
        flowId: id,
        flowName: row.name,
        chatId,
        // Langfuse 导出器的 status 是四词联合（观测侧历史形状）：R3 新词
        // 就近归一（stopped→cancelled；awaiting_input→running；有产出的
        // 非纯成功→failed——Langfuse 只是观测投影，终态真相在 runs 行）。
        status: (runStatus === 'stopped'
          ? 'cancelled'
          : runStatus === 'awaiting_input'
            ? 'running'
            : runStatus === 'completed'
              ? 'completed'
              : 'failed') as 'running' | 'completed' | 'failed' | 'cancelled',
        startedAt: startedAt.toISOString(),
        finishedAt: finishedAt.toISOString(),
        input: data.input ?? null,
        output: result.finalOutput ?? null,
        nodes: result.executedNodes,
      })
      if (langfuse.exported && langfuse.traceId) {
        try {
          await stampRunSpansTraceId(langfuse.traceId, runId)
        } catch (err) {
          log.warn('stamp trace_id on spans failed', { id, runId, error: String(err) })
        }
      } else if (langfuse.error) {
        log.warn('langfuse export failed', { id, runId, error: langfuse.error })
      }
    }

    // 站外事件（案例盈利轮 R3「值守」）：落库**之后**发——载荷从库里读终值
    // （状态 / 成本 / 错误）。挂起也算事件：无人应答的交付会一直停在这里。
    emitRunEvent(runId, runStatus === 'awaiting_input' ? 'run.awaiting_input' : 'run.finished')
  } // ← runAndPersist 闭包结束

  // ── 异步模式：立即返回，后台执行（画布/长流程用） ──
  if (c.req.query('async') === '1') {
    // 先落一行 running（轮询终态判断依据 + 运行历史即时可见）；
    // 结束时 runAndPersist 里的 ON CONFLICT 会更新为终态。
    try {
      await initAsyncWorkflowRunRow({
        runId,
        flowId: id,
        // 与终态行同口径（R3.4）：带预算的 run 把 tokenBudget 并进 input 载荷。
        inputJson:
          data.tokenBudget != null
            ? JSON.stringify({ input: data.input ?? null, tokenBudget: data.tokenBudget })
            : JSON.stringify(data.input ?? null),
        startedAt,
        directoryId: data.directoryId ?? null,
        source: triggerSource,
      })
    } catch (err) {
      log.warn('async runs row init failed', { id, runId, error: String(err) })
    }
    void runAndPersist().catch((err) => {
      log.error('async run crashed', { id, runId, error: String(err) })
    })
    c.header('x-run-id', runId)
    return ok(c, { runId, async: true })
  }

  await runAndPersist()

  c.header('x-run-id', runId)

  // 终态产出清单（R6 渐进产物，2026-10-07）：全部终态分支交付已完成节点
  // 清单（含挂起分支——HumanInput 中断也交付已完成部分；R6 需求 3）。
  // 引擎视角投影（success 过滤、无 flow 语境 → subflowName 恒 null）；
  // 读面（node-spans 投影）与 runs.output 语义均不变（§①-5 / §⑤-6）。
  const deliverables = buildRunDeliverables(result.executedNodes, nodeLabelById, nodeTypeById)
  deliverablesCounter.inc(deliverables.length, { source: 'response' })

  if (runStatus === 'awaiting_input' && result.awaiting) {
    // 持久挂起（P2）：非失败 —— 返回挂起载荷（应答端点回流续跑）
    return ok(c, {
      status: 'awaiting_input',
      awaiting: result.awaiting,
      executedNodes: result.executedNodes,
      deliverables,
    })
  }
  if (runStatus === 'completed') {
    return ok(c, {
      output: result.finalOutput,
      executedNodes: result.executedNodes,
      state: result.state,
      deliverables,
    })
  }
  // partial_success（2026-10-04 失败分支隔离）：有产出的非纯成功——
  // 200 + 显式 status，调用方据 status 提示「部分分支失败」，产出照常可用。
  if (runStatus === 'partial_success') {
    return ok(c, {
      output: result.finalOutput,
      executedNodes: result.executedNodes,
      state: result.state,
      status: 'partial_success',
      deliverables,
    })
  }
  // budget_exceeded（2026-10-04 token 预算停机）：主动停机非缺陷——
  // 200 + status + 原因（产出截至停机点），不伪装成 500。
  if (runStatus === 'budget_exceeded') {
    return ok(c, {
      output: result.finalOutput,
      executedNodes: result.executedNodes,
      state: result.state,
      status: 'budget_exceeded',
      error: result.error,
      deliverables,
    })
  }
  if (runStatus === 'stopped') {
    // 用户/替代中止是独立终态（2026-10-07 R3 写新：cancelled→stopped +
    // stop_reason）——不是 500 型失败；存量 cancelled 行读侧双读（NFR-1）。
    return ok(c, {
      output: null,
      executedNodes: result.executedNodes,
      state: result.state,
      status: 'stopped',
      stopReason: runStopReason,
      deliverables,
    })
  }
  return fail(c, 500, result.error ?? 'workflow execution failed', {
    executedNodes: result.executedNodes,
    state: result.state,
    deliverables,
  })
})

/**
 * GET /runs/:runId/node-spans — Gateway-owned read path for a run's node trace.
 *
 * The scheduler proxy (M6.4) is authoritative only for fan-out runs that the
 * scheduler produced. For single-run workflows executed directly through the
 * gateway (`POST /:id/run`), we write `run_node_spans` from the executor's
 * executedNodes. This route surfaces them with the same envelope shape the
 * console's node-spans module consumes, so the browser can render node status
 * / duration / labels for gateway-run flows too.
 *
 * 404 for an unknown runId → empty spans (the console degrades to `idle` for
 * every node).
 */

/** node-spans 列表的 input 截头上限（架构优化轮三，2026-09-20）：该端点被
 *  画布旁观 700ms 轮询，input（回显的提示词/原始数据，实测占载荷 38%）
 *  只服务「展开输入折叠」这一个低频动作 —— 超限仅回传前段 + 截断标记，
 *  完整内容以各节点的运行产出为准。output（流式正文/实时 tail）不截。 */
const NODE_SPANS_INPUT_HEAD = 8 * 1024

function truncateSpanInput(value: unknown, limit = NODE_SPANS_INPUT_HEAD): unknown {
  if (value == null) return null
  const text = JSON.stringify(value)
  if (text.length <= limit) return value
  return {
    truncationNotice: `输入体积约 ${Math.round(text.length / 1024)}KB，超出列表携带上限（${limit / 1024}KB）—— 以下仅保留前段。`,
    head: text.slice(0, limit),
  }
}

/**
 * GET /:id/versions —— 版本快照列表（2026-10-04 版本化回滚）。
 * 每次结构保存自动存档被覆盖的旧结构，最近 20 版。
 */
workflowsRoutes.get('/:id/versions', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) return fail(c, 400, 'invalid flow id', { id })
  try {
    const versions = await listFlowVersions(id)
    return ok(c, { versions })
  } catch (err) {
    log.error('flow versions query failed', { id, error: String(err) })
    return fail(c, 502, 'flow versions query failed')
  }
})

/**
 * POST /:id/versions/:versionId/restore —— 回滚到指定版本（2026-10-04）。
 * 回滚前先把当前结构存档（回滚本身可撤销）。
 */
workflowsRoutes.post('/:id/versions/:versionId/restore', async (c) => {
  const id = c.req.param('id')
  const versionId = c.req.param('versionId')
  if (!UUID_RE.test(id) || !UUID_RE.test(versionId)) {
    return fail(c, 400, 'invalid ids', { id, versionId })
  }
  try {
    const restored = await restoreFlowVersion(versionId)
    if (!restored || restored.flowId !== id) {
      return fail(c, 404, 'version not found for this flow', { id, versionId })
    }
    await recordAudit(c, {
      action: 'flow.version_restore',
      target: { type: 'workflow', id },
      detail: { versionId },
    })
    return ok(c, { restored: true, flowId: id, restoredFrom: versionId })
  } catch (err) {
    log.error('flow version restore failed', { id, versionId, error: String(err) })
    return fail(c, 502, 'flow version restore failed')
  }
})

/**
 * GET /:id/analytics —— 节点类型画像 + run 趋势（2026-10-04 用量分析）。
 * 数据全部来自既有 run_node_spans / runs（只读聚合，零新表）：
 *  - nodeTypes：每类节点的执行次数 / 失败率 / 平均与 P95 耗时 / token 总量
 *  - runs：最近 30 次运行的状态 / 耗时 / 成本 趋势
 *  - economics：案例账本（案例盈利轮 R5）——成品率 / 总花销 / 单位成品成本 / 浪费，
 *    口径单源 flow-economics.repo（与卡片面的 POST /runs/summary 同一段 SQL）
 */
workflowsRoutes.get('/:id/analytics', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) return fail(c, 400, 'invalid flow id', { id })
  try {
    const { records: typeRows } = await runQuery<{
      node_type: string | null
      executions: string
      failures: string
      avg_ms: string | null
      p95_ms: string | null
      tokens: string | null
    }>(
      `SELECT s.node_type,
              count(*) AS executions,
              count(*) FILTER (WHERE s.status = 'failed') AS failures,
              round(avg(s.duration_ms)) AS avg_ms,
              round(percentile_cont(0.95) WITHIN GROUP (ORDER BY s.duration_ms)) AS p95_ms,
              sum(COALESCE((s.tokens->>'total_tokens')::bigint, 0)) AS tokens
         FROM run_node_spans s
        WHERE s.flow_id = $1
        GROUP BY s.node_type
        ORDER BY tokens DESC NULLS LAST`,
      [id],
    )
    const { records: runRows } = await runQuery<{
      id: string
      status: string
      duration_ms: number | null
      cost: string | null
      started_at: string
    }>(
      `SELECT id, status, duration_ms, cost, started_at
         FROM runs
        WHERE pipeline_id = $1
        ORDER BY started_at DESC
        LIMIT 30`,
      [id],
    )
    const economics = (await getFlowEconomics([id])).get(id) ?? emptyFlowEconomics()
    return ok(c, {
      economics,
      nodeTypes: typeRows.map((r) => ({
        nodeType: r.node_type ?? 'unknown',
        executions: Number(r.executions),
        failures: Number(r.failures),
        avgMs: r.avg_ms == null ? null : Number(r.avg_ms),
        p95Ms: r.p95_ms == null ? null : Number(r.p95_ms),
        tokens: r.tokens == null ? 0 : Number(r.tokens),
      })),
      runs: runRows
        .map((r) => ({
          id: r.id,
          status: r.status,
          durationMs: r.duration_ms,
          cost: r.cost == null ? 0 : Number(r.cost),
          startedAt: r.started_at,
        }))
        .reverse(),
    })
  } catch (err) {
    log.error('flow analytics query failed', { id, error: String(err) })
    return fail(c, 502, 'flow analytics query failed')
  }
})

workflowsRoutes.get('/runs/:runId/node-spans', async (c) => {
  const runId = c.req.param('runId')
  if (runId.length > MAX_RUN_ID_LEN) {
    return fail(c, 400, 'invalid run id', { runId })
  }

  let rows: Awaited<ReturnType<typeof getRunNodeSpans>> = []
  let runStatus: string | null = null
  let runDurationMs: number | null = null
  let runDirectoryId: string | null = null
  let runSource: string | null = null
  // stop_reason（2026-10-07 R3，§3.5(c)）：console 判「已中断（可恢复）」vs
  // 「已停止」的中止来源（interrupted/user/superseded…）。
  let runStopReason: string | null = null
  // 谱系继承累计 token（R2.3 双口径，2026-10-08 修复）：resume/暖缓存 run
  // （有谱系锚）沿链 SUM 前驱 usage_events——结果面板「谱系继承 M · 本次
  // 新增 N」的继承侧数据源；根运行为 null（无双口径）。
  let lineageTokens: number | null = null
  try {
    rows = await getRunNodeSpans(runId)
  } catch (err) {
    log.error('node-spans query failed', { runId, error: String(err) })
    return fail(c, 502, 'node-spans query failed')
  }
  // 附带 runs 行的状态/耗时 —— 画布旁观（canvas?run=）据此判断终态。
  // 没有 runs 行（老数据 / 尚未落库）时为 null，旁观端回退到启发式判断。
  // directoryId（2026-09-19 P0）：旁观端「在项目目录打开终端」的目录锚。
  // source（2026-10-07 R10）：结果面板「⚡ 试运行」常驻标记条数据源。
  try {
    const runRow = await getRunStatusAndDuration(runId)
    runStatus = runRow?.status ?? null
    runDurationMs = runRow?.duration_ms ?? null
    runDirectoryId = runRow?.directory_id ?? null
    runSource = runRow?.source ?? null
    runStopReason = runRow?.stop_reason ?? null
    if (runRow?.resumed_from_run_id) {
      const chain = await runLineageChain(runId).catch(() => [] as string[])
      // 链自根向后代（自身在末位）——前驱 = 去掉末位自身。
      lineageTokens = await lineageTokensSpent(chain.slice(0, -1)).catch(() => 0)
    }
  } catch {
    // runs 查询失败不影响 spans 返回
  }

  const spans = rows.map((r) => {
    const startedAt =
      r.started_at instanceof Date
        ? r.started_at.toISOString()
        : r.started_at != null
          ? new Date(r.started_at).toISOString()
          : null
    const finishedAt =
      r.finished_at instanceof Date
        ? r.finished_at.toISOString()
        : r.finished_at != null
          ? new Date(r.finished_at).toISOString()
          : null
    const cost = r.cost == null ? null : Number(r.cost)
    return {
      nodeId: r.node_id,
      nodeLabel: r.node_label,
      nodeType: r.node_type,
      // per-node 实例序号（R8 §1.3）：stdin 行 `nodeId[ordinal]` 与插话寻址
      // 的标注数据源（迭代 body 第 n 次执行 = n；非迭代恒 0）。
      ordinal: r.ordinal ?? 0,
      status: toNodeSpanStatus(r.status),
      startedAt,
      finishedAt,
      durationMs: r.duration_ms,
      tokens: r.tokens ?? null,
      cost: Number.isFinite(cost) ? cost : null,
      error: r.error,
      traceId: r.trace_id,
      input: truncateSpanInput(r.input),
      output: r.output ?? null,
    }
  })

  // 附带插话能力位（2026-09-08 可操作终端）：该 run 当前是否有活着的 CLI
  // 会话汇点 —— console 据此渲染 stdin 行的禁用态（HTTP provider 运行 /
  // 无活会话 → 不可插话，如实禁用不假装）。
  const inputSupported = runHasLiveSinks(runId)

  // run 级失败原因（2026-09-22）：零 span 的整体失败（拓扑成环 / 启动即挂）
  // 只有 checkpoint failedAt 知道 —— 不带出去，前端只见「失败」无从解释。
  // 只在 failed 终态多查一次（旁观 700ms 轮询不背常驻开销）。
  let runError: string | null = null
  if (runStatus === 'failed') {
    runError = await getRunError(runId).catch(() => null)
  }

  // 产出清单投影（R6 渐进产物，2026-10-07）：与 spans 同信封、同节拍——
  // console 已按 700ms 轮询本端点，聚合区需要与 spans 同步的数据，新开端点
  // 即第二轮询（design-artifacts.md §③-3 裁决）。journal 主路 + spans 兜底
  // 在 repo 单点裁决；读失败 → 字段缺席（console 聚合区整体不渲染的诚实
  // 降级，同 inputSupported 旧网关容忍模式）。
  let deliverables: Awaited<ReturnType<typeof getRunDeliverables>>['items'] | undefined
  try {
    const r = await getRunDeliverables(runId)
    deliverables = r.items
    deliverablesCounter.inc(r.items.length, { source: r.source })
  } catch (err) {
    log.warn('deliverables projection failed — field omitted', { runId, error: String(err) })
  }

  return ok(c, {
    runId,
    runStatus,
    runDurationMs,
    runDirectoryId,
    runSource,
    runStopReason,
    lineageTokens,
    inputSupported,
    runError,
    spans,
    deliverables,
  })
})

/**
 * GET /canvas/nodes — Expose canvas node metadata (descriptions, inputs,
 * categories) so the frontend can render node type info without importing
 * the workflow package directly.
 */
workflowsRoutes.get('/canvas/nodes', (c) => {
  return ok(c, { nodes: CANVAS_NODES })
})
