/**
 * webhook-guard.ts —— 入站 Webhook **起跑之前**的两道进程内护栏（案例盈利轮 R6）。
 *
 * 外部系统的投递是 at-least-once：超时重试、并行重发都会让同一个事件 POST 好几次。
 * 每一次重复都是一轮完整的 CLI 运行——重复交付 + 成倍成本，直接打在单位成品
 * 成本上。护栏挡在起跑之前，而不是事后对账：
 *
 *   - **幂等**（createDeliveryDeduper）：带投递标识的请求（通用约定
 *     `Idempotency-Key`，或常见投递方的 delivery 头——它们的重试带同一个 ID）
 *     在窗口内重复到达 → 等第一次的结果、返回同一个 runId，不再起跑。并发的
 *     同一个投递（第一次还没拿到 runId）也会汇到同一次起跑上。起跑失败不留痕：
 *     发送方的下一次重试应当得到一次真正的重试，而不是回放一个失败。
 *   - **限流**（createRateLimiter）：每个钩子每分钟至多 N 次起跑，超出 → 429 +
 *     `Retry-After`。失控的发送方（或泄漏的地址）烧不掉整晚 CLI 预算。被幂等
 *     挡下的回放不计入限流。
 *
 * 取舍：进程内、有界。单网关进程的本机模式够用；重启即忘——重试风暴发生在
 * 秒到分钟级，重启窗口里的重复挡不住（如实记为取舍，不假装是恰好一次）。
 * 表满时先淘汰最老的条目（即便还没到期）：宁可少挡一次重复，也不无限占内存。
 */
import { createLogger } from '@dagents/shared'

const log = createLogger({ svc: 'gateway:webhook-guard' })

/**
 * 投递标识头（取第一个在场的）。通用约定之外带上两家最常见的开发协作平台：
 * GitHub 的每次投递带 `X-GitHub-Delivery`（重试不变），GitLab 的重试带
 * `X-Gitlab-Event-UUID`。
 */
export const DELIVERY_ID_HEADERS = ['idempotency-key', 'x-github-delivery', 'x-gitlab-event-uuid']

/** 投递标识：可见 ASCII、不含空白、至多 200 字符——畸形的不参与幂等。 */
const DELIVERY_ID_RE = /^[\x21-\x7e]{1,200}$/

/** 幂等窗口：投递方的重试策略多在几分钟到一小时之内。 */
export const DEFAULT_DEDUPE_TTL_MS = 60 * 60_000
/** 幂等表上限（条）。 */
export const DEFAULT_DEDUPE_MAX = 10_000
/** 每个钩子每分钟的起跑上限；0 = 关闭限流。 */
export const DEFAULT_WEBHOOK_RATE_PER_MINUTE = 30

/** 请求上的投递标识；没有 / 畸形 → null（不参与幂等）。 */
export function deliveryKey(header: (name: string) => string | undefined): string | null {
  for (const name of DELIVERY_ID_HEADERS) {
    const value = header(name)?.trim()
    if (value && DELIVERY_ID_RE.test(value)) return `${name}:${value}`
  }
  return null
}

export interface DedupeResult {
  runId: string
  /** true = 窗口内的重复投递，复用了第一次的 runId（没有起新运行）。 */
  replayed: boolean
}

export interface DeliveryDeduper {
  /** 首次见到：跑 task 并记住它的 runId；窗口内重复：等第一次的结果。 */
  run(key: string, task: () => Promise<string>): Promise<DedupeResult>
  readonly size: number
}

interface DedupeEntry {
  settle: Promise<string>
  expiresAt: number
}

export function createDeliveryDeduper(
  opts: { ttlMs?: number; max?: number; now?: () => number } = {},
): DeliveryDeduper {
  const ttlMs = opts.ttlMs ?? DEFAULT_DEDUPE_TTL_MS
  const max = opts.max ?? DEFAULT_DEDUPE_MAX
  const now = opts.now ?? Date.now
  const entries = new Map<string, DedupeEntry>()

  const evictExpired = (): void => {
    const t = now()
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= t) entries.delete(key)
    }
  }
  // Map 保持插入序：最老的在前，满了先淘汰它
  const evictOverflow = (): void => {
    while (entries.size > max) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  return {
    get size() {
      return entries.size
    },
    async run(key, task) {
      evictExpired()
      const hit = entries.get(key)
      if (hit) return { runId: await hit.settle, replayed: true }
      // 占位先入表再起跑：并发的同一个投递在 task 完成之前就能看到它
      let resolveRunId!: (runId: string) => void
      let rejectStart!: (err: unknown) => void
      const settle = new Promise<string>((res, rej) => {
        resolveRunId = res
        rejectStart = rej
      })
      // 没有并发等待者时这次拒绝无人接——先挂一个空 catch 防 unhandledRejection
      settle.catch(() => {})
      entries.set(key, { settle, expiresAt: now() + ttlMs })
      evictOverflow()
      try {
        const runId = await task()
        resolveRunId(runId)
        return { runId, replayed: false }
      } catch (err) {
        entries.delete(key)
        rejectStart(err)
        throw err
      }
    },
  }
}

export type RateVerdict = { ok: true } | { ok: false; retryAfterSec: number }

export interface RateLimiter {
  take(key: string): RateVerdict
}

/** 固定窗口限流（每 key 每分钟）。窗口按首次起跑的时刻起算；key 数 = 钩子数，有界。 */
export function createRateLimiter(
  opts: { perMinute?: number; now?: () => number } = {},
): RateLimiter {
  const perMinute = opts.perMinute ?? DEFAULT_WEBHOOK_RATE_PER_MINUTE
  const now = opts.now ?? Date.now
  const windows = new Map<string, { startedAt: number; count: number }>()
  if (!(perMinute > 0)) return { take: () => ({ ok: true }) }
  return {
    take(key) {
      const t = now()
      const win = windows.get(key)
      if (!win || t - win.startedAt >= 60_000) {
        windows.set(key, { startedAt: t, count: 1 })
        return { ok: true }
      }
      if (win.count >= perMinute) {
        return {
          ok: false,
          retryAfterSec: Math.max(1, Math.ceil((win.startedAt + 60_000 - t) / 1000)),
        }
      }
      win.count += 1
      return { ok: true }
    },
  }
}

/** 每钩子每分钟的起跑上限（`DAGENTS_WEBHOOK_RATE_PER_MINUTE`；非法值回落缺省，0 = 关闭）。 */
export function webhookRatePerMinute(): number {
  const raw = process.env.DAGENTS_WEBHOOK_RATE_PER_MINUTE
  if (raw === undefined || raw.trim() === '') return DEFAULT_WEBHOOK_RATE_PER_MINUTE
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) {
    log.warn('DAGENTS_WEBHOOK_RATE_PER_MINUTE is not a non-negative number — using default', {
      value: raw,
    })
    return DEFAULT_WEBHOOK_RATE_PER_MINUTE
  }
  return Math.trunc(n)
}

export interface WebhookGuard {
  dedupe: DeliveryDeduper
  rate: RateLimiter
}

let guard: WebhookGuard | undefined

/** 进程内单例（首次使用时按当时的环境变量建限流器）。 */
export function webhookGuard(): WebhookGuard {
  guard ??= { dedupe: createDeliveryDeduper(), rate: createRateLimiter() }
  return guard
}

/** 测试用：丢弃进程内状态（幂等表 / 限流窗口），可覆盖参数。 */
export function resetWebhookGuard(
  opts: { ttlMs?: number; max?: number; perMinute?: number } = {},
): WebhookGuard {
  guard = {
    dedupe: createDeliveryDeduper(opts),
    rate: createRateLimiter({ perMinute: opts.perMinute ?? webhookRatePerMinute() }),
  }
  return guard
}
