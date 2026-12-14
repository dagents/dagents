/**
 * context-budget —— LLM 节点的上下文总预算分配器（2026-10-04 P1a）。
 *
 * 调研裁决（docs/context-management-research.md）：把「各块独立上限」升级为
 * 「总预算 + 取舍序」——dsh agent-instructions 的原则：宽泛的先丢、最特定
 * 的最后截。对 LLM 节点，各块的牺牲序（先丢 → 后保）：
 *
 *   上游合并输入（核心工作数据，头尾保真截断）
 *   → flow 上下文（特定）→ system+prompt+schema（常驻，不裁只如实标记超限）
 *
 * 字符制近似 token（ECC：散文 words×1.3 / 代码 chars÷4 的中庸近似——引擎
 * DB-free 不引 tokenizer）。每步裁剪都留对账标记，最终账目进节点输出
 * （span 可查），与 64KB 合并截断同一风格：不静默。
 */

export interface ContextBudgetAccounting {
  /** 本次组装的总预算（字符）。 */
  capChars: number
  /** 常驻块（system+prompt+schema）字符数——不裁。 */
  fixedChars: number
  /** flow 上下文注入字符数（含截断标记）。 */
  flowContextChars: number
  /** 上游输入注入字符数（含截断标记）。 */
  inputChars: number
  /** 常驻块自身超预算（诚实标记：这类超限裁上游输入无意义，需改节点配置）。 */
  overBudget: boolean
  /** 各步对账标记（进 span，审计用）。 */
  notes: string[]
}

export interface AssembleBudgetInput {
  /** 组装总预算（字符）。 */
  capChars: number
  /** 常驻：已解析的 system prompt 与 prompt 模板（不可裁）。 */
  systemPrompt: string
  prompt: string
  /** 常驻：输出契约的 JSON 序列化（不可裁，体积小）。 */
  schemaJson?: string
  /** flow 上下文（宿主已按自身子预算预裁，这里兜底）。 */
  flowContext?: string
  /** 上游合并输入文本（牺牲序第一：超限头尾保真截断）。 */
  inputText: string
}

export interface AssembleBudgetResult {
  /** 最终 user 消息正文（prompt + 预算内输入）。 */
  userContent: string
  /** flow 上下文注入块（空串 = 不注入）。 */
  flowContextBlock: string
  accounting: ContextBudgetAccounting
}

const numEnv = (name: string, fallback: number): number => {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}

/** LLM 节点组装总预算（字符）。节点级 `contextCap` 输入可覆盖。 */
export const DEFAULT_CONTEXT_CAP = (): number => numEnv('DAGENTS_LLM_NODE_CONTEXT_CAP', 131_072)

/**
 * 头尾保真截断（P1a 统一策略）：构建/测试类输出的结论在末尾（openworker
 * 洞察），纯保头会切掉判决——保头 60% + 对账标记 + 保尾 40%。
 */
export function tailPreservingTruncate(
  text: string,
  cap: number,
  label: string,
  notes?: string[],
): string {
  if (cap <= 0 || text.length <= cap) return text
  const head = Math.floor(cap * 0.6)
  const tail = Math.floor(cap * 0.4)
  notes?.push(`${label}: ${text.length} 字符超上限 ${cap}，保头 ${head} + 保尾 ${tail}`)
  return (
    text.slice(0, head) +
    `\n\n[${label}截断：全文 ${text.length} 字符，上限 ${cap}——中间省略约 ${text.length - head - tail} 字符]\n\n` +
    text.slice(text.length - tail)
  )
}

/** 按总预算组装 LLM 节点的上下文块（纯函数，单测钉语义）。 */
export function assembleUnderBudget(input: AssembleBudgetInput): AssembleBudgetResult {
  const notes: string[] = []
  const schemaChars = input.schemaJson?.length ?? 0
  // flow 上下文先计入常驻（宿主已预裁，这里只兜底防呆）
  const flowContextBlock =
    input.flowContext && input.flowContext.trim().length > 0
      ? `【流程上下文】\n${input.flowContext.trim()}`
      : ''
  const fixedChars =
    input.systemPrompt.length + input.prompt.length + schemaChars + flowContextBlock.length
  const overBudget = fixedChars > input.capChars
  if (overBudget) {
    notes.push(
      `常驻块（system+prompt+schema+flowContext）${fixedChars} 字符已超总预算 ${input.capChars}——` +
        `上游输入将不注入；请精简节点 prompt 或调大 contextCap`,
    )
  }

  // ── 牺牲序一：上游输入（头尾保真截断到剩余额度）──
  const remaining = input.capChars - fixedChars
  let inputText = input.inputText
  if (overBudget) {
    // 常驻已超限：输入不注入（裁它也救不了 system/prompt 的超限）
    if (inputText.length > 0) notes.push('上游输入因常驻块超预算未注入')
    inputText = ''
  } else if (inputText.length > 0 && remaining < inputText.length) {
    inputText = tailPreservingTruncate(inputText, Math.max(remaining, 0), '上游输入', notes)
  }

  const userContent = inputText.length > 0 ? `${input.prompt}\n\n${inputText}` : input.prompt

  return {
    userContent,
    flowContextBlock,
    accounting: {
      capChars: input.capChars,
      fixedChars,
      flowContextChars: flowContextBlock.length,
      inputChars: inputText.length,
      overBudget,
      notes,
    },
  }
}
