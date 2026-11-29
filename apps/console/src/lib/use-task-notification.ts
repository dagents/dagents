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
 * Usage:
 *   const { notifyOnRunUpdated } = useTaskNotification()
 *   useWsRun(runId, notifyOnRunUpdated)
 *
 * History: the hook also used to wrap the chat WS handler (`notifyOnFrame` /
 * `wrapHandler` over chat:done / chat:error, routing clicks to /chats/:id).
 * That half retired with the chat surface (2026-11); the run branch keeps its
 * semantics.
 */

import { useCallback, useEffect } from 'react'
import { useToast } from '@/components/toast'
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

/**
 * Where a finished run lives: the canvas watch view (`?run=` observer). Same
 * href shape flows-view (`router.push`) and flow-runs-panel (「画布旁观」link)
 * build. `null` when the frame carries no flowId — nothing to route to.
 */
export function canvasRunHref(flowId: string | undefined, runId: string): string | null {
  if (!flowId) return null
  return `/workflows/${encodeURIComponent(flowId)}/canvas?run=${encodeURIComponent(runId)}`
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

export function useTaskNotification(): UseTaskNotificationResult {
  const toast = useToast()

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

      const settings = readNotificationSettings()
      const isHidden = typeof document !== 'undefined' && document.hidden
      // run 通知没有「活跃会话」代理——只在页面隐藏或用户允许前台提醒时发。
      const shouldNotify = isHidden || !settings.onlyWhenHidden
      if (!shouldNotify) return

      const ok = frame.status === 'completed' || frame.status === 'partial_success'
      const title = ok ? '✅ 工作流运行完成' : '❌ 工作流运行失败'
      const statusLabel: Record<string, string> = {
        completed: '已完成',
        partial_success: '部分成功',
        budget_exceeded: '预算超限停机',
        stopped: '已停止',
        cancelled: '已取消',
        failed: '失败',
      }
      const body = `运行 ${frame.runId.slice(0, 8)} ${statusLabel[frame.status] ?? frame.status}`
      if (settings.desktopEnabled) {
        showDesktop(title, body, 'dagents-task-done', canvasRunHref(frame.flowId, frame.runId))
      }
      if (settings.soundEnabled) {
        if (ok) playSuccessSound()
        else playErrorSound()
      }
      if (ok) toast.success(body, { duration: 5000 })
      else toast.error(body, 6000)
    },
    [showDesktop, toast],
  )

  return { notifyOnRunUpdated }
}
