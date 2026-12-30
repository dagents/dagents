/**
 * flow-triggers.repo.ts —— `flow_schedules` + `flow_webhooks` 的数据访问层
 * （后台工作流的两个无人值守触发源，迁移 1720000112000）。
 *
 * 热路径 raw SQL 约定同其余 repo。调度认领（claimScheduleDue）是唯一带
 * 并发语义的写：`WHERE … AND next_run_at = $expected` 让「读到到期 → 改游标」
 * 成为一次原子转移——另一个网关实例或用户同时改了这条调度，认领即落空。
 */
import { runQuery } from '@dagents/db'

// ── schedules ───────────────────────────────────────────────────────────────

export interface FlowScheduleRow {
  id: string
  flow_id: string
  name: string
  cron: string
  /** IANA 时区名；空串 = 网关进程本地时区。 */
  timezone: string
  input: unknown
  directory_id: string | null
  enabled: boolean
  next_run_at: Date | null
  last_run_at: Date | null
  last_run_id: string | null
  last_status: string | null
  last_error: string | null
  /** 错过的触发怎么办：skip（不补跑）/ run_once（恢复后补跑一次，7 天内）。 */
  catch_up: ScheduleCatchUp
  /** 上一轮仍在进行时：skip（跳过本次）/ allow（照常并行）。 */
  overlap: ScheduleOverlap
  created_at: Date
  updated_at: Date
}

export type ScheduleCatchUp = 'skip' | 'run_once'
export type ScheduleOverlap = 'skip' | 'allow'

/** 调度行两列的策略值读侧归一（历史行 / 异常值回落缺省）。 */
function readCatchUp(v: unknown): ScheduleCatchUp {
  return v === 'run_once' ? 'run_once' : 'skip'
}
function readOverlap(v: unknown): ScheduleOverlap {
  return v === 'allow' ? 'allow' : 'skip'
}

const SCHEDULE_COLUMNS = `
  id, flow_id, name, cron, timezone, input, directory_id, enabled,
  next_run_at, last_run_at, last_run_id, last_status, last_error,
  catch_up, overlap, created_at, updated_at`

/** 把 pg 驱动回的原始行归一成 FlowScheduleRow（策略两列兜底缺省）。 */
function toScheduleRow(row: FlowScheduleRow): FlowScheduleRow {
  return { ...row, catch_up: readCatchUp(row.catch_up), overlap: readOverlap(row.overlap) }
}

/** 流程的调度清单（含停用的），created_at 升序。 */
export async function listSchedules(flowId: string): Promise<FlowScheduleRow[]> {
  const { records } = await runQuery<FlowScheduleRow>(
    `SELECT ${SCHEDULE_COLUMNS} FROM flow_schedules
      WHERE flow_id = $1::uuid
      ORDER BY created_at ASC, id ASC`,
    [flowId],
  )
  return records.map(toScheduleRow)
}

export async function getSchedule(id: string): Promise<FlowScheduleRow | null> {
  const { records } = await runQuery<FlowScheduleRow>(
    `SELECT ${SCHEDULE_COLUMNS} FROM flow_schedules WHERE id = $1::uuid`,
    [id],
  )
  return records[0] ? toScheduleRow(records[0]) : null
}

export async function insertSchedule(input: {
  flowId: string
  name: string
  cron: string
  timezone: string
  inputJson: string
  directoryId: string | null
  enabled: boolean
  nextRunAt: Date | null
  catchUp: ScheduleCatchUp
  overlap: ScheduleOverlap
}): Promise<FlowScheduleRow> {
  const { records } = await runQuery<FlowScheduleRow>(
    `INSERT INTO flow_schedules
       (flow_id, name, cron, timezone, input, directory_id, enabled, next_run_at, catch_up, overlap)
     VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6::uuid, $7, $8, $9, $10)
     RETURNING ${SCHEDULE_COLUMNS}`,
    [
      input.flowId,
      input.name,
      input.cron,
      input.timezone,
      input.inputJson,
      input.directoryId,
      input.enabled,
      input.nextRunAt,
      input.catchUp,
      input.overlap,
    ],
  )
  return toScheduleRow(records[0]!)
}

/** 动态更新：只写提供的列。返回 null = 无此行。 */
export async function updateSchedule(
  id: string,
  patch: {
    name?: string
    cron?: string
    timezone?: string
    inputJson?: string
    directoryId?: string | null
    enabled?: boolean
    nextRunAt?: Date | null
    catchUp?: ScheduleCatchUp
    overlap?: ScheduleOverlap
  },
): Promise<FlowScheduleRow | null> {
  const sets: string[] = []
  const params: unknown[] = []
  const col = (sql: string, value: unknown): void => {
    params.push(value)
    sets.push(`${sql} = $${params.length}`)
  }
  if (patch.name !== undefined) col('name', patch.name)
  if (patch.cron !== undefined) col('cron', patch.cron)
  if (patch.timezone !== undefined) col('timezone', patch.timezone)
  if (patch.inputJson !== undefined) {
    params.push(patch.inputJson)
    sets.push(`input = $${params.length}::jsonb`)
  }
  if (patch.directoryId !== undefined) col('directory_id', patch.directoryId)
  if (patch.enabled !== undefined) col('enabled', patch.enabled)
  if (patch.nextRunAt !== undefined) col('next_run_at', patch.nextRunAt)
  if (patch.catchUp !== undefined) col('catch_up', patch.catchUp)
  if (patch.overlap !== undefined) col('overlap', patch.overlap)
  if (sets.length === 0) return getSchedule(id)

  params.push(id)
  const { records } = await runQuery<FlowScheduleRow>(
    `UPDATE flow_schedules
        SET ${sets.join(', ')}, updated_at = NOW()
      WHERE id = $${params.length}::uuid
      RETURNING ${SCHEDULE_COLUMNS}`,
    params,
  )
  return records[0] ? toScheduleRow(records[0]) : null
}

export async function deleteSchedule(id: string): Promise<boolean> {
  const { affected } = await runQuery(`DELETE FROM flow_schedules WHERE id = $1::uuid`, [id])
  return (affected ?? 0) > 0
}

// ── 卡片面：每流程的触发摘要（2026-12-26 首页以结果为中心）────────────────

export interface FlowTriggerSummaryRow {
  flow_id: string
  /** 启用中的调度数（停用的不算——它不会起跑）。 */
  schedule_count: string | number
  /** 启用调度里最早的游标；没有启用中的调度 = null。 */
  next_run_at: Date | null
  /** 游标最早的那条调度（卡片上显示它的名字，悬停说明带 cron 与时区）。 */
  schedule_name: string | null
  schedule_cron: string | null
  schedule_timezone: string | null
  /** 该流程的入站 Webhook 是否启用。 */
  webhook_enabled: boolean
  /**
   * 启用中的调度里最近一次「没起来」的结果（failed / skipped_budget，按 last_run_at
   * 取最新）——2026-12-28 挑刺客户第 3 轮：预算超限 / 起跑失败此前只在画布的
   * 定时对话框里可见，首页与运行页毫无痕迹。三者皆 null = 上次起跑正常。
   */
  schedule_last_status: string | null
  schedule_last_error: string | null
  schedule_last_run_at: Date | null
}

/** 「上次没起来」的状态：起跑失败 / 花费超限被跳过（skipped_overlap 是正常让路，不算）。 */
export const SCHEDULE_ISSUE_STATUSES: ReadonlySet<string> = new Set(['failed', 'skipped_budget'])

/** 启用中、且上次没起来的调度数（运行页页头水位）。 */
export async function countScheduleIssues(): Promise<number> {
  const { records } = await runQuery<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM flow_schedules s
      WHERE s.enabled AND s.last_status = ANY($1::text[])`,
    [[...SCHEDULE_ISSUE_STATUSES]],
  )
  return records[0]?.n ?? 0
}

/**
 * 批量：这些流程各自「下一次会自己起跑是什么时候」。首页每张卡一行——此前
 * 下了首页就不知道哪些流程挂了定时、下次几点跑，得逐个进画布开对话框。
 * 两条轻量查询（调度聚合 + Webhook 启用清单），没有触发源的流程不在结果里。
 */
export async function summarizeTriggersByFlow(
  flowIds: string[],
): Promise<Map<string, FlowTriggerSummaryRow>> {
  const out = new Map<string, FlowTriggerSummaryRow>()
  if (flowIds.length === 0) return out
  const { records } = await runQuery<Omit<FlowTriggerSummaryRow, 'webhook_enabled'>>(
    `SELECT s.flow_id,
            COUNT(*)::int AS schedule_count,
            MIN(s.next_run_at) AS next_run_at,
            (ARRAY_AGG(s.name ORDER BY s.next_run_at ASC NULLS LAST, s.created_at ASC))[1]
              AS schedule_name,
            (ARRAY_AGG(s.cron ORDER BY s.next_run_at ASC NULLS LAST, s.created_at ASC))[1]
              AS schedule_cron,
            (ARRAY_AGG(s.timezone ORDER BY s.next_run_at ASC NULLS LAST, s.created_at ASC))[1]
              AS schedule_timezone
       FROM flow_schedules s
      WHERE s.flow_id = ANY($1::uuid[]) AND s.enabled
      GROUP BY s.flow_id`,
    [flowIds],
  )
  for (const r of records) {
    out.set(r.flow_id, {
      ...r,
      webhook_enabled: false,
      schedule_last_status: null,
      schedule_last_error: null,
      schedule_last_run_at: null,
    })
  }
  // 上次没起来的那条调度（按 last_run_at 取最新）；没有问题调度的流程三项皆 null
  const issues = await runQuery<{
    flow_id: string
    last_status: string | null
    last_error: string | null
    last_run_at: Date | null
  }>(
    `SELECT DISTINCT ON (s.flow_id) s.flow_id, s.last_status, s.last_error, s.last_run_at
       FROM flow_schedules s
      WHERE s.flow_id = ANY($1::uuid[]) AND s.enabled AND s.last_status = ANY($2::text[])
      ORDER BY s.flow_id, s.last_run_at DESC NULLS LAST`,
    [flowIds, [...SCHEDULE_ISSUE_STATUSES]],
  )
  for (const i of issues.records) {
    const row = out.get(i.flow_id)
    if (!row) continue
    row.schedule_last_status = i.last_status
    row.schedule_last_error = i.last_error
    row.schedule_last_run_at = i.last_run_at
  }
  const hooks = await runQuery<{ flow_id: string }>(
    `SELECT flow_id FROM flow_webhooks
      WHERE flow_id = ANY($1::uuid[]) AND enabled`,
    [flowIds],
  )
  for (const h of hooks.records) {
    const row = out.get(h.flow_id)
    if (row) row.webhook_enabled = true
    else {
      out.set(h.flow_id, {
        flow_id: h.flow_id,
        schedule_count: 0,
        next_run_at: null,
        schedule_name: null,
        schedule_cron: null,
        schedule_timezone: null,
        webhook_enabled: true,
        schedule_last_status: null,
        schedule_last_error: null,
        schedule_last_run_at: null,
      })
    }
  }
  return out
}

/** 到期的启用调度（游标 ≤ now），最早到期优先。 */
export async function listDueSchedules(now: Date): Promise<FlowScheduleRow[]> {
  const { records } = await runQuery<FlowScheduleRow>(
    `SELECT ${SCHEDULE_COLUMNS} FROM flow_schedules
      WHERE enabled AND next_run_at IS NOT NULL AND next_run_at <= $1
      ORDER BY next_run_at ASC
      LIMIT 100`,
    [now],
  )
  return records.map(toScheduleRow)
}

/**
 * 原子认领：把游标从 `expected` 推进到 `next`。游标与预期不符（已被别的
 * ticker 认领 / 用户刚改了 cron）即落空，返回 null。
 *
 * 游标值由 croner 产出（秒精度），比较按秒截断——JS Date 只有毫秒、
 * timestamptz 有微秒，逐位相等比较会被精度差误伤。
 */
export async function claimScheduleDue(
  id: string,
  expected: Date,
  next: Date | null,
): Promise<FlowScheduleRow | null> {
  const { records } = await runQuery<FlowScheduleRow>(
    `UPDATE flow_schedules
        SET next_run_at = $3, updated_at = NOW()
      WHERE id = $1::uuid
        AND enabled
        AND next_run_at IS NOT NULL
        AND date_trunc('second', next_run_at) = date_trunc('second', $2::timestamptz)
      RETURNING ${SCHEDULE_COLUMNS}`,
    [id, expected, next],
  )
  return records[0] ? toScheduleRow(records[0]) : null
}

/**
 * 一个 run 是否仍在进行（pending / running / 待输入）。调度器的重叠保护
 * 据此判断「上一轮还没完」。查不到行按「不在进行」处理。
 */
export async function isRunInProgress(runId: string): Promise<boolean> {
  const { records } = await runQuery<{ active: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM runs
        WHERE id = $1::uuid AND status IN ('pending', 'running', 'awaiting_input')
     ) AS active`,
    [runId],
  )
  return records[0]?.active === true
}

/**
 * 记一次触发结果。`last_status` 六值：started（准点起跑）/ catch_up（补跑）/
 * skipped（停机期间错过，不补跑）/ skipped_overlap（上一轮仍在进行，跳过）/
 * skipped_budget（花费上限已到，跳过——窗口重置后自然恢复）/ failed（起跑被
 * 拒或异常）。
 * 没起跑的触发（skipped* / failed）保留上一次真正起跑的 run id——重叠保护
 * 与对话框的「查看运行」都靠它指向最近一次真实运行。
 */
export async function recordScheduleFire(
  id: string,
  result: { status: string; runId?: string | null; error?: string | null },
): Promise<void> {
  await runQuery(
    `UPDATE flow_schedules
        SET last_run_at = NOW(),
            last_run_id = COALESCE($2::uuid, last_run_id),
            last_status = $3, last_error = $4,
            updated_at = NOW()
      WHERE id = $1::uuid`,
    [id, result.runId ?? null, result.status, result.error ?? null],
  )
}

// ── webhooks ────────────────────────────────────────────────────────────────

export interface FlowWebhookRow {
  id: string
  flow_id: string
  token_hash: string
  enabled: boolean
  directory_id: string | null
  last_triggered_at: Date | null
  created_at: Date
  updated_at: Date
}

const WEBHOOK_COLUMNS = `
  id, flow_id, token_hash, enabled, directory_id, last_triggered_at, created_at, updated_at`

export async function getWebhookByFlow(flowId: string): Promise<FlowWebhookRow | null> {
  const { records } = await runQuery<FlowWebhookRow>(
    `SELECT ${WEBHOOK_COLUMNS} FROM flow_webhooks WHERE flow_id = $1::uuid`,
    [flowId],
  )
  return records[0] ?? null
}

/** 入站查询路径：按 token 的 sha-256 命中（唯一索引）。 */
export async function getWebhookByTokenHash(tokenHash: string): Promise<FlowWebhookRow | null> {
  const { records } = await runQuery<FlowWebhookRow>(
    `SELECT ${WEBHOOK_COLUMNS} FROM flow_webhooks WHERE token_hash = $1`,
    [tokenHash],
  )
  return records[0] ?? null
}

/** 创建或整体替换（轮换 token / 改启用态 / 改目录）——每流程至多一行。 */
export async function upsertWebhook(input: {
  flowId: string
  tokenHash: string
  enabled: boolean
  directoryId: string | null
}): Promise<FlowWebhookRow> {
  const { records } = await runQuery<FlowWebhookRow>(
    `INSERT INTO flow_webhooks (flow_id, token_hash, enabled, directory_id)
     VALUES ($1::uuid, $2, $3, $4::uuid)
     ON CONFLICT (flow_id) DO UPDATE SET
       token_hash = EXCLUDED.token_hash,
       enabled = EXCLUDED.enabled,
       directory_id = EXCLUDED.directory_id,
       updated_at = NOW()
     RETURNING ${WEBHOOK_COLUMNS}`,
    [input.flowId, input.tokenHash, input.enabled, input.directoryId],
  )
  return records[0]!
}

export async function deleteWebhook(flowId: string): Promise<boolean> {
  const { affected } = await runQuery(`DELETE FROM flow_webhooks WHERE flow_id = $1::uuid`, [
    flowId,
  ])
  return (affected ?? 0) > 0
}

export async function touchWebhook(id: string, at: Date): Promise<void> {
  await runQuery(`UPDATE flow_webhooks SET last_triggered_at = $2 WHERE id = $1::uuid`, [id, at])
}
