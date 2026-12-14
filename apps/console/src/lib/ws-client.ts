/**
 * Console WebSocket client — `useWsFrame` hook (v0.3-M4.2, architecture §6.8).
 *
 * A single lazily-created `WebSocket` per browser tab fans frames out to every
 * subscribed view. Views subscribe with a callback:
 *
 *   const { connected } = useWsFrame((frame) => { …patch local model… })
 *
 * The hook returns `{ connected }` (a live read of the socket state) so a view
 * can fall back to polling while the socket is down — that is the
 * architecture's "WS 断线回退轮询 fetch" requirement.
 *
 * ## Why a module singleton + `useSyncExternalStore`
 *
 * `useSyncExternalStore` is the React-blessed way to read a value that changes
 * outside React's render cycle (here, the socket's `connected` flag flipping on
 * `open`/`close`). It avoids tearing and the stale-closure trap that a
 * `useState` + `useEffect` pair falls into when the effect's closure captures
 * an old `connected`. The subscription list is a plain module-level array; the
 * store's "version" bumps on every connect/disconnect so React re-renders
 * subscribers, and the `getSnapshot` returns the cached boolean (referentially
 * stable between bumps) so there is no infinite-loop.
 *
 * ## SSR / jsdom safety
 *
 * `new WebSocket` is not available on the server (Next RSC) or under jsdom
 * unless a test installs one. `ensureSocket` guards on `typeof WebSocket`; if
 * absent, the store stays `connected=false` forever and views poll — exactly
 * the WS-down path. The `__testing` export lets a test drive frames + the
 * connected flag without a real socket.
 *
 * ## Reconnect
 *
 * On `close`, a backoff timer (1s → 2s → 4s, capped 4s, reset on a clean
 * `open`) retries. Unbounded reconnect is intentional: agent-detail should
 * recover live status without a page reload. The next `useEffect` re-subscribe
 * (React 18 strict-mode double-invoke, route change) does NOT open a second
 * socket — the singleton dedupes by refcount.
 */

import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { ConsoleWsFrame } from '@dagents/contracts'
import { resolveWsUrl, type RuntimeConfig } from './ws-url'

/** Public handle returned by `useWsFrame`. */
export interface UseWsFrameResult {
  /** True while the WS socket is OPEN. Views poll while this is false. */
  connected: boolean
}

type FrameListener = (frame: ConsoleWsFrame) => void

// --- module-level singleton store -----------------------------------------

let socket: WebSocket | null = null
let connected = false
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let reconnectAttempt = 0
let refCount = 0

const frameListeners = new Set<FrameListener>()
const storeListeners = new Set<() => void>()

/**
 * WS hub URL 解析（桌面动态端口 M9，docs §18.5）：`NEXT_PUBLIC_WS_URL` 是 build
 * 期内联，救不了端口漂移（gateway 让位到 8081 时浏览器仍拨 8080）。三级解析
 * （explicit → BFF /api/runtime 运行时 → 默认 8080）在首连前做一次并缓存；
 * 重连复用已解析值（端口漂移只在编排器 restartAll 发生，会重启 console——
 * 页面本身不经历 mid-session 换端口）。任何失败回落默认 = 现状最差行为（轮询），
 * 降级不回归（R17）。
 */
let wsUrlPromise: Promise<string> | null = null

function resolvingWsUrl(): Promise<string> {
  if (wsUrlPromise === null) {
    wsUrlPromise = resolveWsUrl(async () => {
      const res = await fetch('/api/runtime')
      if (!res.ok) return null
      return (await res.json()) as RuntimeConfig
    })
  }
  return wsUrlPromise
}

function notifyStore(): void {
  for (const l of storeListeners) l()
}

function emitFrame(frame: ConsoleWsFrame): void {
  for (const l of frameListeners) {
    try {
      l(frame)
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[ws-client] listener threw', err)
    }
  }
}

function clearReconnect(): void {
  if (reconnectTimer != null) {
    clearTimeout(reconnectTimer)
    reconnectTimer = null
  }
}

function scheduleReconnect(): void {
  clearReconnect()
  // 1s → 2s → 4s, capped at 4s. Reset to 1s on a clean open.
  const delay = Math.min(1000 * 2 ** reconnectAttempt, 4000)
  reconnectAttempt += 1
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    ensureSocket()
  }, delay)
}

/** Lazily open the singleton socket if one is not already open/connecting.
 *  URL 解析是异步的（首连一次）：解析落地且仍有订阅者时才拨号。 */
function ensureSocket(): void {
  if (socket != null) return
  if (typeof WebSocket === 'undefined') return // SSR / jsdom without a stub
  void resolvingWsUrl().then((url) => {
    // 竞态护栏：解析期间最后一个订阅者可能已离开（teardown 关 socket）——
    // 无订阅者时不拨号，避免悬挂连接
    if (socket != null || refCount <= 0) return
    openSocket(url)
  })
}

function openSocket(url: string): void {
  let ws: WebSocket
  try {
    ws = new WebSocket(url)
  } catch {
    scheduleReconnect()
    return
  }
  socket = ws
  ws.onopen = () => {
    reconnectAttempt = 0
    connected = true
    notifyStore()
    // Re-arm subscriptions on every (re)connect: the server forgets the
    // socket's subscription set on close, so a reconnect would silently stop
    // receiving run-updated frames for any runId registered before the drop
    // (R9b).
    for (const runId of runSubscriptionCounts.keys()) {
      sendControlFrame({ type: 'subscribe', runId })
    }
  }
  ws.onclose = () => {
    connected = false
    socket = null
    notifyStore()
    scheduleReconnect()
  }
  ws.onerror = () => {
    // The browser fires `close` after `error`; nothing to do here except let
    // the close handler tear down + schedule a reconnect.
  }
  ws.onmessage = (ev: MessageEvent) => {
    const parsed = parseFrame(ev.data)
    if (parsed == null) return
    // 关门帧（网关优雅停机前的最后一帧）：先重拨再转发 —— 转发时订阅方读到的
    // `connected` 已是重连中的真实值，而不是旧连接遗留的 true。
    if (parsed.type === 'gateway-shutdown') reconnectAfterShutdown(ws, url)
    emitFrame(parsed)
  }
}

/**
 * 关门帧后的立即重连（2026-11 通配订阅）：网关发完 `{type:'gateway-shutdown'}`
 * 随即 terminate 这条连接，等 onclose 的退避定时器（1s 起）只是白等。主动拆掉
 * 当前 socket 并即刻重拨；网关若还没起来，新连接的 onclose 照走常规退避
 * （1s → 2s → 4s 封顶）—— 最差情形与不处理时一致，快速重启时省掉一个周期。
 * 幂等：只对「当前 socket」生效一次（被取代的旧连接迟到的帧直接忽略）。
 */
function reconnectAfterShutdown(closing: WebSocket, url: string): void {
  if (socket !== closing) return
  detachSocket(closing)
  socket = null
  connected = false
  notifyStore()
  // 竞态护栏同 ensureSocket：最后一个订阅者已离开就不拨号，避免悬挂连接
  if (refCount <= 0) return
  openSocket(url)
}

/** 拆掉一条 socket：先摘回调（close 不再触发 onclose 的重连排程），再关闭。 */
function detachSocket(ws: WebSocket): void {
  ws.onclose = null
  ws.onopen = null
  ws.onmessage = null
  ws.onerror = null
  try {
    ws.close()
  } catch {
    // already closed
  }
}

/** Send a control frame (subscribe/unsubscribe) to the server. No-ops when
 *  the socket isn't OPEN; `ensureSocket` + onopen re-arm handles re-subscribe
 *  on reconnect, so a drop here is recoverable. */
function sendControlFrame(msg: { type: 'subscribe' | 'unsubscribe'; runId: string }): void {
  if (socket == null) return
  if (socket.readyState !== WebSocket.OPEN) return
  try {
    socket.send(JSON.stringify(msg))
  } catch {
    // Swallow — a failed send just means the server will miss this control
    // frame; the next subscribe call (or reconnect re-arm) re-sends it.
  }
}

// --- run subscription registry（R9b）--------------------------------------

/** Refcounted run subscriptions, keyed by runId. Only the first caller for a
 *  runId sends `subscribe` and only the last one leaving sends `unsubscribe`;
 *  reconnects re-arm by iterating the map's keys. (The chat subscription
 *  registry that used to sit beside it retired with the chat surface.) */
const runSubscriptionCounts = new Map<string, number>()

/**
 * 通配订阅键（与 gateway ws-hub 的 `WILDCARD_RUN_SUBSCRIPTION` 同值）：订阅它
 * 即收到**任意** run 的 run-updated 帧 —— 全局运行页与侧栏「进行中」角标据此
 * 即时刷新（2026-11）。对注册表而言它只是普通的一个键：refcount、断线重连
 * 的 onopen re-arm 全部复用按 runId 订阅的既有路径。
 */
export const WILDCARD_RUN_ID = '*'

/** Subscribe to run-updated frames for `runId`（R9b run 完成通知）。
 *  Idempotent + refcounted（design-sharp §2.2 console 侧第 1 条）。 */
export function subscribeRun(runId: string): void {
  const count = runSubscriptionCounts.get(runId) ?? 0
  if (count === 0) {
    runSubscriptionCounts.set(runId, 1)
    sendControlFrame({ type: 'subscribe', runId })
  } else {
    runSubscriptionCounts.set(runId, count + 1)
  }
}

/** Unsubscribe from run-updated frames for `runId`（refcount 收口）。 */
export function unsubscribeRun(runId: string): void {
  const count = runSubscriptionCounts.get(runId) ?? 0
  if (count <= 1) {
    runSubscriptionCounts.delete(runId)
    sendControlFrame({ type: 'unsubscribe', runId })
  } else {
    runSubscriptionCounts.set(runId, count - 1)
  }
}

/** Best-effort JSON parse into a `ConsoleWsFrame`; unknown shapes → null. */
function parseFrame(data: unknown): ConsoleWsFrame | null {
  if (typeof data !== 'string') return null
  let obj: unknown
  try {
    obj = JSON.parse(data)
  } catch {
    return null
  }
  if (typeof obj !== 'object' || obj === null) return null
  const f = obj as Record<string, unknown>
  if (typeof f.type !== 'string') return null
  // Forward-compat: unknown `type`s are dropped — clients must ignore them.
  return f as unknown as ConsoleWsFrame
}

// --- public store API ------------------------------------------------------

function subscribeStore(listener: () => void): () => void {
  storeListeners.add(listener)
  return () => storeListeners.delete(listener)
}

function getConnectedSnapshot(): boolean {
  return connected
}

/** Subscribe to every WS frame. The hook keeps the singleton socket alive for
 *  as long as at least one subscriber is mounted. Pass `undefined` to read
 *  `{ connected }` only (e.g. the polling-fallback effect). Returns
 *  `{ connected }` so a view can both react to frames and decide whether to
 *  poll. */
export function useWsFrame(listener?: FrameListener): UseWsFrameResult {
  const ref = useRef(listener)
  ref.current = listener

  useEffect(() => {
    if (ref.current == null) return
    const handler: FrameListener = (frame) => ref.current?.(frame)
    frameListeners.add(handler)
    refCount += 1
    ensureSocket()
    return () => {
      frameListeners.delete(handler)
      refCount -= 1
      if (refCount <= 0) {
        refCount = 0
        clearReconnect()
        if (socket != null) detachSocket(socket)
        socket = null
        connected = false
        notifyStore()
      }
    }
  }, [])

  const liveConnected = useSyncExternalStore(
    subscribeStore,
    getConnectedSnapshot,
    getConnectedSnapshot, // SSR snapshot — disconnected, views poll.
  )
  return { connected: liveConnected }
}

// --- test seam -------------------------------------------------------------

/** @internal Test-only entry: push a frame as if the socket delivered it. */
export const __testing = {
  emitFrame(frame: ConsoleWsFrame): void {
    emitFrame(frame)
  },
  setConnected(value: boolean): void {
    connected = value
    notifyStore()
  },
  reset(): void {
    frameListeners.clear()
    storeListeners.clear()
    refCount = 0
    socket = null
    connected = false
    reconnectAttempt = 0
    wsUrlPromise = null
    clearReconnect()
    runSubscriptionCounts.clear()
  },
}
