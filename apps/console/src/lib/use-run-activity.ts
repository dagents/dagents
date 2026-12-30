'use client'

/**
 * useRunActivity —— 全局 run 活动水位（进行中 / 待输入）的共享订阅
 * （2026-11 全局运行页 + 侧栏「进行中」角标）。
 *
 * 水位数据面是 gateway `GET /api/v1/runs/stats` → BFF `/api/runs/stats`
 * （`{ active, awaiting, completed?, failed?, scheduleIssues? }`，排除试运行）。本模块把它做成**页面级单例**：
 *
 *   - 轮询：首个订阅者到达时拉一次，之后每 10s 一次（页面隐藏时跳过，重新
 *     可见立即补一轮）；最后一个订阅者离开即停 —— 侧栏与运行页同时在场时
 *     只有一条轮询、一份水位。
 *   - 推送：持有一条 WS 通配订阅（`runId: '*'`，见 ws-client），收到任意
 *     run 的 `run-updated` 帧（起跑 / 挂起 / 终态）后防抖 300ms 重拉水位，
 *     同时把 `tick` +1 —— 运行页把 `tick` 进依赖数组即得「帧驱动的列表刷新」，
 *     防抖只需实现这一次。
 *   - 断线：WS 重连成功（connected 翻 true）时补拉一次，盖住断流窗口里错过的帧。
 *
 * `createRunActivityStore` 是纯逻辑（定时器 / fetch / 可见性全部走全局或注入，
 * 零 React），hook `useRunActivity` 只做三件事：挂帧监听（保活 socket）、
 * acquire/release、`useSyncExternalStore` 读快照。
 */

import { useEffect, useSyncExternalStore } from 'react'
import type { ConsoleWsFrame } from '@dagents/contracts'
import { fetchRunStats, type RunStats } from './runs'
import { WILDCARD_RUN_ID, subscribeRun, unsubscribeRun, useWsFrame } from './ws-client'

/** 水位轮询间隔。 */
export const RUN_ACTIVITY_POLL_MS = 10_000
/** run-updated 帧的防抖窗口（一批帧只触发一次刷新）。 */
export const RUN_ACTIVITY_DEBOUNCE_MS = 300

export const EMPTY_RUN_STATS: RunStats = { active: 0, awaiting: 0, scheduleIssues: 0 }

export interface RunActivitySnapshot {
  stats: RunStats
  /** 是否已拿到过至少一次水位（false = 首拉在途 / 一直失败，角标此时不渲染）。 */
  loaded: boolean
  /** 通配帧节流计数：每一批 run-updated 帧（防抖后）+1。 */
  tick: number
}

export interface RunActivityDeps {
  fetchStats: () => Promise<RunStats>
  pollMs?: number
  debounceMs?: number
  /** 页面是否隐藏（隐藏期间不轮询）；缺省读 document.hidden。 */
  isHidden?: () => boolean
}

export interface RunActivityStore {
  subscribe(listener: () => void): () => void
  /** 当前快照（引用稳定，直到状态变化）。 */
  getSnapshot(): RunActivitySnapshot
  /** 帧入口 —— 交给 `useWsFrame`。只对 run-updated 帧有反应。 */
  handleFrame(frame: ConsoleWsFrame): void
  /** 立即重拉水位；在途的请求被复用（并发调用只发一次）。失败静默。 */
  refresh(): Promise<void>
  /**
   * 启动（拉一次 + 轮询 + 通配订阅）；返回释放函数。引用计数：首个订阅者
   * 启动、最后一个离开时停掉；重复释放幂等。
   */
  acquire(): () => void
}

const INITIAL_SNAPSHOT: RunActivitySnapshot = { stats: EMPTY_RUN_STATS, loaded: false, tick: 0 }

export function createRunActivityStore(deps: RunActivityDeps): RunActivityStore {
  const pollMs = deps.pollMs ?? RUN_ACTIVITY_POLL_MS
  const debounceMs = deps.debounceMs ?? RUN_ACTIVITY_DEBOUNCE_MS
  const isHidden =
    deps.isHidden ?? ((): boolean => typeof document !== 'undefined' && document.hidden)

  let stats: RunStats = EMPTY_RUN_STATS
  let loaded = false
  let tick = 0
  let snapshot: RunActivitySnapshot = INITIAL_SNAPSHOT
  const listeners = new Set<() => void>()

  let users = 0
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let inflight: Promise<void> | null = null

  function publish(): void {
    snapshot = { stats, loaded, tick }
    for (const l of listeners) l()
  }

  function refresh(): Promise<void> {
    if (inflight) return inflight
    inflight = (async (): Promise<void> => {
      try {
        const next = await deps.fetchStats()
        // 四档任一变化（含调度异常数）才发布——10s 轮询不该让侧栏 / 运行页每拍空渲染一次
        const changed =
          !loaded ||
          next.active !== stats.active ||
          next.awaiting !== stats.awaiting ||
          next.completed !== stats.completed ||
          next.failed !== stats.failed ||
          next.scheduleIssues !== stats.scheduleIssues
        stats = next
        loaded = true
        // 数字没变就不发布 —— 10s 轮询不该让侧栏 / 运行页每拍空渲染一次
        if (changed) publish()
      } catch {
        // 水位失败静默：保留上次值，下个轮询点 / 下一帧再试
      } finally {
        inflight = null
      }
    })()
    return inflight
  }

  function clearDebounce(): void {
    if (debounceTimer != null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  /** 防抖到点：记一拍（视图重拉列表）并重拉水位（角标）。 */
  function onFrameBatch(): void {
    debounceTimer = null
    tick += 1
    publish()
    void refresh()
  }

  function handleFrame(frame: ConsoleWsFrame): void {
    if (frame.type !== 'run-updated') return
    clearDebounce()
    debounceTimer = setTimeout(onFrameBatch, debounceMs)
  }

  function pollTick(): void {
    if (isHidden()) return
    void refresh()
  }

  function onVisible(): void {
    if (!isHidden()) void refresh()
  }

  function acquire(): () => void {
    users += 1
    if (users === 1) {
      void refresh()
      pollTimer = setInterval(pollTick, pollMs)
      subscribeRun(WILDCARD_RUN_ID)
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
    }
    let released = false
    return () => {
      if (released) return
      released = true
      users -= 1
      if (users > 0) return
      if (pollTimer != null) {
        clearInterval(pollTimer)
        pollTimer = null
      }
      clearDebounce()
      unsubscribeRun(WILDCARD_RUN_ID)
      if (typeof document !== 'undefined')
        document.removeEventListener('visibilitychange', onVisible)
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    handleFrame,
    refresh,
    acquire,
  }
}

let shared: RunActivityStore | null = null

/** 页面级单例（侧栏 + 运行页共用一份轮询与水位）。 */
export function sharedRunActivityStore(): RunActivityStore {
  if (shared === null) shared = createRunActivityStore({ fetchStats: () => fetchRunStats() })
  return shared
}

/** 测试钩子：丢弃单例（下一位调用者重建）。 */
export function resetRunActivityStoreForTests(): void {
  shared = null
}

export interface UseRunActivityResult extends RunActivitySnapshot {
  /** WS 是否连通（断线时运行页改走自己的 10s 轮询兜底）。 */
  connected: boolean
}

/**
 * 订阅全局 run 活动水位。侧栏与运行页各自调用 —— store 单例保证「一份轮询、
 * 一条通配订阅」；每个调用方各自挂一条帧监听（ws-client 按引用计数保活同一
 * socket）。
 */
export function useRunActivity(): UseRunActivityResult {
  const store = sharedRunActivityStore()
  const { connected } = useWsFrame(store.handleFrame)

  useEffect(() => store.acquire(), [store])

  // 重连成功：补拉水位，盖住断流窗口里错过的帧（在途请求被复用）
  useEffect(() => {
    if (connected) void store.refresh()
  }, [connected, store])

  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  return { ...snap, connected }
}
