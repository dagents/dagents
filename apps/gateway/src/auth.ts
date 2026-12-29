import { timingSafeEqual } from 'node:crypto'
import type { Context } from 'hono'

/**
 * Gateway programmatic auth — API key helpers.
 *
 * Login/SSO was removed: the gateway is a local-machine service and runs open
 * by default. These helpers keep the optional `GATEWAY_API_KEY` bearer gate
 * for operators who expose the gateway beyond localhost; when no key is
 * configured the gateway is fully open.
 */

/** The env-held API key for programmatic access (scripts, CI). */
export function gatewayApiKey(): string {
  return process.env.GATEWAY_API_KEY ?? ''
}

/** True when the optional `GATEWAY_API_KEY` gate is configured. */
export function authConfigured(): boolean {
  return gatewayApiKey().length >= 16
}

/** True when every non-public route requires the gateway API key. */
export function requireAuth(): boolean {
  return gatewayApiKey().length >= 16
}

/**
 * Verify a gateway API key in constant time. The expected key is read from
 * `GATEWAY_API_KEY` (16+ chars). Returns false when no key is configured or
 * when the provided key doesn't match — never throws.
 */
export function verifyApiKey(provided: string | null | undefined): boolean {
  const expected = gatewayApiKey()
  if (!expected || expected.length < 16) return false
  if (!provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/**
 * Extract a bearer token from the `Authorization` header. Returns the token
 * (trimmed) when present, null otherwise. Header matching is case-insensitive
 * on the scheme per RFC 7235.
 */
export function bearerFromRequest(c: Context): string | null {
  const auth = c.req.header('authorization')
  if (auth?.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim() || null
  }
  return null
}

/** Constant-time string comparison for secret-ish values (tokens, shared
 * secrets). Length mismatch returns false immediately (leaking only length,
 * which response timing already does). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a)
  const bb = Buffer.from(b)
  if (ab.length !== bb.length) return false
  return timingSafeEqual(ab, bb)
}

/**
 * Cross-origin browser guard (default open mode): the gateway runs without
 * auth by default, so any web page the operator visits could otherwise drive
 * the whole API — browsers attach `Origin` to cross-origin requests, and
 * "simple" requests (e.g. text/plain JSON bodies) skip CORS preflight
 * entirely. Binding to 127.0.0.1 does NOT stop the operator's own browser
 * from making those calls.
 *
 * Policy: requests carrying an Origin are allowed when same-origin (origin
 * host === request Host), from a loopback origin (our console on
 * localhost:3000, IAB webviews, etc.), or listed in `GATEWAY_ALLOWED_ORIGINS`
 * (comma-separated exact `host` values, e.g. `console.example:443`).
 * Non-browser clients (curl, CLIs, server-side fetch) send no Origin header
 * and are unaffected.
 *
 * What this does NOT cover on its own — DNS rebinding — is handled by
 * `hostAllowed` below: a rebound page sends `Host: attacker.example:8080`
 * AND `Origin: http://attacker.example:8080`, which "same-origin" happily
 * accepts (and GETs carry no Origin at all). Checking the Host header against
 * the bind address closes that hole for loopback-bound gateways.
 *
 * `GATEWAY_STRICT_ORIGIN=1` turns the "any loopback port" rule off: only the
 * same host and `GATEWAY_ALLOWED_ORIGINS` are accepted. Opt-in because the
 * console's port is not fixed (desktop packaged form shifts it), so the
 * default trusts every page served from loopback.
 */
const LOOPBACK_ORIGIN_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0'])

/** 网关绑在这些地址上时，Host 必须是环回名 / IP 或白名单主机名（见 hostAllowed）。 */
const LOOPBACK_BIND_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

function allowedOriginEntries(): string[] {
  return (process.env.GATEWAY_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

function hostnameOf(hostOrUrl: string): string | null {
  try {
    return new URL(hostOrUrl.includes('://') ? hostOrUrl : `http://${hostOrUrl}`).hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, '')
  } catch {
    return null
  }
}

/**
 * Host 是不是私网 / 环回 IP 字面量（RFC1918、链路本地、CGNAT、ULA、IPv6 链路本地；
 * 含 IPv4 映射的 IPv6）。绑在 0.0.0.0 时局域网设备用的就是这类 Host。
 */
export function isPrivateIpLiteral(hostname: string): boolean {
  let host = hostname.toLowerCase()
  // URL 解析器会把 IPv4 映射地址改写成十六进制组（::ffff:c0a8:109），两种写法都还原成点分
  const mapped = /^::ffff:(?:(\d+)\.(\d+)\.(\d+)\.(\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(
    host,
  )
  if (mapped) {
    host = mapped[1]
      ? `${mapped[1]}.${mapped[2]}.${mapped[3]}.${mapped[4]}`
      : `${Number.parseInt(mapped[5], 16) >> 8}.${Number.parseInt(mapped[5], 16) & 255}.${Number.parseInt(mapped[6], 16) >> 8}.${Number.parseInt(mapped[6], 16) & 255}`
  }
  const v4 = host.split('.').map((p) => Number(p))
  if (v4.length === 4 && v4.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = v4
    if (a === 127 || a === 10 || a === 0) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 169 && b === 254) return true
    if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64/10
    return false
  }
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true // IPv6 链路本地 fe80::/10（fe80–febf）
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true // ULA fc00::/7
  return host === '::1'
}

/**
 * Host 校验（DNS rebinding 防线，挑刺客户第 4 轮）。浏览器发来的 Host 只可能是：
 * 环回名 / IP、私网 IP 字面量（绑在 0.0.0.0 时局域网设备）、或 `GATEWAY_ALLOWED_ORIGINS`
 * 里的主机——否则它就是攻击者的域名被解析到了本机 / 内网（rebinding），或是一个没进
 * 白名单的反向代理，一律 403。绑定地址只影响一件事：绑在环回时连私网 IP 也不认
 * （本机模式没有理由出现 192.168.x.x 的 Host）。没有 Host 的请求（HTTP/1.0 客户端）
 * 不是浏览器，放行。
 */
export function hostAllowed(requestHost: string | undefined): boolean {
  if (!requestHost) return true
  const bindHost = (process.env.GATEWAY_HOST ?? '127.0.0.1').trim().toLowerCase()
  const boundLoopback = LOOPBACK_BIND_HOSTS.has(bindHost)
  const hostname = hostnameOf(requestHost)
  if (!hostname) return false
  if (LOOPBACK_ORIGIN_HOSTNAMES.has(hostname)) return true
  if (!boundLoopback && isPrivateIpLiteral(hostname)) return true
  return allowedOriginEntries().some(
    (extra) => extra === requestHost.trim().toLowerCase() || hostnameOf(extra) === hostname,
  )
}

export function originAllowed(origin: string, requestHost: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    return false
  }
  if (parsed.host && parsed.host === requestHost) return true
  const wanted = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const extras = allowedOriginEntries()
  for (const extra of extras) {
    // 接受 `host[:port]` 与带 scheme 的 origin 两种写法；按 hostname 比较
    // （URL 解析会丢默认端口，逐字符比对会漏 https://x 与 x:443 的等价性）。
    let extraHostname = extra
    try {
      extraHostname = new URL(extra.includes('://') ? extra : `https://${extra}`).hostname
    } catch {
      // 非法白名单条目按裸字符串兜底比较
    }
    if (extraHostname === wanted || extra === parsed.host.toLowerCase()) return true
  }
  if (process.env.GATEWAY_STRICT_ORIGIN === '1') return false
  return LOOPBACK_ORIGIN_HOSTNAMES.has(wanted)
}
