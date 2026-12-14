/**
 * Console BFF: POST /api/run-events/test —— 向站外出口投一条测试事件（薄代理）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const POST = gatewayProxy('POST', '/api/v1/run-events/test')
