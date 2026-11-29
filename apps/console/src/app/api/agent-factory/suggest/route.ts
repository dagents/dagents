/**
 * Console BFF: POST /api/agent-factory/suggest
 *
 * Thin proxy to gateway POST /api/v1/agent-factory/suggest（AI 点将：任务 →
 * 从人格库+已启用 agent 里点一批干将）。与 compose 同款超时保护与 422 折叠。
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

  const headers = forwardSessionHeaders(req, resolveRunId(req.headers.get('x-run-id')), true)

  let upstream: Response
  try {
    upstream = await fetch(`${gatewayUrl()}/api/v1/agent-factory/suggest`, {
      method: 'POST',
      headers,
      // CLI 实跑可能需要数十秒到数分钟
      signal: AbortSignal.timeout(200_000),
      body: JSON.stringify(body),
    })
  } catch {
    return errorResponse(502, 'AI 点将服务不可达（网关超时），请稍后重试')
  }

  if (!upstream.ok) {
    const detail = (await upstream.json().catch(() => undefined)) as
      { error?: string; validationErrors?: string[] } | undefined
    const validationErrors = detail?.validationErrors ?? []
    if (upstream.status === 422) {
      const errs = validationErrors.join('；')
      return errorResponse(422, `AI 点将未成功${errs ? `：${errs}` : ''}，请换个任务描述重试`)
    }
    if (upstream.status === 400) return errorResponse(400, detail?.error ?? '请求无效，请重试')
    return errorResponse(502, detail?.error ?? 'AI 点将失败，请稍后重试')
  }

  const bodyText = await upstream.text()
  return new NextResponse(bodyText, {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}
