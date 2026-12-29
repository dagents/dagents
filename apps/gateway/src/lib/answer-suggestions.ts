/**
 * 挂起应答的推荐回答（2026-12-29，用户反馈「等待你的输入这个弹窗为什么没有推荐的选项？
 * 用户很懒的尽量提供选项，再提供其他可输入的输入框」）。
 *
 * humanInput 节点自己声明了 options 时，界面直接把它们摆成可点的卡片；没有声明时
 * （一句话生成 / 工厂产出的节点多半如此——问题是一段自由文本），此前只有一个空
 * 文本框。这里在人**打开应答面板时按需**生成几条完整的、可直接提交的回答，存进
 * checkpoint 的 `awaiting.suggestions`（只生成一次，重开不重算），界面摆成卡片：
 * 点一下填进输入框（可改），不点也能自己写。
 *
 * 为什么按需而不是挂起时就生成：没人来应答的挂起（通知没人点、24h 后超时）不该
 * 花这笔钱；生成失败只是没有推荐、不碰文本框（fail-open）。
 *
 * 每条推荐都是一份**完整的回答**而不是追问：第一条是「省事版」——用合理的示例 /
 * 缺省值把问题里的每一项都填上，用户不看也能继续。
 *
 * 依赖全注入（引擎调用 / 用量记账），单测不碰 CLI 与数据库。
 */
import { runQuery } from '@dagents/db'
import type { ITokenUsage } from '@dagents/workflow'
import { createLogger } from '@dagents/shared'
import { recordUsageEvent } from '../usage-events.js'
import { createCliLlmClient, createLlmClient } from '../routes/workflow-clients.js'
import type { GeneratorEngineChoice } from '../routes/flow-generator.js'
import { runStructuredLlm, type ParseVerdict, type StructuredMessage } from './structured-llm.js'

const log = createLogger({ svc: 'gateway:answer-suggestions' })

/** 推荐条数：够挑、又不让人比来比去。 */
export const SUGGESTION_COUNT = 3
/** 单条上限（字符）：推荐是「点一下就能交」的答案，不是小作文。 */
export const SUGGESTION_MAX_CHARS = 300
/** 喂给模型的上下文截断（运行输入可能很长）。 */
const CONTEXT_MAX_CHARS = 2000

export interface SuggestionContext {
  /** humanInput 节点的问题（已解析变量）。 */
  prompt: string
  /** 流程名（帮模型对齐语气与范围）；没有就不传。 */
  flowName?: string | null
  /** 这次运行的起始输入（用户最初说的那句话）。 */
  runInput?: string | null
}

export interface SuggestionEngineResult {
  text: string
  engineUsed: string
  usage?: ITokenUsage
  model?: string
}

export interface AnswerSuggestionDeps {
  /** 引擎调用（缺省：CLI 优先、HTTP provider 兜底，low 档）。`engine` 指定 provider 时
   *  直接打它（e2e 用它把模型钉在 Mock Provider 上——本机有 claude CLI 时不至于真花钱）。 */
  callEngine(
    messages: StructuredMessage[],
    engine?: GeneratorEngineChoice,
  ): Promise<SuggestionEngineResult>
  /** 用量记账（缺省写 usage_events；这次调用是真花钱）。 */
  recordUsage(event: {
    runId: string
    flowId: string
    model: string | null
    usage: ITokenUsage
    cost: number | null
  }): Promise<void>
}

const clip = (s: string | null | undefined, max: number): string =>
  s && s.length > max ? `${s.slice(0, max)}…` : (s ?? '')

/** 给模型的 system 规则（纯函数，便于单测钉住要点）。 */
export function buildSuggestionSystem(): string {
  return [
    '你在帮一个工作流里的「等待用户输入」节点准备推荐回答。用户很懒：希望点一下就能继续，不想对着空文本框想该写什么。',
    `请给出恰好 ${SUGGESTION_COUNT} 条候选回答。每一条都是**完整、具体、可以直接提交**的回答（不是反问、不是「请填写姓名」这类占位说明）。`,
    '要求：',
    '- 第 1 条是「省事版」：用合理的示例或常见缺省值把问题里的每一项都填上，让用户不看也能直接继续；',
    `- 其余各条彼此要有明显差异（不同取向 / 风格 / 范围），第 ${SUGGESTION_COUNT} 条可以是一个更省事或更大胆的选项；`,
    '- 用与问题相同的语言；问题分几项就按「项：值」用分号连起来；',
    `- 每条不超过 ${SUGGESTION_MAX_CHARS} 字；不要 Markdown、不要编号、不要解释；`,
    '- 只输出 JSON 对象：{"suggestions": ["…", "…", "…"]}（字符串数组，恰好 ' +
      String(SUGGESTION_COUNT) +
      ' 项）。',
  ].join('\n')
}

export function buildSuggestionMessages(ctx: SuggestionContext): StructuredMessage[] {
  const lines: string[] = []
  if (ctx.flowName) lines.push(`工作流：${clip(ctx.flowName, 200)}`)
  if (ctx.runInput) lines.push(`用户最初的要求：${clip(ctx.runInput, CONTEXT_MAX_CHARS)}`)
  lines.push(`节点向用户提出的问题：${clip(ctx.prompt, CONTEXT_MAX_CHARS)}`)
  return [
    { role: 'system', content: buildSuggestionSystem() },
    { role: 'user', content: lines.join('\n\n') },
  ]
}

/** 宽松取 JSON 本体：容忍 ```json 围栏与前后杂文（与生成器同款思路）。 */
function extractJson(text: string): unknown {
  const trimmed = text.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  const body = fenced ? fenced[1]! : trimmed
  try {
    return JSON.parse(body)
  } catch {
    const start = body.indexOf('{')
    const end = body.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

/** 解析 + 校验模型输出；不合格给出可喂回修复轮的错误清单。 */
export function parseSuggestions(text: string): ParseVerdict<string[]> {
  const raw = extractJson(text)
  const list = (raw as { suggestions?: unknown } | null)?.suggestions
  if (!Array.isArray(list))
    return { ok: false, errors: ['顶层必须是 {"suggestions": [...]}，suggestions 为字符串数组'] }
  const suggestions: string[] = []
  const errors: string[] = []
  for (const [i, item] of list.entries()) {
    if (typeof item !== 'string' || !item.trim()) {
      errors.push(`第 ${i + 1} 条不是非空字符串`)
      continue
    }
    const s = item.trim()
    if (s.length > SUGGESTION_MAX_CHARS)
      errors.push(`第 ${i + 1} 条超过 ${SUGGESTION_MAX_CHARS} 字`)
    else suggestions.push(s)
  }
  if (errors.length) return { ok: false, errors }
  if (suggestions.length === 0) return { ok: false, errors: ['一条推荐都没有'] }
  return { ok: true, value: suggestions.slice(0, SUGGESTION_COUNT) }
}

/** 已存进 checkpoint 的 suggestions 的读侧归一：形状不对当没有。 */
export function readStoredSuggestions(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null
  const items = raw.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
  return items.length ? items : null
}

/** 缺省引擎：CLI 优先、HTTP provider 兜底（与一句话生成同一条策略），low 档——
 *  这是个几十 token 的小活，要快。 */
export const answerSuggestionDeps: AnswerSuggestionDeps = {
  async callEngine(messages, engine) {
    if (engine?.kind === 'provider') {
      const model = engine.model ?? ''
      const http = await createLlmClient({ providerId: engine.providerId, model }).chat({
        model,
        messages,
        temperature: 0.8,
      })
      return { text: http.text, engineUsed: 'http', usage: http.usage, model: http.model }
    }
    // low 档：推荐不是推理题，交互式等待要快（medium 实测比 low 慢一个量级）
    try {
      const cli = await createCliLlmClient('claude').chat({
        model: '',
        messages,
        thinkingLevel: 'low',
      })
      return { text: cli.text, engineUsed: 'cli', usage: cli.usage, model: cli.model }
    } catch (cliErr) {
      log.warn('answer suggestions via CLI failed, trying HTTP provider', {
        error: String(cliErr),
      })
      try {
        const http = await createLlmClient().chat({ model: '', messages, temperature: 0.8 })
        return {
          text: http.text,
          engineUsed: 'cli-then-http',
          usage: http.usage,
          model: http.model,
        }
      } catch (httpErr) {
        throw new Error(
          `CLI：${String(cliErr).replace(/^Error:\s*/, '')}；HTTP：${String(httpErr).replace(/^Error:\s*/, '')}`,
        )
      }
    }
  },
  async recordUsage(event) {
    await recordUsageEvent({
      source: 'workflow_run',
      runId: event.runId,
      flowId: event.flowId,
      model: event.model,
      usage: event.usage,
      cost: event.cost,
    })
  },
}

/** 生成 + 一轮修复 + 记账。抛错 = 没有推荐（调用方 fail-open）。 */
export async function generateAnswerSuggestions(
  ctx: SuggestionContext,
  accounting: { runId: string; flowId: string },
  deps: AnswerSuggestionDeps = answerSuggestionDeps,
  engine?: GeneratorEngineChoice,
): Promise<string[]> {
  let usage: ITokenUsage | undefined
  let model: string | null = null
  const outcome = await runStructuredLlm({
    callEngine: async (messages) => {
      const result = await deps.callEngine(messages, engine)
      if (result.usage) usage = result.usage
      if (result.model) model = result.model
      return { text: result.text, engineUsed: result.engineUsed }
    },
    messages: buildSuggestionMessages(ctx),
    parse: parseSuggestions,
    repairInstruction: (errors) =>
      [
        '上一次的输出不合格：',
        ...errors.map((e) => `- ${e}`),
        `请重新输出：恰好 ${SUGGESTION_COUNT} 条、每条不超过 ${SUGGESTION_MAX_CHARS} 字，只输出 JSON 本体。`,
      ].join('\n'),
    maxRepairRounds: 1,
    onRepair: ({ round, errors }) => log.info('answer suggestions repair round', { round, errors }),
  })
  // 记账与成败无关：token 已经花了（失败路径上 usage 若已附着也照记）
  if (usage) {
    await deps
      .recordUsage({
        runId: accounting.runId,
        flowId: accounting.flowId,
        model,
        usage,
        cost: usage.cost ?? null,
      })
      .catch((err) => log.warn('answer suggestion usage record failed', { error: String(err) }))
  }
  if (!outcome.ok) throw new Error(`模型没给出合格的推荐：${outcome.errors.join('；')}`)
  log.info('answer suggestions generated', {
    runId: accounting.runId,
    engineUsed: outcome.engineUsed,
    repairRounds: outcome.repairRounds,
    count: outcome.value.length,
  })
  return outcome.value
}

/** 把推荐写进 checkpoint 的 awaiting（jsonb 合并）；只在仍是 awaiting_input 时写——
 *  期间用户已经自己答了就不去碰它。返回是否写入。 */
export async function storeCheckpointSuggestions(
  runId: string,
  suggestions: string[],
): Promise<boolean> {
  const { records } = await runQuery<{ run_id: string }>(
    `UPDATE run_checkpoints
        SET awaiting = awaiting || $2::jsonb, updated_at = NOW()
      WHERE run_id = $1::uuid AND status = 'awaiting_input' AND awaiting IS NOT NULL
      RETURNING run_id`,
    [runId, JSON.stringify({ suggestions })],
  )
  return records.length > 0
}

/** 流程名（推荐上下文用）；查不到给 null。 */
export async function loadFlowName(flowId: string): Promise<string | null> {
  try {
    const { records } = await runQuery<{ name: string }>(
      `SELECT name FROM flows WHERE id = $1::uuid`,
      [flowId],
    )
    return records[0]?.name ?? null
  } catch {
    return null
  }
}

// 进程内去重：同一 run 两个标签页同时打开应答面板，只生成一次
const inflight = new Map<string, Promise<string[]>>()

export function suggestionsInFlight(
  runId: string,
  start: () => Promise<string[]>,
): Promise<string[]> {
  const running = inflight.get(runId)
  if (running) return running
  const p = start().finally(() => {
    inflight.delete(runId)
  })
  inflight.set(runId, p)
  return p
}

export function resetSuggestionInFlightForTests(): void {
  inflight.clear()
}
