/**
 * 运行页：行内看产出 + 删除运行记录（2026-12-26 产品走查，routes/runs.ts）。
 *
 *   GET    /runs/:runId/result        终稿 + 产出清单（正文提取与画布同一口径）
 *   DELETE /runs/:runId               已收尾 → 删；在途 → 409；账单与审计不删
 *   DELETE /runs/orphans              清除已删流程留下的运行记录
 *   DELETE /workflows/:id?deleteRuns=1 删流程级联删它已收尾的运行（在途的留下）
 *
 * 打真库 dagents_gw_test，自插自清。`listOrphanTerminalRunIds` 用替身只报
 * 本文件造的那一条孤儿——真删全库孤儿会波及同一个库里并行跑的别的用例
 * （它们也往 runs 里插没有流程行的 run）。删除函数本身走真实现
 * （retention.ts 的 deleteRunsByIds，与保留清理同一个）。
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { app } from '../app.js'
import { toResultText } from '../routes/runs.js'

// 审计用替身捕获：audit.test.ts 会把共享库里的 audit_log 整表删掉重建，
// 真写再读的断言在那边跑的瞬间会凭空少一行——这里只钉「路由以什么参数调了审计」
const auditSpy = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../audit.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../audit.js')>()
  return { ...actual, recordAudit: auditSpy }
})

// 替身要在模块初始化之前就存在（vi.mock 被提升）；它回什么值到用例里再定
const listOrphansMock = vi.hoisted(() => vi.fn<() => Promise<string[]>>())
vi.mock('../repositories/runs.repo.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../repositories/runs.repo.js')>()
  return { ...actual, listOrphanTerminalRunIds: listOrphansMock }
})

const FLOW_A = randomUUID() // 留着的流程
const FLOW_B = randomUUID() // 带 ?deleteRuns=1 删
const FLOW_C = randomUUID() // 不带级联删
const RUN_DONE = randomUUID()
const RUN_FAILED = randomUUID()
const RUN_LIVE = randomUUID()
const RUN_ORPHAN = randomUUID()
const RUN_B_DONE = randomUUID()
const RUN_B_LIVE = randomUUID()
const RUN_C_DONE = randomUUID()
const RUN_PARTIAL = randomUUID() // 部分成功、带一份已完成节点的产出
const ALL_RUNS = [
  RUN_DONE,
  RUN_FAILED,
  RUN_LIVE,
  RUN_ORPHAN,
  RUN_B_DONE,
  RUN_B_LIVE,
  RUN_C_DONE,
  RUN_PARTIAL,
]

/** 本文件打的路由成功时都是 `{ success, data }` 信封；出错分支另读顶层 error。 */
const json = async (res: Response) =>
  (await res.json()) as Record<string, any> & { data: Record<string, any> }
const call = (method: string, path: string): Promise<Response> =>
  Promise.resolve(app.request(path, { method }))

async function insertRun(
  id: string,
  flowId: string,
  status: string,
  output?: unknown,
): Promise<void> {
  await runQuery(
    `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, source)
     VALUES ($1::uuid, $1, $2, $3, '{"input":"x"}'::jsonb, $4::jsonb, 'canvas')`,
    [id, flowId, status, output === undefined ? null : JSON.stringify(output)],
  )
}

async function insertSpan(
  runId: string,
  flowId: string,
  nodeId: string,
  output: unknown,
): Promise<void> {
  await runQuery(
    `INSERT INTO run_node_spans (run_id, flow_id, node_id, node_label, status, output)
     VALUES ($1::uuid, $2, $3, $3, 'done', $4::jsonb)`,
    [runId, flowId, nodeId, JSON.stringify(output)],
  )
}

async function rowExists(table: string, runId: string): Promise<boolean> {
  const { records } = await runQuery<{ one: number }>(
    // runs 表自己的主键列叫 id，子表的外键列才叫 run_id
    `SELECT 1 AS one FROM ${table} WHERE ${table === 'runs' ? 'id' : 'run_id'} = $1::uuid LIMIT 1`,
    [runId],
  )
  return records.length > 0
}

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  for (const id of [FLOW_A, FLOW_B, FLOW_C]) {
    await runQuery(
      `INSERT INTO flows (id, name, flow_data) VALUES ($1::uuid, 'run-page-probe', '{}'::jsonb)`,
      [id],
    )
  }
  await insertRun(RUN_DONE, FLOW_A, 'completed', { text: '终稿正文' })
  await insertSpan(RUN_DONE, FLOW_A, 'draft', { text: '节点产出：草稿' })
  await insertSpan(RUN_DONE, FLOW_A, 'skipped', { text: 'x' })
  await runQuery(
    `UPDATE run_node_spans SET status = 'failed' WHERE run_id = $1::uuid AND node_id = 'skipped'`,
    [RUN_DONE],
  )
  await insertRun(RUN_FAILED, FLOW_A, 'failed')
  await insertRun(RUN_LIVE, FLOW_A, 'running')
  await insertRun(RUN_ORPHAN, randomUUID(), 'completed', { text: '孤儿运行的终稿' })
  await insertRun(RUN_B_DONE, FLOW_B, 'completed', { content: 'B 的终稿' })
  await insertRun(RUN_B_LIVE, FLOW_B, 'running')
  await insertRun(RUN_C_DONE, FLOW_C, 'completed')
  await insertRun(RUN_PARTIAL, FLOW_A, 'partial_success', { text: '成功分支的产出' })
  // 账单行：删运行记录后必须还在（成本历史不因删记录而改写）
  for (const id of [RUN_DONE, RUN_B_DONE]) {
    await runQuery(
      `INSERT INTO usage_events (id, source, run_id, usage, cost, priced, created_at)
       VALUES ($1::uuid, 'workflow_run', $2::uuid, '{"inputTokens":10,"outputTokens":5}'::jsonb, 0.01, true, now())`,
      [randomUUID(), id],
    )
  }
})

afterAll(async () => {
  await runQuery(`DELETE FROM usage_events WHERE run_id = ANY($1::uuid[])`, ALL_RUNS).catch(
    () => {},
  )
  for (const table of ['run_node_spans', 'run_node_journal', 'run_checkpoints']) {
    await runQuery(`DELETE FROM ${table} WHERE run_id = ANY($1::uuid[])`, ALL_RUNS).catch(() => {})
  }
  await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, ALL_RUNS).catch(() => {})
  for (const id of [FLOW_A, FLOW_B, FLOW_C]) {
    await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [id]).catch(() => {})
  }
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('toResultText（正文提取）', () => {
  it('text / content / {value} 包装直出；其余对象退回格式化 JSON；空值 null', () => {
    expect(toResultText({ text: '正文' })).toMatchObject({ text: '正文', truncated: false })
    expect(toResultText({ content: '内容' })).toMatchObject({ text: '内容' })
    expect(toResultText({ value: '包装值' })).toMatchObject({ text: '包装值' })
    expect(toResultText('字符串直出')).toMatchObject({ text: '字符串直出', chars: 5 })
    expect(toResultText({ a: 1, b: [2] })).toMatchObject({
      text: '{\n  "a": 1,\n  "b": [\n    2\n  ]\n}',
    })
    expect(toResultText(null)).toBeNull()
    expect(toResultText({})).toBeNull()
  })

  it('超长正文截断并标注全长', () => {
    const r = toResultText('x'.repeat(70_000))!
    expect(r.truncated).toBe(true)
    expect(r.chars).toBe(70_000)
    expect(r.text).toHaveLength(60_000)
  })
})

describe('GET /runs/:runId/result', () => {
  it('已结束：终稿 + 产出清单（只含已完成节点，正文已提取）', async () => {
    const res = await call('GET', `/api/v1/runs/${RUN_DONE}/result`)
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.data).toMatchObject({
      runId: RUN_DONE,
      flowId: FLOW_A,
      status: 'completed',
      final: { text: '终稿正文', truncated: false, chars: 4 },
      finalNote: null,
      deliverablesTruncated: false,
    })
    expect(body.data.deliverables).toEqual([
      {
        nodeId: 'draft',
        nodeLabel: 'draft',
        ordinal: 0,
        status: 'done',
        subflowName: null,
        text: { text: '节点产出：草稿', truncated: false, chars: 7 },
      },
    ])
  })

  it('有终稿但运行没全部完成：finalNote = partial（界面给终稿戴状态帽，挑刺客户第 4 轮）', async () => {
    const body = await json(await call('GET', `/api/v1/runs/${RUN_PARTIAL}/result`))
    expect(body.data.status).toBe('partial_success')
    expect(body.data.final).toEqual({ text: '成功分支的产出', truncated: false, chars: 7 })
    expect(body.data.finalNote).toBe('partial')
    // 全部完成的照旧 null
    expect((await json(await call('GET', `/api/v1/runs/${RUN_DONE}/result`))).data.finalNote).toBeNull()
  })

  it('运行未结束：不查产出清单，终稿标注「等收尾」', async () => {
    const res = await call('GET', `/api/v1/runs/${RUN_LIVE}/result`)
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.data.finalNote).toBe('running')
    expect(body.data.deliverables).toEqual([])
  })

  it('已结束但没有终稿：final 为空并如实标注', async () => {
    const res = await call('GET', `/api/v1/runs/${RUN_FAILED}/result`)
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.data.final).toBeNull()
    expect(body.data.finalNote).toBe('none')
  })

  it('不存在 404；id 不合法 400', async () => {
    expect((await call('GET', `/api/v1/runs/${randomUUID()}/result`)).status).toBe(404)
    expect((await call('GET', '/api/v1/runs/not-a-uuid/result')).status).toBe(400)
  })
})

describe('GET /runs/:runId（运行现场页的元信息，2026-12-26）', () => {
  it('单行与列表行同一形状：归属、输入全文、状态、谱系、账单', async () => {
    const res = await call('GET', `/api/v1/runs/${RUN_DONE}`)
    expect(res.status).toBe(200)
    const single = (await json(res)).data
    expect(single).toMatchObject({
      runId: RUN_DONE,
      flowId: FLOW_A,
      flowName: 'run-page-probe',
      status: 'completed',
      source: 'canvas',
      input: 'x',
      inputPreview: 'x',
      directoryId: null,
      resumedFromRunId: null,
      stopReason: null,
      priced: true,
    })
    expect(Number(single.cost)).toBeCloseTo(0.01)
    // 与列表里的同一行逐字段一致（同一份映射，两处不许漂）
    const list = await json(await call('GET', `/api/v1/runs?flowId=${FLOW_A}&limit=50`))
    const row = (list.data as Array<Record<string, unknown>>).find((r) => r.runId === RUN_DONE)
    expect(row).toEqual(single)
  })

  it('不存在 404；id 不合法 400', async () => {
    expect((await call('GET', `/api/v1/runs/${randomUUID()}`)).status).toBe(404)
    expect((await call('GET', '/api/v1/runs/not-a-uuid')).status).toBe(400)
  })

  it('参数路由排在静态路径之后：/stats 与 /orphans/count 不会被 /:runId 吃掉', async () => {
    expect((await call('GET', '/api/v1/runs/stats')).status).toBe(200)
    expect((await call('GET', '/api/v1/runs/orphans/count')).status).toBe(200)
  })
})

describe('DELETE /runs/:runId', () => {
  it('已收尾：删除运行与轨迹；账单行保留；写审计（目标类型 run）', async () => {
    expect(await rowExists('run_node_spans', RUN_DONE)).toBe(true)
    const res = await call('DELETE', `/api/v1/runs/${RUN_DONE}`)
    expect(res.status).toBe(200)
    expect((await json(res)).data).toEqual({ runId: RUN_DONE, deleted: true })
    expect(await rowExists('runs', RUN_DONE)).toBe(false)
    expect(await rowExists('run_node_spans', RUN_DONE)).toBe(false)
    expect(await rowExists('usage_events', RUN_DONE)).toBe(true)
    expect(auditSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'run.delete',
        target: { type: 'run', id: RUN_DONE },
        detail: { flowId: FLOW_A, status: 'completed' },
      }),
    )
  })

  it('在途（状态非终态）：409，行不动', async () => {
    const res = await call('DELETE', `/api/v1/runs/${RUN_LIVE}`)
    expect(res.status).toBe(409)
    expect((await json(res)).error).toContain('先取消')
    expect(await rowExists('runs', RUN_LIVE)).toBe(true)
  })

  it('不存在 404', async () => {
    expect((await call('DELETE', `/api/v1/runs/${randomUUID()}`)).status).toBe(404)
  })
})

describe('DELETE /runs/orphans 与删流程级联', () => {
  it('清除已删流程留下的运行记录：只动孤儿的终态运行', async () => {
    listOrphansMock.mockResolvedValue([RUN_ORPHAN])
    const res = await call('DELETE', '/api/v1/runs/orphans')
    expect(res.status).toBe(200)
    expect((await json(res)).data).toEqual({ deleted: 1 })
    expect(await rowExists('runs', RUN_ORPHAN)).toBe(false)
    // 有流程的运行不受波及
    expect(await rowExists('runs', RUN_C_DONE)).toBe(true)
    expect(auditSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'runs.delete_orphans', detail: { deleted: 1 } }),
    )
  })

  it('删流程带 ?deleteRuns=1：级联删它已收尾的运行（账单保留），在途的留下并如实报数', async () => {
    const res = await call('DELETE', `/api/v1/workflows/${FLOW_B}?deleteRuns=1`)
    expect(res.status).toBe(200)
    const body = await json(res)
    expect(body.data).toMatchObject({ deleted: true, id: FLOW_B, runsDeleted: 1, runsKept: 1 })
    expect(await rowExists('runs', RUN_B_DONE)).toBe(false)
    expect(await rowExists('runs', RUN_B_LIVE)).toBe(true)
    expect(await rowExists('usage_events', RUN_B_DONE)).toBe(true)
    expect(auditSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'workflow.delete',
        target: { type: 'workflow', id: FLOW_B },
        // 被删流程的名字进审计（2026-12-31 产品经理走查第 2 轮 P3-1）：删完就查不到名字了
        detail: { name: 'run-page-probe', deleteRuns: true, runsDeleted: 1, runsKept: 1 },
      }),
    )
  })

  it('删流程不带级联：运行记录照旧留下（既有行为不变）', async () => {
    const res = await call('DELETE', `/api/v1/workflows/${FLOW_C}`)
    expect(res.status).toBe(200)
    expect((await json(res)).data).toEqual({ deleted: true, id: FLOW_C })
    expect(await rowExists('runs', RUN_C_DONE)).toBe(true)
  })
})
