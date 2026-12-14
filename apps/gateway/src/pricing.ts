/**
 * pricing.ts — 多厂商模型价格基线（USD per 1M tokens）+ 覆写 + 厂商上报。
 *
 * docs/product-architecture.md AD-3 / 方案 D：「价格 = 代码常量基线 +
 * 覆写，不建独立价格表」。本模块是 gateway 内唯一的计价单源：
 *   1. `DAGENTS_PRICE_OVERRIDES` 环境变量 JSON 覆写（启动时解析一次，
 *      优先于一切 —— v1 刻意不加 llm_providers 列避免 migration）；
 *      `priceModelUsage` 的 `override` 参数是它的调用粒度版（优先级最高）；
 *   2. **厂商上报金额**（`usage.costUsd`）：claude CLI 的结果帧自带
 *      `modelUsage[model].costUSD`——厂商按真实模型、缓存档位算好的数，
 *      比任何人手维护的表都准，也不会随模型更新过期；
 *   3. `MODEL_PRICES` 代码常量基线，只在前两者都没有时兜底。
 *
 * 「诚实不造假」原则：三者都没有 → `undefined`（priced=false，token 照记），
 * 绝不拿别家价格折算。表内数值只是基线锚点：Anthropic 新模型的牌价
 * 变动频繁且官方定价页有地区限制，本表刻意保持小而可溯源——CLI 路径的
 * 真值走厂商上报，用户对任何模型都有覆写这个旋钮。
 *
 * 2026-12 案例盈利轮接通生产调用：此前本模块只有单测调用，全库 1382 条
 * 用量记录 0 条计价、runs.cost 恒 0。
 */
import { createLogger } from '@dagents/shared'

const log = createLogger({ svc: 'gateway:pricing' })

/** Per-model unit price, USD per 1M tokens. */
export interface ModelPrice {
  /** Input (prompt) tokens, USD per 1M. */
  input: number
  /** Output (completion) tokens, USD per 1M. */
  output: number
  /** 缓存读 token 单价；缺省按 `input` 计（估算上界）。 */
  cacheRead?: number
  /** 缓存写 token 单价；缺省按 `input` 计（估算）。 */
  cacheWrite?: number
}

/** 成本来源：reported = 厂商上报；override = 用户覆写；table = 内置价格表估算。 */
export type CostBasis = 'reported' | 'override' | 'table'

/** 一次模型用量的计价结果。 */
export interface PricedUsage {
  cost: number
  basis: CostBasis
}

/**
 * Reference price table (USD per 1M tokens), keyed by model name.
 *
 * ⚠️ 参考价，可被覆写校正（DAGENTS_PRICE_OVERRIDES / priceModelUsage 的
 * override 参数），且只在执行侧没有厂商金额时兜底。非表内模型不套用
 * 任何价格。Anthropic 缓存档位按官方口径（读 = 输入价 ×10%，写 = 输入价
 * ×125%）随行给出。
 */
export const MODEL_PRICES: Record<string, ModelPrice> = {
  // ── Anthropic（原 inline-executor ANTHROPIC_MODEL_PRICES 迁移至此） ──
  'claude-sonnet-4-20250514': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-opus-4-20250514': { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-haiku-3-5': { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1.0 },
  // Short aliases for CLI --model flag
  sonnet: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  opus: { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  haiku: { input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1.0 },
  // claude CLI 2.1.326 实测反推（2026-12）：结果帧上报 12035 入 / 2 出 =
  // $0.060225 = 12035×5e-6 + 2×25e-6。缓存档位未实测，缺省按输入价。
  'claude-opus-5': { input: 5, output: 25 },

  // ── OpenAI（参考价，可被覆写校正） ──
  'gpt-4o': { input: 2.5, output: 10 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },

  // ── DeepSeek（参考价，可被覆写校正；缓存命中价未计入） ──
  'deepseek-chat': { input: 0.27, output: 1.1 },
  'deepseek-reasoner': { input: 0.55, output: 2.19 },

  // ── Moonshot（参考价，可被覆写校正） ──
  'kimi-k2-0711-preview': { input: 0.6, output: 2.5 },
  'moonshot-v1-8k': { input: 1.65, output: 1.65 },
  'moonshot-v1-32k': { input: 3.3, output: 3.3 },

  // ── Qwen / 通义千问（参考价，可被覆写校正） ──
  'qwen-max': { input: 1.6, output: 6.4 },
  'qwen-plus': { input: 0.4, output: 1.2 },
  'qwen-turbo': { input: 0.05, output: 0.2 },
}

function isPrice(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0
}

/** 读一条价格（基线常量或覆写 JSON 值），缺省字段不补——缺省语义在计价时统一处理。 */
function readPrice(raw: unknown): ModelPrice | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { input, output, cacheRead, cacheWrite } = raw as Record<string, unknown>
  if (!isPrice(input) || !isPrice(output)) return undefined
  return {
    input,
    output,
    ...(isPrice(cacheRead) ? { cacheRead } : {}),
    ...(isPrice(cacheWrite) ? { cacheWrite } : {}),
  }
}

/**
 * Parse a `DAGENTS_PRICE_OVERRIDES`-style JSON string into a model→price map.
 *
 * Expected shape: `{"model-name":{"input":1,"output":2,"cacheRead":0.1,"cacheWrite":1.25}}`
 * （USD per 1M tokens；两个缓存档位可选）. Bad JSON or malformed entries are
 * logged + ignored（坏 JSON 不崩，只是覆写不生效，落回下一档）. Exported
 * for unit tests.
 */
export function parsePriceOverrides(raw: string | undefined): Record<string, ModelPrice> {
  if (!raw || raw.trim().length === 0) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    log.warn('DAGENTS_PRICE_OVERRIDES is not valid JSON — ignoring overrides', {
      error: err instanceof Error ? err.message : String(err),
    })
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    log.warn('DAGENTS_PRICE_OVERRIDES is not a JSON object — ignoring overrides')
    return {}
  }
  const overrides: Record<string, ModelPrice> = {}
  for (const [model, price] of Object.entries(parsed as Record<string, unknown>)) {
    const read = readPrice(price)
    if (!read) {
      log.warn('DAGENTS_PRICE_OVERRIDES entry has invalid price — skipping', { model })
      continue
    }
    overrides[model] = read
  }
  return overrides
}

/** Env-level overrides, parsed once at module load（启动时解析一次）. */
const ENV_PRICE_OVERRIDES: Record<string, ModelPrice> = parsePriceOverrides(
  process.env.DAGENTS_PRICE_OVERRIDES,
)

/**
 * 同一个模型在野外的几种写法，按「越靠前越具体」排列：
 *   `anthropic/claude-sonnet-4-5[1m]` → `claude-sonnet-4-5[1m]`
 *   → `claude-sonnet-4-5`；日期快照 `claude-sonnet-4-5-20250929`
 *   → `claude-sonnet-4-5`。价格只挂在族名上，快照与窗口后缀不应漏价。
 */
export function modelKeyCandidates(model: string): string[] {
  const out: string[] = [model]
  const noBracket = model.replace(/\[[^\]]*\]$/, '')
  const noDate = noBracket.replace(/-\d{8}$/, '')
  const bare = noDate.replace(/^[A-Za-z0-9][A-Za-z0-9._-]*\//, '')
  for (const key of [noBracket, noDate, bare]) {
    if (!out.includes(key)) out.push(key)
  }
  return out
}

function findPrice(model: string, table: Record<string, ModelPrice>): ModelPrice | undefined {
  for (const key of modelKeyCandidates(model)) {
    const hit = table[key]
    if (hit) return hit
  }
  return undefined
}

/** 价格表估算（缓存档位缺省按输入价——见 ModelPrice 字段注释）。 */
function tableCost(price: ModelPrice, u: TokenCounts): number {
  const cacheRead = u.cacheReadTokens > 0 ? (price.cacheRead ?? price.input) : 0
  const cacheWrite = u.cacheWriteTokens > 0 ? (price.cacheWrite ?? price.input) : 0
  return (
    (u.inputTokens * price.input +
      u.outputTokens * price.output +
      u.cacheReadTokens * cacheRead +
      u.cacheWriteTokens * cacheWrite) /
    1_000_000
  )
}

interface TokenCounts {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

function tokenCounts(u: ModelTokenUsage): TokenCounts | null {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  const counts = {
    inputTokens: n(u.inputTokens),
    outputTokens: n(u.outputTokens),
    cacheReadTokens: n(u.cacheReadTokens),
    cacheWriteTokens: n(u.cacheWriteTokens),
  }
  const any =
    counts.inputTokens + counts.outputTokens + counts.cacheReadTokens + counts.cacheWriteTokens > 0
  return any ? counts : null
}

/** 计价输入：一个模型的 token 用量（contracts `TokenUsage` 的结构子集）。 */
export interface ModelTokenUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  /** 厂商上报金额（USD）；适配器从 CLI 结果帧透传。 */
  costUsd?: number
}

/**
 * 给一个模型的用量计价。优先级：调用方 override → 环境覆写（都记
 * `override`）→ 厂商上报金额（`reported`）→ 内置价格表（`table`）。
 * 返回 `undefined` = 无法诚实计价（无 token / 无模型身份 / 三档都没有）。
 */
export function priceModelUsage(
  model: string | undefined,
  usage: ModelTokenUsage | undefined | null,
  override?: Record<string, ModelPrice>,
): PricedUsage | undefined {
  if (!model || !usage) return undefined
  const counts = tokenCounts(usage)
  if (!counts) return undefined
  const explicit = override ? findPrice(model, override) : undefined
  const fromEnv = findPrice(model, ENV_PRICE_OVERRIDES)
  const userPrice = explicit ?? fromEnv
  if (userPrice) return { cost: tableCost(userPrice, counts), basis: 'override' }
  const reported = usage.costUsd
  if (isPrice(reported) && reported > 0) return { cost: reported, basis: 'reported' }
  const base = findPrice(model, MODEL_PRICES)
  if (base) return { cost: tableCost(base, counts), basis: 'table' }
  log.debug('priceModelUsage: unpriced model', { model })
  return undefined
}

/**
 * Compute USD cost from token usage and model name（兼容入口：只带输入/输出
 * 两项计数、只取金额）。Lookup order 见 {@link priceModelUsage}。Returns
 * `undefined` when usage is missing, all-zero, or the model cannot be priced —
 * so we never silently report a wrong cost for unlisted models.
 */
export function computeCost(
  usage: { inputTokens?: number; outputTokens?: number } | undefined | null,
  model?: string,
  override?: Record<string, ModelPrice>,
): number | undefined {
  return priceModelUsage(model, usage, override)?.cost
}
