/**
 * `/api/v1/flow-generator/*` — 统一 AI 工作流生成管线（docs/product-plan.md
 * 方案 A1/A2/A5，架构决策 AD-2/AD-4）。
 *
 * 历史：chat `@workflow` 与画布 GenerateFlowDialog 曾是两套平行实现（prompt、
 * 引擎选择、校验强度、超时防护全不一致）。本模块收敛为 gateway 单一服务；
 * 聊天入口已于 2026-11 随聊天面移除，现在唯一入口是画布：
 *
 *   canvas → console BFF（GenerateFlowDialog → /api/flow-generator）薄代理本路由
 *
 * 管线（三道防线取代静默兜底）：
 *   1. 引擎生成：CLI-first（claude）→ HTTP provider 兜底；canvas 可显式指定
 *      provider 或 agent 引擎（`providerId::model` / `agent::<id>`）。
 *   2. 归一 + 校验：extractJson → 别名归一到 canonical 形状（type:'customNode'
 *      + data.name）→ validateFlowTopology（@dagents/workflow 单源校验器）。
 *   3. 修复循环：校验失败 → 错误清单喂回同一引擎修一轮 → 复检；仍失败则
 *      显式失败（绝不静默兜底）——由调用方渲染失败卡片。
 *
 * 每次生成写一条 generator_attempts 埋点（AD-4：遥测与 audit 分表）。
 */
import { Hono } from 'hono'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { runQuery } from '@dagents/db'
import { createLogger } from '@dagents/shared'
import {
  CANVAS_NODES,
  validateFlowTopology,
  isPrivateHttpHost,
  applyAutoLayout,
  canonicalJson,
  DEFAULT_THINKING_LEVEL,
  withDefaultThinkingLevel,
  hasTemplateVar,
  readNodePermission,
  readNodeAgentId,
  isDomainAllowed,
  PERMISSION_FIELDS,
  type FlowData,
  type TopologyError,
  type TopologyWarning,
} from '@dagents/workflow'
import { createCliLlmClient, createLlmClient } from './workflow-clients.js'
import { skillsRegistry } from '../skills-registry.js'
import { ok, fail } from '../lib/http.js'
import { buildStructuredRepairInstruction, runStructuredLlm } from '../lib/structured-llm.js'

export const flowGeneratorRoutes = new Hono()

const log = createLogger({ svc: 'gateway:flow-generator' })

// ─────────────────────────────────────────────────────────────────────────
// Prompt（单一真相源）
// ─────────────────────────────────────────────────────────────────────────

/**
 * Build the workflow-generator system prompt. Exported for unit tests.
 *
 * CLI-first: generation runs on the local CLI by default (same execution
 * mechanism as chat), with an HTTP provider only as fallback insurance.
 * The prompt carries the REAL platform inventories — agents (so "claude a
 * 做规划" maps to a platformAgentAgentflow node with the agent's UUID) and
 * installed skills — because a generator that can only invent anonymous LLM
 * nodes cannot orchestrate what the platform actually has.
 */
export function buildWorkflowGeneratorPrompt(
  userDesc: string,
  agents: { id: string; name: string; kind: string; summary: string }[],
  skills: { name: string; description: string }[],
): string {
  const nodeNames = CANVAS_NODES.map((n) => `${n.name} (${n.label})`).join(', ')
  // 防御性上限（docs/agent-library.md D1）：agents 表只装「已启用」的人格，
  // 正常规模远低于此；cap 防的是用户手动激活数百个的极端情况 —— 与 skills
  // 的 40 条上限同思路，宁可让生成器少看到几个 agent，也不能撑爆生成 prompt。
  const MAX_GENERATOR_AGENTS = 80
  const listedAgents = agents.slice(0, MAX_GENERATOR_AGENTS)
  const omittedAgents = agents.length - listedAgents.length
  const agentLines = listedAgents.length
    ? listedAgents
        .map(
          (a) =>
            `- ${a.name} | kind=${a.kind} | id=${a.id}${a.summary ? ` | ${a.summary.slice(0, 80)}` : ''}`,
        )
        .join('\n') +
      (omittedAgents > 0
        ? `\n(... ${omittedAgents} more agents omitted — pick from the list above only)`
        : '')
    : '(no agents registered — do not use platformAgentAgentflow)'
  const skillLines = skills.length
    ? skills
        .slice(0, 40)
        .map((s) => `- ${s.name}: ${s.description.slice(0, 80)}`)
        .join('\n')
    : '(no skills installed)'
  return `You are a workflow designer for the Dagents platform.
Given a user's description, generate a valid FlowData JSON object with "nodes" and "edges" arrays.

Available node types (use these EXACT values in data.name):
${nodeNames}

Platform agents (for platformAgentAgentflow nodes, set data.inputs.agentId to the agent's id):
${agentLines}

Installed skills (agents may reference these; skills influence instructions, not node config):
${skillLines}

Rules:
- Every flow MUST start with a node whose data.name is "startAgentflow"
- Use unique node ids like "node_1", "node_2", etc.
- Each node MUST have: id, type: "customNode", position: {x, y}, data: { name, label, ...config }
- When the user mentions an agent/role doing work (e.g. "claude a 做需求规划"), use a platformAgentAgentflow node bound to the matching agent id above
- Every platformAgentAgentflow node MUST set data.inputs.systemPrompt to a concrete, self-contained task instruction for THAT step's role (in the user's language): what this role is responsible for, what input it receives, and what deliverable it must produce. Never rely on the node label alone — the label is display-only and never reaches the model.
- For LLM nodes (data.name: "llmAgentflow"), set data.model and data.systemPrompt
- For DirectReply nodes (data.name: "directReplyAgentflow"), set data.content
- The engine executes flows as a DAG: edges must NEVER point back to an earlier node (no cycles — a condition node looping to an earlier step makes the flow unrunnable). "Repeat until X": use an iterationAgentflow node with data.inputs.items = a JSON array of rounds (e.g. "[1,2,3]", loop body = the repeated steps downstream) and optionally data.inputs.whileCondition = a JS expression over $input (e.g. "$input.approved === true") to stop remaining rounds early, or state the repetition in that step's systemPrompt and let the agent iterate internally until done
- iterationAgentflow also accepts data.inputs.concurrency (integer 1-8, default 1) to run items in parallel
- For structured output from an LLM node, set data.inputs.outputSchema to a JSON Schema object — the node then returns a parsed object available to downstream templates as {{<node_id>.json}}
- For httpAgentflow nodes, set data.inputs.allowedDomains to the exact hostnames the flow may call (requests and redirects are rejected on any other host), e.g. ["api.github.com"]
- customFunctionAgentflow nodes that need shell commands MUST set data.inputs.allowedCommands (bare command names, e.g. ["git","rg"]); $exec() is unavailable without it
- To run another flow as a subflow step, use an executeFlowAgentflow node with data.inputs.targetFlowId (only when the user explicitly references another existing flow)
- Optional node-level flags: data.inputs.isolateFailure = true lets this node fail without failing the whole run (its branch is pruned, run ends as partial_success); data.inputs.finalOutput = true makes this node's output the run's final output
- Position nodes in a left-to-right layout with ~250px spacing (positions are placeholders — the platform re-lays out nodes deterministically from the graph topology; array order breaks ties)
- Return ONLY the JSON object, no markdown fences, no explanation

User description:
${userDesc}

Example structure:
{"nodes":[{"id":"node_1","type":"customNode","position":{"x":0,"y":200},"data":{"name":"startAgentflow","label":"Start"}},{"id":"node_2","type":"customNode","position":{"x":250,"y":200},"data":{"name":"platformAgentAgentflow","label":"规划","inputs":{"agentId":"<uuid from the list above>","systemPrompt":"你是需求规划角色。根据上游输入梳理目标与约束，产出结构化的需求规划（目标、范围、验收标准）。"}}},{"id":"node_3","type":"customNode","position":{"x":500,"y":200},"data":{"name":"directReplyAgentflow","label":"Direct Reply","content":"Done"}}],"edges":[{"id":"edge_1","source":"node_1","target":"node_2"},{"id":"edge_2","source":"node_2","target":"node_3"}]}`
}

/** 修复循环指令：把结构化错误清单喂回引擎（文案单源在 lib/structured-llm；导出供单测）。 */
export function buildRepairInstruction(errors: string[]): string {
  return buildStructuredRepairInstruction(errors, '工作流')
}

// ─────────────────────────────────────────────────────────────────────────
// 引擎选择（canvas 的 selectedChatModel 字符串 → 引擎决策）
// ─────────────────────────────────────────────────────────────────────────

export type GeneratorEngineChoice =
  | { kind: 'auto' } // CLI-first（chat 默认；canvas 的 gateway-default 同样走 CLI 基线）
  | { kind: 'provider'; providerId?: string; model?: string }
  | { kind: 'agent'; agentId: string }

/**
 * `agent::<id>` → agent 引擎；`<providerId>::<model>` → 指定 provider；
 * 其余（含 `gateway-default` / 未指定）→ auto。canvas 默认从「必须配
 * provider」升级为 CLI-first 基线，与 chat 同路径。
 */
export function parseSelectedModel(selected: string | undefined): GeneratorEngineChoice {
  if (selected?.startsWith('agent::')) {
    const agentId = selected.slice('agent::'.length).trim()
    if (agentId) return { kind: 'agent', agentId }
    return { kind: 'auto' } // malformed `agent::` with empty id — never treat as provider 'agent'
  }
  if (selected?.includes('::')) {
    const [providerId, model] = selected.split('::')
    if (providerId) return { kind: 'provider', providerId, model: model || undefined }
  }
  return { kind: 'auto' }
}

// ─────────────────────────────────────────────────────────────────────────
// 输出提取与归一（自 console lib/flow-generator.ts 迁入，输出改为 canonical）
// ─────────────────────────────────────────────────────────────────────────

/** Strip markdown code fences and extract the first JSON object/array. */
export function extractJson(text: string): unknown {
  const stripped = text.replace(/```(?:json)?/gi, '').trim()
  const start = stripped.search(/[[{]/)
  if (start < 0) throw new Error('no JSON found in LLM output')
  const open = stripped[start]!
  const close = open === '{' ? '}' : ']'
  const end = stripped.lastIndexOf(close)
  if (end <= start) throw new Error('unterminated JSON in LLM output')
  return JSON.parse(stripped.slice(start, end + 1))
}

/**
 * Common LLM aliases the model tends to emit → canonical canvas types.
 * D8 精简（2026-09-05）：节点体系收敛到 9 类；被删类型的常见别名映射到
 * 最接近的保留类型（agent→llm 零依赖可跑、loop→iteration 同族循环原语）。
 */
const TYPE_ALIASES: Record<string, string> = {
  start: 'startAgentflow',
  agent: 'llmAgentflow',
  platformagent: 'platformAgentAgentflow',
  llm: 'llmAgentflow',
  chatmodel: 'llmAgentflow',
  http: 'httpAgentflow',
  httpRequest: 'httpAgentflow',
  condition: 'conditionAgentflow',
  conditionagent: 'conditionAgentflow',
  iteration: 'iterationAgentflow',
  loop: 'iterationAgentflow',
  humaninput: 'humanInputAgentflow',
  directreply: 'directReplyAgentflow',
  customfunction: 'customFunctionAgentflow',
}

const CANVAS_NODE_TYPES = new Set(CANVAS_NODES.map((n) => n.name))

function canonicalType(raw: unknown): string | null {
  const t = String(raw ?? '').trim()
  if (CANVAS_NODE_TYPES.has(t)) return t
  const aliased = TYPE_ALIASES[t.toLowerCase()]
  return aliased && CANVAS_NODE_TYPES.has(aliased) ? aliased : null
}

/**
 * Normalize LLM output into the canonical gateway flow shape
 * (`type: 'customNode'` + `data.name` carrying the agentflow type):
 * - coerce common type aliases, drop unknown-type nodes (and their edges)
 * - guarantee unique string ids, numeric positions (grid fallback), object data
 * - edges: drop dangling refs, preserve handle routing fields
 *
 * Vendor-shape output (`type` IS the agentflow name) and canonical-shape input
 * (`type: 'customNode'` + `data.name`) are both accepted.
 */
export function normalizeToCanonicalFlow(raw: unknown): {
  flowData: FlowData
  droppedNodes: string[]
} {
  const obj = (raw ?? {}) as { nodes?: unknown; edges?: unknown }
  const rawNodes = Array.isArray(obj.nodes) ? (obj.nodes as Array<Record<string, unknown>>) : []

  const seen = new Set<string>()
  const nodes: FlowData['nodes'] = []
  const droppedNodes: string[] = []
  rawNodes.forEach((n, i) => {
    const data =
      n.data && typeof n.data === 'object' && !Array.isArray(n.data)
        ? (n.data as Record<string, unknown>)
        : {}
    let typeName: string | null
    if (n.type === 'customNode') {
      // canonical input — the type lives in data.name
      typeName = canonicalType(typeof data.name === 'string' ? data.name : '')
    } else {
      // vendor / bare input — the type IS the agentflow name
      typeName = canonicalType(n.type)
    }
    if (!typeName) {
      droppedNodes.push(String(n.id ?? `node_${i + 1}`))
      return
    }
    let id = String(n.id ?? `node_${i + 1}`)
    while (seen.has(id)) id = `${id}_${i}`
    seen.add(id)
    const pos = n.position as { x?: unknown; y?: unknown } | undefined
    const px = Number(pos?.x)
    const py = Number(pos?.y)
    nodes.push({
      id,
      type: 'customNode',
      position: {
        x: Number.isFinite(px) ? px : (i % 4) * 300,
        y: Number.isFinite(py) ? py : Math.floor(i / 4) * 200,
      },
      // 生成的 LLM / Agent 节点补产品缺省思考档位（medium；模型自己写了档位则不动）
      // ——运行时默认档慢一个数量级，生成出来的流程不该一落地就慢。
      data: withDefaultThinkingLevel({
        ...data,
        name: typeName,
        label: typeof data.label === 'string' && data.label ? data.label : typeName,
      }),
    })
  })

  const rawEdges = Array.isArray(obj.edges) ? (obj.edges as Array<Record<string, unknown>>) : []
  const edges: FlowData['edges'] = []
  rawEdges.forEach((e, i) => {
    const source = String(e.source ?? '')
    const target = String(e.target ?? '')
    if (!seen.has(source) || !seen.has(target)) return
    const edge: FlowData['edges'][number] = {
      id: String(e.id ?? `edge_${i + 1}`),
      source,
      target,
    }
    if (typeof e.sourceHandle === 'string') edge.sourceHandle = e.sourceHandle
    if (typeof e.targetHandle === 'string') edge.targetHandle = e.targetHandle
    edges.push(edge)
  })

  return { flowData: { nodes, edges }, droppedNodes }
}

// ─────────────────────────────────────────────────────────────────────────
// 生成管线（依赖可注入，供单测）
// ─────────────────────────────────────────────────────────────────────────

export interface GeneratorAgentRow {
  id: string
  name: string
  kind: string
  summary: string
}

export interface GenerateDeps {
  loadAgents(): Promise<GeneratorAgentRow[]>
  loadSkills(): Promise<{ name: string; description: string }[]>
  callEngine(
    engine: GeneratorEngineChoice,
    messages: { role: string; content: string }[],
  ): Promise<{
    text: string
    engineUsed: string
  }>
  recordAttempt(attempt: GeneratorAttemptRow): Promise<void>
}

export interface GeneratorAttemptRow {
  attemptId: string
  source: 'chat' | 'canvas'
  engine: string
  userDesc: string
  repairRounds: number
  validationErrors: string[]
  outcome: 'success' | 'failed_validation' | 'llm_error'
  flowId: string | null
  chatId: string | null
  durationMs: number
  rawOutputPreview: string | null
}

/**
 * 双引擎都失败时的合并报错。CLI 是第一性路径，其失败原因必须前置 ——
 * 只抛 HTTP 的「No active LLM provider configured」会把真正该修的东西
 * （如 claude CLI 连不上其 API）藏掉，用户会被误导去配 provider。
 */
export function combineEngineFailure(cliErr: unknown, httpErr: unknown): Error {
  const strip = (e: unknown): string => String(e).replace(/^Error:\s*/, '')
  return new Error(`CLI 生成失败：${strip(cliErr)}；HTTP 兜底也不可用：${strip(httpErr)}`)
}

/** 默认依赖：DB 清单 + 双引擎调用 + generator_attempts 埋点。 */
export const defaultGenerateDeps: GenerateDeps = {
  async loadAgents() {
    const { records } = await runQuery<GeneratorAgentRow>(
      `SELECT id, name, kind, summary FROM agents ORDER BY name`,
      [],
    )
    return records
  },
  async loadSkills() {
    return skillsRegistry.list().map(({ name, description }) => ({ name, description }))
  },
  async callEngine(engine, messages) {
    // 生成本身是「读提示、出一份结构化文本」——与内容类节点同一类工作，用产品缺省
    // 档位（medium）。运行时默认档实测慢一个数量级（「一句话生成」214 秒），交互式
    // 的生成等不起。结构由校验 + 修复循环把关，不靠长推理。
    const engineCall = { thinkingLevel: DEFAULT_THINKING_LEVEL }
    if (engine.kind === 'provider') {
      const result = await createLlmClient({
        providerId: engine.providerId,
        model: engine.model,
      }).chat({ model: engine.model ?? '', messages, temperature: 0.7 })
      return { text: result.text, engineUsed: 'http' }
    }
    if (engine.kind === 'agent') {
      const { records } = await runQuery<{
        name: string
        kind: string
        instructions: string | null
      }>(`SELECT name, kind, instructions FROM agents WHERE id = $1::uuid`, [engine.agentId])
      const agent = records[0]
      if (!agent) throw new Error(`agent ${engine.agentId} not found`)
      // Agent instructions become an extra system message ahead of the generator
      // prompt — the CLI client merges system messages (buildCliMessages).
      const withPersona = agent.instructions
        ? [{ role: 'system', content: agent.instructions }, ...messages]
        : messages
      const result = await createCliLlmClient(agent.kind as never).chat({
        model: '',
        messages: withPersona,
        ...engineCall,
      })
      return { text: result.text, engineUsed: `agent:${agent.name}` }
    }
    // auto: CLI-first, HTTP active provider as insurance (chat 默认路径)
    try {
      const result = await createCliLlmClient('claude').chat({
        model: '',
        messages,
        ...engineCall,
      })
      return { text: result.text, engineUsed: 'cli' }
    } catch (cliErr) {
      log.warn('generation via CLI failed, trying HTTP provider', { error: String(cliErr) })
      try {
        const result = await createLlmClient().chat({ model: '', messages, temperature: 0.7 })
        return { text: result.text, engineUsed: 'cli-then-http' }
      } catch (httpErr) {
        throw combineEngineFailure(cliErr, httpErr)
      }
    }
  },
  async recordAttempt(attempt) {
    // 埋点绝不反噬生成主流程
    try {
      await runQuery(
        `INSERT INTO generator_attempts
           (id, source, engine, user_desc, repair_rounds, validation_errors, outcome,
            flow_id, chat_id, duration_ms, raw_output_preview)
         VALUES ($1::uuid, $2, $3, $4, $5, $6::jsonb, $7, $8::uuid, $9::uuid, $10, $11)`,
        [
          attempt.attemptId,
          attempt.source,
          attempt.engine,
          attempt.userDesc,
          attempt.repairRounds,
          JSON.stringify(attempt.validationErrors),
          attempt.outcome,
          attempt.flowId,
          attempt.chatId,
          attempt.durationMs,
          attempt.rawOutputPreview,
        ],
      )
    } catch (err) {
      log.warn('generator attempt telemetry insert failed', {
        attemptId: attempt.attemptId,
        error: String(err),
      })
    }
  },
}

export interface GenerateFlowOptions {
  userDesc: string
  source: 'chat' | 'canvas'
  chatId?: string
  selectedChatModel?: string
}

export type GenerateFlowResult =
  | {
      status: 'success'
      flowData: FlowData
      warnings: TopologyWarning[]
      droppedNodes: string[]
      engineUsed: string
      repairRounds: number
      attemptId: string | null
    }
  | {
      status: 'failed'
      stage: 'llm' | 'validation'
      error: string
      validationErrors?: string[]
      engineUsed: string | null
      repairRounds: number
      attemptId: string | null
    }

/** 修复轮上限：一轮修复 + 复检，控制时延与成本（docs/product-plan.md A2）。 */
const MAX_REPAIR_ROUNDS = 1

function errorStrings(errors: TopologyError[]): string[] {
  return errors.map((e) => (e.node ? `[${e.node}] ${e.message}` : e.message))
}

/**
 * 统一生成管线：引擎 → 提取归一 → 拓扑校验 →（失败）修复一轮 → 显式结果。
 * 不落库（flows 由调用方持久化）；每 attempt 写一条 generator_attempts。
 */
export async function generateFlow(
  opts: GenerateFlowOptions,
  deps: GenerateDeps = defaultGenerateDeps,
): Promise<GenerateFlowResult> {
  const startedAt = Date.now()
  const attemptId = randomUUID()
  const engineChoice = parseSelectedModel(opts.selectedChatModel)

  const [agents, skills] = await Promise.all([deps.loadAgents(), deps.loadSkills()])
  const systemPrompt = buildWorkflowGeneratorPrompt(opts.userDesc, agents, skills)
  const messages: { role: string; content: string }[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: opts.userDesc },
  ]

  let engineUsed: string | null = null
  let rawText = ''
  let repairRounds = 0
  let validationErrors: string[] = []

  const persistAttempt = (outcome: GeneratorAttemptRow['outcome'], flowId: string | null) =>
    deps.recordAttempt({
      attemptId,
      source: opts.source,
      engine: engineUsed ?? 'n/a',
      userDesc: opts.userDesc,
      repairRounds,
      validationErrors,
      outcome,
      flowId,
      chatId: opts.chatId ?? null,
      durationMs: Date.now() - startedAt,
      rawOutputPreview: rawText ? rawText.slice(0, 500) : null,
    })

  // ── 引擎调用 + 修复循环（单源 lib/structured-llm）──
  try {
    // 首轮引擎调用失败 = 修复轮也无引擎可用 —— 让 catch 直接显式失败
    const outcome = await runStructuredLlm({
      callEngine: (msgs) => deps.callEngine(engineChoice, msgs),
      messages,
      repairInstruction: buildRepairInstruction,
      maxRepairRounds: MAX_REPAIR_ROUNDS,
      onRepair: ({ round, errors }) =>
        log.info('generation repair round', { attemptId, round, errors }),
      parse: (text) => {
        const normalized = normalizeSafely(text)
        const verdict = validate(normalized)
        if (verdict.ok) {
          return { ok: true, value: { normalized, warnings: verdict.warnings } }
        }
        return { ok: false, errors: errorStrings(verdict.errors) }
      },
    })
    engineUsed = outcome.engineUsed
    rawText = outcome.rawText
    repairRounds = outcome.repairRounds

    if (outcome.ok) {
      const { normalized, warnings } = outcome.value
      const result: GenerateFlowResult = {
        status: 'success',
        // LLM 坐标不可信（分叉挤同 y / 直接叠放是常态）——成功产物一律按
        // 拓扑确定性重排（@dagents/workflow applyAutoLayout），chat 与
        // canvas 两个入口在此统一收口。
        flowData: applyAutoLayout(normalized.flowData),
        warnings,
        droppedNodes: normalized.droppedNodes,
        engineUsed: engineUsed ?? 'n/a',
        repairRounds,
        attemptId,
      }
      validationErrors = []
      await persistAttempt('success', null)
      return result
    }

    validationErrors = outcome.errors
    await persistAttempt('failed_validation', null)
    return {
      status: 'failed',
      stage: 'validation',
      error: `生成的工作流未通过结构校验（已尝试 ${repairRounds} 轮自动修复）`,
      validationErrors,
      engineUsed,
      repairRounds,
      attemptId,
    }
  } catch (err) {
    const message = String(err)
    log.warn('generation engine failed', { attemptId, engineUsed, error: message })
    await persistAttempt('llm_error', null)
    return {
      status: 'failed',
      stage: 'llm',
      error: message,
      engineUsed,
      repairRounds,
      attemptId,
    }
  }
}

function normalizeSafely(rawText: string): {
  flowData: FlowData
  droppedNodes: string[]
  parseFailed: boolean
} {
  try {
    return { ...normalizeToCanonicalFlow(extractJson(rawText)), parseFailed: false }
  } catch {
    // Empty flow fails validation with a parse-specific message below — keeps
    // the pipeline null-free and the repair loop informed about the real cause.
    return { flowData: { nodes: [], edges: [] }, droppedNodes: [], parseFailed: true }
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 按意见修改（2026-12-26：说需求 → 直接出结果 → 对结果提意见）
// ─────────────────────────────────────────────────────────────────────────

export interface ReviseFlowOptions {
  flowId: string
  /** 流程名——一句话生成的流程名就是用户当初说的那句话，是「原始需求」的来源。 */
  flowName: string
  /** 流程**当前**的结构（改它；旧结构由调用方先存版本快照）。 */
  currentFlow: FlowData
  /** 用户对上一次结果的反馈。 */
  feedback: string
  /** 上一次运行的产出正文（没有则 null——失败了的运行也让用户能提意见）。 */
  resultText: string | null
  selectedChatModel?: string
}

export type ReviseFlowResult =
  | {
      status: 'revised'
      flowData: FlowData
      /** 给用户看的改动说明（模型给的，1~3 条）。 */
      changes: string[]
      /** 确实变了的节点（改过或新增的）；不在这里的节点重跑时复用上次结果。 */
      changedNodeIds: string[]
      warnings: TopologyWarning[]
      engineUsed: string
      repairRounds: number
    }
  | { status: 'unchanged'; changes: string[]; engineUsed: string; repairRounds: number }
  | {
      status: 'failed'
      /** too_large = 流程大到不适合让模型重抄（请用户去画布手改）。 */
      stage: 'llm' | 'validation' | 'too_large'
      error: string
      validationErrors?: string[]
      engineUsed: string | null
      repairRounds: number
    }

/** 喂给模型的流程 JSON 上限：再大就不让模型重抄了（抄丢一个字段比不改更糟）。 */
const REVISE_FLOW_JSON_CAP = 60_000
/** 上次结果喂给模型的正文上限。 */
const REVISE_RESULT_CAP = 8_000

/**
 * 修改规则（接在生成规则之后当 system 提示）。核心是「只改意见指向的地方」：
 * 没变的节点重跑时直接复用上次的结果（暖缓存按节点输入哈希命中），改了就会
 * 重新执行——既慢又花钱。
 */
export const REVISE_RULES = `现在不是从零生成：用户对一个已有工作流跑出来的结果提了意见，你的任务是按意见修改这个工作流。

规则：
1. 只改意见指向的地方——相关节点的 systemPrompt、输入模板或配置，必要时增删节点或连线；其余部分一律保持原样。
2. 没改动的节点必须原样保留：id 不变、data.name 不变、data 里的每个字段与取值都不变。
3. 意见是对成品的要求（再短一点、换个语气、加一节）→ 改产出成品的那个（那些）节点的指令；意见是对做法的要求（第二步不对、少查一个来源）→ 改对应的节点。
4. 只输出一个 JSON 对象，不要任何解释文字：
{"flow":{"nodes":[{"id":"…","type":"customNode","position":{"x":0,"y":0},"data":{…}}],"edges":[{"id":"…","source":"…","target":"…"}]},"changes":["一句话：改了哪里、为什么（给用户看的中文）"]}
   changes 写 1~3 条。判断流程不需要修改时，flow 原样输出，changes 写 ["流程无需修改"]。`

/** 流程 → 给模型看的 JSON：去掉布局坐标（成功后会重新排版），节点配置原样带全。 */
export function flowForPrompt(flow: FlowData): string {
  return JSON.stringify({
    nodes: flow.nodes.map((n) => ({ id: n.id, data: n.data })),
    edges: flow.edges,
  })
}

/** 修改任务的用户消息：原始需求 / 当前流程 / 上次结果 / 意见，四段带标题。 */
export function buildReviseUserMessage(args: {
  request: string
  flowJson: string
  resultText: string | null
  feedback: string
}): string {
  return [
    '## 用户的原始需求',
    args.request,
    '',
    '## 当前工作流（节点 type 一律是 customNode，节点类型看 data.name）',
    args.flowJson,
    '',
    '## 上一次运行得到的结果',
    args.resultText ?? '（这次运行没有产出——它在中途失败了）',
    '',
    '## 用户对结果的反馈',
    args.feedback,
  ].join('\n')
}

/**
 * 模型输出 → { flow, changes }。容忍两种形态：包了一层 { flow, changes }，
 * 或直接输出流程本身（此时没有改动说明）。其余交给修复循环。
 */
export function parseReviseOutput(
  text: string,
): { flow: unknown; changes: string[] } | { errors: string[] } {
  let raw: unknown
  try {
    raw = extractJson(text)
  } catch {
    return { errors: ['模型输出中找不到可解析的 JSON'] }
  }
  const obj = (raw ?? {}) as Record<string, unknown>
  const hasNodes = (v: unknown): boolean =>
    v != null && typeof v === 'object' && Array.isArray((v as { nodes?: unknown }).nodes)
  const wrapped = obj.flow !== undefined || obj.workflow !== undefined
  const flow = wrapped ? (obj.flow ?? obj.workflow) : obj
  if (!hasNodes(flow)) return { errors: ['JSON 里没有可用的 flow.nodes'] }
  const changes = Array.isArray(obj.changes)
    ? obj.changes
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        .map((c) => c.trim())
        .slice(0, 5)
    : []
  return { flow, changes }
}

/**
 * 没改动的节点用**原对象**回填：模型重抄一遍的 data 哪怕语义相同，也以原作为准
 * ——暖缓存按节点输入哈希复用，配置一字不差才稳妥地命中。
 *
 * 「模型没动这个节点」的判据：把**原节点**按同一套归一处理后再和模型给的比
 * （canonicalJson，键序无关）。归一会给缺 label / 思考档位的节点补缺省值——用户
 * 手搭的流程原本没有这些字段，不先归一就会被当成「改了」，既多存一个空版本、
 * 又让没变的节点白跑一遍。新增的节点与确实改过的节点都记进 changedNodeIds。
 */
export function preserveUnchangedNodes(
  current: FlowData,
  revised: FlowData,
): { flowData: FlowData; changedNodeIds: string[] } {
  const original = new Map(current.nodes.map((n) => [n.id, n]))
  const baseline = new Map(
    normalizeToCanonicalFlow(current).flowData.nodes.map((n) => [n.id, n] as const),
  )
  const changedNodeIds: string[] = []
  const nodes = revised.nodes.map((n) => {
    const orig = original.get(n.id)
    const base = baseline.get(n.id)
    if (orig && base && canonicalJson(base.data) === canonicalJson(n.data)) {
      return { ...orig, position: n.position }
    }
    changedNodeIds.push(n.id)
    return n
  })
  return { flowData: { ...revised, nodes }, changedNodeIds }
}

function edgeKey(e: FlowData['edges'][number]): string {
  return JSON.stringify([e.source, e.sourceHandle ?? null, e.target, e.targetHandle ?? null])
}

/** 两份流程的图是否相同（节点 id + 配置、连线；不看坐标、节点顺序与连线顺序）。 */
export function sameGraph(a: FlowData, b: FlowData): boolean {
  if (a.nodes.length !== b.nodes.length || a.edges.length !== b.edges.length) return false
  const byId = new Map(b.nodes.map((n) => [n.id, n]))
  for (const n of a.nodes) {
    const m = byId.get(n.id)
    if (!m || canonicalJson(n.data) !== canonicalJson(m.data)) return false
  }
  const keysOf = (edges: FlowData['edges']): string[] => edges.map(edgeKey).sort()
  return canonicalJson(keysOf(a.edges)) === canonicalJson(keysOf(b.edges))
}

/**
 * 按用户对结果的反馈修改一个已有流程（不落库——调用方负责存版本快照与审计）。
 * 与生成同一条管线：同一套规则提示、同一套归一与校验、同一轮修复；多两道保险：
 * 没改的节点用原对象回填（暖缓存命中），图没变就如实报 unchanged（不存空版本）。
 */
export async function reviseFlow(
  opts: ReviseFlowOptions,
  deps: Pick<GenerateDeps, 'loadAgents' | 'loadSkills' | 'callEngine'> = defaultGenerateDeps,
): Promise<ReviseFlowResult> {
  const flowJson = flowForPrompt(opts.currentFlow)
  if (flowJson.length > REVISE_FLOW_JSON_CAP) {
    return {
      status: 'failed',
      stage: 'too_large',
      error: '流程太大，不适合按意见自动修改——请到画布里手动调整',
      engineUsed: null,
      repairRounds: 0,
    }
  }
  const engineChoice = parseSelectedModel(opts.selectedChatModel)
  const [agents, skills] = await Promise.all([deps.loadAgents(), deps.loadSkills()])
  const messages: { role: string; content: string }[] = [
    {
      role: 'system',
      content: `${buildWorkflowGeneratorPrompt(opts.flowName, agents, skills)}\n\n${REVISE_RULES}`,
    },
    {
      role: 'user',
      content: buildReviseUserMessage({
        request: opts.flowName,
        flowJson,
        resultText: opts.resultText ? opts.resultText.slice(0, REVISE_RESULT_CAP) : null,
        feedback: opts.feedback,
      }),
    },
  ]
  let engineUsed: string | null = null
  try {
    const outcome = await runStructuredLlm({
      callEngine: (msgs) => deps.callEngine(engineChoice, msgs),
      messages,
      repairInstruction: buildRepairInstruction,
      maxRepairRounds: MAX_REPAIR_ROUNDS,
      onRepair: ({ round, errors }) =>
        log.info('revise repair round', { flowId: opts.flowId, round, errors }),
      parse: (text) => {
        const parsed = parseReviseOutput(text)
        if ('errors' in parsed) return { ok: false, errors: parsed.errors }
        // parseReviseOutput 已经确认 nodes 是数组——这里不会再走 parseFailed 分支
        const normalized = { ...normalizeToCanonicalFlow(parsed.flow), parseFailed: false }
        const verdict = validate(normalized)
        if (!verdict.ok) return { ok: false, errors: errorStrings(verdict.errors) }
        return {
          ok: true,
          value: {
            ...preserveUnchangedNodes(opts.currentFlow, normalized.flowData),
            changes: parsed.changes,
            warnings: verdict.warnings,
          },
        }
      },
    })
    engineUsed = outcome.engineUsed
    if (!outcome.ok) {
      return {
        status: 'failed',
        stage: 'validation',
        error: '按意见修改后的工作流未通过结构校验（已尝试一轮自动修复）',
        validationErrors: outcome.errors,
        engineUsed,
        repairRounds: outcome.repairRounds,
      }
    }
    const { flowData, changes, changedNodeIds, warnings } = outcome.value
    const engine = engineUsed ?? 'n/a'
    if (sameGraph(opts.currentFlow, flowData)) {
      return {
        status: 'unchanged',
        changes,
        engineUsed: engine,
        repairRounds: outcome.repairRounds,
      }
    }
    return {
      status: 'revised',
      // 坐标不可信，与生成同款按拓扑重排
      flowData: applyAutoLayout(flowData),
      changes,
      changedNodeIds,
      warnings,
      engineUsed: engine,
      repairRounds: outcome.repairRounds,
    }
  } catch (err) {
    log.warn('revise engine failed', { flowId: opts.flowId, engineUsed, error: String(err) })
    return { status: 'failed', stage: 'llm', error: String(err), engineUsed, repairRounds: 0 }
  }
}

/**
 * 生成内容风险扫描（2026-09-17 评审搁置项）：拓扑校验只管图形状，
 * 节点**内容**是另一层攻击面 —— 生成的 customFunction 会在运行时执行
 * （worker 隔离非沙箱）、HTTP url 会真实发请求。生成结果是「草稿」而非
 * 直接执行物，所以这里出**警告**不出错误：随响应与 generator_attempts
 * 落档，用户在画布上审阅草稿时知情。
 */
export function scanGeneratedFlowRisks(flow: FlowData): TopologyWarning[] {
  const warnings: TopologyWarning[] = []
  for (const node of flow.nodes) {
    const name = (node.data as { name?: string })?.name ?? node.id
    const flat = node.data as Record<string, unknown>
    if (name === 'customFunctionAgentflow') {
      warnings.push({
        message: `节点「${node.id}」包含 CustomFunction 代码 —— 运行时将在本机执行（隔离非沙箱），请先审阅 functionCode 再保存运行`,
      })
      const code = flat?.functionCode ?? flat?.code
      if (typeof code === 'string' && code.length > 16_384) {
        warnings.push({
          message: `节点「${node.id}」的 functionCode 超过 16KB —— 异常庞大，建议人工复核`,
        })
      }
      // R4（2026-10-07）：代码文本出现 $exec 而未声明 allowedCommands →
      // warning（生成物带指引；运行时 $exec 是 undefined，调用即结构化错误）
      const commandPerm = readNodePermission(node, PERMISSION_FIELDS.command)
      const usesExec = typeof code === 'string' && code.includes('$exec')
      if (usesExec && commandPerm.kind === 'absent') {
        warnings.push({
          message: `节点「${node.id}」的代码使用了 $exec 但未声明 allowedCommands —— 运行时 $exec 不可用（调用即失败）；需执行命令请在节点配置声明命令白名单，如 ["git","rg"]`,
        })
      }
    }
    if (name === 'httpAgentflow') {
      // R4（2026-10-07）：域名清单风险扫描——① 未声明 → 运行门会拒（缺省 enforce）；
      // ② 已声明且 url 静态可解析 → 逐条比对 hostname ∈ 清单（不一致 =
      // 运行时必拒的提前可见）；模板变量 URL 跳过静态判定（`{{…}}` 能被
      // URL 构造器吃成字面 hostname，须显式排除），诚实留给运行时守卫。
      const domainPerm = readNodePermission(node, PERMISSION_FIELDS.domain)
      const url = flat?.url
      if (domainPerm.kind === 'absent') {
        warnings.push({
          message: `节点「${node.id}」未声明 allowedDomains —— 起跑会被运行门拒绝；请声明域名清单，如 ["api.github.com"]`,
        })
      } else if (
        domainPerm.kind === 'declared' &&
        typeof url === 'string' &&
        url.length > 0 &&
        !hasTemplateVar(url)
      ) {
        try {
          const parsed = new URL(url)
          if (!isDomainAllowed(parsed.hostname, domainPerm.values)) {
            warnings.push({
              message: `节点「${node.id}」的 URL 域名 ${parsed.hostname} 不在 allowedDomains 清单内 —— 运行时将被域名守卫拒绝，请把清单与 URL 对齐`,
            })
          }
        } catch {
          // URL 非法形态：现有 URL 解析 warning 兜底，不重复报
        }
      }
      if (typeof url === 'string' && url.length > 0) {
        try {
          const parsed = new URL(url)
          if (parsed.protocol !== 'https:') {
            warnings.push({ message: `节点「${node.id}」的 URL 非 https（${parsed.protocol}）` })
          }
          if (isPrivateHttpHost(parsed.hostname)) {
            warnings.push({
              message: `节点「${node.id}」的 URL 指向内网/本机地址（${parsed.hostname}）—— 运行时会被 SSRF 守卫拦截，除非确有需要并开 DAGENTS_HTTP_ALLOW_PRIVATE`,
            })
          }
        } catch {
          warnings.push({
            message: `节点「${node.id}」的 URL 不是合法绝对地址（${String(url).slice(0, 80)}）`,
          })
        }
      }
    }
  }
  return warnings
}

function validate(normalized: {
  flowData: FlowData
  droppedNodes: string[]
  parseFailed: boolean
}):
  | { ok: true; warnings: TopologyWarning[] }
  | { ok: false; errors: TopologyError[]; warnings: TopologyWarning[] } {
  if (normalized.parseFailed) {
    return {
      ok: false,
      errors: [{ message: 'LLM 输出中找不到可解析的工作流 JSON' }],
      warnings: [],
    }
  }
  const verdict = validateFlowTopology(normalized.flowData)
  const contentRisks = scanGeneratedFlowRisks(normalized.flowData)
  if (verdict.ok) return { ok: true, warnings: [...verdict.warnings, ...contentRisks] }
  return { ok: false, errors: verdict.errors, warnings: [...verdict.warnings, ...contentRisks] }
}

/** chat 路径持久化 flow 后回填埋点（canvas 路径不落库，attempt 保持 flow_id 空）。 */
export async function attachFlowIdToAttempt(attemptId: string, flowId: string): Promise<void> {
  try {
    await runQuery(`UPDATE generator_attempts SET flow_id = $2::uuid WHERE id = $1::uuid`, [
      attemptId,
      flowId,
    ])
  } catch (err) {
    log.warn('attach flow to attempt failed', { attemptId, flowId, error: String(err) })
  }
}

// ─────────────────────────────────────────────────────────────────────────
// HTTP 路由（canvas BFF 薄代理的目标）
// ─────────────────────────────────────────────────────────────────────────

// FR-05（PRD 决议 D6）：新调用方用 camelCase `prompt`；`question` 是历史
// 名（Flowise 惯例）保留兼容 —— 两者其一必填，prompt 优先。
const generateBodySchema = z
  .object({
    question: z.string().trim().min(1).optional(),
    prompt: z.string().trim().min(1).optional(),
    selectedChatModel: z.string().optional(),
    source: z.enum(['chat', 'canvas']).default('canvas'),
    chatId: z.string().uuid().optional(),
  })
  .refine((v) => (v.question ?? v.prompt) !== undefined, {
    message: 'question or prompt is required',
    path: ['question'],
  })

flowGeneratorRoutes.post('/generate', async (c) => {
  const parsed = generateBodySchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return fail(c, 400, 'invalid generate request body', {
      issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  const { selectedChatModel, source, chatId } = parsed.data
  const question = parsed.data.prompt ?? parsed.data.question!

  const result = await generateFlow({ userDesc: question, source, chatId, selectedChatModel })

  if (result.status === 'success') {
    // FR-13（PRD 收窄版）：生成节点绑定透明化 —— 哪些节点是 Agent 档、
    // 绑没绑 agentId、将以什么档位跑，确认侧一句话可见。
    const agentNodes = (result.flowData.nodes as Array<{ data?: Record<string, unknown> }>).filter(
      (n) => n.data?.name === 'platformAgentAgentflow',
    )
    return ok(c, {
      flowData: result.flowData,
      warnings: result.warnings,
      droppedNodes: result.droppedNodes,
      engine: result.engineUsed,
      repairRounds: result.repairRounds,
      attemptId: result.attemptId,
      bindings: {
        agentNodeCount: agentNodes.length,
        unboundAgentNodeCount: agentNodes.filter((n) => !readNodeAgentId(n)).length,
        note:
          agentNodes.length === 0
            ? '纯 LLM 节点：CLI 文本档执行（无工具）'
            : 'Agent 节点将以本机 CLI 执行（带工具）——未显式绑定 agentId 的节点用默认 agent',
      },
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
  return fail(c, 502, `工作流生成失败: ${result.error}`, {
    stage: result.stage,
    engine: result.engineUsed,
  })
})
