/**
 * 挂起应答的推荐回答（2026-12-29）——lib/answer-suggestions 的纯函数与修复循环，
 * 以及 GET /workflows/runs/:runId/answer-suggestions 的契约（打真库 dagents_gw_test，
 * 自插自清；引擎是桩，不碰 CLI）。
 *
 * 钉住：
 *   - 给模型的上下文带流程名 / 起始输入 / 问题；解析容忍围栏与杂文，超长与非字符串进修复轮
 *   - 生成成功 / 一轮修复后成功 / 两轮都不合格（抛错）三种结局都记账（token 已经花了）
 *   - 路由：节点自带 options 不生成；第一次按需生成并写进 checkpoint，第二次走缓存；
 *     不是 awaiting_input → 409 not_awaiting；引擎失败 → 502 suggestion_failed 且
 *     checkpoint 不被改动；同一 run 并发请求只生成一次
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
  type MockInstance,
} from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { computeTopoHash } from '../routes/resume-execution.js'
import {
  SUGGESTION_COUNT,
  SUGGESTION_MAX_CHARS,
  answerSuggestionDeps,
  buildSuggestionMessages,
  generateAnswerSuggestions,
  parseSuggestions,
  readStoredSuggestions,
  resetSuggestionInFlightForTests,
  suggestionsInFlight,
} from '../lib/answer-suggestions.js'

const FLOW_DATA = {
  nodes: [{ id: 'a', type: 'customNode', data: { name: 'nodeA' } }],
  edges: [],
}
const GOOD = { suggestions: ['省事版：姓名李明；简约风', '作品集为主；活泼', '博客为主；专业'] }

function usage(cost = 0.002) {
  return { inputTokens: 120, outputTokens: 80, totalTokens: 200, cost } as never
}

const valueOf = (text: string): string[] => {
  const v = parseSuggestions(text)
  if (!v.ok) throw new Error(`should parse: ${v.errors.join('; ')}`)
  return v.value
}
const errorsOf = (text: string): string[] => {
  const v = parseSuggestions(text)
  return v.ok ? [] : v.errors
}

describe('answer-suggestions · 纯函数', () => {
  it('上下文：流程名 / 起始输入 / 问题都在 user 消息里；超长输入截断', () => {
    const msgs = buildSuggestionMessages({
      prompt: '请提供姓名、职业与风格偏好',
      flowName: '做一个个人网站',
      runInput: `做一个个人网站吧${'很长的要求'.repeat(600)}`,
    })
    expect(msgs[0]!.role).toBe('system')
    expect(msgs[0]!.content).toContain(String(SUGGESTION_COUNT))
    const user = msgs[1]!.content
    expect(user).toContain('工作流：做一个个人网站')
    expect(user).toContain('节点向用户提出的问题：请提供姓名、职业与风格偏好')
    expect(user).toContain('…')
    expect(user.length).toBeLessThan(5000)
    // 没有流程名 / 起始输入时不出空标题
    const bare = buildSuggestionMessages({ prompt: '问题' })
    expect(bare[1]!.content).toBe('节点向用户提出的问题：问题')
  })

  it('解析：围栏 JSON / 前后杂文都认；trim；最多取 SUGGESTION_COUNT 条', () => {
    expect(valueOf('```json\n{"suggestions":[" a ","b","c","d"]}\n```')).toEqual(['a', 'b', 'c'])
    expect(valueOf('好的：{"suggestions":["x"]} 以上')).toEqual(['x'])
    expect(SUGGESTION_COUNT).toBe(3)
  })

  it('解析：不合格给出能喂回修复轮的错误清单', () => {
    expect(errorsOf('{"answers":[]}')[0]).toMatch(/字符串数组/)
    expect(errorsOf('{"suggestions":"nope"}')[0]).toMatch(/字符串数组/)
    expect(errorsOf('{"suggestions":["ok", 42, ""]}')).toEqual([
      '第 2 条不是非空字符串',
      '第 3 条不是非空字符串',
    ])
    expect(errorsOf(`{"suggestions":["${'长'.repeat(SUGGESTION_MAX_CHARS + 1)}"]}`)[0]).toMatch(
      /超过 300 字/,
    )
    expect(errorsOf('{"suggestions":[]}')[0]).toMatch(/一条推荐都没有/)
    expect(errorsOf('完全不是 JSON')).toHaveLength(1)
  })

  it('读侧归一：存过的形状不对当没有（下次重新生成）', () => {
    expect(readStoredSuggestions(['a', 'b'])).toEqual(['a', 'b'])
    expect(readStoredSuggestions(['a', 1, '', null])).toEqual(['a'])
    expect(readStoredSuggestions([])).toBeNull()
    expect(readStoredSuggestions('x')).toBeNull()
    expect(readStoredSuggestions(undefined)).toBeNull()
  })

  it('并发去重：同一 run 同时来两发只跑一次', async () => {
    resetSuggestionInFlightForTests()
    const start = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 5))
      return ['a']
    })
    const [x, y] = await Promise.all([
      suggestionsInFlight('r1', start),
      suggestionsInFlight('r1', start),
    ])
    expect(x).toEqual(['a'])
    expect(y).toEqual(['a'])
    expect(start).toHaveBeenCalledTimes(1)
    // 落定后再来一发会重新跑
    await suggestionsInFlight('r1', start)
    expect(start).toHaveBeenCalledTimes(2)
  })
})

describe('answer-suggestions · 生成 + 修复 + 记账', () => {
  const acc = { runId: '11111111-1111-4111-8111-111111111111', flowId: 'f' }

  it('一次成功：返回推荐、记一笔用量（带成本与模型）', async () => {
    const callEngine = vi.fn(async () => ({
      text: JSON.stringify(GOOD),
      engineUsed: 'cli',
      usage: usage(),
      model: 'claude-x',
    }))
    const recordUsage = vi.fn(async () => {})
    const out = await generateAnswerSuggestions({ prompt: 'q' }, acc, { callEngine, recordUsage })
    expect(out).toEqual(GOOD.suggestions)
    expect(callEngine).toHaveBeenCalledTimes(1)
    expect(recordUsage).toHaveBeenCalledWith({
      runId: acc.runId,
      flowId: acc.flowId,
      model: 'claude-x',
      usage: usage(),
      cost: 0.002,
    })
  })

  it('首轮不合格 → 带错误清单修复一轮 → 成功', async () => {
    const texts = [JSON.stringify({ suggestions: [42] }), JSON.stringify(GOOD)]
    let i = 0
    const callEngine = vi.fn(async () => ({ text: texts[i++]!, engineUsed: 'cli' }))
    const recordUsage = vi.fn(async () => {})
    const out = await generateAnswerSuggestions({ prompt: 'q' }, acc, { callEngine, recordUsage })
    expect(out).toEqual(GOOD.suggestions)
    expect(callEngine).toHaveBeenCalledTimes(2)
  })

  it('两轮都不合格 → 抛错（调用方 fail-open），用量照记', async () => {
    const callEngine = vi.fn(async () => ({
      text: '不是 JSON',
      engineUsed: 'cli',
      usage: usage(),
    }))
    const recordUsage = vi.fn(async () => {})
    await expect(
      generateAnswerSuggestions({ prompt: 'q' }, acc, { callEngine, recordUsage }),
    ).rejects.toThrow(/没给出合格的推荐/)
    expect(recordUsage).toHaveBeenCalledTimes(1)
  })

  it('记账失败不反噬（推荐照样返回）', async () => {
    const callEngine = vi.fn(async () => ({
      text: JSON.stringify(GOOD),
      engineUsed: 'cli',
      usage: usage(),
    }))
    const recordUsage = vi.fn(async () => {
      throw new Error('db down')
    })
    const out = await generateAnswerSuggestions({ prompt: 'q' }, acc, { callEngine, recordUsage })
    expect(out).toHaveLength(3)
  })
})

describe('GET /workflows/runs/:runId/answer-suggestions', () => {
  const FLOW_ID = randomUUID()
  const RUN_FREE = randomUUID()
  const RUN_OPTIONS = randomUUID()
  const RUN_RESUMABLE = randomUUID()
  /** 单独一条给「模型失败」用：失败用例不能被前面用例存下的推荐命中缓存。 */
  const RUN_FAIL = randomUUID()
  /** 单独一条给「?model= 指定 provider」用。 */
  const RUN_MODEL = randomUUID()
  const RUN_UNKNOWN = randomUUID()
  const ALL_RUNS = [RUN_FREE, RUN_OPTIONS, RUN_RESUMABLE, RUN_FAIL, RUN_MODEL]
  const PROMPT_FREE = '请提供姓名、职业与风格偏好'
  const json = async (res: Response): Promise<Record<string, any>> =>
    (await res.json()) as Record<string, any>
  const get = (runId: string) => app.request(`/api/v1/workflows/runs/${runId}/answer-suggestions`)

  beforeAll(async () => {
    if (!AppDataSource.isInitialized) await AppDataSource.initialize()
    assertTestDatabase(AppDataSource)
    const topo = computeTopoHash(FLOW_DATA)
    await runQuery(
      `INSERT INTO flows (id, name, flow_data) VALUES ($1::uuid, 'sugg-flow', $2::jsonb)`,
      [FLOW_ID, JSON.stringify(FLOW_DATA)],
    )
    const awaiting = (prompt: string, options: unknown[]) =>
      JSON.stringify({
        nodeId: 'n',
        prompt,
        inputType: options.length ? 'select' : 'text',
        options,
        deadlineAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
    await runQuery(
      `INSERT INTO run_checkpoints (run_id, flow_id, status, topo_hash, snapshot, awaiting)
       VALUES ($1::uuid, $2::uuid, 'awaiting_input', $3, '{}'::jsonb, $4::jsonb),
              ($5::uuid, $2::uuid, 'awaiting_input', $3, '{}'::jsonb, $6::jsonb),
              ($7::uuid, $2::uuid, 'resumable', $3, '{}'::jsonb, NULL),
              ($8::uuid, $2::uuid, 'awaiting_input', $3, '{}'::jsonb, $9::jsonb),
              ($10::uuid, $2::uuid, 'awaiting_input', $3, '{}'::jsonb, $11::jsonb)`,
      [
        RUN_FREE,
        FLOW_ID,
        topo,
        awaiting(PROMPT_FREE, []),
        RUN_OPTIONS,
        awaiting('选一个', ['甲', '乙']),
        RUN_RESUMABLE,
        RUN_FAIL,
        awaiting(PROMPT_FREE, []),
        RUN_MODEL,
        awaiting(PROMPT_FREE, []),
      ],
    )
    for (const runId of ALL_RUNS) {
      await runQuery(
        `INSERT INTO runs (id, identifier, pipeline_id, status, input)
         VALUES ($1::uuid, $1, $2::uuid, $3, '{"input":"做一个个人网站吧"}')`,
        [runId, FLOW_ID, runId === RUN_RESUMABLE ? 'stopped' : 'awaiting_input'],
      )
    }
  })

  afterAll(async () => {
    await runQuery(`DELETE FROM usage_events WHERE run_id = ANY($1::uuid[])`, [ALL_RUNS]).catch(
      () => {},
    )
    await runQuery(`DELETE FROM run_checkpoints WHERE run_id = ANY($1::uuid[])`, [ALL_RUNS]).catch(
      () => {},
    )
    await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [ALL_RUNS]).catch(() => {})
    await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [FLOW_ID]).catch(() => {})
  })

  let callEngine: MockInstance<typeof answerSuggestionDeps.callEngine>
  let recordUsage: MockInstance<typeof answerSuggestionDeps.recordUsage>

  beforeEach(() => {
    resetSuggestionInFlightForTests()
    callEngine = vi.spyOn(answerSuggestionDeps, 'callEngine')
    recordUsage = vi.spyOn(answerSuggestionDeps, 'recordUsage')
  })
  afterEach(() => {
    callEngine.mockRestore()
    recordUsage.mockRestore()
  })

  it('没有 options 的挂起：第一次按需生成、写进 checkpoint；第二次走缓存不再调模型', async () => {
    callEngine.mockResolvedValue({
      text: JSON.stringify(GOOD),
      engineUsed: 'cli',
      usage: usage(0.003),
      model: 'claude-x',
    })
    recordUsage.mockResolvedValue(undefined)
    const first = await get(RUN_FREE)
    expect(first.status).toBe(200)
    const body = await json(first)
    expect(body.data).toEqual({ suggestions: GOOD.suggestions, source: 'generated' })
    expect(callEngine).toHaveBeenCalledTimes(1)
    // 上下文：流程名 + 起始输入 + 问题
    const user = (callEngine.mock.calls[0]![0] as Array<{ content: string }>)[1]!.content
    expect(user).toContain('工作流：sugg-flow')
    expect(user).toContain('用户最初的要求：做一个个人网站吧')
    expect(user).toContain(PROMPT_FREE)
    expect(recordUsage).toHaveBeenCalledWith({
      runId: RUN_FREE,
      flowId: FLOW_ID,
      model: 'claude-x',
      usage: usage(0.003),
      cost: 0.003,
    })
    // checkpoint 的 awaiting 多了 suggestions；原有的 prompt / options 原样
    const { records } = await runQuery<{ awaiting: Record<string, unknown> }>(
      `SELECT awaiting FROM run_checkpoints WHERE run_id = $1::uuid`,
      [RUN_FREE],
    )
    expect(records[0]!.awaiting).toMatchObject({
      prompt: PROMPT_FREE,
      options: [],
      suggestions: GOOD.suggestions,
    })
    // 第二次：缓存
    const second = await json(await get(RUN_FREE))
    expect(second.data).toEqual({ suggestions: GOOD.suggestions, source: 'cached' })
    expect(callEngine).toHaveBeenCalledTimes(1)
  })

  it('节点自带 options：不生成（source: options），模型一次都不调', async () => {
    const body = await json(await get(RUN_OPTIONS))
    expect(body.data).toEqual({ suggestions: [], source: 'options' })
    expect(callEngine).not.toHaveBeenCalled()
  })

  it('不是 awaiting_input（resumable）→ 409 + code: not_awaiting', async () => {
    const res = await get(RUN_RESUMABLE)
    expect(res.status).toBe(409)
    expect((await json(res)).code).toBe('not_awaiting')
    expect(callEngine).not.toHaveBeenCalled()
  })

  it('?model=<providerId>::<model> → 引擎钉在指定 provider 上（e2e 用；本机有 CLI 也不真花钱）', async () => {
    callEngine.mockResolvedValue({
      text: JSON.stringify(GOOD),
      engineUsed: 'http',
      usage: usage(),
      model: 'e2e-mock',
    })
    recordUsage.mockResolvedValue(undefined)
    const res = await app.request(
      `/api/v1/workflows/runs/${RUN_MODEL}/answer-suggestions?model=prov-1::e2e-mock`,
    )
    expect(res.status).toBe(200)
    expect((await json(res)).data.source).toBe('generated')
    expect(callEngine).toHaveBeenCalledTimes(1)
    expect(callEngine.mock.calls[0]![1]).toEqual({
      kind: 'provider',
      providerId: 'prov-1',
      model: 'e2e-mock',
    })
    // 不带 ?model → 缺省引擎（undefined）
    callEngine.mockClear()
    await app.request(`/api/v1/workflows/runs/${RUN_MODEL}/answer-suggestions`)
    expect(callEngine).not.toHaveBeenCalled() // 已存下 → 走缓存
  })

  it('没有 checkpoint 的 run → 404', async () => {
    expect((await get(RUN_UNKNOWN)).status).toBe(404)
  })

  it('模型失败 → 502 + code: suggestion_failed；checkpoint 一个字节不动', async () => {
    callEngine.mockRejectedValue(new Error('cli not installed'))
    const res = await get(RUN_FAIL)
    expect(res.status).toBe(502)
    const body = await json(res)
    expect(body.code).toBe('suggestion_failed')
    expect(body.detail).toContain('cli not installed')
    const { records } = await runQuery<{ awaiting: Record<string, unknown> }>(
      `SELECT awaiting FROM run_checkpoints WHERE run_id = $1::uuid`,
      [RUN_FAIL],
    )
    expect(records[0]!.awaiting).toEqual({
      nodeId: 'n',
      prompt: PROMPT_FREE,
      inputType: 'text',
      options: [],
      deadlineAt: expect.any(String),
    })
  })
})
