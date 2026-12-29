import { describe, it, expect, vi, afterEach } from 'vitest'
import { en } from '@/i18n/en'
import { ApiError } from '@/lib/api'
import {
  RUNS_MAX_WINDOW,
  RUN_STATUS_GROUPS,
  RUN_SOURCE_FILTERS,
  RUN_SOURCE_LABEL,
  buildRunsFilter,
  buildRunsQueryString,
  canCancelRun,
  cancelRun,
  fetchAnswerSuggestions,
  fetchRunCheckpoint,
  fetchRunItem,
  fetchRunStats,
  fetchRunsPage,
  fetchRunsTop,
  isAwaitingRun,
  isLiveRun,
  isResumeCandidate,
  isSettledRun,
  mergeRunsNewestFirst,
  normalizeRunCheckpoint,
  normalizeRunItem,
  runCostLabel,
  rerunRunWarm,
  resumeRun,
  runCanvasHref,
  RunStartError,
  runPageHref,
  startRun,
  runSourceLabel,
  runStatusGroup,
  runStatusLabel,
  runStatusBadge,
  runStatusTone,
  saveReviseNote,
  sourceQueryValues,
  statusesForGroup,
  takeReviseNote,
  type RunItem,
} from '@/lib/runs'

/**
 * lib/runs 单测（2026-11 全局运行页）：状态分组 / 来源词表 / 查询串 / 显示派生
 * 是纯函数，逐条钉住；客户端函数用 fetch 桩钉住 URL 契约与信封解包 ——
 * 网关信封的 `data` 是数组、分页信标在兄弟字段上，这是本模块最容易漂的地方。
 */

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

function row(partial: Partial<RunItem> & { runId: string }): RunItem {
  return {
    flowId: 'flow-1',
    flowName: 'Flow 1',
    status: 'completed',
    source: 'canvas',
    startedAt: null,
    finishedAt: null,
    durationMs: 10,
    inputPreview: null,
    input: null,
    error: null,
    directoryId: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    resumedFromRunId: null,
    stopReason: null,
    cost: null,
    priced: null,
    tokens: null,
    ...partial,
  }
}

/** 装一个 fetch 桩并回放「URL → 响应」表；返回被调用的 URL 列表。 */
function stubFetch(routes: Record<string, () => Response>): string[] {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      calls.push(url)
      const key = Object.keys(routes).find((k) => url.includes(k))
      if (!key) throw new Error(`unexpected fetch: ${url} (${init?.method ?? 'GET'})`)
      return routes[key]!()
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('RUN_STATUS_GROUPS（状态分组 → 查询）', () => {
  it('五组：全部不过滤；进行中 = pending+running；待输入；已完成；失败组收四个未达成终态', () => {
    expect(RUN_STATUS_GROUPS.map((g) => g.key)).toEqual([
      'all',
      'active',
      'awaiting',
      'completed',
      'failed',
    ])
    expect(statusesForGroup('all')).toEqual([])
    expect(statusesForGroup('active')).toEqual(['pending', 'running'])
    expect(statusesForGroup('awaiting')).toEqual(['awaiting_input'])
    expect(statusesForGroup('completed')).toEqual(['completed'])
    expect(statusesForGroup('failed')).toEqual([
      'failed',
      'partial_success',
      'budget_exceeded',
      'stopped',
      'cancelled',
    ])
  })

  it('九态每组至多归入一组，且全部被覆盖（分组是状态空间的划分）', () => {
    const seen = new Map<string, string>()
    for (const g of RUN_STATUS_GROUPS) {
      for (const s of g.statuses) {
        expect(seen.has(s), `${s} 同时落在 ${seen.get(s)} 与 ${g.key}`).toBe(false)
        seen.set(s, g.key)
      }
    }
    expect([...seen.keys()].sort()).toEqual(
      [
        'pending',
        'running',
        'awaiting_input',
        'completed',
        'failed',
        'partial_success',
        'budget_exceeded',
        'stopped',
        'cancelled',
      ].sort(),
    )
  })

  it('未知分组回落「全部」', () => {
    expect(runStatusGroup('bogus').key).toBe('all')
    expect(statusesForGroup('bogus')).toEqual([])
  })

  it('分组标签都是 en 词典里的自然键', () => {
    for (const g of RUN_STATUS_GROUPS) expect(en[g.label], g.label).toBeTruthy()
  })

  it('buildRunsFilter：分组 key + 来源 + 流程 → 过滤条件（flowId 去空白，空串归 null）', () => {
    expect(buildRunsFilter()).toEqual({ statuses: [], source: 'all', flowId: null })
    expect(buildRunsFilter({ group: 'active', source: 'schedule', flowId: ' f1 ' })).toEqual({
      statuses: ['pending', 'running'],
      source: 'schedule',
      flowId: 'f1',
    })
    expect(buildRunsFilter({ flowId: '   ' }).flowId).toBeNull()
  })
})

describe('来源词表', () => {
  it('筛选项：全部来源 + 六类来源（续跑是 resume ∪ answer 的归并组）', () => {
    expect(RUN_SOURCE_FILTERS.map((f) => f.value)).toEqual([
      'all',
      'canvas',
      'schedule',
      'webhook',
      'trial',
      'resumed',
      'chat',
    ])
    for (const f of RUN_SOURCE_FILTERS) expect(en[f.label], f.label).toBeTruthy()
  })

  it('sourceQueryValues：all = 不带 source 参数（网关缺省口径，排除试运行）；resumed 展开成两个来源', () => {
    expect(sourceQueryValues('all')).toEqual([''])
    // 空串在 query 里即「不带参数」
    expect(
      Object.fromEntries(
        new URLSearchParams(buildRunsQueryString({ limit: 50, offset: 0, source: '' })),
      ),
    ).toEqual({ limit: '50', offset: '0' })
    expect(sourceQueryValues('resumed')).toEqual(['resume', 'answer'])
    expect(sourceQueryValues('canvas')).toEqual(['canvas'])
  })

  it('标签：手动 / 定时 / Webhook / 试运行 / 续跑 / 历史；resume 与 answer 同显续跑', () => {
    expect(RUN_SOURCE_LABEL).toEqual({
      canvas: '手动',
      schedule: '定时',
      webhook: 'Webhook',
      trial: '试运行',
      resume: '续跑',
      answer: '续跑',
      chat: '历史',
    })
    for (const label of Object.values(RUN_SOURCE_LABEL)) expect(en[label], label).toBeTruthy()
  })

  it('runSourceLabel：词表外原样显示，空值给破折号', () => {
    expect(runSourceLabel('canvas')).toBe('手动')
    expect(runSourceLabel('answer')).toBe('续跑')
    expect(runSourceLabel('mars')).toBe('mars')
    expect(runSourceLabel(null)).toBe('—')
    expect(runSourceLabel(undefined)).toBe('—')
  })
})

describe('buildRunsQueryString（查询串构造）', () => {
  const parse = (qs: string) => Object.fromEntries(new URLSearchParams(qs))

  it('基线：limit/offset 必带；无状态/流程时不产出空参数', () => {
    const qs = buildRunsQueryString({ limit: 50, offset: 0, source: 'all' })
    expect(parse(qs)).toEqual({ source: 'all', limit: '50', offset: '0' })
  })

  it('多状态逗号分隔（网关按 `,` 拆分）', () => {
    const qs = buildRunsQueryString({
      statuses: ['pending', 'running'],
      source: 'all',
      limit: 50,
      offset: 0,
    })
    expect(new URLSearchParams(qs).get('status')).toBe('pending,running')
  })

  it('词表外的状态静默丢弃、重复去重；全部丢弃后不产出 status 参数', () => {
    const qs = buildRunsQueryString({
      statuses: ['running', 'running', 'bogus'],
      limit: 50,
      offset: 0,
    })
    expect(new URLSearchParams(qs).get('status')).toBe('running')
    expect(
      'status' in parse(buildRunsQueryString({ statuses: ['nope'], limit: 50, offset: 0 })),
    ).toBe(false)
  })

  it('flowId 去空白；空串 / null 不产出参数', () => {
    expect(parse(buildRunsQueryString({ flowId: ' abc ', limit: 50, offset: 0 }))).toEqual({
      flowId: 'abc',
      limit: '50',
      offset: '0',
    })
    expect('flowId' in parse(buildRunsQueryString({ flowId: '  ', limit: 50, offset: 0 }))).toBe(
      false,
    )
    expect('flowId' in parse(buildRunsQueryString({ flowId: null, limit: 50, offset: 0 }))).toBe(
      false,
    )
  })

  it('limit 钳到 [1, 200]，offset 钳到非负整数', () => {
    const limitOf = (limit: number) => parse(buildRunsQueryString({ limit, offset: 0 })).limit
    expect(limitOf(500)).toBe(String(RUNS_MAX_WINDOW))
    expect(limitOf(0)).toBe('1')
    expect(limitOf(-3)).toBe('1')
    expect(limitOf(Number.NaN)).toBe('1')
    const offsetOf = (offset: number) => parse(buildRunsQueryString({ limit: 50, offset })).offset
    expect(offsetOf(-10)).toBe('0')
    expect(offsetOf(12.9)).toBe('12')
    expect(offsetOf(Number.NaN)).toBe('0')
  })

  it('参数顺序确定（status → source → flowId → limit → offset），URL 可稳定比对', () => {
    const qs = buildRunsQueryString({
      statuses: ['failed'],
      source: 'webhook',
      flowId: 'f1',
      limit: 20,
      offset: 40,
    })
    expect(qs).toBe('status=failed&source=webhook&flowId=f1&limit=20&offset=40')
  })
})

describe('显示派生', () => {
  it('runStatusTone：在途 live / 挂起 waiting / 完成 ok / 部分成功与预算 warn / 失败 fail / 停止类中性', () => {
    expect(runStatusTone('pending')).toBe('live')
    expect(runStatusTone('running')).toBe('live')
    expect(runStatusTone('awaiting_input')).toBe('waiting')
    expect(runStatusTone('completed')).toBe('ok')
    expect(runStatusTone('partial_success')).toBe('warn')
    expect(runStatusTone('budget_exceeded')).toBe('warn')
    expect(runStatusTone('failed')).toBe('fail')
    expect(runStatusTone('stopped')).toBe('neutral')
    expect(runStatusTone('cancelled')).toBe('neutral')
    expect(runStatusTone('whatever')).toBe('neutral')
  })

  it('runStatusLabel：九态基词来自 STATUS_LABEL 单源', () => {
    expect(runStatusLabel('completed')).toBe('已完成')
    expect(runStatusLabel('running')).toBe('运行中')
    expect(runStatusLabel('awaiting_input')).toBe('等待输入')
    expect(runStatusLabel('budget_exceeded')).toBe('预算停机')
    expect(runStatusLabel('bogus')).toBe('bogus')
  })

  it('stopped / cancelled 行的中止来源有独立词时优先（已中断 / 已被新执行取代）', () => {
    expect(runStatusLabel('stopped', 'user')).toBe('已停止')
    expect(runStatusLabel('stopped', 'interrupted')).toBe('已中断')
    expect(runStatusLabel('stopped', 'superseded')).toBe('已被新执行取代')
    expect(runStatusLabel('cancelled', null)).toBe('已取消')
    expect(runStatusLabel('cancelled', 'interrupted')).toBe('已中断')
  })

  it('中止来源只对 stopped / cancelled 生效（failed 行不因 provider 来源改词）', () => {
    expect(runStatusLabel('failed', 'provider')).toBe('失败')
  })

  it('入口判据：在途 / 挂起 / 可取消 / 续跑候选 / 已收尾', () => {
    expect(isLiveRun({ status: 'pending' })).toBe(true)
    expect(isLiveRun({ status: 'running' })).toBe(true)
    expect(isLiveRun({ status: 'completed' })).toBe(false)
    expect(isAwaitingRun({ status: 'awaiting_input' })).toBe(true)
    for (const s of ['pending', 'running', 'awaiting_input']) {
      expect(canCancelRun({ status: s }), s).toBe(true)
      expect(isSettledRun({ status: s }), s).toBe(false)
    }
    for (const s of ['completed', 'failed', 'stopped']) {
      expect(canCancelRun({ status: s }), s).toBe(false)
      expect(isSettledRun({ status: s }), s).toBe(true)
    }
    for (const s of ['failed', 'partial_success', 'budget_exceeded', 'stopped', 'cancelled']) {
      expect(isResumeCandidate({ status: s }), s).toBe(true)
    }
    expect(isResumeCandidate({ status: 'completed' })).toBe(false)
    expect(isResumeCandidate({ status: 'awaiting_input' })).toBe(false)
  })
})

describe('runCanvasHref（画布旁观链接）', () => {
  it('与 flows-view / flow-runs-panel / use-task-notification 同形：/workflows/:flowId/canvas?run=:runId', () => {
    expect(runCanvasHref('f1', 'r1')).toBe('/workflows/f1/canvas?run=r1')
    expect(runCanvasHref('a b', 'x/y')).toBe('/workflows/a%20b/canvas?run=x%2Fy')
  })
})

describe('mergeRunsNewestFirst（归并）', () => {
  it('按创建时间倒序；同刻按 runId 倒序；不改入参', () => {
    const input = [
      row({ runId: 'b', createdAt: '2026-11-01T00:00:02.000Z' }),
      row({ runId: 'z', createdAt: '2026-11-01T00:00:01.000Z' }),
      row({ runId: 'a', createdAt: '2026-11-01T00:00:03.000Z' }),
      row({ runId: 'c', createdAt: '2026-11-01T00:00:01.000Z' }),
    ]
    const snapshot = input.map((r) => r.runId)
    expect(mergeRunsNewestFirst(input).map((r) => r.runId)).toEqual(['a', 'b', 'z', 'c'])
    expect(input.map((r) => r.runId)).toEqual(snapshot)
  })
})

describe('normalizeRunItem / normalizeRunCheckpoint（边界归一）', () => {
  it('整行逐字段归一', () => {
    expect(
      normalizeRunItem({
        runId: 'r1',
        flowId: 'f1',
        flowName: 'F',
        status: 'failed',
        source: 'webhook',
        startedAt: '2026-11-01T00:00:00.000Z',
        finishedAt: null,
        durationMs: 42,
        inputPreview: 'hello',
        input: 'hello world',
        error: 'boom',
        directoryId: null,
        createdAt: '2026-11-01T00:00:00.000Z',
        resumedFromRunId: 'r0',
        stopReason: 'model',
      }),
    ).toEqual(
      row({
        runId: 'r1',
        flowId: 'f1',
        flowName: 'F',
        status: 'failed',
        source: 'webhook',
        startedAt: '2026-11-01T00:00:00.000Z',
        durationMs: 42,
        inputPreview: 'hello',
        input: 'hello world',
        error: 'boom',
        resumedFromRunId: 'r0',
        stopReason: 'model',
      }),
    )
  })

  it('hasResumableCheckpoint：布尔原样保留；旧网关的行没有这个字段就不加键（形状不变）', () => {
    const base = { runId: 'r1', status: 'failed', createdAt: '2026-11-01T00:00:00.000Z' }
    expect(normalizeRunItem({ ...base, hasResumableCheckpoint: true })).toMatchObject({
      hasResumableCheckpoint: true,
    })
    expect(normalizeRunItem({ ...base, hasResumableCheckpoint: false })).toMatchObject({
      hasResumableCheckpoint: false,
    })
    expect(normalizeRunItem({ ...base, hasResumableCheckpoint: null })).not.toHaveProperty(
      'hasResumableCheckpoint',
    )
    expect(normalizeRunItem(base)).not.toHaveProperty('hasResumableCheckpoint')
  })

  it('缺 runId / status / createdAt 的坏行丢弃；非对象丢弃', () => {
    expect(normalizeRunItem({ status: 'running' })).toBeNull()
    expect(normalizeRunItem({ runId: 'r1' })).toBeNull()
    expect(normalizeRunItem({ runId: 'r1', status: 'running' })).toBeNull()
    expect(normalizeRunItem(null)).toBeNull()
    expect(normalizeRunItem('x')).toBeNull()
  })

  it('可选字段缺席取空值；source 缺席回落 canvas（与网关派生兜底同义）', () => {
    const r = normalizeRunItem({ runId: 'r1', status: 'completed', createdAt: 't' })
    expect(r).toMatchObject({ flowId: '', flowName: null, source: 'canvas', durationMs: null })
  })

  it('checkpoint 信封归一：awaiting 对象保留，缺席为 null', () => {
    expect(
      normalizeRunCheckpoint('r1', {
        status: 'awaiting_input',
        completedNodeCount: 2,
        awaiting: {
          nodeId: 'n1',
          prompt: 'ok?',
          inputType: 'confirm',
          options: ['yes', 'no', 3],
          deadlineAt: '2026-12-29T06:00:00.000Z',
        },
      }),
    ).toEqual({
      runId: 'r1',
      status: 'awaiting_input',
      completedNodeCount: 2,
      // 选择型问题的候选项只留字符串（现场页摆成可点的卡片）；deadlineAt = 应答窗关闭时刻；
      // suggestions = 按需生成的推荐回答（没有 → 空）
      awaiting: {
        nodeId: 'n1',
        prompt: 'ok?',
        inputType: 'confirm',
        options: ['yes', 'no'],
        deadlineAt: '2026-12-29T06:00:00.000Z',
        suggestions: [],
      },
    })
    // 已生成过的推荐回答跟着载荷回来（只留非空字符串）
    expect(
      normalizeRunCheckpoint('r1', {
        status: 'awaiting_input',
        awaiting: { prompt: 'ok?', suggestions: ['先做一版看看', 42, ' '] },
      }).awaiting?.suggestions,
    ).toEqual(['先做一版看看'])
    expect(normalizeRunCheckpoint('r1', { status: 'resumable' })).toEqual({
      runId: 'r1',
      status: 'resumable',
      completedNodeCount: 0,
      awaiting: null,
    })
  })
})

describe('fetchRunsPage（单来源：一个窗口一次请求）', () => {
  it('URL 带全部过滤与分页参数；data 是数组、hasMore 取自信封兄弟字段', async () => {
    const calls = stubFetch({
      '/api/runs?': () =>
        jsonResponse({
          success: true,
          data: [
            {
              runId: 'r1',
              status: 'running',
              source: 'schedule',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          offset: 40,
          hasMore: true,
        }),
    })
    const page = await fetchRunsPage(
      { statuses: ['pending', 'running'], source: 'schedule', flowId: 'f1' },
      50,
      40,
    )
    expect(calls).toHaveLength(1)
    const url = new URL(calls[0]!, 'http://x')
    expect(url.pathname).toBe('/api/runs')
    expect(url.search).toBe(
      '?status=pending%2Crunning&source=schedule&flowId=f1&limit=50&offset=40',
    )
    expect(page).toEqual({
      rows: [
        row({
          runId: 'r1',
          status: 'running',
          source: 'schedule',
          flowId: '',
          flowName: null,
          durationMs: null,
        }),
      ],
      offset: 40,
      hasMore: true,
    })
  })

  it('信封缺 hasMore 时按「返回行数 === limit」推断', async () => {
    stubFetch({
      '/api/runs?': () =>
        jsonResponse({
          success: true,
          data: [{ runId: 'a' }, { runId: 'b' }].map((r) => ({
            ...r,
            status: 'completed',
            createdAt: '2026-11-01T00:00:00.000Z',
          })),
        }),
    })
    const full = await fetchRunsPage({ statuses: [], source: 'all', flowId: null }, 2, 0)
    expect(full.hasMore).toBe(true)
    stubFetch({
      '/api/runs?': () =>
        jsonResponse({
          success: true,
          data: [{ runId: 'a', status: 'completed', createdAt: '2026-11-01T00:00:00.000Z' }],
        }),
    })
    const partial = await fetchRunsPage({ statuses: [], source: 'all', flowId: null }, 2, 0)
    expect(partial.hasMore).toBe(false)
  })

  it('非 2xx / success:false / data 非数组 → ApiError（带状态码与网关 error）', async () => {
    stubFetch({
      '/api/runs?': () => jsonResponse({ success: false, error: 'gateway unavailable' }, 502),
    })
    await expect(
      fetchRunsPage({ statuses: [], source: 'all', flowId: null }, 50, 0),
    ).rejects.toMatchObject({
      status: 502,
      message: 'runs list failed (502): gateway unavailable',
    })
    stubFetch({ '/api/runs?': () => jsonResponse({ success: true, data: { rows: [] } }) })
    await expect(
      fetchRunsPage({ statuses: [], source: 'all', flowId: null }, 50, 0),
    ).rejects.toBeInstanceOf(ApiError)
  })
})

describe('fetchRunsPage（续跑 = resume ∪ answer 客户端归并）', () => {
  /** 两来源各若干行：时间交错，归并后应严格倒序。 */
  const resumeRows = [
    row({ runId: 'r-5', source: 'resume', createdAt: '2026-11-01T00:00:05.000Z' }),
    row({ runId: 'r-3', source: 'resume', createdAt: '2026-11-01T00:00:03.000Z' }),
    row({ runId: 'r-1', source: 'resume', createdAt: '2026-11-01T00:00:01.000Z' }),
  ]
  const answerRows = [
    row({ runId: 'a-6', source: 'answer', createdAt: '2026-11-01T00:00:06.000Z' }),
    row({ runId: 'a-4', source: 'answer', createdAt: '2026-11-01T00:00:04.000Z' }),
    row({ runId: 'a-2', source: 'answer', createdAt: '2026-11-01T00:00:02.000Z' }),
  ]
  const filter = { statuses: [], source: 'resumed' as const, flowId: null }

  function stubUnion() {
    return stubFetch({
      'source=resume': () =>
        jsonResponse({ success: true, data: resumeRows, hasMore: resumeRows.length === 2 }),
      'source=answer': () =>
        jsonResponse({ success: true, data: answerRows, hasMore: answerRows.length === 2 }),
    })
  }

  it('首页：各取前 limit 条、归并倒序后切窗口', async () => {
    const calls = stubUnion()
    const page = await fetchRunsPage(filter, 2, 0)
    expect(calls).toHaveLength(2)
    for (const url of calls) {
      const u = new URL(url, 'http://x')
      expect(u.searchParams.get('limit')).toBe('2')
      expect(u.searchParams.get('offset')).toBe('0')
    }
    expect([...calls].map((u) => new URL(u, 'http://x').searchParams.get('source')).sort()).toEqual(
      ['answer', 'resume'],
    )
    expect(page.rows.map((r) => r.runId)).toEqual(['a-6', 'r-5'])
    expect(page.offset).toBe(0)
    expect(page.hasMore).toBe(true)
  })

  it('第二页：窗口精确落在归并序列的 [offset, offset+limit)（各取前 offset+limit）', async () => {
    const calls = stubUnion()
    const page = await fetchRunsPage(filter, 2, 2)
    for (const url of calls) {
      const u = new URL(url, 'http://x')
      expect(u.searchParams.get('limit')).toBe('4')
      expect(u.searchParams.get('offset')).toBe('0')
    }
    expect(page.rows.map((r) => r.runId)).toEqual(['a-4', 'r-3'])
    expect(page.hasMore).toBe(true)
  })

  it('末页之后：切出的窗口为空则 hasMore=false', async () => {
    stubFetch({
      'source=resume': () => jsonResponse({ success: true, data: resumeRows, hasMore: false }),
      'source=answer': () => jsonResponse({ success: true, data: answerRows, hasMore: false }),
    })
    const page = await fetchRunsPage(filter, 6, 6)
    expect(page.rows).toEqual([])
    expect(page.hasMore).toBe(false)
  })
})

describe('fetchRunsTop（重拉已加载范围）', () => {
  const filter = { statuses: [], source: 'all' as const, flowId: null }

  it('单来源：count ≤ 200 一次请求；短页即止', async () => {
    const calls = stubFetch({
      '/api/runs?': () =>
        jsonResponse({
          success: true,
          data: [row({ runId: 'only' })],
          hasMore: false,
        }),
    })
    const top = await fetchRunsTop(filter, 120)
    expect(calls).toHaveLength(1)
    expect(new URL(calls[0]!, 'http://x').searchParams.get('limit')).toBe('120')
    expect(top).toEqual({ rows: [row({ runId: 'only' })], offset: 0, hasMore: false })
  })

  it('count 超过单窗上限：按 200 分窗顺序拉齐（200 + 200 + 50）', async () => {
    let served = 0
    const calls = stubFetch({
      '/api/runs?': () => {
        const u = new URL(calls[calls.length - 1]!, 'http://x')
        const limit = Number(u.searchParams.get('limit'))
        const offset = Number(u.searchParams.get('offset'))
        const total = 430
        const n = Math.max(0, Math.min(limit, total - offset))
        served += n
        return jsonResponse({
          success: true,
          data: Array.from({ length: n }, (_, i) =>
            row({ runId: `r${String(offset + i).padStart(4, '0')}` }),
          ),
          hasMore: n === limit,
        })
      },
    })
    const top = await fetchRunsTop(filter, 450)
    const windows = calls.map((u) => {
      const p = new URL(u, 'http://x').searchParams
      return `${p.get('offset')}+${p.get('limit')}`
    })
    expect(windows).toEqual(['0+200', '200+200', '400+50'])
    expect(top.rows).toHaveLength(430)
    expect(served).toBe(430)
    expect(top.hasMore).toBe(false)
  })

  it('count 为 0 不发请求', async () => {
    const calls = stubFetch({ '/api/runs?': () => jsonResponse({ success: true, data: [] }) })
    expect(await fetchRunsTop(filter, 0)).toEqual({ rows: [], offset: 0, hasMore: false })
    expect(calls).toHaveLength(0)
  })

  it('续跑来源：两路归并后截到 count；归并被截掉的行也算 hasMore', async () => {
    stubFetch({
      'source=resume': () =>
        jsonResponse({
          success: true,
          data: [
            row({ runId: 'r2', source: 'resume', createdAt: '2026-11-01T00:00:02.000Z' }),
            row({ runId: 'r1', source: 'resume', createdAt: '2026-11-01T00:00:01.000Z' }),
          ],
          hasMore: false,
        }),
      'source=answer': () =>
        jsonResponse({
          success: true,
          data: [
            row({ runId: 'a2', source: 'answer', createdAt: '2026-11-01T00:00:02.500Z' }),
            row({ runId: 'a1', source: 'answer', createdAt: '2026-11-01T00:00:01.500Z' }),
          ],
          hasMore: false,
        }),
    })
    const top = await fetchRunsTop({ statuses: [], source: 'resumed', flowId: null }, 3)
    expect(top.rows.map((r) => r.runId)).toEqual(['a2', 'r2', 'a1'])
    expect(top.hasMore).toBe(true)
  })
})

describe('runStatusBadge（首页卡片徽章，挑刺客户第 4 轮）', () => {
  it('九态各归各的点色与词，不再一律「已完成」；词都过得了词典', () => {
    const expected: Array<[string, string, string]> = [
      ['pending', 'running', '排队中'],
      ['running', 'running', '运行中'],
      ['awaiting_input', 'paused', '等待输入'],
      ['completed', 'done', '已完成'],
      ['partial_success', 'draining', '部分成功'],
      ['budget_exceeded', 'draining', '预算停机'],
      ['failed', 'failed', '失败'],
      ['stopped', 'offline', '已停止'],
      ['cancelled', 'offline', '已取消'],
    ]
    for (const [status, cls, label] of expected) {
      expect(runStatusBadge(status), status).toEqual({ cls, label })
      expect(en[label], `${status} 的词条`).toBeTruthy()
    }
    // 未知 / 缺席：按已完成（摘要里的 latestStatus 为 null 时卡片走「未触发」分支）
    expect(runStatusBadge(null)).toEqual({ cls: 'done', label: '已完成' })
  })
})

describe('stats / 单 run 动作', () => {
  it('fetchRunStats：解包并钳成非负整数；调度异常数缺席（旧网关）= 0', async () => {
    stubFetch({
      '/api/runs/stats': () =>
        jsonResponse({ success: true, data: { active: 3, awaiting: 0, scheduleIssues: 2 } }),
    })
    expect(await fetchRunStats()).toEqual({ active: 3, awaiting: 0, scheduleIssues: 2 })
    stubFetch({
      '/api/runs/stats': () =>
        jsonResponse({ success: true, data: { active: -1.9, awaiting: null, scheduleIssues: -3 } }),
    })
    expect(await fetchRunStats()).toEqual({ active: 0, awaiting: 0, scheduleIssues: 0 })
    stubFetch({
      '/api/runs/stats': () => jsonResponse({ success: true, data: { active: 1, awaiting: 0 } }),
    })
    expect(await fetchRunStats()).toEqual({ active: 1, awaiting: 0, scheduleIssues: 0 })
  })

  it('fetchRunStats：新网关的 completed / failed 原样带过（运行页四档计数）；旧网关缺席就不补 0', async () => {
    stubFetch({
      '/api/runs/stats': () =>
        jsonResponse({
          success: true,
          data: { active: 0, awaiting: 1, completed: 430.9, failed: 12, scheduleIssues: 0 },
        }),
    })
    expect(await fetchRunStats()).toEqual({
      active: 0,
      awaiting: 1,
      completed: 430,
      failed: 12,
      scheduleIssues: 0,
    })
    stubFetch({
      '/api/runs/stats': () =>
        jsonResponse({ success: true, data: { active: 0, awaiting: 0, completed: null } }),
    })
    expect(await fetchRunStats()).toEqual({ active: 0, awaiting: 0, scheduleIssues: 0 })
  })

  it('fetchRunCheckpoint：404 → null（不可续跑，不是错误）；成功归一；其它非 2xx 抛错', async () => {
    stubFetch({
      '/checkpoint': () => jsonResponse({ success: false, error: 'no checkpoint for run' }, 404),
    })
    expect(await fetchRunCheckpoint('r1')).toBeNull()
    stubFetch({
      '/checkpoint': () =>
        jsonResponse({
          success: true,
          data: { runId: 'r1', status: 'resumable', completedNodeCount: 3, awaiting: null },
        }),
    })
    expect(await fetchRunCheckpoint('r1')).toEqual({
      runId: 'r1',
      status: 'resumable',
      completedNodeCount: 3,
      awaiting: null,
    })
    stubFetch({ '/checkpoint': () => jsonResponse({ success: false, error: 'db down' }, 502) })
    await expect(fetchRunCheckpoint('r1')).rejects.toMatchObject({ status: 502 })
  })

  it('fetchAnswerSuggestions：GET answer-suggestions；非 2xx / 形状不对 → null（没有推荐而已）', async () => {
    const calls = stubFetch({
      '/answer-suggestions': () =>
        jsonResponse({
          success: true,
          data: { source: 'generated', suggestions: ['一', '二', 3] },
        }),
    })
    expect(await fetchAnswerSuggestions('r1')).toEqual({
      suggestions: ['一', '二'],
      source: 'generated',
    })
    expect(calls[0]).toBe('/api/workflows/runs/r1/answer-suggestions')
    // 节点自带选项 → 空清单 + options
    stubFetch({
      '/answer-suggestions': () =>
        jsonResponse({ success: true, data: { suggestions: [], source: 'options' } }),
    })
    expect(await fetchAnswerSuggestions('r1')).toEqual({ suggestions: [], source: 'options' })
    // 生成失败 502 / 旧网关 404 / 不在等输入 409 → null
    for (const status of [502, 404, 409]) {
      stubFetch({
        '/answer-suggestions': () =>
          jsonResponse({ success: false, error: 'x', code: 'suggestion_failed' }, status),
      })
      expect(await fetchAnswerSuggestions('r1')).toBeNull()
    }
    stubFetch({ '/answer-suggestions': () => jsonResponse({ success: true, data: { nope: 1 } }) })
    expect(await fetchAnswerSuggestions('r1')).toBeNull()
  })

  it('cancelRun：POST 到既有 cancel 路由；网关 409（无活执行）原样抛 ApiError', async () => {
    const calls = stubFetch({
      '/cancel': () => jsonResponse({ success: true, data: { status: 'cancelled' } }),
    })
    await cancelRun('r1')
    expect(calls[0]).toBe('/api/workflows/runs/r1/cancel')
    stubFetch({
      '/cancel': () =>
        jsonResponse({ success: false, error: 'no active execution for this run' }, 409),
    })
    await expect(cancelRun('r1')).rejects.toMatchObject({
      status: 409,
      message: 'run cancel failed (409): no active execution for this run',
    })
  })

  it('resumeRun：POST 空体（输入 / 目录沿用前驱），返回新 runId；回包缺 runId 抛错', async () => {
    stubFetch({
      '/resume': () => jsonResponse({ success: true, data: { runId: 'r2', resumedFrom: 'r1' } }),
    })
    expect(await resumeRun('r1')).toBe('r2')
    stubFetch({ '/resume': () => jsonResponse({ success: true, data: { resumedFrom: 'r1' } }) })
    await expect(resumeRun('r1')).rejects.toBeInstanceOf(ApiError)
  })

  it('rerunRunWarm：?async=1 + warmFromRunId + 预生成 x-run-id；空输入 / 空目录不带字段', async () => {
    const calls = stubFetch({
      '/run?async=1': () =>
        jsonResponse({ success: true, data: { runId: 'new-1', async: true } }, 200),
    })
    const runId = await rerunRunWarm(
      'f1',
      { input: '  hello  ', directoryId: 'd1', warmFromRunId: 'old-1' },
      () => 'client-id',
    )
    expect(runId).toBe('new-1')
    expect(calls[0]).toBe('/api/workflows/f1/run?async=1')
    const init = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['x-run-id']).toBe('client-id')
    expect(JSON.parse(init.body as string)).toEqual({
      input: 'hello',
      directoryId: 'd1',
      warmFromRunId: 'old-1',
    })
  })

  it('rerunRunWarm：回包缺 runId 时回落客户端预生成 id；网关拒绝时抛 ApiError', async () => {
    stubFetch({ '/run?async=1': () => jsonResponse({ success: true, data: {} }) })
    expect(await rerunRunWarm('f1', { warmFromRunId: 'old-1' }, () => 'fallback-id')).toBe(
      'fallback-id',
    )
    stubFetch({
      '/run?async=1': () => jsonResponse({ success: false, error: 'invalid workflow id' }, 400),
    })
    await expect(rerunRunWarm('f1', { warmFromRunId: 'old-1' })).rejects.toMatchObject({
      status: 400,
      message: 'run rerun failed (400): invalid workflow id',
    })
  })
})

describe('runCostLabel（案例盈利轮）', () => {
  it('已计价 → 四位小数金额；未计价 → 「未计价」标记（i18n key）；没有记账行 → null', () => {
    expect(runCostLabel({ cost: 0.06314, priced: true })).toEqual({
      text: '$0.0631',
      unpriced: false,
    })
    expect(runCostLabel({ cost: 0.0004, priced: true })).toEqual({
      text: '$0.0004',
      unpriced: false,
    })
    expect(runCostLabel({ cost: 0, priced: true })).toEqual({ text: '$0.0000', unpriced: false })
    expect(runCostLabel({ cost: 0, priced: false })).toEqual({ text: '未计价', unpriced: true })
    expect(runCostLabel({ cost: null, priced: null })).toBeNull()
    expect(runCostLabel({ cost: 1.5, priced: null })).toBeNull()
  })

  it('normalizeRunItem 透传网关的账单字段（缺席取 null）', () => {
    const item = normalizeRunItem({
      runId: 'r1',
      status: 'completed',
      createdAt: '2026-11-01T00:00:00.000Z',
      cost: 0.02,
      priced: true,
      tokens: 240,
    })!
    expect(item).toMatchObject({ cost: 0.02, priced: true, tokens: 240 })
    const bare = normalizeRunItem({
      runId: 'r2',
      status: 'completed',
      createdAt: '2026-11-01T00:00:00.000Z',
    })!
    expect(bare).toMatchObject({ cost: null, priced: null, tokens: null })
  })
})

describe('startRun / fetchRunItem / runPageHref（运行现场页，2026-12-26）', () => {
  it('startRun：?async=1 + 预生成 x-run-id；空输入 / 空目录不带字段；回包缺 runId 回落预生成 id', async () => {
    const calls = stubFetch({
      '/run?async=1': () =>
        jsonResponse({ success: true, data: { runId: 'run-9', async: true } }, 200),
    })
    const runId = await startRun(
      'f1',
      { input: '  做一份报告  ', directoryId: 'd1' },
      () => 'client-id',
    )
    expect(runId).toBe('run-9')
    expect(calls).toEqual(['/api/workflows/f1/run?async=1'])
    const init = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['x-run-id']).toBe('client-id')
    expect(JSON.parse(init.body as string)).toEqual({ input: '做一份报告', directoryId: 'd1' })

    stubFetch({ '/run?async=1': () => jsonResponse({ success: true, data: {} }) })
    expect(await startRun('f1', { input: '  ', directoryId: null }, () => 'fallback-id')).toBe(
      'fallback-id',
    )
  })

  it('startRun：被运行门拒绝时抛 RunStartError —— 带上给用户看的原因、机器码与状态码', async () => {
    stubFetch({
      '/run?async=1': () =>
        jsonResponse(
          { success: false, error: '今日花费已达上限（$5）', code: 'budget_exceeded' },
          402,
        ),
    })
    const err = await startRun('f1', { input: 'x' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RunStartError)
    expect(err).toMatchObject({
      status: 402,
      reason: '今日花费已达上限（$5）',
      code: 'budget_exceeded',
    })
    // 网关没给 error 文案时原因回落状态码，code 为 null（不编造）
    stubFetch({ '/run?async=1': () => jsonResponse({ success: false }, 429) })
    await expect(startRun('f1', {})).rejects.toMatchObject({
      status: 429,
      reason: 'HTTP 429',
      code: null,
    })
  })

  it('fetchRunItem：解信封并归一成 RunItem；404 / 坏行抛 ApiError', async () => {
    stubFetch({
      '/api/runs/run-9': () =>
        jsonResponse({
          success: true,
          data: row({ runId: 'run-9', status: 'failed', error: '节点 X 失败', input: '全文' }),
        }),
    })
    const item = await fetchRunItem('run-9')
    expect(item).toMatchObject({
      runId: 'run-9',
      status: 'failed',
      error: '节点 X 失败',
      input: '全文',
    })

    stubFetch({
      '/api/runs/run-404': () => jsonResponse({ success: false, error: 'run not found' }, 404),
    })
    await expect(fetchRunItem('run-404')).rejects.toMatchObject({ status: 404 })

    stubFetch({ '/api/runs/run-bad': () => jsonResponse({ success: true, data: { nope: 1 } }) })
    await expect(fetchRunItem('run-bad')).rejects.toMatchObject({ message: /malformed row/ })
  })

  it('runPageHref：/runs/:runId（画布旁观之外的另一个家）', () => {
    expect(runPageHref('run-9')).toBe('/runs/run-9')
    expect(runPageHref('a/b')).toBe('/runs/a%2Fb')
  })
})

describe('startRun（暖缓存）与「按意见修改后重跑」的交接条', () => {
  it('startRun 带 warmFromRunId：请求体里带上谱系（没改的节点不重跑）', async () => {
    stubFetch({
      '/run?async=1': () => jsonResponse({ success: true, data: { runId: 'run-2', async: true } }),
    })
    expect(await startRun('f1', { input: 'x', warmFromRunId: 'run-1' })).toBe('run-2')
    const init = (globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit
    expect(JSON.parse(init.body as string)).toEqual({ input: 'x', warmFromRunId: 'run-1' })
  })

  it('saveReviseNote / takeReviseNote：读一次即清；坏值当没有；字段过滤成字符串数组', () => {
    saveReviseNote('run-2', {
      fromRunId: 'run-1',
      changes: ['改了撰写'],
      changedNodeIds: ['writer'],
    })
    expect(takeReviseNote('run-2')).toEqual({
      fromRunId: 'run-1',
      changes: ['改了撰写'],
      changedNodeIds: ['writer'],
    })
    // 读过就没了（刷新页面不该再弹）
    expect(takeReviseNote('run-2')).toBeNull()
    expect(takeReviseNote('never-saved')).toBeNull()

    window.sessionStorage.setItem(
      'dagents.run.reviseNote.run-bad',
      JSON.stringify({ changes: ['x', 3], changedNodeIds: 'nope' }),
    )
    expect(takeReviseNote('run-bad')).toBeNull() // 缺 fromRunId
    window.sessionStorage.setItem(
      'dagents.run.reviseNote.run-bad',
      JSON.stringify({ fromRunId: 'r', changes: ['x', 3], changedNodeIds: 7 }),
    )
    expect(takeReviseNote('run-bad')).toEqual({
      fromRunId: 'r',
      changes: ['x'],
      changedNodeIds: [],
    })
    window.sessionStorage.setItem('dagents.run.reviseNote.run-bad', '{not json')
    expect(takeReviseNote('run-bad')).toBeNull()
  })
})
