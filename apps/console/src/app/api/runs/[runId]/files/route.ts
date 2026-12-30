/**
 * Console BFF: /api/runs/[runId]/files —— 运行期间改动的文件清单（薄代理，
 * 2026-12-26）。前提不满足时网关也回 200（available:false + 原因），原样透传。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', (_req, { params }) =>
  params.then((p) => `/api/v1/runs/${encodeURIComponent(p.runId!)}/files`),
)
