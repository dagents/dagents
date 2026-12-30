/**
 * GET /api/v1/runs/:runId/files 与 /files/content（2026-12-26「运行期间改动的文件」）
 * ——打真库 dagents_gw_test，自插自清；项目目录是真临时目录。
 *
 * 钉住：
 *   - 清单只列修改时间落在运行时间段里的文件，路由没被 GET /:runId 吃掉；
 *   - 前提不满足不是报错：available:false + 四个原因如实区分（目录不在磁盘上带路径）；
 *   - 读内容只能读到窗口内的文本：窗口外 404（不是目录的任意读口）、像密钥的 415、
 *     `..` 400、不存在 404。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'

const MIN = 60_000
const REQ_MD = '# 需求\n\n## 背景\n正文\n'

const RUN_DONE = randomUUID()
const RUN_RUNNING = randomUUID()
const RUN_GONE_DIR = randomUUID()
const RUN_NO_DIR = randomUUID()
const RUN_UNREGISTERED = randomUUID()
const ALL_RUNS = [RUN_DONE, RUN_RUNNING, RUN_GONE_DIR, RUN_NO_DIR, RUN_UNREGISTERED]

let tmpRoot!: string
let dirId!: string
let goneDirId!: string
/** 运行跑在 [start, end]；接口窗口两端各放宽 2 秒。 */
let runStart!: number
let runEnd!: number

const json = async (res: Response): Promise<Record<string, any>> =>
  (await res.json()) as Record<string, any>

const get = async (path: string): Promise<Response> => Promise.resolve(app.request(path))

const filesOf = (runId: string) => get(`/api/v1/runs/${runId}/files`)
const contentOf = (runId: string, path: string) =>
  get(`/api/v1/runs/${runId}/files/content?path=${encodeURIComponent(path)}`)

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  tmpRoot = await mkdtemp(join(tmpdir(), 'dagents-runfiles-'))
  runStart = Date.now() - 10 * MIN
  runEnd = Date.now() - 3 * MIN
  const write = async (rel: string, content: string, mtimeMs: number): Promise<void> => {
    const abs = join(tmpRoot, rel)
    await mkdir(join(abs, '..'), { recursive: true })
    await writeFile(abs, content)
    await utimes(abs, mtimeMs / 1000, mtimeMs / 1000)
  }
  await write('docs/requirements.md', REQ_MD, runStart + MIN)
  await write('.env', 'TOKEN=secret\n', runStart + MIN)
  await write('README.md', '# 早就有的\n', Date.now() - 24 * 60 * MIN)

  const gonePath = join(tmpRoot, 'gone') // 登记过、磁盘上没有
  const rows = await runQuery<{ id: string }>(
    `INSERT INTO directories (id, path, name, settings)
     VALUES ($1::uuid, $2, 'run-files-test', '{}'::jsonb),
            ($3::uuid, $4, 'run-files-test-gone', '{}'::jsonb)
     RETURNING id`,
    [randomUUID(), tmpRoot, randomUUID(), gonePath],
  )
  dirId = rows.records[0]!.id
  goneDirId = rows.records[1]!.id

  const insertRun = (
    id: string,
    status: string,
    directoryId: string | null,
    finished: Date | null,
  ): Promise<unknown> =>
    runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                         finished_at, duration_ms, source, directory_id)
       VALUES ($1::uuid, $1, $2::uuid, $3, '{"input":"x"}'::jsonb, NULL, $4, $5, 420000,
               'canvas', $6::uuid)`,
      [id, randomUUID(), status, new Date(runStart), finished, directoryId],
    )
  await insertRun(RUN_DONE, 'completed', dirId, new Date(runEnd))
  await insertRun(RUN_RUNNING, 'running', dirId, null)
  await insertRun(RUN_GONE_DIR, 'completed', goneDirId, new Date(runEnd))
  await insertRun(RUN_NO_DIR, 'completed', null, new Date(runEnd))
  await insertRun(RUN_UNREGISTERED, 'completed', randomUUID(), new Date(runEnd))
})

afterAll(async () => {
  await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [ALL_RUNS]).catch(() => {})
  await runQuery(`DELETE FROM directories WHERE id = ANY($1::uuid[])`, [[dirId, goneDirId]]).catch(
    () => {},
  )
  await rm(tmpRoot, { recursive: true, force: true }).catch(() => {})
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('GET /api/v1/runs/:runId/files', () => {
  it('列出运行期间改动的文件（新 → 旧、带类型与时间）；没被 GET /:runId 当成 runId 吃掉', async () => {
    const res = await filesOf(RUN_DONE)
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.success).toBe(true)
    expect(body.data.available).toBe(true)
    expect(body.data.runId).toBe(RUN_DONE)
    expect(body.data.truncated).toBe(false)
    // 同一刻改的按路径排
    expect(body.data.files.map((f: { path: string; kind: string }) => [f.path, f.kind])).toEqual([
      ['.env', 'other'],
      ['docs/requirements.md', 'markdown'],
    ])
    const req = body.data.files[1]
    expect(req.size).toBe(Buffer.byteLength(REQ_MD))
    expect(Math.abs(new Date(req.modifiedAt).getTime() - (runStart + MIN))).toBeLessThan(5)
    // 窗口 = 起止各放宽 2 秒
    expect(new Date(body.data.window.from).getTime()).toBe(runStart - 2000)
    expect(new Date(body.data.window.to).getTime()).toBe(runEnd + 2000)
  })

  it('前提不满足如实说原因：在跑 / 没登记目录 / 登记已注销 / 目录不在磁盘上（带路径）', async () => {
    const running = (await json(await filesOf(RUN_RUNNING))).data
    expect(running).toMatchObject({ available: false, reason: 'not_finished' })
    const noDir = (await json(await filesOf(RUN_NO_DIR))).data
    expect(noDir).toEqual({ runId: RUN_NO_DIR, available: false, reason: 'no_directory' })
    const unregistered = (await json(await filesOf(RUN_UNREGISTERED))).data
    expect(unregistered.available).toBe(false)
    expect(unregistered.reason).toBe('directory_unregistered')
    const gone = (await json(await filesOf(RUN_GONE_DIR))).data
    expect(gone).toEqual({
      runId: RUN_GONE_DIR,
      available: false,
      reason: 'directory_missing',
      detail: join(tmpRoot, 'gone'),
    })
  })

  it('运行不存在 404；id 不合法 400', async () => {
    expect((await filesOf(randomUUID())).status).toBe(404)
    expect((await get('/api/v1/runs/not-a-uuid/files')).status).toBe(400)
  })
})

describe('GET /api/v1/runs/:runId/files/content', () => {
  it('读窗口内的 md：正文、类型、大小、时间', async () => {
    const res = await contentOf(RUN_DONE, 'docs/requirements.md')
    expect(res.status).toBe(200)
    const { data } = await json(res)
    expect(data).toMatchObject({
      runId: RUN_DONE,
      path: 'docs/requirements.md',
      kind: 'markdown',
      truncated: false,
      text: REQ_MD,
    })
    expect(data.size).toBe(Buffer.byteLength(REQ_MD))
  })

  it('窗口外的文件 404：不是项目目录的任意读口', async () => {
    const res = await contentOf(RUN_DONE, 'README.md')
    expect(res.status).toBe(404)
    expect((await json(res)).code).toBe('not_in_window')
  })

  it('像密钥的文件 415；`..` 400；不存在 404；没给 path 400', async () => {
    const env = await contentOf(RUN_DONE, '.env')
    expect(env.status).toBe(415)
    expect((await json(env)).code).toBe('not_previewable')
    expect((await json(await contentOf(RUN_DONE, '../etc/passwd'))).code).toBe('invalid_path')
    expect(
      (await get(`/api/v1/runs/${RUN_DONE}/files/content?path=..%2Fetc%2Fpasswd`)).status,
    ).toBe(400)
    const missing = await contentOf(RUN_DONE, 'docs/nope.md')
    expect(missing.status).toBe(404)
    expect((await json(missing)).code).toBe('file_not_found')
    expect((await get(`/api/v1/runs/${RUN_DONE}/files/content`)).status).toBe(400)
  })

  it('前提不满足的运行：404 带原因（在跑 / 目录不在）', async () => {
    const running = await contentOf(RUN_RUNNING, 'docs/requirements.md')
    expect(running.status).toBe(404)
    expect((await json(running)).code).toBe('not_finished')
    expect((await contentOf(RUN_GONE_DIR, 'docs/requirements.md')).status).toBe(404)
  })
})
