/**
 * 首页以结果为中心（2026-12-26）——流程卡片的两组新数据的测试：
 *   1. `buildOutputPreview`（纯函数）：Markdown 只留文字、表格相连、截断收尾；
 *      字符串化 JSON 被 SQL 保险丝截断后仍取得到正文头。
 *   2. `POST /runs/summary`（真库 dagents_gw_test，自插自清）：
 *      - 最近一次**留下产出**的运行：最新一次失败不遮住上一次的产出；试运行
 *        （产物隔离）与在途的不计；`{ value }` 形状同样取得到正文；
 *      - 触发源：启用调度里最早的游标 + 它的名字 / cron / 时区，Webhook 是否
 *        启用；没配触发源的流程字段为空；
 *      - 保险丝：SQL 侧把顶层长字符串截到 2000 字符，结构与其余键原样保留。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import { buildOutputPreview, OUTPUT_PREVIEW_MAX } from '../lib/output-preview.js'
import { summarizeRunsByFlow } from '../repositories/runs.repo.js'
import { insertSchedule, upsertWebhook } from '../repositories/flow-triggers.repo.js'

const flowA = randomUUID() // 有产出 + 最新一次失败 + 两个定时 + Webhook
const flowB = randomUUID() // 只有产出，没配触发源
const flowC = randomUUID() // 跑过但没留下产出（SQL NULL 与 JSON null）
const flowD = randomUUID() // 从没跑过
const flowE = randomUUID() // 产出的正文超长（对象形状）
const flowF = randomUUID() // 等人应答的运行不被「最新一次已收尾」盖掉（2026-12-29 产品走查 P1-3）
const FLOWS = [flowA, flowB, flowC, flowD, flowE, flowF]
const runIds: string[] = []

const LONG_SENTENCE = '三个竞品里 A 最贵，B 次之，C 最便宜。'
const REPORT = `# 本周竞品定价对比\n\n${LONG_SENTENCE.repeat(300)}\n\n## 建议\n\n- 先盯 A 的调价\n- 再看 B 的促销`

async function insertRun(
  flowId: string,
  status: string,
  opts: { output?: unknown; source?: string; agoMs?: number },
): Promise<string> {
  const id = randomUUID()
  runIds.push(id)
  // output 缺席 = SQL NULL（没产出）；显式 null = JSON null 字面量
  const outputJson = opts.output === undefined ? null : JSON.stringify(opts.output)
  await runQuery(
    `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at,
                       finished_at, duration_ms, cost, source, created_at)
     VALUES ($1::uuid, $2, $3, $4, '{}'::jsonb, $5::jsonb, NOW(), NOW(), 10, 0, $6,
             NOW() - ($7 || ' milliseconds')::interval)`,
    [
      id,
      `card-${runIds.length}`,
      flowId,
      status,
      outputJson,
      opts.source ?? 'canvas',
      String(opts.agoMs ?? 0),
    ],
  )
  return id
}

const json = async (res: Response): Promise<Record<string, any>> =>
  (await res.json()) as Record<string, any>

async function summaryOf(flowIds: string[]): Promise<Map<string, Record<string, any>>> {
  const res = await app.request('/api/v1/runs/summary', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ flowIds }),
  })
  expect(res.status).toBe(200)
  const summaries = (await json(res)).data.summaries as Array<Record<string, any>>
  return new Map(summaries.map((s) => [s.flowId, s]))
}

let runOld: string
let runFail: string
const nextSoon = new Date(Date.now() + 60 * 60 * 1000)
const nextLater = new Date(Date.now() + 5 * 60 * 60 * 1000)

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  for (const id of FLOWS) {
    await runQuery(
      `INSERT INTO flows (id, name, description, flow_data, status)
       VALUES ($1::uuid, 'gw-runs-summary-card', '', '{"nodes":[],"edges":[]}'::jsonb, 'draft')`,
      [id],
    )
  }
  // A：三小时前交了一份长报告 → 两小时前一次试运行（产物隔离，不上卡片）→ 五分钟前失败
  runOld = await insertRun(flowA, 'completed', { output: REPORT, agoMs: 3 * 60 * 60 * 1000 })
  await insertRun(flowA, 'completed', {
    output: '试运行的产物',
    source: 'trial',
    agoMs: 2 * 60 * 60 * 1000,
  })
  runFail = await insertRun(flowA, 'failed', { agoMs: 5 * 60 * 1000 })
  await insertSchedule({
    flowId: flowA,
    name: '每天早上',
    cron: '0 9 * * *',
    timezone: 'Asia/Shanghai',
    inputJson: '{}',
    directoryId: null,
    enabled: true,
    nextRunAt: nextLater,
    catchUp: 'skip',
    overlap: 'skip',
  })
  await insertSchedule({
    flowId: flowA,
    name: '每周一',
    cron: '0 8 * * 1',
    timezone: 'Asia/Shanghai',
    inputJson: '{}',
    directoryId: null,
    enabled: true,
    nextRunAt: nextSoon,
    catchUp: 'skip',
    overlap: 'skip',
  })
  // 停用的调度游标更早，但它不会起跑——不计
  await insertSchedule({
    flowId: flowA,
    name: '已停用',
    cron: '0 7 * * *',
    timezone: '',
    inputJson: '{}',
    directoryId: null,
    enabled: false,
    nextRunAt: new Date(Date.now() - 60 * 1000),
    catchUp: 'skip',
    overlap: 'skip',
  })
  await upsertWebhook({
    flowId: flowA,
    tokenHash: `hash-${flowA}`,
    enabled: true,
    directoryId: null,
  })
  // B：一次完成的运行，{ value } 形状的产出；没有触发源
  await insertRun(flowB, 'completed', { output: { value: '周报：本周发布 v0.3。' } })
  // C：两次都「有 output 列」但没有正文——SQL NULL 与 JSON null 字面量；Webhook 停用
  await insertRun(flowC, 'failed', { agoMs: 60 * 1000 })
  await insertRun(flowC, 'completed', { output: null })
  await upsertWebhook({
    flowId: flowC,
    tokenHash: `hash-${flowC}`,
    enabled: false,
    directoryId: null,
  })
  // E：对象形状、正文超长（保险丝的对象分支）
  await insertRun(flowE, 'completed', { output: { text: '长'.repeat(5000), json: { ok: true } } })
  // F：一条早先挂起等输入的运行、之后又一次完成、再一条新的挂起——
  //    最新一次是挂起；「有人在等你」两条
  await insertRun(flowF, 'awaiting_input', { agoMs: 3 * 60_000 })
  await insertRun(flowF, 'completed', { agoMs: 2 * 60_000, output: { text: '上一次的结果' } })
  await insertRun(flowF, 'awaiting_input', { agoMs: 60_000 })
})

afterAll(async () => {
  await runQuery(`DELETE FROM flow_schedules WHERE flow_id = ANY($1::uuid[])`, [
    [flowA, flowC],
  ]).catch(() => {})
  await runQuery(`DELETE FROM flow_webhooks WHERE flow_id = ANY($1::uuid[])`, [
    [flowA, flowC],
  ]).catch(() => {})
  if (runIds.length)
    await runQuery(`DELETE FROM runs WHERE id = ANY($1::uuid[])`, [runIds]).catch(() => {})
  for (const id of FLOWS) {
    await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [id]).catch(() => {})
  }
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

describe('buildOutputPreview（纯函数）', () => {
  it('Markdown 只留文字：标题井号 / 加粗 / 行内代码 / 列表记号去掉，空白折叠', () => {
    expect(buildOutputPreview('# 标题\n\n正文 **加粗** 与 `代码`\n- 第一项\n- 第二项')).toBe(
      '标题 正文 加粗 与 代码 第一项 第二项',
    )
  })

  it('超长截到 200 字符并以「…」收尾；上限可传', () => {
    const preview = buildOutputPreview(REPORT)!
    expect(preview).toHaveLength(OUTPUT_PREVIEW_MAX)
    expect(preview.endsWith('…')).toBe(true)
    expect(preview.startsWith('本周竞品定价对比 三个竞品里 A 最贵')).toBe(true)
    expect(buildOutputPreview('一二三四五', 4)).toBe('一二三…')
  })

  it('表格：分隔行整行丢掉，单元格用「·」相连', () => {
    expect(buildOutputPreview('| 竞品 | 价格 |\n| --- | ---: |\n| A | $10 |')).toBe(
      '竞品 · 价格 A · $10',
    )
  })

  it('字符串化 JSON 被截断（SQL 保险丝之后 JSON.parse 必然失败）仍取得到正文头', () => {
    const truncated = `{"text":"${'本周进展。'.repeat(600)}`
    expect(buildOutputPreview(truncated)).toHaveLength(OUTPUT_PREVIEW_MAX)
    expect(buildOutputPreview(truncated)!.startsWith('本周进展。')).toBe(true)
    // 转义还原；截在半个转义上的尾巴不带进来
    expect(buildOutputPreview('{"text":"第一行\\n第二行 \\u4e2d\\u56')).toBe('第一行 第二行 中')
  })

  it('空文本、只有记号的文本没有预览；孤零零的「#」是文字不是记号', () => {
    expect(buildOutputPreview(null)).toBeNull()
    expect(buildOutputPreview('')).toBeNull()
    expect(buildOutputPreview('   \n\n')).toBeNull()
    expect(buildOutputPreview('# 标题\n---\n|---|---|')).toBe('标题')
    expect(buildOutputPreview('---\n| --- | --- |')).toBeNull()
    expect(buildOutputPreview('#')).toBe('#')
  })
})

describe('POST /runs/summary：卡片面（真库）', () => {
  it('最近一次留下产出的运行 + 两行预览：最新一次失败不遮住上一次的产出，试运行不计', async () => {
    const a = (await summaryOf([flowA])).get(flowA)!
    // 状态徽章说的是最新一次
    expect(a.latestStatus).toBe('failed')
    expect(a.latestRunId).toBe(runFail)
    // 「上次产出」说的是上一次交了什么
    expect(a.latestOutputRunId).toBe(runOld)
    expect(a.latestOutputPreview!.startsWith('本周竞品定价对比 三个竞品里 A 最贵')).toBe(true)
    expect(a.latestOutputPreview).toHaveLength(OUTPUT_PREVIEW_MAX)
    expect(new Date(a.latestOutputAt).getTime()).toBeLessThan(Date.now())
  })

  it('等人应答的运行：awaitingRunId 指最近一条、awaitingCount 计全（最新一次收尾了也不盖掉）', async () => {
    const f = (await summaryOf([flowF])).get(flowF)!
    expect(f.awaitingCount).toBe(2)
    expect(typeof f.awaitingRunId).toBe('string')
    // 最新一次就是挂起 → 两者一致
    expect(f.awaitingRunId).toBe(f.latestRunId)
    expect(f.latestStatus).toBe('awaiting_input')
    // 「上次产出」仍指向中间那次完成
    expect(f.latestOutputPreview).toBe('上一次的结果')
    // 没有挂起的流程：0 / null
    const b = (await summaryOf([flowB])).get(flowB)!
    expect(b.awaitingCount).toBe(0)
    expect(b.awaitingRunId).toBeNull()
  })

  it('{ value } 形状的产出取得到正文；没配触发源的流程触发字段为空', async () => {
    const b = (await summaryOf([flowB])).get(flowB)!
    expect(b.latestOutputPreview).toBe('周报：本周发布 v0.3。')
    expect(b.scheduleCount).toBe(0)
    expect(b.scheduleName).toBeNull()
    expect(b.nextRunAt).toBeNull()
    expect(b.webhookEnabled).toBe(false)
  })

  it('触发源：启用调度里最早的游标与它的名字 / cron / 时区（停用的不计）；Webhook 启用', async () => {
    const a = (await summaryOf([flowA, flowC])).get(flowA)!
    expect(a.scheduleCount).toBe(2)
    expect(a.scheduleName).toBe('每周一')
    expect(a.scheduleCron).toBe('0 8 * * 1')
    expect(a.scheduleTimezone).toBe('Asia/Shanghai')
    expect(Math.abs(new Date(a.nextRunAt).getTime() - nextSoon.getTime())).toBeLessThan(10_000)
    expect(a.webhookEnabled).toBe(true)
  })

  it('跑过但没留下产出（SQL NULL / JSON null）/ 从没跑过：latestOutput* 皆 null；停用的 Webhook 不算启用', async () => {
    const byId = await summaryOf([flowC, flowD])
    for (const id of [flowC, flowD]) {
      const row = byId.get(id)!
      expect(row.latestOutputRunId).toBeNull()
      expect(row.latestOutputAt).toBeNull()
      expect(row.latestOutputPreview).toBeNull()
    }
    expect(byId.get(flowC)!.runCount).toBe(2)
    expect(byId.get(flowD)!.runCount).toBe(0)
    expect(byId.get(flowC)!.webhookEnabled).toBe(false)
    // 没有触发源的流程，触发字段是「零值」而不是缺席——控制台不必逐字段判空
    expect(byId.get(flowD)).toMatchObject({
      scheduleCount: 0,
      scheduleName: null,
      scheduleCron: null,
      scheduleTimezone: null,
      nextRunAt: null,
      webhookEnabled: false,
    })
  })

  it('保险丝：SQL 侧把顶层长字符串截到 2000 字符，对象形状的其余键原样保留', async () => {
    const rows = await summarizeRunsByFlow([flowA, flowE])
    const byId = new Map(rows.map((r) => [r.flow_id, r]))
    // 字符串产出
    const a = byId.get(flowA)!.output
    expect(typeof a).toBe('string')
    expect(a as string).toHaveLength(2000)
    expect((a as string).startsWith('# 本周竞品定价对比')).toBe(true)
    // 对象产出：text 截短，json 这个非字符串值不动
    const e = byId.get(flowE)!.output as { text: string; json: unknown }
    expect(e.text).toHaveLength(2000)
    expect(e.json).toEqual({ ok: true })
    // 预览不受保险丝影响（预览本来只要 200 字符）
    expect((await summaryOf([flowE])).get(flowE)!.latestOutputPreview).toHaveLength(
      OUTPUT_PREVIEW_MAX,
    )
  })
})
