/**
 * 本控制台连接网关用的地址（GET /api/gateway-info）—— Webhook curl 示例的 origin 来源
 * （2026-12-29 产品经理走查第 1 轮 P2-7：示例此前写死 127.0.0.1:8080，桌面版端口让位 /
 * 多开一份网关时复制出去的就是错地址）。只回浏览器能直接打的环回地址：网关在别处
 * （Docker 内部主机名 / 远程机器）回 null，示例继续用占位地址并提醒替换——不暴露内部拓扑。
 */
import { NextResponse } from 'next/server'
import { gatewayUrl } from '@/lib/config'
import { loopbackOriginOf } from '@/lib/gateway-info'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(): Promise<NextResponse> {
  let origin: string | null = null
  try {
    origin = loopbackOriginOf(gatewayUrl())
  } catch {
    origin = null
  }
  return NextResponse.json(
    { success: true, data: { origin } },
    { headers: { 'cache-control': 'no-store' } },
  )
}
