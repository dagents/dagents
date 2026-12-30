/**
 * POST /api/v1/directories/:id/open 与 GET /openers（2026-12-26 一键打开项目目录）
 * ——打真库 dagents_gw_test，自插自清；目录是真临时目录。
 *
 * 钉住安全边界与如实分支：
 *   - GET /openers 不被 GET /:id 当成目录 id（注册顺序）；launch 细节不出网关；
 *   - 目录只按数据库 id 解析：不存在的 id 404、登记过但磁盘上已删 → 410；
 *   - 只收 JSON（跨站简单请求 415）；Docker 里 400；没装的那个打开器 400；
 *   - reveal 只能是目录里面的相对路径：..、绝对路径、符号链接逃逸、不存在的文件；
 *   - 起不来 → 502 带原因。launch 全程是桩（记录命令与参数），不真开窗口。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { directoryOpenDeps, resetOpenersCacheForTests } from '../routes/directories.js'
import type { DetectedOpener, LaunchPlan } from '../lib/directory-openers.js'

const VS: DetectedOpener = {
  id: 'vscode',
  kind: 'ide',
  label: 'Visual Studio Code',
  launch: { via: 'macApp', app: 'Visual Studio Code' },
}
const FILES: DetectedOpener = {
  id: 'files',
  kind: 'files',
  label: 'Files',
  launch: { via: 'files' },
}

const json = async (res: Response): Promise<Record<string, any>> =>
  (await res.json()) as Record<string, any>

const post = async (
  path: string,
  body: unknown,
  contentType = 'application/json',
): Promise<Response> =>
  app.request(path, {
    method: 'POST',
    headers: contentType ? { 'content-type': contentType } : {},
    body: contentType === 'application/json' ? JSON.stringify(body) : String(body),
  })

let tmpRoot!: string
let dirId!: string
let goneId!: string
let launches: LaunchPlan[]

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  tmpRoot = await mkdtemp(join(tmpdir(), 'dagents-open-'))
  await mkdir(join(tmpRoot, 'docs'))
  await writeFile(join(tmpRoot, 'docs', 'a.md'), '# a')
  // 项目里一个指向外面的符号链接
  const outside = await mkdtemp(join(tmpdir(), 'dagents-outside-'))
  await writeFile(join(outside, 'secret.md'), 'secret')
  await symlink(join(outside, 'secret.md'), join(tmpRoot, 'docs', 'escape.md'))
  // 登记过、但磁盘上已经不存在的目录
  const gonePath = join(tmpRoot, 'gone-dir')
  await mkdir(gonePath)
  const rows = await runQuery<{ id: string }>(
    `INSERT INTO directories (id, path, name, settings)
     VALUES ($1::uuid, $2, 'open-test', '{}'::jsonb), ($3::uuid, $4, 'open-test-gone', '{}'::jsonb)
     RETURNING id`,
    [randomUUID(), tmpRoot, randomUUID(), gonePath],
  )
  dirId = rows.records[0]!.id
  goneId = rows.records[1]!.id
  await rm(gonePath, { recursive: true })
})

afterAll(async () => {
  await runQuery(`DELETE FROM directories WHERE id = ANY($1::uuid[])`, [[dirId, goneId]]).catch(
    () => {},
  )
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

beforeEach(() => {
  resetOpenersCacheForTests()
  launches = []
  vi.spyOn(directoryOpenDeps, 'probe').mockResolvedValue([VS, FILES])
  vi.spyOn(directoryOpenDeps, 'planEnv').mockReturnValue({ platform: 'darwin', winExplorer: '' })
  vi.spyOn(directoryOpenDeps, 'launch').mockImplementation(async (plan: LaunchPlan) => {
    launches.push(plan)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.DAGENTS_DEPLOYMENT
})

describe('GET /api/v1/directories/openers', () => {
  it('列出可用的打开器（id / kind / 展示名），launch 细节不出网关；不被 /:id 吃掉', async () => {
    const res = await app.request('/api/v1/directories/openers')
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.data.deployment).toBe('native')
    expect(body.data.platform).toBe(process.platform)
    expect(body.data.openers).toEqual([
      { id: 'vscode', kind: 'ide', label: 'Visual Studio Code' },
      { id: 'files', kind: 'files', label: 'Files' },
    ])
  })

  it('探测结果缓存 30 秒：连续两次只探测一次', async () => {
    await app.request('/api/v1/directories/openers')
    await app.request('/api/v1/directories/openers')
    expect(directoryOpenDeps.probe).toHaveBeenCalledTimes(1)
  })
})

describe('POST /api/v1/directories/:id/open', () => {
  it('用 IDE 打开：命令是数组（open -a），目录取数据库里登记的路径', async () => {
    const res = await post(`/api/v1/directories/${dirId}/open`, { opener: 'vscode' })
    expect(res.status).toBe(200)
    expect((await json(res)).data).toEqual({ opened: true, opener: 'vscode', path: tmpRoot })
    expect(launches).toEqual([
      { cmd: 'open', args: ['-a', 'Visual Studio Code', tmpRoot], waitExit: true },
    ])
  })

  it('在文件管理器里显示目录里的某个文件（相对路径）→ open -R 真实路径', async () => {
    const res = await post(`/api/v1/directories/${dirId}/open`, {
      opener: 'files',
      reveal: 'docs/a.md',
    })
    expect(res.status).toBe(200)
    // tmpdir 在 macOS 上是 /var → /private/var 的符号链接：交给 fs 的是 realpath
    expect(launches).toEqual([
      { cmd: 'open', args: ['-R', join(await realpath(tmpRoot), 'docs', 'a.md')], waitExit: true },
    ])
  })

  it('reveal 只能是目录里面的相对路径', async () => {
    const cases: Array<[string, number, string]> = [
      ['../etc/passwd', 400, 'invalid_path'],
      ['/etc/passwd', 400, 'invalid_path'],
      ['', 400, 'invalid_body'],
      ['docs/nope.md', 404, 'reveal_not_found'],
      ['docs/escape.md', 400, 'path_outside_directory'],
    ]
    for (const [reveal, status, code] of cases) {
      const res = await post(`/api/v1/directories/${dirId}/open`, { opener: 'files', reveal })
      expect(res.status, reveal).toBe(status)
      const body = await json(res)
      expect(body.success, reveal).toBe(false)
      if (code !== 'invalid_body') expect(body.code, reveal).toBe(code)
    }
    expect(launches).toEqual([])
  })

  it('目录只按 id 解析：不存在的 id 404；登记过但磁盘上已删 → 410 并说出路径', async () => {
    expect(
      (await post(`/api/v1/directories/${randomUUID()}/open`, { opener: 'vscode' })).status,
    ).toBe(404)
    const res = await post(`/api/v1/directories/${goneId}/open`, { opener: 'vscode' })
    expect(res.status).toBe(410)
    const body = await json(res)
    expect(body.code).toBe('directory_missing')
    expect(body.detail).toContain('目录已不在磁盘上：')
    expect(launches).toEqual([])
  })

  it('只收 JSON：跨站的简单请求（表单 / text/plain）到不了这里', async () => {
    const form = await post(
      `/api/v1/directories/${dirId}/open`,
      'opener=vscode',
      'application/x-www-form-urlencoded',
    )
    expect(form.status).toBe(415)
    const text = await post(
      `/api/v1/directories/${dirId}/open`,
      '{"opener":"vscode"}',
      'text/plain',
    )
    expect(text.status).toBe(415)
    expect(launches).toEqual([])
  })

  it('Docker 里没有桌面可开 → 400；没装的那个打开器 → 400；畸形 opener id / 坏 JSON → 400', async () => {
    process.env.DAGENTS_DEPLOYMENT = 'docker'
    const docker = await post(`/api/v1/directories/${dirId}/open`, { opener: 'vscode' })
    expect(docker.status).toBe(400)
    expect((await json(docker)).code).toBe('unsupported_in_docker')
    delete process.env.DAGENTS_DEPLOYMENT

    const missing = await post(`/api/v1/directories/${dirId}/open`, { opener: 'zed' })
    expect(missing.status).toBe(400)
    expect((await json(missing)).code).toBe('opener_unavailable')

    const weird = await post(`/api/v1/directories/${dirId}/open`, { opener: 'x; rm -rf /' })
    expect(weird.status).toBe(400)
    const badJson = await post(`/api/v1/directories/${dirId}/open`, 'not json', 'application/json')
    expect(badJson.status).toBe(400)
    expect(launches).toEqual([])
  })

  it('起不来 → 502，原因原样带出去', async () => {
    vi.mocked(directoryOpenDeps.launch).mockRejectedValueOnce(
      new Error('open: Unable to find application'),
    )
    const res = await post(`/api/v1/directories/${dirId}/open`, { opener: 'vscode' })
    expect(res.status).toBe(502)
    const body = await json(res)
    expect(body.code).toBe('open_failed')
    expect(body.detail).toContain('没能打开：open: Unable to find application')
  })
})
