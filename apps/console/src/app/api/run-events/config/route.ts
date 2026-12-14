/**
 * Console BFF: GET /api/run-events/config —— 站外 run 事件出口的状态（薄代理）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', '/api/v1/run-events/config')
