/**
 * 审计覆盖面（挑刺客户第 4 轮）：审计页自称「全部写操作」，此前只有流程 / Provider /
 * 运行三类在写——Webhook 凭证的铸造 / 轮换 / 删除、调度、花费上限、站外通知配置、
 * 项目目录、Agent 全都没有痕迹。这里钉住每一类写操作都调了 recordAudit（参数形状：
 * 动作名 + 目标类型 / id），并且 **detail 里永远没有 token / 密钥**。
 *
 * recordAudit 用替身捕获（audit.test.ts 会把共享库的 audit_log 整表删掉重建，真写再读
 * 的断言会凭空少行）；路由本身走真实现、打真库。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'

const auditSpy = vi.hoisted(() => vi.fn(async (_c: unknown, _ctx: unknown) => {}))
vi.mock('../audit.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../audit.js')>()
  return { ...actual, recordAudit: auditSpy }
})

/** 网关自己分配流程 id（不采信客户端给的）——beforeAll 里从建流程的回包取。 */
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
type AuditCall = {
  action: string
  target: { type: string; id: string }
  detail?: Record<string, unknown>
}
const calls = (): AuditCall[] => auditSpy.mock.calls.map((c) => c[1] as AuditCall)
const actions = (): string[] => calls().map((c) => c.action)

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
  const res = await call('POST', '/api/v1/workflows', {
    name: 'audit-coverage-probe',
    flowData: { nodes: [], edges: [] },
  })
  expect([200, 201]).toContain(res.status)
  FLOW = (await json(res)).data.flow.id as string
  expect(FLOW).toBeTruthy()
})

afterAll(async () => {
  await runQuery(`DELETE FROM flow_schedules WHERE flow_id = $1::uuid`, [FLOW]).catch(() => {})
  await runQuery(`DELETE FROM flow_webhooks WHERE flow_id = $1::uuid`, [FLOW]).catch(() => {})
  await runQuery(`DELETE FROM flows WHERE id = $1::uuid`, [FLOW]).catch(() => {})
  if (AppDataSource.isInitialized) await AppDataSource.destroy()
})

beforeEach(() => {
  auditSpy.mockClear()
})

describe('触发源与平台设置的写操作都进审计', () => {
  it('Webhook：铸造 / 轮换 / 删除各一行，目标是 token，detail 不带 token 明文', async () => {
    const minted = await call('PUT', `/api/v1/workflows/${FLOW}/webhook`, { enabled: true })
    expect(minted.status).toBe(200)
    const token = (await json(minted)).data.webhook.token as string
    expect(token).toBeTruthy()
    expect(actions()).toEqual(['webhook.mint'])
    expect(calls()[0]!.target.type).toBe('token')
    expect(JSON.stringify(calls()[0]!.detail)).not.toContain(token)

    const rotated = await call('PUT', `/api/v1/workflows/${FLOW}/webhook`, {
      enabled: false,
      rotate: true,
    })
    const token2 = (await json(rotated)).data.webhook.token as string
    expect(actions()).toContain('webhook.rotate')
    expect(token2).not.toBe(token)
    for (const c of calls()) expect(JSON.stringify(c.detail)).not.toContain(token2)

    auditSpy.mockClear()
    expect((await call('DELETE', `/api/v1/workflows/${FLOW}/webhook`)).status).toBe(200)
    expect(actions()).toEqual(['webhook.delete'])
  })

  it('调度：新建 / 更新 / 删除，目标是所属工作流', async () => {
    const created = await call('POST', `/api/v1/workflows/${FLOW}/schedules`, {
      cron: '0 9 * * mon-fri',
      name: 'audit-probe',
    })
    expect(created.status).toBe(201)
    const scheduleId = (await json(created)).data.schedule.id as string
    expect(calls()[0]).toMatchObject({
      action: 'schedule.create',
      target: { type: 'workflow', id: FLOW },
    })
    expect(calls()[0]!.detail).toMatchObject({ cron: '0 9 * * mon-fri', enabled: true })

    auditSpy.mockClear()
    expect(
      (await call('PATCH', `/api/v1/schedules/${scheduleId}`, { enabled: false })).status,
    ).toBe(200)
    expect(calls()[0]).toMatchObject({
      action: 'schedule.update',
      target: { type: 'workflow', id: FLOW },
    })
    expect(calls()[0]!.detail).toMatchObject({ changedFields: ['enabled'] })

    auditSpy.mockClear()
    expect((await call('DELETE', `/api/v1/schedules/${scheduleId}`)).status).toBe(200)
    expect(calls()[0]).toMatchObject({
      action: 'schedule.delete',
      target: { type: 'workflow', id: FLOW },
    })
  })

  it('花费上限与站外通知配置：目标是 app_settings，通知密钥不进 detail', async () => {
    const before = (await json(await call('GET', '/api/v1/budget'))).data as {
      limits: { dailyUsd: number | null; monthlyUsd: number | null }
    }
    expect((await call('PUT', '/api/v1/budget', { dailyUsd: 12.5 })).status).toBe(200)
    expect(calls()[0]).toMatchObject({
      action: 'app_settings.budget_update',
      target: { type: 'app_settings', id: 'budget' },
    })
    expect(calls()[0]!.detail).toMatchObject({ after: { dailyUsd: 12.5 } })
    // 复位（别把测试库的上限留给别的用例）
    await call('PUT', '/api/v1/budget', before.limits)

    auditSpy.mockClear()
    const saved = await call('PUT', '/api/v1/run-events/config', {
      url: 'https://hooks.example.test/run',
      secret: 's3cr3t-audit-probe',
    })
    expect(saved.status).toBe(200)
    expect(calls()[0]).toMatchObject({
      action: 'app_settings.run_events_update',
      target: { type: 'app_settings', id: 'run-events' },
    })
    expect(calls()[0]!.detail).toMatchObject({
      configured: true,
      signed: true,
      urlHost: 'hooks.example.test',
    })
    expect(JSON.stringify(calls()[0]!.detail)).not.toContain('s3cr3t')
    expect(JSON.stringify(calls()[0]!.detail)).not.toContain('/run')
    await call('PUT', '/api/v1/run-events/config', { url: null, secret: null })
  })
})

describe('项目目录与 Agent 的写操作都进审计', () => {
  it('目录：新增 / 更新 / 删除', async () => {
    // 目录要真在磁盘上（网关建登记时会看一眼）
    const dir = await mkdtemp(join(tmpdir(), 'audit-coverage-probe-'))
    const created = await call('POST', '/api/v1/directories', { path: dir })
    expect([200, 201]).toContain(created.status)
    const id = (await json(created)).data.directory.id as string
    expect(calls()[0]).toMatchObject({
      action: 'directory.create',
      target: { type: 'directory', id },
    })

    auditSpy.mockClear()
    expect((await call('PATCH', `/api/v1/directories/${id}`, { name: '改名了' })).status).toBe(200)
    expect(calls()[0]).toMatchObject({
      action: 'directory.update',
      target: { type: 'directory', id },
    })

    auditSpy.mockClear()
    expect((await call('DELETE', `/api/v1/directories/${id}`)).status).toBe(200)
    expect(calls()[0]).toMatchObject({
      action: 'directory.delete',
      target: { type: 'directory', id },
    })
    await rm(dir, { recursive: true, force: true })
  })

  it('Agent：新建 / 更新 / 删除', async () => {
    const created = await call('POST', '/api/v1/agents', {
      name: 'audit-coverage-probe',
      kind: 'claude',
    })
    expect([200, 201]).toContain(created.status)
    const id = (await json(created)).data.id as string
    expect(calls()[0]).toMatchObject({
      action: 'agent.create',
      target: { type: 'agent', id },
      detail: { name: 'audit-coverage-probe', kind: 'claude' },
    })
    auditSpy.mockClear()
    expect(
      (await call('PATCH', `/api/v1/agents/${id}`, { name: 'audit-coverage-probe-2' })).status,
    ).toBe(200)
    expect(calls()[0]).toMatchObject({ action: 'agent.update', target: { type: 'agent', id } })

    auditSpy.mockClear()
    const deleted = await call('DELETE', `/api/v1/agents/${id}`)
    expect(deleted.status).toBe(200)
    expect(calls()[0]).toMatchObject({ action: 'agent.delete', target: { type: 'agent', id } })
  })
})
