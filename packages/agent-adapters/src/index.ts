// Agent adapter exports — each adapter implements AgentBackend from @dagents/contracts.
// The factory (`createBackend`) maps AgentType → adapter at runtime.
//
// 2026-11 收敛：只保留有真机回归覆盖的 claude 与 openclaw（见 factory.ts 头注释）。

// Claude (stream-json, full-featured)
export { claudeBackend, buildClaudeArgs, parseEvent } from './claude.js'
export type { ClaudeStreamMessage } from './claude.js'

// OpenClaw (NDJSON events or single JSON blob with payloads+meta)
export { openclawBackend, buildOpenclawArgs } from './openclaw.js'

// Shared infrastructure (for building new adapters)
export { spawnStreamAgent, AsyncEventQueue, filterCustomArgs, buildChildEnv } from './stream-backend.js'
export type { StreamAgentRunState, StreamAgentConfig } from './stream-backend.js'

// BackendFactory — AgentType → AgentBackend
export { createBackend } from './factory.js'

// MCP config support
export { writeMcpConfigToTemp } from './mcp-config.js'
export type { McpConfigFile } from './mcp-config.js'

// win32 spawn 兼容层（裸名 CLI / npm .cmd shim 的 PATH 解析，三平台单源）
export { resolveCliExecutable } from './win-spawn.js'
export type { ResolvedCli } from './win-spawn.js'
