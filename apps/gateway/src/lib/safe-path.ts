/**
 * safe-path.ts —— 「这个相对路径必须落在这个目录里面」（2026-12-26）。
 *
 * 项目目录本身永远按数据库 id 解析（HTTP 不传裸路径）；但「在文件管理器里显示
 * 某个文件」「读某个 md 来渲染」需要网页指明目录里的哪个文件。这里把那段相对
 * 路径变成一个可以放心交给 fs 的绝对路径：
 *   - 只收相对路径（拒绝对路径、`..` 段、空段、NUL）；
 *   - **符号链接也要挡**：项目里一个指向外面的链接，不能成为读 / 显示任意文件的
 *     出口——目标 realpath 之后必须还在目录（realpath 之后的真实目录）里面。
 */
import { realpath } from 'node:fs/promises'
import { resolve, sep } from 'node:path'

export type SafePathCode = 'invalid' | 'not_found' | 'outside'

export class SafePathError extends Error {
  constructor(
    readonly code: SafePathCode,
    message: string,
  ) {
    super(message)
    this.name = 'SafePathError'
  }
}

export interface ResolvedInside {
  /** 真实（解析过符号链接）的绝对路径。 */
  absolute: string
  /** 目录的真实路径。 */
  realRoot: string
}

/** 相对路径的形状校验（纯函数，不碰文件系统）。 */
export function assertRelativePath(relative: string): void {
  const rel = relative.replace(/\\/g, '/')
  const bad = (): SafePathError =>
    new SafePathError('invalid', 'path must be a relative path inside the directory')
  if (!rel || rel.includes('\0') || rel.startsWith('/')) throw bad()
  if (/^[A-Za-z]:/.test(rel)) throw bad() // Windows 盘符
  // 空段 = `//` 或结尾的 `/`；`.` 段没有信息量，一并拒掉——路径要是规范形
  if (rel.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) throw bad()
}

/**
 * 把目录里的相对路径解析成绝对路径，并确认它落在目录里面。
 * 目标必须已经存在（要显示 / 要读的都是现成的文件）；不存在 → not_found。
 * 目录本身不存在时 realpath 会抛 ENOENT——调用方先确认目录在。
 */
export async function resolveInsideDirectory(
  root: string,
  relative: string,
): Promise<ResolvedInside> {
  assertRelativePath(relative)
  let realRoot: string
  try {
    realRoot = await realpath(root)
  } catch {
    throw new SafePathError('not_found', 'directory does not exist')
  }
  // assertRelativePath 已拒 `..`，这里 resolve 不会爬出 realRoot
  const absolute = resolve(realRoot, relative.replace(/\\/g, '/'))
  let real: string
  try {
    real = await realpath(absolute)
  } catch {
    throw new SafePathError('not_found', 'file does not exist')
  }
  if (real !== realRoot && !real.startsWith(realRoot.endsWith(sep) ? realRoot : realRoot + sep)) {
    throw new SafePathError('outside', 'path resolves outside the directory')
  }
  return { absolute: real, realRoot }
}
