/**
 * builtin-template-i18n —— 内置模板的英文文案（2026-12-28 产品走查）。
 *   §1 英文界面 + 内置模板 + 有译文 → 英文；中文界面 / 用户模板 / 没翻的 → 原样
 *   §2 网关的每一份内置模板这里有译文（新增模板漏翻就红）
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BUILTIN_TEMPLATE_EN, isEnglishLocale, localizeTemplate } from '@/lib/builtin-template-i18n'

describe('localizeTemplate', () => {
  const tpl = {
    id: 'builtin/dev-three-step',
    name: '三步开发链：规划 → 实现 → 审查',
    description: '把一个开发任务交给三位专家接力',
    source: 'builtin' as const,
  }

  it('§1 英文界面换文案，不改入参', () => {
    const en = localizeTemplate(tpl, 'en')
    expect(en.name).toBe('Three-step dev chain: plan → implement → review')
    expect(en.description).toMatch(/^Hand a development task/)
    expect(en).not.toBe(tpl)
    expect(en.source).toBe('builtin')
    expect(tpl.name).toBe('三步开发链：规划 → 实现 → 审查')
  })

  it('§1 中文界面 / 用户模板 / 没翻的新模板 → 原样同一个对象', () => {
    expect(localizeTemplate(tpl, 'zh-CN')).toBe(tpl)
    const user = { ...tpl, id: 'user-uuid', source: 'user' as const, name: '我的模板' }
    expect(localizeTemplate(user, 'en')).toBe(user)
    const fresh = { ...tpl, id: 'builtin/brand-new' }
    expect(localizeTemplate(fresh, 'en')).toBe(fresh)
    expect(isEnglishLocale('en')).toBe(true)
    expect(isEnglishLocale('zh-CN')).toBe(false)
  })

  it('§2 网关内置清单里的每个模板都有译文（文件名 = id）', () => {
    const dir = path.resolve(process.cwd(), '../gateway/src/flow-templates/builtin')
    const stems = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => `builtin/${f.replace(/\.json$/, '')}`)
    expect(stems.length).toBeGreaterThanOrEqual(20)
    const missing = stems.filter((id) => !BUILTIN_TEMPLATE_EN[id])
    expect(missing, '这些内置模板还没有英文名 / 描述').toEqual([])
    // 译文都得有内容
    for (const [id, en] of Object.entries(BUILTIN_TEMPLATE_EN)) {
      expect(en.name, id).toBeTruthy()
      expect(en.description, id).toBeTruthy()
    }
  })
})
