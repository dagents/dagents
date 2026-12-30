/**
 * Console BFF: /api/runs/orphans —— 已删流程留下的运行记录（薄代理）。
 *
 * GET 读条数（运行页按钮旁的数字）；DELETE 清除。静态段优先于 /api/runs/[runId]。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = gatewayProxy('GET', '/api/v1/runs/orphans/count')
export const DELETE = gatewayProxy('DELETE', '/api/v1/runs/orphans')
