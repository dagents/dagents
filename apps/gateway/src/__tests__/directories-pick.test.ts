/**
 * GET /api/v1/directories/pick（2026-12-29）——「用户取消」与「这台机器上没有选择框
 * 程序」必须分开回包。
 *
 * 此前两者都是 `{ path: null }`：容器里、无显示器的服务器上 osascript / zenity 根本
 * 不在 PATH 上，spawn 直接 ENOENT，界面上点「添加目录」毫无反应。现在 ENOENT 回
 * `{ path: null, unavailable: true }`，控制台据此转「手动输入路径」。
 *
 * spawn 是桩（不出窗口）；选中的路径用真临时目录（/pick 会核对它在磁盘上）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from '../app.js'

const spawnMock = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({
  spawn: spawnMock,
  execFile: vi.fn(),
  exec: vi.fn(),
  spawnSync: vi.fn(),
}))

type FakeChild = EventEmitter & { stdout: PassThrough; stderr: PassThrough }

function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  return child
}

/** 让桩在路由挂好监听之后（微任务）再按剧本收场。 */
function script(run: (child: FakeChild) => void): void {
  spawnMock.mockImplementation(() => {
    const child = fakeChild()
    queueMicrotask(() => run(child))
    return child
  })
}

const get = async (): Promise<{ status: number; body: Record<string, any> }> => {
  const res = await app.request('/api/v1/directories/pick')
  return { status: res.status, body: (await res.json()) as Record<string, any> }
}

let tmp!: string

beforeEach(async () => {
  spawnMock.mockReset()
  tmp = await mkdtemp(join(tmpdir(), 'dagents-pick-'))
})

afterEach(async () => {
  await rm(tmp, { recursive: true, force: true })
})

describe('GET /api/v1/directories/pick', () => {
  it('选择框程序不在（spawn ENOENT）→ unavailable: true，与取消分开', async () => {
    script((child) =>
      child.emit('error', Object.assign(new Error('spawn zenity ENOENT'), { code: 'ENOENT' })),
    )
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.data).toEqual({ path: null, unavailable: true })
  })

  it('用户取消（退出码非 0）→ { path: null }，不带 unavailable', async () => {
    script((child) => {
      child.stderr.write('User canceled.')
      child.emit('close', 1)
    })
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.data).toEqual({ path: null })
  })

  it('选了目录 → 路径原样返回（磁盘上真有的目录）', async () => {
    script((child) => {
      child.stdout.write(`${tmp}\n`)
      child.emit('close', 0)
    })
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.data).toEqual({ path: tmp })
    expect(spawnMock).toHaveBeenCalledTimes(1)
  })

  it('error 之后又来一次 close：只按第一次收场（unavailable 不被改成取消）', async () => {
    script((child) => {
      child.emit('error', new Error('ENOENT'))
      child.emit('close', 1)
    })
    const { body } = await get()
    expect(body.data).toEqual({ path: null, unavailable: true })
  })

  it('选择框回了磁盘上不存在的路径 → 500（不让假路径进登记表）', async () => {
    script((child) => {
      child.stdout.write(`${tmp}/nope\n`)
      child.emit('close', 0)
    })
    const { status } = await get()
    expect(status).toBe(500)
  })
})
