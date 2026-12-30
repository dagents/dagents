/**
 * agent-plaza —— 广场冷加载与脚注（挑刺客户第 2 轮）。
 *
 *   §1 首次扫描期间：计数位置写「正在扫描人格库…」而不是「0 / 0 个人格」，
 *      脚注（完整库 git clone 引导）不出现——此前 2–5 秒的扫描窗口里界面
 *      读起来像「库是空的，去 clone」，用户第一眼以为装坏了。
 *   §2 请求**成功**且 0 条才是真空态（空态卡 + 引导）。
 *   §3 本库已满（≥ 完整库规模）不再教人 git clone；不满时才给引导。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { I18nProvider } from '@/i18n'
import type { AgentLibraryCatalog } from '@/lib/agent-library'

const { fetchAgentLibrary, fetchAgentLibraryDrift } = vi.hoisted(() => ({
  fetchAgentLibrary: vi.fn<() => Promise<AgentLibraryCatalog>>(),
  fetchAgentLibraryDrift: vi.fn<() => Promise<[]>>(() => Promise.resolve([])),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/agents',
}))
vi.mock('@/lib/agent-library', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/agent-library')>()
  return { ...actual, fetchAgentLibrary, fetchAgentLibraryDrift }
})

import { AgentPlaza } from '@/components/agent-plaza'

function entry(i: number) {
  return {
    id: `eng/p${i}`,
    division: 'eng',
    name: `人格 ${i}`,
    description: '',
    emoji: null,
    color: null,
    vibe: null,
    tools: null,
    sizeBytes: 100,
    source: 'builtin' as const,
  }
}

function catalog(n: number): AgentLibraryCatalog {
  return {
    divisions: [{ key: 'eng', label: 'Engineering', color: null, icon: null }],
    entries: Array.from({ length: n }, (_, i) => entry(i)),
    roots: [{ source: 'builtin', dir: '/x/builtin-library', rank: 900 }],
  }
}

function renderPlaza(): ReactElement {
  return (
    <I18nProvider>
      <AgentPlaza />
    </I18nProvider>
  )
}

describe('AgentPlaza 冷加载', () => {
  beforeEach(() => {
    fetchAgentLibrary.mockReset()
    fetchAgentLibraryDrift.mockClear()
  })

  it('§1 扫描中：计数写扫描中、不出完整库引导', async () => {
    let resolve!: (c: AgentLibraryCatalog) => void
    fetchAgentLibrary.mockImplementation(
      () => new Promise<AgentLibraryCatalog>((r) => (resolve = r)),
    )
    render(renderPlaza())
    expect(screen.getByTestId('alib-count').textContent).toBe('正在扫描人格库…')
    expect(screen.queryByText(/想要完整库/)).toBeNull()
    expect(screen.queryByText(/0 \/ 0/)).toBeNull()
    // 骨架在，真空态卡不在
    expect(document.querySelectorAll('.atg-skeleton').length).toBeGreaterThan(0)
    expect(screen.queryByText(/库是空的/)).toBeNull()
    resolve(catalog(3))
    await waitFor(() => expect(screen.getByTestId('alib-count').textContent).toBe('3 / 3 个人格'))
  })

  it('§2 成功返回 0 条才是真空态，并给完整库引导', async () => {
    fetchAgentLibrary.mockResolvedValue(catalog(0))
    render(renderPlaza())
    await waitFor(() => expect(screen.getByTestId('alib-count').textContent).toBe('0 / 0 个人格'))
    expect(screen.getByText(/想要完整库/)).toBeTruthy()
  })

  it('§2 请求失败：不渲染空态、不渲染引导（错误态自己说话）', async () => {
    fetchAgentLibrary.mockRejectedValue(new Error('boom'))
    render(renderPlaza())
    await waitFor(() => expect(screen.getByText(/加载人格库失败：boom/)).toBeTruthy())
    expect(screen.queryByText(/想要完整库/)).toBeNull()
    expect(screen.queryByText(/库是空的/)).toBeNull()
  })

  it('§3 本库已满：脚注只剩挂载根，不再教人 clone', async () => {
    fetchAgentLibrary.mockResolvedValue(catalog(282))
    render(renderPlaza())
    await waitFor(() =>
      expect(screen.getByTestId('alib-count').textContent).toBe('282 / 282 个人格'),
    )
    expect(screen.queryByText(/想要完整库/)).toBeNull()
    expect(screen.getByText(/当前挂载：/)).toBeTruthy()
  })

  it('§3 本库不满：保留完整库引导', async () => {
    fetchAgentLibrary.mockResolvedValue(catalog(50))
    render(renderPlaza())
    await waitFor(() => expect(screen.getByText(/想要完整库/)).toBeTruthy())
  })
})
