/**
 * DirectoriesTab（设置页「项目目录」tab）单测。
 *
 * 钉住的是从 Chat 会话树回迁时必须保持的行为契约：
 *   §1 列表来自 GET /api/directories；零目录时给出空态引导
 *   §2 添加：/api/directories/pick → 拿到路径才 POST；用户取消（path=null）不发 POST；
 *      网关说没有选择框程序（unavailable，2026-12-29）→ 同一个按钮转手动输入弹窗并解释
 *   §3 改名：行内输入，Enter → PATCH { name }；Esc 取消不发请求；失焦即确认
 *   §4 删除必须二次确认：先出 alertdialog（初始焦点在「取消」）、此前零 DELETE；
 *      「取消」不发请求；「确认删除」才发 DELETE 并移除该行
 *   §5 手动输入路径（2026-12-26）：本机部署下是次入口——相对路径 / 已登记的
 *      路径当场拦下不发 POST，绝对路径 POST 后新行出现；网关跑在 Docker 里
 *      （/api/cli-runtimes 的 deployment = docker）时没有系统选择框，「添加目录」
 *      直接走这条路，说明文字换成容器内路径
 *   §6 一键打开（2026-12-26）：每行一个「打开目录」小图标钮（无障碍名称带目录名），
 *      点开是「用 X 打开 / 在文件管理器中打开」；网关在 Docker 里（没有可用的
 *      打开器）整个按钮不出现
 *
 * fetch 经 `globalThis.fetch` 桩掉，套件无需网关（与 settings.test.tsx 同款）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within, fireEvent, waitFor, cleanup, act } from '@testing-library/react'
import { DirectoriesTab } from '@/components/directories-tab'
import { ToastProvider } from '@/components/toast'
import { resetDirectoryOpenersCacheForTests } from '@/lib/directories'
import userEvent from '@testing-library/user-event'

interface DirDTO {
  id: string
  path: string
  name: string
  settings: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

const DIRS: DirDTO[] = [
  {
    id: 'dir-alpha',
    path: '/Users/dev/alpha',
    name: 'Alpha 项目',
    settings: {},
    createdAt: '2026-11-01T08:00:00Z',
    updatedAt: '2026-11-01T08:00:00Z',
  },
  {
    id: 'dir-beta',
    path: '/Users/dev/beta',
    name: 'Beta 项目',
    settings: {},
    createdAt: '2026-11-02T08:00:00Z',
    updatedAt: '2026-11-02T08:00:00Z',
  },
]

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface Call {
  method: string
  path: string
  body: unknown
}

let originalFetch: typeof globalThis.fetch
const calls: Call[] = []
/** /api/directories/pick 的返回路径；null = 用户在系统选择框里取消。 */
let pickedPath: string | null = '/Users/dev/gamma'
/** 网关所在机器没有选择框程序（容器 / 无显示器）：/pick 回 unavailable: true。 */
let pickUnavailable = false
let listPayload: DirDTO[] = DIRS
/** 网关的部署形态（/api/cli-runtimes 的 deployment 字段）。 */
let deployment: 'native' | 'docker' = 'native'
/** 网关探测到的打开器清单；null = 清单读不到（整个按钮不渲染）。 */
let openersPayload: unknown = null

beforeEach(() => {
  calls.length = 0
  pickedPath = '/Users/dev/gamma'
  pickUnavailable = false
  listPayload = DIRS
  deployment = 'native'
  openersPayload = null
  resetDirectoryOpenersCacheForTests()
  originalFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.toString(), 'http://localhost')
    const method = init?.method ?? 'GET'
    const path = url.pathname
    calls.push({ method, path, body: init?.body ? JSON.parse(init.body.toString()) : null })

    if (path === '/api/directories' && method === 'GET') {
      return jsonResponse({ success: true, data: { items: listPayload } })
    }
    if (path === '/api/directories/openers' && method === 'GET') {
      return openersPayload === null
        ? jsonResponse({ success: false, error: 'not found' }, 404)
        : jsonResponse({ success: true, data: openersPayload })
    }
    if (/^\/api\/directories\/[^/]+\/open$/.test(path) && method === 'POST') {
      return jsonResponse({ success: true, data: { opened: true, opener: 'vscode' } })
    }
    if (path === '/api/directories/pick' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: pickUnavailable ? { path: null, unavailable: true } : { path: pickedPath },
      })
    }
    if (path === '/api/cli-runtimes' && method === 'GET') {
      return jsonResponse({
        success: true,
        data: { deployment, runtimes: [{ kind: 'claude', available: false, path: null }] },
      })
    }
    if (path === '/api/directories' && method === 'POST') {
      const body = init?.body ? (JSON.parse(init.body.toString()) as { path: string }) : null
      const created: DirDTO = {
        id: 'dir-gamma',
        path: body?.path ?? '',
        name: 'gamma',
        settings: {},
        createdAt: '2026-11-03T08:00:00Z',
        updatedAt: '2026-11-03T08:00:00Z',
      }
      return jsonResponse({ success: true, data: { directory: created } })
    }
    const one = path.match(/^\/api\/directories\/([^/]+)$/)
    if (one && one[1] && method === 'PATCH') {
      const body = init?.body ? (JSON.parse(init.body.toString()) as { name?: string }) : null
      const base = DIRS.find((d) => d.id === one[1])
      return jsonResponse({
        success: true,
        data: { directory: { ...base, id: one[1], name: body?.name ?? base?.name } },
      })
    }
    if (one && one[1] && method === 'DELETE') {
      return jsonResponse({ success: true, data: { deleted: true, id: one[1] } })
    }
    return jsonResponse({ success: false, error: 'not found' }, 404)
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

async function renderTab(): Promise<void> {
  render(
    <ToastProvider>
      <DirectoriesTab />
    </ToastProvider>,
  )
}

const deleteCalls = () => calls.filter((c) => c.method === 'DELETE')
const patchCalls = () => calls.filter((c) => c.method === 'PATCH')

describe('DirectoriesTab — §1 列表', () => {
  it('lists directories from GET /api/directories', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    expect(screen.getByText('Beta 项目')).toBeInTheDocument()
    expect(screen.getByText('/Users/dev/alpha')).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'GET' && c.path === '/api/directories')).toBe(true)
  })

  it('shows the empty-state guidance when there are no directories', async () => {
    listPayload = []
    await renderTab()
    expect(
      await screen.findByText('还没有项目目录。点击右上角「+ 添加目录」选择一个本地文件夹。'),
    ).toBeInTheDocument()
  })
})

describe('DirectoriesTab — §2 添加', () => {
  it('picks a path then POSTs it and the new row appears', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '+ 添加目录' }))
    expect(await screen.findByText('gamma')).toBeInTheDocument()
    const post = calls.find((c) => c.method === 'POST')
    expect(post?.path).toBe('/api/directories')
    expect(post?.body).toEqual({ path: '/Users/dev/gamma' })
  })

  it('does not POST when the user cancels the OS picker (path = null)', async () => {
    pickedPath = null
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '+ 添加目录' }))
    await waitFor(() => {
      expect(calls.some((c) => c.path === '/api/directories/pick')).toBe(true)
    })
    // 桩立即返回 null —— 再等一轮让按钮的 adding 态落回
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '+ 添加目录' })).not.toBeDisabled()
    })
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('这台机器没有选择框程序（unavailable）→ 「添加目录」转手动输入弹窗并解释；填路径后登记', async () => {
    pickUnavailable = true
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '+ 添加目录' }))
    const modal = await screen.findByTestId('dir-manual-modal')
    expect(
      within(modal).getByText('这台机器上没有可用的文件夹选择框，直接填路径登记。'),
    ).toBeInTheDocument()
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
    fireEvent.change(screen.getByTestId('dir-manual-input'), {
      target: { value: '/Users/dev/gamma' },
    })
    fireEvent.click(screen.getByTestId('dir-manual-submit'))
    expect(await screen.findByText('gamma')).toBeInTheDocument()
    expect(screen.queryByTestId('dir-manual-modal')).not.toBeInTheDocument()
  })
})

describe('DirectoriesTab — §3 改名', () => {
  it('Enter commits the rename via PATCH { name } and the row updates', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重命名目录「Alpha 项目」' }))
    const input = await screen.findByLabelText('目录名称')
    expect(input).toHaveValue('Alpha 项目')
    fireEvent.change(input, { target: { value: 'Alpha 改名' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('Alpha 改名')).toBeInTheDocument()
    expect(screen.queryByText('Alpha 项目')).not.toBeInTheDocument()
    expect(patchCalls()).toHaveLength(1)
    expect(patchCalls()[0]).toEqual({
      method: 'PATCH',
      path: '/api/directories/dir-alpha',
      body: { name: 'Alpha 改名' },
    })
  })

  it('Escape cancels without a request', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重命名目录「Alpha 项目」' }))
    const input = await screen.findByLabelText('目录名称')
    fireEvent.change(input, { target: { value: '不该落下' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByLabelText('目录名称')).not.toBeInTheDocument()
    })
    expect(screen.getByText('Alpha 项目')).toBeInTheDocument()
    expect(patchCalls()).toHaveLength(0)
  })

  it('blur commits the rename', async () => {
    await renderTab()
    expect(await screen.findByText('Beta 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重命名目录「Beta 项目」' }))
    const input = await screen.findByLabelText('目录名称')
    fireEvent.change(input, { target: { value: 'Beta 改名' } })
    fireEvent.blur(input)
    expect(await screen.findByText('Beta 改名')).toBeInTheDocument()
    expect(patchCalls()).toHaveLength(1)
  })

  it('an unchanged name sends no PATCH', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重命名目录「Alpha 项目」' }))
    const input = await screen.findByLabelText('目录名称')
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => {
      expect(screen.queryByLabelText('目录名称')).not.toBeInTheDocument()
    })
    expect(patchCalls()).toHaveLength(0)
  })
})

describe('DirectoriesTab — §4 删除必须二次确认', () => {
  it('opens a confirm dialog with focus on 取消 and deletes nothing until confirmed', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除目录「Alpha 项目」' }))

    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText('删除目录')).toBeInTheDocument()
    expect(within(dialog).getByText('即将删除目录「Alpha 项目」。')).toBeInTheDocument()
    // 破坏性操作前的安全默认：初始焦点在「取消」
    const cancel = within(dialog).getByRole('button', { name: '取消' })
    expect(cancel).toHaveFocus()
    expect(deleteCalls()).toHaveLength(0)

    // 取消：关弹窗、零 DELETE
    fireEvent.click(cancel)
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
    })
    expect(deleteCalls()).toHaveLength(0)
    expect(screen.getByText('Alpha 项目')).toBeInTheDocument()
  })

  it('确认删除 sends DELETE /api/directories/:id and removes the row', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除目录「Alpha 项目」' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }))

    await waitFor(() => {
      expect(screen.queryByText('Alpha 项目')).not.toBeInTheDocument()
    })
    expect(deleteCalls()).toEqual([
      { method: 'DELETE', path: '/api/directories/dir-alpha', body: null },
    ])
    expect(screen.getByText('Beta 项目')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })
})

describe('DirectoriesTab — §5 手动输入路径', () => {
  it('本机部署：次入口；相对路径当场拦下、不发 POST', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('dir-add-manual'))
    const input = await screen.findByTestId('dir-manual-input')
    fireEvent.change(input, { target: { value: 'relative/project' } })
    fireEvent.click(screen.getByTestId('dir-manual-submit'))
    expect(await screen.findByTestId('dir-manual-error')).toHaveTextContent('请填绝对路径')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('已登记过的路径：提示重复，不发 POST', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('dir-add-manual'))
    const input = await screen.findByTestId('dir-manual-input')
    fireEvent.change(input, { target: { value: '/Users/dev/alpha' } })
    fireEvent.click(screen.getByTestId('dir-manual-submit'))
    expect(await screen.findByTestId('dir-manual-error')).toHaveTextContent('这个目录已经登记过了')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)
  })

  it('绝对路径：POST { path } → 弹窗关闭、新行出现', async () => {
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('dir-add-manual'))
    const input = await screen.findByTestId('dir-manual-input')
    fireEvent.change(input, { target: { value: '  /srv/projects/delta  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await screen.findByText('gamma')).toBeInTheDocument()
    expect(screen.queryByTestId('dir-manual-modal')).toBeNull()
    const post = calls.find((c) => c.method === 'POST')
    expect(post?.body).toEqual({ path: '/srv/projects/delta' })
  })

  it('网关在 Docker 里：没有选择框按钮，「添加目录」直接开手动输入并说明填容器内路径', async () => {
    deployment = 'docker'
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '添加目录' })).toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: '+ 添加目录' })).toBeNull()
    expect(screen.queryByTestId('dir-add-manual')).toBeNull()
    expect(screen.getByText(/系统文件夹选择框在容器里用不了/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '添加目录' }))
    expect(await screen.findByTestId('dir-manual-modal')).toBeInTheDocument()
    expect(screen.getByText(/填容器内的绝对路径/)).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('dir-manual-input'), {
      target: { value: '/projects/alpha' },
    })
    fireEvent.click(screen.getByTestId('dir-manual-submit'))
    expect(await screen.findByText('gamma')).toBeInTheDocument()
    expect(calls.some((c) => c.path === '/api/directories/pick')).toBe(false)
  })
})

describe('DirectoriesTab — §6 一键打开', () => {
  const NATIVE_OPENERS = {
    deployment: 'native',
    platform: 'darwin',
    openers: [
      { id: 'vscode', kind: 'ide', label: 'Visual Studio Code' },
      { id: 'files', kind: 'files', label: 'Finder' },
    ],
  }

  it('每行一个打开钮（无障碍名称带目录名）；选「用 VS Code 打开」→ POST 该目录 id 与打开器', async () => {
    const user = userEvent.setup()
    openersPayload = NATIVE_OPENERS
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    const triggers = await screen.findAllByTestId('dir-open-trigger')
    expect(triggers).toHaveLength(2)
    const alpha = screen.getByRole('button', { name: '打开目录「Alpha 项目」' })
    expect(alpha).toBe(triggers[0])
    await user.click(alpha)
    await user.click(
      within(screen.getByTestId('dir-open-menu')).getByRole('menuitem', {
        name: '用 Visual Studio Code 打开',
      }),
    )
    await waitFor(() => {
      expect(
        calls.filter((c) => c.method === 'POST' && c.path === '/api/directories/dir-alpha/open'),
      ).toEqual([
        { method: 'POST', path: '/api/directories/dir-alpha/open', body: { opener: 'vscode' } },
      ])
    })
  })

  it('网关在 Docker 里（没有可用的打开器）或清单读不到：行里不出打开钮', async () => {
    // 两行各探一次清单；都回来了，却一个按钮都没有
    openersPayload = { deployment: 'docker', platform: 'linux', openers: [] }
    await renderTab()
    expect(await screen.findByText('Alpha 项目')).toBeInTheDocument()
    await waitFor(() => expect(cals()).toHaveLength(2))
    await act(async () => {})
    expect(screen.queryByTestId('dir-open-trigger')).toBeNull()

    cleanup()
    openersPayload = null
    resetDirectoryOpenersCacheForTests()
    await renderTab()
    expect(await screen.findByText('Beta 项目')).toBeInTheDocument()
    await waitFor(() => expect(cals()).toHaveLength(4))
    await act(async () => {})
    expect(screen.queryByTestId('dir-open-trigger')).toBeNull()
  })
})

/** 打开器清单的请求。 */
function cals(): Call[] {
  return calls.filter((c) => c.path === '/api/directories/openers')
}
