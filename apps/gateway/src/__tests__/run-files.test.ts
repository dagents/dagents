/**
 * lib/run-files.ts（2026-12-26「运行期间改动的文件」）——真临时目录，自建自清。
 *
 * 钉住：
 *   - 分类：md / 常见源码与配置文本 / 其余；像密钥的文件（.env、*.pem、id_rsa…）
 *     只算 other（列路径，不给预览）；
 *   - 扫描：只取修改时间落在窗口里的；跳过依赖与构建目录、系统垃圾文件、符号链接；
 *     两个上限各自触发 truncated；结果新 → 旧；
 *   - 运行 → 目录与窗口：四个不可用原因如实区分，窗口两端各放宽 2 秒；
 *   - 读内容：正常、超长截断（多字节边界不留残缺）、二进制不给、非文本类型不给、
 *     窗口外不给、`..` / 不存在 / 符号链接逃逸各自的原因码。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtemp, mkdir, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  RunFileError,
  classifyRunFile,
  readRunFile,
  resolveRunFilesContext,
  scanRunFiles,
} from '../lib/run-files.js'

const MIN = 60_000
let root!: string
let outside!: string
const NOW = Date.now()
const FRESH = NOW - 5 * MIN // 运行期间
const STALE = NOW - 24 * 60 * MIN // 早就有的
/** 运行跑在 [NOW − 10min, NOW − 3min]；接口窗口两端再各放宽 2 秒。 */
const window = { from: NOW - 10 * MIN - 2000, to: NOW - 3 * MIN + 2000 }

async function put(rel: string, content: string, mtime: number): Promise<void> {
  const abs = join(root, rel)
  await mkdir(join(abs, '..'), { recursive: true })
  await writeFile(abs, content)
  await utimes(abs, mtime / 1000, mtime / 1000)
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'dagents-run-files-'))
  outside = await mkdtemp(join(tmpdir(), 'dagents-run-files-outside-'))
  await put('docs/requirements.md', '# 需求\n正文', FRESH)
  await put('src/app.ts', 'export const a = 1\n', FRESH + 1000)
  await put('README.md', '# 早就有的', STALE)
  await put('assets/logo.png', 'not-really-a-png', FRESH)
  await put('.env', 'TOKEN=secret\n', FRESH)
  await put('docs/.DS_Store', 'junk', FRESH)
  await put('node_modules/pkg/index.js', 'module.exports = {}\n', FRESH)
  await put('dist/out.js', 'built\n', FRESH)
  // 测试与工具产物：正在跑的 e2e 几分钟就能写上千个 trace 文件
  await put('test-results/a.trace', 'trace', FRESH)
  await put('playwright-report/index.html', '<html></html>', FRESH)
  await put('.playwright-artifacts-1/traces/recording88.network', 'net', FRESH)
  // Next 的自定义构建目录（e2e 用 .next-e2e）：`.next` 的前缀规则
  await put('.next-e2e/server/app.js', 'built', FRESH)
  await put('.git/HEAD', 'ref: refs/heads/main\n', FRESH)
  // 项目里一个指向外面的符号链接：不跟随、不列出
  await writeFile(join(outside, 'secret.md'), 'outside')
  await symlink(join(outside, 'secret.md'), join(root, 'docs', 'escape.md'))
  await symlink(join(root, 'docs', 'requirements.md'), join(root, 'docs', 'alias.md'))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true }).catch(() => {})
  await rm(outside, { recursive: true, force: true }).catch(() => {})
})

describe('classifyRunFile', () => {
  it('md 是 markdown；常见源码 / 配置 / 点文件是文本；其余是 other', () => {
    expect(classifyRunFile('docs/需求.MD')).toBe('markdown')
    expect(classifyRunFile('a.mdx')).toBe('markdown')
    for (const p of [
      'src/app.ts',
      'x/config.yml',
      'data.csv',
      'Dockerfile',
      '.gitignore',
      'Makefile',
      'notes.log',
    ]) {
      expect(classifyRunFile(p), p).toBe('text')
    }
    expect(classifyRunFile('assets/logo.png')).toBe('other')
    expect(classifyRunFile('bin/app')).toBe('other')
  })

  it('像密钥的文件只算 other：列得出路径，读不了正文', () => {
    for (const p of [
      '.env',
      'config/.env.production',
      'certs/server.pem',
      'id_ed25519',
      '.npmrc',
      'gcp/credentials.json',
    ]) {
      expect(classifyRunFile(p), p).toBe('other')
    }
  })
})

describe('scanRunFiles', () => {
  it('只取修改时间落在窗口里的文件；跳过依赖 / 构建目录、系统垃圾与符号链接；新 → 旧', async () => {
    const { files, truncated } = await scanRunFiles({ root, window })
    expect(truncated).toBe(false)
    expect(files.map((f) => [f.path, f.kind])).toEqual([
      ['src/app.ts', 'text'], // FRESH + 1s，最新
      ['.env', 'other'],
      ['assets/logo.png', 'other'],
      ['docs/requirements.md', 'markdown'],
    ])
    expect(files[0]!.size).toBe('export const a = 1\n'.length)
    // 文件系统的时间戳有小数毫秒：差 1ms 以内算同一刻
    expect(Math.abs(new Date(files[0]!.modifiedAt).getTime() - (FRESH + 1000))).toBeLessThan(5)
  })

  it('结果上限：超过 maxFiles 如实标 truncated；优先留下 markdown 与文本，挤掉的是其余类型', async () => {
    // 窗口内有四个：md / ts / png / .env（后两个是 other）
    const { files, truncated } = await scanRunFiles({ root, window, limits: { maxFiles: 2 } })
    expect(truncated).toBe(true)
    expect(files.map((f) => f.path)).toEqual(['src/app.ts', 'docs/requirements.md'])
    // 没超限：不标、不挑
    const full = await scanRunFiles({ root, window, limits: { maxFiles: 4 } })
    expect(full.truncated).toBe(false)
    expect(full.files).toHaveLength(4)
  })

  it('遍历上限：目录项数到 maxEntries 就停，如实标 truncated', async () => {
    const { truncated } = await scanRunFiles({ root, window, limits: { maxEntries: 5 } })
    expect(truncated).toBe(true)
  })

  it('目录不在磁盘上：空清单，不抛', async () => {
    const { files, truncated } = await scanRunFiles({
      root: join(root, 'nope'),
      window,
    })
    expect(files).toEqual([])
    expect(truncated).toBe(false)
  })
})

describe('resolveRunFilesContext', () => {
  const deps = {
    isTerminal: (s: string) => s !== 'running',
    getDirectoryPath: async (id: string) => (id === 'none' ? null : id),
    stat: (p: string) => stat(p),
  }
  // root 在 beforeAll 里才有值：每次用时再拼
  const mkRun = () => ({
    status: 'completed',
    directoryId: root,
    startedAt: new Date(NOW - 10 * MIN),
    finishedAt: new Date(NOW - 3 * MIN),
  })

  it('已收尾 + 目录在：窗口 = [开始 − 2s, 结束 + 2s]', async () => {
    const ctx = await resolveRunFilesContext(mkRun(), deps)
    expect(ctx).toEqual({
      available: true,
      root,
      window: { from: NOW - 10 * MIN - 2000, to: NOW - 3 * MIN + 2000 },
    })
  })

  it('四个不可用原因如实区分；目录不在磁盘上带登记的路径', async () => {
    expect(await resolveRunFilesContext({ ...mkRun(), status: 'running' }, deps)).toEqual({
      available: false,
      reason: 'not_finished',
    })
    expect(await resolveRunFilesContext({ ...mkRun(), directoryId: null }, deps)).toEqual({
      available: false,
      reason: 'no_directory',
    })
    expect(await resolveRunFilesContext({ ...mkRun(), directoryId: 'none' }, deps)).toEqual({
      available: false,
      reason: 'directory_unregistered',
    })
    const gone = join(root, 'gone')
    expect(await resolveRunFilesContext({ ...mkRun(), directoryId: gone }, deps)).toEqual({
      available: false,
      reason: 'directory_missing',
      detail: gone,
    })
  })
})

describe('readRunFile', () => {
  const read = (relative: string, maxBytes?: number) =>
    readRunFile({ root, relative, window, maxBytes })

  it('读窗口内的 markdown：正文、大小、时间、类型', async () => {
    const file = await read('docs/requirements.md')
    expect(file).toMatchObject({ path: 'docs/requirements.md', kind: 'markdown', truncated: false })
    expect(file.text).toBe('# 需求\n正文')
    expect(file.size).toBe(Buffer.byteLength('# 需求\n正文'))
  })

  it('超长截断：只读前 maxBytes 字节，截断点落在多字节字符中间时不留残缺', async () => {
    await put('docs/long.md', '中文'.repeat(100), FRESH + 500)
    const file = await read('docs/long.md', 10)
    expect(file.truncated).toBe(true)
    expect(file.size).toBe(600)
    // 10 字节 = 三个整字（各 3 字节）+ 一个残缺字节；残缺的那个丢掉，不出替换符
    expect(file.text).toBe('中文中')
    expect(file.text).not.toContain('\uFFFD')
  })

  it('窗口外的、不存在的、`..` 的、符号链接逃逸的：各自的原因码，都是 RunFileError', async () => {
    const cases: Array<[string, string]> = [
      ['README.md', 'not_in_window'],
      ['docs/nope.md', 'file_not_found'],
      ['../secret.md', 'invalid_path'],
      ['/etc/passwd', 'invalid_path'],
      ['docs/escape.md', 'path_outside_directory'],
    ]
    for (const [relative, code] of cases) {
      const err = await read(relative).catch((e: unknown) => e)
      expect(err, relative).toBeInstanceOf(RunFileError)
      expect((err as RunFileError).code, relative).toBe(code)
    }
    // 指向目录里面的链接可以读：解析后还在目录里，算它指向的那个文件
    expect((await read('docs/alias.md')).text).toBe('# 需求\n正文')
  })

  it('不给预览的：非文本类型（含像密钥的）、二进制内容', async () => {
    await expect(read('assets/logo.png')).rejects.toMatchObject({ code: 'not_previewable' })
    await expect(read('.env')).rejects.toMatchObject({ code: 'not_previewable' })
    await put('docs/blob.md', `a\0b`, FRESH + 700)
    await expect(read('docs/blob.md')).rejects.toMatchObject({ code: 'binary_file' })
  })
})
