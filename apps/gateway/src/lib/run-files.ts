/**
 * run-files.ts —— 「运行期间改动的文件」（2026-12-26，产品走查：三步开发链这类
 * 流程把正文写进了项目目录的 md 文件，节点产出只是一段摘要，界面上读不到）。
 *
 * 引擎不记文件改动（claude / openclaw 两种 CLI 的工具事件都被环形缓冲截断，不可靠），
 * 这里用**修改时间落在运行时间段内**推断：窗口 = [started_at − 2s, finished_at + 2s]。
 * 代价如实写在界面上：同一段时间里你自己改的文件也会列进来，被删掉的看不到。
 *
 * 有界：跳过依赖 / 构建 / 测试产物目录，扫描上限 6 万项、结果上限 200 条。命中超过上限时
 * 按「markdown → 文本 → 其余」挑——被挤掉的是图片与二进制，不是 Agent 写的文档；
 * 超限如实标 truncated。
 * 不跟随、不列出符号链接（目录项类型不是普通文件就跳过）。
 *
 * 两条边界：
 *   - 目录只按数据库 id 解析（与「打开目录」同一个信任模型：HTTP 不传裸路径）；
 *   - 读内容时相对路径经 lib/safe-path.ts 必须落在目录里，且**修改时间必须在窗口内**
 *     ——这个接口只能读到「这次运行动过的文件」，不是目录的任意读口。像密钥的文件
 *     （.env、*.pem 之类）只列路径，不给预览。
 */
import { open, readFile, readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { resolveInsideDirectory } from './safe-path.js'

export type RunFileKind = 'markdown' | 'text' | 'other'

export interface RunFile {
  /** 相对项目目录的路径，`/` 分隔。 */
  path: string
  kind: RunFileKind
  /** 字节。 */
  size: number
  /** ISO 时间。 */
  modifiedAt: string
}

export interface RunWindow {
  /** 毫秒时间戳，含端点。 */
  from: number
  to: number
}

export interface ScanLimits {
  /** 遍历过的目录项上限（文件 + 目录），到了就停并标 truncated。 */
  maxEntries: number
  /** 结果条数上限，到了就停并标 truncated。 */
  maxFiles: number
}

export const RUN_FILE_LIMITS: ScanLimits = { maxEntries: 60_000, maxFiles: 200 }
/** 预览正文的上限（字节）；超了只读前面这么多并标 truncated。 */
export const RUN_FILE_CONTENT_MAX_BYTES = 256 * 1024
/** 窗口两端各放宽的量：文件系统时间戳精度与时钟抖动的余量。 */
const WINDOW_SLACK_MS = 2000
const MAX_DEPTH = 32

/**
 * 依赖、构建与测试产物的目录：文件多、与这次运行的产出无关。实测一个正在跑 e2e 的
 * 仓库：Playwright 的 trace 分块几分钟就写上千个文件，不跳过就把 200 条上限占满。
 */
const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.next',
  '.turbo',
  '.cache',
  '.parcel-cache',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  'coverage',
  '.gradle',
  '.idea',
  'test-results',
  'playwright-report',
  '.nyc_output',
])
/** 带后缀的产物目录：Playwright 的 trace 分块、Next 的自定义构建目录（.next-e2e 之类）。 */
const SKIP_DIR_PREFIXES = ['.playwright-artifacts', '.next']
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db'])

const MARKDOWN_EXT = new Set(['.md', '.mdx', '.markdown'])
const TEXT_EXT = new Set([
  '.txt',
  '.text',
  '.json',
  '.jsonc',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.csv',
  '.tsv',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.php',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.ps1',
  '.sql',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.vue',
  '.svelte',
  '.astro',
  '.xml',
  '.svg',
  '.proto',
  '.graphql',
  '.gql',
  '.lua',
  '.dart',
  '.ex',
  '.exs',
  '.erl',
  '.clj',
  '.hs',
  '.ml',
  '.scala',
  '.log',
  '.rst',
])
const TEXT_NAMES = new Set([
  'makefile',
  'dockerfile',
  'license',
  'readme',
  'changelog',
  'justfile',
  'procfile',
  'rakefile',
  'gemfile',
  'cmakelists.txt',
])
/** 像密钥的文件：路径照列（看得出这次运行动过它），正文不给预览。 */
const SECRETISH_RE =
  /(^|\/)\.env($|\.)|(^|\/)\.(npmrc|pypirc|netrc|htpasswd)$|\.(pem|key|p12|pfx|keystore|jks)$|(^|\/)id_(rsa|ecdsa|ed25519)(\.pub)?$|(^|\/)credentials(\.json)?$/i

/** 按路径（相对项目目录）分三类：给不给预览、怎么渲染由它决定。 */
const isSkippedDir = (name: string): boolean =>
  SKIP_DIRS.has(name) || SKIP_DIR_PREFIXES.some((p) => name.startsWith(p))

const KIND_RANK: Record<RunFileKind, number> = { markdown: 0, text: 1, other: 2 }

export function classifyRunFile(path: string): RunFileKind {
  const lower = path.toLowerCase()
  if (SECRETISH_RE.test(lower)) return 'other'
  const name = lower.slice(lower.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot) : ''
  if (MARKDOWN_EXT.has(ext)) return 'markdown'
  if (TEXT_EXT.has(ext) || TEXT_NAMES.has(name)) return 'text'
  // 没有扩展名的点文件（.gitignore / .prettierrc / .editorconfig）是配置文本
  if (dot === 0 && name.length > 1) return 'text'
  return 'other'
}

/**
 * 扫出修改时间落在窗口内的文件。遍历顺序确定（目录项按名字排），同样的目录每次
 * 停在同一个地方；结果按修改时间新 → 旧，同刻按路径排。命中超过 maxFiles 时先按
 * 「markdown → 文本 → 其余、新 → 旧」挑满上限——文档优先留下。
 */
export async function scanRunFiles(opts: {
  root: string
  window: RunWindow
  limits?: Partial<ScanLimits>
}): Promise<{ files: RunFile[]; truncated: boolean }> {
  const limits: ScanLimits = { ...RUN_FILE_LIMITS, ...opts.limits }
  let matched: RunFile[] = []
  let entries = 0
  let truncated = false
  const stack: Array<{ dir: string; depth: number }> = [{ dir: opts.root, depth: 0 }]

  outer: while (stack.length > 0) {
    const { dir, depth } = stack.pop()!
    let dirents
    try {
      dirents = await readdir(dir, { withFileTypes: true })
    } catch {
      continue // 读不了的目录（权限）跳过，不让一个角落拖垮整张清单
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const d of dirents) {
      if (entries >= limits.maxEntries) {
        truncated = true
        break outer
      }
      entries++
      const full = join(dir, d.name)
      if (d.isDirectory()) {
        if (!isSkippedDir(d.name) && depth < MAX_DEPTH) stack.push({ dir: full, depth: depth + 1 })
        continue
      }
      // 符号链接的目录项类型既不是文件也不是目录 → 不跟随、不列出
      if (!d.isFile() || SKIP_FILES.has(d.name)) continue
      let st
      try {
        st = await stat(full)
      } catch {
        continue
      }
      const ms = st.mtimeMs
      if (ms < opts.window.from || ms > opts.window.to) continue
      matched.push({
        path: relative(opts.root, full).split(sep).join('/'),
        kind: classifyRunFile(d.name),
        size: st.size,
        modifiedAt: new Date(ms).toISOString(),
      })
    }
  }
  const newest = (a: RunFile, b: RunFile): number => {
    if (a.modifiedAt !== b.modifiedAt) return a.modifiedAt < b.modifiedAt ? 1 : -1
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  }
  // 超限：先按「markdown → 文本 → 其余、新 → 旧」挑满上限；最后统一按新 → 旧排
  if (matched.length > limits.maxFiles) {
    truncated = true
    matched.sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || newest(a, b))
    matched = matched.slice(0, limits.maxFiles)
  }
  matched.sort(newest)
  return { files: matched, truncated }
}

// ── 运行 → 目录与窗口 ──────────────────────────────────────────────────────

export type RunFilesUnavailableReason =
  | 'not_finished' // 还在跑：过程态对「这次改了什么」没有意义，等收尾再看
  | 'no_directory' // 这次运行没有登记项目目录
  | 'directory_unregistered' // 登记已被删除
  | 'directory_missing' // 登记还在，磁盘上没了

export type RunFilesContext =
  | { available: false; reason: RunFilesUnavailableReason; detail?: string }
  | { available: true; root: string; window: RunWindow }

/**
 * 这次运行扫文件的前提：已收尾 + 登记了目录 + 目录还在磁盘上。依赖全注入。
 * 没有起止时间的旧运行：结束取现在，开始取结束（窗口退化为 4 秒）——
 * 老实说扫不出什么，但不报错。
 */
export async function resolveRunFilesContext(
  run: {
    status: string
    directoryId: string | null
    startedAt: Date | null
    finishedAt: Date | null
  },
  deps: {
    isTerminal(status: string): boolean
    getDirectoryPath(id: string): Promise<string | null>
    stat(path: string): Promise<{ isDirectory(): boolean }>
  },
): Promise<RunFilesContext> {
  if (!deps.isTerminal(run.status)) return { available: false, reason: 'not_finished' }
  if (!run.directoryId) return { available: false, reason: 'no_directory' }
  const path = await deps.getDirectoryPath(run.directoryId)
  if (!path) return { available: false, reason: 'directory_unregistered' }
  try {
    const st = await deps.stat(path)
    if (!st.isDirectory()) return { available: false, reason: 'directory_missing', detail: path }
  } catch {
    return { available: false, reason: 'directory_missing', detail: path }
  }
  const end = run.finishedAt?.getTime() ?? Date.now()
  const start = run.startedAt?.getTime() ?? end
  return {
    available: true,
    root: path,
    window: { from: start - WINDOW_SLACK_MS, to: end + WINDOW_SLACK_MS },
  }
}

// ── 读一个文件的内容 ───────────────────────────────────────────────────────

export type RunFileErrorCode =
  | 'invalid_path'
  | 'file_not_found'
  | 'path_outside_directory'
  | 'not_in_window'
  | 'not_previewable'
  | 'binary_file'

export class RunFileError extends Error {
  constructor(
    readonly code: RunFileErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'RunFileError'
  }
}

export interface RunFileContent {
  path: string
  kind: RunFileKind
  size: number
  modifiedAt: string
  /** 正文超过上限被截断了。 */
  truncated: boolean
  text: string
}

/** 读窗口内的一个文件，最多 maxBytes 字节的 UTF-8 正文。失败一律抛 RunFileError。 */
export async function readRunFile(opts: {
  root: string
  relative: string
  window: RunWindow
  maxBytes?: number
}): Promise<RunFileContent> {
  const maxBytes = opts.maxBytes ?? RUN_FILE_CONTENT_MAX_BYTES
  const rel = opts.relative
  let abs: string
  try {
    abs = (await resolveInsideDirectory(opts.root, rel)).absolute
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'not_found') throw new RunFileError('file_not_found', `文件不在磁盘上：${rel}`)
    if (code === 'outside')
      throw new RunFileError('path_outside_directory', `路径不在项目目录里：${rel}`)
    throw new RunFileError('invalid_path', `路径不合法：${rel}`)
  }
  const kind = classifyRunFile(rel)
  if (kind === 'other') throw new RunFileError('not_previewable', `这类文件不提供预览：${rel}`)
  let st
  try {
    st = await stat(abs)
  } catch {
    throw new RunFileError('file_not_found', `文件不在磁盘上：${rel}`)
  }
  if (!st.isFile()) throw new RunFileError('invalid_path', `不是文件：${rel}`)
  if (st.mtimeMs < opts.window.from || st.mtimeMs > opts.window.to) {
    throw new RunFileError('not_in_window', `文件不是这次运行期间改动的：${rel}`)
  }
  const truncated = st.size > maxBytes
  let buf: Buffer
  if (truncated) {
    // 只读前 maxBytes 字节：几十 MB 的日志不为一个预览整个读进内存
    const fh = await open(abs, 'r')
    try {
      const chunk = Buffer.alloc(maxBytes)
      const { bytesRead } = await fh.read(chunk, 0, maxBytes, 0)
      buf = chunk.subarray(0, bytesRead)
    } finally {
      await fh.close()
    }
  } else {
    buf = await readFile(abs)
  }
  // 二进制内容（前 8KB 有 NUL）不当文本给：UTF-8 解出来是一堆替换符
  if (buf.subarray(0, 8192).includes(0))
    throw new RunFileError('binary_file', `二进制文件不提供预览：${rel}`)
  let text = buf.toString('utf8')
  if (truncated) text = text.replace(/\uFFFD+$/, '') // 截断点落在多字节字符中间时丢掉残缺的那个
  return {
    path: rel.split(sep).join('/'),
    kind,
    size: st.size,
    modifiedAt: new Date(st.mtimeMs).toISOString(),
    truncated,
    text,
  }
}
