/**
 * 表单引擎 —— 注册表 INodeParams schema → 控件派发。
 * 控件类型封闭枚举（D3）：string / number / options / code / json。
 * options 空数组视为动态源（agentId → 平台 agents，model → providers+agents）。
 *
 * 注册表里的 label / description / 选项名一律经 t() 渲染（英文键「Prompt / Max Iterations」
 * 此前在中文界面里是英文，中文键「思考档位」在英文界面里是中文）。译文在 i18n/zh.ts
 * （英文键 → 中文）与 i18n/en/canvas.ts（中文键 → 英文）；词典卫生测试 §4 盯着注册表
 * 每一条都有两个方向的译名。
 */

import { useEffect, useId, useState } from 'react'
import type { INodeParams } from '@dagents/workflow'
import { useI18n } from '@/i18n'
import {
  FALLBACK_MODEL_OPTION,
  agentOptions,
  modelOptions,
  type OptionItem,
} from '../registry/option-providers'

/** 变量引用 + 它的人话名：菜单显示 label（节点改名后也对得上号），插入的是 ref
 *  （`{{id.output}}`，执行语义不变）。裸字符串 = 没有 label，原样显示。 */
export type VariableOption = string | { ref: string; label: string }

export interface WidgetProps {
  param: INodeParams
  value: unknown
  variables: VariableOption[]
  onChange(value: unknown): void
}

function variableParts(v: VariableOption): { ref: string; label: string } {
  return typeof v === 'string' ? { ref: v, label: v } : { ref: v.ref, label: v.label || v.ref }
}

export function FieldWidget({ param, value, variables, onChange }: WidgetProps) {
  switch (param.type) {
    case 'number':
      return <NumberWidget {...{ param, value, variables, onChange }} />
    case 'options':
      return <OptionsWidget {...{ param, value, variables, onChange }} />
    case 'code':
      return <CodeWidget param={param} value={value} variables={variables} onChange={onChange} />
    case 'json':
      return <JsonWidget {...{ param, value, variables, onChange }} />
    case 'string':
    default:
      return <StringWidget param={param} value={value} variables={variables} onChange={onChange} />
  }
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''
  return JSON.stringify(value)
}

/** 参数的显示名：注册表 label 优先，没有就回退字段名；两者都过 t()。 */
function useParamText() {
  const { t } = useI18n()
  return (param: INodeParams): string => t(param.label ?? param.name)
}

function Label({ param, htmlFor }: { param: INodeParams; htmlFor?: string }) {
  const paramText = useParamText()
  return (
    <label className="fc-field-label" htmlFor={htmlFor}>
      {paramText(param)}
      {param.required ? <span className="fc-field-required">*</span> : null}
    </label>
  )
}

function StringWidget({ param, value, variables, onChange }: WidgetProps) {
  const { t } = useI18n()
  const insert = (v: string) => {
    const cur = asString(value)
    onChange(cur ? `${cur} ${v}` : v)
  }
  return (
    <div className="fc-field">
      <Label param={param} />
      <div className="fc-field-row">
        <input
          className="fc-input"
          type="text"
          value={asString(value)}
          placeholder={param.description ? t(param.description) : ''}
          onChange={(e) => onChange(e.target.value)}
        />
        {param.acceptVariable && <VariableButton variables={variables} onInsert={insert} />}
      </div>
      {param.description && <div className="fc-field-desc">{t(param.description)}</div>}
    </div>
  )
}

/** number：与其它控件同一个壳（标签 + 描述）—— 此前是唯一不渲染 <Label> 的控件，
 *  Temperature 在检查器里就是一个孤零零的「0.7」（挑刺客户第 2 轮）。
 *  注册表的 min / max / step 落到 <input type="number"> 上（Concurrency 1–8 这种
 *  有界字段用箭头 / 步进就不会越界；手敲越界仍照存，执行侧各自钳制）。 */
function NumberWidget({ param, value, onChange }: WidgetProps) {
  const { t } = useI18n()
  const paramText = useParamText()
  const [text, setText] = useState(asString(value))
  const id = useId()
  useEffect(() => setText(asString(value)), [value])
  return (
    <div className="fc-field">
      <Label param={param} htmlFor={id} />
      <div className="fc-field-row">
        <input
          id={id}
          className="fc-input"
          type="number"
          value={text}
          min={param.min}
          max={param.max}
          step={param.step}
          aria-label={paramText(param)}
          onChange={(e) => {
            setText(e.target.value)
            // 清空存 undefined（而非 ''）—— 保持 number 字段类型不漂移
            const n = Number(e.target.value)
            onChange(e.target.value === '' ? undefined : Number.isFinite(n) ? n : e.target.value)
          }}
        />
      </div>
      {param.description && <div className="fc-field-desc">{t(param.description)}</div>}
    </div>
  )
}

/** options：静态清单直出；空数组按字段名选动态源。 */
function OptionsWidget({ param, value, onChange }: WidgetProps) {
  const { t } = useI18n()
  const [dynamic, setDynamic] = useState<OptionItem[] | null>(null)
  const needsDynamic = !param.options || param.options.length === 0

  useEffect(() => {
    if (!needsDynamic) return
    let alive = true
    const load =
      param.name === 'agentId'
        ? agentOptions()
        : param.name === 'model'
          ? modelOptions()
          : Promise.resolve(null)
    load.then((items) => {
      if (alive && items) setDynamic(items)
    })
    return () => {
      alive = false
    }
  }, [needsDynamic, param.name])

  const current = asString(value)
  const items: OptionItem[] = needsDynamic
    ? (dynamic ??
      (param.name === 'model'
        ? [FALLBACK_MODEL_OPTION]
        : current
          ? [{ value: current, label: current }]
          : []))
    : // 注册表的静态选项名过 t()；动态源（agentId / model）的 label 是用户起的 Agent 名、
      // 模型 id——是数据不是文案，原样显示
      param.options!.map((o) => ({ value: String(o.name), label: t(String(o.label ?? o.name)) }))
  // 清单里明确给出 `default` 项的（思考档位）：空值在语义上就是它——旧流程的节点
  // 没有这个键，下拉显示「运行时默认」，而不是像漏填一样的「请选择」。只管显示，
  // 不回写数据。
  const hasDefaultOption = !needsDynamic && param.options!.some((o) => String(o.name) === 'default')
  const selected = current || (hasDefaultOption ? 'default' : '')

  return (
    <div className="fc-field">
      <Label param={param} />
      <select
        className="fc-select"
        value={items.some((i) => i.value === selected) ? selected : ''}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="" disabled>
          {needsDynamic && !dynamic ? t('加载中…') : t('请选择')}
        </option>
        {items.map((i) => (
          <option key={i.value} value={i.value}>
            {i.label}
          </option>
        ))}
        {/* 当前值不在清单里（如 provider 已删）也要能显示，避免静默丢值 */}
        {current && !items.some((i) => i.value === current) && (
          <option value={current}>{current}</option>
        )}
      </select>
      {/* agentId 下拉补充广场入口（docs/agent-plaza.md D4）：画布绑节点不再以
          「已启用清单」为断头。新标签页打开——不打断画布编辑态；启用后回来
          重选节点即可刷新下拉。 */}
      {param.name === 'agentId' && (
        <a
          className="fc-field-desc fc-field-link"
          href="/agents?tab=plaza"
          target="_blank"
          rel="noreferrer"
        >
          {t('从广场启用 Agent ↗')}
        </a>
      )}
      {param.description && <div className="fc-field-desc">{t(param.description)}</div>}
    </div>
  )
}

function CodeWidget({ param, value, variables, onChange }: WidgetProps) {
  const { t } = useI18n()
  const rows = typeof param.rows === 'number' ? param.rows : 4
  return (
    <div className="fc-field">
      <Label param={param} />
      <textarea
        className="fc-textarea fc-mono"
        rows={rows}
        value={asString(value)}
        placeholder={param.description ? t(param.description) : ''}
        onChange={(e) => onChange(e.target.value)}
      />
      {param.acceptVariable && (
        <div className="fc-field-row fc-field-row-end">
          <VariableButton
            variables={variables}
            onInsert={(v) => {
              const cur = asString(value)
              onChange(cur ? `${cur}\n${v}` : v)
            }}
          />
        </div>
      )}
      {param.description && <div className="fc-field-desc">{t(param.description)}</div>}
    </div>
  )
}

/** json：编辑原文，合法时提交解析值，非法时保留原文并红框提示。 */
function JsonWidget({ param, value, onChange }: WidgetProps) {
  const { t } = useI18n()
  const [text, setText] = useState(() => asString(value))
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setText(asString(value)), [value])

  const commit = (next: string) => {
    setText(next)
    const trimmed = next.trim()
    if (trimmed === '') {
      setError(null)
      onChange(undefined)
      return
    }
    try {
      onChange(JSON.parse(trimmed))
      setError(null)
    } catch (err) {
      // 保留原文（不丢用户输入），标错由保存时拓扑校验兜底
      onChange(next)
      setError(String(err))
    }
  }

  const rows = typeof param.rows === 'number' ? param.rows : 4
  return (
    <div className="fc-field">
      <Label param={param} />
      <textarea
        className={`fc-textarea fc-mono${error ? ' is-invalid' : ''}`}
        rows={rows}
        value={text}
        onChange={(e) => commit(e.target.value)}
      />
      {error && <div className="fc-field-error">{t('JSON 无效：{error}', { error })}</div>}
      {param.description && <div className="fc-field-desc">{t(param.description)}</div>}
    </div>
  )
}

/**
 * 变量插入 —— 把 {{var}} 追加进字段（比 tiptap mention 简单一个量级，
 * 覆盖同一需求）。
 */
function VariableButton({
  variables,
  onInsert,
}: {
  variables: VariableOption[]
  onInsert(v: string): void
}) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  return (
    <div className="fc-varpicker">
      <button
        type="button"
        className="fc-varpicker-btn"
        title={t('插入变量')}
        aria-label={t('插入变量')}
        onClick={() => setOpen((v) => !v)}
      >
        {'{{ }}'}
      </button>
      {open && (
        <div className="fc-varpicker-pop">
          {variables.length === 0 && <div className="fc-varpicker-empty">{t('无可用变量')}</div>}
          {variables.map((v) => {
            const { ref, label } = variableParts(v)
            return (
              <button
                key={ref}
                type="button"
                className="fc-varpicker-item"
                title={ref}
                onClick={() => {
                  onInsert(ref)
                  setOpen(false)
                }}
              >
                {label}
                {label !== ref && <span className="fc-varpicker-ref">{ref}</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
