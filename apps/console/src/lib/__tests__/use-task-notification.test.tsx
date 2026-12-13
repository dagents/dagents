/**
 * useTaskNotification.notifyOnRunUpdated 单测（R9b 客户端半，design-sharp
 * §6.5：AC-R3-6 最小阶段的过滤函数 + AC-R9-3 的跨标签页 claim）。
 *
 * 副作用面：toast（真 ToastProvider 渲染进 DOM 断言）+ 声音（vi.mock）+
 * 桌面通知（jsdom 无 Notification API，showDesktop 的 try/catch 已按平台
 * 缺席降级到 toast——本文件不桩 Notification，桌面分支天然走兜底）。
 * 跨标签页 claim 用**真 BroadcastChannel**（Node 全局：同进程实例间互投，
 * 与浏览器同源语义一致）；本环境该 API 存在（设计预判「jsdom 无」已过时，
 * 见 run-notify-claim.test.ts 头注释）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { canvasRunHref, useTaskNotification } from '@/lib/use-task-notification'
import { resetRunNotifyClaimForTests, sharedRunNotifyClaim } from '@/lib/run-notify-claim'
import { playSuccessSound, playErrorSound } from '@/lib/notification-sound'
import { ToastProvider } from '@/components/toast'
import { I18nProvider } from '@/i18n'

vi.mock('@/lib/notification-sound', () => ({
  playSuccessSound: vi.fn(),
  playErrorSound: vi.fn(),
}))

/** 包 ToastProvider + I18nProvider 的渲染（toast.success/error 落 DOM 才可断言）。 */
function renderNotifier() {
  return renderHook(() => useTaskNotification(), {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <I18nProvider>
        <ToastProvider>{children}</ToastProvider>
      </I18nProvider>
    ),
  })
}

const terminalFrame = (
  overrides: Partial<
    Parameters<ReturnType<typeof useTaskNotification>['notifyOnRunUpdated']>[0]
  > = {},
) => ({
  type: 'run-updated' as const,
  runId: 'run-notify-test',
  status: 'completed',
  ...overrides,
})

async function flushBroadcast(): Promise<void> {
  await new Promise((r) => setTimeout(r, 30))
}

describe('notifyOnRunUpdated（R9b 客户端半）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetRunNotifyClaimForTests()
    localStorage.removeItem('dagents:notification-settings')
    document.querySelectorAll('.toast-item').forEach((el) => el.remove())
  })
  afterEach(() => {
    resetRunNotifyClaimForTests()
  })

  it('终态 completed → 成功 toast + 成功声音（正文含 runId 短码与状态词）', async () => {
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(terminalFrame({ runId: 'abcd1234-0000' }))
    await waitFor(() => {
      expect(playSuccessSound).toHaveBeenCalledTimes(1)
    })
    expect(playErrorSound).not.toHaveBeenCalled()
    const msg = document.querySelector('.toast-item .toast-message')?.textContent ?? ''
    expect(msg).toContain('abcd1234')
    expect(msg).toContain('已完成')
  })

  it('failed → 失败 toast + 失败声音', async () => {
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(terminalFrame({ status: 'failed' }))
    await waitFor(() => {
      expect(playErrorSound).toHaveBeenCalledTimes(1)
    })
    expect(playSuccessSound).not.toHaveBeenCalled()
    const msg = document.querySelector('.toast-item .toast-message')?.textContent ?? ''
    expect(msg).toContain('失败')
  })

  it('superseded 帧零通知（AC-R3-6 最小实现客户端路径）', async () => {
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'stopped', stopReason: 'superseded' }),
    )
    await flushBroadcast()
    expect(playSuccessSound).not.toHaveBeenCalled()
    expect(playErrorSound).not.toHaveBeenCalled()
    expect(document.querySelector('.toast-item')).toBeNull()
  })

  it('running 零通知（既不是终态也不是等待输入）', async () => {
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(terminalFrame({ status: 'running' }))
    await flushBroadcast()
    expect(playSuccessSound).not.toHaveBeenCalled()
    expect(playErrorSound).not.toHaveBeenCalled()
    expect(document.querySelector('.toast-item')).toBeNull()
  })

  it('等待输入（awaiting_input）→ 警示 toast + 提示音（案例盈利轮 R3：无人应答的挂起就是漏发）', async () => {
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'awaiting_input', runId: 'wait1234-0000' }),
    )
    await waitFor(() => {
      expect(playErrorSound).toHaveBeenCalledTimes(1)
    })
    expect(playSuccessSound).not.toHaveBeenCalled()
    const msg = document.querySelector('.toast-item .toast-message')?.textContent ?? ''
    expect(msg).toContain('wait1234')
    expect(msg).toContain('等待输入')
    // 同一 run 的等待输入帧重复到达只通知一次
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'awaiting_input', runId: 'wait1234-0000' }),
    )
    await flushBroadcast()
    expect(playErrorSound).toHaveBeenCalledTimes(1)
  })

  it('同一个 run 先等待输入、后到终态：两次都通知（claim 键分开）', async () => {
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'awaiting_input', runId: 'gate-run-1' }),
    )
    result.current.notifyOnRunUpdated(terminalFrame({ status: 'completed', runId: 'gate-run-1' }))
    await waitFor(() => {
      expect(playErrorSound).toHaveBeenCalledTimes(1)
      expect(playSuccessSound).toHaveBeenCalledTimes(1)
    })
  })

  it('同 runId 重复帧只通知一次（claim 幂等）；不同 runId 各自通知', async () => {
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(terminalFrame({ runId: 'run-once' }))
    result.current.notifyOnRunUpdated(terminalFrame({ runId: 'run-once' }))
    result.current.notifyOnRunUpdated(terminalFrame({ runId: 'run-twice', status: 'failed' }))
    await waitFor(() => {
      expect(playSuccessSound).toHaveBeenCalledTimes(1)
      expect(playErrorSound).toHaveBeenCalledTimes(1)
    })
    // 三个 toast 不会出现：run-once 幂等合并为 1
    await flushBroadcast()
    const messages = [...document.querySelectorAll('.toast-item .toast-message')].map(
      (el) => el.textContent ?? '',
    )
    expect(messages.filter((m) => m.includes('run-once'.slice(0, 8)))).toHaveLength(1)
  })

  it('跨标签页 claim：他页已 claim 的 runId 静默（真 BroadcastChannel 互投）', async () => {
    // 先物化本页的 claim 单例（惰性创建——否则监听者晚于他页消息），
    // 再模拟另一标签页 claim：同进程同频道真实例 postMessage。
    sharedRunNotifyClaim()
    const otherTab = new BroadcastChannel('dagents:run-notify')
    otherTab.postMessage({ type: 'claim', runId: 'run-claimed-elsewhere' })
    await flushBroadcast()
    otherTab.close()

    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(terminalFrame({ runId: 'run-claimed-elsewhere' }))
    await flushBroadcast()
    expect(playSuccessSound).not.toHaveBeenCalled()
    expect(playErrorSound).not.toHaveBeenCalled()
    expect(document.querySelector('.toast-item')).toBeNull()
  })
})

// ── 通知点击落点 ──
// Chat 会话面退役前，桌面通知的点击回落到 /chats/:id（run 分支甚至把
// flowId 当 chatId 用 → 必 404）。现在 run 的唯一家是画布旁观，点击落点
// 必须与 flows-view / flow-runs-panel 构造的「画布旁观」链接同形。
describe('canvasRunHref —— run 通知的点击落点 = 画布旁观链接', () => {
  it('flowId + runId → /workflows/:flowId/canvas?run=:runId', () => {
    expect(canvasRunHref('flow-1', 'run-1')).toBe('/workflows/flow-1/canvas?run=run-1')
  })

  it('无 flowId → null（只聚焦标签页，不跳转）', () => {
    expect(canvasRunHref(undefined, 'run-1')).toBeNull()
    expect(canvasRunHref('', 'run-1')).toBeNull()
  })

  it('id 内的特殊字符被转义，不破坏 href 结构', () => {
    expect(canvasRunHref('a/b', 'r 1')).toBe('/workflows/a%2Fb/canvas?run=r%201')
  })
})
