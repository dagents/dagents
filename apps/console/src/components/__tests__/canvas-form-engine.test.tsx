import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { CANVAS_NODES, type INodeOptionsValue, type INodeParams } from '@dagents/workflow'
import { FieldWidget } from '@/components/flow-canvas/inspector/form-engine'
import { I18nProvider, LOCALE_STORAGE_KEY } from '@/i18n'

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

/**
 * number 控件 · 标签 / 描述 / 范围（挑刺客户第 2 轮）。
 *
 * NumberWidget 曾是唯一不渲染 <Label> 的控件：Temperature 在检查器里就是一个
 * 孤零零的「0.7」，字段说明（注册表里早就写了）也从不出现在界面上。
 */
describe('FieldWidget · number 控件', () => {
  const concurrency: INodeParams = {
    label: 'Concurrency',
    name: 'concurrency',
    type: 'number',
    default: 1,
    min: 1,
    max: 8,
    step: 1,
    description: '逐项并行度（默认 1 = 串行）',
  }

  it('有标签（与输入框关联）、有描述、范围落到 input', () => {
    render(<FieldWidget param={concurrency} value={3} variables={[]} onChange={() => {}} />)
    const input = screen.getByRole('spinbutton', { name: '并行度' })
    expect(input).toHaveValue(3)
    expect(input).toHaveAttribute('min', '1')
    expect(input).toHaveAttribute('max', '8')
    expect(input).toHaveAttribute('step', '1')
    expect(screen.getByText('逐项并行度（默认 1 = 串行）')).toBeTruthy()
    // label 与输入框真正关联（读屏 / 点击标签聚焦）
    expect(document.querySelector('label.fc-field-label')?.getAttribute('for')).toBe(input.id)
  })

  it('清空存 undefined、不存空串', () => {
    const onChange = vi.fn()
    render(<FieldWidget param={concurrency} value={3} variables={[]} onChange={onChange} />)
    const input = screen.getByRole('spinbutton', { name: '并行度' })
    input.focus()
    fireEvent.change(input, { target: { value: '' } })
    expect(onChange).toHaveBeenCalledWith(undefined)
  })

  it('注册表的四个数字字段都带范围：并发的上限是 8、温度 0–2、迭代 ≥ 1', () => {
    const numbers = CANVAS_NODES.flatMap((n) => n.inputs).filter((p) => p.type === 'number')
    expect(numbers.map((p) => p.name).sort()).toEqual([
      'concurrency',
      'contextCap',
      'maxIterations',
      'temperature',
    ])
    for (const p of numbers) {
      expect(p.description, `${p.name} 缺字段说明`).toBeTruthy()
      expect(p.step, `${p.name} 缺 step`).toBeTruthy()
    }
    const by = (name: string) => numbers.find((p) => p.name === name)!
    expect([by('concurrency').min, by('concurrency').max]).toEqual([1, 8])
    expect([by('temperature').min, by('temperature').max]).toEqual([0, 2])
    expect(by('maxIterations').min).toBe(1)
  })
})

/**
 * 变量菜单 · 显示节点名、插入引用（挑刺客户第 2 轮）。
 *
 * 此前菜单列的是裸 id（`{{llmAgentflow_1.output}}`），节点改成「调研取证」后
 * 用户得自己记哪个 id 是谁。
 */
describe('FieldWidget · 变量菜单', () => {
  const prompt: INodeParams = {
    label: 'Prompt',
    name: 'prompt',
    type: 'code',
    rows: 4,
    acceptVariable: true,
  }
  const variables = [
    { ref: '{{$start.input}}', label: '运行输入' },
    { ref: '{{llmAgentflow_1.output}}', label: '调研取证' },
  ]

  it('菜单项主文案是节点名，引用作次要文案；点击插入的是引用', () => {
    const onChange = vi.fn()
    render(<FieldWidget param={prompt} value="" variables={variables} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: '插入变量' }))
    const item = screen.getByRole('button', { name: /调研取证/ })
    expect(item.textContent).toContain('调研取证')
    expect(item.textContent).toContain('{{llmAgentflow_1.output}}')
    expect(item).toHaveAttribute('title', '{{llmAgentflow_1.output}}')
    fireEvent.click(item)
    expect(onChange).toHaveBeenCalledWith('{{llmAgentflow_1.output}}')
  })

  it('裸字符串变量（无 label）照旧原样显示', () => {
    render(
      <FieldWidget param={prompt} value="" variables={['{{$start.input}}']} onChange={() => {}} />,
    )
    fireEvent.click(screen.getByRole('button', { name: '插入变量' }))
    expect(screen.getByRole('button', { name: '{{$start.input}}' })).toBeTruthy()
  })
})

/**
 * 注册表文案经 t()（挑刺客户第 5 轮前收掉的已知残留）：此前英文键「Prompt / Max Iterations /
 * Concurrency」在中文界面里是英文，中文键「思考档位」在英文界面里是中文。
 */
describe('FieldWidget · 注册表文案两个方向都有译名', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('中文界面：英文源串的标签 / 描述 / 静态选项名显示中文', () => {
    render(
      <FieldWidget
        param={{
          label: 'Concurrency',
          description: 'Per-item concurrency (default 1 = sequential)',
          name: 'concurrency',
          type: 'number',
          min: 1,
          max: 8,
        }}
        value={2}
        variables={[]}
        onChange={() => {}}
      />,
    )
    expect(screen.getByText('并行度')).toBeInTheDocument()
    expect(screen.getByText('Per-item concurrency (default 1 = sequential)')).toBeInTheDocument()
    const method = CANVAS_NODES.find((n) => n.name === 'httpAgentflow')!.inputs.find(
      (i) => i.name === 'method',
    )!
    render(<FieldWidget param={method} value="" variables={[]} onChange={() => {}} />)
    // HTTP 动词是机器值，中文界面原样显示
    expect(screen.getByRole('option', { name: 'GET' })).toBeInTheDocument()
  })

  it('英文界面：中文源串的标签 / 描述 / 默认选项名显示英文', async () => {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'en')
    const thinking = CANVAS_NODES.find((n) => n.name === 'platformAgentAgentflow')!.inputs.find(
      (i) => i.name === 'thinkingLevel',
    )!
    render(
      <I18nProvider>
        <FieldWidget param={thinking} value="" variables={[]} onChange={() => {}} />
      </I18nProvider>,
    )
    // 首帧 zh，effect 后切 en
    expect(await screen.findByText('Thinking level')).toBeInTheDocument()
    expect(
      await screen.findByText(
        "Reasoning effort (the CLI's --effort). Defaults to the runtime default; mechanical tidy-up and rewrites are much faster and cheaper on low / medium — go higher for verification and reasoning work",
      ),
    ).toBeInTheDocument()
    const select = screen.getByRole('combobox')
    expect(within(select).getByRole('option', { name: 'Runtime default' })).toBeInTheDocument()
  })
})
