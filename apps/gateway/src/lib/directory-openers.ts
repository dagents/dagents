/**
 * directory-openers.ts —— 「用 IDE 或文件管理器打开项目目录」的纯逻辑
 * （2026-12-26，产品走查：界面上没有任何打开项目目录的入口，想接着干得自己找）。
 *
 * 两条纪律：
 *   - **依赖全注入**（平台 / 文件是否存在 / PATH / 安装根目录都是参数）——CI 只跑
 *     ubuntu，单测不能真去 spawn `open`；探测逻辑在 Mac / Windows / Linux 上各走
 *     哪条分支，全靠假环境钉住。
 *   - **不走 shell**：命令与参数是数组，`shell: false`。路径里有空格、`&`、引号
 *     都只是一个参数，没有拼接转义的余地。Windows 上的 IDE 只认真实 `.exe`
 *     （npm 垫片是 `.cmd`，`shell:false` 起不来，走 shell 又回到引号注入面）——
 *     只装了命令行垫片的 IDE 不识别，如实不列。
 *
 * 目录本身永远按数据库 id 解析（repositories/directories.repo.ts 的信任模型：
 * HTTP 只传目录 id，不传裸路径）；「在文件管理器中显示某个文件」的相对路径经
 * lib/safe-path.ts 校验必须落在目录里面。
 *
 * 探测结果对外只暴露 id / kind / label；怎么起它（应用包名、可执行文件路径）留在
 * 网关进程里。
 */
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, posix, win32 } from 'node:path'

export type OpenerKind = 'files' | 'ide'

/** 探测到的打开器。`launch` 是启动方式，只住在网关。 */
export interface DetectedOpener {
  id: string
  kind: OpenerKind
  /** 产品名（不翻译）。 */
  label: string
  launch:
    | { via: 'macApp'; app: string } // .app 包的完整路径
    | { via: 'exe'; exe: string }
    | { via: 'files' }
}

/** 探测与启动所依赖的环境——全部可注入。 */
export interface OpenerEnv {
  platform: NodeJS.Platform
  deployment: 'native' | 'docker'
  /** 路径是否存在（默认 fs.access）。 */
  exists: (p: string) => Promise<boolean>
  /** 命令是否在 PATH 上且可执行（默认扫 PATH）。 */
  onPath: (cmd: string) => Promise<boolean>
  /** macOS 的应用目录（/Applications、~/Applications）。 */
  macAppDirs: string[]
  /** Windows：用户级安装根（%LOCALAPPDATA%）。 */
  winLocalAppData: string
  /** Windows：系统级安装根（%ProgramFiles%）。 */
  winProgramFiles: string
  /** Windows 资源管理器的完整路径。 */
  winExplorer: string
}

interface WinExe {
  base: 'localAppData' | 'programFiles'
  /** 相对安装根的路径，`/` 分段——拼接时走 win32，在哪台机器上跑测试都拼出反斜杠。 */
  rel: string
}

interface IdeSpec {
  id: string
  label: string
  /** macOS 的 .app 包名——同一个 IDE 有多个发行包（国际版 / 国内版 / SOLO），都认。 */
  macApps: string[]
  cli: string
  winExe: WinExe[]
}

/**
 * IDE 清单——单源，加一个 IDE = 加一行。顺序 = 菜单里的顺序。
 * Windows 的路径是各家安装器的缺省位置；用户自选了目录的认不出来（如实不列）。
 */
const IDE_TABLE: IdeSpec[] = [
  {
    id: 'vscode',
    label: 'Visual Studio Code',
    macApps: ['Visual Studio Code.app'],
    cli: 'code',
    winExe: [
      { base: 'localAppData', rel: 'Programs/Microsoft VS Code/Code.exe' },
      { base: 'programFiles', rel: 'Microsoft VS Code/Code.exe' },
    ],
  },
  {
    id: 'cursor',
    label: 'Cursor',
    macApps: ['Cursor.app'],
    cli: 'cursor',
    winExe: [{ base: 'localAppData', rel: 'Programs/cursor/Cursor.exe' }],
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    macApps: ['Windsurf.app'],
    cli: 'windsurf',
    winExe: [{ base: 'localAppData', rel: 'Programs/Windsurf/Windsurf.exe' }],
  },
  {
    id: 'zed',
    label: 'Zed',
    macApps: ['Zed.app'],
    cli: 'zed',
    winExe: [
      { base: 'localAppData', rel: 'Programs/Zed/Zed.exe' },
      { base: 'localAppData', rel: 'Zed/Zed.exe' },
    ],
  },
  {
    id: 'trae',
    label: 'Trae',
    macApps: ['Trae.app', 'Trae CN.app', 'TRAE SOLO.app', 'TRAE SOLO CN.app'],
    cli: 'trae',
    winExe: [{ base: 'localAppData', rel: 'Programs/Trae/Trae.exe' }],
  },
  {
    id: 'sublime',
    label: 'Sublime Text',
    macApps: ['Sublime Text.app'],
    cli: 'subl',
    winExe: [
      { base: 'programFiles', rel: 'Sublime Text/sublime_text.exe' },
      { base: 'localAppData', rel: 'Programs/Sublime Text/sublime_text.exe' },
    ],
  },
]

const FILES_OPENER: DetectedOpener = {
  id: 'files',
  kind: 'files',
  label: 'Files',
  launch: { via: 'files' },
}

/** 真机环境（生产用；测试自己拼 OpenerEnv）。 */
export function defaultOpenerEnv(deployment: 'native' | 'docker'): OpenerEnv {
  return {
    platform: process.platform,
    deployment,
    exists: (p) =>
      access(p, constants.F_OK).then(
        () => true,
        () => false,
      ),
    onPath: (cmd) => onPath(cmd, process.env.PATH ?? '', process.platform === 'win32'),
    macAppDirs: ['/Applications', posix.join(homedir(), 'Applications')],
    winLocalAppData: process.env.LOCALAPPDATA ?? '',
    winProgramFiles: process.env.ProgramFiles ?? '',
    winExplorer: win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'explorer.exe'),
  }
}

/** 命令是否在 PATH 上且可执行。Windows 另认 `.exe`（这里的调用方都不走 `.cmd`）。 */
async function onPath(cmd: string, pathEnv: string, isWin: boolean): Promise<boolean> {
  const names = isWin ? [cmd, `${cmd}.exe`] : [cmd]
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue
    for (const name of names) {
      try {
        await access(
          (isWin ? win32 : posix).join(dir, name),
          isWin ? constants.F_OK : constants.X_OK,
        )
        return true
      } catch {
        /* 这一项不在，看下一个 */
      }
    }
  }
  return false
}

/**
 * 这台机器上能用的打开器：IDE 在前（按清单顺序），文件管理器在最后。
 * Docker 里恒为空——容器里没有桌面可开。
 */
export async function detectOpeners(env: OpenerEnv): Promise<DetectedOpener[]> {
  if (env.deployment === 'docker') return []
  const out: DetectedOpener[] = []
  for (const ide of IDE_TABLE) {
    const launch = await findIde(ide, env)
    if (launch) out.push({ id: ide.id, kind: 'ide', label: ide.label, launch })
  }
  if (await hasFileManager(env)) out.push(FILES_OPENER)
  return out
}

async function findIde(ide: IdeSpec, env: OpenerEnv): Promise<DetectedOpener['launch'] | null> {
  if (env.platform === 'darwin') {
    // 应用包优先（`open -a` 接完整包路径——不依赖按名字解析，探测时这个路径已确认存在）；
    // 没装在标准目录、但命令行入口在 PATH 上（brew 之类）也认
    for (const dir of env.macAppDirs) {
      for (const app of ide.macApps) {
        const bundle = posix.join(dir, app)
        if (await env.exists(bundle)) return { via: 'macApp', app: bundle }
      }
    }
    if (await env.onPath(ide.cli)) return { via: 'exe', exe: ide.cli }
    return null
  }
  if (env.platform === 'win32') {
    for (const cand of ide.winExe) {
      const exe = win32.join(
        cand.base === 'localAppData' ? env.winLocalAppData : env.winProgramFiles,
        cand.rel,
      )
      if (await env.exists(exe)) return { via: 'exe', exe }
    }
    return null
  }
  return (await env.onPath(ide.cli)) ? { via: 'exe', exe: ide.cli } : null
}

async function hasFileManager(env: OpenerEnv): Promise<boolean> {
  if (env.platform === 'darwin' || env.platform === 'win32') return true // `open` / `explorer.exe` 系统自带
  return env.onPath('xdg-open')
}

export interface LaunchPlan {
  cmd: string
  args: string[]
  /**
   * true = 等它退出（`open` 是派发器，应用起不来会立刻非零退出——等一下才能如实
   * 报失败）；false = 进程一起来就算成功（IDE 自己常驻；`explorer.exe` 成功时
   * 也回非零退出码，不能拿退出码当判据）。
   */
  waitExit: boolean
}

/** 打开一个目录（或在文件管理器里显示目录里的某个文件）要执行的命令。 */
export function planLaunch(
  opener: DetectedOpener,
  target: { dir: string; reveal?: string },
  env: Pick<OpenerEnv, 'platform' | 'winExplorer'>,
): LaunchPlan {
  if (opener.launch.via === 'macApp') {
    return { cmd: 'open', args: ['-a', opener.launch.app, target.dir], waitExit: true }
  }
  if (opener.launch.via === 'exe') {
    return { cmd: opener.launch.exe, args: [target.dir], waitExit: false }
  }
  if (env.platform === 'darwin') {
    // -R = 在访达里显示（选中）这个文件；没给文件就打开目录
    return target.reveal
      ? { cmd: 'open', args: ['-R', target.reveal], waitExit: true }
      : { cmd: 'open', args: [target.dir], waitExit: true }
  }
  if (env.platform === 'win32') {
    return target.reveal
      ? { cmd: env.winExplorer, args: [`/select,${target.reveal}`], waitExit: false }
      : { cmd: env.winExplorer, args: [target.dir], waitExit: false }
  }
  // Linux 没有统一的「显示这个文件」：退一步打开它所在的目录
  return {
    cmd: 'xdg-open',
    args: [target.reveal ? dirname(target.reveal) : target.dir],
    waitExit: false,
  }
}

/**
 * 起一个不挂在本进程上的进程（stdio 全关、detached、unref）。`error`（起不来）
 * 一律算失败；waitExit 的计划在限时内非零退出也算失败，带着 stderr 的头。
 */
export function launchDetached(plan: LaunchPlan, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(plan.cmd, plan.args, {
      shell: false,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    let settled = false
    let stderr = ''
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (err: Error | null): void => {
      if (settled) return
      settled = true
      if (timer != null) clearTimeout(timer)
      child.stderr?.destroy()
      child.unref()
      if (err) reject(err)
      else resolve()
    }
    child.stderr?.on('data', (d: Buffer | string) => {
      if (stderr.length < 512) stderr += d.toString()
    })
    child.on('error', (err) => finish(new Error(`${plan.cmd}: ${err.message}`)))
    if (plan.waitExit) {
      timer = setTimeout(() => finish(null), timeoutMs)
      child.on('close', (code) => {
        if (code === 0) finish(null)
        else
          finish(new Error(stderr.trim().slice(0, 200) || `${plan.cmd} exited with code ${code}`))
      })
    } else {
      child.on('spawn', () => finish(null))
    }
  })
}
