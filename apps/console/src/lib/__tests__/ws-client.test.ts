import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { ConsoleWsFrame } from '@dagents/contracts'
import {
  WILDCARD_RUN_ID,
  __testing,
  subscribeRun,
  unsubscribeRun,
  useWsFrame,
} from '@/lib/ws-client'

/**
 * ws-client 单测（2026-11 通配订阅 / 关门帧）—— 此前本模块零直测，行为只靠
 * use-ws-run 的消费方间接覆盖。用一只最小假 WebSocket 钉住三条契约：
 *   §1 `gateway-shutdown` 关门帧 → **立即**重拨（不等 onclose 的退避定时器）；
 *   §2 普通断线仍走退避排程（同步时刻不多开连接）—— 与 §1 互为对照；
 *   §3 通配订阅 `*` 是注册表里的普通键：refcount 合并 + 重连 onopen re-arm。
 */

class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  static readonly OPEN = 1
  readonly url: string
  readyState = 0
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  readonly sent: string[] = []

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
  }

  /* 测试驱动面 */
  serverOpen(): void {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }
  serverMessage(frame: ConsoleWsFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
  serverClose(): void {
    this.readyState = 3
    this.onclose?.()
  }
}

/** 挂一个带帧监听的 useWsFrame（无监听的 hook 只读 connected、不开 socket）。 */
async function mount(listener: (frame: ConsoleWsFrame) => void = () => {}) {
  const hook = renderHook(() => useWsFrame(listener))
  // URL 解析是异步的（/api/runtime 探测 → 失败回落默认地址），等首条连接拨出
  await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
  return hook
}

beforeEach(() => {
  FakeWebSocket.instances = []
  __testing.reset()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('no runtime config in test')
    }),
  )
})

afterEach(() => {
  __testing.reset()
  vi.unstubAllGlobals()
})

describe('useWsFrame — 连接生命周期', () => {
  it('§1 gateway-shutdown 关门帧：立即重拨（同步时刻就出现第二条连接），旧连接回调被摘除', async () => {
    const frames: ConsoleWsFrame[] = []
    const { result } = await mount((f) => frames.push(f))
    const first = FakeWebSocket.instances[0]!
    act(() => first.serverOpen())
    expect(result.current.connected).toBe(true)

    act(() => first.serverMessage({ type: 'gateway-shutdown' }))

    // 不推进任何定时器：第二条连接已经拨出
    expect(FakeWebSocket.instances).toHaveLength(2)
    expect(FakeWebSocket.instances[1]!.url).toBe(first.url)
    expect(result.current.connected).toBe(false)
    // 关门帧照常转发给订阅方（视图可据此提示「重连中」）
    expect(frames).toEqual([{ type: 'gateway-shutdown' }])
    // 旧连接的回调已摘除：服务端随后的 terminate 不会再触发一次重连排程
    expect(first.onclose).toBeNull()
    expect(first.onmessage).toBeNull()

    act(() => FakeWebSocket.instances[1]!.serverOpen())
    expect(result.current.connected).toBe(true)
  })

  it('§2 对照：普通断线（无关门帧）不立即重拨 —— 仍走 onclose 的退避排程', async () => {
    const { result } = await mount()
    const first = FakeWebSocket.instances[0]!
    act(() => first.serverOpen())
    expect(result.current.connected).toBe(true)

    act(() => first.serverClose())
    expect(result.current.connected).toBe(false)
    // 退避定时器尚未到期：此刻仍只有一条连接
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('关门帧只对当前连接生效一次：被取代的旧连接再收到帧不再重拨', async () => {
    const { result } = await mount()
    const first = FakeWebSocket.instances[0]!
    act(() => first.serverOpen())
    const handler = first.onmessage
    act(() => first.serverMessage({ type: 'gateway-shutdown' }))
    expect(FakeWebSocket.instances).toHaveLength(2)
    // 模拟迟到帧：直接调用摘除前保存的回调（真实浏览器里已不会再触发）
    act(() => handler?.({ data: JSON.stringify({ type: 'gateway-shutdown' }) }))
    expect(FakeWebSocket.instances).toHaveLength(2)
    expect(result.current.connected).toBe(false)
  })

  it('最后一个订阅者离开后不再重拨（解析/关门竞态不留下悬挂连接）', async () => {
    const { unmount } = await mount()
    const first = FakeWebSocket.instances[0]!
    act(() => first.serverOpen())
    const handler = first.onmessage
    unmount()
    // 迟到的关门帧：socket 已被卸载路径清空，不该再拨出任何连接
    act(() => handler?.({ data: JSON.stringify({ type: 'gateway-shutdown' }) }))
    expect(FakeWebSocket.instances).toHaveLength(1)
  })
})

describe('通配订阅（WILDCARD_RUN_ID）', () => {
  it('键值与 gateway ws-hub 的通配符一致', () => {
    expect(WILDCARD_RUN_ID).toBe('*')
  })

  it('§3 首个订阅者发 subscribe 帧、refcount 合并、最后一个退订发 unsubscribe', async () => {
    await mount()
    const ws = FakeWebSocket.instances[0]!
    act(() => ws.serverOpen())
    expect(ws.sent).toEqual([])

    subscribeRun(WILDCARD_RUN_ID)
    subscribeRun(WILDCARD_RUN_ID)
    expect(ws.sent).toEqual([JSON.stringify({ type: 'subscribe', runId: '*' })])
    unsubscribeRun(WILDCARD_RUN_ID)
    expect(ws.sent).toHaveLength(1)
    unsubscribeRun(WILDCARD_RUN_ID)
    expect(ws.sent).toEqual([
      JSON.stringify({ type: 'subscribe', runId: '*' }),
      JSON.stringify({ type: 'unsubscribe', runId: '*' }),
    ])
  })

  it('§3 重连（含关门帧后的立即重拨）时通配订阅随 onopen re-arm', async () => {
    await mount()
    const first = FakeWebSocket.instances[0]!
    act(() => first.serverOpen())
    subscribeRun(WILDCARD_RUN_ID)
    expect(first.sent).toHaveLength(1)

    act(() => first.serverMessage({ type: 'gateway-shutdown' }))
    const second = FakeWebSocket.instances[1]!
    expect(second.sent).toEqual([])
    act(() => second.serverOpen())
    expect(second.sent).toEqual([JSON.stringify({ type: 'subscribe', runId: '*' })])
  })
})
