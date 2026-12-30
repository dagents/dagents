/**
 * gateway-info.ts —— 「本控制台连接的网关在浏览器的哪个地址」。
 *
 * 只认环回：本机模式 / 桌面版（端口让位后 8080+i）浏览器与网关同机，127.0.0.1:<port>
 * 就是能打通的地址；Docker 里控制台连的是内部主机名（gateway:8080），浏览器打不到，
 * 回 null 让调用方退回占位地址。纯函数 + 一个小缓存，单测不必起 BFF。
 */

/** 环回地址 → `http://127.0.0.1[:port]`；非环回 / 解析失败 → null。 */
export function loopbackOriginOf(raw: string): string | null {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const loopback =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    /^127\./.test(host)
  if (!loopback) return null
  return `${u.protocol}//127.0.0.1${u.port ? `:${u.port}` : ''}`
}

let cached: { at: number; value: string | null } | null = null
const CACHE_MS = 60_000

/** 浏览器侧：问 BFF 一次，一分钟内复用；读不到 → null（调用方退回占位地址）。 */
export async function fetchGatewayOrigin(signal?: AbortSignal): Promise<string | null> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value
  try {
    const res = await fetch('/api/gateway-info', { cache: 'no-store', signal })
    if (!res.ok) return null
    const body = (await res.json()) as { success?: boolean; data?: { origin?: unknown } } | null
    const origin = body?.success && typeof body.data?.origin === 'string' ? body.data.origin : null
    cached = { at: Date.now(), value: origin }
    return origin
  } catch {
    return null
  }
}

export function resetGatewayOriginCacheForTests(): void {
  cached = null
}
