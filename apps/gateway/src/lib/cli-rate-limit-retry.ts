/**
 * cli-rate-limit-retry —— CLI 调用撞到模型侧限流时的等待重试策略（案例盈利轮 R9）。
 *
 * 8 路并行实测：模型代理对账户限速（HTTP 429 / [1302] 速率限制），一期在调研阶段
 * 整期作废——CLI 自己重试几次后放弃，错误一路冒到节点。HTTP 路径早有 fetch-retry
 * （429/5xx 指数退避 + jitter），CLI 路径此前没有对应物。本模块只做策略（分类 +
 * 预算 + 退避，复用 fetch-retry 的 backoffDelayMs），执行在 workflow-clients 的 CLI
 * 客户端：非流式 chat 整段重跑；流式 chatStream 只在还没吐出任何增量前重试
 * （已 yield 后重跑会重复输出，同 HTTP 流式的既有取舍）。
 *
 * 重跑意味着失败那次已经烧掉的 token 白花——所以只对限流重试，且预算有限；
 * 失败尝试的用量由调用方累进最终账单，不丢账。等待期间外部 signal 触发立即中断。
 */
import { backoffDelayMs } from './fetch-retry.js'

/**
 * 模型侧限流的错误文本：HTTP 429 与各家代理的限速 / 过载措辞。宁可漏判也不
 * 误判——超时、鉴权失败、配置错误重试无意义。
 */
const RATE_LIMIT_RE = /\b429\b|rate[\s_-]?limit|速率限制|请求过于频繁|too many requests|overloaded/i

export function isRateLimitError(message: string | null | undefined): boolean {
  return !!message && RATE_LIMIT_RE.test(message)
}

export interface RateLimitRetryPolicy {
  /** 首次失败之后最多再试几次；0 = 不重试。 */
  maxRetries: number
  /** 首次重试前的基准等待（毫秒），之后指数翻倍。 */
  baseDelayMs: number
  /** 单次等待上限（毫秒）。 */
  maxDelayMs: number
}

const numEnv = (name: string, fallback: number): number => {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

/**
 * 每次调用时读 env（同 fetch-retry 的读法）：`DAGENTS_CLI_RATE_LIMIT_RETRIES` 缺省 3，
 * 设 0 关闭；`DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS` 缺省 20 秒。限流是账户级的，等
 * 1 秒没用——基准比 HTTP 路径（800 毫秒）长得多。
 */
export function rateLimitRetryPolicy(): RateLimitRetryPolicy {
  const raw = process.env.DAGENTS_CLI_RATE_LIMIT_RETRIES
  const parsed = raw === undefined || raw === '' ? 3 : Number(raw)
  return {
    maxRetries: Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 3,
    baseDelayMs: numEnv('DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS', 20_000),
    maxDelayMs: 120_000,
  }
}

/**
 * 第 `retriesDone + 1` 次重试前应等待的毫秒数；不是限流、或预算已用尽 → null。
 * `retriesDone` = 已经重试过的次数（首次失败后为 0）。
 */
export function rateLimitBackoffMs(err: unknown, retriesDone: number): number | null {
  const message = err instanceof Error ? err.message : String(err ?? '')
  if (!isRateLimitError(message)) return null
  const policy = rateLimitRetryPolicy()
  if (retriesDone >= policy.maxRetries) return null
  return backoffDelayMs(retriesDone + 1, policy.baseDelayMs, policy.maxDelayMs)
}
