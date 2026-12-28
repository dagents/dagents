/**
 * builtin-persona-i18n —— 内置人格的英文文案（挑刺客户第 2 轮）。
 *   §1 英文界面 + quickstart 人格 + 有译文 → 英文；中文界面 / 用户库条目 → 原样
 *   §2 quickstart 库里每个带中文的 frontmatter 都有译文（新增中文人格漏翻就红）
 */
import { describe, it, expect } from 'vitest'
import { BUILTIN_PERSONA_EN, localizePersona } from '@/lib/builtin-persona-i18n'

const expert = {
  id: 'quickstart/claude-opus',
  name: '专家 (Claude Opus)',
  description: '资深软件架构师，基于 Claude Opus 模型，擅长系统设计与复杂重构。',
  vibe: '深度思考的架构专家。',
}

describe('localizePersona', () => {
  it('§1 英文界面换文案不改入参；中文界面 / 用户库条目原样同一个对象', () => {
    const en = localizePersona(expert, 'en')
    expect(en.name).toBe('Expert (Claude Opus)')
    expect(en.description).toMatch(/^Senior software architect/)
    expect(en).not.toBe(expert)
    expect(expert.name).toBe('专家 (Claude Opus)')
    expect(localizePersona(expert, 'zh-CN')).toBe(expert)
    const user = { ...expert, id: 'custom/mine' }
    expect(localizePersona(user, 'en')).toBe(user)
  })

  it('§2 quickstart 库（两个中文人格）都有译文，译文里没有中文', () => {
    // 库 id = frontmatter name 的 slug（网关 agent-library-registry 的寻址规则），不是文件名
    expect(Object.keys(BUILTIN_PERSONA_EN).sort()).toEqual([
      'quickstart/claude-opus',
      'quickstart/claude-sonnet',
    ])
    for (const [id, en] of Object.entries(BUILTIN_PERSONA_EN)) {
      expect(en.name, id).toBeTruthy()
      expect(en.description, id).toBeTruthy()
      expect(
        /[\u4e00-\u9fff]/.test(en.name + en.description + (en.vibe ?? '')),
        `${id} 译文里还有中文`,
      ).toBe(false)
    }
  })
})
