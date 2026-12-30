/**
 * usage-report.ts — 一次 LLM 调用的用量报告（节点 usage 对象的唯一起点）。
 *
 * 把「按模型分列的 token 用量」折成引擎认识的 `ITokenUsage`：平铺合计 +
 * `models` 明细 + `cost`。CLI 与 HTTP 两条路径都经这里出门，下游（span /
 * usage_events / runs.cost / 账单页）才看到同一副形状。
 *
 *   - **真实模型**：此前 CLI 路径把所有模型抹平成一个合成名 `cli:<kind>`
 *     ——价格表无从下手，主路径永远「未计价」。现在按 modelUsage 的键
 *     （claude 结果帧的 canonical model）逐模型计价，`model` 回传 token
 *     最多的那个作为本次调用的 resolvedModel。
 *   - **成本的诚实传播**：任一有 token 的模型未计价 → 整次调用不带 `cost`
 *     （`addTokenUsage` 规则）——部分价格不冒充全价。
 *   - 平铺计数保持既有口径：`inputTokens` 只含未命中缓存的输入，缓存两档
 *     单列（不进 total_tokens，token 预算口径不变）。
 */
import type { TokenUsage } from '@dagents/contracts'
import { addTokenUsage, tokenUsageCost, type ITokenUsage } from '@dagents/workflow'
import { priceModelUsage } from '../pricing.js'

export interface UsageReport {
  /** 无任何 token 活动时为 undefined（调用方据此不产出 usage）。 */
  usage: ITokenUsage | undefined
  /** 全部模型都有价格时的合计成本（USD）；否则 null。 */
  cost: number | null
  priced: boolean
  /** 主模型（token 最多的真实模型）；无 token 活动时缺席。 */
  model?: string
}

const num = (v: number | undefined): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0

/** CLI 路径入口：适配器上报的 `Record<model, TokenUsage>`。 */
export function buildUsageReport(
  byModel: Record<string, TokenUsage> | null | undefined,
): UsageReport {
  let usage: ITokenUsage | undefined
  let priced = true
  let primary: { model: string; tokens: number } | undefined
  let anyActivity = false
  for (const [model, raw] of Object.entries(byModel ?? {})) {
    if (!model || !raw) continue
    const inputTokens = num(raw.inputTokens)
    const outputTokens = num(raw.outputTokens)
    const cacheReadTokens = num(raw.cacheReadTokens)
    const cacheWriteTokens = num(raw.cacheWriteTokens)
    const activity = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
    if (activity === 0) continue
    anyActivity = true
    const result = priceModelUsage(model, raw)
    if (!result) priced = false
    usage = addTokenUsage(usage, {
      prompt_tokens: inputTokens,
      completion_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens,
      inputTokens,
      outputTokens,
      ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
      ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
      ...(result ? { cost: result.cost } : {}),
      models: {
        [model]: {
          inputTokens,
          outputTokens,
          ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
          ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
          ...(result ? { cost: result.cost, basis: result.basis } : {}),
        },
      },
    })
    if (!primary || activity > primary.tokens) primary = { model, tokens: activity }
  }
  if (!anyActivity || !usage) {
    // 零 token：不产出 usage（与适配器「无 token 不报」一致）。
    return { usage: undefined, cost: null, priced: false }
  }
  const cost = priced ? tokenUsageCost(usage) : null
  return {
    usage,
    cost,
    priced: priced && cost !== null,
    ...(primary ? { model: primary.model } : {}),
  }
}

/**
 * HTTP 路径入口：OpenAI 形态的单模型用量（`/v1/chat/completions` 的
 * `usage` 块）。保留 snake_case 原样（HTTP span 的既有形状），只追加
 * `cost` 与 `models`；没有模型身份（model 为空）时无法计价。
 */
export function priceOpenAiUsage(
  model: string | undefined,
  usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined,
): ITokenUsage | undefined {
  if (!usage) return undefined
  const promptTokens = num(usage.prompt_tokens)
  const completionTokens = num(usage.completion_tokens)
  if (usage.prompt_tokens === undefined && usage.completion_tokens === undefined) return undefined
  const result = model
    ? priceModelUsage(model, { inputTokens: promptTokens, outputTokens: completionTokens })
    : undefined
  return {
    prompt_tokens: usage.prompt_tokens,
    completion_tokens: usage.completion_tokens,
    total_tokens: usage.total_tokens ?? promptTokens + completionTokens,
    ...(result
      ? {
          cost: result.cost,
          models: {
            [model!]: {
              inputTokens: promptTokens,
              outputTokens: completionTokens,
              cost: result.cost,
              basis: result.basis,
            },
          },
        }
      : {}),
  }
}
