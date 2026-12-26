/**
 * Console BFF: /api/runs/[runId] —— 运行现场页的读取与删除（薄代理）。
 *
 * GET 打到网关的 GET /api/v1/runs/:id（一条运行的元信息，与列表行同形状；
 *     不存在 404 原样透传）。
 * DELETE 打到网关的 DELETE /api/v1/runs/:id（在途 / 待输入回 409 原样透传）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const upstream = (req: Request, { params }: { params: Promise<Record<string, string>> }) =>
  params.then((p) => `/api/v1/runs/${encodeURIComponent(p.runId!)}`)

export const GET = gatewayProxy('GET', upstream)
export const DELETE = gatewayProxy('DELETE', upstream)
