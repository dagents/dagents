import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { INodeOptionsValue, INodeParams } from '@dagents/workflow'
import { FieldWidget } from '@/components/flow-canvas/inspector/form-engine'

/**
 * 画布检查器表单引擎 · options 控件对空值的显示（案例盈利轮 R9）。
 *
 * 清单里明确给出 `default` 项的下拉（思考档位）：R9 之前建的流程，节点里没有这个
 * 键，运行时按默认档执行——下拉要显示「运行时默认」，不能像漏填一样停在「请选择」。
 * 没有 `default` 项的清单（HTTP 方法等）保持原样：空值就是没选。
 */

const optionsParam = (options: INodeOptionsValue[]): INodeParams => ({
  label: '思考档位',
  name: 'thinkingLevel',
  type: 'options',
  options,
})
const LEVELS: INodeOptionsValue[] = [
  { label: '运行时默认', name: 'default' },
  { label: 'low', name: 'low' },
  { label: 'medium', name: 'medium' },
]

describe('FieldWidget · options 空值的显示', () => {
  it('清单含 default 项：节点没有这个键 → 显示「运行时默认」，且不触发回写', () => {
    const onChange = vi.fn()
    render(
      <FieldWidget
        param={optionsParam(LEVELS)}
        value={undefined}
        variables={[]}
        onChange={onChange}
      />,
    )
    expect(screen.getByRole('combobox')).toHaveValue('default')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('已选的档位原样显示', () => {
    render(
      <FieldWidget
        param={optionsParam(LEVELS)}
        value="medium"
        variables={[]}
        onChange={() => {}}
      />,
    )
    expect(screen.getByRole('combobox')).toHaveValue('medium')
  })

  it('清单不含 default 项：空值仍是未选，不被顺手选成第一项', () => {
    render(
      <FieldWidget
        param={optionsParam([
          { label: 'GET', name: 'GET' },
          { label: 'POST', name: 'POST' },
        ])}
        value={undefined}
        variables={[]}
        onChange={() => {}}
      />,
    )
    expect(screen.getByRole('combobox')).toHaveValue('')
  })
})
