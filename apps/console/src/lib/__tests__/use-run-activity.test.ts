import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import type { RunStats } from '@/lib/runs'
import { act, renderHook } from '@testing-library/react'
import type { ConsoleWsFrame } from '@dagents/contracts'
import {
  EMPTY_RUN_STATS,
  RUN_ACTIVITY_DEBOUNCE_MS,
  RUN_ACTIVITY_POLL_MS,
  createRunActivityStore,
  resetRunActivityStoreForTests,
  sharedRunActivityStore,
  useRunActivity,
} from '@/lib/use-run-activity'

/**
 * useRunActivity 的纯逻辑部分（createRunActivityStore）单测：轮询节拍、引用
 * 计数共享、帧防抖、在途合并、可见性暂停、快照引用稳定 —— 全部用假定时器 +
 * 注入的 fetchStats 钉住，不碰网络。hook 层只钉「多订阅方共用一份」。
 */

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  })
}

const runFrame = (runId: string, status = 'running'): ConsoleWsFrame => ({
  type: 'run-updated',
  runId,
  status,
})

beforeEach(() => {
  vi.useFakeTimers()
  setHidden(false)
  resetRunActivityStoreForTests()
})

afterEach(() => {
  vi.useRealTimers()
  setHidden(false)
  resetRunActivityStoreForTests()
})

async function flush(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

function makeStore(initial: RunStats = { active: 0, awaiting: 0, scheduleIssues: 0 }) {
  let next = initial
  const fetchStats = vi.fn(async () => ({ ...next }))
  const store = createRunActivityStore({ fetchStats })
  return {
    store,
    fetchStats,
    setNext: (v: RunStats) => {
      next = v
    },
  }
}

describe('createRunActivityStore — 轮询节拍与引用计数', () => {
  it('首个订阅者到达即拉一次，之后每 10s 一拍；最后一个离开即停', async () => {
    const { store, fetchStats } = makeStore({ active: 2, awaiting: 1, scheduleIssues: 0 })
    const release = store.acquire()
    expect(fetchStats).toHaveBeenCalledTimes(1)
    await flush()
    expect(store.getSnapshot()).toEqual({
      stats: { active: 2, awaiting: 1, scheduleIssues: 0 },
      loaded: true,
      tick: 0,
    })

    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_POLL_MS)
    expect(fetchStats).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_POLL_MS * 3)
    expect(fetchStats).toHaveBeenCalledTimes(5)

    release()
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_POLL_MS * 5)
    expect(fetchStats).toHaveBeenCalledTimes(5)
  })

  it('多个订阅方共用一条轮询（侧栏 + 运行页 = 一份水位）；重复释放幂等', async () => {
    const { store, fetchStats } = makeStore()
    const r1 = store.acquire()
    const r2 = store.acquire()
    await flush()
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_POLL_MS)
    expect(fetchStats).toHaveBeenCalledTimes(2)

    r1()
    r1() // 幂等
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_POLL_MS)
    expect(fetchStats).toHaveBeenCalledTimes(3)

    r2()
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_POLL_MS * 2)
    expect(fetchStats).toHaveBeenCalledTimes(3)
  })

  it('页面隐藏时跳过轮询；重新可见立即补一轮', async () => {
    const { store, fetchStats } = makeStore()
    store.acquire()
    await flush()
    expect(fetchStats).toHaveBeenCalledTimes(1)

    setHidden(true)
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_POLL_MS * 3)
    expect(fetchStats).toHaveBeenCalledTimes(1)

    setHidden(false)
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await flush()
    expect(fetchStats).toHaveBeenCalledTimes(2)
  })
})

describe('createRunActivityStore — 通配帧防抖', () => {
  it('非 run-updated 帧被忽略', async () => {
    const { store, fetchStats } = makeStore()
    store.acquire()
    await flush()
    store.handleFrame({ type: 'gateway-shutdown' })
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_DEBOUNCE_MS * 2)
    expect(store.getSnapshot().tick).toBe(0)
    expect(fetchStats).toHaveBeenCalledTimes(1)
  })

  it('一批 run-updated 帧防抖 300ms 后 tick+1 并重拉水位（一次）', async () => {
    const { store, fetchStats } = makeStore()
    store.acquire()
    await flush()
    const before = store.getSnapshot()

    store.handleFrame(runFrame('a', 'running'))
    store.handleFrame(runFrame('a', 'completed'))
    store.handleFrame(runFrame('b', 'running'))
    // 防抖窗内：什么都没发生
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_DEBOUNCE_MS - 50)
    expect(store.getSnapshot()).toBe(before)

    await vi.advanceTimersByTimeAsync(100)
    expect(store.getSnapshot().tick).toBe(1)
    expect(fetchStats).toHaveBeenCalledTimes(2)
  })

  it('隔开的两批帧各记一拍', async () => {
    const { store } = makeStore()
    store.acquire()
    store.handleFrame(runFrame('a'))
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_DEBOUNCE_MS + 1)
    store.handleFrame(runFrame('b'))
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_DEBOUNCE_MS + 1)
    expect(store.getSnapshot().tick).toBe(2)
  })

  it('最后一个订阅者离开时取消未到点的防抖', async () => {
    const { store } = makeStore()
    const release = store.acquire()
    store.handleFrame(runFrame('a'))
    release()
    await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_DEBOUNCE_MS * 2)
    expect(store.getSnapshot().tick).toBe(0)
  })
})

describe('createRunActivityStore — 水位刷新', () => {
  it('在途请求被复用：并发 refresh 只发一次', async () => {
    let resolve: (v: RunStats) => void = () => {}
    const fetchStats = vi.fn(
      () =>
        new Promise<RunStats>((r) => {
          resolve = r
        }),
    )
    const store = createRunActivityStore({ fetchStats })
    const p1 = store.refresh()
    const p2 = store.refresh()
    expect(p1).toBe(p2)
    expect(fetchStats).toHaveBeenCalledTimes(1)
    resolve({ active: 1, awaiting: 0, scheduleIssues: 0 })
    await p1
    expect(store.getSnapshot().stats.active).toBe(1)
    // 落地后下一次 refresh 是新请求
    void store.refresh()
    expect(fetchStats).toHaveBeenCalledTimes(2)
    resolve({ active: 1, awaiting: 0, scheduleIssues: 0 })
    await flush()
  })

  it('数字没变不发布（快照引用稳定），变了才换新快照', async () => {
    const { store, setNext } = makeStore({ active: 1, awaiting: 0, scheduleIssues: 0 })
    const release = store.acquire()
    await flush()
    const s1 = store.getSnapshot()
    const listener = vi.fn()
    const unsub = store.subscribe(listener)

    await store.refresh()
    expect(store.getSnapshot()).toBe(s1)
    expect(listener).not.toHaveBeenCalled()

    setNext({ active: 3, awaiting: 2, scheduleIssues: 0 })
    await store.refresh()
    const s2 = store.getSnapshot()
    expect(s2).not.toBe(s1)
    expect(s2.stats).toEqual({ active: 3, awaiting: 2, scheduleIssues: 0 })
    expect(listener).toHaveBeenCalledTimes(1)

    // 只变「已完成」也要发布（运行页四档计数靠它亮起来——挑刺客户第 5 轮：此前只比
    // 进行中 / 待输入，一次运行收尾后「已完成 N」不更新）
    setNext({ active: 3, awaiting: 2, completed: 7, failed: 1, scheduleIssues: 0 })
    await store.refresh()
    expect(store.getSnapshot().stats).toEqual({
      active: 3,
      awaiting: 2,
      completed: 7,
      failed: 1,
      scheduleIssues: 0,
    })
    expect(listener).toHaveBeenCalledTimes(2)
    // 再拉一次数字没变 → 不发布
    await store.refresh()
    expect(listener).toHaveBeenCalledTimes(2)

    unsub()
    release()
  })

  it('拉取失败静默：保留上次水位、loaded 不回退、不抛', async () => {
    let fail = false
    const fetchStats = vi.fn(async () => {
      if (fail) throw new Error('gateway unavailable')
      return { active: 4, awaiting: 0, scheduleIssues: 0 }
    })
    const store = createRunActivityStore({ fetchStats })
    const release = store.acquire()
    await flush()
    expect(store.getSnapshot().stats.active).toBe(4)

    fail = true
    await expect(store.refresh()).resolves.toBeUndefined()
    expect(store.getSnapshot()).toEqual({
      stats: { active: 4, awaiting: 0, scheduleIssues: 0 },
      loaded: true,
      tick: 0,
    })
    release()
  })

  it('首拉失败：loaded 保持 false，角标不渲染', async () => {
    const store = createRunActivityStore({
      fetchStats: async () => {
        throw new Error('down')
      },
    })
    const release = store.acquire()
    await flush()
    expect(store.getSnapshot()).toEqual({ stats: EMPTY_RUN_STATS, loaded: false, tick: 0 })
    release()
  })
})

describe('useRunActivity（hook）', () => {
  /** jsdom 自带 WebSocket —— 不替换会真去拨 ws://localhost:8080。 */
  class NoopWebSocket {
    static readonly OPEN = 1
    readyState = 0
    onopen: (() => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    onmessage: ((ev: { data: string }) => void) | null = null
    send(): void {}
    close(): void {
      this.readyState = 3
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('多个挂载点共用同一单例：一拍轮询只打一次 /api/runs/stats', async () => {
    vi.stubGlobal('WebSocket', NoopWebSocket)
    const statsCalls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : String(input)
        if (!url.includes('/api/runs/stats')) {
          return new Response(JSON.stringify({ success: true, data: {} }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        }
        statsCalls.push(url)
        return new Response(
          JSON.stringify({ success: true, data: { active: 1, awaiting: 2, scheduleIssues: 0 } }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        )
      }),
    )
    const a = renderHook(() => useRunActivity())
    const b = renderHook(() => useRunActivity())
    await vi.waitFor(() => expect(a.result.current.loaded).toBe(true))
    expect(a.result.current.stats).toEqual({ active: 1, awaiting: 2, scheduleIssues: 0 })
    expect(b.result.current.loaded).toBe(true)
    expect(statsCalls).toHaveLength(1)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_POLL_MS)
    })
    expect(statsCalls).toHaveLength(2)

    a.unmount()
    b.unmount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_ACTIVITY_POLL_MS * 2)
    })
    expect(statsCalls).toHaveLength(2)
  })

  it('sharedRunActivityStore 返回同一实例，reset 后重建', () => {
    const first = sharedRunActivityStore()
    expect(sharedRunActivityStore()).toBe(first)
    resetRunActivityStoreForTests()
    const second = sharedRunActivityStore()
    expect(second).not.toBe(first)
    expect(sharedRunActivityStore()).toBe(second)
  })
})
