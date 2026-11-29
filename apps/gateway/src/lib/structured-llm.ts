/**
 * 结构化 LLM 调用的单源修复循环（2026-11 协作收敛）。
 *
 * 「调用引擎 → 解析校验 → 失败则把错误清单喂回去修复 → 显式失败」这套
 * 循环此前在 flow-generator（工作流生成）与 agent-factory（协作方案 /
 * AI 点将）各手写一份，形状相同、上限相同。此处收敛为一份：调用方只提供
 * 解析器与修复指令文案。
 *
 * 引擎调用抛错**不在这里吞**——调用方按各自的语义映射成 `stage: 'llm'`
 * 的失败（保持显式失败不静默降级的约定）。
 */

export interface StructuredMessage {
  role: string
  content: string
}

export type ParseVerdict<T> = { ok: true; value: T } | { ok: false; errors: string[] }

export interface RunStructuredLlmArgs<T> {
  /** 引擎调用（调用方决定引擎策略：CLI 优先 / provider / agent）。 */
  callEngine: (messages: StructuredMessage[]) => Promise<{ text: string; engineUsed: string }>
  messages: StructuredMessage[]
  /** 解析 + 校验：`ok` 即成功；否则 `errors` 进修复轮。 */
  parse: (text: string) => ParseVerdict<T>
  /** 修复指令（把错误清单喂回引擎）。 */
  repairInstruction: (errors: string[]) => string
  /** 修复轮上限，缺省 1（一轮修复 + 复检）。 */
  maxRepairRounds?: number
  /** 修复轮观测钩子（日志 / 埋点）。 */
  onRepair?: (info: { round: number; errors: string[] }) => void
}

export type StructuredLlmOutcome<T> =
  | {
      ok: true
      value: T
      engineUsed: string | null
      repairRounds: number
      /** 最后一次引擎原始输出（调用方做预览 / 埋点）。 */
      rawText: string
    }
  | {
      ok: false
      errors: string[]
      engineUsed: string | null
      repairRounds: number
      rawText: string
    }

/** 回传给修复轮的上一轮输出截断长度。 */
const REPAIR_ECHO_LIMIT = 8000
const DEFAULT_MAX_REPAIR_ROUNDS = 1

export async function runStructuredLlm<T>(
  args: RunStructuredLlmArgs<T>,
): Promise<StructuredLlmOutcome<T>> {
  const maxRepairRounds = args.maxRepairRounds ?? DEFAULT_MAX_REPAIR_ROUNDS
  let messages = args.messages
  let engineUsed: string | null = null
  let rawText = ''
  let repairRounds = 0

  const gen = await args.callEngine(messages)
  engineUsed = gen.engineUsed
  rawText = gen.text
  let verdict = args.parse(rawText)

  while (!verdict.ok && repairRounds < maxRepairRounds) {
    repairRounds += 1
    args.onRepair?.({ round: repairRounds, errors: verdict.errors })
    messages = [
      ...messages,
      { role: 'assistant', content: rawText.slice(0, REPAIR_ECHO_LIMIT) },
      { role: 'user', content: args.repairInstruction(verdict.errors) },
    ]
    const repaired = await args.callEngine(messages)
    engineUsed = repaired.engineUsed
    rawText = repaired.text
    verdict = args.parse(rawText)
  }

  return verdict.ok
    ? { ok: true, value: verdict.value, engineUsed, repairRounds, rawText }
    : { ok: false, errors: verdict.errors, engineUsed, repairRounds, rawText }
}

/**
 * 修复指令文案（三处修复循环共用）：编号错误清单 + 「只输出 JSON 本体」。
 * `subject` 是产物名（工作流 / 协作方案 / 点将结果），进首句与重出指令。
 */
export function buildStructuredRepairInstruction(errors: string[], subject: string): string {
  return [
    `你刚才生成的${subject} JSON 未通过平台校验，问题清单：`,
    ...errors.map((e, i) => `${i + 1}. ${e}`),
    '',
    `请修复以上所有问题，重新输出完整的${subject} JSON。只输出 JSON 本体，不要 markdown 代码围栏，不要解释。`,
  ].join('\n')
}
