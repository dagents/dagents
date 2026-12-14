import { describe, it, expect } from 'vitest'
import { CANVAS_NODES } from '../nodes/node-registry-canvas.js'
import {
  DEFAULT_THINKING_LEVEL,
  resolveThinkingLevel,
  withDefaultThinkingLevel,
} from './thinking-level.js'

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

describe('withDefaultThinkingLevel（Dagents 自己产出的节点缺省 medium）', () => {
  it('LLM / Agent 节点没有声明档位 → 补产品缺省值：有 inputs 对象写进去，没有就平铺', () => {
    const agent = { name: 'platformAgentAgentflow', inputs: { agentId: 'a1' } }
    expect(withDefaultThinkingLevel(agent)).toEqual({
      name: 'platformAgentAgentflow',
      inputs: { agentId: 'a1', thinkingLevel: DEFAULT_THINKING_LEVEL },
    })
    // 平铺写法（画布检查器的写法、内置模板里的纯 LLM 节点）
    expect(withDefaultThinkingLevel({ name: 'llmAgentflow', model: '' })).toEqual({
      name: 'llmAgentflow',
      model: '',
      thinkingLevel: DEFAULT_THINKING_LEVEL,
    })
    // 不改入参
    expect(agent.inputs).toEqual({ agentId: 'a1' })
  })

  it('已经声明的不动——两种写法都算，包括显式的 default（用户要运行时默认档）', () => {
    for (const level of ['default', 'low', 'high']) {
      const nested = { name: 'llmAgentflow', inputs: { thinkingLevel: level } }
      const flat = { name: 'llmAgentflow', thinkingLevel: level }
      expect(withDefaultThinkingLevel(nested)).toBe(nested)
      expect(withDefaultThinkingLevel(flat)).toBe(flat)
    }
    // 空串视为没声明
    expect(
      withDefaultThinkingLevel({ name: 'llmAgentflow', inputs: { thinkingLevel: '' } }),
    ).toEqual({ name: 'llmAgentflow', inputs: { thinkingLevel: DEFAULT_THINKING_LEVEL } })
  })

  it('其余节点类型原样返回', () => {
    for (const name of ['startAgentflow', 'httpAgentflow', 'customFunctionAgentflow']) {
      const data = { name, inputs: {} }
      expect(withDefaultThinkingLevel(data)).toBe(data)
    }
  })

  it('产品缺省值是合法档位', () => {
    expect(resolveThinkingLevel(DEFAULT_THINKING_LEVEL, 'n1')).toBe(DEFAULT_THINKING_LEVEL)
  })
})

describe('调色板新建节点的缺省档位（注册表 defaultData）', () => {
  it('LLM / Agent 节点缺省 medium；「运行时默认」仍在选项里可选', () => {
    for (const name of ['llmAgentflow', 'platformAgentAgentflow']) {
      const meta = CANVAS_NODES.find((n) => n.name === name)!
      expect(meta.defaultData.thinkingLevel).toBe(DEFAULT_THINKING_LEVEL)
      const options = meta.inputs.find((i) => i.name === 'thinkingLevel')!.options!
      expect(options.map((o) => o.name)).toContain('default')
    }
  })
})
