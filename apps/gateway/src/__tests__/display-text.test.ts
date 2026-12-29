/**
 * 名字字段的 bidi 控制符卫生（挑刺客户第 4 轮 #9）：评审者建了一个名字里带 U+202E
 * 的流程，首页把它渲染成另一副样子（「evil」显示成「live」）。这里钉住：
 * ①纯函数：剥什么 / 不剥什么（阿拉伯文、ZWJ emoji 序列、ZWNJ 原样保留）；
 * ②zod 模式：先剥再验长度、剥完为空按空名字拒绝、允许空的字段（定时名）剥完为空照收；
 * ③路由：建流程 / 改流程的名字与节点标签落库前被剥，读回来是干净的。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import {
  displayNameSchema,
  hasDisplayNameJunk,
  sanitizeDisplayName,
  sanitizeFlowJson,
  sanitizeFlowLabels,
} from '../lib/display-text.js'

const RLO = '\u202E' // RIGHT-TO-LEFT OVERRIDE
const PDF = '\u202C' // POP DIRECTIONAL FORMATTING
const RLI = '\u2067' // RIGHT-TO-LEFT ISOLATE
const PDI = '\u2069' // POP DIRECTIONAL ISOLATE
const LRE = '\u202A'
const LRM = '\u200E'
const ALM = '\u061C'
const ZWJ = '\u200D'
const ZWNJ = '\u200C'

describe('sanitizeDisplayName', () => {
  it('剥掉嵌入 / 覆盖 / 隔离 / 弹出与方向标记、控制字符', () => {
    expect(sanitizeDisplayName(`critic-r4-${RLO}evil${PDF}名字`)).toBe('critic-r4-evil名字')
    expect(sanitizeDisplayName(`a${LRE}b${PDF}c`)).toBe('abc')
    expect(sanitizeDisplayName(`x${RLI}y${PDI}z`)).toBe('xyz')
    expect(sanitizeDisplayName(`a${LRM}b${ALM}c`)).toBe('abc')
    expect(sanitizeDisplayName('bel\x07lesc\x1bdel\x7fc1\x9d')).toBe('bellescdelc1')
    expect(hasDisplayNameJunk(`ok${RLO}`)).toBe(true)
    expect(hasDisplayNameJunk('ok')).toBe(false)
  })

  it('可见字符与正字法用到的零宽符原样保留', () => {
    const arabic = 'مساعد التدقيق' // 阿拉伯文从右往左排是浏览器 bidi 算法的事，不是控制符
    expect(sanitizeDisplayName(arabic)).toBe(arabic)
    const emoji = `评审👨‍👩‍👧组` // ZWJ 序列
    expect(sanitizeDisplayName(emoji)).toBe(emoji)
    const persian = 'میرسد' // ZWNJ 正字法
    expect(sanitizeDisplayName(persian)).toBe(persian)
    expect(ZWJ + ZWNJ).toHaveLength(2) // 字面量本身没被改
    expect(sanitizeDisplayName('普通名字 with spaces & (parens)')).toBe(
      '普通名字 with spaces & (parens)',
    )
  })

  it('没有需要剥的：返回同一个字符串（不白复制）', () => {
    const s = 'clean-name'
    expect(sanitizeDisplayName(s)).toBe(s)
  })
})

describe('sanitizeFlowLabels / sanitizeFlowJson', () => {
  const flow = {
    nodes: [
      {
        id: 'a',
        type: 'llm',
        data: { label: `胜${RLO}利${PDF}`, prompt: `保留 ${RLO}` },
        position: { x: 0, y: 0 },
      },
      { id: 'b', type: 'llm', data: { label: '干净' } },
      { id: 'c', type: 'llm', data: {} },
      { id: 'd' },
    ],
    edges: [{ id: 'e1', source: 'a', target: 'b' }],
    viewport: { x: 0, y: 0, zoom: 1 },
  }

  it('只动 nodes[].data.label，别的一字不改（提示词里的控制符不归名字卫生管）', () => {
    const next = sanitizeFlowLabels(flow)
    expect(next).not.toBe(flow)
    expect((next as any).nodes[0].data.label).toBe('胜利')
    expect((next as any).nodes[0].data.prompt).toBe(`保留 ${RLO}`)
    expect((next as any).nodes[1]).toBe(flow.nodes[1]!) // 没变的节点是原对象
    expect((next as any).edges).toBe(flow.edges)
    expect((next as any).viewport).toBe(flow.viewport)
    expect((flow.nodes[0]!.data as { label: string }).label).toBe(`胜${RLO}利${PDF}`) // 不改入参
  })

  it('没有节点标签要剥：返回原对象', () => {
    const clean = { nodes: [{ id: 'a', data: { label: 'ok' } }], edges: [] }
    expect(sanitizeFlowLabels(clean)).toBe(clean)
    expect(sanitizeFlowLabels(null)).toBe(null)
    expect(sanitizeFlowLabels([1, 2])).toEqual([1, 2])
    expect(sanitizeFlowLabels({ nodes: 'nope' })).toEqual({ nodes: 'nope' })
  })

  it('JSON 形态：有变化才重新序列化，没有就原样返回；坏 JSON 原样透传', () => {
    const dirty = JSON.stringify(flow)
    const out = sanitizeFlowJson(dirty)
    expect(out).not.toBe(dirty)
    expect(JSON.parse(out).nodes[0].data.label).toBe('胜利')
    const clean = JSON.stringify({ nodes: [{ id: 'a', data: { label: 'ok' } }], edges: [] })
    expect(sanitizeFlowJson(clean)).toBe(clean)
    expect(sanitizeFlowJson('{not json')).toBe('{not json')
  })
})

describe('displayNameSchema', () => {
  it('先剥再验长度：128 个字 + 控制符不超限；剥完为空 = 空名字', () => {
    const schema = displayNameSchema({ max: 8 })
    expect(schema.safeParse(`abc${RLO}${PDF}def`).data).toBe('abcdef')
    expect(schema.safeParse(`1234567${RLO}8`)).toMatchObject({ success: true, data: '12345678' })
    const tooLong = displayNameSchema({ max: 8 }).safeParse('123456789')
    expect(tooLong.success).toBe(false)
    expect(schema.safeParse(`${RLO}${PDF}`).success).toBe(false)
    expect(schema.safeParse('').success).toBe(false)
  })

  it('allowEmpty + trim：定时名本来就允许为空', () => {
    const schema = displayNameSchema({ max: 8, trim: true, allowEmpty: true })
    expect(schema.safeParse(`  每天 ${RLO}`)).toMatchObject({ success: true, data: '每天' })
    expect(schema.safeParse(`${RLO}${PDF}`).data).toBe('')
    expect(schema.safeParse(undefined).success).toBe(false)
  })

  it('缺省不带 max（流程名 / Provider 名此前就没有上限）', () => {
    const long = 'x'.repeat(500)
    expect(displayNameSchema().safeParse(long).data).toBe(long)
  })
})

describe('路由：流程名与节点标签落库前被剥', () => {
  let FLOW = ''
  const json = async (res: Response) => (await res.json()) as Record<string, any>
  const call = (method: string, path: string, body?: unknown): Promise<Response> =>
    Promise.resolve(
      app.request(path, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      }),
    )

  beforeAll(async () => {
    if (!AppDataSource.isInitialized) await AppDataSource.initialize()
    assertTestDatabase(AppDataSource)
  })
  afterAll(async () => {
    if (FLOW) await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [FLOW]).catch(() => {})
    if (AppDataSource.isInitialized) await AppDataSource.destroy()
  })

  it('POST /workflows：名字与标签都干净，审计明细里也是干净的名字', async () => {
    const res = await call('POST', '/api/v1/workflows', {
      name: `critic-r4-${RLO}evil${PDF}名字`,
      flowData: {
        nodes: [
          { id: 'a', type: 'llm', data: { label: `节${RLO}点${PDF}` }, position: { x: 0, y: 0 } },
        ],
        edges: [],
      },
    })
    expect([200, 201]).toContain(res.status)
    const data = (await json(res)).data
    FLOW = data.flow.id
    expect(data.flow.name).toBe('critic-r4-evil名字')
    expect(data.flow.flowData.nodes[0].data.label).toBe('节点')
  })

  it('PUT /workflows：改名与改标签同样被剥', async () => {
    const res = await call('PUT', `/api/v1/workflows/${FLOW}`, {
      name: `改${RLO}名${PDF}`,
      flowData: {
        nodes: [
          { id: 'a', type: 'llm', data: { label: `新${RLI}标签${PDI}` }, position: { x: 0, y: 0 } },
        ],
        edges: [],
      },
    })
    expect(res.status).toBe(200)
    const data = (await json(res)).data
    expect(data.flow.name).toBe('改名')
    expect(data.flow.flowData.nodes[0].data.label).toBe('新标签')
    const row = await runQuery<{
      name: string
      flow_data: { nodes: { data: { label: string } }[] }
    }>(`SELECT name, flow_data FROM flows WHERE id = $1::uuid`, [FLOW])
    expect(row.records[0].name).toBe('改名')
    expect(row.records[0].flow_data.nodes[0].data.label).toBe('新标签')
  })

  it('名字全是控制符 → 400（空名字）', async () => {
    const res = await call('POST', '/api/v1/workflows', {
      name: `${RLO}${PDF}`,
      flowData: { nodes: [], edges: [] },
    })
    expect(res.status).toBe(400)
  })

  it('定时名：控制符被剥、空名照收', async () => {
    const created = await call('POST', `/api/v1/workflows/${FLOW}/schedules`, {
      name: `每${RLO}天${PDF}`,
      cron: '0 9 * * *',
    })
    expect(created.status).toBe(201)
    const row = (await json(created)).data.schedule
    expect(row.name).toBe('每天')
    const empty = await call('POST', `/api/v1/workflows/${FLOW}/schedules`, {
      name: `${RLO}${PDF}`,
      cron: '0 10 * * *',
    })
    expect(empty.status).toBe(201)
    expect((await json(empty)).data.schedule.name).toBe('')
    await runQuery(`DELETE FROM flow_schedules WHERE flow_id = $1::uuid`, [FLOW])
  })
})
