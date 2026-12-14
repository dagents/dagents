/**
 * 「一句话生成」与智能体工厂共用的引擎调用（`defaultGenerateDeps.callEngine`）
 * 走产品缺省思考档位（案例盈利轮 R9）。
 *
 * 生成本身是「读提示、出一份结构化文本」——与内容类节点同一类工作。运行时默认档
 * 实测「一句话生成」一次 214 秒，交互式等不起；结构由校验 + 修复循环把关，不靠
 * 长推理。HTTP provider 路径不认这个参数，不传。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const cli = vi.hoisted(() => ({ chat: vi.fn().mockResolvedValue({ text: 'ok' }) }))
const http = vi.hoisted(() => ({ chat: vi.fn().mockResolvedValue({ text: 'ok' }) }))

vi.mock('@dagents/db', () => ({
  runQuery: vi.fn().mockResolvedValue({
    records: [{ name: 'Architect', kind: 'claude', instructions: '你是架构师' }],
    affected: 1,
  }),
}))
vi.mock('../routes/workflow-clients.js', () => ({
  createCliLlmClient: vi.fn(() => cli),
  createLlmClient: vi.fn(() => http),
}))

import { defaultGenerateDeps } from '../routes/flow-generator.js'

const messages = [{ role: 'user', content: '生成一个流程' }]

describe('defaultGenerateDeps.callEngine —— 生成调用用产品缺省档位 medium', () => {
  beforeEach(() => {
    cli.chat.mockClear()
    http.chat.mockClear()
  })

  it('auto（CLI 优先）：CLI 调用带 thinkingLevel medium', async () => {
    const out = await defaultGenerateDeps.callEngine({ kind: 'auto' }, messages)
    expect(out).toEqual({ text: 'ok', engineUsed: 'cli' })
    expect(cli.chat).toHaveBeenCalledTimes(1)
    expect(cli.chat.mock.calls[0]![0]).toMatchObject({
      model: '',
      messages,
      thinkingLevel: 'medium',
    })
  })

  it('agent 引擎：人格作为 system 消息在前，同样带 medium', async () => {
    await defaultGenerateDeps.callEngine(
      { kind: 'agent', agentId: '00000000-0000-4000-8000-000000000001' },
      messages,
    )
    const params = cli.chat.mock.calls[0]![0]
    expect(params.thinkingLevel).toBe('medium')
    expect(params.messages[0]).toEqual({ role: 'system', content: '你是架构师' })
    expect(params.messages[1]).toEqual(messages[0])
  })

  it('provider 引擎（HTTP）：不传档位——HTTP 路径不认这个参数', async () => {
    await defaultGenerateDeps.callEngine(
      { kind: 'provider', providerId: 'p1', model: 'm1' },
      messages,
    )
    expect(cli.chat).not.toHaveBeenCalled()
    expect(http.chat.mock.calls[0]![0]).toMatchObject({ model: 'm1', temperature: 0.7 })
    expect('thinkingLevel' in http.chat.mock.calls[0]![0]).toBe(false)
  })
})
