/**
 * generate-failure-explain —— 「一句话生成」失败的人话层（产品经理走查第 2 轮 P3-6）：
 *   §1 llm 阶段：没模型 → 去设置；有模型但没答上来 → 稍等重试（也给入口）
 *   §2 validation 阶段：模型答了但画不出流程 → 把需求说具体（示例）；不给入口
 *   §3 too_large / 认不出 / 没信封：原文永远在，没有硬凑的建议
 */
import { describe, it, expect } from 'vitest'
import { explainGenerateFailure } from '@/lib/generate-failure-explain'

const zh = (k: string, p?: Record<string, string | number>) =>
  p ? k.replace(/\{(\w+)\}/g, (_, x) => String(p[x])) : k

describe('explainGenerateFailure', () => {
  it('§1 llm 阶段 + 当时没有模型 → 说清「模型根本没被调用」+ 去设置（CLI 运行时页）', () => {
    const r = explainGenerateFailure({
      status: 502,
      body: { error: '工作流生成失败: spawn claude ENOENT', stage: 'llm' },
      readiness: 'missing',
      t: zh,
    })
    expect(r.text).toContain('spawn claude ENOENT')
    expect(r.hint).toContain('模型根本没被调用')
    expect(r.action).toEqual({ label: '去设置', href: '/settings?tab=runtimes' })
  })

  it('§1b llm 阶段 + 有模型 → 这次没答上来，重试；入口照给', () => {
    const r = explainGenerateFailure({
      status: 502,
      body: { error: '工作流生成失败: HTTP 429', stage: 'llm' },
      readiness: 'ready',
      t: zh,
    })
    expect(r.hint).toContain('稍等一下重试')
    expect(r.action?.href).toBe('/settings?tab=runtimes')
    // 就绪状态读不到（接口挂了）也按「有模型」那一档说——不武断说人家没配
    const unknown = explainGenerateFailure({
      status: 502,
      body: { error: 'x', stage: 'llm' },
      readiness: null,
      t: zh,
    })
    expect(unknown.hint).toContain('稍等一下重试')
  })

  it('§2 validation 阶段 → 把需求说具体 + 示例；没有去处', () => {
    const r = explainGenerateFailure({
      status: 422,
      body: {
        error: '生成的流程未通过校验（已自动修复一轮）：LLM 输出中找不到可解析的工作流 JSON',
        stage: 'validation',
        validationErrors: [],
      },
      t: zh,
    })
    expect(r.text).toContain('找不到可解析的工作流 JSON')
    expect(r.hint).toContain('分几步、每步做什么、最后交什么')
    expect(r.hint).toContain('例如')
    expect(r.action).toBeNull()
  })

  it('§3 too_large / 认不出 / 没信封', () => {
    expect(
      explainGenerateFailure({ status: 422, body: { error: 'too big', stage: 'too_large' }, t: zh })
        .hint,
    ).toContain('拆小一点')
    const odd = explainGenerateFailure({
      status: 500,
      body: { error: 'boom', stage: 'weird' },
      t: zh,
    })
    expect(odd).toEqual({ text: 'boom', hint: null, action: null })
    expect(explainGenerateFailure({ status: 502, body: null, t: zh }).text).toBe(
      '生成失败（HTTP 502）',
    )
  })
})
