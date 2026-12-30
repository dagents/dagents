import { describe, it, expect } from 'vitest'
import { CLI_INSTALL_HINTS, cliInstallHint } from '@/lib/cli-install-hints'
import { AGENT_KINDS } from '@/lib/agents-catalog'
import { trialStoppedAtInputNode } from '@/lib/trial-stopped-at-input'
import type { RunNodeSpan } from '@/lib/node-spans'

/**
 * 产品经理走查第 3 轮的两张小单源：CLI 安装入口（P3-5）与「试运行停在等待输入」
 * 的判据（P2-3）。
 */
describe('cli-install-hints', () => {
  it('每个受支持的 kind 都有安装命令与官方指南（加 kind 不加入口 → 这里红）', () => {
    for (const k of AGENT_KINDS) {
      const hint = cliInstallHint(k.kind)
      expect(hint, k.kind).not.toBeNull()
      expect(hint!.command).toMatch(/^npm install -g /)
      expect(hint!.docsUrl).toMatch(/^https:\/\/[^/]+\//)
    }
  })

  it('npm 包名与 docker-entrypoint 的 DAGENTS_CLI_INSTALL 同一批', () => {
    expect(CLI_INSTALL_HINTS.claude.command).toContain('@anthropic-ai/claude-code')
    expect(CLI_INSTALL_HINTS.openclaw.command).toContain('openclaw')
  })

  it('表里没有的 kind → null（旧网关多报一个也不出安装行）', () => {
    expect(cliInstallHint('codex')).toBeNull()
    expect(cliInstallHint('toString')).toBeNull()
  })
})

describe('trialStoppedAtInputNode', () => {
  const span = (over: Partial<RunNodeSpan>): RunNodeSpan => ({
    nodeId: 'ask',
    nodeLabel: 'ask',
    nodeType: 'humanInput',
    ordinal: 0,
    status: 'stopped',
    error: null,
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    tokens: null,
    cost: null,
    traceId: null,
    input: null,
    output: null,
    ...over,
  })

  it('试运行 + stopped + 一个 stopped 的人审节点 → 节点名（没 label 退回 id）', () => {
    // 真机 span 的 nodeType 是 data.name（e2e 首跑逮出：此前只认 humanInput，标记条从不出）
    expect(span({}).nodeType).toBe('humanInput')
    expect(trialStoppedAtInputNode([span({ nodeLabel: '确认范围' })], 'stopped', true)).toBe(
      '确认范围',
    )
    expect(
      trialStoppedAtInputNode(
        [span({ nodeLabel: '确认范围', nodeType: 'humanInputAgentflow' })],
        'stopped',
        true,
      ),
    ).toBe('确认范围')
    expect(trialStoppedAtInputNode([span({ nodeLabel: null })], 'stopped', true)).toBe('ask')
    expect(trialStoppedAtInputNode([span({ nodeLabel: '  ' })], 'stopped', true)).toBe('ask')
  })

  it('不是试运行 / 不是 stopped / 没有人审节点停着 → null', () => {
    const spans = [span({ nodeLabel: '确认范围' })]
    expect(trialStoppedAtInputNode(spans, 'stopped', false)).toBeNull()
    expect(trialStoppedAtInputNode(spans, 'awaiting', true)).toBeNull()
    expect(trialStoppedAtInputNode(spans, 'failed', true)).toBeNull()
    expect(trialStoppedAtInputNode([], 'stopped', true)).toBeNull()
    // 人审节点正常完成（预供了答案）不算
    expect(
      trialStoppedAtInputNode([span({ status: 'done', nodeLabel: '确认范围' })], 'done', true),
    ).toBeNull()
  })
})
