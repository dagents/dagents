import { describe, it, expect, afterEach, beforeEach } from 'vitest'
import { originAllowed, hostAllowed, isPrivateIpLiteral, safeEqual } from '../auth.js'
import { apiKeyMisconfiguration } from '../lib/auth-config.js'
import { app } from '../app.js'

describe('auth: safeEqual', () => {
  it('matches identical strings and rejects mismatches without throwing', () => {
    expect(safeEqual('abc123', 'abc123')).toBe(true)
    expect(safeEqual('abc123', 'abc124')).toBe(false)
    expect(safeEqual('short', 'longer-string')).toBe(false)
    expect(safeEqual('', '')).toBe(true)
  })
})

describe('auth: originAllowed (default-mode browser guard)', () => {
  const host = '127.0.0.1:8080'
  it('allows same-origin requests', () => {
    expect(originAllowed('http://127.0.0.1:8080', host)).toBe(true)
  })
  it('allows loopback origins on any port (console :3000, IAB webviews)', () => {
    expect(originAllowed('http://localhost:3000', host)).toBe(true)
    expect(originAllowed('http://127.0.0.1:5173', host)).toBe(true)
    expect(originAllowed('http://[::1]:3000', host)).toBe(true)
  })
  it('rejects foreign origins a malicious page would send', () => {
    expect(originAllowed('https://evil.example', host)).toBe(false)
    expect(originAllowed('http://evil.example:8080', host)).toBe(false)
    expect(originAllowed('null', host)).toBe(false)
    expect(originAllowed('not a url', host)).toBe(false)
  })
  it('honors GATEWAY_ALLOWED_ORIGINS extras', () => {
    process.env.GATEWAY_ALLOWED_ORIGINS = 'console.corp.example:443, https://tool.corp.example'
    try {
      expect(originAllowed('https://console.corp.example', host)).toBe(true)
      expect(originAllowed('https://other.corp.example', host)).toBe(false)
    } finally {
      delete process.env.GATEWAY_ALLOWED_ORIGINS
    }
  })
})

describe('auth: hostAllowed（DNS rebinding 防线，挑刺客户第 4 轮）', () => {
  const withEnv = async (env: Record<string, string | undefined>, fn: () => Promise<void>) => {
    const saved: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(env)) {
      saved[k] = process.env[k]
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    try {
      await fn()
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    }
  }

  it('绑在环回（缺省）：Host 是环回名 / IP 才放行；攻击者域名（rebinding）403', async () => {
    await withEnv({ GATEWAY_HOST: undefined, GATEWAY_ALLOWED_ORIGINS: undefined }, async () => {
      expect(hostAllowed('127.0.0.1:8080')).toBe(true)
      expect(hostAllowed('localhost:8080')).toBe(true)
      expect(hostAllowed('[::1]:8080')).toBe(true)
      expect(hostAllowed('attacker.example:8080')).toBe(false)
      expect(hostAllowed('attacker.example')).toBe(false)
      expect(hostAllowed('192.168.1.9:8080')).toBe(false)
      expect(hostAllowed('')).toBe(true) // 没有 Host 的不是浏览器
      expect(hostAllowed('not a host')).toBe(false)
    })
  })

  it('白名单主机名放行（反向代理转发的公网 Host 要在这里登记）', async () => {
    await withEnv(
      { GATEWAY_ALLOWED_ORIGINS: 'dagents.corp.example, https://tool.corp.example' },
      async () => {
        expect(hostAllowed('dagents.corp.example')).toBe(true)
        expect(hostAllowed('tool.corp.example:443')).toBe(true)
        expect(hostAllowed('other.corp.example')).toBe(false)
      },
    )
  })

  it('绑在 0.0.0.0（Docker / 局域网）：私网 IP 字面量放行，域名仍然只认白名单', async () => {
    await withEnv({ GATEWAY_HOST: '0.0.0.0', GATEWAY_ALLOWED_ORIGINS: undefined }, async () => {
      expect(hostAllowed('127.0.0.1:8080')).toBe(true) // Docker Desktop 把端口映射到本机
      expect(hostAllowed('localhost:8080')).toBe(true)
      expect(hostAllowed('192.168.1.9:8080')).toBe(true)
      expect(hostAllowed('10.2.3.4:8080')).toBe(true)
      expect(hostAllowed('172.20.0.5:8080')).toBe(true)
      expect(hostAllowed('172.32.0.1:8080')).toBe(false) // 172.32 不在 172.16/12 里
      expect(hostAllowed('[fe80::1]:8080')).toBe(true)
      expect(hostAllowed('[fd00::5]:8080')).toBe(true)
      expect(hostAllowed('[::ffff:192.168.1.9]:8080')).toBe(true)
      expect(hostAllowed('attacker.example:8080')).toBe(false) // rebinding 的域名，不是 IP
      expect(hostAllowed('mybox.local:8080')).toBe(false) // 主机名要进白名单
      expect(hostAllowed('8.8.8.8:8080')).toBe(false)
    })
  })

  it('isPrivateIpLiteral：边界值', () => {
    expect(isPrivateIpLiteral('100.64.0.1')).toBe(true)
    expect(isPrivateIpLiteral('100.128.0.1')).toBe(false)
    expect(isPrivateIpLiteral('169.254.169.254')).toBe(true)
    expect(isPrivateIpLiteral('example.com')).toBe(false)
    expect(isPrivateIpLiteral('1.2.3.4.5')).toBe(false)
    expect(isPrivateIpLiteral('::1')).toBe(true)
    expect(isPrivateIpLiteral('fec0::1')).toBe(false) // fec0 已废弃，不在 fc00::/7
    expect(isPrivateIpLiteral('febf::1')).toBe(true)
    expect(isPrivateIpLiteral('fdff::1')).toBe(true)
    expect(isPrivateIpLiteral('fecf::1')).toBe(false)
    expect(isPrivateIpLiteral('::ffff:c0a8:109')).toBe(true) // 192.168.1.9 的十六进制写法
  })
})

describe('auth: GATEWAY_STRICT_ORIGIN=1 关掉「环回任意端口」放行', () => {
  it('只认同 host 与白名单', async () => {
    process.env.GATEWAY_STRICT_ORIGIN = '1'
    process.env.GATEWAY_ALLOWED_ORIGINS = 'localhost:3000'
    try {
      expect(originAllowed('http://localhost:3000', '127.0.0.1:8080')).toBe(true)
      expect(originAllowed('http://127.0.0.1:9999', '127.0.0.1:8080')).toBe(false)
      expect(originAllowed('http://127.0.0.1:8080', '127.0.0.1:8080')).toBe(true)
    } finally {
      delete process.env.GATEWAY_STRICT_ORIGIN
      delete process.env.GATEWAY_ALLOWED_ORIGINS
    }
  })
})

describe('app middleware: cross-origin browser guard', () => {
  beforeEach(() => {
    delete process.env.GATEWAY_API_KEY
  })
  afterEach(() => {
    delete process.env.GATEWAY_API_KEY
  })

  it('rejects requests carrying a foreign Origin even in open mode', async () => {
    const res = await app.request('/api/v1/runs', {
      method: 'GET',
      headers: { origin: 'https://evil.example' },
    })
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error?: string }
    expect(body.error).toContain('cross-origin')
  })

  it('DNS rebinding：Host 与 Origin 同为攻击者域名（「同源」自洽）→ 403，不带 Origin 的 GET 也挡', async () => {
    const get = await app.request('/api/v1/runs', {
      headers: { host: 'attacker.example:8080', origin: 'http://attacker.example:8080' },
    })
    expect(get.status).toBe(403)
    expect(((await get.json()) as { error: string }).error).toBe('host rejected')
    const noOrigin = await app.request('/api/v1/runs', {
      headers: { host: 'attacker.example:8080' },
    })
    expect(noOrigin.status).toBe(403)
    // 本机控制台照常（环回 Host + 任意环回端口的 Origin）
    const ok = await app.request('/definitely/not/a/route', {
      headers: { host: '127.0.0.1:8080', origin: 'http://localhost:9999' },
    })
    expect(ok.status).not.toBe(403)
  })

  it('allows loopback origins through to the route layer', async () => {
    // 404 而非 403 = 通过了 Origin 门（路径不存在，未触达 DB）
    const res = await app.request('/definitely/not/a/route', {
      method: 'GET',
      headers: { origin: 'http://localhost:3000' },
    })
    expect(res.status).toBe(404)
  })

  it('requests without Origin (server-side / CLI clients) are unaffected', async () => {
    const res = await app.request('/definitely/not/a/route', { method: 'GET' })
    expect(res.status).toBe(404)
  })

  it('GATEWAY_API_KEY mode gates /api/v1/llm/* (whitelist removed 2026-09-17)', async () => {
    process.env.GATEWAY_API_KEY = 'x'.repeat(24)
    const res = await app.request('/api/v1/llm/chat/completions', { method: 'POST' })
    expect(res.status).toBe(401)
  })

  it('/health stays public in key mode', async () => {
    process.env.GATEWAY_API_KEY = 'x'.repeat(24)
    const res = await app.request('/health')
    expect([200, 503]).toContain(res.status) // 503 = DB down，同样说明未挡在 auth 层
  })
})

describe('auth-config: apiKeyMisconfiguration（挑刺客户第 4 轮 #4）', () => {
  const mis = (key: string | undefined): string | null =>
    apiKeyMisconfiguration(key === undefined ? {} : { GATEWAY_API_KEY: key })

  it('没设 / 显式空 / 全空白：本机模式，不算配置错误', () => {
    expect(mis(undefined)).toBeNull()
    expect(mis('')).toBeNull()
    expect(mis('   ')).toBeNull()
  })

  it('设了但不足 16 字符：返回「为什么 + 怎么办」', () => {
    const msg = mis('short-key-123')
    expect(msg).not.toBeNull()
    expect(msg).toContain('13')
    expect(msg).toContain('16')
    expect(msg).toContain('openssl rand -hex 32')
    expect(mis('x'.repeat(15))).not.toBeNull()
  })

  it('刚好 16 字符 / 更长：合法', () => {
    expect(mis('x'.repeat(16))).toBeNull()
    expect(mis('x'.repeat(64))).toBeNull()
  })

  it('短 key 下鉴权确实不生效——这正是必须在启动期拦住的原因', async () => {
    process.env.GATEWAY_API_KEY = 'short-key-123'
    try {
      const res = await app.request('/api/v1/llm/chat/completions', { method: 'POST' })
      expect(res.status).not.toBe(401) // 门开着（下面不是鉴权错，是请求本身的错）
    } finally {
      delete process.env.GATEWAY_API_KEY
    }
  })
})
