/**
 * run-events-webhook —— 无人值守 run 的站外出口（案例盈利轮 R3「值守」）。
 *
 * 此前 run 的完成 / 失败 / 待输入只有一种出口：进程内 WebSocket 帧——只有
 * 「画布正开着并旁观这个 run」的浏览器才会把它变成桌面通知。定时 / Webhook
 * 触发的运行没人看就是静默的：凌晨失败的交付、挂起到超时的待输入、被运行门
 * 拒绝的定时触发，都没有任何人会知道。
 *
 * 配置来源有两处，**数据库优先**（2026-12-26）：设置页「站外通知」保存的配置
 * （`app_settings` 键 `run_events_webhook`，地址与签名密钥整体加密落库）优先；
 * 没有保存过时回落环境变量 `DAGENTS_RUN_WEBHOOK_URL` / `DAGENTS_RUN_WEBHOOK_SECRET`
 * （无界面的部署仍可用 env 配）。此前只有 env 一条路——桌面形态下用户碰不到
 * 网关进程的环境，「应用没开着时有人知道」等于配不了。
 *
 * 事件：
 *   - `run.finished`               任何非试运行 run 到达终态（含应答窗超时收敛）
 *   - `run.awaiting_input`         run 挂起等待人工输入（有人应答才会继续）
 *   - `schedule.failed_to_start`   定时触发被运行门拒绝 / 预检失败，根本没起来
 *   - `ping`                       设置页「发送测试事件」
 *
 * 投递语义：fire-and-forget（绝不阻塞执行与落库）；网络错误 / 5xx / 429
 * 重试一次，4xx 不重试（配置错误重试也没用）。载荷在**落库之后**组装——
 * 状态 / 成本 / 错误都是终值。出口故障只留本地日志 + 指标，绝不反噬主流程。
 *
 * 签名：设了 `DAGENTS_RUN_WEBHOOK_SECRET` 时带 `X-Dagents-Signature:
 * sha256=<hex>`（HMAC-SHA256 over 原始请求体）。接收端按 `runId + status`
 * 去重（终态每个 run 至多一次，重试可能造成重复投递）；校验示例见
 * docs/background-workflows.md。
 */
import { createHmac, randomUUID } from 'node:crypto'
import { runQuery } from '@dagents/db'
import { createLogger } from '@dagents/shared'
import { extractDeliverableText } from '@dagents/contracts'
import { declareCounter } from './metrics.js'
import { RUN_BILL_LATERAL_SQL } from '../repositories/usage-events.repo.js'
import {
  deleteSetting,
  getSetting,
  setSetting,
  SETTING_KEYS,
} from '../repositories/app-settings.repo.js'

const log = createLogger({ svc: 'gateway:run-events' })

export const RUN_EVENTS_TOTAL = declareCounter(
  'dagents_run_events_total',
  'Outbound run-event webhook deliveries by event and result',
  ['event', 'result'],
)

export type RunEventType =
  'run.finished' | 'run.awaiting_input' | 'schedule.failed_to_start' | 'ping'

/** 事件里的 run 快照（落库后的终值）。 */
export interface RunEventRun {
  runId: string
  flowId: string | null
  flowName: string | null
  status: string
  stopReason: string | null
  /** 触发来源（canvas / schedule / webhook / resume / answer …）。 */
  source: string | null
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  /** 本次 run 的成本（USD，各执行段相加）；null = 没有记账行。 */
  cost: number | null
  /** false = 有 token 但单价未知（别把 cost=0 读成免费）。 */
  priced: boolean | null
  tokens: number | null
  /** 首个失败节点的错误（≤500 字）；应答窗超时收敛时是超时说明。 */
  error: string | null
  /** 终产出的文本预览（≤4000 字），全文在画布 / node-spans。 */
  outputPreview: string | null
  resumedFromRunId: string | null
}

export interface RunEventPayload {
  event: RunEventType
  /** 每次投递一个新 id（重试也是新 id）——接收端按 run.runId + run.status 去重。 */
  deliveryId: string
  emittedAt: string
  run?: RunEventRun
  schedule?: { scheduleId: string; flowId: string; cron: string; error: string }
}

const OUTPUT_PREVIEW_MAX = 4_000
const ERROR_MAX = 500
const DELIVERY_TIMEOUT_MS = 5_000
const RETRY_DELAY_MS = 1_000

interface RunEventsConfig {
  url: string
  secret?: string
}

export type RunEventsConfigSource = 'db' | 'env'

interface ResolvedConfig extends RunEventsConfig {
  source: RunEventsConfigSource
}

/** 落库的密钥部分在加密前的形状：地址与签名密钥是整体。 */
interface StoredWebhookConfig {
  url: string
  secret?: string
}

const WEBHOOK_URL_MAX = 2048
const WEBHOOK_SECRET_MAX = 512

/** 校验出口地址；合法返回 null，否则返回给用户看的原因。 */
function describeUrlError(raw: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return '地址不是合法的 URL'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return '地址必须以 http:// 或 https:// 开头'
  }
  return null
}

function parseStored(raw: string | null): StoredWebhookConfig | null {
  if (!raw) return null
  try {
    const obj = JSON.parse(raw) as Partial<StoredWebhookConfig>
    return typeof obj.url === 'string'
      ? { url: obj.url, ...(obj.secret ? { secret: obj.secret } : {}) }
      : null
  } catch {
    return null
  }
}

/** 环境变量这一路（没有保存过库内配置时的回落）。 */
function envConfig(): ResolvedConfig | null {
  const url = process.env.DAGENTS_RUN_WEBHOOK_URL?.trim()
  if (!url) return null
  const urlError = describeUrlError(url)
  if (urlError) {
    log.warn(`DAGENTS_RUN_WEBHOOK_URL ${urlError} — run events disabled`)
    return null
  }
  const secret = process.env.DAGENTS_RUN_WEBHOOK_SECRET?.trim()
  return { url, source: 'env', ...(secret ? { secret } : {}) }
}

/**
 * 现读配置：每次发射时读，不做缓存——事件稀疏（一个 run 到终态才一条），一次
 * 主键查询比缓存失效简单。数据库优先；没有保存过、或读库失败，回落环境变量。
 */
export async function readRunEventsConfig(): Promise<ResolvedConfig | null> {
  try {
    const setting = await getSetting(SETTING_KEYS.runEventsWebhook)
    if (setting) {
      const stored = parseStored(setting.secret)
      if (stored && !describeUrlError(stored.url)) {
        return {
          url: stored.url,
          source: 'db',
          ...(stored.secret ? { secret: stored.secret } : {}),
        }
      }
      log.warn('stored run events config is unusable — ignoring it')
    }
  } catch (err) {
    log.warn('run events config read failed — falling back to env', { error: String(err) })
  }
  return envConfig()
}

export interface RunEventsWebhookStatus {
  configured: boolean
  /** 只透出 host（完整 URL 可能带路径凭证，不回给浏览器）。 */
  urlHost: string | null
  signed: boolean
  /** db = 设置页保存的；env = 环境变量；null = 未配置。 */
  source: RunEventsConfigSource | null
}

/** 设置页「站外通知」状态行的数据源（只读，不含密钥与完整 URL）。 */
export async function runEventsWebhookStatus(): Promise<RunEventsWebhookStatus> {
  const config = await readRunEventsConfig()
  return {
    configured: config !== null,
    urlHost: config ? new URL(config.url).host : null,
    signed: config?.secret !== undefined,
    source: config?.source ?? null,
  }
}

/** 用户给的配置不合法（地址不是 http(s) URL 等）——路由回 400。 */
export class InvalidRunEventsConfigError extends Error {}

export interface RunEventsConfigInput {
  /** 新地址；空串 = 清除保存的配置（此后回落环境变量）。 */
  url?: string | null
  /** 新签名密钥：省略 = 保持现有；空串 = 不签名；非空 = 设为该值。 */
  secret?: string | null
}

/**
 * 保存设置页的站外通知配置（整行覆盖）。地址与签名密钥作为整体加密落库；
 * 「省略 secret = 保持现有」是为了让表单可以只显示一个「已设置」的占位而不回传密钥。
 */
export async function saveRunEventsWebhookConfig(
  input: RunEventsConfigInput,
): Promise<RunEventsWebhookStatus> {
  const url = input.url?.trim() ?? ''
  if (url.length > WEBHOOK_URL_MAX) {
    throw new InvalidRunEventsConfigError(`地址过长（上限 ${WEBHOOK_URL_MAX} 字符）`)
  }
  if (!url) {
    await deleteSetting(SETTING_KEYS.runEventsWebhook)
    return runEventsWebhookStatus()
  }
  const urlError = describeUrlError(url)
  if (urlError) throw new InvalidRunEventsConfigError(urlError)

  let secret: string | undefined
  if (input.secret === undefined) {
    secret = parseStored((await getSetting(SETTING_KEYS.runEventsWebhook))?.secret ?? null)?.secret
  } else {
    const typed = input.secret?.trim()
    secret = typed || undefined
  }
  if (secret && secret.length > WEBHOOK_SECRET_MAX) {
    throw new InvalidRunEventsConfigError(`签名密钥过长（上限 ${WEBHOOK_SECRET_MAX} 字符）`)
  }

  const stored: StoredWebhookConfig = { url, ...(secret ? { secret } : {}) }
  await setSetting(SETTING_KEYS.runEventsWebhook, {}, JSON.stringify(stored))
  return runEventsWebhookStatus()
}

/** HMAC-SHA256 over 原始请求体 → `sha256=<hex>`（导出供接收端文档与测试对照）。 */
export function signRunEventBody(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
}

/** 定时触发没起来的事件（纯函数——调度器 catch 分支与测试共用）。 */
export function buildScheduleFailedEvent(
  schedule: { id: string; flow_id: string; cron: string },
  error: string,
): RunEventPayload {
  return {
    event: 'schedule.failed_to_start',
    deliveryId: randomUUID(),
    emittedAt: new Date().toISOString(),
    schedule: { scheduleId: schedule.id, flowId: schedule.flow_id, cron: schedule.cron, error },
  }
}

/** 设置页测试按钮用的事件（不含 run）。 */
export function buildPingEvent(): RunEventPayload {
  return { event: 'ping', deliveryId: randomUUID(), emittedAt: new Date().toISOString() }
}

interface RunEventRow {
  id: string
  pipeline_id: string | null
  flow_name: string | null
  status: string
  stop_reason: string | null
  source: string | null
  started_at: Date | string | null
  finished_at: Date | string | null
  duration_ms: number | null
  output: unknown
  resumed_from_run_id: string | null
  cost: number | null
  priced: boolean | null
  tokens: number | null
  first_error: string | null
}

/**
 * 从库里组装一个 run 的事件载荷。返回 null = 不该发：run 不存在、试运行
 * （操作者在场的干跑）、或被新执行取代的旧 run（superseded）。
 */
export async function buildRunEvent(
  runId: string,
  event: 'run.finished' | 'run.awaiting_input',
): Promise<RunEventPayload | null> {
  const { records } = await runQuery<RunEventRow>(
    `SELECT r.id, r.pipeline_id, f.name AS flow_name, r.status, r.stop_reason, r.source,
            r.started_at, r.finished_at, r.duration_ms, r.output, r.resumed_from_run_id,
            bill.cost, bill.priced, bill.tokens,
            (SELECT left(s.error, ${ERROR_MAX}) FROM run_node_spans s
              WHERE s.run_id = r.id AND s.status = 'failed' AND s.error IS NOT NULL
              ORDER BY s.started_at ASC LIMIT 1) AS first_error
       FROM runs r
       LEFT JOIN flows f ON f.id::text = r.pipeline_id
       ${RUN_BILL_LATERAL_SQL}
      WHERE r.id = $1::uuid`,
    [runId],
  )
  const row = records[0]
  if (!row) return null
  if (row.source === 'trial' || row.stop_reason === 'superseded') return null
  const iso = (v: Date | string | null): string | null =>
    v == null ? null : v instanceof Date ? v.toISOString() : String(v)
  const preview = extractDeliverableText(row.output as Record<string, unknown> | string | null)
  return {
    event,
    deliveryId: randomUUID(),
    emittedAt: new Date().toISOString(),
    run: {
      runId: row.id,
      flowId: row.pipeline_id,
      flowName: row.flow_name,
      status: row.status,
      stopReason: row.stop_reason,
      source: row.source,
      startedAt: iso(row.started_at),
      finishedAt: iso(row.finished_at),
      durationMs: row.duration_ms,
      cost: row.cost,
      priced: row.priced,
      tokens: row.tokens,
      error: row.first_error,
      outputPreview: preview
        ? preview.length > OUTPUT_PREVIEW_MAX
          ? `${preview.slice(0, OUTPUT_PREVIEW_MAX)}…`
          : preview
        : null,
      resumedFromRunId: row.resumed_from_run_id,
    },
  }
}

/**
 * 投递一次事件（可等待的内核——`emit*` 只是它的 fire-and-forget 外壳）。
 * 返回是否送达。网络错误 / 5xx / 429 重试一次；4xx 视为配置错误直接放弃。
 */
export async function deliverRunEvent(
  config: { url: string; secret?: string },
  payload: RunEventPayload,
  fetchImpl: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<boolean> {
  const body = JSON.stringify(payload)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': 'dagents-run-events/1',
    'x-dagents-event': payload.event,
    'x-dagents-delivery': payload.deliveryId,
    ...(config.secret ? { 'x-dagents-signature': signRunEventBody(config.secret, body) } : {}),
  }
  const count = (result: string): void => RUN_EVENTS_TOTAL.inc(1, { event: payload.event, result })
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchImpl(config.url, {
        method: 'POST',
        headers,
        body,
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      })
      if (res.ok) {
        count('ok')
        return true
      }
      // 4xx = 接收端拒绝了这次请求本身（路径错 / 鉴权失败），重试无意义
      if (res.status < 500 && res.status !== 429) {
        count('rejected')
        log.warn('run event rejected by receiver', { event: payload.event, status: res.status })
        return false
      }
      log.warn('run event delivery got retryable status', {
        event: payload.event,
        status: res.status,
        attempt,
      })
    } catch (err) {
      log.warn('run event delivery failed', { event: payload.event, attempt, error: String(err) })
    }
    if (attempt === 1) await sleep(RETRY_DELAY_MS)
  }
  count('failed')
  return false
}

async function emit(payload: RunEventPayload | null): Promise<void> {
  if (!payload) return
  try {
    const config = await readRunEventsConfig()
    if (!config) return
    await deliverRunEvent(config, payload)
  } catch (err) {
    // deliverRunEvent 内部已逐项容错——这里兜住任何漏网异常
    log.warn('run event emit crashed', { event: payload.event, error: String(err) })
  }
}

/**
 * 发一个 run 事件（fire-and-forget）。**在落库之后调用**——载荷从库里读
 * 终值。未配置出口 / 试运行 / superseded = 静默 no-op。先读配置再组装载荷：
 * 未配置（本机模式的常态）时省掉一次 run 行查询。
 */
export function emitRunEvent(runId: string, event: 'run.finished' | 'run.awaiting_input'): void {
  void readRunEventsConfig()
    .then((config) =>
      config
        ? buildRunEvent(runId, event).then((payload) =>
            payload ? deliverRunEvent(config, payload) : false,
          )
        : false,
    )
    .catch((err) => log.warn('emit run event failed', { runId, error: String(err) }))
}

/** 定时触发没起来（运行门 429 / 预检 422 / 流程不存在 404）——没有 run 可挂，单独成事件。 */
export function emitScheduleFailedEvent(
  schedule: { id: string; flow_id: string; cron: string },
  error: string,
): void {
  void emit(buildScheduleFailedEvent(schedule, error))
}

/** 设置页「发送测试事件」：返回是否送达（未配置 = false）。 */
export async function sendRunEventPing(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const config = await readRunEventsConfig()
  if (!config) return false
  return deliverRunEvent(config, buildPingEvent(), fetchImpl, async () => {})
}
