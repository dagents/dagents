/**
 * `/api/v1/workflows/:id/webhook` + `/api/v1/hooks/:token` —— 入站 Webhook 触发
 * （后台工作流，2026-11；表 flow_webhooks，迁移 1720000112000）。
 *
 *   GET    /api/v1/workflows/:id/webhook   → { webhook } （未配置 = null）
 *   PUT    /api/v1/workflows/:id/webhook   { enabled, directoryId?, rotate? }
 *                                           → { webhook, token? }（token 仅在新建/轮换时返回一次）
 *   DELETE /api/v1/workflows/:id/webhook
 *   POST   /api/v1/hooks/:token            外部系统入口 → 202 { runId }
 *
 * 安全口径：
 *   - token 即凭证：32 字节随机（base64url，43 字符），库内只存 sha-256，
 *     明文只在创建/轮换那一刻返回。`/api/v1/hooks/*` 因此是公开路径
 *     （GATEWAY_API_KEY 模式下也放行，见 app.ts 鉴权中间件）。
 *   - 未知 token 与停用的钩子都拿不到流程信息：未知 → 404；停用 → 409。
 *   - 请求体上限 64KB（413）；调用方不能指定运行目录——目录只取钩子配置。
 *   - 起跑经与手动运行相同的入口（并发闸 / 拓扑预检照常，429 / 422 原样透传）。
 *   - **起跑前护栏**（案例盈利轮 R6，lib/webhook-guard.ts）：外部系统的投递是
 *     at-least-once，每次重复都是一轮完整运行。带投递标识的请求
 *     （`Idempotency-Key`，或 GitHub / GitLab 的 delivery 头）在窗口内重复到达
 *     → 返回第一次的 runId + `replayed: true`，不再起跑；每个钩子每分钟至多 N 次
 *     起跑（`DAGENTS_WEBHOOK_RATE_PER_MINUTE`，默认 30，0 = 关闭），超出 → 429 +
 *     `Retry-After`。被幂等挡下的回放不占限流额度。
 *
 * 输入映射（对外可预测的契约）：请求体是 JSON 对象且带字符串 `input`
 * → 用它作为运行输入；否则请求体原文（字符串）整体作为运行输入——
 * `{{$start.input}}` 这类模板变量拿到的永远是字符串。
 */
import { Hono } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { z } from 'zod'
import { createLogger } from '@dagents/shared'
import { getFlowById } from '../repositories/workflows.repo.js'
import {
  deleteWebhook,
  getWebhookByFlow,
  getWebhookByTokenHash,
  touchWebhook,
  upsertWebhook,
  type FlowWebhookRow,
} from '../repositories/flow-triggers.repo.js'
import { generateWebhookToken, hashWebhookToken } from '../lib/run-triggers.js'
import { readBodyWithLimit } from '../lib/bounded-body.js'
import { recordAudit } from '../audit.js'
import { triggerRun } from '../lib/run-trigger-fire.js'
import { deliveryKey, webhookGuard, webhookRatePerMinute } from '../lib/webhook-guard.js'
import { declareCounter } from '../lib/metrics.js'
import { ok, fail, UUID_RE } from '../lib/http.js'

export const webhookRoutes = new Hono()

const log = createLogger({ svc: 'gateway:webhooks' })

export const WEBHOOK_MAX_BODY_BYTES = 64 * 1024
/** token 字符集/长度约束（base64url 43 字符）——先于查库拒绝畸形输入。 */
const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/

export const webhookRequestsTotal = declareCounter(
  'dagents_webhook_requests_total',
  'Inbound webhook triggers by HTTP status class',
  ['status'],
)

/** 被幂等挡下的重复投递数（没有起跑，返回了第一次的 runId）。 */
export const webhookReplaysTotal = declareCounter(
  'dagents_webhook_replays_total',
  'Inbound webhook deliveries deduplicated by delivery id (no new run started)',
)

const iso = (d: Date | null | undefined): string | null =>
  d ? (d instanceof Date ? d.toISOString() : new Date(d).toISOString()) : null

const putBody = z.object({
  enabled: z.boolean(),
  directoryId: z.string().uuid().nullable().optional(),
  /** 换一个新 token（旧的立即失效）。 */
  rotate: z.boolean().optional().default(false),
})

/** 对外形状：不含 token_hash；`path` 仅在明文已知时（新建/轮换）附带。 */
function toWebhookDto(row: FlowWebhookRow, token?: string) {
  return {
    flowId: row.flow_id,
    enabled: row.enabled,
    directoryId: row.directory_id ?? null,
    lastTriggeredAt: iso(row.last_triggered_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    ...(token ? { token, path: `/api/v1/hooks/${token}` } : {}),
  }
}

async function flowExists(flowId: string): Promise<boolean> {
  try {
    return !!(await getFlowById(flowId))
  } catch (err) {
    log.error('webhook: flow lookup failed', { flowId, error: String(err) })
    return false
  }
}

webhookRoutes.get('/:id/webhook', async (c) => {
  const flowId = c.req.param('id')
  if (!UUID_RE.test(flowId)) return fail(c, 400, 'invalid flow id', { id: flowId })
  try {
    const row = await getWebhookByFlow(flowId)
    return ok(c, { webhook: row ? toWebhookDto(row) : null })
  } catch (err) {
    log.error('webhook get failed', { flowId, error: String(err) })
    return fail(c, 502, 'webhook get failed')
  }
})

webhookRoutes.put('/:id/webhook', async (c) => {
  const flowId = c.req.param('id')
  if (!UUID_RE.test(flowId)) return fail(c, 400, 'invalid flow id', { id: flowId })
  const parsed = putBody.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return fail(c, 400, 'invalid webhook body', {
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  if (!(await flowExists(flowId))) return fail(c, 404, 'flow not found', { id: flowId })

  try {
    const existing = await getWebhookByFlow(flowId)
    // 首次配置必须铸 token；之后只有显式 rotate 才换（明文不可恢复）。
    const mint = !existing || parsed.data.rotate
    const token = mint ? generateWebhookToken() : undefined
    const row = await upsertWebhook({
      flowId,
      // 不轮换就原样保留库内哈希（明文不可恢复，只能沿用）。
      tokenHash: token ? hashWebhookToken(token) : existing!.token_hash,
      enabled: parsed.data.enabled,
      directoryId: parsed.data.directoryId ?? existing?.directory_id ?? null,
    })
    log.info(mint ? 'webhook token minted' : 'webhook updated', {
      flowId,
      enabled: row.enabled,
      webhookId: row.id,
    })
    // 审计（挑刺客户第 4 轮：Webhook 凭证的铸造 / 轮换此前不留痕）——detail 永不带 token
    await recordAudit(c, {
      action: !existing ? 'webhook.mint' : mint ? 'webhook.rotate' : 'webhook.update',
      target: { type: 'token', id: row.id },
      detail: {
        flowId,
        minted: mint,
        enabled: row.enabled,
        directoryId: row.directory_id,
      },
    })
    return ok(c, { webhook: toWebhookDto(row, token) })
  } catch (err) {
    log.error('webhook put failed', { flowId, error: String(err) })
    return fail(c, 502, 'webhook put failed')
  }
})

webhookRoutes.delete('/:id/webhook', async (c) => {
  const flowId = c.req.param('id')
  if (!UUID_RE.test(flowId)) return fail(c, 400, 'invalid flow id', { id: flowId })
  try {
    const existing = await getWebhookByFlow(flowId)
    const deleted = await deleteWebhook(flowId)
    if (!deleted) return fail(c, 404, 'webhook not configured', { flowId })
    await recordAudit(c, {
      action: 'webhook.delete',
      target: { type: 'token', id: existing?.id ?? flowId },
      detail: { flowId },
    })
  } catch (err) {
    log.error('webhook delete failed', { flowId, error: String(err) })
    return fail(c, 502, 'webhook delete failed')
  }
  log.info('webhook deleted', { flowId })
  return ok(c, { flowId, deleted: true })
})

/** 入站请求被拒（运行门裁决 / 限流）：带 HTTP 状态与可选响应头。 */
class WebhookRejected extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
    readonly headers: Record<string, string> = {},
    /** 机器可读码（rate_limited / payload_too_large / 运行门的 code）：集成方不用解析中文文案。 */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'WebhookRejected'
  }
}

/** 请求体 → 运行输入（见文件头「输入映射」）。 */
export function webhookBodyToInput(raw: string): unknown {
  const text = raw.trim()
  if (!text) return ''
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const inner = (parsed as { input?: unknown }).input
      if (typeof inner === 'string') return inner
    }
  } catch {
    // 非 JSON：原文即输入
  }
  return raw
}

/** Mounted at /api/v1 — POST /hooks/:token */
export const webhookIngestRoutes = new Hono()

webhookIngestRoutes.post('/hooks/:token', async (c) => {
  const token = c.req.param('token')
  const finish = (status: ContentfulStatusCode, body: Record<string, unknown>) => {
    webhookRequestsTotal.inc(1, { status: String(status) })
    return c.json({ success: status < 400, ...body }, status)
  }

  if (!TOKEN_RE.test(token)) return finish(404, { error: 'not found' })

  try {
    const hook = await getWebhookByTokenHash(hashWebhookToken(token))
    if (!hook) return finish(404, { error: 'not found' })
    if (!hook.enabled) return finish(409, { error: '该 Webhook 已停用' })

    const declared = Number(c.req.header('content-length') ?? '0')
    if (Number.isFinite(declared) && declared > WEBHOOK_MAX_BODY_BYTES) {
      return finish(413, {
        code: 'payload_too_large',
        error: `请求体过大（上限 ${WEBHOOK_MAX_BODY_BYTES} 字节）`,
      })
    }

    // 起跑前护栏（案例盈利轮 R6）：限流 → 读体 → 起跑。整段作为幂等任务——
    // 带同一个投递标识的重复请求（含并发到达的）汇到同一次起跑上。
    const guard = webhookGuard()
    const startRun = async (): Promise<string> => {
      const gate = guard.rate.take(hook.id)
      if (!gate.ok) {
        throw new WebhookRejected(
          429,
          `触发过于频繁（该 Webhook 每分钟至多 ${webhookRatePerMinute()} 次），请 ${gate.retryAfterSec} 秒后重试`,
          { 'retry-after': String(gate.retryAfterSec) },
          'rate_limited',
        )
      }
      // 按真实字节有界读取（chunked 请求没有 content-length 可预检；CJK 按 UTF-16 码元
      // 数「字节」会把上限放大三倍——挑刺客户第 4 轮）
      const body = await readBodyWithLimit(c.req.raw, WEBHOOK_MAX_BODY_BYTES)
      if (!body.ok) {
        throw new WebhookRejected(
          413,
          `请求体过大（上限 ${WEBHOOK_MAX_BODY_BYTES} 字节）`,
          {},
          'payload_too_large',
        )
      }
      const raw = body.text
      const result = await triggerRun({
        flowId: hook.flow_id,
        source: 'webhook',
        input: webhookBodyToInput(raw),
        directoryId: hook.directory_id,
      })
      await touchWebhook(hook.id, new Date()).catch(() => {})
      if (!result.ok) {
        // 运行门的裁决原样透传（422 结构非法 / 429 并发满 / 404 流程已删）。
        log.warn('webhook run rejected', {
          flowId: hook.flow_id,
          status: result.status,
          error: result.error,
        })
        throw new WebhookRejected(
          result.status as ContentfulStatusCode,
          result.error,
          {},
          result.code ?? undefined,
        )
      }
      log.info('webhook run started', { flowId: hook.flow_id, runId: result.runId })
      return result.runId
    }
    // 起跑失败（被运行门拒绝 / 限流 / 异常）在幂等表里不留痕：发送方的下一次
    // 重试是一次真正的重试（deduper.run 在 task 抛错时删掉占位）。
    const key = deliveryKey((name) => c.req.header(name))
    const { runId, replayed } = key
      ? await guard.dedupe.run(key, startRun)
      : await startRun().then((id) => ({ runId: id, replayed: false }))
    if (replayed) {
      log.info('webhook delivery replayed', { flowId: hook.flow_id, runId })
      webhookReplaysTotal.inc()
    }
    return finish(202, { data: { runId, ...(replayed ? { replayed: true } : {}) } })
  } catch (err) {
    if (err instanceof WebhookRejected) {
      for (const [name, value] of Object.entries(err.headers)) c.header(name, value)
      return finish(err.status, { error: err.message, ...(err.code ? { code: err.code } : {}) })
    }
    log.error('webhook trigger failed', { error: String(err) })
    return finish(502, { error: 'webhook trigger failed' })
  }
})
