/**
 * 「用 IDE 或文件管理器打开项目目录」的纯逻辑（lib/directory-openers.ts、
 * lib/safe-path.ts，2026-12-26）。
 *
 *   §1 探测：依赖全注入——macOS 认应用包 / PATH 上的命令，Windows 只认真实 .exe
 *      （npm 垫片不算），Linux 认 PATH；Docker 里恒为空；没桌面（无 xdg-open）
 *      就没有文件管理器；
 *   §2 启动参数：命令与参数是数组（不走 shell）；访达的「显示」是 open -R，
 *      资源管理器是 /select,；
 *   §3 真起进程：成功 / 非零退出带 stderr / 命令不存在 / 常驻进程一起来就算成功；
 *   §4 相对路径必须落在目录里面：..、绝对路径、符号链接逃逸都挡（真临时目录）。
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  detectOpeners,
  launchDetached,
  planLaunch,
  type DetectedOpener,
  type OpenerEnv,
} from '../lib/directory-openers.js'
import { assertRelativePath, resolveInsideDirectory, SafePathError } from '../lib/safe-path.js'

/** 假环境：exists / onPath 只认给定集合里的路径（onPath 给的是「目录/命令」全名）。 */
function fakeEnv(
  over: Partial<OpenerEnv> & { files?: Set<string>; path?: Set<string> } = {},
): OpenerEnv {
  const files = over.files ?? new Set<string>()
  const path = over.path ?? new Set<string>()
  return {
    platform: 'darwin',
    deployment: 'native',
    exists: async (p) => files.has(p),
    onPath: async (cmd) => path.has(cmd),
    macAppDirs: ['/Applications', '/Users/me/Applications'],
    winLocalAppData: 'C:\\Users\\me\\AppData\\Local',
    winProgramFiles: 'C:\\Program Files',
    winExplorer: 'C:\\Windows\\explorer.exe',
    ...over,
  }
}

const mac = (app: string): string => `/Applications/${app}`
const vsApp = mac('Visual Studio Code.app')
const vs: DetectedOpener = {
  id: 'vscode',
  kind: 'ide',
  label: 'Visual Studio Code',
  launch: { via: 'macApp', app: vsApp },
}
const files: DetectedOpener = {
  id: 'files',
  kind: 'files',
  label: 'Files',
  launch: { via: 'files' },
}

describe('§1 探测这台机器上能用的打开器', () => {
  it('macOS：应用包 → open -a；没装在标准目录但命令行入口在 PATH 上也认；文件管理器恒有', async () => {
    const openers = await detectOpeners(
      fakeEnv({ files: new Set([vsApp]), path: new Set(['cursor']) }),
    )
    expect(openers.map((o) => [o.id, o.launch])).toEqual([
      ['vscode', { via: 'macApp', app: vsApp }],
      ['cursor', { via: 'exe', exe: 'cursor' }],
      ['files', { via: 'files' }],
    ])
    // 应用包优先于 PATH：两样都有时走应用包
    const both = await detectOpeners(fakeEnv({ files: new Set([vsApp]), path: new Set(['code']) }))
    expect(both[0]!.launch).toEqual({ via: 'macApp', app: vsApp })
    // 用户目录里的应用也认
    const userApp = await detectOpeners(
      fakeEnv({ files: new Set(['/Users/me/Applications/Zed.app']) }),
    )
    expect(userApp.map((o) => o.id)).toEqual(['zed', 'files'])
    // 同一个 IDE 的国内版 / SOLO 包名不同，都认；启动用探测到的那个包的完整路径
    const traeSolo = await detectOpeners(fakeEnv({ files: new Set([mac('TRAE SOLO CN.app')]) }))
    expect(traeSolo.map((o) => [o.id, o.launch])).toEqual([
      ['trae', { via: 'macApp', app: mac('TRAE SOLO CN.app') }],
      ['files', { via: 'files' }],
    ])
  })

  it('Windows：只认标准安装位置的真实 .exe（用户级或系统级）；文件管理器（explorer）恒有', async () => {
    const env = fakeEnv({
      platform: 'win32',
      files: new Set([
        'C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
        'C:\\Program Files\\Sublime Text\\sublime_text.exe',
      ]),
    })
    const openers = await detectOpeners(env)
    expect(openers.map((o) => [o.id, o.launch])).toEqual([
      [
        'vscode',
        { via: 'exe', exe: 'C:\\Users\\me\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe' },
      ],
      ['sublime', { via: 'exe', exe: 'C:\\Program Files\\Sublime Text\\sublime_text.exe' }],
      ['files', { via: 'files' }],
    ])
    // PATH 上的 code.cmd 垫片不算（shell:false 起不来，走 shell 又有注入面）——
    // 只剩系统自带的文件管理器
    const shimOnly = await detectOpeners(fakeEnv({ platform: 'win32', path: new Set(['code']) }))
    expect(shimOnly.map((o) => o.id)).toEqual(['files'])
  })

  it('Linux：认 PATH 上的命令；没有 xdg-open 的无桌面机器就没有文件管理器', async () => {
    const desktop = await detectOpeners(
      fakeEnv({ platform: 'linux', path: new Set(['code', 'zed', 'xdg-open']) }),
    )
    expect(desktop.map((o) => [o.id, o.launch])).toEqual([
      ['vscode', { via: 'exe', exe: 'code' }],
      ['zed', { via: 'exe', exe: 'zed' }],
      ['files', { via: 'files' }],
    ])
    const headless = await detectOpeners(fakeEnv({ platform: 'linux', path: new Set(['code']) }))
    expect(headless.map((o) => o.id)).toEqual(['vscode'])
  })

  it('Docker 里恒为空——容器里没有桌面可开', async () => {
    expect(await detectOpeners(fakeEnv({ deployment: 'docker', files: new Set([vsApp]) }))).toEqual(
      [],
    )
  })
})

describe('§2 启动参数（命令与参数是数组，不走 shell）', () => {
  const dir = '/Users/me/my project&stuff'

  it('macOS：IDE 走 open -a；文件管理器 open，显示某个文件是 -R', () => {
    expect(planLaunch(vs, { dir }, { platform: 'darwin', winExplorer: '' })).toEqual({
      cmd: 'open',
      args: ['-a', vsApp, dir],
      waitExit: true,
    })
    expect(planLaunch(files, { dir }, { platform: 'darwin', winExplorer: '' })).toEqual({
      cmd: 'open',
      args: [dir],
      waitExit: true,
    })
    expect(
      planLaunch(
        files,
        { dir, reveal: `${dir}/docs/a b.md` },
        { platform: 'darwin', winExplorer: '' },
      ),
    ).toEqual({ cmd: 'open', args: ['-R', `${dir}/docs/a b.md`], waitExit: true })
    // PATH 上的命令行入口直接起，等它起来就算成功
    const cli: DetectedOpener = { ...vs, launch: { via: 'exe', exe: 'code' } }
    expect(planLaunch(cli, { dir }, { platform: 'darwin', winExplorer: '' })).toEqual({
      cmd: 'code',
      args: [dir],
      waitExit: false,
    })
  })

  it('Windows：explorer 路径取自环境；显示某个文件是 /select,', () => {
    const env = { platform: 'win32' as const, winExplorer: 'C:\\Windows\\explorer.exe' }
    expect(planLaunch(files, { dir: 'C:\\proj' }, env)).toEqual({
      cmd: 'C:\\Windows\\explorer.exe',
      args: ['C:\\proj'],
      waitExit: false,
    })
    expect(planLaunch(files, { dir: 'C:\\proj', reveal: 'C:\\proj\\docs\\a.md' }, env)).toEqual({
      cmd: 'C:\\Windows\\explorer.exe',
      args: ['/select,C:\\proj\\docs\\a.md'],
      waitExit: false,
    })
  })

  it('Linux：xdg-open；没有统一的「显示这个文件」，退一步打开它所在的目录', () => {
    const env = { platform: 'linux' as const, winExplorer: '' }
    expect(planLaunch(files, { dir: '/home/me/proj' }, env)).toEqual({
      cmd: 'xdg-open',
      args: ['/home/me/proj'],
      waitExit: false,
    })
    expect(
      planLaunch(files, { dir: '/home/me/proj', reveal: '/home/me/proj/docs/a.md' }, env),
    ).toEqual({
      cmd: 'xdg-open',
      args: ['/home/me/proj/docs'],
      waitExit: false,
    })
  })
})

describe('§3 真起进程', () => {
  it('waitExit：退出码 0 → 成功；非零 → 失败并带 stderr 的头', async () => {
    await expect(
      launchDetached({ cmd: process.execPath, args: ['-e', 'process.exit(0)'], waitExit: true }),
    ).resolves.toBeUndefined()
    await expect(
      launchDetached({
        cmd: process.execPath,
        args: ['-e', 'process.stderr.write("Unable to find application"); process.exit(1)'],
        waitExit: true,
      }),
    ).rejects.toThrow('Unable to find application')
    await expect(
      launchDetached({ cmd: process.execPath, args: ['-e', 'process.exit(3)'], waitExit: true }),
    ).rejects.toThrow('exited with code 3')
  })

  it('命令不存在 → 失败（error 事件）；常驻进程：一起来就算成功，不等它退出', async () => {
    await expect(
      launchDetached(
        { cmd: 'dagents-definitely-not-a-binary-xyz', args: [], waitExit: false },
        2000,
      ),
    ).rejects.toThrow('dagents-definitely-not-a-binary-xyz')
    const started = Date.now()
    await expect(
      launchDetached({
        cmd: process.execPath,
        args: ['-e', 'setTimeout(() => {}, 1500)'],
        waitExit: false,
      }),
    ).resolves.toBeUndefined()
    expect(Date.now() - started).toBeLessThan(1200)
  })
})

describe('§4 相对路径必须落在目录里面', () => {
  const tmp = join(tmpdir(), `dagents-safe-path-${process.pid}-`)
  let root!: string
  let outside!: string

  afterAll(async () => {
    await rm(root, { recursive: true, force: true }).catch(() => {})
    await rm(outside, { recursive: true, force: true }).catch(() => {})
  })

  it('形状：拒绝对路径、..、空段、.、NUL、Windows 盘符', () => {
    for (const ok of ['docs/a.md', 'a.md', 'deep/nested/file.txt', 'docs\\a.md']) {
      expect(() => assertRelativePath(ok)).not.toThrow()
    }
    for (const bad of [
      '',
      '/etc/passwd',
      '../x',
      'docs/../../x',
      'docs//a.md',
      'docs/./a.md',
      'a\0b',
      'C:\\x',
      'docs/',
      '.',
    ]) {
      expect(() => assertRelativePath(bad), JSON.stringify(bad)).toThrow(SafePathError)
    }
  })

  it('目录里面的文件解析成真实绝对路径；符号链接指向目录里面的也算在里面', async () => {
    root = await mkdtemp(tmp)
    outside = await mkdtemp(join(tmpdir(), 'dagents-outside-'))
    await mkdir(join(root, 'docs'))
    await writeFile(join(root, 'docs', 'a.md'), '# a')
    await mkdir(join(root, 'real'))
    await writeFile(join(root, 'real', 'b.md'), '# b')
    await symlink(join(root, 'real'), join(root, 'alias'), 'dir')

    const direct = await resolveInsideDirectory(root, 'docs/a.md')
    expect(direct.absolute).toBe(join(direct.realRoot, 'docs', 'a.md'))
    const viaLink = await resolveInsideDirectory(root, 'alias/b.md')
    expect(viaLink.absolute).toBe(join(direct.realRoot, 'real', 'b.md'))
  })

  it('符号链接逃逸、不存在的文件、不存在的目录 → 各自的错误码', async () => {
    await writeFile(join(outside, 'secret.md'), 'secret')
    await symlink(join(outside, 'secret.md'), join(root, 'docs', 'escape.md'))
    await symlink(outside, join(root, 'escape-dir'), 'dir')

    await expect(resolveInsideDirectory(root, 'docs/escape.md')).rejects.toMatchObject({
      code: 'outside',
    })
    await expect(resolveInsideDirectory(root, 'escape-dir/secret.md')).rejects.toMatchObject({
      code: 'outside',
    })
    await expect(resolveInsideDirectory(root, 'docs/nope.md')).rejects.toMatchObject({
      code: 'not_found',
    })
    await expect(resolveInsideDirectory(root, '../x')).rejects.toMatchObject({ code: 'invalid' })
    await expect(resolveInsideDirectory(join(root, 'gone'), 'a.md')).rejects.toMatchObject({
      code: 'not_found',
    })
  })
})
