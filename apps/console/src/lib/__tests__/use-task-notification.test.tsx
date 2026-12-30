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
import {
  rememberFlowNames,
  resetFlowNameCacheForTests,
  useTaskNotification,
} from '@/lib/use-task-notification'
import { resetRunNotifyClaimForTests, sharedRunNotifyClaim } from '@/lib/run-notify-claim'
import { playSuccessSound, playErrorSound } from '@/lib/notification-sound'
import { runPageHref } from '@/lib/runs'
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
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    resetRunNotifyClaimForTests()
    resetFlowNameCacheForTests()
    localStorage.removeItem('dagents:notification-settings')
    document.querySelectorAll('.toast-item').forEach((el) => el.remove())
    originalFetch = globalThis.fetch
  })
  afterEach(() => {
    resetRunNotifyClaimForTests()
    globalThis.fetch = originalFetch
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

  it('正文写流程名（2026-12-28）：「周报生成」已完成，不是「运行 a1b2c3d4 已完成」；同一个流程只查一次名字', async () => {
    const asked: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      asked.push(String(input))
      return new Response(JSON.stringify({ success: true, data: { flow: { name: '周报生成' } } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    const { result } = renderNotifier()
    const frame = { flowId: 'flow-1', runId: 'abcd1234-0000' }
    // 起跑帧：不通知，但把名字预热进缓存
    result.current.notifyOnRunUpdated(terminalFrame({ status: 'running', ...frame }))
    await waitFor(() => expect(asked).toHaveLength(1))
    result.current.notifyOnRunUpdated(terminalFrame({ status: 'completed', ...frame }))
    await waitFor(() => {
      expect(document.querySelector('.toast-item .toast-message')?.textContent).toContain(
        '「周报生成」已完成',
      )
    })
    expect(document.querySelector('.toast-item .toast-message')?.textContent).not.toContain(
      'abcd1234',
    )
    // 失败 / 等待输入同一个写法；名字都来自缓存
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'failed', runId: 'efgh5678-0000', flowId: 'flow-1' }),
    )
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'awaiting_input', runId: 'ijkl9012-0000', flowId: 'flow-1' }),
    )
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('.toast-item .toast-message')].map((el) => el.textContent),
      ).toEqual(expect.arrayContaining(['「周报生成」失败', '「周报生成」等待输入'])),
    )
    expect(asked).toHaveLength(1)
  })

  it('名字查不到时退回 runId 短码：流程已删（404，结论缓存、不反复问）/ 读失败（不缓存，下次再试）', async () => {
    let status = 404
    const asked: string[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      asked.push(String(input))
      return new Response('{}', { status })
    })
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'completed', runId: 'abcd1234-0000', flowId: 'flow-gone' }),
    )
    await waitFor(() =>
      expect(document.querySelector('.toast-item .toast-message')?.textContent).toContain(
        '运行 abcd1234 已完成',
      ),
    )
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'failed', runId: 'efgh5678-0000', flowId: 'flow-gone' }),
    )
    await waitFor(() => expect(playErrorSound).toHaveBeenCalledTimes(1))
    expect(asked).toHaveLength(1) // 404 的结论缓存了
    status = 500
    // 第一次：请求失败 → 不缓存；等它落定后下一帧还会再问
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'stopped', runId: 'ijkl9012-0000', flowId: 'flow-500' }),
    )
    await waitFor(() => expect(asked.filter((u) => u.includes('flow-500'))).toHaveLength(1))
    await flushBroadcast()
    result.current.notifyOnRunUpdated(
      terminalFrame({ status: 'stopped', runId: 'mnop3456-0000', flowId: 'flow-500' }),
    )
    await waitFor(() => expect(asked.filter((u) => u.includes('flow-500'))).toHaveLength(2))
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
describe('run 通知的点击落点 = 运行现场页（挑刺客户第 3 轮：此前落画布旁观）', () => {
  it('桌面通知的 href 是 /runs/:runId（终态与等待输入都一样）', () => {
    // 见上面各用例对 showDesktop 第三参的断言；这里只钉住单源函数本身
    expect(runPageHref('run-1')).toBe('/runs/run-1')
    expect(runPageHref('r 1')).toBe('/runs/r%201')
  })
})

describe('通知的应用内 toast 可点 + 名字缓存预热（2026-12-31 产品经理走查第 2 轮 P2-1）', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    vi.clearAllMocks()
    resetRunNotifyClaimForTests()
    resetFlowNameCacheForTests()
    localStorage.removeItem('dagents:notification-settings')
    document.querySelectorAll('.toast-item').forEach((el) => el.remove())
    originalFetch = globalThis.fetch
  })
  afterEach(() => {
    resetRunNotifyClaimForTests()
    globalThis.fetch = originalFetch
  })

  it('终态 toast 带「查看结果」按钮；等待输入 toast 带「去应答」按钮（此前只有桌面通知可点）', async () => {
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(terminalFrame({ runId: 'done-0001-0000', status: 'failed' }))
    await waitFor(() => {
      expect(document.querySelector('.toast-item .toast-action')?.textContent).toBe('查看结果')
    })
    resetRunNotifyClaimForTests()
    result.current.notifyOnRunUpdated(
      terminalFrame({ runId: 'wait-0001-0000', status: 'awaiting_input' }),
    )
    await waitFor(() => {
      expect(
        Array.from(document.querySelectorAll('.toast-item .toast-action')).map(
          (el) => el.textContent,
        ),
      ).toContain('去应答')
    })
  })

  it('rememberFlowNames：列表页见过的流程，通知正文直接用名字（不探详情、不会退成 runId 短码）', async () => {
    let fetches = 0
    globalThis.fetch = (async () => {
      fetches += 1
      return new Response('{}', { status: 500 })
    }) as typeof globalThis.fetch
    rememberFlowNames([
      { id: 'flow-known', name: '周报生成' },
      { id: 'flow-unnamed', name: null },
    ])
    const { result } = renderNotifier()
    result.current.notifyOnRunUpdated(
      terminalFrame({ runId: 'abcd1234-0000', flowId: 'flow-known' }),
    )
    await waitFor(() => {
      expect(document.querySelector('.toast-item .toast-message')?.textContent).toContain(
        '周报生成',
      )
    })
    expect(document.querySelector('.toast-item .toast-message')?.textContent).not.toContain(
      'abcd1234',
    )
    // 名字没进缓存的流程仍会去查一次
    result.current.notifyOnRunUpdated(
      terminalFrame({ runId: 'efgh5678-0000', flowId: 'flow-unnamed' }),
    )
    await flushBroadcast()
    expect(fetches).toBeGreaterThanOrEqual(1)
  })
})
