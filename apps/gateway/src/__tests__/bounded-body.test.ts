/**
 * readBodyWithLimit（lib/bounded-body.ts）：按真实字节有界读取请求体。
 *   - 多字节字符跨分片也能正确解码
 *   - 恰好到上限放行、超一个字节拒绝，且拒绝后不再拉后续分片
 */
import { describe, it, expect } from 'vitest'
import { readBodyWithLimit } from '../lib/bounded-body.js'

function streamOf(chunks: Uint8Array[], onPull?: () => void): ReadableStream<Uint8Array> {
  let i = 0
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      onPull?.()
      if (i >= chunks.length) {
        controller.close()
        return
      }
      controller.enqueue(chunks[i++]!)
    },
  })
}

const req = (body: ReadableStream<Uint8Array> | null): Request =>
  new Request('http://localhost/x', { method: 'POST', body, duplex: 'half' } as RequestInit)

describe('readBodyWithLimit', () => {
  it('没有请求体 → 空串', async () => {
    expect(await readBodyWithLimit(req(null), 10)).toEqual({ ok: true, text: '', bytes: 0 })
  })

  it('多字节字符的字节被切在两个分片之间也解码正确', async () => {
    const encoded = new TextEncoder().encode('汉字abc')
    // 「汉」占 3 字节：切在第 2 个字节之后
    const a = encoded.slice(0, 2)
    const b = encoded.slice(2)
    expect(await readBodyWithLimit(req(streamOf([a, b])), 100)).toEqual({
      ok: true,
      text: '汉字abc',
      bytes: encoded.byteLength,
    })
  })

  it('恰好到上限放行；超一个字节拒绝，并且拒绝后不再拉后续分片', async () => {
    const part = new Uint8Array(1000).fill(0x61)
    const exact = await readBodyWithLimit(req(streamOf([part, part])), 2000)
    expect(exact.ok).toBe(true)

    let pulls = 0
    const over = await readBodyWithLimit(
      req(streamOf([part, part, part, part], () => void pulls++)),
      2000,
    )
    expect(over).toEqual({ ok: false, bytes: 3000 })
    // 第三片越线即停：第四片没有被拉（ReadableStream 会预拉一片，所以是 ≤ 4 而不是恒等于 3）
    expect(pulls).toBeLessThanOrEqual(4)
  })
})
