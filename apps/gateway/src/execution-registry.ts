/**
 * execution-registry — in-process index of live executions
 * (execution-cancellation spec D4, architecture decision AD-1).
 *
 * Purpose: an HTTP cancel request must be able to FIND and stop a running
 * execution. The only "running" signal in the DB is state, not a control
 * channel — nothing there can locate the actual AbortController / child process.
 *
 * Rules (single-process red line, docs/product-architecture.md AD-1):
 *   - In-memory Map, no Redis / pub-sub. A gateway restart drops the registry;
 *     the boot sweep (AD-6, index.ts) converges the dangling DB rows.
 *   - DB stays the source of truth for STATE; this registry is only the
 *     CONTROL channel (find + abort + await settle).
 *   - Keyed by runId — one entry per live run.
 *
 * ── 红线论证互引（2026-10-07 R9a）──────────────────────────────────────
 * 「持久表只会说谎」的完整论证与挂起双轨制的边界判据表见 ADR：
 * docs/superpowers/specs/2026-10-07-pending-state-in-memory-red-line.md
 * （本 registry 与 run-live-registry / trial-registry / run-notify claim
 * 同属「进程内 = 控制通道，DB = 状态真相源」模型。）
 */
import { createLogger } from '@dagents/shared'
import { declareGauge } from './lib/metrics.js'

const log = createLogger({ svc: 'gateway:execution-registry' })

// 执行水位（稳定性专项 2026-10-04）：与 run-gate 的准入水位对照——
// 两者长期相等，偏差 = 有执行未走闸（值得追）。collect 在渲染时才求值，
// 前向引用文件底部的单例是安全的。
declareGauge('dagents_executions_active', 'Live executions registered in the in-process registry (by run)', {
  collect: () => executionRegistry.activeCount(),
})

export type ExecutionKind = 'workflow-run'

export interface ExecutionHandle {
  runId: string
  kind: ExecutionKind
  startedAt: number
  /** Abort the execution (kills the CLI child / aborts in-flight fetches). */
  abort(reason?: string): void
  /**
   * Mid-run message injection (operable-terminal PRD, 2026-09-08) — routes a
   * user message to a running node's live CLI session. Sync ack — the HTTP
   * reply IS the receipt: sent / unsupported (no bidirectional channel) /
   * not_running.
   */
  /**
   * 插话寻址（R8.5，design-recover §3.6(e)）：ordinal 缺省 = 该 nodeId 唯一
   * 活跃实例直达；并发迭代多实例并存时返回 'ambiguous'（路由层 409 + 活跃
   * 实例清单，客户端列供选择）。
   */
  sendToNode?(
    nodeId: string,
    text: string,
    ordinal?: number,
  ): 'sent' | 'unsupported' | 'not_running' | 'ambiguous'
  /** Resolves when the execution has fully settled (persisted + broadcast). */
  done: Promise<void>
}

/** How long cancel waits for the execution to settle before giving up on it
 *  (the SIGKILL escalation may still land afterwards). */
const CANCEL_SETTLE_TIMEOUT_MS = 5_000

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export interface CancelResult {
  found: boolean
  /** True when the execution settled within the budget after abort. */
  settled: boolean
  kind?: ExecutionKind
}

class ExecutionRegistry {
  private byRun = new Map<string, ExecutionHandle>()

  register(handle: ExecutionHandle): void {
    this.byRun.set(handle.runId, handle)
    log.info('execution registered', { runId: handle.runId, kind: handle.kind })
  }

  unregister(handle: ExecutionHandle): void {
    // Only remove if the map still points at THIS handle (a re-registration
    // must not be clobbered by a stale unregister).
    if (this.byRun.get(handle.runId) === handle) this.byRun.delete(handle.runId)
  }

  getByRun(runId: string): ExecutionHandle | undefined {
    return this.byRun.get(runId)
  }

  activeCount(): number {
    return this.byRun.size
  }

  async cancelRun(runId: string, reason = 'user cancelled'): Promise<CancelResult> {
    const handle = this.byRun.get(runId)
    if (!handle) return { found: false, settled: false }
    return cancelHandle(handle, reason)
  }

  /**
   * Abort every live execution (graceful shutdown). Does NOT wait for
   * settlement here — the caller owns the grace budget; each handle's own
   * abort path persists its terminal state (cancelled/aborted) before `done`
   * resolves. Returns the handles so the caller can race them against its
   * shutdown timeout.
   */
  abortAll(reason = 'gateway shutting down'): ExecutionHandle[] {
    const handles = [...this.byRun.values()]
    for (const handle of handles) handle.abort(reason)
    if (handles.length > 0) {
      log.warn('aborted all live executions for shutdown', { count: handles.length, reason })
    }
    return handles
  }
}

async function cancelHandle(handle: ExecutionHandle, reason: string): Promise<CancelResult> {
  log.info('cancelling execution', { runId: handle.runId, kind: handle.kind, reason })
  handle.abort(reason)
  const settled = await Promise.race([
    handle.done.then(() => true),
    sleep(CANCEL_SETTLE_TIMEOUT_MS).then(() => false),
  ])
  if (!settled) {
    log.warn('execution did not settle within cancel budget (SIGKILL escalation may follow)', {
      runId: handle.runId,
    })
  }
  return { found: true, settled, kind: handle.kind }
}

export const executionRegistry = new ExecutionRegistry()
