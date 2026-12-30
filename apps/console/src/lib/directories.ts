
import { apiFetch } from '@/lib/api'


export interface Directory {
  id: string
  path: string
  name: string
  settings: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

/**
 * 目录下拉里一项的文字：「名称 — 路径」。只显示名称时，同名的目录分不清
 * （一次案例实验就登记了十几个都叫「案例沙箱」的目录）；没有名称或名称就是
 * 路径时只显示路径。
 */
export function directoryOptionLabel(d: { path: string; name?: string | null }): string {
  const name = d.name?.trim()
  return name && name !== d.path ? `${name} — ${d.path}` : d.path
}


export async function fetchDirectories(signal?: AbortSignal): Promise<Directory[]> {
  const data = await apiFetch<{ items: Directory[] } | null>('/api/directories', { signal }, 'directory list')
  // 形状不对当空清单：首页在 effect 里 setRunDirectories(dirs)，undefined 会让整页在
  // 下一次渲染时抛错（产品走查第 1 轮补测时撞见）——目录拉不到不该拖垮工作流列表。
  return Array.isArray(data?.items) ? data.items : []
}

/** 选择框调用的结果：两种「没拿到路径」要分开——取消是用户的本意，不可用得给别的路。 */
export interface DirectoryPickResult {
  path: string | null
  /** 网关所在的机器上没有选择框程序（容器 / 无显示器）：点了也弹不出框，界面应转手动输入。 */
  unavailable: boolean
}

/**
 * Open the OS-native directory picker (gateway spawns osascript / zenity /
 * PowerShell) and resolve with the chosen absolute path, or null if the
 * user cancelled. The browser cannot read absolute paths itself, so this
 * proxies to the locally-running gateway which has filesystem access.
 *
 * `unavailable` 只在网关明确说「没有选择框程序」时为 true（旧网关不回这个字段 → false）。
 */
export async function pickDirectoryDetailed(): Promise<DirectoryPickResult> {
  const data = await apiFetch<{ path: string | null; unavailable?: unknown }>(
    '/api/directories/pick',
    undefined,
    'directory pick',
  )
  return { path: data.path, unavailable: data.unavailable === true }
}

/** 只要路径的简写（取消 / 不可用都是 null）。 */
export async function pickDirectory(): Promise<string | null> {
  return (await pickDirectoryDetailed()).path
}

export async function createDirectory(body: {
  path: string
  name?: string
  settings?: Record<string, unknown>
}): Promise<Directory> {
  const data = await apiFetch<{ directory: Directory }>('/api/directories', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, 'create directory')
  return data.directory
}

export async function updateDirectory(
  id: string,
  body: { name?: string; settings?: Record<string, unknown> },
): Promise<Directory> {
  const data = await apiFetch<{ directory: Directory }>(`/api/directories/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, 'update directory')
  return data.directory
}

export async function deleteDirectory(id: string): Promise<{ deleted: boolean; id: string }> {
  return apiFetch<{ deleted: boolean; id: string }>(`/api/directories/${encodeURIComponent(id)}`, { method: 'DELETE' }, 'delete directory')
}

// ── 一键打开项目目录（2026-12-26，产品走查）──────────────────────────────────
//
// 数据路径：浏览器 → console BFF → gateway `GET /api/v1/directories/openers`（这台
// 机器上能用的打开器；Docker 里为空）与 `POST /api/v1/directories/:id/open`。
// 目录只按 id 传给网关——网关按数据库里登记的路径去开，网页从头到尾不知道、也
// 不传裸路径。

/** 网关探测到的打开器之一：系统文件管理器，或一个 IDE。 */
export interface DirectoryOpener {
  id: string
  kind: 'files' | 'ide'
  /** 产品名（不翻译）。 */
  label: string
}

export interface DirectoryOpeners {
  deployment: 'native' | 'docker'
  /** 网关所在机器的平台（darwin / win32 / linux）——文件管理器叫什么看它。 */
  platform: string
  openers: DirectoryOpener[]
}

/**
 * 「打开目录」失败。reason 是网关给的、可以直接给用户看的一句（「目录已不在
 * 磁盘上：…」「这台机器上没有找到…」）；code 供界面分支（directory_missing /
 * unsupported_in_docker / opener_unavailable / …）。
 */
export class DirectoryOpenError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null,
  ) {
    super(message)
    this.name = 'DirectoryOpenError'
  }
}

let openersCache: { at: number; value: DirectoryOpeners } | null = null
const OPENERS_CACHE_MS = 60_000

/** 边界归一：网关回包 → 打开器清单（形状不对的项丢掉，别让一条坏数据挡住其余）。 */
export function normalizeDirectoryOpeners(raw: unknown): DirectoryOpeners {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const list = Array.isArray(r.openers) ? r.openers : []
  const openers = list.flatMap((item) => {
    const o = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const id = typeof o.id === 'string' ? o.id : ''
    const label = typeof o.label === 'string' ? o.label : id
    const kind: DirectoryOpener['kind'] | null =
      o.kind === 'ide' ? 'ide' : o.kind === 'files' ? 'files' : null
    return id && kind ? [{ id, kind, label }] : []
  })
  return {
    deployment: r.deployment === 'docker' ? 'docker' : 'native',
    platform: typeof r.platform === 'string' ? r.platform : '',
    openers,
  }
}

/**
 * 这台机器上能用的打开器。装没装 IDE 不会在一分钟之内变——模块级缓存，首页 /
 * 运行现场页 / 设置页各挂一个按钮也只探一次。
 */
export async function fetchDirectoryOpeners(): Promise<DirectoryOpeners> {
  if (openersCache && Date.now() - openersCache.at < OPENERS_CACHE_MS) return openersCache.value
  const value = normalizeDirectoryOpeners(
    await apiFetch<unknown>('/api/directories/openers', undefined, 'directory openers'),
  )
  openersCache = { at: Date.now(), value }
  return value
}

/** 测试钩子：丢掉打开器缓存。 */
export function resetDirectoryOpenersCacheForTests(): void {
  openersCache = null
}

/**
 * 用某个打开器打开一个**已登记**的项目目录。`reveal` 给了就是「在文件管理器里
 * 显示目录里的这个文件」（相对路径），只有文件管理器这一个打开器有意义。
 * 失败抛 DirectoryOpenError（原因已在 message 里）。
 */
export async function openDirectory(
  id: string,
  opts: { opener: string; reveal?: string },
): Promise<void> {
  const res = await fetch(`/api/directories/${encodeURIComponent(id)}/open`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(opts.reveal ? { opener: opts.opener, reveal: opts.reveal } : { opener: opts.opener }),
    cache: 'no-store',
  })
  const body = (await res.json().catch(() => null)) as {
    success?: boolean
    error?: string
    code?: string
    detail?: unknown
  } | null
  if (res.ok && body?.success) return
  // 网关把可以直接给用户看的原因放在 detail；没有就退回 error / 状态码
  const reason =
    typeof body?.detail === 'string' && body.detail.trim()
      ? body.detail.trim()
      : (body?.error?.trim() || `HTTP ${res.status}`)
  throw new DirectoryOpenError(reason, res.status, typeof body?.code === 'string' ? body.code : null)
}

type TFn = (key: string, params?: Record<string, string | number>) => string

/**
 * 菜单项的文字：IDE 是「用 X 打开」，文件管理器按平台叫名字（访达 / 资源管理器 /
 * 文件管理器）——平台是**网关所在机器**的，不是浏览器的（远程访问时两者不同）。
 */
export function openerMenuItemLabel(
  opener: Pick<DirectoryOpener, 'kind' | 'label'>,
  platform: string,
  t: TFn,
): string {
  if (opener.kind === 'ide') return t('用 {app} 打开', { app: opener.label })
  if (platform === 'darwin') return t('在访达中打开')
  if (platform === 'win32') return t('在资源管理器中打开')
  return t('在文件管理器中打开')
}
