/**
 * token-usage.ts — 用量对象的加总单源（节点内多次调用、run 级 rollup 共用）。
 *
 * 此前 PlatformAgent 工具循环手写三键相加，把 `inputTokens`/`outputTokens`
 * 双命名、缓存 token 与成本全部丢在第二次调用之后——结果面板徽章读的恰好
 * 是被丢掉的那两个键。这里把「可加总的计数器」与「成本的诚实传播」定死：
 *
 *   - 计数器逐键相加，任一侧缺席按 0 计（键在两侧都缺席时不产出）；
 *   - `models` 按模型名合并，数值相加、`basis` 冲突记 `mixed`；
 *   - `cost` 只在**两侧都计价**时相加——任一有 token 的一侧未计价，整体
 *     即未计价（缺席）。部分价格不冒充全价。
 */
import type { ITokenCostBasis, ITokenModelUsage, ITokenUsage } from '../types/index.js'

/** 可加总的顶层计数器：双命名的输入/输出/合计 + 缓存两档。 */
const SUMMED_COUNTERS = [
  'prompt_tokens',
  'completion_tokens',
  'total_tokens',
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
] as const

const TOKEN_COUNTERS = [
  'prompt_tokens',
  'inputTokens',
  'completion_tokens',
  'outputTokens',
] as const

/** 单模型条目里可加总的计数器。 */
const MODEL_COUNTERS = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
] as const

function counter(u: Record<string, unknown> | null | undefined, key: string): number | undefined {
  const v = u?.[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/** 用量是否带 token（输入或输出任一侧 > 0；缓存-only 不算）。 */
export function hasTokenCounters(u: ITokenUsage | null | undefined): boolean {
  if (!u) return false
  const r = u as Record<string, unknown>
  return TOKEN_COUNTERS.some((k) => (counter(r, k) ?? 0) > 0)
}

/** 成本（USD）；未计价（缺席 / 非数 / 负数）→ null。 */
export function tokenUsageCost(u: ITokenUsage | null | undefined): number | null {
  const v = u?.cost
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
}

/** 两个 `basis` 合并：相同保留，不同记 mixed，只有一侧有则取之。 */
function mergeBasis(
  a: ITokenCostBasis | undefined,
  b: ITokenCostBasis | undefined,
): ITokenCostBasis | undefined {
  if (!a) return b
  if (!b) return a
  return a === b ? a : 'mixed'
}

function mergeModelEntry(
  a: ITokenModelUsage | undefined,
  b: ITokenModelUsage | undefined,
): ITokenModelUsage {
  const out: Record<string, unknown> = {}
  for (const key of MODEL_COUNTERS) {
    const av = counter(a as Record<string, unknown> | undefined, key)
    const bv = counter(b as Record<string, unknown> | undefined, key)
    if (av === undefined && bv === undefined) continue
    out[key] = (av ?? 0) + (bv ?? 0)
  }
  const aHas = a !== undefined && ((a.inputTokens ?? 0) > 0 || (a.outputTokens ?? 0) > 0)
  const bHas = b !== undefined && ((b.inputTokens ?? 0) > 0 || (b.outputTokens ?? 0) > 0)
  const aCost = modelCost(a)
  const bCost = modelCost(b)
  // 与顶层同规则：有 token 却未计价的一侧不产出 cost；两侧都没有金额也不凭空造 0。
  if (
    !(aHas && aCost === null) &&
    !(bHas && bCost === null) &&
    (aCost !== null || bCost !== null)
  ) {
    out.cost = (aCost ?? 0) + (bCost ?? 0)
  }
  const basis = mergeBasis(a?.basis, b?.basis)
  if (basis) out.basis = basis
  return out as unknown as ITokenModelUsage
}

/** 模型条目的成本（USD）；缺席 / 非数 / 负数 → null。 */
function modelCost(m: ITokenModelUsage | undefined): number | null {
  const v = m?.cost
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
}

function mergeModels(
  a: Record<string, ITokenModelUsage> | undefined,
  b: Record<string, ITokenModelUsage> | undefined,
): Record<string, ITokenModelUsage> | undefined {
  if (!a && !b) return undefined
  const out: Record<string, ITokenModelUsage> = {}
  for (const name of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
    out[name] = mergeModelEntry(a?.[name], b?.[name])
  }
  return out
}

/**
 * 逐键相加两份用量（见文件头的三条规则）。`acc` / `delta` 任一缺席即原样
 * 返回另一侧——调用点可以无条件 `acc = addTokenUsage(acc, delta)`。
 */
export function addTokenUsage(
  acc: ITokenUsage | undefined,
  delta: ITokenUsage | undefined,
): ITokenUsage | undefined {
  if (!delta) return acc
  if (!acc) return { ...delta }
  const a = acc as Record<string, unknown>
  const d = delta as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of SUMMED_COUNTERS) {
    const av = counter(a, key)
    const bv = counter(d, key)
    if (av === undefined && bv === undefined) continue
    out[key] = (av ?? 0) + (bv ?? 0)
  }
  const models = mergeModels(acc.models, delta.models)
  if (models) out.models = models
  // 成本：有 token 却未计价的一侧把整体拉成未计价（不产出 cost 键）；
  // 两侧都没有金额时同样不凭空造 0。
  const accPriced = !hasTokenCounters(acc) || tokenUsageCost(acc) !== null
  const deltaPriced = !hasTokenCounters(delta) || tokenUsageCost(delta) !== null
  if (
    accPriced &&
    deltaPriced &&
    (tokenUsageCost(acc) !== null || tokenUsageCost(delta) !== null)
  ) {
    out.cost = (tokenUsageCost(acc) ?? 0) + (tokenUsageCost(delta) ?? 0)
  }
  return out as ITokenUsage
}
