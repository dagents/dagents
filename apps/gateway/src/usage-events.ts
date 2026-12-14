/**
 * usage-events.ts — `usage_events` 追加式账单写入器（AD-3 / 方案 D）。
 *
 * docs/product-architecture.md AD-3：usage_events 是成本账单的**唯一真相源**
 * —— workflow run 每次执行收尾写一条（续跑/应答的每个执行段各写各的），
 * 账单页只读此表（已移除的 chat / dispatch 路径留下的历史行仍在表里，
 * source 类型与表 CHECK 约束保留其值）。设计要点：
 *
 *   - **不造假**：单价未知时 `cost=NULL` + `priced=false`（token 照记），
 *     绝不拿别家价格折算。
 *   - **埋点不反噬主流程**：`recordUsageEvent` 的任何失败只 log.warn，
 *     永不向上抛 —— 执行本身的结果不受记账影响。
 *   - **usage 全空跳过**：没有任何 token 的终态（纯本地节点 / 未起 LLM）
 *     不产生账单事件，避免虚增事件数。
 *   - **单一命名**：落库的 usage 块只写 camelCase（`inputTokens` /
 *     `outputTokens` + 缓存两档 + `models` + `cost`）。节点 tokens 是双命名
 *     并存，聚合时按「任一命名取值」而不是逐键相加——此前逐键相加把
 *     CLI run 的账记成了真实用量的 2 倍（实测：span 合计 16.6 万，账单
 *     33.3 万）。
 *   - 无外键（仓库现状：运行时 raw SQL + 跨域松散引用），引用列可空；
 *     非 UUID 的 run_id（x-run-id 自定义头）会被置 NULL 而非报错。
 */
import { randomUUID } from 'node:crypto'
import { runQuery } from '@dagents/db'
import { createLogger } from '@dagents/shared'
import {
  addTokenUsage,
  tokenUsageCost,
  type ITokenModelUsage,
  type ITokenUsage,
} from '@dagents/workflow'
import { UUID_RE } from './lib/http.js'

const log = createLogger({ svc: 'gateway:usage-events' })

/** usage_events.source 的三种来源（与表 CHECK 约束一致）。 */
export type UsageEventSource = 'chat' | 'workflow_run' | 'dispatch_task'

/** `recordUsageEvent` 参数。`usage` 为 token 用量结构（flat TokenUsage）。 */
export interface UsageEventParams {
  source: UsageEventSource
  chatId?: string | null
  runId?: string | null
  taskId?: string | null
  agentId?: string | null
  flowId?: string | null
  model?: string | null
  usage: object
  /** 实测/估算成本（USD）；null 或缺省 = 单价未知（priced=false）。 */
  cost?: number | null
}

/** Pass through valid UUIDs; anything else (incl. non-uuid x-run-id) → null. */
function uuidOrNull(id: string | null | undefined): string | null {
  return id && UUID_RE.test(id) ? id : null
}

/**
 * Read one counter off a usage blob, tolerating both the contracts shape
 * (`inputTokens`) and the OpenAI shape (`prompt_tokens`). 双命名并存且值相同
 * —— 取第一个在场的正数，**不求和**（求和 = 翻倍记账）。
 */
function tok(usage: Record<string, unknown>, keys: [string, string]): number {
  for (const key of keys) {
    const v = usage[key]
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
  }
  return 0
}

/**
 * True when the usage blob carries at least one non-zero token counter.
 * Used by {@link recordUsageEvent} to skip token-less terminal states.
 */
export function hasTokens(usage: object | null | undefined): boolean {
  if (!usage || typeof usage !== 'object') return false
  const u = usage as Record<string, unknown>
  return (
    tok(u, ['inputTokens', 'prompt_tokens']) > 0 ||
    tok(u, ['outputTokens', 'completion_tokens']) > 0
  )
}

/**
 * Append one `usage_events` row (AD-3). Best-effort telemetry: DB failures are
 * logged at warn and swallowed — never let billing break an execution path.
 */
export async function recordUsageEvent(params: UsageEventParams): Promise<void> {
  if (!hasTokens(params.usage)) {
    log.debug('usage_event skipped: no tokens', { source: params.source })
    return
  }
  const priced = params.cost != null && Number.isFinite(params.cost) && params.cost >= 0
  try {
    await runQuery(
      `INSERT INTO usage_events
         (id, source, chat_id, run_id, task_id, agent_id, flow_id, model, usage, cost, priced)
       VALUES ($1::uuid, $2, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7, $8, $9::jsonb, $10, $11)`,
      [
        randomUUID(),
        params.source,
        uuidOrNull(params.chatId),
        uuidOrNull(params.runId),
        uuidOrNull(params.taskId),
        uuidOrNull(params.agentId),
        params.flowId ?? null,
        params.model ?? null,
        JSON.stringify(params.usage),
        priced ? params.cost : null,
        priced,
      ],
    )
  } catch (err) {
    log.warn('record usage_event failed (non-fatal)', {
      source: params.source,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

// ─── 纯聚合（exported for unit tests, no DB) ─────────────────────────────

/** 落库的 usage 块形状：单一命名（camelCase）的平铺合计 + 按模型明细。 */
export interface FlatUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  /** 按真实模型的用量明细（含各自成本与来源）。 */
  models?: Record<string, ITokenModelUsage>
  /** 合计成本（USD）；仅当全部 token 节点都计价时出现。 */
  cost?: number
}

/** Rollup of one workflow run's executed nodes (usage + honest cost). */
export interface RunUsageRollup {
  usage: FlatUsage
  /** Sum of node-reported costs; null when any LLM node had no price. */
  cost: number | null
  /** True iff every token-bearing node reported a cost. */
  priced: boolean
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/**
 * Aggregate a workflow run's `executedNodes` into one billing usage blob
 * (方案 D b 路径)。Node `tokens` may use either shape（workflow 的
 * ITokenUsage 是 prompt_tokens/completion_tokens，适配器上报是
 * inputTokens/outputTokens —— 任一命名取值）。Cost: sum node costs when
 * every token-bearing node has one; a token-bearing node without cost → 整单
 * priced=false + cost=null（部分价格不冒充全价）。缓存 token 与 `models`
 * 明细随 `addTokenUsage` 合并。
 */
export function aggregateExecutedNodesUsage(
  nodes: ReadonlyArray<{ tokens?: Record<string, unknown> | null; cost?: number | null }>,
): RunUsageRollup {
  let usage: ITokenUsage | undefined
  let sawTokens = false
  for (const n of nodes) {
    const t = n.tokens
    if (!t || typeof t !== 'object') continue
    const input = tok(t, ['inputTokens', 'prompt_tokens'])
    const output = tok(t, ['outputTokens', 'completion_tokens'])
    if (!(input > 0 || output > 0)) continue
    sawTokens = true
    const cacheRead = tok(t, ['cacheReadTokens', 'cache_read_tokens'])
    const cacheWrite = tok(t, ['cacheWriteTokens', 'cache_creation_tokens'])
    const nodeCost =
      typeof n.cost === 'number' && Number.isFinite(n.cost) && n.cost >= 0 ? n.cost : undefined
    const models = isRecord(t.models) ? (t.models as Record<string, ITokenModelUsage>) : undefined
    usage = addTokenUsage(usage, {
      inputTokens: input,
      outputTokens: output,
      ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
      ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
      ...(nodeCost !== undefined ? { cost: nodeCost } : {}),
      ...(models ? { models } : {}),
    })
  }
  if (!sawTokens || !usage)
    return { usage: { inputTokens: 0, outputTokens: 0 }, cost: null, priced: false }
  const cost = tokenUsageCost(usage)
  return { usage: usage as FlatUsage, cost, priced: cost !== null }
}

/**
 * rollup 主模型（R8 §3.6(c)，AC-R8-4）：用量最大节点的 resolvedModel——
 * usage_events.model 的填充值。CLI 节点的 resolvedModel 现在是真实主模型
 * （此前是合成名 `cli:<kind>`，价格表无从下手）。无 resolvedModel 的 run
 * 返回 null（未起 LLM / 旧引擎节点未透传）。
 */
export function rollupPrimaryModel(
  nodes: ReadonlyArray<{ resolvedModel?: string; tokens?: Record<string, unknown> | null }>,
): string | null {
  let best: { model: string; tokens: number } | null = null
  for (const n of nodes) {
    if (!n.resolvedModel) continue
    const t = n.tokens
    const spent =
      t && typeof t === 'object'
        ? tok(t, ['inputTokens', 'prompt_tokens']) + tok(t, ['outputTokens', 'completion_tokens'])
        : 0
    if (!best || spent > best.tokens) best = { model: n.resolvedModel, tokens: spent }
  }
  return best?.model ?? null
}
