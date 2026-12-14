import { describe, it, expect } from 'vitest'
import { resolveThinkingLevel } from './thinking-level.js'

describe('resolveThinkingLevel（案例盈利轮 R9：节点思考档位 → CLI --effort）', () => {
  it('契约档位放行，并归一大小写与首尾空白', () => {
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) {
      expect(resolveThinkingLevel(level, 'n1')).toBe(level)
    }
    expect(resolveThinkingLevel(' Medium ', 'n1')).toBe('medium')
  })

  it("缺省 / 空 / 'default' = 不下发（运行时默认）", () => {
    expect(resolveThinkingLevel(undefined, 'n1')).toBeUndefined()
    expect(resolveThinkingLevel(null, 'n1')).toBeUndefined()
    expect(resolveThinkingLevel('', 'n1')).toBeUndefined()
    expect(resolveThinkingLevel('  ', 'n1')).toBeUndefined()
    expect(resolveThinkingLevel('default', 'n1')).toBeUndefined()
  })

  it('写错的值响亮失败，并点名节点与可选值', () => {
    expect(() => resolveThinkingLevel('medium-high', 'node_4')).toThrow(
      /node_4.*思考档位配置无效.*medium-high/,
    )
    expect(() => resolveThinkingLevel(3, 'node_4')).toThrow(/思考档位配置无效/)
  })
})
