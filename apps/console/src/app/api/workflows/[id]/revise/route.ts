/**
 * Console → gateway: POST /api/workflows/:id/revise —— 对结果提意见（薄代理）。
 *
 * 打到网关的 `POST /api/v1/workflows/:id/revise`：按意见修改这个流程（旧结构
 * 先存版本快照），信封与状态码原样透传。修改要走一次模型调用（CLI 档几十秒到
 * 几分钟），超时压在网关的 CLI 上限（180s）之上——与 flow-generator 同款。
 */
import { type NextRequest } from 'next/server'
import {
  buildUpstreamUrl,
  fail,
  forwardHeaders,
  logProxyError,
  pipeUpstream,
  WORKFLOW_ID_RE,
} from '@/lib/workflow-proxy'

export const runtime = 'nodejs'

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params
  if (!WORKFLOW_ID_RE.test(id)) {
    return fail(400, 'invalid workflow id')
  }
  const body = await req.text()
  let upstream: Response
  try {
    upstream = await fetch(buildUpstreamUrl(`/${id}/revise`, ''), {
      method: 'POST',
      headers: forwardHeaders(req, true),
      body,
      cache: 'no-store',
      // 网关的模型调用上限 180s，代理层留出余量
      signal: AbortSignal.timeout(200_000),
    })
  } catch (err) {
    logProxyError('revise', err)
    return fail(502, 'gateway unavailable')
  }
  return pipeUpstream(upstream)
}
