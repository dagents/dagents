/**
 * flow-revise.ts —— 「对结果提意见」的数据层（2026-12-26，说需求 → 直接出结果
 * → 对结果提意见）。
 *
 * 浏览器 → console BFF `POST /api/workflows/:id/revise`（薄代理）→ gateway
 * `POST /api/v1/workflows/:id/revise`：按意见修改**这个流程**（旧结构先存版本
 * 快照，可回滚），不另建流程。修改耗时取决于模型（CLI 档几十秒到几分钟），
 * 超时与重试策略归调用方；这里只管信封解包与错误归类。
 */

import { ApiError } from '@/lib/api'

export interface ReviseOutcome {
  /** revised = 流程已改并存了新版本；unchanged = 模型判断不用改，流程没动。 */
  status: 'revised' | 'unchanged'
  /** 给用户看的改动说明（模型给的）。 */
  changes: string[]
  /** 确实变了的节点（改过或新增的）；不在这里的节点重跑时复用上次的结果。 */
  changedNodeIds: string[]
}

/**
 * validation = 改出来的流程没过结构校验（修复一轮也没救回来）——流程没动；
 * too_large = 流程大到不该让模型重抄；engine = 模型调用失败；gateway = 其余
 * （网关不可达、运行不属于该流程……）。
 */
export type ReviseErrorKind = 'validation' | 'too_large' | 'engine' | 'gateway'

export class ReviseError extends ApiError {
  readonly kind: ReviseErrorKind
  /** 给用户看的原因（网关 error 原文；没有则状态码）。 */
  readonly reason: string
  /** 结构校验的错误清单（只有 validation 有）。 */
  readonly validationErrors: string[]
  /** 网关信封的 stage 原样（llm / validation / too_large）——与一句话生成同一套词表，
   *  失败人话层（lib/generate-failure-explain）按它分叉；网关没给则 undefined。 */
  readonly stage?: string
  constructor(
    kind: ReviseErrorKind,
    reason: string,
    status: number,
    validationErrors: string[] = [],
    stage?: string,
  ) {
    super(`flow revise failed (${status}): ${reason}`, status)
    this.name = 'ReviseError'
    this.kind = kind
    this.reason = reason
    this.validationErrors = validationErrors
    this.stage = stage
  }
}

/**
 * 按意见修改一个流程。`basedOnRunId` = 反馈针对的那次运行（网关把它的产出
 * 连同意见一起交给模型）。失败抛 `ReviseError`——任何失败分支流程都一字不动。
 */
export async function reviseFlow(
  flowId: string,
  opts: { feedback: string; basedOnRunId?: string | null },
  signal?: AbortSignal,
): Promise<ReviseOutcome> {
  let res: Response
  try {
    res = await fetch(`/api/workflows/${encodeURIComponent(flowId)}/revise`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      signal,
      body: JSON.stringify({
        feedback: opts.feedback.trim(),
        ...(opts.basedOnRunId ? { basedOnRunId: opts.basedOnRunId } : {}),
      }),
    })
  } catch (err) {
    if (signal?.aborted) throw err
    throw new ReviseError('gateway', '修改服务不可达，请稍后重试', 0)
  }
  const body = (await res.json().catch(() => null)) as {
    success?: boolean
    data?: { status?: string; changes?: string[]; changedNodeIds?: string[] }
    error?: string
    stage?: string
    validationErrors?: string[]
  } | null
  if (!res.ok || !body?.success || !body.data) {
    const reason = body?.error ?? `HTTP ${res.status}`
    const kind: ReviseErrorKind =
      res.status === 422 && body?.stage === 'validation'
        ? 'validation'
        : res.status === 422 && body?.stage === 'too_large'
          ? 'too_large'
          : res.status === 502
            ? 'engine'
            : 'gateway'
    throw new ReviseError(
      kind,
      reason,
      res.status,
      body?.validationErrors ?? [],
      typeof body?.stage === 'string' ? body.stage : undefined,
    )
  }
  return {
    status: body.data.status === 'unchanged' ? 'unchanged' : 'revised',
    changes: body.data.changes ?? [],
    changedNodeIds: body.data.changedNodeIds ?? [],
  }
}
