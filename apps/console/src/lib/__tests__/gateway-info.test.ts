/**
 * gateway-info —— Webhook curl 示例的 origin（产品经理走查第 1 轮 P2-7）。
 *   §1 loopbackOriginOf：只认环回，统一成 127.0.0.1[:port]；Docker 内部主机名 / 远程 / 非法 → null
 *   §2 fetchGatewayOrigin：读 BFF、一分钟缓存、读不到回 null（调用方退回占位地址，不打扰）
 *   §3 BFF GET /api/gateway-info：按 GATEWAY_URL 出 origin，只回浏览器能打通的环回地址
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  loopbackOriginOf,
  fetchGatewayOrigin,
  resetGatewayOriginCacheForTests,
} from '@/lib/gateway-info'

describe('loopbackOriginOf', () => {
  it('§1 环回 → http(s)://127.0.0.1[:port]，路径与尾斜杠不带', () => {
    expect(loopbackOriginOf('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080')
    expect(loopbackOriginOf('http://localhost:8080/')).toBe('http://127.0.0.1:8080')
    expect(loopbackOriginOf('http://localhost:3002/api/x?y=1')).toBe('http://127.0.0.1:3002')
    expect(loopbackOriginOf('http://0.0.0.0:8081')).toBe('http://127.0.0.1:8081')
    expect(loopbackOriginOf('http://[::1]:8080')).toBe('http://127.0.0.1:8080')
    expect(loopbackOriginOf('http://127.0.0.2')).toBe('http://127.0.0.1')
    expect(loopbackOriginOf('https://127.0.0.1')).toBe('https://127.0.0.1')
  })

  it('§1 非环回 / 非法 → null（不暴露内部主机名；调用方退回占位地址）', () => {
    expect(loopbackOriginOf('http://gateway:8080')).toBeNull()
    expect(loopbackOriginOf('http://192.168.1.8:8080')).toBeNull()
    expect(loopbackOriginOf('http://example.com')).toBeNull()
    expect(loopbackOriginOf('ftp://127.0.0.1')).toBeNull()
    expect(loopbackOriginOf('')).toBeNull()
    expect(loopbackOriginOf('not a url')).toBeNull()
    // 127 开头但不是环回段的字符串
    expect(loopbackOriginOf('http://1270.0.0.1')).toBeNull()
  })
})

describe('fetchGatewayOrigin', () => {
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => {
    originalFetch = globalThis.fetch
    resetGatewayOriginCacheForTests()
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
    resetGatewayOriginCacheForTests()
  })

  const stub = (body: unknown, status = 200): ReturnType<typeof vi.fn> => {
    const fn = vi.fn(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
    )
    globalThis.fetch = fn as unknown as typeof globalThis.fetch
    return fn
  }

  it('§2 读 BFF 的 data.origin；一分钟内复用（第二次不再发请求）', async () => {
    const fn = stub({ success: true, data: { origin: 'http://127.0.0.1:8081' } })
    expect(await fetchGatewayOrigin()).toBe('http://127.0.0.1:8081')
    expect(await fetchGatewayOrigin()).toBe('http://127.0.0.1:8081')
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn.mock.calls[0]?.[0]).toBe('/api/gateway-info')
  })

  it('§2 网关在别处 → null 也缓存（不必每次开对话框都再问一遍）', async () => {
    const fn = stub({ success: true, data: { origin: null } })
    expect(await fetchGatewayOrigin()).toBeNull()
    expect(await fetchGatewayOrigin()).toBeNull()
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('§2 读不到（500 / 非 JSON / 网络错）→ null 且不缓存，下次再试', async () => {
    stub({ success: false }, 500)
    expect(await fetchGatewayOrigin()).toBeNull()
    resetGatewayOriginCacheForTests()
    globalThis.fetch = (async () =>
      new Response('<html>502</html>', { status: 502 })) as typeof globalThis.fetch
    expect(await fetchGatewayOrigin()).toBeNull()
    resetGatewayOriginCacheForTests()
    globalThis.fetch = (async () => {
      throw new TypeError('network down')
    }) as typeof globalThis.fetch
    expect(await fetchGatewayOrigin()).toBeNull()
    resetGatewayOriginCacheForTests()
    stub({ success: true, data: { origin: 'http://127.0.0.1:8080' } })
    expect(await fetchGatewayOrigin()).toBe('http://127.0.0.1:8080')
  })

  it('§2 信封形状不对（success 缺席 / origin 不是字符串）→ null', async () => {
    stub({ data: { origin: 'http://127.0.0.1:8080' } })
    expect(await fetchGatewayOrigin()).toBeNull()
    resetGatewayOriginCacheForTests()
    stub({ success: true, data: {} })
    expect(await fetchGatewayOrigin()).toBeNull()
    resetGatewayOriginCacheForTests()
    stub(null)
    expect(await fetchGatewayOrigin()).toBeNull()
  })
})

describe('BFF GET /api/gateway-info', () => {
  const originalEnv = process.env.GATEWAY_URL
  afterEach(() => {
    if (originalEnv === undefined) delete process.env.GATEWAY_URL
    else process.env.GATEWAY_URL = originalEnv
  })

  it('§3 按 GATEWAY_URL 出 origin；no-store', async () => {
    process.env.GATEWAY_URL = 'http://localhost:8081'
    const { GET } = await import('@/app/api/gateway-info/route')
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ success: true, data: { origin: 'http://127.0.0.1:8081' } })
  })

  it('§3 Docker 形态（内部主机名）→ origin: null', async () => {
    process.env.GATEWAY_URL = 'http://gateway:8080'
    const { GET } = await import('@/app/api/gateway-info/route')
    const res = await GET()
    expect(await res.json()).toEqual({ success: true, data: { origin: null } })
  })
})
