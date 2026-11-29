/**
 * Flow list domain types + node status vocabulary.
 *
 * Only the shapes that still have production callers live here: the flow list
 * row (`FlowSummary`, read by `flows-view`) and the node-span status labels.
 * The older execution-trace transforms were removed once their last callers
 * went away.
 */

/** Node-card status the design colors (design/js/flows-data.js STATUS set). */
export type NodeCardStatus = 'running' | 'done' | 'failed' | 'queued' | 'idle' | 'paused' | 'cached'

/** 节点/run 状态中文词条（t() 的 key，en 词典翻译）。 */
export const NODE_STATUS_CN: Record<NodeCardStatus, string> = {
  running: '运行',
  done: '完成',
  failed: '失败',
  queued: '排队',
  paused: '人工暂停',
  idle: '未触发',
  // 2026-10-07 R2（design-recover §4.2）：暖缓存/种子命中——独立徽章态。
  cached: '来自缓存',
}

/** Chinese label for a node-span status (the M6.4 domain adds `unknown`). */
export const SPAN_STATUS_CN: Record<string, string> = {
  ...NODE_STATUS_CN,
  unknown: '未知',
}

/** A flow summary row in the list page (v0.3-M2.1 design-fidelity). */
export interface FlowSummary {
  id: string
  name: string
  type: string
  status: NodeCardStatus
  nodeCount: number
  updatedAt: string
  /**
   * Repro version hash (the short sha bound at createRun time), else ''. The
   * design's `.sub` row shows `f.version` (e.g. `v2.3.1`); the platform has no
   * SemVer column on a chatflow, so we surface the repro hash as the closest
   * version signal (empty when there is no snapshot yet).
   */
  versionHash: string
  /**
   * Owner display name. Chatflows carry no owner field; the design assigns
   * owners from a fixed list for the scope-tabs `mine` filter. With no
   * upstream source today this is `null` — the `mine` scope then matches no
   * flow, matching the pre-M2.1 reality (no ownership concept).
   */
  owner: string | null
  /**
   * Archived flag — derived from the flow's latest status: the design marks a
   * flow `archived` when `status === 'failed' || status === 'paused'`.
   * Used by the scope-tabs `archived` filter.
   */
  archived: boolean
  /** Count of recorded executions for this flow, shown as `N 次运行`. */
  runCount: number
  /** The latest execution's id; `undefined` when the flow has no execution. */
  latestRunId?: string
}
