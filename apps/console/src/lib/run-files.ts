/**
 * lib/run-files.ts —— 「运行期间改动的文件」的客户端（2026-12-26）。
 *
 * Agent 把正文写进了项目目录的文件，节点产出只是一段摘要。清单来自网关的
 * `GET /api/v1/runs/:runId/files`：修改时间落在这次运行时间段里的文件（推断，
 * 不是引擎记的）；正文来自 `GET …/files/content?path=`，只能读到窗口内的
 * markdown / 文本。这里只做边界归一与失败原因（网关给的一句人话 + 机器码）。
 */
import { apiFetch } from '@/lib/api'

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

/** 前提不满足的原因（与网关 lib/run-files.ts 同词表）。 */
export type RunFilesUnavailableReason =
  'not_finished' | 'no_directory' | 'directory_unregistered' | 'directory_missing'

export type RunFilesResult =
  | {
      available: true
      runId: string
      window: { from: string; to: string } | null
      files: RunFile[]
      truncated: boolean
    }
  | {
      available: false
      runId: string
      reason: RunFilesUnavailableReason
      /** directory_missing 时是登记的路径。 */
      detail: string | null
    }

export interface RunFileContent {
  path: string
  kind: RunFileKind
  size: number | null
  modifiedAt: string | null
  /** 正文超过上限被网关截断了。 */
  truncated: boolean
  text: string
}

const KINDS: readonly RunFileKind[] = ['markdown', 'text', 'other']
const REASONS: readonly RunFilesUnavailableReason[] = [
  'not_finished',
  'no_directory',
  'directory_unregistered',
  'directory_missing',
]

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

function normalizeKind(v: unknown): RunFileKind {
  return KINDS.includes(v as RunFileKind) ? (v as RunFileKind) : 'other'
}

/** 网关的清单信封 → 页面用的形状。形状不对的文件项丢掉；available 只认真值。 */
export function normalizeRunFiles(raw: unknown, runId: string): RunFilesResult {
  const d = (raw ?? {}) as Record<string, unknown>
  if (d.available !== true) {
    const reason = REASONS.includes(d.reason as RunFilesUnavailableReason)
      ? (d.reason as RunFilesUnavailableReason)
      : 'no_directory'
    return { available: false, runId, reason, detail: str(d.detail) }
  }
  const from = str((d.window as { from?: unknown } | undefined)?.from)
  const to = str((d.window as { to?: unknown } | undefined)?.to)
  const files = (Array.isArray(d.files) ? d.files : [])
    .map((f) => normalizeFile(f))
    .filter((f): f is RunFile => f !== null)
  return {
    available: true,
    runId,
    window: from && to ? { from, to } : null,
    files,
    truncated: d.truncated === true,
  }
}

function normalizeFile(raw: unknown): RunFile | null {
  if (!raw || typeof raw !== 'object') return null
  const f = raw as Record<string, unknown>
  const path = str(f.path)
  if (!path) return null
  return {
    path,
    kind: normalizeKind(f.kind),
    size: typeof f.size === 'number' && Number.isFinite(f.size) ? Math.max(0, f.size) : 0,
    modifiedAt: str(f.modifiedAt) ?? '',
  }
}

/** 读一个文件的正文失败：message 是可以直接给用户看的一句，code 是机器码。 */
export class RunFileContentError extends Error {
  readonly status: number
  readonly code: string | null

  constructor(message: string, status: number, code: string | null) {
    super(message)
    this.name = 'RunFileContentError'
    this.status = status
    this.code = code
  }
}

export async function fetchRunFiles(runId: string): Promise<RunFilesResult> {
  const data = await apiFetch<unknown>(
    `/api/runs/${encodeURIComponent(runId)}/files`,
    undefined,
    'run files',
  )
  return normalizeRunFiles(data, runId)
}

export async function fetchRunFileContent(runId: string, path: string): Promise<RunFileContent> {
  const res = await fetch(
    `/api/runs/${encodeURIComponent(runId)}/files/content?path=${encodeURIComponent(path)}`,
    { cache: 'no-store' },
  )
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok || !body || body.success !== true) {
    const errorBody = body ?? {}
    // 网关把可以直接给用户看的原因放在 error（中文一句）；没有就退回状态码
    const reason = str(errorBody.error) ?? `HTTP ${res.status}`
    throw new RunFileContentError(reason, res.status, str(errorBody.code))
  }
  const d = (body.data ?? {}) as Record<string, unknown>
  return {
    path: str(d.path) ?? path,
    kind: normalizeKind(d.kind),
    size: typeof d.size === 'number' ? d.size : null,
    modifiedAt: str(d.modifiedAt),
    truncated: d.truncated === true,
    text: typeof d.text === 'string' ? d.text : '',
  }
}

/** 列表里一行的类型角标：md / 扩展名大写（没有扩展名的文本给 TXT、其余给 FILE）。 */
export function runFileKindBadge(path: string, kind: RunFileKind): string {
  if (kind === 'markdown') return 'MD'
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  if (dot > 0) return name.slice(dot + 1).toUpperCase()
  return kind === 'text' ? 'TXT' : 'FILE'
}

/**
 * 「复制路径」给什么：目录路径（页头已知的登记路径）拼上相对路径；目录未知
 * （登记已注销）就只给相对路径。
 */
export function runFileAbsolutePath(
  directoryPath: string | null | undefined,
  relative: string,
): string {
  if (!directoryPath) return relative
  return directoryPath.endsWith('/')
    ? `${directoryPath}${relative}`
    : `${directoryPath}/${relative}`
}
