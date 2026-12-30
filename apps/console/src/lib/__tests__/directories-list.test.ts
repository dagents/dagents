/**
 * fetchDirectories 的清单读法：网关信封是 `{ data: { items } }`；形状不对当空清单——
 * 首页在 effect 里 `setRunDirectories(dirs)`，undefined 会让整页在下一次渲染时抛错
 * （产品经理走查第 1 轮补测时撞见：桩回成了数组就白屏）。目录拉不到不该拖垮工作流列表。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { fetchDirectories } from '@/lib/directories'

let originalFetch: typeof globalThis.fetch
beforeEach(() => {
  originalFetch = globalThis.fetch
})
afterEach(() => {
  globalThis.fetch = originalFetch
})

function stub(body: unknown, status = 200): void {
  globalThis.fetch = (async () => {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof globalThis.fetch
}

const DIR = { id: 'd1', path: '/tmp/x', name: 'x', settings: {}, createdAt: '', updatedAt: '' }

describe('fetchDirectories', () => {
  it('正常信封 → items', async () => {
    stub({ success: true, data: { items: [DIR] } })
    expect(await fetchDirectories()).toEqual([DIR])
  })

  it('形状不对（data 是数组 / 没有 items / data 为空）→ []，不让首页崩', async () => {
    stub({ success: true, data: [DIR] })
    expect(await fetchDirectories()).toEqual([])
    stub({ success: true, data: {} })
    expect(await fetchDirectories()).toEqual([])
    stub({ success: true, data: null })
    expect(await fetchDirectories()).toEqual([])
    stub({ success: true, data: { items: 'nope' } })
    expect(await fetchDirectories()).toEqual([])
  })

  it('网关报错 → 抛给调用方（调用方自己 catch 成空清单）', async () => {
    stub({ success: false, error: 'db down' }, 500)
    await expect(fetchDirectories()).rejects.toThrow()
  })
})
