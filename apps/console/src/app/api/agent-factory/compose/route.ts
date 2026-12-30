/**
 * Console BFF: POST /api/agent-factory/compose
 *
 * Thin proxy to the gateway's agent-factory pipeline（POST /api/v1/agent-factory/
 * compose）：圈选 roster 解析（库成员自动启用）、协作方案生成（CLI 优先）、
 * 确定性 FlowData 编译全部在网关侧。BFF 只做超时保护与 422 校验错误的
 * 人类可读折叠（BFF rule: proxy only；Provider API keys 不进浏览器）。
 */
import { type NextRequest, NextResponse } from 'next/server'
import { gatewayUrl } from '@/lib/config'
import { resolveRunId } from '@/lib/run-id'
import { forwardSessionHeaders } from '@/lib/proxy-headers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function errorResponse(status: number, message: string): Response {
  return NextResponse.json({ success: false, error: message, message }, { status })
}

export async function POST(req: NextRequest): Promise<Response> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return errorResponse(400, '请求体不是合法 JSON')
  }

  const runId = resolveRunId(req.headers.get('x-run-id'))
  const headers = forwardSessionHeaders(req, runId, true)

  let upstream: Response
  try {
    upstream = await fetch(`${gatewayUrl()}/api/v1/agent-factory/compose`, {
      method: 'POST',
      headers,
      // 与 flow-generator BFF 同预算：CLI 实跑可能需要 1-3 分钟
      signal: AbortSignal.timeout(200_000),
      body: JSON.stringify(body),
    })
  } catch {
    return errorResponse(502, '协作方案服务不可达（网关超时），请稍后重试')
  }

  if (!upstream.ok) {
    const detail = (await upstream.json().catch(() => undefined)) as
      { error?: string; validationErrors?: string[] } | undefined
    const validationErrors = detail?.validationErrors ?? []
    if (upstream.status === 422) {
      const errs = validationErrors.join('；')
      return errorResponse(
        422,
        `协作方案未通过校验（已自动修复一轮）${errs ? `：${errs}` : ''}，请调整任务描述重试`,
      )
    }
    if (upstream.status === 400) return errorResponse(400, detail?.error ?? '请求无效，请重试')
    return errorResponse(502, detail?.error ?? '协作方案生成失败，请稍后重试')
  }

  const bodyText = await upstream.text()
  return new NextResponse(bodyText, {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}
