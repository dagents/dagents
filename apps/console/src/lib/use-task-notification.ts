'use client'

/**
 * useTaskNotification — surfaces workflow-run completion and failure to the
 * user even when they have tabbed away from the canvas or the browser
 * entirely (run-updated WS frames, R9b — design-sharp §2.2).
 *
 * Behaviour (`notifyOnRunUpdated`):
 *   - A terminal `run-updated` frame (completed / failed / partial_success /
 *     budget_exceeded / stopped / cancelled) whose stopReason is not
 *     `superseded` fires the notification chain: a desktop notification (if
 *     permission is granted), a subtle Web Audio chime, and an in-app toast.
 *   - Cross-tab claim: the first tab to claim a runId on the
 *     `dagents:run-notify` BroadcastChannel notifies; the others stay silent.
 *
 * Settings are read from localStorage ('dagents:notification-settings') so
 * the user can disable desktop notifications, sound, or restrict
 * notifications to only fire when the tab is hidden. The sound flag
 * additionally lives under 'dagents:sound-enabled' for the sound utility
 * (kept separate so other features can reuse it).
 *
 * Clicking a desktop notification focuses the tab and opens the run's home —
 * the canvas watch view (`/workflows/:flowId/canvas?run=:runId`, the same
 * href flows-view / flow-runs-panel use for 「画布旁观」) — via a window
 * location assignment, which keeps this decoupled from next/navigation (a
 * router instance we don't own here). Frames without a `flowId` only focus.
 *
 * Usage（2026-12 案例盈利轮 R3 起）：通知链挂在应用壳上，经通配订阅
 * （`runId: '*'`）收**任何** run 的帧——此前挂在画布页、只订阅正在旁观的那
 * 一个 run，定时 / Webhook 触发的运行没人打开画布就永远不会通知：
 *
 *   useRunEventNotifications()            // components/app-shell.tsx，挂一次
 *
 * 等待输入（awaiting_input）同样通知：无人应答的挂起对无人值守的交付就是
 * 漏发，此前它被归为「非终态」而零通知。通知权限的自动请求仍留在画布页
 * （`useNotificationPermissionRequest`，首次点击发生在用户正要跑流程的语境里）。

 * History: the hook also used to wrap the chat WS handler (`notifyOnFrame` /
 * `wrapHandler` over chat:done / chat:error, routing clicks to /chats/:id).
 * That half retired with the chat surface (2026-11); the run branch keeps its
 * semantics.
 */

import { useCallback, useEffect } from 'react'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import {
  playSuccessSound,
  playErrorSound,
} from '@/lib/notification-sound'
import { sharedRunNotifyClaim } from '@/lib/run-notify-claim'

export interface NotificationSettings {
  /** Master switch for desktop (OS-level) notifications. */
  desktopEnabled: boolean
  /** Master switch for the Web Audio chime. */
  soundEnabled: boolean
  /** When true, only notify when the tab is hidden. When false, also notify
   *  while the tab is visible (e.g. a run finishing while the user works on
   *  another flow). */
  onlyWhenHidden: boolean
}

const SETTINGS_KEY = 'dagents:notification-settings'
const SOUND_FLAG_KEY = 'dagents:sound-enabled'

const DEFAULT_SETTINGS: NotificationSettings = {
  desktopEnabled: true,
  soundEnabled: true,
  onlyWhenHidden: false,
}

/** Read the settings object from localStorage, merged over defaults. */
import { runPageHref } from './runs'

export function readNotificationSettings(): NotificationSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<NotificationSettings>
    return { ...DEFAULT_SETTINGS, ...parsed }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

/** Persist the settings object to localStorage. Best-effort. */
export function writeNotificationSettings(s: NotificationSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
    // Mirror the sound flag into the key the sound utility reads, so a
    // single toggle controls both the chime and any future sound feature.
    localStorage.setItem(SOUND_FLAG_KEY, String(s.soundEnabled))
  } catch {
    // sandboxed storage — best-effort
  }
}


/* ── 通知正文里的流程名（2026-12-28 产品走查）────────────────────────────
 * 「运行 a1b2c3d4 已完成」没人知道是哪个流程跑完了——正文写流程名：「周报生成 已完成」。
 * run-updated 帧只带 flowId，名字按 flowId 读一次 `GET /api/workflows/:id`，小缓存
 * （同一个流程的通知反复来，只问一次）。起跑帧先预热，终态帧到的时候多半已经在
 * 缓存里，正文同步可得；真没等到（网关重启窗口 / 2 秒超时）退回 runId 短码——
 * 名字是锦上添花，不能拖住更不能吃掉通知。 */
const flowNames = new Map<string, string | null>()
const flowNameLookups = new Map<string, Promise<string | null>>()
const FLOW_NAME_TIMEOUT_MS = 2000

/** 导出仅供单测清缓存。 */
export function resetFlowNameCacheForTests(): void {
  flowNames.clear()
  flowNameLookups.clear()
}

/**
 * flowId → 流程名。null = 没有名字可用：没带 flowId / 流程已删（404，缓存这个
 * 结论，不再反复问）/ 这次读失败或超时（不缓存，下次再试）。
 */
/** 名字预热：列表页拉到流程清单时把「id → 名字」记进来（2026-12-31 产品经理走查第 2 轮 P2-1）
 *  ——通知要用的名字多半已经在用户看过的列表里，不必再逐个探详情（dev 模式首访详情
 *  路由常超过 2 秒上限，退成 runId 短码）。已有缓存不覆盖（详情是真相源）。 */
export function rememberFlowNames(
  flows: Iterable<{ id: string; name?: string | null }>,
): void {
  for (const f of flows) {
    if (!f?.id || typeof f.name !== 'string' || !f.name) continue
    if (!flowNames.has(f.id)) flowNames.set(f.id, f.name)
  }
}

export function lookupFlowName(flowId: string | undefined): Promise<string | null> {
  if (!flowId) return Promise.resolve(null)
  const cached = flowNames.get(flowId)
  if (cached !== undefined) return Promise.resolve(cached)
  const inflight = flowNameLookups.get(flowId)
  if (inflight) return inflight
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FLOW_NAME_TIMEOUT_MS)
  const lookup = (async (): Promise<string | null> => {
    try {
      const res = await fetch(`/api/workflows/${encodeURIComponent(flowId)}`, {
        signal: controller.signal,
      })
      if (res.status === 404) {
        flowNames.set(flowId, null)
        return null
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = (await res.json()) as { data?: { flow?: { name?: unknown } } }
      const raw = json.data?.flow?.name
      const name = typeof raw === 'string' && raw ? raw : null
      flowNames.set(flowId, name)
      return name
    } catch {
      return null // 读不到不缓存：下次再试
    } finally {
      clearTimeout(timer)
      flowNameLookups.delete(flowId)
    }
  })()
  flowNameLookups.set(flowId, lookup)
  return lookup
}

/**
 * 通知正文：名字已经在缓存里（或没带 flowId）→ 同步返回字符串；否则先预热
 * 缓存并返回一个 Promise（查到用名字，查不到退回 runId 短码）。
 */
function notificationBody(
  flowId: string | undefined,
  runId: string,
  named: (name: string) => string,
  byRunId: (shortId: string) => string,
): string | Promise<string> {
  const fallback = (): string => byRunId(runId.slice(0, 8))
  if (!flowId) return fallback()
  const cached = flowNames.get(flowId)
  if (cached !== undefined) return cached ? named(cached) : fallback()
  return lookupFlowName(flowId).then((name) => (name ? named(name) : fallback()))
}

export interface UseTaskNotificationResult {
  /**
   * run-updated 帧的通知入口（R9b，design-sharp §2.2 console 侧第 2 条）：
   * 终态 status 触发「工作流运行完成/失败」通知链；superseded 过滤（帧带
   * stopReason==='superseded' 直接 return——AC-R3-6 最小实现）；跨标签页
   * BroadcastChannel claim（至多一次）。
   */
  notifyOnRunUpdated: (frame: {
    type: 'run-updated'
    runId: string
    status: string
    flowId?: string
    stopReason?: string
  }) => void
}

/**
 * 首次点击时请求通知权限（浏览器要求 requestPermission 在用户手势内调用）。
 * 由画布页挂载——用户在画布上点击时正要跑流程，是请求权限的合适语境；
 * 不挂在应用壳上，免得刚进产品点一下导航就弹权限框。
 */
export function useNotificationPermissionRequest(): void {
  // Auto-request Notification permission the first time the user clicks
  // anywhere on a page that mounts this hook (today: the canvas) — the first
  // interaction implies the user wants to hear about runs they start. We arm
  // a one-time click listener so the request lands inside a user gesture
  // (browsers reject requestPermission() called outside one).
  useEffect(() => {
    if (typeof Notification === 'undefined') return
    if (Notification.permission !== 'default') return
    const onClick = (): void => {
      if (typeof Notification === 'undefined') return
      if (Notification.permission === 'default') {
        void Notification.requestPermission().catch(() => {})
      }
      window.removeEventListener('click', onClick)
    }
    window.addEventListener('click', onClick)
    return () => window.removeEventListener('click', onClick)
  }, [])
}

export function useTaskNotification(): UseTaskNotificationResult {
  const toast = useToast()
  const { t } = useI18n()

  /** Focus the tab, then open `href` when there is one to open and it isn't
   *  already on screen. Uses a location assignment so this stays decoupled
   *  from next/navigation (which would require a router instance we don't
   *  own here). */
  const focusAndOpen = useCallback((href: string | null): void => {
    try {
      window.focus()
    } catch {
      // window.focus can throw in some cross-process setups — ignore
    }
    if (href && `${window.location.pathname}${window.location.search}` !== href) {
      window.location.href = href
    }
  }, [])

  /** Show a desktop notification. Clicking it focuses the tab and, when a
   *  `href` is known, opens it. */
  const showDesktop = useCallback(
    (title: string, body: string, tag: string, href: string | null): void => {
      if (typeof Notification === 'undefined') return
      if (Notification.permission !== 'granted') return
      try {
        const n = new Notification(title, {
          body,
          icon: '/favicon.ico',
          tag,
          // requireInteraction keeps the notification visible until the user
          // dismisses it — appropriate for a task that needs their attention.
          requireInteraction: false,
        })
        n.onclick = (): void => {
          focusAndOpen(href)
          n.close()
        }
      } catch {
        // Notification construction can throw on some platforms (e.g. Safari
        // service-worker scope) — fall through to the toast fallback.
      }
    },
    [focusAndOpen],
  )

  // ── run-updated 分支（R9b，design-sharp §2.2）──────────────────────────
  // 隐藏页/前台提醒由 onlyWhenHidden 设置裁决；superseded 零通知（AC-R3-6
  // 最小实现）+ 跨标签页 claim（AC-R9-3 并发单测的客户端半）。
  const notifyOnRunUpdated = useCallback(
    (frame: {
      type: 'run-updated'
      runId: string
      status: string
      flowId?: string
      stopReason?: string
    }): void => {
      // superseded 抑制（R3.5 客户端兜底）：被新执行取代的 run 不产生用户
      // 可见通知——服务端已抑制为主，这里是帧标注层的第二道闸。
      if (frame.stopReason === 'superseded') return

      const settings = readNotificationSettings()
      const isHidden = typeof document !== 'undefined' && document.hidden
      // run 通知没有「活跃会话」代理——只在页面隐藏或用户允许前台提醒时发。
      const shouldNotify = isHidden || !settings.onlyWhenHidden

      // 等待输入（案例盈利轮 R3）：挂起的 run 要有人应答才会继续——无人值守
      // 的交付停在这里就是漏发。claim 键与终态分开：同一个 run 之后到终态
      // 还要再通知一次。
      // 名字预热：起跑帧 / 终态帧先到先问，后面要用的时候多半已经在缓存里
      if (frame.flowId) void lookupFlowName(frame.flowId)

      if (frame.status === 'awaiting_input') {
        const awaitingClaim = sharedRunNotifyClaim()
        if (awaitingClaim && !awaitingClaim.claim(`${frame.runId}:awaiting`)) return
        if (!shouldNotify) return
        // 声音同步响；文字（toast / 桌面通知）可能要等一次名字查询（有上限）
        if (settings.soundEnabled) playErrorSound()
        const body = notificationBody(
          frame.flowId,
          frame.runId,
          (name) => t('「{name}」等待输入', { name }),
          (id) => t('运行 {id} 等待输入', { id }),
        )
        // 应用内 toast 也给「去应答」直达（此前只有桌面通知可点；浏览器通知权限被拒时
        // toast 是唯一可靠的面，却是一句 8 秒即逝的话——去应答得 运行页 → 找行 → 打开 三步）
        const showAwaiting = (text: string): void => {
          if (settings.desktopEnabled) {
            showDesktop(
              t('⏸ 工作流等待输入'),
              text,
              'dagents-task-awaiting',
              runPageHref(frame.runId),
            )
          }
          toast.warning(text, {
            duration: 8000,
            action: { label: t('去应答'), onClick: () => focusAndOpen(runPageHref(frame.runId)) },
          })
        }
        if (typeof body === 'string') showAwaiting(body)
        else void body.then(showAwaiting)
        return
      }

      const TERMINAL = new Set([
        'completed',
        'failed',
        'partial_success',
        'budget_exceeded',
        'stopped',
        'cancelled',
      ])
      if (!TERMINAL.has(frame.status)) return

      // 跨标签页 claim：BroadcastChannel 上 per-runId 首个 claim 者发通知。
      const claim = sharedRunNotifyClaim()
      if (claim && !claim.claim(frame.runId)) return
      if (!shouldNotify) return

      const ok = frame.status === 'completed' || frame.status === 'partial_success'
      const title = ok ? t('✅ 工作流运行完成') : t('❌ 工作流运行失败')
      const statusLabel: Record<string, string> = {
        completed: '已完成',
        partial_success: '部分成功',
        budget_exceeded: '预算超限停机',
        stopped: '已停止',
        cancelled: '已取消',
        failed: '失败',
      }
      const label = t(statusLabel[frame.status] ?? frame.status)
      const body = notificationBody(
        frame.flowId,
        frame.runId,
        (name) => t('「{name}」{label}', { name, label }),
        (id) => t('运行 {id} {label}', { id, label }),
      )
      if (settings.soundEnabled) {
        if (ok) playSuccessSound()
        else playErrorSound()
      }
      const showDone = (text: string): void => {
        if (settings.desktopEnabled) {
          showDesktop(title, text, 'dagents-task-done', runPageHref(frame.runId))
        }
        // 「查看结果」直达现场页（与桌面通知的点击同一个去处）
        const action = { label: t('查看结果'), onClick: () => focusAndOpen(runPageHref(frame.runId)) }
        if (ok) toast.success(text, { action })
        else toast.error(text, { action })
      }
      if (typeof body === 'string') showDone(body)
      else void body.then(showDone)
    },
    [showDesktop, focusAndOpen, toast, t],
  )

  return { notifyOnRunUpdated }
}
