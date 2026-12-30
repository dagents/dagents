import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ComposeResponse } from '@/lib/agent-factory'
import {
  FACTORY_STORAGE_KEY,
  SQUAD_PRESETS,
  libraryEntryToPick,
  type RosterPick,
} from '@/lib/agent-factory-plan'

/**
 * useAgentFactory 单测 —— 钉住纯逻辑覆盖不到的编排：阵容记忆的恢复 / 落盘
 * 时序、名单池加载后的失效成员剔除、compose → 落库 → 直达画布的首跑引导。
 * 网络用 fetch 桩（BFF 路径原样），next/navigation 的 useRouter 打桩捕获跳转。
 */

const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/factory',
}))

import { useAgentFactory } from '../use-agent-factory'

const LIBRARY = {
  divisions: [{ key: 'marketing', label: 'Marketing', color: null, icon: null }],
  entries: [
    {
      id: 'marketing/content-creator',
      division: 'marketing',
      name: 'Content Creator',
      description: '文案',
      emoji: '🎨',
      color: null,
      vibe: null,
      tools: null,
      sizeBytes: 10,
    },
    {
      id: 'marketing/growth-hacker',
      division: 'marketing',
      name: 'Growth Hacker',
      description: '增长',
      emoji: null,
      color: null,
      vibe: null,
      tools: null,
      sizeBytes: 10,
    },
  ],
  roots: [],
}

const COMPOSE = {
  plan: {
    title: '发布方案',
    strategy: '先调研再文案',
    stages: [{ agentKey: 'a1', label: '文案', role: '写作', task: '写发布文案' }],
    reviewGate: null,
    optimizations: [],
  },
  flowData: { nodes: [], edges: [] },
  members: [
    {
      key: 'a1',
      agentId: 'agt-1',
      name: 'Content Creator',
      kind: 'claude',
      emoji: '🎨',
      summary: '',
      origin: 'library',
      libraryId: 'marketing/content-creator',
      enabledBefore: false,
    },
  ],
  unusedAgents: [],
  warnings: [],
  engine: 'test',
  repairRounds: 0,
} as unknown as ComposeResponse

const FLOW_ID = '11111111-2222-4333-8444-555555555555'

/** BFF 桩：按路径返回信封；未预期的路径直接抛（防悄悄打真网络）。 */
function installFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    const envelope = (data: unknown) =>
      new Response(JSON.stringify({ success: true, data }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    if (url === '/api/agent-library') return envelope(LIBRARY)
    if (url === '/api/agents') return envelope({ agents: [], truncated: false })
    if (url === '/api/agent-factory/compose') return envelope(COMPOSE)
    if (url === '/api/workflows') return envelope({ flow: { id: FLOW_ID } })
    throw new Error(`unexpected fetch: ${url}`)
  })
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const saved = (): { task: string; picked: RosterPick[] } | null =>
  JSON.parse(window.localStorage.getItem(FACTORY_STORAGE_KEY) ?? 'null')

describe('useAgentFactory', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
    window.localStorage.clear()
    pushMock.mockReset()
    installFetch()
  })
  afterEach(() => {
    globalThis.fetch = originalFetch
    window.localStorage.clear()
  })

  it('名单池还没加载完就点预设：不丢——暂存并在加载完自动套用（2026-12-31 产品走查第 2 轮 P3-3）', async () => {
    // 名单池的响应先悬着
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const base = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === '/api/agent-library') await gate
      return base(input)
    }) as typeof globalThis.fetch
    const { result } = renderHook(() => useAgentFactory())
    expect(result.current.library).toBeNull()
    const preset = SQUAD_PRESETS[0]!
    act(() => {
      result.current.applyPreset(preset)
    })
    // 点击有回执（不再无声），阵容等名单池
    expect(result.current.note).toContain('加载完会自动套用')
    expect(result.current.picked.size).toBe(0)
    act(() => {
      release()
    })
    await waitFor(() => expect(result.current.library?.entries).toHaveLength(2))
    await waitFor(() => expect(result.current.note).toMatch(/已套用/))
  })

  it('无记忆起步：空任务空阵容不可生成；名单池加载后 library 就位', async () => {
    const { result } = renderHook(() => useAgentFactory())
    expect(result.current.task).toBe('')
    expect(result.current.picked.size).toBe(0)
    expect(result.current.canCompose).toBe(false)
    await waitFor(() => expect(result.current.library?.entries).toHaveLength(2))
    expect(result.current.agentsList).toEqual([])
    expect(result.current.loadError).toBeNull()
  })

  it('挂载后恢复记忆（任务 + 阵容）—— 首帧空态与服务端一致', async () => {
    const pick = libraryEntryToPick(LIBRARY.entries[0])
    window.localStorage.setItem(
      FACTORY_STORAGE_KEY,
      JSON.stringify({ task: '发布策划', picked: [pick] }),
    )
    const { result } = renderHook(() => useAgentFactory())
    await waitFor(() => expect(result.current.task).toBe('发布策划'))
    expect(result.current.pickedList).toEqual([pick])
  })

  it('恢复完成前不回写：有记忆时挂载不会把存储冲成空态', async () => {
    const pick = libraryEntryToPick(LIBRARY.entries[0])
    window.localStorage.setItem(
      FACTORY_STORAGE_KEY,
      JSON.stringify({ task: '发布策划', picked: [pick] }),
    )
    const { result } = renderHook(() => useAgentFactory())
    await waitFor(() => expect(result.current.library).not.toBeNull())
    expect(saved()).toEqual({ task: '发布策划', picked: [pick] })
  })

  it('点选 / 取消点选即时落盘', async () => {
    const { result } = renderHook(() => useAgentFactory())
    await waitFor(() => expect(result.current.library).not.toBeNull())
    const pick = libraryEntryToPick(LIBRARY.entries[0])
    await act(async () => result.current.togglePick(pick))
    expect(result.current.picked.size).toBe(1)
    expect(saved()?.picked).toEqual([pick])
    await act(async () => result.current.togglePick(pick))
    expect(result.current.picked.size).toBe(0)
    expect(saved()?.picked).toEqual([])
  })

  it('记忆里的库成员已不在库中 → 名单池加载后剔除，其余保留', async () => {
    const stale: RosterPick = {
      selKey: 'lib:gone/one',
      kind: 'library',
      id: 'gone/one',
      name: '已下架',
      emoji: null,
    }
    const kept = libraryEntryToPick(LIBRARY.entries[1])
    window.localStorage.setItem(
      FACTORY_STORAGE_KEY,
      JSON.stringify({
        task: 't',
        picked: [
          stale,
          kept,
          { selKey: 'agt:a9', kind: 'agents', id: 'a9', name: '本地 Agent', emoji: null },
        ],
      }),
    )
    const { result } = renderHook(() => useAgentFactory())
    await waitFor(() => expect(result.current.library).not.toBeNull())
    expect([...result.current.picked.keys()]).toEqual([kept.selKey, 'agt:a9'])
    expect(saved()?.picked.map((p) => p.selKey)).toEqual([kept.selKey, 'agt:a9'])
  })

  it('名单池加载失败 → loadError 呈现，不抛未处理异常', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response('nope', { status: 502 }),
    ) as unknown as typeof fetch
    const { result } = renderHook(() => useAgentFactory())
    await waitFor(() => expect(result.current.loadError).toBeTruthy())
    expect(result.current.library).toBeNull()
  })

  it('compose → 落库：走标准 POST /api/workflows，直达画布并带首跑引导 ?created=1', async () => {
    const { result } = renderHook(() => useAgentFactory())
    await waitFor(() => expect(result.current.library).not.toBeNull())
    await act(async () => result.current.setTask('发布策划'))
    await act(async () => result.current.togglePick(libraryEntryToPick(LIBRARY.entries[0])))
    expect(result.current.canCompose).toBe(true)

    await act(async () => {
      await result.current.runCompose('fresh')
    })
    expect(result.current.result?.plan.title).toBe('发布方案')
    expect(result.current.round).toBe(0)
    expect(result.current.error).toBeNull()

    await act(async () => {
      await result.current.createWorkflow()
    })
    expect(pushMock).toHaveBeenCalledTimes(1)
    expect(pushMock).toHaveBeenCalledWith(`/workflows/${FLOW_ID}/canvas?created=1`)
  })

  it('落库失败 → error 呈现且不跳转', async () => {
    const { result } = renderHook(() => useAgentFactory())
    await waitFor(() => expect(result.current.library).not.toBeNull())
    await act(async () => result.current.setTask('发布策划'))
    await act(async () => result.current.togglePick(libraryEntryToPick(LIBRARY.entries[0])))
    await act(async () => {
      await result.current.runCompose('fresh')
    })
    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: false, error: '名称重复' }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        }),
    ) as unknown as typeof fetch
    await act(async () => {
      await result.current.createWorkflow()
    })
    expect(pushMock).not.toHaveBeenCalled()
    expect(result.current.error).toBe('名称重复')
    expect(result.current.creating).toBe(false)
  })
})
