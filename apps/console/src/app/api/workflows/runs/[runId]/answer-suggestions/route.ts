/**
 * 挂起应答的推荐回答 BFF 透传（2026-12-29）：GET answer-suggestions —— 没有选项的
 * humanInput 挂起，按需生成几条可直接提交的回答（网关存进 checkpoint，之后走缓存）。
 * 薄代理（BFF rule: proxy only）；生成可能要几秒（CLI）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export const GET = gatewayProxy('GET', async (req, { params }) => {
  const { runId } = await params
  void req
  return `/api/v1/workflows/runs/${runId}/answer-suggestions`
})
