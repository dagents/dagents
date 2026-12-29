/**
 * run-trigger-fire.ts —— 无人值守触发源（调度 / Webhook）的起跑实现。
 *
 * 经进程内 `app.request()` 打到与手动运行同一个入口
 * `POST /workflows/:id/run?async=1`：权限预检 / 运行前拓扑预检 / run 并发闸 /
 * 审计 / run 行落库全部复用，不复制运行处理逻辑。请求头带内部触发口令
 * （lib/run-triggers.ts），运行入口据此把 runs.source 记为 schedule / webhook。
 * 网关配置了 GATEWAY_API_KEY 时，进程内请求同样要过鉴权中间件——自带 bearer。
 */
import { app } from '../app.js'
import { gatewayApiKey } from '../auth.js'
import { internalTriggerHeaders, type TriggerSource } from './run-triggers.js'

export type TriggerRunResult =
  | { ok: true; runId: string }
  /** `code` = 运行门的机器可读码（budget_exceeded 等），没有则缺席。 */
  | { ok: false; status: number; error: string; code?: string }

export async function triggerRun(req: {
  flowId: string
  source: TriggerSource
  /** 运行输入（任意 JSON：字符串或对象），落 runs.input。 */
  input: unknown
  directoryId: string | null
}): Promise<TriggerRunResult> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...internalTriggerHeaders(req.source),
  }
  const key = gatewayApiKey()
  if (key) headers.authorization = `Bearer ${key}`

  const res = await app.request(`/api/v1/workflows/${req.flowId}/run?async=1`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      input: req.input ?? null,
      ...(req.directoryId ? { directoryId: req.directoryId } : {}),
    }),
  })
  const json = (await res.json().catch(() => ({}))) as {
    data?: { runId?: string }
    error?: string
    code?: string
  }
  if (res.status !== 200 || !json.data?.runId) {
    return {
      ok: false,
      status: res.status,
      error: json.error ?? `HTTP ${res.status}`,
      ...(json.code ? { code: json.code } : {}),
    }
  }
  return { ok: true, runId: json.data.runId }
}
