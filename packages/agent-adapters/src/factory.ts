/**
 * BackendFactory — maps an AgentType to its concrete adapter.
 *
 * Given an agent type string and a config, return the corresponding
 * `AgentBackend` implementation. Unknown types throw (fail-loudly, not
 * silently) so the caller gets an actionable error.
 *
 * 支持的 agent 类型（2026-11 收敛）——只保留有真机回归覆盖的两个：
 *   claude    stream-json，全功能
 *   openclaw  NDJSON 事件 / 单 JSON blob
 * 其余 15 个从未真机验证的适配器已移除（存量 agents 行里的旧 kind 由
 * createBackend 如实抛错，不再假装有适配器）。
 */
import type { AgentBackend, AgentType, BackendConfig, BackendFactory } from '@dagents/contracts'
import { claudeBackend } from './claude.js'
import { openclawBackend } from './openclaw.js'

// Record 映射：编译器的 exhaustiveness 检查接管「新增 AgentType 忘了接工厂」
// 这类错误（switch + 手写 default 错误消息列举是会漂移的）。
const FACTORIES: Record<AgentType, (cfg: BackendConfig) => ReturnType<BackendFactory>> = {
  claude: claudeBackend,
  openclaw: openclawBackend,
}

export const createBackend: BackendFactory = (agentType: AgentType, cfg: BackendConfig) => {
  // 运行时兜底：agentType 来自数据库/HTTP，可能不在 AgentType 联合内（存量旧 kind）
  const factory = (FACTORIES as Record<string, ((cfg: BackendConfig) => AgentBackend) | undefined>)[
    agentType
  ]
  if (!factory) {
    throw new Error(
      `unsupported agent type '${String(agentType)}': no adapter implemented ` +
        `(supported: ${Object.keys(FACTORIES).join(', ')})`,
    )
  }
  return factory(cfg)
}
