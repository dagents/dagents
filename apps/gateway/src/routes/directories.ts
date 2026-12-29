import { Hono } from 'hono'
import { z } from 'zod'
import { spawn } from 'node:child_process'
import { platform } from 'node:os'
import { stat } from 'node:fs/promises'
import { createLogger } from '@dagents/shared'
import {
  listDirectoriesWithCounts,
  getDirectoryById,
  createDirectory,
  updateDirectoryFields,
  deleteDirectory,
  normalizeDir,
  type DirectoryRow,
} from '../repositories/directories.repo.js'
import { displayNameSchema } from '../lib/display-text.js'
import { ok, fail } from '../lib/http.js'
import { UUID_RE } from '../lib/http.js'
import { recordAudit } from '../audit.js'
import { detectDeployment, type DeploymentKind } from './cli-runtimes.js'
import {
  defaultOpenerEnv,
  detectOpeners,
  launchDetached,
  planLaunch,
  type DetectedOpener,
  type OpenerEnv,
} from '../lib/directory-openers.js'
import { resolveInsideDirectory, SafePathError } from '../lib/safe-path.js'

export const directoryRoutes = new Hono()

const log = createLogger({ svc: 'gateway:directories' })


/**
 * Spawn a native OS directory picker and resolve with the chosen absolute
 * path (or null if the user cancelled). Used by the console's project-directory
 * picker (settings → 项目目录) — the browser cannot read absolute paths via
 * `showDirectoryPicker()` (web security boundary), but the gateway runs
 * locally on the user's machine, so it can shell out to the OS's native
 * dialog and return the real path.
 *
 * Per-platform:
 *   - darwin : `osascript -e 'choose folder'` → "alias macOS:Users:<name>:…"
 *   - linux  : `zenity --file-selection --directory` (GTK; widely available)
 *   - win32  : PowerShell + Windows.Forms.FolderBrowserDialog
 *
 * The picked path is validated to be absolute + exist on disk before return.
 *
 * 两种「没拿到路径」要分开（2026-12-29）：`unavailable: true` = 这台机器上根本
 * 没有选择框程序（osascript / zenity / powershell 不在 PATH 上——容器、无显示器的
 * 服务器都是这样），此前与用户取消混成同一个 `{ path: null }`，界面上点了「添加
 * 目录」毫无反应；控制台据此转「手动输入路径」。
 */
interface PickResult {
  path: string | null
  unavailable: boolean
}

const PICK_CANCELLED: PickResult = { path: null, unavailable: false }

function pickDirectoryNative(): Promise<PickResult> {
  const os = platform()
  return new Promise((resolve) => {
    let settled = false
    const settle = (r: PickResult): void => {
      if (settled) return
      settled = true
      resolve(r)
    }
    let cmd: string
    let args: string[]
    let parse: (stdout: string) => string | null

    if (os === 'darwin') {
      // Use `choose folder` from Standard Additions (no `tell application`
      // needed — avoids "permission violation" errors when the frontmost
      // app doesn't support Apple Events). `POSIX path of` converts the
      // HFS alias to a POSIX path directly, eliminating manual parsing.
      cmd = 'osascript'
      args = ['-e', 'POSIX path of (choose folder with prompt "选择项目目录")']
      parse = (out) => {
        const p = out.trim()
        return p || null
      }
    } else if (os === 'win32') {
      // PowerShell FolderBrowserDialog writes the selected path to stdout.
      const ps = `
        Add-Type -AssemblyName System.Windows.Forms
        $dlg = New-Object System.Windows.Forms.FolderBrowserDialog
        $dlg.Description = 'Select project directory'
        $dlg.ShowNewFolderButton = $false
        if ($dlg.ShowDialog() -eq 'OK') { Write-Output $dlg.SelectedPath }
      `.replace(/\n/g, ' ')
      cmd = 'powershell'
      args = ['-NoProfile', '-NonInteractive', '-Command', ps]
      parse = (out) => {
        const p = out.trim()
        return p || null
      }
    } else {
      // Linux / other: zenity is the de-facto GTK dialog. If absent, fail
      // gracefully — the caller surfaces the error to the UI.
      cmd = 'zenity'
      args = ['--file-selection', '--directory', '--title=选择项目目录']
      parse = (out) => {
        const p = out.trim()
        return p || null
      }
    }

    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('error', (err) => {
      // ENOENT：选择框程序不在 PATH 上（容器 / 无桌面环境）——不是用户取消
      log.warn('native directory picker spawn failed', {
        os,
        cmd,
        error: String(err),
      })
      settle({ path: null, unavailable: true })
    })
    child.on('close', (code) => {
      // Exit code 1 typically means user cancelled (osascript / zenity).
      if (code !== 0) {
        log.debug('native directory picker exited non-zero', {
          os,
          code,
          stderr: stderr.slice(0, 200),
        })
        settle(PICK_CANCELLED)
        return
      }
      settle({ path: parse(stdout), unavailable: false })
    })
  })
}

/** Validate that a path is absolute and exists. Used by /pick before
 *  returning the path to the client, so the client never sees a bogus path. */
async function pathExists(p: string): Promise<boolean> {
  try {
    const fs = await import('node:fs/promises')
    const stat = await fs.stat(p)
    return stat.isDirectory()
  } catch {
    return false
  }
}

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
})

const createBodySchema = z.object({
  path: z
    .string()
    .min(1)
    .max(1024)
    .refine((p) => !p.includes('..'), 'path must not contain ".." (path traversal blocked)')
    .refine((p) => !p.includes('\x00'), 'path must not contain null bytes'),
  name: displayNameSchema({ max: 256 }).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
})

const updateBodySchema = z.object({
  name: displayNameSchema().optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
})

directoryRoutes.get('/', async (c) => {
  const parsed = listQuerySchema.safeParse(c.req.query())
  if (!parsed.success) {
    return fail(c, 400, 'invalid query', { detail: parsed.error.message })
  }
  const q = parsed.data

  let rows: DirectoryRow[]
  try {
    rows = await listDirectoriesWithCounts(q.limit)
  } catch (err) {
    log.error('directory list query failed', { error: String(err) })
    return fail(c, 502, 'directory list failed')
  }

  return ok(c, {
    items: rows.map((r) => normalizeDir(r)),
  })
})

/**
 * GET /pick — open the OS-native directory picker and return the chosen
 * absolute path. Resolves with `{ path: null }` when the user cancels, and
 * `{ path: null, unavailable: true }` when no picker program exists on this
 * machine (the console then offers manual path entry instead of a dead button).
 *
 * This bypasses the browser's absolute-path restriction by running the
 * picker on the gateway (which is a local process on the user's machine,
 * not a remote server). The console's directory pickers (the run / generate /
 * schedule / webhook dialogs and settings → 项目目录) call this and then POST
 * the returned path to create a directory record.
 *
 * No auth on this route beyond the gateway's standard session check — it
 * only returns a path string, never reads directory contents.
 */
directoryRoutes.get('/pick', async (c) => {
  let picked: PickResult
  try {
    picked = await pickDirectoryNative()
  } catch (err) {
    log.warn('native directory picker threw', { error: String(err) })
    return fail(c, 502, 'directory picker failed', { detail: String(err) })
  }
  const { path } = picked
  if (!path) {
    return ok(c, picked.unavailable ? { path: null, unavailable: true } : { path: null })
  }
  // Validate the path actually exists on disk before returning — guards
  // against any parser quirks across OS versions.
  const exists = await pathExists(path)
  if (!exists) {
    log.warn('picker returned non-existent path', { path })
    return fail(c, 500, 'picked path does not exist', { path })
  }
  return ok(c, { path })
})

// ── 一键打开项目目录（2026-12-26，产品走查）────────────────────────────────
//
// 此前界面上没有任何打开项目目录的入口：看完一次运行的产出想接着干，得自己去
// 文件管理器里找那个目录。两个接口：
//   GET  /openers      这台机器上能用的打开器（IDE + 文件管理器）；Docker 里为空
//   POST /:id/open     用其中一个打开某个**已登记**的项目目录
// 目录只按数据库 id 解析，网页永远不传裸路径（repositories/directories.repo.ts
// 的信任模型）；「在文件管理器里显示某个文件」的相对路径经 safe-path 校验。
// 本机的即时动作，写日志不写审计（审计目标类型是数据库白名单，为它做一次迁移
// 不值得——这不是破坏性操作）。

/** 打开器探测结果的进程内缓存：装没装 IDE 不会在两次请求之间变，不必每次扫盘。 */
let openersCache: { at: number; value: DetectedOpener[] } | null = null
const OPENERS_CACHE_MS = 30_000

/**
 * 路由用到的副作用，收在一处——测试用 vi.spyOn 换掉：探测给固定的一组打开器、
 * launch 换成记参数的桩，不真去开窗口（CI 只跑 ubuntu，没有 `open`）。
 */
export const directoryOpenDeps = {
  /** 真探测（不带缓存）。 */
  probe: (env: OpenerEnv): Promise<DetectedOpener[]> => detectOpeners(env),
  /** 真环境。 */
  env: (deployment: DeploymentKind): OpenerEnv => defaultOpenerEnv(deployment),
  async detectOpenersFor(deployment: DeploymentKind): Promise<DetectedOpener[]> {
    if (openersCache && Date.now() - openersCache.at < OPENERS_CACHE_MS) return openersCache.value
    const value = await this.probe(this.env(deployment))
    openersCache = { at: Date.now(), value }
    return value
  },
  launch: launchDetached,
  /** 起命令要知道平台（explorer 的路径等）。 */
  planEnv: (): Pick<OpenerEnv, 'platform' | 'winExplorer'> => defaultOpenerEnv('native'),
}

/** 测试钩子：丢掉打开器缓存。 */
export function resetOpenersCacheForTests(): void {
  openersCache = null
}

const OPENER_ID_RE = /^[a-z][a-z0-9-]{0,31}$/

const openBodySchema = z.object({
  opener: z.string().regex(OPENER_ID_RE, 'unknown opener'),
  /** 在文件管理器里显示目录里的这个文件（相对路径）；不给 = 打开目录本身。 */
  reveal: z.string().min(1).max(1024).optional(),
})

/**
 * GET /openers —— 必须注册在 GET /:id **之前**（Hono 按注册顺序匹配，
 * 否则 "openers" 会被当成目录 id）。
 */
directoryRoutes.get('/openers', async (c) => {
  try {
    const deployment = detectDeployment()
    const openers = await directoryOpenDeps.detectOpenersFor(deployment)
    // launch（应用包名 / 可执行文件路径）不出网关：外面只需要 id / kind / 展示名
    return ok(c, {
      deployment,
      platform: platform(),
      openers: openers.map((o) => ({ id: o.id, kind: o.kind, label: o.label })),
    })
  } catch (err) {
    log.error('directory openers detection failed', { error: String(err) })
    return fail(c, 500, '探测可用的打开器失败')
  }
})

directoryRoutes.post('/:id/open', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid directory id', { id })
  }
  // 只收 JSON：跨站的「简单请求」（表单 / text/plain）到不了这里——网关的 Origin
  // 校验是第一道，这是第二道
  if (!c.req.header('content-type')?.includes('application/json')) {
    return fail(c, 415, 'content-type must be application/json')
  }
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const parsed = openBodySchema.safeParse(body)
  if (!parsed.success) {
    return fail(c, 400, 'invalid body', { detail: parsed.error.message })
  }

  let row: DirectoryRow | null
  try {
    row = await getDirectoryById(id)
  } catch (err) {
    log.error('directory open lookup failed', { id, error: String(err) })
    return fail(c, 502, 'directory open failed')
  }
  if (!row) {
    return fail(c, 404, 'directory not found', { id })
  }
  // 登记过的目录可能早就被删了：如实说，别去 open 一个不存在的路径
  let onDisk = false
  try {
    onDisk = (await stat(row.path)).isDirectory()
  } catch {
    onDisk = false
  }
  if (!onDisk) {
    return fail(c, 410, 'directory missing', {
      code: 'directory_missing',
      detail: `目录已不在磁盘上：${row.path}`,
    })
  }
  const deployment = detectDeployment()
  if (deployment === 'docker') {
    return fail(c, 400, 'unsupported in docker', {
      code: 'unsupported_in_docker',
      detail: 'Dagents 在容器里运行，没有可以打开的桌面应用',
    })
  }
  let openers: DetectedOpener[]
  try {
    openers = await directoryOpenDeps.detectOpenersFor(deployment)
  } catch (err) {
    log.error('directory openers detection failed', { error: String(err) })
    return fail(c, 502, 'directory open failed')
  }
  const opener = openers.find((o) => o.id === parsed.data.opener)
  if (!opener) {
    return fail(c, 400, 'opener unavailable', {
      code: 'opener_unavailable',
      detail: `这台机器上没有找到「${parsed.data.opener}」：没装，或不在 PATH 上`,
    })
  }

  let reveal: string | undefined
  if (parsed.data.reveal) {
    try {
      reveal = (await resolveInsideDirectory(row.path, parsed.data.reveal)).absolute
    } catch (err) {
      if (!(err instanceof SafePathError)) throw err
      if (err.code === 'invalid') {
        return fail(c, 400, 'invalid path', {
          code: 'invalid_path',
          detail: '路径必须是这个项目目录里面的相对路径',
        })
      }
      if (err.code === 'not_found') {
        return fail(c, 404, 'file not found', {
          code: 'reveal_not_found',
          detail: `文件不存在：${parsed.data.reveal}`,
        })
      }
      return fail(c, 400, 'path outside directory', {
        code: 'path_outside_directory',
        detail: '只能显示这个项目目录里面的文件',
      })
    }
  }

  try {
    await directoryOpenDeps.launch(
      planLaunch(opener, { dir: row.path, reveal }, directoryOpenDeps.planEnv()),
    )
  } catch (err) {
    log.warn('directory open failed', { id, opener: opener.id, error: String(err) })
    return fail(c, 502, 'open failed', {
      code: 'open_failed',
      detail: `没能打开：${err instanceof Error ? err.message : String(err)}`,
    })
  }
  log.info('directory opened', { id, opener: opener.id, reveal: parsed.data.reveal ?? null })
  return ok(c, { opened: true, opener: opener.id, path: row.path })
})

directoryRoutes.get('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid directory id', { id })
  }

  let row: DirectoryRow | null
  try {
    row = await getDirectoryById(id)
  } catch (err) {
    log.error('directory detail query failed', { id, error: String(err) })
    return fail(c, 502, 'directory detail failed')
  }
  if (!row) {
    return fail(c, 404, 'directory not found', { id })
  }

  return ok(c, { directory: normalizeDir(row) })
})

directoryRoutes.post('/', async (c) => {
  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const parsed = createBodySchema.safeParse(body)
  if (!parsed.success) {
    return fail(c, 400, 'invalid body', { detail: parsed.error.message })
  }
  const data = parsed.data
  const name = data.name ?? data.path.split('/').filter(Boolean).pop() ?? data.path

  let row: DirectoryRow | null
  try {
    row = await createDirectory({
      path: data.path,
      name,
      settingsJson: JSON.stringify(data.settings ?? {}),
    })
  } catch (err) {
    log.error('directory create failed', { error: String(err) })
    return fail(c, 502, 'directory create failed')
  }
  if (!row) {
    return fail(c, 502, 'directory create failed')
  }
  // 审计（挑刺客户第 4 轮）：项目目录是 Agent 能读写的地方，增删改要留痕
  await recordAudit(c, {
    action: 'directory.create',
    target: { type: 'directory', id: row.id },
    detail: { path: row.path, name: row.name },
  })
  return ok(c, { directory: normalizeDir(row) })
})

directoryRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid directory id', { id })
  }

  let body: unknown
  try {
    body = await c.req.json()
  } catch {
    return fail(c, 400, 'invalid json body')
  }
  const parsed = updateBodySchema.safeParse(body)
  if (!parsed.success) {
    return fail(c, 400, 'invalid body', { detail: parsed.error.message })
  }
  const data = parsed.data

  const hasUpdates = data.name !== undefined || data.settings !== undefined

  if (!hasUpdates) {
    let existing: DirectoryRow | null
    try {
      existing = await getDirectoryById(id)
    } catch (err) {
      log.error('directory detail query failed', { id, error: String(err) })
      return fail(c, 502, 'directory update failed')
    }
    if (!existing) {
      return fail(c, 404, 'directory not found', { id })
    }
    return ok(c, { directory: normalizeDir(existing) })
  }

  let row: DirectoryRow | null
  try {
    row = await updateDirectoryFields(id, {
      name: data.name,
      settingsJson: data.settings !== undefined ? JSON.stringify(data.settings) : undefined,
    })
  } catch (err) {
    log.error('directory update failed', { id, error: String(err) })
    return fail(c, 502, 'directory update failed')
  }
  if (!row) {
    return fail(c, 404, 'directory not found', { id })
  }
  await recordAudit(c, {
    action: 'directory.update',
    target: { type: 'directory', id: row.id },
    detail: { changedFields: Object.keys(data) },
  })
  return ok(c, { directory: normalizeDir(row) })
})

directoryRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID_RE.test(id)) {
    return fail(c, 400, 'invalid directory id', { id })
  }

  let deletedId: string | null
  try {
    deletedId = await deleteDirectory(id)
  } catch (err) {
    log.error('directory delete failed', { id, error: String(err) })
    return fail(c, 502, 'directory delete failed')
  }
  if (!deletedId) {
    return fail(c, 404, 'directory not found', { id })
  }
  await recordAudit(c, {
    action: 'directory.delete',
    target: { type: 'directory', id: deletedId },
  })
  return ok(c, { deleted: true, id: deletedId })
})
