/**
 * Console BFF: /api/agents/[id]/references —— 删除前的引用预检（薄代理，2026-12-28）。
 * 网关回 `{ references: [{ flowId, flowName, nodeIds, nodeLabels }] }`；与 DELETE 被
 * 409 拦下时的 `references` 同形（网关单源 scanAgentReferences）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', (_req, { params }) =>
  params.then((p) => `/api/v1/agents/${encodeURIComponent(p.id!)}/references`),
)
