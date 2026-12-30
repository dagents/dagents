import { describe, it, expect, afterEach } from 'vitest'
import { fetchDeployment } from '@/lib/deployment'

/** /api/cli-runtimes 的 deployment 读取：只有明确回了 docker 才算 docker。 */
afterEach(() => {
  delete (globalThis as { fetch?: unknown }).fetch
})

function stubFetch(body: unknown, status = 200): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })) as typeof globalThis.fetch
}

describe('fetchDeployment', () => {
  it('deployment = docker → docker；native / 缺字段 / 旧网关 → native', async () => {
    stubFetch({ success: true, data: { deployment: 'docker', runtimes: [] } })
    expect(await fetchDeployment()).toBe('docker')
    for (const body of [
      { success: true, data: { deployment: 'native', runtimes: [] } },
      { success: true, data: { runtimes: [] } },
      { success: false, data: { deployment: 'docker' } },
    ]) {
      stubFetch(body)
      expect(await fetchDeployment()).toBe('native')
    }
  })

  it('网关不可达 / 非法 JSON → native（探测失败不该让页面卡住）', async () => {
    globalThis.fetch = (async () =>
      new Response('oops', { status: 502 })) as typeof globalThis.fetch
    expect(await fetchDeployment()).toBe('native')
    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch')
    }) as typeof globalThis.fetch
    expect(await fetchDeployment()).toBe('native')
  })
})
