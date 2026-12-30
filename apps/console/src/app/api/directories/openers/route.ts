/**
 * Console BFF: /api/directories/openers —— 这台机器上能用的打开器（薄代理）。
 *
 * GET 打到网关的 GET /api/v1/directories/openers（IDE + 文件管理器；Docker 里为空）。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', '/api/v1/directories/openers')
