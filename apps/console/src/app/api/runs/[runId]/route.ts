/**
 * Console BFF: /api/runs/[runId] —— 删除一条运行记录（薄代理）。
 *
 * DELETE 打到网关的 DELETE /api/v1/runs/:id（在途 / 待输入回 409 原样透传）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const DELETE = gatewayProxy('DELETE', (req, { params }) =>
  params.then((p) => `/api/v1/runs/${encodeURIComponent(p.runId!)}`),
)
