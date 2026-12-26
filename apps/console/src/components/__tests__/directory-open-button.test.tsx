/**
 * DirectoryOpenButton —— 「打开目录」菜单按钮（2026-12-26）。
 *
 * 钉住：没有可用打开器就不渲染；菜单项按网关所在机器的平台叫名字；选中 → POST
 * 对应打开器（目录只传 id）；失败原因 toast 出来；表格行里的小图标钮带目录名的
 * 无障碍名称；「显示这个文件」不出菜单、点了直接走文件管理器。
 * fetch 按 URL 打桩并记录调用；toast 打桩捕获。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { resetDirectoryOpenersCacheForTests } from '@/lib/directories'

const toastSpy = vi.hoisted(() => ({
  show: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}))
vi.mock('@/components/toast', () => ({ useToast: () => toastSpy }))

import { DirectoryOpenButton } from '@/components/directory-open-button'

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const VSCODE = { id: 'vscode', kind: 'ide', label: 'Visual Studio Code' }
const TRAE = { id: 'trae', kind: 'ide', label: 'Trae' }
const FILES = { id: 'files', kind: 'files', label: 'Files' }

let originalFetch: typeof globalThis.fetch
let calls: Array<{ url: string; method: string; body: any }>
let openersReply: Response
let openReply: Response

beforeEach(() => {
  resetDirectoryOpenersCacheForTests()
  originalFetch = globalThis.fetch
  calls = []
  for (const fn of Object.values(toastSpy)) fn.mockReset()
  openersReply = json(200, {
    success: true,
    data: { deployment: 'native', platform: 'darwin', openers: [VSCODE, TRAE, FILES] },
  })
  openReply = json(200, { success: true, data: { opened: true } })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : null,
    })
    if (url === '/api/directories/openers') return openersReply
    if (/^\/api\/directories\/[^/]+\/open$/.test(url)) return openReply
    return json(404, { success: false, error: 'not stubbed' })
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('DirectoryOpenButton', () => {
  it('没有可用的打开器（Docker / 无桌面）或读不到清单：整个按钮不渲染', async () => {
    openersReply = json(200, {
      success: true,
      data: { deployment: 'docker', platform: 'linux', openers: [] },
    })
    const empty = render(<DirectoryOpenButton directoryId="d1" />)
    await vi.waitFor(() => expect(openersCalls()).toHaveLength(1))
    expect(empty.container.querySelector('[data-testid="dir-open-trigger"]')).toBeNull()

    resetDirectoryOpenersCacheForTests()
    openersReply = json(404, { success: false, error: 'not found' })
    const failed = render(<DirectoryOpenButton directoryId="d1" />)
    await vi.waitFor(() => expect(openersCalls()).toHaveLength(2))
    expect(failed.container.querySelector('[data-testid="dir-open-trigger"]')).toBeNull()
  })

  it('点开菜单：IDE 在前（「用 X 打开」）、文件管理器按平台叫名字；选中 → POST 对应打开器', async () => {
    const user = userEvent.setup()
    render(<DirectoryOpenButton directoryId="d1" />)
    const trigger = await screen.findByTestId('dir-open-trigger')
    expect(trigger).toHaveTextContent('打开目录')
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(screen.queryByTestId('dir-open-menu')).toBeNull()

    await user.click(trigger)
    const menu = screen.getByTestId('dir-open-menu')
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['用 Visual Studio Code 打开', '用 Trae 打开', '在访达中打开'])
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    // 菜单挂上就被定位过，且值是合法的长度——不带单位的赋值会被静默丢弃，
    // portal 到 body 的菜单没有定位就落在视口外点不到（真机上抓到过）
    expect(menu.style.left).not.toBe('')
    expect(menu.style.top).not.toBe('')
    // 目录只传 id，路径不经过浏览器
    await user.click(within(menu).getByRole('menuitem', { name: '用 Trae 打开' }))
    await vi.waitFor(() => expect(screen.queryByTestId('dir-open-menu')).toBeNull())
    expect(calls.find((c) => c.url === '/api/directories/d1/open')).toEqual({
      url: '/api/directories/d1/open',
      method: 'POST',
      body: { opener: 'trae' },
    })
  })

  it('Esc 与点外面都关菜单（关了不发请求）', async () => {
    const user = userEvent.setup()
    render(
      <div>
        <DirectoryOpenButton directoryId="d1" />
        <button type="button">别处</button>
      </div>,
    )
    await user.click(await screen.findByTestId('dir-open-trigger'))
    await user.keyboard('{Escape}')
    expect(screen.queryByTestId('dir-open-menu')).toBeNull()
    await user.click(screen.getByTestId('dir-open-trigger'))
    await user.click(screen.getByRole('button', { name: '别处' }))
    expect(screen.queryByTestId('dir-open-menu')).toBeNull()
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  it('文件管理器的名字跟着网关所在机器的平台走（Windows → 资源管理器）', async () => {
    const user = userEvent.setup()
    openersReply = json(200, {
      success: true,
      data: { deployment: 'native', platform: 'win32', openers: [FILES] },
    })
    render(<DirectoryOpenButton directoryId="d1" />)
    await user.click(await screen.findByTestId('dir-open-trigger'))
    expect(within(screen.getByTestId('dir-open-menu')).getAllByRole('menuitem')).toHaveLength(1)
    expect(screen.getByRole('menuitem')).toHaveTextContent('在资源管理器中打开')
  })

  it('打开失败：网关给的原因原样 toast（目录已不在磁盘上）', async () => {
    const user = userEvent.setup()
    openReply = json(410, {
      success: false,
      error: 'directory missing',
      code: 'directory_missing',
      detail: '目录已不在磁盘上：/tmp/gone',
    })
    render(<DirectoryOpenButton directoryId="d1" />)
    await user.click(await screen.findByTestId('dir-open-trigger'))
    await user.click(screen.getByRole('menuitem', { name: '在访达中打开' }))
    await vi.waitFor(() => expect(toastSpy.error).toHaveBeenCalled())
    expect(toastSpy.error).toHaveBeenCalledWith('目录已不在磁盘上：/tmp/gone', 6000)
  })

  it('表格行里的小图标钮：无障碍名称带目录名；菜单照常', async () => {
    const user = userEvent.setup()
    render(
      <div className="tk-actions">
        <DirectoryOpenButton variant="icon" directoryId="d1" name="Alpha 项目" />
      </div>,
    )
    const trigger = await screen.findByTestId('dir-open-trigger')
    expect(trigger.getAttribute('aria-label')).toBe('打开目录「Alpha 项目」')
    expect(trigger.className).toContain('mini-btn')
    await user.click(trigger)
    expect(screen.getByTestId('dir-open-menu')).toBeInTheDocument()
  })

  it('「显示这个文件」：不出菜单，点了直接走文件管理器并带上相对路径', async () => {
    const user = userEvent.setup()
    render(<DirectoryOpenButton variant="icon" directoryId="d1" reveal="docs/a.md" />)
    const trigger = await screen.findByTestId('dir-open-trigger')
    expect(trigger.getAttribute('aria-label')).toBe('显示这个文件')
    expect(trigger.getAttribute('aria-haspopup')).toBeNull()
    await user.click(trigger)
    expect(screen.queryByTestId('dir-open-menu')).toBeNull()
    expect(calls.find((c) => c.url === '/api/directories/d1/open')?.body).toEqual({
      opener: 'files',
      reveal: 'docs/a.md',
    })
  })
})

/** 打开器清单的请求（其余是 open 的 POST）。 */
function openersCalls(): Array<{ url: string }> {
  return calls.filter((c) => c.url === '/api/directories/openers')
}
