/**
 * SecretStorageNotice —— 设置「密钥」页顶部的存储事实（挑刺客户第 4 轮）。
 *
 * 钉住：没配 ENCRYPTION_KEY → 一条「可逆编码存库、不是加密」的警示；鉴权未开启 → 一条
 * 本机模式的说明；两者都到位 → 什么都不说；状态读不到（旧网关 / 出错）→ 也什么都不说
 * （提示层不该因为自己的接口挂了把整页堵住）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

import { SecretStorageNotice } from '@/components/secret-storage-notice'

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

let originalFetch: typeof globalThis.fetch
let calls: string[]
let reply: Response

beforeEach(() => {
  originalFetch = globalThis.fetch
  calls = []
  reply = json(200, { success: true, data: { encryptionConfigured: false, authRequired: false } })
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString()
    calls.push(url)
    if (url === '/api/security/status') return reply
    return json(404, { success: false, error: 'not stubbed' })
  }) as typeof globalThis.fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('SecretStorageNotice', () => {
  it('没配 ENCRYPTION_KEY：贴 key 的地方说清「可逆编码、不是加密」', async () => {
    render(<SecretStorageNotice />)
    const box = await screen.findByTestId('secret-storage-notice')
    expect(box.getAttribute('data-encryption')).toBe('off')
    expect(box.getAttribute('data-auth')).toBe('off')
    expect(screen.getByRole('status').textContent).toContain('不是加密')
    expect(screen.getByRole('status').textContent).toContain('ENCRYPTION_KEY')
    // 鉴权未开启的说明也在（本机模式的缺省，但要让用户知道）
    expect(box.textContent).toContain('GATEWAY_API_KEY')
    expect(calls).toEqual(['/api/security/status'])
  })

  it('加密已配置但鉴权未开启：只说鉴权这一条', async () => {
    reply = json(200, { success: true, data: { encryptionConfigured: true, authRequired: false } })
    render(<SecretStorageNotice />)
    const box = await screen.findByTestId('secret-storage-notice')
    expect(box.getAttribute('data-encryption')).toBe('on')
    expect(screen.queryByRole('status')).toBeNull()
    expect(box.textContent).not.toContain('ENCRYPTION_KEY')
    expect(box.textContent).toContain('GATEWAY_API_KEY')
  })

  it('加密未配置但鉴权已开：只说存储这一条', async () => {
    reply = json(200, { success: true, data: { encryptionConfigured: false, authRequired: true } })
    render(<SecretStorageNotice />)
    const box = await screen.findByTestId('secret-storage-notice')
    expect(box.textContent).toContain('不是加密')
    expect(box.textContent).not.toContain('GATEWAY_API_KEY')
  })

  it('两者都到位：什么都不说', async () => {
    reply = json(200, { success: true, data: { encryptionConfigured: true, authRequired: true } })
    render(<SecretStorageNotice />)
    await waitFor(() => expect(calls).toEqual(['/api/security/status']))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByTestId('secret-storage-notice')).toBeNull()
  })

  it('状态读不到（旧网关 / 出错）：什么都不说，也不抛', async () => {
    reply = json(404, { success: false, error: 'not found' })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<SecretStorageNotice />)
    await waitFor(() => expect(calls).toEqual(['/api/security/status']))
    await new Promise((r) => setTimeout(r, 20))
    expect(screen.queryByTestId('secret-storage-notice')).toBeNull()
    errorSpy.mockRestore()
  })
})
