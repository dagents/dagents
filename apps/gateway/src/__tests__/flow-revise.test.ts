/**
 * 按意见修改（2026-12-26：说需求 → 直接出结果 → 对结果提意见）。
 *
 *   管线 reviseFlow（可注入引擎，与生成同一条线）：
 *     改了 → revised（没改的节点用原对象回填，图按拓扑重排）
 *     没改 → unchanged（不存空版本）
 *     校验不过 → 修复一轮 → 仍不过则 failed(validation)；引擎抛错 → failed(llm)
 *     流程大到不该让模型重抄 → failed(too_large)，根本不调引擎
 *   路由 POST /workflows/:id/revise（打真库 dagents_gw_test，自插自清）：
 *     旧结构先存版本快照（可回滚）→ 写新结构 → 审计；任何失败分支流程一字不动；
 *     basedOnRunId 必须是本流程的运行，它的产出会喂给模型。
 *
 * 引擎用替身：`defaultGenerateDeps.callEngine` 是导出对象上的方法，reviseFlow 的
 * 缺省依赖在调用时才取它——spyOn 即可让路由测试走**真管线 + 假模型**。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { app } from '../app.js'
import {
  REVISE_RULES,
  buildReviseUserMessage,
  defaultGenerateDeps,
  flowForPrompt,
  normalizeToCanonicalFlow,
  parseReviseOutput,
  preserveUnchangedNodes,
  reviseFlow,
  sameGraph,
  type ReviseFlowResult,
} from '../routes/flow-generator.js'

// 审计用替身捕获（audit.test.ts 会把共享库里的 audit_log 整表删掉重建，真写再读会凭空少一行）
const auditSpy = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../audit.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../audit.js')>()
  return { ...actual, recordAudit: auditSpy }
})

// ── fixtures ──────────────────────────────────────────────────────────────

/** 现有流程：start → 撰写（LLM）→ 回复。节点带自定义字段，验证「没改的原样保留」。 */
function currentFlow() {
  return {
    nodes: [
      {
        id: 'start',
        type: 'customNode',
        position: { x: 0, y: 0 },
        data: { name: 'startAgentflow' },
      },
      {
        id: 'writer',
        type: 'customNode',
        position: { x: 300, y: 0 },
        data: {
          name: 'llmAgentflow',
          label: '撰写',
          model: '',
          systemPrompt: '写一份详细报告',
          thinkingLevel: 'medium',
          inputs: { systemPrompt: '写一份详细报告', thinkingLevel: 'medium' },
        },
      },
      {
        id: 'reply',
        type: 'customNode',
        position: { x: 600, y: 0 },
        data: { name: 'directReplyAgentflow', label: '回复', content: '{{writer.output}}' },
      },
    ],
    edges: [
      { id: 'e1', source: 'start', target: 'writer' },
      { id: 'e2', source: 'writer', target: 'reply' },
    ],
  }
}

/** 模型改了 writer 的指令（只改这一个节点），并给了一条改动说明。 */
function revisedOutput(): string {
  const flow = currentFlow() as ReturnType<typeof currentFlow>
  const writer = flow.nodes[1]!.data as Record<string, unknown>
  writer.systemPrompt = '写一份 500 字以内的摘要'
  ;(writer.inputs as Record<string, unknown>).systemPrompt = '写一份 500 字以内的摘要'
  return JSON.stringify({ flow, changes: ['把「撰写」节点改成 500 字以内的摘要'] })
}

function makeDeps(reply: () => string) {
  const calls: Array<{ role: string; content: string }[]> = []
  const deps = {
    loadAgents: async () => [],
    loadSkills: async () => [],
    callEngine: async (_engine: unknown, messages: { role: string; content: string }[]) => {
      calls.push(messages)
      return { text: reply(), engineUsed: 'test-engine' }
    },
  }
  return { deps, calls }
}

const opts = () => ({
  flowId: randomUUID(),
  flowName: '给我一份竞品对比报告',
  currentFlow: currentFlow() as never,
  feedback: '太长了，压到 500 字以内',
  resultText: '# 报告\n（三千字……）',
})

// ── 纯函数 ────────────────────────────────────────────────────────────────

describe('按意见修改 · 纯函数', () => {
  it('flowForPrompt：去掉坐标，节点配置原样带全', () => {
    const json = flowForPrompt(currentFlow() as never)
    expect(json).not.toContain('"position"')
    expect(JSON.parse(json).nodes[1]).toEqual({ id: 'writer', data: currentFlow().nodes[1]!.data })
  })

  it('buildReviseUserMessage：原始需求 / 当前流程 / 上次结果 / 意见 四段带标题；没有结果时说明是失败了', () => {
    const msg = buildReviseUserMessage({
      request: '要一份报告',
      flowJson: '{"nodes":[]}',
      resultText: '结果正文',
      feedback: '短一点',
    })
    for (const part of [
      '## 用户的原始需求\n要一份报告',
      '{"nodes":[]}',
      '## 上一次运行得到的结果\n结果正文',
      '## 用户对结果的反馈\n短一点',
    ]) {
      expect(msg).toContain(part)
    }
    expect(
      buildReviseUserMessage({ request: 'x', flowJson: '{}', resultText: null, feedback: 'y' }),
    ).toContain('没有产出')
  })

  it('parseReviseOutput：包一层的 { flow, changes } / 直接输出流程 / 非法输出', () => {
    const flow = currentFlow()
    const fenced = `\`\`\`json\n${JSON.stringify({ flow, changes: [' 改了撰写 ', '', 42] })}\n\`\`\``
    const wrapped = parseReviseOutput(`好的：\n${fenced}`)
    expect(wrapped).toEqual({ flow, changes: ['改了撰写'] })
    const bare = parseReviseOutput(JSON.stringify(flow))
    expect(bare).toEqual({ flow, changes: [] })
    expect(parseReviseOutput('{"changes":["x"]}')).toEqual({
      errors: ['JSON 里没有可用的 flow.nodes'],
    })
    expect(parseReviseOutput('{"flow":{"edges":[]},"changes":[]}')).toEqual({
      errors: ['JSON 里没有可用的 flow.nodes'],
    })
    expect(parseReviseOutput('完全不是 JSON')).toEqual({
      errors: ['模型输出中找不到可解析的 JSON'],
    })
  })

  it('preserveUnchangedNodes：没改的节点换回原对象（data 引用不变），改了的记进 changedNodeIds', () => {
    const current: ReturnType<typeof currentFlow> = currentFlow()
    const { flowData: reworked } = normalizeToCanonicalFlow(JSON.parse(revisedOutput()).flow)
    // 归一会给 start / 回复补 label 缺省值——原流程没有这些字段，不能因此算「改了」
    expect(reworked.nodes[0]!.data.label).toBe('startAgentflow')
    const out = preserveUnchangedNodes(current, reworked)
    expect(out.flowData.nodes[0]!.data).toBe(current.nodes[0]!.data)
    expect(out.flowData.nodes[2]!.data).toBe(current.nodes[2]!.data)
    expect(out.flowData.nodes[0]!.position).toEqual(reworked.nodes[0]!.position)
    expect(out.flowData.nodes[1]!.data.systemPrompt).toBe('写一份 500 字以内的摘要')
    expect(out.changedNodeIds).toEqual(['writer'])
  })

  it('sameGraph：只看节点 id + 配置与连线，不看坐标与节点顺序', () => {
    const a = currentFlow() as never
    const shuffled = {
      nodes: [...currentFlow().nodes].reverse().map((n, i) => ({ ...n, position: { x: i, y: i } })),
      edges: currentFlow().edges,
    }
    expect(sameGraph(a, shuffled as never)).toBe(true)
    const edgesShuffled = { nodes: currentFlow().nodes, edges: [...currentFlow().edges].reverse() }
    expect(sameGraph(a, edgesShuffled as never)).toBe(true)
    expect(sameGraph(a, JSON.parse(revisedOutput()).flow)).toBe(false)
    const extraNode = {
      nodes: [...currentFlow().nodes, currentFlow().nodes[0]],
      edges: currentFlow().edges,
    }
    expect(sameGraph(a, extraNode as never)).toBe(false)
    const rewired = {
      nodes: currentFlow().nodes,
      edges: [{ ...currentFlow().edges[0]!, target: 'reply' }, currentFlow().edges[1]!],
    }
    expect(sameGraph(a, rewired as never)).toBe(false)
  })
})

// ── 管线 ──────────────────────────────────────────────────────────────────

describe('reviseFlow（管线，引擎可注入）', () => {
  it('改了：revised——图按拓扑重排，带上改动说明；提示里有生成规则 + 修改规则 + 意见 + 上次结果', async () => {
    const { deps, calls } = makeDeps(revisedOutput)
    const o = opts()
    const result: ReviseFlowResult = await reviseFlow(o as never, deps)
    expect(result.status).toBe('revised')
    if (result.status !== 'revised') return
    expect(result.changes).toEqual(['把「撰写」节点改成 500 字以内的摘要'])
    expect(result.engineUsed).toBe('test-engine')
    const writer = result.flowData.nodes.find((n) => n.id === 'writer')!
    expect(writer.data.systemPrompt).toBe('写一份 500 字以内的摘要')
    // 没改的两个节点原样保留（data 就是原对象）——重跑时暖缓存按输入哈希命中
    const current = o.currentFlow as ReturnType<typeof currentFlow>
    expect(result.flowData.nodes.find((n) => n.id === 'start')!.data).toBe(current.nodes[0]!.data)
    expect(result.flowData.nodes.find((n) => n.id === 'reply')!.data).toBe(current.nodes[2]!.data)
    expect(result.changedNodeIds).toEqual(['writer'])

    const [system, user] = calls[0]!
    expect(system.content).toContain(REVISE_RULES)
    expect(system.content.length).toBeGreaterThan(REVISE_RULES.length) // 前面还有生成规则
    expect(user.content).toContain('太长了，压到 500 字以内')
    expect(user.content).toContain('（三千字……）')
    expect(user.content).toContain('给我一份竞品对比报告')
  })

  it('没改：unchanged（模型原样输出）——不产新图', async () => {
    const { deps } = makeDeps(() =>
      JSON.stringify({ flow: currentFlow(), changes: ['流程无需修改'] }),
    )
    const result = await reviseFlow(opts() as never, deps)
    expect(result).toMatchObject({ status: 'unchanged', changes: ['流程无需修改'] })
  })

  it('校验不过 → 修复一轮救回来：repairRounds = 1', async () => {
    let round = 0
    const { deps, calls } = makeDeps(() => {
      round += 1
      if (round === 1) {
        // 第一版漏了 start 节点（必填）
        const bad = currentFlow()
        return JSON.stringify({
          flow: { nodes: bad.nodes.slice(1), edges: bad.edges.slice(1) },
          changes: [],
        })
      }
      return revisedOutput()
    })
    const result = await reviseFlow(opts() as never, deps)
    expect(result.status).toBe('revised')
    if (result.status !== 'revised') return
    expect(result.repairRounds).toBe(1)
    expect(calls).toHaveLength(2)
    // 第二轮把结构错误清单喂了回去
    expect(calls[1]!.at(-1)!.content).toContain('start')
  })

  it('校验不过且修不好 → failed(validation)，带校验错误清单', async () => {
    const { deps } = makeDeps(() => JSON.stringify({ flow: { nodes: [], edges: [] }, changes: [] }))
    const result = await reviseFlow(opts() as never, deps)
    expect(result.status).toBe('failed')
    if (result.status !== 'failed') return
    expect(result.stage).toBe('validation')
    expect(result.validationErrors?.length).toBeGreaterThan(0)
  })

  it('引擎抛错 → failed(llm)，原样带出原因', async () => {
    const { deps } = makeDeps(() => {
      throw new Error('rate limit exceeded')
    })
    const result = await reviseFlow(opts() as never, deps)
    expect(result).toMatchObject({
      status: 'failed',
      stage: 'llm',
      error: 'Error: rate limit exceeded',
    })
  })

  it('流程太大 → failed(too_large)，不调引擎', async () => {
    const { deps, calls } = makeDeps(revisedOutput)
    const big = currentFlow() as ReturnType<typeof currentFlow>
    ;(big.nodes[1]!.data as Record<string, unknown>).systemPrompt = 'x'.repeat(70_000)
    const result = await reviseFlow({ ...opts(), currentFlow: big as never }, deps)
    expect(result).toMatchObject({ status: 'failed', stage: 'too_large' })
    expect(calls).toHaveLength(0)
  })
})

// ── 路由（真库） ──────────────────────────────────────────────────────────

const json = async (res: Response) =>
  (await res.json()) as Record<string, any> & { data: Record<string, any> }

describe('POST /workflows/:id/revise（路由，真库）', () => {
  const FLOW = randomUUID()
  const OTHER_FLOW = randomUUID()
  const RUN = randomUUID()
  const OTHER_RUN = randomUUID()

  const post = (path: string, body: unknown): Promise<Response> =>
    Promise.resolve(
      app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )

  const flowDataInDb = async (id: string): Promise<any> => {
    const { records } = await runQuery<{ flow_data: any }>(
      `SELECT flow_data FROM flows WHERE id = $1::uuid`,
      [id],
    )
    return records[0]?.flow_data
  }
  const versionCount = async (id: string): Promise<number> => {
    const { records } = await runQuery<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM flow_versions WHERE flow_id = $1`,
      [id],
    )
    return records[0]?.n ?? 0
  }
  const writerPrompt = (flow: any): string | undefined =>
    flow?.nodes?.find((n: { id: string }) => n.id === 'writer')?.data?.systemPrompt

  beforeAll(async () => {
    if (!AppDataSource.isInitialized) await AppDataSource.initialize()
    assertTestDatabase(AppDataSource)
    await runQuery(
      `INSERT INTO flows (id, name, flow_data) VALUES ($1::uuid, 'revise-probe', $2::jsonb), ($3::uuid, 'revise-other', $2::jsonb)`,
      [FLOW, JSON.stringify(currentFlow()), OTHER_FLOW],
    )
    await runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, source)
       VALUES ($1::uuid, $1, $2, 'completed', '{"input":"x"}'::jsonb, '{"text":"上次的终稿"}'::jsonb, 'canvas'),
              ($3::uuid, $3, $4, 'completed', '{"input":"x"}'::jsonb, '{"text":"别的流程的终稿"}'::jsonb, 'canvas')`,
      [RUN, FLOW, OTHER_RUN, OTHER_FLOW],
    )
  })

  afterAll(async () => {
    await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [[RUN, OTHER_RUN]]).catch(
      () => {},
    )
    await runQuery(`DELETE FROM flow_versions WHERE flow_id = ANY($1::uuid[])`, [
      [FLOW, OTHER_FLOW],
    ]).catch(() => {})
    await runQuery(`DELETE FROM flows WHERE id = ANY($1::uuid[])`, [[FLOW, OTHER_FLOW]]).catch(
      () => {},
    )
    if (AppDataSource.isInitialized) await AppDataSource.destroy()
  })

  beforeEach(() => {
    auditSpy.mockReset()
    vi.restoreAllMocks()
    vi.spyOn(defaultGenerateDeps, 'loadAgents').mockResolvedValue([])
    vi.spyOn(defaultGenerateDeps, 'loadSkills').mockResolvedValue([])
    vi.spyOn(defaultGenerateDeps, 'callEngine').mockResolvedValue({
      text: revisedOutput(),
      engineUsed: 'test-engine',
    })
  })

  it('改了：旧结构进版本快照（可回滚）→ 写新结构 → 审计；响应带改动说明', async () => {
    const res = await post(`/api/v1/workflows/${FLOW}/revise`, {
      feedback: '太长了，压到 500 字以内',
      basedOnRunId: RUN,
    })
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.data).toMatchObject({
      status: 'revised',
      changes: ['把「撰写」节点改成 500 字以内的摘要'],
      changedNodeIds: ['writer'],
      engine: 'test-engine',
      repairRounds: 0,
    })
    expect(
      body.data.flow.flowData.nodes.find((n: { id: string }) => n.id === 'writer').data
        .systemPrompt,
    ).toBe('写一份 500 字以内的摘要')
    expect(writerPrompt(await flowDataInDb(FLOW))).toBe('写一份 500 字以内的摘要')
    // 版本快照里是修改前的结构
    const { records } = await runQuery<{ flow_data: any }>(
      `SELECT flow_data FROM flow_versions WHERE flow_id = $1`,
      [FLOW],
    )
    expect(records).toHaveLength(1)
    expect(writerPrompt(records[0]!.flow_data)).toBe('写一份详细报告')
    expect(auditSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'workflow.revise',
        target: { type: 'workflow', id: FLOW },
        detail: expect.objectContaining({ feedback: '太长了，压到 500 字以内', basedOnRunId: RUN }),
      }),
    )
    // 模型拿到了那次运行的产出
    const messages = vi.mocked(defaultGenerateDeps.callEngine).mock.calls[0]![1]
    expect(messages[1]!.content).toContain('上次的终稿')
  })

  it('没改：unchanged——流程与版本都不动，不审计（含「原流程没有 label」的回归）', async () => {
    // 用另一个没被改过的流程：它的 start / 回复没有 label，归一会补缺省值——
    // 模型原样抄回时不能因此被当成「改了」
    const before = await flowDataInDb(OTHER_FLOW)
    vi.spyOn(defaultGenerateDeps, 'callEngine').mockResolvedValue({
      text: JSON.stringify({ flow: currentFlow(), changes: ['流程无需修改'] }),
      engineUsed: 'test-engine',
    })
    const res = await post(`/api/v1/workflows/${OTHER_FLOW}/revise`, { feedback: '再跑一次就行' })
    expect(res.status).toBe(200)
    expect((await json(res)).data).toMatchObject({ status: 'unchanged', changes: ['流程无需修改'] })
    expect(await flowDataInDb(OTHER_FLOW)).toEqual(before)
    expect(await versionCount(OTHER_FLOW)).toBe(0)
    expect(auditSpy).not.toHaveBeenCalled()
  })

  it('校验不过（422）或模型失败（502）：流程一字不动，不存版本', async () => {
    const before = await flowDataInDb(FLOW)
    const versionsBefore = await versionCount(FLOW)
    vi.spyOn(defaultGenerateDeps, 'callEngine').mockResolvedValue({
      text: JSON.stringify({ flow: { nodes: [], edges: [] }, changes: [] }),
      engineUsed: 'test-engine',
    })
    const bad = await post(`/api/v1/workflows/${FLOW}/revise`, { feedback: '随便' })
    expect(bad.status).toBe(422)
    expect(((await json(bad)) as any).validationErrors.length).toBeGreaterThan(0)

    vi.spyOn(defaultGenerateDeps, 'callEngine').mockRejectedValue(new Error('CLI 挂了'))
    const boom = await post(`/api/v1/workflows/${FLOW}/revise`, { feedback: '随便' })
    expect(boom.status).toBe(502)
    expect(((await json(boom)) as any).error).toContain('CLI 挂了')

    expect(await flowDataInDb(FLOW)).toEqual(before)
    expect(await versionCount(FLOW)).toBe(versionsBefore)
  })

  it('入参守门：流程不存在 404；意见为空 400；运行不存在 404；运行属于别的流程 422——都不调模型', async () => {
    expect((await post(`/api/v1/workflows/${randomUUID()}/revise`, { feedback: 'x' })).status).toBe(
      404,
    )
    expect((await post(`/api/v1/workflows/${FLOW}/revise`, { feedback: '   ' })).status).toBe(400)
    expect(
      (
        await post(`/api/v1/workflows/${FLOW}/revise`, {
          feedback: 'x',
          basedOnRunId: randomUUID(),
        })
      ).status,
    ).toBe(404)
    expect(
      (await post(`/api/v1/workflows/${FLOW}/revise`, { feedback: 'x', basedOnRunId: OTHER_RUN }))
        .status,
    ).toBe(422)
    expect((await post(`/api/v1/workflows/not-a-uuid/revise`, { feedback: 'x' })).status).toBe(400)
    expect(defaultGenerateDeps.callEngine).not.toHaveBeenCalled()
  })
})
