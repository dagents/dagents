/**
 * `/api/v1/agent-factory/*` — 智能体工厂：圈选一批智能体，自由组织成专属协作工作流。
 *
 * 智能体协作的两条静态/动态路径（2026-11 协作收敛）：
 *   - 模板中心（flow-templates，含「团队」分类）：成熟剧本开箱即用，成员与步骤写死；
 *   - 智能体工厂（本路由）：用户**圈批**智能体（人格库未启用的自动启用）+ 任务
 *     描述 → LLM 产出**结构化协作方案**（分工策略 / 阶段 / 并行分组 / 人工验收
 *     关 / 优化建议）→ 方案**确定性编译**为 FlowData（不靠 LLM 画图，结构零失效）
 *     → 控制台可带反馈反复修订（不断优化），满意后走标准 POST /workflows 落库。
 *
 * 设计要点：
 *   1. plan-first：LLM 只产出方案 JSON（stages 引用 roster 短键 a1..aN，不可编造），
 *      图结构由 compilePlanToFlow 机械编译 —— LLM 不擅长的拓扑合法性由构造保证。
 *   2. 引擎调用 + 修复循环走单源 lib/structured-llm（与 flow-generator 同一份）：
 *      一轮修复、显式失败不静默降级。
 *   3. 幂等 roster：成员解析走单源 lib/persona-roster（与模板实例化同一机制），
 *      库成员按 library_meta 稳定键复用已启用行，优化多轮不会重复启用。
 *   4. compose 不落库：优化循环不产生垃圾 flow；落库由控制台在用户满意后显式发起。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import { createLogger } from '@dagents/shared'
import {
  applyAutoLayout,
  DEFAULT_THINKING_LEVEL,
  validateFlowTopology,
  type FlowData,
  type TopologyWarning,
} from '@dagents/workflow'
import { agentLibraryRegistry, type AgentLibraryEntry } from '../agent-library-registry.js'
import { findInstantiatedRow, insertLibraryAgent } from '../agent-library-instantiate.js'
import { personaHostKind } from '../lib/agent-kinds.js'
import { buildStructuredRepairInstruction, runStructuredLlm } from '../lib/structured-llm.js'
import {
  PersonaEnableError,
  ensurePersonasEnabled,
  type EnabledPersona,
} from '../lib/persona-roster.js'
import { runQuery } from '@dagents/db'
import {
  extractJson,
  parseSelectedModel,
  defaultGenerateDeps,
  type GeneratorEngineChoice,
} from './flow-generator.js'
import { ok, fail } from '../lib/http.js'

export const agentFactoryRoutes = new Hono()

const log = createLogger({ svc: 'gateway:agent-factory' })

/** 圈选上限：超过则协作质量崩塌且 prompt 膨胀（团队模板最大 8 人格，放宽到 12）。 */
const MAX_ROSTER = 12
/** 修复轮上限：与 flow-generator 对齐（一轮修复 + 复检）。 */
const MAX_PLAN_REPAIR_ROUNDS = 1

// ─────────────────────────────────────────────────────────────────────────
// 数据形状
// ─────────────────────────────────────────────────────────────────────────

/** 圈选后的协作成员（roster）——LLM 通过 key 引用，运行时绑定真实 agentId。 */
export interface FactoryMember {
  /** 稳定短键（a1..aN）——方案 JSON 的引用键，杜绝 UUID 幻觉。 */
  key: string
  /** 平台 agent UUID（platformAgent 节点绑定值）。 */
  agentId: string
  name: string
  kind: string
  emoji: string | null
  summary: string
  /** 圈选来源：人格库条目 / 已启用 agent。 */
  origin: 'library' | 'agents'
  libraryId: string | null
  /** false = 本次自动启用（控制台展示「新启用」角标）。 */
  enabledBefore: boolean
}

export interface FactoryStage {
  agentKey: string
  label: string
  role: string
  task: string
  /** 相邻且同组号 = 并行执行（互相独立的工序）；缺省 = 顺序。 */
  parallelGroup?: number | null
}

export interface FactoryPlan {
  title: string
  strategy: string
  stages: FactoryStage[]
  reviewGate?: { question: string } | null
  optimizations: string[]
}

// ─────────────────────────────────────────────────────────────────────────
// 方案 schema 与解析（导出供单测）
// ─────────────────────────────────────────────────────────────────────────

export const factoryStageSchema = z.object({
  agentKey: z.string().trim().min(1).max(16),
  label: z.string().trim().min(1).max(64),
  role: z.string().trim().min(1).max(300),
  task: z.string().trim().min(1).max(4000),
  parallelGroup: z.number().int().min(1).max(99).nullable().optional(),
})

export const factoryPlanSchema = z.object({
  title: z.string().trim().min(1).max(120),
  strategy: z.string().trim().min(1).max(6000),
  stages: z.array(factoryStageSchema).min(1).max(24),
  reviewGate: z
    .object({ question: z.string().trim().min(1).max(600) })
    .nullable()
    .optional(),
  optimizations: z.array(z.string().trim().min(1).max(400)).max(8).catch([]),
})

export type FactoryPlanInput = z.input<typeof factoryPlanSchema>

export function parseFactoryPlan(
  raw: unknown,
): { ok: true; plan: FactoryPlan } | { ok: false; errors: string[] } {
  const verdict = factoryPlanSchema.safeParse(raw)
  if (verdict.success) return { ok: true, plan: verdict.data }
  return {
    ok: false,
    errors: verdict.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
  }
}

// ─────────────────────────────────────────────────────────────────────────
// Prompt（导出供单测）
// ─────────────────────────────────────────────────────────────────────────

export function buildFactoryPlanPrompt(
  task: string,
  roster: FactoryMember[],
  opts: { feedback?: string; previousPlan?: FactoryPlan } = {},
): { system: string; user: string } {
  const rosterLines = roster
    .map(
      (m) =>
        `- ${m.key} | ${m.name}${m.emoji ? ` ${m.emoji}` : ''} | kind=${m.kind}${m.summary ? ` | ${m.summary.slice(0, 100)}` : ''}`,
    )
    .join('\n')

  const system = `你是多智能体协作方案设计师，为 Dagents 平台的「智能体工厂」设计协作方案。
用户已经圈定了一批智能体（名单固定，不可增删成员），并给出协作任务。你的职责：把这批智能体组织成一条高效协作的专属工作流，产出结构化 JSON 协作方案。

圈选名单（agentKey 是唯一引用键，绝不允许编造名单之外的键）：
${rosterLines}

输出 JSON 结构：
{
  "title": "方案名（20 字内，点明协作目标）",
  "strategy": "协作策略总述（120-300 字）：为什么这样分工、信息如何流转、哪里并行、如何收敛",
  "stages": [
    {
      "agentKey": "名单中的键",
      "label": "阶段名（8 字内）",
      "role": "该成员在本阶段的职责定位（一句话）",
      "task": "节点级任务指令，必须自包含：接收什么输入、完成什么工作、交付什么产出。运行时上游各阶段的产出会自动合并为本步输入，指令中不要引用名单之外的信息或假设不存在的上下文",
      "parallelGroup": 1
    }
  ],
  "reviewGate": { "question": "人工验收问题（仅当人工把关确有价值时给出，否则省略此字段）" },
  "optimizations": ["对协作方案本身的进一步优化建议，每条具体可执行（0-5 条）"]
}

设计规则：
- stages 数组顺序即执行顺序；名单中每个成员至少安排一个阶段（若某成员与任务确实无关，在 optimizations 里说明原因）
- 同一成员可以承担多个阶段（如先起草、后复审），但优先让每个成员各司其职
- parallelGroup 只用于**真正互相独立**的工序（如三路并行调研、多平台分发）：组内任何一步都不需要另一步的产出。需要上游产出的步骤必须省略 parallelGroup 顺序排列——常见错误是把「写作→审查→修订」这类依赖链整体标成同一个 parallelGroup，那会破坏信息依赖，严禁如此
- task 指令用与任务描述相同的语言书写，写到「下游拿到即可直接使用」的程度
- optimizations 是「不断优化」闭环的一环：指出当前方案还能怎么改（拆分过重的阶段、补一道交叉复审、调整并行度等）
- 只输出 JSON 本体，不要 markdown 围栏，不要任何解释`

  let user = `协作任务：\n${task}`
  if (opts.feedback && opts.previousPlan) {
    user += `\n\n（优化轮）用户对上一轮方案的反馈：\n${opts.feedback}\n\n上一轮方案：\n${JSON.stringify(opts.previousPlan, null, 2)}\n\n请按反馈修订方案，输出修订后的完整 JSON（结构与规则不变）。`
  }
  return { system, user }
}

/** 修复轮指令（文案单源在 lib/structured-llm；导出供单测）。 */
export function buildPlanRepairInstruction(errors: string[]): string {
  return buildStructuredRepairInstruction(errors, '协作方案')
}

// ─────────────────────────────────────────────────────────────────────────
// 方案 → FlowData 确定性编译（导出供单测）
// ─────────────────────────────────────────────────────────────────────────

const STAGE_TASK_HEADER =
  '这是团队协作工作流中的一步。根据上游输入完成本步职责，产出结构化、可被下游直接使用的结果。' +
  '在本次回复内直接给出完整产出——不要只描述计划、不要启动后台任务后就结束。'

/**
 * 编译规则（构造性合法，再经 validateFlowTopology 兜底）：
 *   Start → [顺序阶段链 / 并行组扇出汇合]* → 可选 humanInput 验收关 → DirectReply。
 * 并行组 = stages 中相邻且 parallelGroup 相同的连续段：从上游汇合点扇出，
 * 汇入下一个节点（多入边自动合并上游产出）。
 */
export function compilePlanToFlow(
  plan: FactoryPlan,
  roster: FactoryMember[],
  task: string,
): FlowData {
  const agentIdByKey = new Map(roster.map((m) => [m.key, m.agentId]))

  const nodes: FlowData['nodes'] = [
    {
      id: 'node_1',
      type: 'customNode',
      position: { x: 0, y: 300 },
      data: {
        name: 'startAgentflow',
        label: '任务输入',
        inputHint: '提供本次协作要处理的任务输入（背景、素材、目标）',
        inputExample: task.slice(0, 500),
      },
    },
  ]
  const edges: FlowData['edges'] = []
  /** 前沿节点（输出待汇入下一节点）——单节点链为 1 个，并行组为整组。 */
  let frontier: string[] = ['node_1']
  let seq = 1
  const nextId = () => `node_${++seq}`

  // 编译出来的 Agent 节点显式写产品缺省档位（medium）——与内置模板、一句话生成
  // 同一缺省；运行时默认档慢一个数量级。用户已有流程不受影响。
  const agentNode = (stage: FactoryStage, id: string): FlowData['nodes'][number] => ({
    id,
    type: 'customNode',
    position: { x: 0, y: 0 }, // 占位——applyAutoLayout 按拓扑确定性重排
    data: {
      name: 'platformAgentAgentflow',
      label: stage.label,
      inputs: {
        agentId: agentIdByKey.get(stage.agentKey),
        systemPrompt: `${STAGE_TASK_HEADER}\n角色：${stage.role}\n你负责：${stage.task}`,
        thinkingLevel: DEFAULT_THINKING_LEVEL,
      },
    },
  })
  /** 最后一个 agent 阶段：标 finalOutput——run.output / 产出清单拿到真实产出，
   *  而不是末端 DirectReply 的固定完成文案（后台运行按 output 取交付物）。 */
  let lastAgentNodeId: string | null = null

  // 按「相邻且同 parallelGroup」切段
  const groups: FactoryStage[][] = []
  for (const stage of plan.stages) {
    const g = stage.parallelGroup ?? null
    const last = groups[groups.length - 1]
    if (g !== null && last && last[0]?.parallelGroup === g) {
      last.push(stage)
    } else {
      groups.push([stage])
    }
  }

  for (const group of groups) {
    if (group.length === 1) {
      const id = nextId()
      nodes.push(agentNode(group[0]!, id))
      lastAgentNodeId = id
      // 上游可能是并行组（多前沿）——全部汇入本节点（多入边自动合并）
      for (const src of frontier) {
        edges.push({ id: `edge_${edges.length + 1}`, source: src, target: id })
      }
      frontier = [id]
    } else {
      const branchIds: string[] = []
      for (const stage of group) {
        const id = nextId()
        nodes.push(agentNode(stage, id))
        lastAgentNodeId = id
        branchIds.push(id)
      }
      for (const id of branchIds) {
        edges.push({ id: `edge_${edges.length + 1}`, source: frontier[0]!, target: id })
      }
      frontier = branchIds
    }
  }

  if (plan.reviewGate?.question) {
    const id = nextId()
    nodes.push({
      id,
      type: 'customNode',
      position: { x: 0, y: 0 },
      data: {
        name: 'humanInputAgentflow',
        label: '人工验收',
        inputs: { prompt: plan.reviewGate.question, inputType: 'text' },
      },
    })
    for (const src of frontier) {
      edges.push({ id: `edge_${edges.length + 1}`, source: src, target: id })
    }
    frontier = [id]
  }

  const replyId = nextId()
  nodes.push({
    id: replyId,
    type: 'customNode',
    position: { x: 0, y: 0 },
    data: {
      name: 'directReplyAgentflow',
      label: 'Direct Reply',
      content: `✅ 协作工作流「${plan.title}」执行完成，各阶段产出见上方节点。`,
    },
  })
  for (const src of frontier) {
    edges.push({ id: `edge_${edges.length + 1}`, source: src, target: replyId })
  }

  if (lastAgentNodeId) {
    const lastAgent = nodes.find((n) => n.id === lastAgentNodeId)
    if (lastAgent) lastAgent.data.finalOutput = true
  }

  return applyAutoLayout({ nodes, edges })
}

/** 圈选名单覆盖检查：方案引用了名单外的键 → 错误（修复轮已给过机会，不静默裁剪）。 */
export function checkPlanAgainstRoster(
  plan: FactoryPlan,
  roster: FactoryMember[],
): { errors: string[]; unusedAgents: { key: string; name: string }[] } {
  const keys = new Set(roster.map((m) => m.key))
  const errors: string[] = []
  for (const stage of plan.stages) {
    if (!keys.has(stage.agentKey)) {
      errors.push(
        `stages 中引用了名单外的 agentKey「${stage.agentKey}」——只能使用名单中的键：${[...keys].join(', ')}`,
      )
    }
  }
  const used = new Set(plan.stages.map((s) => s.agentKey))
  const unusedAgents = roster
    .filter((m) => !used.has(m.key))
    .map((m) => ({ key: m.key, name: m.name }))
  return { errors, unusedAgents }
}

// ─────────────────────────────────────────────────────────────────────────
// 编排（依赖可注入，供单测）
// ─────────────────────────────────────────────────────────────────────────

export interface FactoryDeps {
  callEngine(
    engine: GeneratorEngineChoice,
    messages: { role: string; content: string }[],
  ): Promise<{ text: string; engineUsed: string }>
  loadAgentsByIds(
    ids: string[],
  ): Promise<Array<{ id: string; name: string; kind: string; summary: string | null }>>
  findInstantiatedRow(libraryId: string): Promise<{ id: string } | null>
  getLibraryEntry(libraryId: string): AgentLibraryEntry | null
  insertLibraryAgent: typeof insertLibraryAgent
}

export const defaultFactoryDeps: FactoryDeps = {
  // 引擎决策与 flow-generator 完全同源（CLI 优先 / HTTP 兜底 / agent·provider 可指定）
  callEngine: (engine, messages) => defaultGenerateDeps.callEngine(engine, messages),
  async loadAgentsByIds(ids) {
    if (ids.length === 0) return []
    const { records } = await runQuery<{
      id: string
      name: string
      kind: string
      summary: string | null
    }>(`SELECT id, name, kind, summary FROM agents WHERE id = ANY($1::uuid)`, [ids])
    return records
  },
  findInstantiatedRow: (libraryId) => findInstantiatedRow(libraryId),
  getLibraryEntry: (libraryId) => agentLibraryRegistry.get(libraryId) ?? null,
  insertLibraryAgent: (entry, opts) => insertLibraryAgent(entry, opts),
}

export interface ComposeOptions {
  task: string
  selections: Array<{ libraryId: string } | { agentId: string }>
  feedback?: string
  previousPlan?: unknown
  selectedChatModel?: string
}

export type ComposeResult =
  | {
      status: 'success'
      plan: FactoryPlan
      flowData: FlowData
      members: FactoryMember[]
      unusedAgents: { key: string; name: string }[]
      warnings: TopologyWarning[]
      engineUsed: string
      repairRounds: number
    }
  | {
      status: 'failed'
      stage: 'roster' | 'llm' | 'validation'
      error: string
      validationErrors?: string[]
      engineUsed: string | null
      repairRounds: number
    }

/**
 * 圈选解析 → 方案生成（含修复轮）→ 名单检查 → 确定性编译。
 * 不落库（flows 由调用方持久化）；自动启用库成员是幂等副作用。
 */
export async function composeAgentPlan(
  opts: ComposeOptions,
  deps: FactoryDeps = defaultFactoryDeps,
): Promise<ComposeResult> {
  // ── 1. roster 解析（去重 by agentId；库成员经单源 ensurePersonasEnabled）──
  const roster: FactoryMember[] = []
  const seenAgentIds = new Set<string>()
  let n = 0
  const pushMember = (m: Omit<FactoryMember, 'key'>): void => {
    if (seenAgentIds.has(m.agentId)) return
    seenAgentIds.add(m.agentId)
    n += 1
    roster.push({ ...m, key: `a${n}` })
  }
  const rosterFailed = (error: string): ComposeResult => ({
    status: 'failed',
    stage: 'roster',
    error,
    engineUsed: null,
    repairRounds: 0,
  })

  // 第一遍：校验每个圈选并收集库条目（保持圈选顺序，roster 短键按此编号）。
  const selections = opts.selections
  const agentRowByIndex = new Map<
    number,
    { id: string; name: string; kind: string; summary: string | null }
  >()
  const libraryEntryByIndex = new Map<number, AgentLibraryEntry>()
  for (let i = 0; i < selections.length; i++) {
    const sel = selections[i]!
    if ('agentId' in sel) {
      const row = (await deps.loadAgentsByIds([sel.agentId]))[0]
      if (!row) return rosterFailed(`圈选的 agent 不存在或已删除：${sel.agentId}`)
      agentRowByIndex.set(i, row)
      continue
    }
    const entry = deps.getLibraryEntry(sel.libraryId)
    if (!entry) return rosterFailed(`库中未找到圈选的人格：${sel.libraryId}`)
    libraryEntryByIndex.set(i, entry)
  }

  // 库成员批量走成员解析单源：复用已启用行，未启用则自动 slim 启用
  //（宿主 kind 由 personaHostKind 单点决定——上报值即实际落库值）。
  const uniqueEntries = [
    ...new Map([...libraryEntryByIndex.values()].map((e) => [e.id, e])).values(),
  ]
  let enabledPersonas: Map<string, EnabledPersona>
  try {
    enabledPersonas = await ensurePersonasEnabled(uniqueEntries, {
      findInstantiatedRows: async (ids) => {
        const rows = new Map<string, { id: string }>()
        for (const id of ids) {
          const row = await deps.findInstantiatedRow(id)
          if (row) rows.set(id, row)
        }
        return rows
      },
      insertLibraryAgent: deps.insertLibraryAgent,
    })
  } catch (err) {
    if (err instanceof PersonaEnableError) {
      log.error('factory: member instantiate failed', {
        libraryId: err.entry.id,
        error: String(err.cause),
      })
      return rosterFailed(`人格「${err.entry.name}」自动启用失败`)
    }
    throw err
  }

  // 第二遍：按圈选顺序写入 roster。
  for (let i = 0; i < selections.length; i++) {
    const agentRow = agentRowByIndex.get(i)
    if (agentRow) {
      pushMember({
        agentId: agentRow.id,
        name: agentRow.name,
        kind: agentRow.kind,
        emoji: null,
        summary: agentRow.summary ?? '',
        origin: 'agents',
        libraryId: null,
        enabledBefore: true,
      })
      continue
    }
    const entry = libraryEntryByIndex.get(i)!
    const resolved = enabledPersonas.get(entry.id)!
    pushMember({
      agentId: resolved.agentId,
      name: entry.name,
      kind: personaHostKind(entry),
      emoji: entry.emoji,
      summary: entry.description,
      origin: 'library',
      libraryId: entry.id,
      enabledBefore: resolved.enabledBefore,
    })
  }

  if (roster.length === 0) return rosterFailed('圈选结果为空')

  // ── 2. 优化轮回传校验：给了反馈就必须带上一轮合法方案 ──
  let previousPlan: FactoryPlan | undefined
  if (opts.feedback) {
    const verdict = parseFactoryPlan(opts.previousPlan)
    if (!verdict.ok) {
      return {
        status: 'failed',
        stage: 'roster',
        error: '优化轮需要回传上一轮的合法方案（previousPlan）',
        engineUsed: null,
        repairRounds: 0,
      }
    }
    previousPlan = verdict.plan
  }

  // ── 3. 方案生成（zod 校验 + 名单检查 + 一轮修复，全失败显式返回；
  //       引擎调用与修复循环走单源 lib/structured-llm）──
  const engineChoice = parseSelectedModel(opts.selectedChatModel)
  const prompt = buildFactoryPlanPrompt(opts.task, roster, {
    feedback: opts.feedback,
    previousPlan,
  })

  let engineUsed: string | null = null
  let repairRounds = 0

  try {
    const outcome = await runStructuredLlm({
      callEngine: (messages) => deps.callEngine(engineChoice, messages),
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      repairInstruction: buildPlanRepairInstruction,
      maxRepairRounds: MAX_PLAN_REPAIR_ROUNDS,
      onRepair: ({ round, errors }) => log.info('factory plan repair round', { round, errors }),
      parse: (text) => {
        const parsed = parseFactoryPlanSafely(text)
        if (!parsed.plan) return { ok: false, errors: parsed.errors }
        const rosterCheck = checkPlanAgainstRoster(parsed.plan, roster)
        if (rosterCheck.errors.length > 0) {
          return { ok: false, errors: [...parsed.errors, ...rosterCheck.errors] }
        }
        return { ok: true, value: { plan: parsed.plan, unusedAgents: rosterCheck.unusedAgents } }
      },
    })
    engineUsed = outcome.engineUsed
    repairRounds = outcome.repairRounds

    if (!outcome.ok) {
      return {
        status: 'failed',
        stage: 'validation',
        error: `协作方案未通过校验（已尝试 ${repairRounds} 轮自动修复）`,
        validationErrors: outcome.errors,
        engineUsed,
        repairRounds,
      }
    }

    const plan = outcome.value.plan
    const unusedAgents = outcome.value.unusedAgents

    // 超大并行组提示：≥4 个阶段同组大概率是把依赖链误标成了并行——
    // 结构上无法判定语义依赖，给用户一个看得见的复查信号（非错误）。
    const groupSizes = new Map<number, number>()
    for (const s of plan.stages) {
      if (s.parallelGroup != null) {
        groupSizes.set(s.parallelGroup, (groupSizes.get(s.parallelGroup) ?? 0) + 1)
      }
    }
    const planWarnings: TopologyWarning[] = []
    for (const [g, size] of groupSizes) {
      if (size >= 4) {
        planWarnings.push({
          message: `并行组 ${g} 包含 ${size} 个阶段——若其中存在上下游依赖，请在优化反馈中指出拆开`,
        })
      }
    }

    // ── 4. 确定性编译 + 拓扑兜底（构造性合法，此处只是保险）──
    const flowData = compilePlanToFlow(plan, roster, opts.task)
    const verdict = validateFlowTopology(flowData)
    if (!verdict.ok) {
      // 不可达分支：编译器构造的 DAG 必然合法；真发生即为编译器 bug，诚实失败
      log.error('factory: compiled flow failed topology check (compiler bug?)', {
        errors: verdict.errors.map((e) => e.message),
      })
      return {
        status: 'failed',
        stage: 'validation',
        error: `编译产物未通过拓扑校验：${verdict.errors.map((e) => e.message).join('; ')}`,
        validationErrors: verdict.errors.map((e) => e.message),
        engineUsed,
        repairRounds,
      }
    }

    log.info('factory compose ok', {
      members: roster.length,
      newlyEnabled: roster.filter((m) => !m.enabledBefore).length,
      stages: plan.stages.length,
      engine: engineUsed,
      repairRounds,
    })
    return {
      status: 'success',
      plan,
      flowData,
      members: roster,
      unusedAgents,
      warnings: [...verdict.warnings, ...planWarnings],
      engineUsed: engineUsed ?? 'n/a',
      repairRounds,
    }
  } catch (err) {
    const message = String(err)
    log.warn('factory plan engine failed', { engineUsed, error: message })
    return {
      status: 'failed',
      stage: 'llm',
      error: message,
      engineUsed,
      repairRounds,
    }
  }
}

function parseFactoryPlanSafely(text: string): { plan: FactoryPlan | null; errors: string[] } {
  try {
    const verdict = parseFactoryPlan(extractJson(text))
    return verdict.ok ? { plan: verdict.plan, errors: [] } : { plan: null, errors: verdict.errors }
  } catch (err) {
    return { plan: null, errors: [`LLM 输出中找不到可解析的方案 JSON：${String(err)}`] }
  }
}

// ─────────────────────────────────────────────────────────────────────────
// AI 点将（/suggest）：任务先行，LLM 从全库里点一批干将
// ─────────────────────────────────────────────────────────────────────────

/** 点将池条目 —— 库条目与已启用 agent 统一后的形状（短键防幻觉，同 roster 方案）。 */
export interface SuggestPoolItem {
  key: string // L1..Ln / E1..Em
  selection: { libraryId: string } | { agentId: string }
  name: string
  emoji: string | null
  blurb: string
}

export interface SuggestDeps {
  callEngine: FactoryDeps['callEngine']
  /** 已启用 agent（含 library_meta 溯源，用于与库条目去重）。 */
  loadEnabledAgents(): Promise<
    Array<{
      id: string
      name: string
      kind: string
      summary: string | null
      libraryId: string | null
    }>
  >
  /** 库目录摘要（id + name + description）。 */
  librarySummaries(): Array<{
    id: string
    name: string
    emoji: string | null
    description: string
  }>
}

export const defaultSuggestDeps: SuggestDeps = {
  callEngine: (engine, messages) => defaultGenerateDeps.callEngine(engine, messages),
  async loadEnabledAgents() {
    const { records } = await runQuery<{
      id: string
      name: string
      kind: string
      summary: string | null
      libraryId: string | null
    }>(
      `SELECT id, name, kind, summary, library_meta->>'id' AS "libraryId" FROM agents ORDER BY name`,
    )
    return records
  },
  librarySummaries() {
    return agentLibraryRegistry.list().map((e) => ({
      id: e.id,
      name: e.name,
      emoji: e.emoji,
      description: e.description,
    }))
  },
}

/**
 * 候选池 = 库条目 ∪ 已启用 agent，减去已从库启用的 agent 行（同一个人格
 * 只在库里出现一次，点将不重复点名）。库是主池（287+），已启用是用户的
 * 老班底（自定义 agent 可能不在库里）。
 */
export function buildSuggestPool(
  library: SuggestDeps['librarySummaries'] extends () => infer R ? R : never,
  enabledAgents: Awaited<ReturnType<SuggestDeps['loadEnabledAgents']>>,
): SuggestPoolItem[] {
  const libraryIds = new Set(library.map((e) => e.id))
  const pool: SuggestPoolItem[] = library.map((e, i) => ({
    key: `L${i + 1}`,
    selection: { libraryId: e.id },
    name: e.name,
    emoji: e.emoji,
    blurb: e.description.slice(0, 80),
  }))
  for (const a of enabledAgents) {
    if (a.libraryId && libraryIds.has(a.libraryId)) continue // 库里已有同一人格
    pool.push({
      key: `E${pool.length + 1}`,
      selection: { agentId: a.id },
      name: a.name,
      emoji: null,
      blurb: (a.summary ?? a.kind).slice(0, 80),
    })
  }
  return pool
}

export function buildSuggestPrompt(
  task: string,
  pool: SuggestPoolItem[],
  count: number,
): { system: string; user: string } {
  const poolLines = pool
    .map((p) => `- ${p.key} | ${p.name}${p.emoji ? ` ${p.emoji}` : ''} | ${p.blurb}`)
    .join('\n')
  const system = `你是「智能体工厂」的点将官。用户给出一个协作任务，你从候选名单中点出最适合的 ${count} 员干将组成协作班子。

候选名单（key 是唯一引用键，绝不允许编造名单之外的键）：
${poolLines}

点将规则：
- 只从名单中选，恰好选 ${count} 员（名单不足则全选）；覆盖任务所需的互补职能，不点职能重复的冗员
- 每员给一句「点将理由」：他/她承担任务的哪个职能、为什么是合适人选（30 字内）
- 输出 JSON：{"picks":[{"key":"名单键","reason":"点将理由"}]}
- 只输出 JSON 本体，不要 markdown 围栏，不要解释`
  return { system, user: `协作任务：\n${task}` }
}

const suggestOutputSchema = z.object({
  picks: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(16),
        reason: z.string().trim().min(1).max(200),
      }),
    )
    .min(1)
    .max(MAX_ROSTER),
})

export type SuggestPick = {
  selection: { libraryId: string } | { agentId: string }
  name: string
  emoji: string | null
  reason: string
}

export type SuggestResult =
  | {
      status: 'success'
      picks: SuggestPick[]
      droppedKeys: string[]
      engineUsed: string
      repairRounds: number
    }
  | {
      status: 'failed'
      stage: 'llm' | 'validation'
      error: string
      validationErrors?: string[]
      engineUsed: string | null
      repairRounds: number
    }

/**
 * AI 点将编排：建池 → LLM 点选（一轮修复）→ 键映射回真实 selection。
 * 名单外的键丢弃并如实上报（droppedKeys）；picks 为空 = 显式失败。
 */
export async function suggestRosterAgents(
  opts: { task: string; count?: number; selectedChatModel?: string },
  deps: SuggestDeps = defaultSuggestDeps,
): Promise<SuggestResult> {
  const count = Math.min(Math.max(opts.count ?? 4, 2), 8)
  const [library, enabled] = await Promise.all([deps.librarySummaries(), deps.loadEnabledAgents()])
  const pool = buildSuggestPool(library, enabled)

  const engineChoice = parseSelectedModel(opts.selectedChatModel)
  const prompt = buildSuggestPrompt(opts.task, pool, count)
  /** 解析点将结果；不合格抛错（错误文案进修复轮）。 */
  const parsePicks = (text: string): { key: string; reason: string }[] => {
    const verdict = suggestOutputSchema.safeParse(extractJson(text))
    if (!verdict.success) {
      throw new Error(
        verdict.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '),
      )
    }
    return verdict.data.picks
  }

  let engineUsed: string | null = null
  let repairRounds = 0

  try {
    const outcome = await runStructuredLlm({
      callEngine: (messages) => deps.callEngine(engineChoice, messages),
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ],
      repairInstruction: (errors) => buildStructuredRepairInstruction(errors, '点将结果'),
      maxRepairRounds: MAX_PLAN_REPAIR_ROUNDS,
      onRepair: ({ round, errors }) => log.info('factory suggest repair round', { round, errors }),
      parse: (text) => {
        try {
          return { ok: true, value: parsePicks(text) }
        } catch (err) {
          return { ok: false, errors: [err instanceof Error ? err.message : String(err)] }
        }
      },
    })
    engineUsed = outcome.engineUsed
    repairRounds = outcome.repairRounds
    if (!outcome.ok) {
      return {
        status: 'failed',
        stage: 'validation',
        error: `点将结果未通过校验（已尝试 ${repairRounds} 轮自动修复）`,
        validationErrors: outcome.errors,
        engineUsed,
        repairRounds,
      }
    }

    const byKey = new Map(pool.map((p) => [p.key, p]))
    const picks: SuggestPick[] = []
    const droppedKeys: string[] = []
    for (const p of outcome.value) {
      const item = byKey.get(p.key)
      if (!item) {
        droppedKeys.push(p.key)
        continue
      }
      if (picks.some((x) => x.name === item.name)) continue // 同名去重
      picks.push({
        selection: item.selection,
        name: item.name,
        emoji: item.emoji,
        reason: p.reason,
      })
      if (picks.length >= count) break
    }
    if (picks.length === 0) {
      return {
        status: 'failed',
        stage: 'validation',
        error: '点将结果全部无效（引用了名单外的键）',
        validationErrors: droppedKeys.map((k) => `名单外键：${k}`),
        engineUsed,
        repairRounds,
      }
    }
    log.info('factory suggest ok', {
      pool: pool.length,
      picks: picks.length,
      dropped: droppedKeys.length,
      engine: engineUsed,
      repairRounds,
    })
    return { status: 'success', picks, droppedKeys, engineUsed: engineUsed ?? 'n/a', repairRounds }
  } catch (err) {
    const message = String(err)
    log.warn('factory suggest engine failed', { engineUsed, error: message })
    return { status: 'failed', stage: 'llm', error: message, engineUsed, repairRounds }
  }
}

// ─────────────────────────────────────────────────────────────────────────
// HTTP 路由
// ─────────────────────────────────────────────────────────────────────────

const selectionSchema = z.union([
  z.object({ libraryId: z.string().trim().min(1).max(200) }),
  z.object({ agentId: z.string().uuid() }),
])

const composeBodySchema = z
  .object({
    task: z.string().trim().min(1).max(4000),
    selections: z.array(selectionSchema).min(1).max(MAX_ROSTER),
    feedback: z.string().trim().max(2000).optional(),
    previousPlan: z.unknown().optional(),
    selectedChatModel: z.string().optional(),
  })
  .refine((v) => !v.feedback || v.previousPlan !== undefined, {
    message: 'feedback requires previousPlan',
    path: ['previousPlan'],
  })

agentFactoryRoutes.post('/compose', async (c) => {
  const parsed = composeBodySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return fail(c, 400, 'invalid compose request body', {
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  const { task, selections, feedback, previousPlan, selectedChatModel } = parsed.data

  const result = await composeAgentPlan({
    task,
    selections,
    feedback,
    previousPlan,
    selectedChatModel,
  })

  if (result.status === 'success') {
    return ok(c, {
      plan: result.plan,
      flowData: result.flowData,
      members: result.members,
      unusedAgents: result.unusedAgents,
      warnings: result.warnings,
      engine: result.engineUsed,
      repairRounds: result.repairRounds,
    })
  }
  if (result.stage === 'roster') return fail(c, 400, result.error)
  if (result.stage === 'validation') {
    return fail(c, 422, result.error, {
      stage: result.stage,
      validationErrors: result.validationErrors,
      engine: result.engineUsed,
      repairRounds: result.repairRounds,
    })
  }
  return fail(c, 502, `协作方案生成失败: ${result.error}`, {
    stage: result.stage,
    engine: result.engineUsed,
  })
})

const suggestBodySchema = z.object({
  task: z.string().trim().min(1).max(2000),
  count: z.number().int().min(2).max(8).optional(),
  selectedChatModel: z.string().optional(),
})

agentFactoryRoutes.post('/suggest', async (c) => {
  const parsed = suggestBodySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return fail(c, 400, 'invalid suggest request body', {
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  const result = await suggestRosterAgents(parsed.data)
  if (result.status === 'success') {
    return ok(c, {
      picks: result.picks,
      droppedKeys: result.droppedKeys,
      engine: result.engineUsed,
      repairRounds: result.repairRounds,
    })
  }
  if (result.stage === 'validation') {
    return fail(c, 422, result.error, {
      stage: result.stage,
      validationErrors: result.validationErrors,
      engine: result.engineUsed,
      repairRounds: result.repairRounds,
    })
  }
  return fail(c, 502, `AI 点将失败: ${result.error}`, {
    stage: result.stage,
    engine: result.engineUsed,
  })
})
