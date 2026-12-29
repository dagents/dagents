/**
 * bounded-body.ts —— 带上限地读请求体（按字节计）。
 *
 * Webhook 入口是公开路径（token 即凭证），限流挡频率不挡大小：此前 `c.req.text()` 先把
 * 整个请求体读进内存、再按 UTF-16 码元数当「字节」比上限——chunked 传输的 CJK 请求体
 * 能把 64KB 的上限放大到约 3 倍（挑刺客户第 4 轮）。这里按真实字节计数，超过上限就停、
 * 不再往内存里攒。
 */

export type BoundedBody = { ok: true; text: string; bytes: number } | { ok: false; bytes: number }

export async function readBodyWithLimit(req: Request, maxBytes: number): Promise<BoundedBody> {
  const body = req.body
  if (!body) return { ok: true, text: '', bytes: 0 }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > maxBytes) {
        // 不再读后面的分片；连接层的收尾交给运行时
        await reader.cancel().catch(() => {})
        return { ok: false, bytes: received }
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, text: new TextDecoder('utf-8').decode(merged), bytes: received }
}
