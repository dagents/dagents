/**
 * Agent execution contracts.
 *
 * Translated from multica `server/pkg/agent/agent.go` (Go `Backend` interface)
 * to TypeScript, with the v0.2 漏字段补全 called out in
 * `docs/superpowers/specs/2026-07-08-mvp-execution-plan-design.md` §0.5:
 *   - `ExecOptions.extraArgs` / `customArgs` (multica 双层 CLI 透传)
 *   - `ExecOptions.inactivityTimeoutMs` (multica `SemanticInactivityTimeout`)
 *   - `AgentEvent` `log` variant (multica `MessageLog`)
 * This package is zero-dependency and is the Gate-1 产出物: every layer
 * (daemon, dispatch, db) depends on these types.
 */

/**
 * Canonical agent-type whitelist — the adapters that have real-CLI regression
 * coverage. 2026-11: 收敛到 claude + openclaw（其余 15 个从未真机验证的适配器
 * 连同 daemon 派遣模型一并移除）。存量 agents 行里的旧 kind 不迁移：读侧按
 * 「不支持的类型」如实呈现，不再假装有适配器。
 */
export type AgentType = 'claude' | 'openclaw'

/**
 * Structured logger shape. Defined inline here so `@dagents/contracts` stays
 * zero-dependency (the concrete logger lives in `@dagents/shared`); `BackendConfig`
 * only needs the call surface.
 */
export interface Logger {
  debug(msg: string, ctx?: unknown): void
  info(msg: string, ctx?: unknown): void
  warn(msg: string, ctx?: unknown): void
  error(msg: string, ctx?: unknown): void
}

/** Per-backend configuration. Mirrors multica `agent.Config`. */
export interface BackendConfig {
  /** Path to the CLI binary (e.g. `claude`, `openclaw`). */
  executablePath: string
  /** Extra environment variables passed to the subprocess. */
  env?: Record<string, string>
  /** Structured logger; backends should fall back to a no-op logger when omitted. */
  logger?: Logger
}

/** Reasoning/effort level, unioned across runtimes that honour it. */
export type ThinkingLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * Per-execution options. Mirrors multica `agent.ExecOptions`.
 * `extraArgs` / `customArgs` / `inactivityTimeoutMs` are the v0.2 补全 fields.
 */
export interface ExecOptions {
  cwd?: string
  model?: string
  /** Consumed only by backends that can pass developer/system instructions. */
  systemPrompt?: string
  maxTurns?: number
  /** Hard wall-clock deadline (multica `Timeout`). */
  timeoutMs?: number
  /** Silent-period watchdog (multica `SemanticInactivityTimeout`). */
  inactivityTimeoutMs?: number
  /** Non-empty resumes a previous agent session (multica `ResumeSessionID`). */
  resumeSessionId?: string
  /** Daemon-wide default CLI args, appended before `customArgs` (multica `ExtraArgs`). */
  extraArgs?: string[]
  /** Per-agent CLI args, appended after `extraArgs` (multica `CustomArgs`). */
  customArgs?: string[]
  /** MCP server config passed via `--mcp-config` (multica `McpConfig`). */
  mcpConfig?: unknown
  /** Runtime-native reasoning/effort value; empty/undefined = runtime default. */
  thinkingLevel?: ThinkingLevel
  /**
   * Caller-initiated cancellation (execution-cancellation spec D1): aborting
   * the signal must make the backend kill the child (SIGTERM→SIGKILL) and
   * resolve `AgentResult.status = 'cancelled'`. Already-aborted signals are
   * honored too (kill right after spawn).
   */
  signal?: AbortSignal
}

/** A running agent execution: streaming events + a single final result. */
export interface AgentSession {
  /** Streamed events; the iterable ends when the agent finishes. */
  events: AsyncIterable<AgentEvent>
  /** Resolves exactly once with the final outcome. */
  result: Promise<AgentResult>
  /**
   * Mid-run user message injection (operable-terminal PRD, 2026-09-08) —
   * writes a JSON-framed user message to the agent's stdin while the session
   * is live. Only backends with a bidirectional input channel implement it
   * (claude via `--input-format stream-json`); `undefined` = unsupported.
   * Returns false when the session can no longer accept input (already
   * finishing / process gone) — the caller surfaces that honestly.
   */
  send?(text: string): boolean
}

/**
 * Unified event emitted by an agent during execution.
 * Mirrors multica `agent.Message` (discriminated by `MessageType`).
 */
export type AgentEvent =
  | { type: 'text'; content: string }
  | { type: 'thinking'; content: string }
  | { type: 'tool-use'; tool: string; callId: string; input: unknown }
  | { type: 'tool-result'; tool: string; callId: string; output: string }
  | { type: 'status'; status: string; sessionId?: string }
  | { type: 'log'; content: string }
  | { type: 'error'; content: string }

/**
 * `status` 事件的受控词汇表（2026-09-17 收敛：此前各适配器与 gateway 各自
 * 硬编码字符串，新增状态编译器零感知 —— turn-boundary 就是这样私生进来的）。
 * 类型上仍允许任意 string（向后兼容存量适配器），但新代码必须引用这些常量。
 */
export const AgentStatus = {
  /** 会话/适配器启动。 */
  Started: 'started',
  /** 插话已并入，开始新的 turn（claude stream-json 中间 result 帧触发）。 */
  TurnBoundary: 'turn-boundary',
  /** 非终局性过程状态（各适配器自定文案）。 */
  Running: 'running',
  /** 会话终局完成（每会话至多一次，终态判定不依赖它）。 */
  Completed: 'completed',
} as const

export type AgentStatusValue = (typeof AgentStatus)[keyof typeof AgentStatus]

/** Final outcome of an agent session. Mirrors multica `agent.Result`. */
export interface AgentResult {
  status: 'completed' | 'failed' | 'aborted' | 'timeout' | 'cancelled'
  output: string
  error?: string
  durationMs: number
  /** Backend session id; pass back via `ExecOptions.resumeSessionId` to resume. */
  sessionId?: string
  /** Token usage keyed by model name. */
  usage: Record<string, TokenUsage>
}

/** Token consumption for a single model. Mirrors multica `agent.TokenUsage`. */
export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  /** Cache-write (creation) tokens. Mirrors multica `CacheWriteTokens`. */
  cacheWriteTokens?: number
  /**
   * Vendor-computed cost of this model's usage (USD), when the backend's
   * result frame carries one (claude stream-json `modelUsage[model].costUSD`).
   * Absent = the backend reported no amount; pricing then falls back to the
   * host's price table.
   */
  costUsd?: number
}

/** Unified execution interface each agent adapter implements. */
export interface AgentBackend {
  execute(prompt: string, opts: ExecOptions): AgentSession
}

/** Constructs a backend for a given agent type. Mirrors multica `agent.New`. */
export type BackendFactory = (agentType: AgentType, cfg: BackendConfig) => AgentBackend
