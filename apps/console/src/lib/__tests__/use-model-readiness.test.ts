/**
 * fetchModelReadiness ——「现在能不能跑模型」的两个来源各读各的信封（2026-12-31 产品经理
 * 走查第 2 轮 P1-1：provider 清单在 `data.providers` 里，此前按 `data` 是数组读，配好
 * Provider 首页横幅照样说「未配置 LLM Provider」）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { fetchModelReadiness } from '@/lib/use-model-readiness'

let originalFetch: typeof globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

function stub(routes: Record<string, unknown>): void {
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    const hit = Object.keys(routes).find((k) => url.startsWith(k))
    if (!hit) throw new Error(`unexpected fetch ${url}`)
    return new Response(JSON.stringify(routes[hit]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof globalThis.fetch
}

const cli = (available: boolean) => ({
  success: true,
  data: { deployment: 'native', runtimes: [{ kind: 'claude', available }] },
})

describe('fetchModelReadiness', () => {
  it('Provider 清单在 data.providers 里 → 有启用的就算就绪（此前恒 false）', async () => {
    stub({
      '/api/cli-runtimes': cli(false),
      '/api/llm-providers': {
        success: true,
        data: { providers: [{ id: 'p1', name: 'mock', status: 'active' }] },
      },
    })
    const r = await fetchModelReadiness()
    expect(r).toEqual({ hasCli: false, hasProvider: true, deployment: 'native' })
  })

  it('全是停用的 Provider / 空清单 → 不算就绪', async () => {
    stub({
      '/api/cli-runtimes': cli(false),
      '/api/llm-providers': {
        success: true,
        data: { providers: [{ id: 'p1', status: 'disabled' }] },
      },
    })
    expect((await fetchModelReadiness()).hasProvider).toBe(false)
    stub({
      '/api/cli-runtimes': cli(false),
      '/api/llm-providers': { success: true, data: { providers: [] } },
    })
    expect((await fetchModelReadiness()).hasProvider).toBe(false)
  })

  it('兼容旧网关把清单直接放 data 的形状', async () => {
    stub({
      '/api/cli-runtimes': cli(false),
      '/api/llm-providers': { success: true, data: [{ id: 'p1', status: 'active' }] },
    })
    expect((await fetchModelReadiness()).hasProvider).toBe(true)
  })

  it('CLI 可用 → hasCli；Docker 部署照实；任一就绪即可', async () => {
    stub({
      '/api/cli-runtimes': {
        success: true,
        data: {
          deployment: 'docker',
          runtimes: [
            { kind: 'openclaw', available: false },
            { kind: 'claude', available: true },
          ],
        },
      },
      '/api/llm-providers': { success: false },
    })
    const r = await fetchModelReadiness()
    expect(r.hasCli).toBe(true)
    expect(r.hasProvider).toBe(false)
    expect(r.deployment).toBe('docker')
  })

  it('接口挂了 / 回非 JSON → 一律按「没有」处理，不抛', async () => {
    originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response('<html>502</html>', { status: 502 })) as typeof globalThis.fetch
    const r = await fetchModelReadiness()
    expect(r).toEqual({ hasCli: false, hasProvider: false, deployment: 'native' })
  })
})
