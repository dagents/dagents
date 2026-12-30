/**
 * Console BFF: /api/runs/[runId]/result —— 运行页行内看产出（薄代理）。
 *
 * GET 读一次运行的终稿与产出清单（不带过程）；全文与逐节点细节仍在画布。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', (req, { params }) =>
  params.then((p) => `/api/v1/runs/${encodeURIComponent(p.runId!)}/result`),
)
