/**
 * builtin-persona-i18n.ts —— 内置人格库的英文文案（挑刺客户第 2 轮，2026-12-28）。
 *
 * 广场精选库（agency-agents 上游）本来就是英文；中文的是 quickstart 库的两个
 * 运行时档位人格（产品自己写的，frontmatter 中文）。人格文件没有多语言字段，
 * 这里按库 id 放译文（与 builtin-template-i18n 同一个办法：只放译文不是第二份
 * 人格；用户自挂库的条目没有词条、原样回退）。只换展示（名字 / 简介 / 标语）——
 * 名单发给协作方案时仍用原名匹配，所以**不改入参、不改数据**。
 */
import { isEnglishLocale } from './builtin-template-i18n'

export interface PersonaDisplay {
  name: string
  description: string
  vibe?: string | null
}

export const BUILTIN_PERSONA_EN: Record<string, PersonaDisplay> = {
  // 库 id = frontmatter name 的 slug（不是文件名）
  'quickstart/claude-opus': {
    name: 'Expert (Claude Opus)',
    description: 'Senior software architect on Claude Opus — system design and complex refactors.',
    vibe: 'A deep-thinking architecture expert.',
  },
  'quickstart/claude-sonnet': {
    name: 'Generalist (Claude Sonnet)',
    description:
      'General coding and code-review assistant on Claude Sonnet for day-to-day dev work.',
    vibe: 'An all-round daily dev companion.',
  },
}

/** 展示用的人格文案：英文界面 + 有译文 → 译文；否则原样同一个对象。 */
export function localizePersona<T extends { id: string } & PersonaDisplay>(
  entry: T,
  locale: string,
): T {
  if (!isEnglishLocale(locale)) return entry
  const en = BUILTIN_PERSONA_EN[entry.id]
  return en ? { ...entry, ...en } : entry
}
