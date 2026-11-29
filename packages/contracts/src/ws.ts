/**
 * Console WebSocket frames (architecture §6.8).
 *
 * The console subscribes to a single platform WS hub and reacts to live-state
 * frames instead of polling. Frames are a closed discriminated union keyed by
 * `type`; each variant carries the minimal delta a client view needs to patch
 * its in-memory model. Clients must default on unknown `type`s so the union
 * can grow without breaking consumers.
 *
 * This lives in `@dagents/contracts` (zero-dependency, built first) so the browser
 * client (`apps/console/src/lib/ws-client.ts`) and the server-side emitter
 * (`apps/gateway/src/ws-hub.ts`) share one source of truth for the on-the-wire
 * shape.
 *
 * 2026-11：chat:* 帧与 `?chat=` 订阅维度随聊天面移除；WS 只承载 run 生命周期。
 */

/** Presence vocabulary the agent-detail live-presence pill renders.
 *  Mirrors `apps/console/src/lib/agent-detail.ts:AgentAvailability`. */
export type AgentPresence = 'online' | 'unstable' | 'offline'

/** Lifecycle status the agent-detail inspector surfaces. Kept narrower than
 *  the catalogue `AgentStatus` union: the hub only pushes statuses a live run
 *  can transition through. */
export type AgentLifecycleStatus = 'running' | 'queued' | 'idle' | 'failed' | 'paused'

/** One frame on the console WS hub. Add a variant here + a consumer branch —
 *  clients must ignore unknown `type`s (forward-compat). */
export type ConsoleWsFrame =
  | {
      type: 'agent-updated'
      agentId: string
      availability: AgentPresence
      status: AgentLifecycleStatus
    }
  /**
   * Run lifecycle delta（2026-10-07 R9b 激活，design-sharp §2.2）：producer =
   * gateway `lib/run-notify.ts` 单点（进程内 Set 幂等 claim，superseded 抑制）。
   * `status` 进终态词表（completed/failed/partial_success/budget_exceeded/
   * stopped/awaiting_input…）即「run 完成」信号；`awaiting_input` 不算完成、
   * 不触发通知。`flowId` 供 console 路由跳转；`stopReason` 与 R3 runEnd 帧
   * 同词表（user/interrupted/superseded/model/provider），客户端据此过滤
   * superseded 等不该产生用户可见通知的终态。
   */
  | {
      type: 'run-updated'
      runId: string
      flowId?: string
      status: string
      stopReason?: string
    }
  /** 网关优雅停机前的关门帧：客户端据此立即重连（而不是等心跳超时）。 */
  | { type: 'gateway-shutdown' }
