import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { FirstRunReadiness } from '@/components/first-run-readiness'

/**
 * FirstRunReadiness（首启自检横幅）：两者皆无才出声；网关跑在 Docker 容器里
 * （/api/cli-runtimes 的 deployment = docker，2026-12-26）换一句话——容器里没有
 * 本机 CLI 是常态，缺的是一个 LLM Provider，照本机那套说法会让人以为要往
 * 电脑上装什么。
 */

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

let originalFetch: typeof globalThis.fetch
let deployment: 'native' | 'docker'
let providerCount: number
/** 两路探测（cli-runtimes + llm-providers）各打一次；等它凑齐再判「沉默」。 */
let fetchCalls: number

beforeEach(() => {
  deployment = 'native'
  providerCount = 0
  fetchCalls = 0
  window.localStorage.removeItem('dagents.readiness.dismissed.v1')
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost')
    fetchCalls += 1
    if (url.pathname === '/api/cli-runtimes') {
      return jsonResponse({
        success: true,
        data: {
          deployment,
          runtimes: [{ kind: 'claude', available: false, path: null }],
        },
      })
    }
    if (url.pathname === '/api/llm-providers') {
      return jsonResponse({
        success: true,
        data: Array.from({ length: providerCount }, (_, i) => ({ id: `p${i}`, name: `p${i}` })),
      })
    }
    return jsonResponse({ success: false, error: 'not found' })
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('FirstRunReadiness', () => {
  it('本机：没有 CLI 也没有 Provider → 黄条说两者都缺；「去设置」落 CLI 运行时页（行内有安装命令）', async () => {
    render(<FirstRunReadiness />)
    expect(
      await screen.findByText(/未检测到任何 CLI 运行时，也未配置 LLM Provider/),
    ).toBeInTheDocument()
    // 产品经理走查第 3 轮 P3-5：此前落缺省的 Provider tab，想装 CLI 还要再找一下
    expect(screen.getByRole('link', { name: '去设置' })).toHaveAttribute(
      'href',
      '/settings?tab=runtimes',
    )
  })

  it('Docker：同一条件下换一句——缺的是 Provider，并指向 README 的 Docker 一节', async () => {
    deployment = 'docker'
    render(<FirstRunReadiness />)
    const banner = await screen.findByRole('status')
    expect(banner).toHaveTextContent('Dagents 正运行在 Docker 容器里')
    expect(banner).toHaveTextContent('添加一个 LLM Provider 就能开始')
    expect(banner).not.toHaveTextContent('未检测到任何 CLI 运行时')
    expect(screen.getByRole('link', { name: '去设置' })).toHaveAttribute(
      'href',
      '/settings?tab=keys',
    )
  })

  it('Docker 里配了 Provider → 沉默（容器里没有 CLI 不是问题）', async () => {
    deployment = 'docker'
    providerCount = 1
    render(<FirstRunReadiness />)
    // 两路探测都返回后才定稿：等一拍仍没有横幅即为「沉默」
    await waitFor(() => expect(fetchCalls).toBeGreaterThanOrEqual(2))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('点过「不再提示」→ 不再出声（与部署形态无关）', async () => {
    window.localStorage.setItem('dagents.readiness.dismissed.v1', '1')
    render(<FirstRunReadiness />)
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByRole('status')).toBeNull()
  })
})
