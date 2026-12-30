import { describe, it, expect, beforeEach } from 'vitest'
import {
  rememberTemplateResume,
  takeTemplateResume,
  peekTemplateResume,
  TEMPLATE_RESUME_KEY,
  TEMPLATE_RESUME_TTL_MS,
} from '@/lib/template-resume'

/**
 * 「从模板创建」确认框去设置后回得来（产品经理走查第 3 轮 P3-8）：记在 sessionStorage，
 * 首页读一次即清；过期 / 坏数据不恢复。
 */
function fakeStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, v),
  }
}

describe('template-resume', () => {
  let storage: Storage
  beforeEach(() => {
    storage = fakeStorage()
  })

  it('记住 → 读得到；读一次即清（peek 不清）', () => {
    rememberTemplateResume('case-weekly', '实证稿件', storage, 1_000)
    expect(peekTemplateResume(storage, 1_100)).toEqual({
      templateId: 'case-weekly',
      templateName: '实证稿件',
      at: 1_000,
    })
    expect(takeTemplateResume(storage, 1_200)).toEqual({
      templateId: 'case-weekly',
      templateName: '实证稿件',
      at: 1_000,
    })
    expect(takeTemplateResume(storage, 1_300)).toBeNull()
    expect(storage.getItem(TEMPLATE_RESUME_KEY)).toBeNull()
  })

  it('超过 30 分钟的不再恢复（顺手清掉）', () => {
    rememberTemplateResume('case-weekly', '实证稿件', storage, 0)
    expect(peekTemplateResume(storage, TEMPLATE_RESUME_TTL_MS - 1)?.templateId).toBe('case-weekly')
    expect(peekTemplateResume(storage, TEMPLATE_RESUME_TTL_MS + 1)).toBeNull()
    expect(takeTemplateResume(storage, TEMPLATE_RESUME_TTL_MS + 1)).toBeNull()
    expect(storage.getItem(TEMPLATE_RESUME_KEY)).toBeNull()
  })

  it('坏数据 / 缺 id → null；没有存储（私隐模式）也不抛', () => {
    storage.setItem(TEMPLATE_RESUME_KEY, '{not json')
    expect(takeTemplateResume(storage, 1_000)).toBeNull()
    storage.setItem(TEMPLATE_RESUME_KEY, JSON.stringify({ at: 1 }))
    expect(peekTemplateResume(storage, 1_000)).toBeNull()
    expect(() => rememberTemplateResume('a', 'A', null, 1_000)).not.toThrow()
    expect(takeTemplateResume(null, 1_000)).toBeNull()
    expect(peekTemplateResume(null, 1_000)).toBeNull()
  })
})
