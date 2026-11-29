import { randomUUID } from 'node:crypto'
import { createLogger } from '@dagents/shared'
import { type FlowData } from '@dagents/workflow'
import { executeInline } from '../inline-executor.js'
import { INLINE_SUPPORTED_KINDS } from '../lib/agent-kinds.js'
import { persistComplete } from './internal-runs-helpers.js'
import { enqueueTask } from './dispatch/service.js'
import { sendToRunNode } from './workflow-clients.js'
import { assembleWorkflowEngine, classifyAbortReason } from './workflow-engine-service.js'
import { generateFlow, attachFlowIdToAttempt } from './flow-generator.js'
import { executionRegistry, type ExecutionHandle } from '../execution-registry.js'
import type { RunLiveTap } from '../run-live-registry.js'
import { persistCancelled } from './internal-runs-helpers.js'
import {
  getChatRouting,
  bindChatAgent,
  persistChatBindingOverrides,
  setChatStatusRunning,
  markChatRunningWithFlow,
  getChatDirectoryPath,
  getChatAgentAndDirectoryPath,
  insertSystemMessageReturningId,
  insertSystemMessageDatedNow,
} from '../repositories/chats.repo.js'
import {
  findAgentIdByName,
  findFirstAgentByKinds,
  findFirstAgentAny,
} from '../repositories/agents.repo.js'
import {
  findAgentDaemonIdByName,
  findFirstAgentDaemonByKinds,
  findFirstAgentDaemonAny,
} from '../repositories/agent-daemons.repo.js'
import {
  findRunnableFlowIdByName,
  getFlowDataById,
  insertDraftFlow,
} from '../repositories/workflows.repo.js'
import { insertDirectDaemonRunRow } from '../repositories/runs.repo.js'
import {
  tryAcquireRunSlot,
  recordRunFinished,
  runGateStats,
  MAX_CONCURRENT_RUNS,
} from '../lib/run-gate.js'

const log = createLogger({ svc: 'gateway:chat-execute' })

export type CommandKind = 'flow' | 'daemon' | 'agent' | 'workflow'

export interface ParsedCommand {
  kind: CommandKind
  target: string | null
  message: string
}

/**
 * Parse a @-prefixed command from message content.
 * Returns null when content is not a command (the common case — default agent routing).
 *
 *   @flow <name> <message...>     → { kind: 'flow', target: '<name>', message: '<message...>' }
 *   @daemon <message...>          → { kind: 'daemon', target: null, message: '<message...>' }
 *   @agent <name> <message...>    → { kind: 'agent', target: '<name>', message: '<message...>' }
 */
export function parseCommand(content: string): ParsedCommand | null {
  if (!content.startsWith('@')) return null
  const parts = content.slice(1).split(/\s+/)
  const kind = parts[0]
  if (kind !== 'flow' && kind !== 'daemon' && kind !== 'agent' && kind !== 'workflow') return null

  if (kind === 'daemon') {
    const message = parts.slice(1).join(' ').trim()
    return { kind: 'daemon', target: null, message }
  }

  if (kind === 'workflow') {
    const message = parts.slice(1).join(' ').trim()
    return { kind: 'workflow', target: null, message }
  }

  const target = parts[1] ?? ''
  const message = parts.slice(2).join(' ').trim()
  return { kind, target, message }
}

/**
 * Decide how a chat message should be routed after the user message is written.
 *
 *  - @flow / @daemon / @agent  → dispatch via scheduler/dispatch/agent-override; return JSON
 *  - default                   → caller pulls SSE from /chats/:id/stream using chatRunId
 *
 * The function does NOT execute the flow itself — it only resolves the routing
 * decision and (for @-commands) writes a system message + kicks off the
 * downstream call. The SSE stream route owns the actual workflow execution
 * using the internal @dagents/workflow engine so the client gets token-by-token
 * rendering.
 */
export async function routeMessage(
  chatId: string,
  content: string,
  opts: { agentIdOverride?: string; flowIdOverride?: string },
): Promise<RouteResult> {
  // 1. Fetch chat row to know agent_id / flow_id
  let chat: Awaited<ReturnType<typeof getChatRouting>>
  try {
    chat = await getChatRouting(chatId)
  } catch (err) {
    log.error('routeMessage chat lookup failed', { chatId, error: String(err) })
    return { mode: 'json', error: 'chat lookup failed' }
  }
  if (!chat) return { mode: 'json', error: 'chat not found' }

  const cmd = parseCommand(content)

  // 2. @-command routing
  if (cmd) {
    return await routeCommand(chatId, cmd, opts)
  }

  // 3. Default routing: agent_id → inline executor (WS push);
  //    flow_id → SSE stream (caller pulls /chats/:id/stream).
  const flowId = opts.flowIdOverride ?? chat.flow_id
  let agentId = opts.agentIdOverride ?? chat.agent_id

  // "auto" fallback: when neither override nor chat.agent_id is set, pick an
  // agent that can actually run inline (CLI kinds). Prefer the agents table
  // (v0.3 domain model), fall back to agent_daemons (legacy dispatch model).
  // Kind 过滤是必须的：remote 等类型需要 daemon 在线，inline executor 无法
  // spawn —— 若不过滤，auto 会话可能绑定到必然执行失败的 agent。
  // 兜底顺序：① agents 表可本机执行 → ② agent_daemons 可本机执行 →
  // ③ agents 表任意（执行时报友好错误）→ ④ agent_daemons 任意。
  if (!flowId && !agentId) {
    const inlineKinds = [...INLINE_SUPPORTED_KINDS]
    const pickAgentId = async (lookup: () => Promise<string | null>): Promise<string | null> => {
      try {
        return await lookup()
      } catch (err) {
        log.error('routeMessage auto-agent lookup failed', { chatId, error: String(err) })
        return null
      }
    }
    agentId =
      (await pickAgentId(() => findFirstAgentByKinds(inlineKinds))) ??
      (await pickAgentId(() => findFirstAgentDaemonByKinds(inlineKinds))) ??
      (await pickAgentId(() => findFirstAgentAny())) ??
      (await pickAgentId(() => findFirstAgentDaemonAny()))

    // Persist the resolved agent onto the chat row so subsequent messages
    // skip this lookup (and the chat-detail context panel shows the binding).
    if (agentId) {
      try {
        await bindChatAgent(chatId, agentId)
      } catch (err) {
        log.warn('routeMessage auto-agent persist failed', { chatId, agentId, error: String(err) })
      }
    }
  }

  if (!flowId && !agentId) {
    return {
      mode: 'json',
      error: 'no agent or flow bound to chat — set chat.agentId or chat.flowId, or use @agent',
    }
  }

  // Persist agent/flow overrides onto the chat row so subsequent reads
  // (stream endpoint, WS subscribers) see the same binding.
  const overrides: { agentId?: string; flowId?: string } = {}
  if (opts.agentIdOverride && opts.agentIdOverride !== chat.agent_id) {
    overrides.agentId = opts.agentIdOverride
  }
  if (opts.flowIdOverride && opts.flowIdOverride !== chat.flow_id) {
    overrides.flowId = opts.flowIdOverride
  }
  if (overrides.agentId !== undefined || overrides.flowId !== undefined) {
    try {
      await persistChatBindingOverrides(chatId, overrides)
    } catch (err) {
      log.warn('routeMessage override persist failed', { chatId, error: String(err) })
    }
  }

  // ─── Agent path: spawn claude CLI inline, push tokens via WebSocket ───
  // Browser subscribes to /ws?chat=<id> (or sends {type:'subscribe',chatId})
  // and receives chat:message / chat:done / chat:error frames. The HTTP
  // response returns immediately with mode='json' so the client can render
  // an optimistic assistant bubble and let WS fill it in.
  if (agentId) {
    // Resolve cwd from the chat's directory binding so claude runs against
    // the user's project (matches the directory selector in the UI).
    let cwd: string | undefined
    try {
      cwd = await getChatDirectoryPath(chatId)
    } catch (err) {
      log.warn('routeMessage directory lookup failed', { chatId, error: String(err) })
    }

    const runId = randomUUID()
    // Fire-and-forget — the executor writes the assistant message and
    // pushes chat:done when finished. We don't await here so the HTTP
    // response returns immediately.
    void executeInline(chatId, agentId, content, { cwd }).catch((err) => {
      log.error('executeInline failed', { chatId, agentId, runId, error: String(err) })
    })

    return {
      mode: 'json',
      payload: {
        status: 'executing',
        message: 'Agent task started; streaming via WebSocket',
        runId,
      },
    }
  }

  // ─── Flow path: caller pulls SSE from /chats/:id/stream ───
  try {
    await setChatStatusRunning(chatId)
  } catch (err) {
    log.warn('routeMessage status=running update failed', { chatId, error: String(err) })
  }

  return { mode: 'stream', chatRunId: randomUUID() }
}

async function routeCommand(
  chatId: string,
  cmd: ParsedCommand,
  _opts: { agentIdOverride?: string; flowIdOverride?: string },
): Promise<RouteResult> {
  // Write a system message acknowledging the command so the user sees feedback.
  // The downstream invocation (executeInline for @agent; scheduler/dispatch for
  // @flow/@daemon) is dispatched below by kind.
  const ack = formatCommandAck(cmd)
  let systemMessageId: string | undefined
  try {
    systemMessageId = await insertSystemMessageReturningId(
      chatId,
      ack.text,
      JSON.stringify({ command: cmd }),
    )
  } catch (err) {
    log.error('routeCommand system message insert failed', { chatId, error: String(err) })
    return { mode: 'json', error: 'command ack failed' }
  }

  switch (cmd.kind) {
    case 'agent':
      return routeAgentCommand(chatId, cmd, systemMessageId)
    case 'flow':
      return routeFlowCommand(chatId, cmd, systemMessageId)
    case 'daemon':
      return routeDaemonCommand(chatId, cmd, systemMessageId)
    case 'workflow':
      return routeWorkflowCommand(chatId, cmd, systemMessageId)
  }
}

/**
 * Route an @agent command: resolve the agent by name from agent_daemons,
 * resolve the chat's cwd from its directory binding, then fire-and-forget
 * executeInline (which spawns the claude CLI, streams tokens via WS, and
 * writes the assistant message on completion). Returns immediately so the
 * HTTP response can render an optimistic ack.
 */
async function routeAgentCommand(
  chatId: string,
  cmd: ParsedCommand,
  systemMessageId: string | undefined,
): Promise<RouteResult> {
  // Resolve agent by name (cmd.target) → agentId.
  // Check both agents (v0.3 domain model) and agent_daemons (legacy).
  let agentId: string | null
  try {
    agentId = await findAgentIdByName(cmd.target ?? '')
    if (!agentId) {
      // fallback to agent_daemons
      agentId = await findAgentDaemonIdByName(cmd.target ?? '')
    }
  } catch (err) {
    log.error('routeAgentCommand agent lookup failed', {
      chatId,
      target: cmd.target,
      error: String(err),
    })
    return {
      mode: 'json',
      payload: {
        ack: `⚡ Agent not found: ${cmd.target}`,
        command: cmd,
        systemMessageId,
        error: 'agent lookup failed',
      },
      systemMessageId,
    }
  }

  if (!agentId) {
    return {
      mode: 'json',
      payload: {
        ack: `⚡ Agent not found: ${cmd.target}`,
        command: cmd,
        systemMessageId,
        error: 'agent not found',
      },
      systemMessageId,
    }
  }

  // Resolve cwd from the chat's directory binding so claude runs against
  // the user's project (matches the directory selector in the UI).
  let cwd: string | undefined
  try {
    cwd = await getChatDirectoryPath(chatId)
  } catch (err) {
    log.warn('routeAgentCommand directory lookup failed', { chatId, error: String(err) })
  }

  // Fire-and-forget executeInline — it writes the assistant message and
  // pushes chat:done via wsHub when finished. We don't await here so the
  // HTTP response returns immediately with the ack.
  const runId = randomUUID()
  void executeInline(chatId, agentId, cmd.message || '(no message)', { cwd }).catch((err) => {
    log.error('routeAgentCommand executeInline failed', {
      chatId,
      agentId,
      runId,
      error: String(err),
    })
  })

  return {
    mode: 'json',
    payload: {
      ack: `⚡ Routed to agent: ${cmd.target}`,
      command: cmd,
      systemMessageId,
      runId,
    },
    systemMessageId,
  }
}

/**
 * Route a @flow command: resolve the flow by name from the `flows` table,
 * mark the chat as running + bind the flow_id, then fire-and-forget execute
 * the workflow via the `@dagents/workflow` engine (mirroring the pattern in
 * `workflows.ts` POST /:id/run). The result is written back to chat via
 * `persistComplete` (assistant message + chat:done WS broadcast).
 *
 * Returns immediately with an ack payload so the HTTP response can render an
 * optimistic bubble; the actual execution happens asynchronously.
 */
async function routeFlowCommand(
  chatId: string,
  cmd: ParsedCommand,
  systemMessageId: string | undefined,
): Promise<RouteResult> {
  // Resolve flow by name (cmd.target). Exclude 'archived' flows — only
  // draft + published are runnable from chat.
  let flowId: string | null
  try {
    flowId = await findRunnableFlowIdByName(cmd.target ?? '')
  } catch (err) {
    log.error('routeFlowCommand flow lookup failed', {
      chatId,
      target: cmd.target,
      error: String(err),
    })
    return {
      mode: 'json',
      payload: {
        ack: `⚡ Flow lookup failed: ${cmd.target}`,
        command: cmd,
        systemMessageId,
        error: 'flow lookup failed',
      },
      systemMessageId,
    }
  }

  if (!flowId) {
    return {
      mode: 'json',
      payload: {
        ack: `⚡ Flow not found: ${cmd.target}`,
        command: cmd,
        systemMessageId,
        error: 'flow not found',
      },
      systemMessageId,
    }
  }

  // run 并发闸（稳定性专项）：达上限诚实拒绝（chat 尚未标记 running，
  // 拒绝不留半状态）；release 与终态计数挂在异步执行的 .finally。
  const releaseRunSlot = tryAcquireRunSlot()
  if (!releaseRunSlot) {
    return {
      mode: 'json',
      payload: {
        ack: `⚡ 并发运行已达上限（${MAX_CONCURRENT_RUNS()}）——请取消闲置运行或稍后重试`,
        command: cmd,
        systemMessageId,
        error: 'concurrent run cap reached',
        active: runGateStats().active,
      },
      systemMessageId,
    }
  }

  // Mark chat as running + bind flow_id (text column — accepts any string).
  await markChatRunningWithFlow(flowId, chatId).catch((err) => {
    log.warn('routeFlowCommand status update failed', { chatId, flowId, error: String(err) })
  })

  const runId = randomUUID()

  // Cancellation handle (spec D4): @flow executions register like inline ones,
  // keyed by chat — POST /chats/:id/cancel aborts the engine signal.
  const abort = new AbortController()
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const handle: ExecutionHandle = {
    chatId,
    runId,
    kind: 'chat-flow',
    startedAt: Date.now(),
    abort: (reason?: string) => abort.abort(new Error(reason ?? 'cancelled by caller')),
    // 运行中插话（2026-09-08 可操作终端）：@flow 触发的运行与画布直跑同权
    sendToNode: (nodeId: string, text: string) => sendToRunNode(runId, nodeId, text),
    done,
  }
  executionRegistry.register(handle)

  // Fire-and-forget execution — persistComplete writes the assistant message
  // and pushes chat:done via wsHub when finished. We don't await here so the
  // HTTP response returns immediately with the ack.
  let finalRunStatus: string | null = null
  void (async () => {
    const startedAt = Date.now()
    // run-live 收口句柄提到 try 外：装配之后任何失败路径（含 catch）都要关流，
    // 否则画布旁观者靠 2 分钟 idle 兜底才发现结束（架构审计 G4）。
    let live: RunLiveTap | undefined
    try {
      const flowRow = await getFlowDataById(flowId)
      if (!flowRow) {
        await writeErrorSystemMessage(chatId, `Flow execution failed: flow ${flowId} not loadable`)
        await persistComplete({
          chatId,
          runId,
          output: `Flow execution failed: flow ${cmd.target} not loadable`,
          status: 'failed',
          durationMs: Date.now() - startedAt,
        })
        return
      }

      const flowData = flowRow.flow_data as FlowData
      if (!flowData || !Array.isArray(flowData.nodes) || !Array.isArray(flowData.edges)) {
        await persistComplete({
          chatId,
          runId,
          output: `Flow execution failed: invalid flow data for ${cmd.target}`,
          status: 'failed',
          durationMs: Date.now() - startedAt,
        })
        return
      }

      // 引擎装配单一来源（workflows.ts / chats.ts 同款）—— 此前这里是
      // 手工镜像副本，漏接了 spanWriter：@flow 触发的运行在画布旁观里
      // 永远「无进度」。现在与画布直跑同源（2026-09-17 评审修复）。
      const {
        executor,
        live: liveTap,
        baseOptions,
      } = assembleWorkflowEngine({
        flowData,
        runId,
        flowId,
        logger: log,
        flowContextMd: flowRow.context_md ?? null,
      })
      live = liveTap

      const result = await executor.execute(flowData, cmd.message, {
        ...baseOptions,
        chatId,
        runId,
        state: {},
        isLastNode: true,
        startInput: cmd.message,
        signal: abort.signal,
      })

      const durationMs = Date.now() - startedAt
      if (result.status === 'cancelled') {
        // R3（§3.3，2026-10-07）：cancelled→stopped 写新 + stopReason 归属
        // （superseded = chat 域 latest-wins）。@flow 路径不写 runs 行（现状），
        // 中止来源经 chat:cancelled WS 帧透出（客户端过滤 superseded 通知）。
        const stopReason = classifyAbortReason(abort.signal)
        live?.finish('stopped', stopReason)
        finalRunStatus = 'stopped'
        await persistCancelled({
          chatId,
          runId,
          durationMs,
          reason: 'user cancelled',
          stopReason,
        })
        return
      }
      // partial_success（2026-10-04 失败分支隔离）：有产出——按完成走，
      // 聊天里如实带一行提示（用户不需要区分引擎内部状态机）。
      if (result.status === 'success' || result.status === 'partial_success') {
        // finalOutput is Record<string, unknown> | null — extract a string
        // for chat rendering. DirectReply nodes emit { content: string };
        // fall back to JSON for any other shape.
        const out = result.finalOutput
        const output =
          out && typeof out.content === 'string'
            ? out.content
            : out != null
              ? JSON.stringify(out)
              : ''
        live?.finish(result.status === 'success' ? 'completed' : 'partial_success')
        finalRunStatus = 'completed'
        await persistComplete({
          chatId,
          runId,
          output:
            (result.status === 'partial_success'
              ? '（部分分支失败，以下为完成分支的产出）\n\n'
              : '') + (output || `(flow ${cmd.target} completed with no output)`),
          status: 'completed',
          durationMs,
        })
      } else if (result.status === 'budget_exceeded') {
        live?.finish('budget_exceeded')
        finalRunStatus = 'failed'
        await persistComplete({
          chatId,
          runId,
          output: `Flow 停机：${result.error ?? 'token 预算超限'}`,
          status: 'failed',
          durationMs,
        })
      } else {
        live?.finish('failed')
        await persistComplete({
          chatId,
          runId,
          output: `Flow execution failed: ${result.error ?? 'unknown error'}`,
          status: 'failed',
          durationMs,
        })
      }
    } catch (err) {
      live?.finish('failed')
      log.error('routeFlowCommand execution failed', {
        chatId,
        flowId,
        runId,
        error: String(err),
      })
      try {
        await persistComplete({
          chatId,
          runId,
          output: `Flow execution failed: ${String(err)}`,
          status: 'failed',
          durationMs: Date.now() - startedAt,
        })
      } catch (persistErr) {
        log.error('routeFlowCommand persistComplete failed', {
          chatId,
          runId,
          error: String(persistErr),
        })
      }
    }
  })()
    .catch((err) => {
      log.error('routeFlowCommand async loop crashed', { chatId, runId, error: String(err) })
    })
    .finally(() => {
      resolveDone()
      executionRegistry.unregister(handle)
      releaseRunSlot()
      // 早退路径（flow 不可加载等）与异常路径全部 persist 'failed'——
      // finalRunStatus 为 null 时按 failed 计，与落库语义一致。
      recordRunFinished(finalRunStatus ?? 'failed')
    })

  return {
    mode: 'json',
    payload: {
      ack: `⚡ Flow triggered: ${cmd.target}`,
      command: cmd,
      systemMessageId,
      runId,
      flowId,
    },
    systemMessageId,
  }
}

/**
 * Route a @workflow command through the unified generation pipeline
 * (`routes/flow-generator.ts` — the same service the canvas GenerateFlowDialog
 * proxies). Success persists a validated draft flow + canvas link; failure is
 * EXPLICIT — the old silent three-node fallback template is gone
 * (docs/product-plan.md 方案 A1/A2：静默降级率必须为 0).
 */
async function routeWorkflowCommand(
  chatId: string,
  cmd: ParsedCommand,
  systemMessageId: string | undefined,
): Promise<RouteResult> {
  const runId = randomUUID()
  const userDesc = cmd.message || '创建一个简单的工作流'

  // Fire-and-forget — generation + DB insert happen async, result pushed via WS.
  void (async () => {
    const startedAt = Date.now()
    try {
      const result = await generateFlow({ userDesc, source: 'chat', chatId })

      if (result.status === 'failed') {
        const hint =
          result.stage === 'validation'
            ? '生成的内容未通过结构校验（已自动修复一轮）。可以直接重试一次，或换一个更具体的描述。'
            : '生成引擎调用失败。请确认本机 CLI 可用，或在 设置 → LLM Provider 配置 Provider 后重试。'
        const detail = result.validationErrors?.length
          ? `\n\n**校验问题**:\n${result.validationErrors.map((e) => `- ${e}`).join('\n')}`
          : `\n\n> ${result.error}`
        await persistComplete({
          chatId,
          runId,
          output: `❌ 工作流生成失败，本次没有创建任何流程。\n\n${hint}${detail}`,
          status: 'failed',
          durationMs: Date.now() - startedAt,
        })
        return
      }

      // Persist the validated flow as a draft.
      const flowName = userDesc.slice(0, 40).trim() || 'AI生成的工作流'
      const flowId = await insertDraftFlow(
        flowName,
        `由聊天 @workflow 命令生成: ${userDesc}`,
        JSON.stringify(result.flowData),
      )

      if (result.attemptId) await attachFlowIdToAttempt(result.attemptId, flowId)

      log.info('routeWorkflowCommand flow created', {
        chatId,
        runId,
        flowId,
        nodeCount: result.flowData.nodes.length,
        engine: result.engineUsed,
        repairRounds: result.repairRounds,
      })

      const canvasUrl = `/workflows/${flowId}/canvas`
      const lines = [
        `✅ 工作流已创建（已通过结构校验）！`,
        ``,
        `**名称**: ${flowName}`,
        `**节点数**: ${result.flowData.nodes.length}`,
        `**引擎**: ${result.engineUsed}${result.repairRounds > 0 ? `（自动修复 ${result.repairRounds} 轮后通过）` : ''}`,
        ``,
        `👉 [打开画布编辑](${canvasUrl})`,
        ``,
        `你可以在画布中调整节点参数，然后点击"发布"来运行它。`,
      ]
      if (result.droppedNodes.length > 0) {
        lines.push(
          ``,
          `⚠️ 生成结果中有 ${result.droppedNodes.length} 个无法识别的节点被丢弃（${result.droppedNodes.join(', ')}），建议在画布中检查补齐。`,
        )
      }
      for (const w of result.warnings) {
        lines.push(``, `⚠️ ${w.message}`)
      }

      await persistComplete({
        chatId,
        runId,
        output: lines.join('\n'),
        status: 'completed',
        durationMs: Date.now() - startedAt,
      })
    } catch (err) {
      log.error('routeWorkflowCommand failed', { chatId, runId, error: String(err) })
      try {
        await persistComplete({
          chatId,
          runId,
          output: `❌ 工作流创建失败: ${String(err)}`,
          status: 'failed',
          durationMs: Date.now() - startedAt,
        })
      } catch (persistErr) {
        log.error('routeWorkflowCommand persistComplete failed', {
          chatId,
          runId,
          error: String(persistErr),
        })
      }
    }
  })()

  return {
    mode: 'json',
    payload: {
      ack: `⚡ 正在用 AI 生成工作流: ${userDesc}`,
      command: cmd,
      systemMessageId,
      runId,
    },
    systemMessageId,
  }
}

async function writeErrorSystemMessage(chatId: string, text: string): Promise<void> {
  await insertSystemMessageDatedNow(chatId, text).catch((err) => {
    log.error('writeErrorSystemMessage failed', { chatId, error: String(err) })
  })
}

/**
 * Route a @daemon command: read the chat's bound agent_id (used as the
 * `agentDaemonId` for dispatch) and its directory (used as `cwd`), then POST
 * to dispatch `/api/v1/dispatch/invoke` to enqueue a task on the agent's
 * daemon. Dispatch inserts a `dispatch_tasks` row at status `queued` and
 * returns `{ taskId }` immediately — the daemon later pulls the task via
 * `/daemons/:id/tasks/claim` and runs it async.
 *
 * Returns immediately with an ack payload containing `runId` + `taskId` so the
 * HTTP response can render an optimistic bubble. The chat is marked
 * `running`; completion is signalled separately:
 *
 *   - Dispatch's future callback to gateway `/internal/runs/:runId/complete`
 *     (spec §5.2 — NOT yet wired on the dispatch side; tracked separately), OR
 *   - The existing `recoverStaleRuns` cleanup mechanism resets stale chats.
 *
 * This fire-and-forget contract is acceptable for Task 1.4.
 */
async function routeDaemonCommand(
  chatId: string,
  cmd: ParsedCommand,
  systemMessageId: string | undefined,
): Promise<RouteResult> {
  // @daemon requires chat.agent_id (used as agentDaemonId for dispatch).
  // LEFT JOIN directories so chats without a directory still resolve (cwd undefined).
  let chat: Awaited<ReturnType<typeof getChatAgentAndDirectoryPath>>
  try {
    chat = await getChatAgentAndDirectoryPath(chatId)
  } catch (err) {
    log.error('routeDaemonCommand chat lookup failed', { chatId, error: String(err) })
    return {
      mode: 'json',
      payload: {
        ack: `⚡ Daemon invoke failed: chat lookup`,
        command: cmd,
        systemMessageId,
        error: 'chat lookup failed',
      },
      systemMessageId,
    }
  }

  if (!chat?.agent_id) {
    return {
      mode: 'json',
      payload: {
        ack: `⚡ Daemon invoked: ${cmd.message}`,
        command: cmd,
        systemMessageId,
        error: 'no agent bound to chat',
      },
      systemMessageId,
    }
  }

  const runId = randomUUID()
  try {
    const { taskId } = await enqueueTask({
      agentDaemonId: chat.agent_id,
      runId,
      prompt: cmd.message,
      execOptions: { cwd: chat.directory_path ?? undefined },
    })

    // 落真实 runs 行（2026-09-06）：此前 runId 是幻影（无 runs 行）——
    // chat 取消无法级联到 dispatch 任务、boot 清扫也收敛不到它、
    // 完成回执的 usage rollup 被迫跳过。现在三点全部打通。
    await insertDirectDaemonRunRow({
      runId,
      identifier: `daemon-${cmd.message.slice(0, 24)}`,
      agentDaemonId: chat.agent_id,
      inputJson: JSON.stringify({ prompt: cmd.message }),
      chatId,
    }).catch((err) => {
      log.warn('routeDaemonCommand runs row insert failed', { chatId, runId, error: String(err) })
    })

    // Mark chat running — daemon will complete async (see jsdoc above).
    await setChatStatusRunning(chatId).catch((err) => {
      log.warn('routeDaemonCommand status=running update failed', {
        chatId,
        runId,
        error: String(err),
      })
    })

    return {
      mode: 'json',
      payload: {
        ack: `⚡ Daemon invoked: ${cmd.message}`,
        command: cmd,
        systemMessageId,
        runId,
        taskId,
      },
      systemMessageId,
    }
  } catch (err) {
    log.error('routeDaemonCommand dispatch invoke failed', { chatId, runId, error: String(err) })
    return {
      mode: 'json',
      payload: {
        ack: `⚡ Daemon invoke error: ${String(err)}`,
        command: cmd,
        systemMessageId,
        error: String(err),
      },
      systemMessageId,
    }
  }
}

function formatCommandAck(cmd: ParsedCommand): { text: string } {
  switch (cmd.kind) {
    case 'flow':
      return { text: `⚡ Flow triggered: ${cmd.target}${cmd.message ? ` — "${cmd.message}"` : ''}` }
    case 'daemon':
      return { text: `⚡ Daemon invoked: ${cmd.message}` }
    case 'agent':
      return { text: `⚡ Routed to agent: ${cmd.target}` }
    case 'workflow':
      return { text: `⚡ 正在工作流生成中: ${cmd.message}` }
  }
}

export interface RouteResult {
  /** 'stream' = caller pulls SSE from /chats/:id/stream; 'json' = return payload directly. */
  mode: 'stream' | 'json'
  /** When mode='stream', the chatRunId the client uses to subscribe. */
  chatRunId?: string
  /** When mode='json', the response payload (e.g. { taskId } from @daemon). */
  payload?: Record<string, unknown>
  /** When mode='json' and the route failed, an error string. */
  error?: string
  /** When the route writes a system message into chat_messages, its id (for client correlation). */
  systemMessageId?: string
}
