/**
 * Console BFF: /api/directories/[id]/open —— 用 IDE 或文件管理器打开一个已登记的项目目录（薄代理）。
 *
 * POST 打到网关的 POST /api/v1/directories/:id/open，body 原样透传
 * （`{ opener, reveal? }`）；目录不存在 404、磁盘上已删 410、Docker 400 原样透传。
 */
import { gatewayProxy } from '@/lib/gateway-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const upstream = (_req: Request, { params }: { params: Promise<Record<string, string>> }) =>
  params.then((p) => `/api/v1/directories/${encodeURIComponent(p.id!)}/open`)

export const POST = gatewayProxy('POST', upstream)
