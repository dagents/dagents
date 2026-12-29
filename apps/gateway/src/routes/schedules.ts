/**
 * `/api/v1/workflows/:id/schedules` + `/api/v1/schedules/*` —— 流程级定时触发
 * （后台工作流，2026-11；表 flow_schedules，迁移 1720000112000）。
 *
 *   GET    /api/v1/workflows/:id/schedules   该流程的调度清单（含停用）
 *   POST   /api/v1/workflows/:id/schedules   新建 → 201 { schedule }
 *   POST   /api/v1/schedules/preview         { cron, timezone? } → 未来 5 次触发时刻
 *   PATCH  /api/v1/schedules/:id             改 cron / 输入 / 目录 / 启用态
 *   DELETE /api/v1/schedules/:id
 *
 * 语义要点：
 *   - `nextRunAt`（游标）只在写路径上由服务端按 cron 重算，客户端不可写；
 *     停用即置 null。调度器（lib/scheduler.ts）读游标起跑，不在这里排定时器。
 *   - cron 走 croner 推算校验（非法 400，带原因）；时区空串 = 网关本地时区。
 *   - 运行输入任意 JSON（≤16KB），起跑时作为 run 的 input。
 *   - 起跑结果（lastRunAt / lastStatus / lastError）回写在同一行，控制台据此
 *     展示「上次触发」。
 */
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { createLogger } from '@dagents/shared'
import { getFlowById } from '../repositories/workflows.repo.js'
import {
  deleteSchedule,
  getSchedule,
  insertSchedule,
  listSchedules,
  updateSchedule,
  type FlowScheduleRow,
  type ScheduleCatchUp,
  type ScheduleOverlap,
} from '../repositories/flow-triggers.repo.js'
import {
  nextCronRun,
  nextCronRuns,
  validateCron,
  type CronIssueParams,
} from '../lib/cron-schedule.js'
import { displayNameSchema } from '../lib/display-text.js'
import { ok, fail, UUID_RE } from '../lib/http.js'
import { recordAudit } from '../audit.js'

/**
 * 流程作用域的两个端点（挂在 `/api/v1/workflows` 前缀下）。
 *
 * 单独拆成一个 Hono 实例而不是把 scheduleRoutes 整体挂到 workflows 前缀：
 * scheduleRoutes 含 `DELETE /:id` / `PATCH /:id`（语义 = 删/改一条调度），若挂在
 * `/api/v1/workflows` 下会抢在 workflowsRoutes 之前匹配 `DELETE /workflows/:id`，
 * 把「删除工作流」变成「删除调度」→ 404（e2e UC-WF-06 实弹逮出）。
 * 只有路径不与 `/:id`、`/:id/run|layout|versions|analytics` 冲突的子路由才可挂这里。
 */
export const flowScheduleRoutes = new Hono()

/** 调度自身的管理端点（挂在 `/api/v1/schedules` 前缀下）。 */
export const scheduleRoutes = new Hono()

const log = createLogger({ svc: 'gateway:schedules' })

/** 运行输入的体积上限（字符）——与多入边合并 64KB 截断同数量级，防把整份文档塞进调度行。 */
export const SCHEDULE_INPUT_MAX_CHARS = 16_000
/** 预览返回的触发次数。 */
const PREVIEW_COUNT = 5
/** 每流程调度数上限（防失控批量建调度）。 */
const MAX_SCHEDULES_PER_FLOW = 20

/** 新建与更新共用的合并后字段形状（PATCH 以现有行为基准合并）。 */
interface ScheduleFields {
  name: string
  cron: string
  timezone: string
  input: unknown
  directoryId: string | null
  enabled: boolean
  /** 错过的触发：skip（不补跑）/ run_once（恢复后补跑一次）。 */
  catchUp: ScheduleCatchUp
  /** 上一轮仍在进行时：skip（跳过本次）/ allow（照常并行）。 */
  overlap: ScheduleOverlap
}

const catchUpSchema = z.enum(['skip', 'run_once'])
const overlapSchema = z.enum(['skip', 'allow'])

const createBody = z.object({
  name: displayNameSchema({ max: 80, trim: true, allowEmpty: true }).optional().default(''),
  cron: z.string().trim().min(1).max(120),
  timezone: z.string().trim().max(64).optional().default(''),
  input: z.unknown().optional(),
  directoryId: z.string().uuid().nullable().optional(),
  enabled: z.boolean().optional().default(true),
  catchUp: catchUpSchema.optional().default('skip'),
  overlap: overlapSchema.optional().default('skip'),
})

const patchBody = z.object({
  name: displayNameSchema({ max: 80, trim: true, allowEmpty: true }).optional(),
  cron: z.string().trim().min(1).max(120).optional(),
  timezone: z.string().trim().max(64).optional(),
  input: z.unknown().optional(),
  directoryId: z.string().uuid().nullable().optional(),
  enabled: z.boolean().optional(),
  catchUp: catchUpSchema.optional(),
  overlap: overlapSchema.optional(),
})

const previewBody = z.object({
  cron: z.string().trim().min(1).max(120),
  timezone: z.string().trim().max(64).optional().default(''),
})

const iso = (d: Date | null | undefined): string | null =>
  d ? (d instanceof Date ? d.toISOString() : new Date(d).toISOString()) : null

function toScheduleDto(row: FlowScheduleRow) {
  return {
    id: row.id,
    flowId: row.flow_id,
    name: row.name,
    cron: row.cron,
    timezone: row.timezone,
    input: row.input ?? null,
    directoryId: row.directory_id ?? null,
    enabled: row.enabled,
    nextRunAt: iso(row.next_run_at),
    lastRunAt: iso(row.last_run_at),
    lastRunId: row.last_run_id ?? null,
    lastStatus: row.last_status ?? null,
    lastError: row.last_error ?? null,
    catchUp: row.catch_up,
    overlap: row.overlap,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  }
}

/** 404 当流程不存在（调度必须挂在真实流程上；FK 也会拒，但 404 比 502 诚实）。 */
async function flowExists(flowId: string): Promise<boolean> {
  try {
    return !!(await getFlowById(flowId))
  } catch (err) {
    log.error('schedule: flow lookup failed', { flowId, error: String(err) })
    return false
  }
}

/**
 * 字段校验 + 游标重算（新建与更新共用）。返回 `{ ok: false }` 时带 HTTP 状态
 * 与错误文案。`prev` 是合并基准（PATCH 只改提供的字段）。
 */
/**
 * 校验失败 → 400 信封：error 是短标签，detail 是人话 / 原文；code + reason + params
 * 供控制台出本地化译文（不必反解中文）。
 */
function failScheduleCheck(
  c: Context,
  r: {
    status: 400
    error: string
    detail?: string
    code?: string
    reason?: string
    params?: CronIssueParams
  },
): Response {
  return fail(c, r.status, r.error, {
    ...(r.detail ? { detail: r.detail } : {}),
    ...(r.code ? { code: r.code } : {}),
    ...(r.reason ? { reason: r.reason } : {}),
    ...(r.params ? { params: r.params } : {}),
  })
}

function resolveSchedule(body: ScheduleFields):
  | { ok: true; nextRunAt: Date | null }
  | {
      ok: false
      status: 400
      error: string
      detail?: string
      code?: string
      reason?: string
      params?: CronIssueParams
    } {
  // 先验时区、再验表达式（此前坏时区被 croner 的异常带偏，标成「cron 表达式非法」）；
  // 带 code 供控制台按码出译文，croner 原文降为 detail。
  const issue = validateCron(body.cron, body.timezone)
  if (issue) {
    return {
      ok: false,
      status: 400,
      error: issue.code === 'invalid_timezone' ? '时区名非法' : 'cron 表达式非法',
      // detail 一律是中文人话（库的英文原文只在预览回包的 detail 里，供折叠 / 悬停）
      detail: issue.message,
      code: issue.code,
      reason: issue.reason,
      params: issue.params,
    }
  }
  const inputChars = JSON.stringify(body.input ?? null)?.length ?? 0
  if (inputChars > SCHEDULE_INPUT_MAX_CHARS) {
    return {
      ok: false,
      status: 400,
      error: `运行输入过大（${inputChars} 字符，上限 ${SCHEDULE_INPUT_MAX_CHARS}）`,
    }
  }
  if (!body.enabled) return { ok: true, nextRunAt: null }
  const next = nextCronRun(body.cron, new Date(), body.timezone)
  if (!next)
    return {
      ok: false,
      status: 400,
      error: '该 cron 表达式不会触发',
      detail: '请检查日期/星期字段的组合',
      code: 'never_triggers',
    }
  return { ok: true, nextRunAt: next }
}

flowScheduleRoutes.get('/:id/schedules', async (c) => {
  const flowId = c.req.param('id')
  if (!UUID_RE.test(flowId)) return fail(c, 400, 'invalid flow id', { id: flowId })
  if (!(await flowExists(flowId))) return fail(c, 404, 'flow not found', { id: flowId })
  try {
    const rows = await listSchedules(flowId)
    return ok(c, { schedules: rows.map(toScheduleDto) })
  } catch (err) {
    log.error('schedule list failed', { flowId, error: String(err) })
    return fail(c, 502, 'schedule list failed')
  }
})

flowScheduleRoutes.post('/:id/schedules', async (c) => {
  const flowId = c.req.param('id')
  if (!UUID_RE.test(flowId)) return fail(c, 400, 'invalid flow id', { id: flowId })
  const parsed = createBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return fail(c, 400, 'invalid schedule body', {
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  if (!(await flowExists(flowId))) return fail(c, 404, 'flow not found', { id: flowId })

  const body: ScheduleFields = {
    name: parsed.data.name,
    cron: parsed.data.cron,
    timezone: parsed.data.timezone,
    input: parsed.data.input ?? null,
    directoryId: parsed.data.directoryId ?? null,
    enabled: parsed.data.enabled,
    catchUp: parsed.data.catchUp,
    overlap: parsed.data.overlap,
  }
  const resolved = resolveSchedule(body)
  if (!resolved.ok) return failScheduleCheck(c, resolved)

  try {
    const existing = await listSchedules(flowId)
    if (existing.length >= MAX_SCHEDULES_PER_FLOW) {
      return fail(c, 400, `每个流程最多 ${MAX_SCHEDULES_PER_FLOW} 条调度`)
    }
    const row = await insertSchedule({
      flowId,
      name: body.name,
      cron: body.cron,
      timezone: body.timezone,
      inputJson: JSON.stringify(body.input ?? null),
      directoryId: body.directoryId,
      enabled: body.enabled,
      nextRunAt: resolved.nextRunAt,
      catchUp: body.catchUp,
      overlap: body.overlap,
    })
    log.info('schedule created', {
      scheduleId: row.id,
      flowId,
      cron: row.cron,
      enabled: row.enabled,
    })
    // 审计（挑刺客户第 4 轮）：调度会在没人盯着时起跑，谁建的 / 建成什么样要留痕
    await recordAudit(c, {
      action: 'schedule.create',
      target: { type: 'workflow', id: flowId },
      detail: scheduleAuditDetail(toScheduleDto(row)),
    })
    return c.json({ success: true, data: { schedule: toScheduleDto(row) } }, 201)
  } catch (err) {
    log.error('schedule create failed', { flowId, error: String(err) })
    return fail(c, 502, 'schedule create failed')
  }
})

/** 调度审计行的 detail（不带运行输入原文——那可能是几 KB 的任务文本）。 */
function scheduleAuditDetail(s: ReturnType<typeof toScheduleDto>): Record<string, unknown> {
  return {
    scheduleId: s.id,
    name: s.name,
    cron: s.cron,
    timezone: s.timezone,
    enabled: s.enabled,
    catchUp: s.catchUp,
    overlap: s.overlap,
    directoryId: s.directoryId,
  }
}

/** 预览：未来 5 次触发时刻（控制台 cron 输入框的即时反馈）。 */
scheduleRoutes.post('/preview', async (c) => {
  const parsed = previewBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return fail(c, 400, 'invalid preview body')
  const { cron, timezone } = parsed.data
  const issue = validateCron(cron, timezone)
  if (issue) {
    return ok(c, {
      valid: false,
      next: [],
      code: issue.code,
      reason: issue.reason,
      params: issue.params,
      error: issue.message,
      ...(issue.detail ? { detail: issue.detail } : {}),
    })
  }
  try {
    const next = nextCronRuns(cron, new Date(), PREVIEW_COUNT, timezone).map((d) => d.toISOString())
    return ok(c, {
      valid: next.length > 0,
      next,
      ...(next.length > 0 ? {} : { code: 'never_triggers', error: '该表达式不会触发' }),
    })
  } catch (err) {
    return ok(c, {
      valid: false,
      next: [],
      code: 'invalid_cron',
      reason: 'unparseable',
      params: {},
      error: '表达式解析不了——请按「分 时 日 月 周」五段写',
      detail: err instanceof Error ? err.message : String(err),
    })
  }
})

scheduleRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) return fail(c, 400, 'invalid schedule id', { id })
  const parsed = patchBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return fail(c, 400, 'invalid schedule patch', {
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  const patch = parsed.data
  if (Object.keys(patch).length === 0) return fail(c, 400, 'no updatable fields provided')

  try {
    const current = await getSchedule(id)
    if (!current) return fail(c, 404, 'schedule not found', { id })

    const merged: ScheduleFields = {
      name: patch.name ?? current.name,
      cron: patch.cron ?? current.cron,
      timezone: patch.timezone ?? current.timezone,
      input: patch.input !== undefined ? patch.input : current.input,
      directoryId: patch.directoryId !== undefined ? patch.directoryId : current.directory_id,
      enabled: patch.enabled ?? current.enabled,
      catchUp: patch.catchUp ?? current.catch_up,
      overlap: patch.overlap ?? current.overlap,
    }
    const resolved = resolveSchedule(merged)
    if (!resolved.ok) return failScheduleCheck(c, resolved)

    // 游标一律重算：改了 cron / 输入 / 目录，下一次触发就应按新定义来。
    const row = await updateSchedule(id, {
      name: merged.name,
      cron: merged.cron,
      timezone: merged.timezone,
      inputJson: JSON.stringify(merged.input ?? null),
      directoryId: merged.directoryId,
      enabled: merged.enabled,
      nextRunAt: resolved.nextRunAt,
      catchUp: merged.catchUp,
      overlap: merged.overlap,
    })
    if (!row) return fail(c, 404, 'schedule not found', { id })
    log.info('schedule updated', { scheduleId: id, fields: Object.keys(patch) })
    await recordAudit(c, {
      action: 'schedule.update',
      target: { type: 'workflow', id: current.flow_id },
      detail: { ...scheduleAuditDetail(toScheduleDto(row)), changedFields: Object.keys(patch) },
    })
    return ok(c, { schedule: toScheduleDto(row) })
  } catch (err) {
    log.error('schedule update failed', { id, error: String(err) })
    return fail(c, 502, 'schedule update failed')
  }
})

scheduleRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) return fail(c, 400, 'invalid schedule id', { id })
  try {
    const existing = await getSchedule(id)
    const deleted = await deleteSchedule(id)
    if (!deleted) return fail(c, 404, 'schedule not found', { id })
    await recordAudit(c, {
      action: 'schedule.delete',
      target: { type: 'workflow', id: existing?.flow_id ?? id },
      detail: { scheduleId: id, cron: existing?.cron ?? null },
    })
  } catch (err) {
    log.error('schedule delete failed', { id, error: String(err) })
    return fail(c, 502, 'schedule delete failed')
  }
  log.info('schedule deleted', { scheduleId: id })
  return ok(c, { id, deleted: true })
})
