/**
 * 持久挂起（HumanInput checkpoint 轨）应答窗测试 — 2026-11-08 溢出/死胡同修复：
 *
 * ① checkpointAwaitingWindowMs：持久轨缺省 24h（不再是聊天轨的 5min），
 *    环境变量可覆盖，坏值回退缺省；
 * ② answer 端点对超时挂起的自愈收敛（convergeExpiredAwaitingRun）：
 *    过期 awaiting → runs failed + checkpoint terminal + 409（此前只 409
 *    不收敛，长活网关上用户无限期卡「待输入」死胡同）。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { AppDataSource, runQuery } from '@dagents/db'
import { app } from '../app.js'
import { assertTestDatabase } from '../test-support/gw-test-db.js'
import {
  checkpointAwaitingWindowMs,
  convergeExpiredAwaitingRun,
  upsertCheckpoint,
} from '../repositories/run-checkpoints.repo.js'

const DAY_MS = 86_400_000

beforeAll(async () => {
  if (!AppDataSource.isInitialized) await AppDataSource.initialize()
  assertTestDatabase(AppDataSource)
})

describe('checkpointAwaitingWindowMs（持久轨应答窗）', () => {
  it('缺省 24h——不再继承聊天内存轨的 5 分钟（人工验收要给人充分时间）', () => {
    const prev = process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS
    delete process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS
    try {
      expect(checkpointAwaitingWindowMs()).toBe(DAY_MS)
    } finally {
      if (prev !== undefined) process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS = prev
    }
  })

  it('环境变量可覆盖；坏值（非数字/非正数）回退缺省而非 NaN（NaN = 永不过期）', () => {
    const prev = process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS
    try {
      process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS = '3600000'
      expect(checkpointAwaitingWindowMs()).toBe(3_600_000)
      process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS = 'garbage'
      expect(checkpointAwaitingWindowMs()).toBe(DAY_MS)
      process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS = '-5'
      expect(checkpointAwaitingWindowMs()).toBe(DAY_MS)
    } finally {
      if (prev !== undefined) process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS = prev
      else delete process.env.HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS
    }
  })
})

describe('convergeExpiredAwaitingRun（answer 端点超时自愈）', () => {
  /** 造一套最小现场：flows + runs(awaiting_input) + checkpoint(awaiting, 已过期)。 */
  async function seedExpiredAwaiting(): Promise<string> {
    const flowId = randomUUID()
    const runId = randomUUID()
    await runQuery(
      `INSERT INTO flows (id, name, description, flow_data, status)
       VALUES ($1::uuid, 'awaiting-test', 'test', '{}', 'draft')`,
      [flowId],
    )
    await runQuery(
      `INSERT INTO runs (id, identifier, pipeline_id, status, input, output, started_at, cost)
       VALUES ($1::uuid, $2::text, $3::uuid, 'awaiting_input', 'null', 'null', NOW(), 0)`,
      [runId, runId, flowId],
    )
    await upsertCheckpoint({
      runId,
      flowId,
      status: 'awaiting_input',
      topoHash: 'x',
      snapshot: {},
      awaiting: {
        nodeId: 'node_gate',
        prompt: '终稿是否达到验收标准？',
        inputType: 'text',
        options: [],
        deadlineAt: new Date(Date.now() - 60_000).toISOString(), // 1 分钟前已过期
      },
    })
    return runId
  }

  async function runStatusOf(runId: string): Promise<string | null> {
    const { records } = await runQuery<{ status: string }>(
      `SELECT status FROM runs WHERE id = $1::uuid`,
      [runId],
    )
    return records[0]?.status ?? null
  }

  async function checkpointStatusOf(runId: string): Promise<string | null> {
    const { records } = await runQuery<{ status: string }>(
      `SELECT status FROM run_checkpoints WHERE run_id = $1::uuid`,
      [runId],
    )
    return records[0]?.status ?? null
  }

  it('answer 端点：过期挂起 → 409 + runs 收敛 failed + checkpoint terminal（不再死胡同）', async () => {
    const runId = await seedExpiredAwaiting()
    const res = await app.request(`/api/v1/workflows/runs/${runId}/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ answer: '通过' }),
    })
    expect(res.status).toBe(409)
    const body = (await res.json()) as { error?: string }
    expect(body.error).toContain('已超时')
    expect(await runStatusOf(runId)).toBe('failed')
    expect(await checkpointStatusOf(runId)).toBe('terminal')
  })

  it('convergeExpiredAwaitingRun 幂等：重复收敛不炸、状态不被二次改写', async () => {
    const runId = await seedExpiredAwaiting()
    await convergeExpiredAwaitingRun(runId)
    await convergeExpiredAwaitingRun(runId) // 再跑一次（answer 重试场景）
    expect(await runStatusOf(runId)).toBe('failed')
    expect(await checkpointStatusOf(runId)).toBe('terminal')
  })
})
