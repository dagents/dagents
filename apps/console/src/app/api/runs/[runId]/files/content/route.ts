/**
 * Console BFF: /api/runs/[runId]/files/content?path= —— 读其中一个文件的正文
 * （薄代理，2026-12-26）。查询串原样转给网关；网关的 400 / 404 / 415 原样回。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', (_req, { params }) =>
  params.then((p) => `/api/v1/runs/${encodeURIComponent(p.runId!)}/files/content`),
)
