import { describe, it, expect } from 'vitest'
import { agents } from '@/i18n/en/agents'
import { agentFactory } from '@/i18n/en/agent-factory'
import { chat } from '@/i18n/en/chat'
import { common } from '@/i18n/en/common'
import { flows } from '@/i18n/en/flows'
import { runs } from '@/i18n/en/runs'
import { settings } from '@/i18n/en/settings'
import { en } from '@/i18n/en'
import { STOP_REASON_LABEL } from '@/lib/run-status'
import { RUN_SOURCE_FILTERS, RUN_SOURCE_LABEL, RUN_STATUS_GROUPS } from '@/lib/runs'
import { scheduleLastStatusLabel } from '@/lib/flow-triggers'

/**
 * en/runs 词典护栏（2026-11 全局运行页 / 定时 / Webhook）：
 * 词典是六个模块 spread 合并、同名键静默覆盖 —— 本模块若重定义既有键，会悄悄
 * 改掉别处的译文（如「运行」同时是运行按钮与状态词）。这里钉住三件事：
 *   §1 与既有模块零同键；
 *   §2 每个词条值非空、占位符与中文键成对出现；
 *   §3 经 `t(label)` 渲染的映射表（来源 / 分组 / 上次触发 / 中止来源）全部有译。
 */
const PREEXISTING = { common, agents, flows, settings, chat, agentFactory }

function placeholders(s: string): string[] {
  return [...s.matchAll(/\{([a-zA-Z]+)\}/g)].map((m) => m[1]!).sort()
}

describe('en/runs 词典', () => {
  it('§1 不与既有六个模块同键（否则 spread 合并会静默覆盖既有译文）', () => {
    const clashes = Object.entries(PREEXISTING).flatMap(([mod, dict]) =>
      Object.keys(runs)
        .filter((k) => k in dict)
        .map((k) => `${JSON.stringify(k)} <- ${mod}`),
    )
    expect(clashes).toEqual([])
  })

  it('§2 每个词条都有英文值；{占位符} 在键与值里成对出现', () => {
    const problems: string[] = []
    for (const [key, value] of Object.entries(runs)) {
      if (typeof value !== 'string' || value.trim() === '') problems.push(`${key}: 空译文`)
      const a = placeholders(key).join(',')
      const b = placeholders(value).join(',')
      if (a !== b) problems.push(`${key}: 占位符不一致（${a} vs ${b}）`)
    }
    expect(problems).toEqual([])
  })

  it('§3 映射表词条（渲染处走 t(label)，扫描测试看不到）全部在合并词典里', () => {
    const labels = new Set<string>()
    for (const g of RUN_STATUS_GROUPS) labels.add(g.label)
    for (const f of RUN_SOURCE_FILTERS) labels.add(f.label)
    for (const label of Object.values(RUN_SOURCE_LABEL)) labels.add(label)
    for (const s of ['started', 'skipped', 'failed'] as const) {
      const label = scheduleLastStatusLabel(s)
      if (label) labels.add(label)
    }
    for (const label of Object.values(STOP_REASON_LABEL)) labels.add(label)
    const missing = [...labels].filter((label) => !(label in en))
    expect(missing).toEqual([])
  })

  it('§3b 运行页用到的通用键复用既有词条（不重译）', () => {
    for (const key of ['全部', '进行中', '待输入', '已完成', '失败', '试运行', '续跑']) {
      expect(key in en, key).toBe(true)
      expect(key in runs, `${key} 不该在 runs 模块重译`).toBe(false)
    }
  })
})
