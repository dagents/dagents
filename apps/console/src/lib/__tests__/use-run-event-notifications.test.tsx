import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'

/**
 * useRunEventNotifications（案例盈利轮 R3「值守」）：通知链挂在应用壳上，
 * 经通配订阅收**任何** run 的帧——此前只订阅画布正在旁观的那一个 run，
 * 定时 / Webhook 触发的运行没人打开画布就永不通知。
 */

const mocks = vi.hoisted(() => ({
  frameListeners: new Set<(frame: unknown) => void>(),
  subscribed: [] as string[],
  unsubscribed: [] as string[],
  notify: vi.fn(),
}))

vi.mock('@/lib/ws-client', () => ({
  WILDCARD_RUN_ID: '*',
  subscribeRun: (id: string) => {
    mocks.subscribed.push(id)
  },
  unsubscribeRun: (id: string) => {
    mocks.unsubscribed.push(id)
  },
  useWsFrame: (listener?: (frame: unknown) => void) => {
    // 与真实现同语义：监听器以 ref 转发，这里直接登记最新引用
    vi.mocked(mocks).frameListeners.clear()
    if (listener) mocks.frameListeners.add(listener)
    return { connected: true }
  },
}))

vi.mock('@/lib/use-task-notification', () => ({
  useTaskNotification: () => ({ notifyOnRunUpdated: mocks.notify }),
}))

const { useRunEventNotifications } = await import('@/lib/use-run-event-notifications')

function emit(frame: unknown): void {
  for (const l of mocks.frameListeners) l(frame)
}

describe('useRunEventNotifications', () => {
  beforeEach(() => {
    mocks.frameListeners.clear()
    mocks.subscribed.length = 0
    mocks.unsubscribed.length = 0
    mocks.notify.mockClear()
  })

  it('挂载即持有一条通配订阅（runId: *），卸载时释放', () => {
    const { unmount } = renderHook(() => useRunEventNotifications())
    expect(mocks.subscribed).toEqual(['*'])
    unmount()
    expect(mocks.unsubscribed).toEqual(['*'])
  })

  it('任何 run 的 run-updated 帧都交给通知链（不限于正在旁观的 run）', () => {
    renderHook(() => useRunEventNotifications())
    emit({ type: 'run-updated', runId: 'scheduled-run', flowId: 'flow-9', status: 'failed' })
    emit({ type: 'run-updated', runId: 'webhook-run', flowId: 'flow-2', status: 'awaiting_input' })
    expect(mocks.notify).toHaveBeenCalledTimes(2)
    expect(mocks.notify).toHaveBeenCalledWith({
      type: 'run-updated',
      runId: 'scheduled-run',
      flowId: 'flow-9',
      status: 'failed',
    })
  })

  it('非 run-updated 帧不触发通知', () => {
    renderHook(() => useRunEventNotifications())
    emit({ type: 'gateway-shutdown' })
    emit({ type: 'run-live', runId: 'x' })
    expect(mocks.notify).not.toHaveBeenCalled()
  })
})
