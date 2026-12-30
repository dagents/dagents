'use client'

/**
 * FlowRunDialog — 列表页「运行」的输入面板（对齐画布运行输入面板）。
 *
 * 此前列表页运行按钮直接 POST 同步 run 端点 —— HTTP 响应被压住直到整个
 * 工作流跑完（CLI Agent 流程动辄几分钟），期间不跳详情、无进度，用户
 * 感知「点了没反应」（2026-08-29 修复）。现在：点运行先到这里收集输入
 * （作为 `{{$start.input}}` 传入 + 项目目录），提交走 `?async=1` 立即
 * 返回 runId 并落运行现场页（2026-12-29：此前跳画布旁观）。打开时顺带拉
 * 流程详情：HumanInput 待答清单 + 运行前权限摘要（未声明域名的 http 节点
 * 提交前就看得见，不必等被拒）。
 *
 * PX-F07：运行输入为主视觉在前、目录选择为次级行在后，两控件同宽对齐；
 * 运行按钮墨色 + 按钮内显式 ⌘⏎ kbd 徽标（mono、--prose-code-bg 底）。
 */
import { useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { DirectorySelect } from '@/components/directory-select'
import { type Directory } from '@/lib/directories'
import { extractHumanInputPrompts, buildHumanInputsState, type HumanInputSpec } from '@/lib/flow-human-inputs'
import { HumanInputAnswerFields } from '@/components/human-input-answer-fields'
import { RunPermissionSummary } from '@/components/canvas/run-permission-summary'
import { extractFlowPermissions, type FlowPermissionProjection } from '@dagents/workflow'
import { useI18n } from '@/i18n'
import '@/styles/dialog.css'
// flows.css 提供 PX-F07 增强态（.btn-kbd）；类名专属无页面级副作用。
import '@/styles/flows.css'

export interface FlowRunDialogProps {
  /** 目标 flow 名（标题展示）。 */
  flowName: string
  /** 目标 flow id（2026-09-08 可操作终端）：输入记忆键
   *  dagents.canvas.runInput.<flowId> —— 打开预填上次提交，提交即记忆。
   *  2026-09-18：也是 HumanInput 待答清单的提取来源（拉 flow 详情）。 */
  flowId?: string
  /** 重跑预填（2026-09-08 ⬆ 语义）：历史行的输入优先于记忆。 */
  initialInput?: string
  directories: Directory[]
  dirId: string
  onDirChange: (id: string) => void
  /** 对话框里就地添加了目录：父组件并进清单并选中新目录（清单与记忆键归父组件）。 */
  onDirAdded: (dir: Directory) => void
  onCancel: () => void
  /** 提交（输入文本 + HumanInput 预供答案表）—— 父组件负责发起异步运行
   *  并关闭本对话框。answers 键为节点 id（buildHumanInputsState 转键控）。 */
  onSubmit: (input: string, humanAnswers?: Record<string, string>) => void
  /** 模板带的运行输入引导（flow start 节点 data.inputHint）——有则替换引擎术语 placeholder。 */
  inputHint?: string
  /** 输入示例（start 节点 data.inputExample）——持久展示，输入后也不消失。 */
  inputExample?: string
}

export function FlowRunDialog({
  flowName,
  flowId,
  initialInput,
  directories,
  dirId,
  onDirChange,
  onDirAdded,
  onCancel,
  onSubmit,
  inputHint,
  inputExample,
}: FlowRunDialogProps): React.ReactElement {
  const { t } = useI18n()
  const [input, setInput] = useState(() => {
    if (initialInput != null) return initialInput
    if (!flowId) return ''
    try {
      return window.localStorage.getItem(`dagents.canvas.runInput.${flowId}`) ?? ''
    } catch {
      return ''
    }
  })
  /** 提交 = 先记忆再上交。按钮与 ⌘⏎ 两条路都走这里——此前快捷键那条不记忆，
   *  「输入按 flowId 记忆」只对点按钮的人生效（挑刺客户第 5 轮补测时撞见）。 */
  const submit = (): void => {
    if (flowId) {
      try {
        window.localStorage.setItem(`dagents.canvas.runInput.${flowId}`, input)
      } catch {
        /* 私隐模式等场景忽略 */
      }
    }
    onSubmit(input, buildHumanInputsState(humanSpecs, humanAnswers))
  }
  // HumanInput 预供答案（2026-09-18）：打开时拉 flow 详情提取待答清单
  const [humanSpecs, setHumanSpecs] = useState<HumanInputSpec[]>([])
  const [humanAnswers, setHumanAnswers] = useState<Record<string, string>>({})
  /** 运行前权限确认（2026-12-29 产品走查第 1 轮 P1-2）：与执行层同一投影（extractFlowPermissions）——
   *  画布运行面板早就有这块，首页运行对话框没接：未声明域名清单的 http 节点要等提交后被拒才知道。 */
  const [permission, setPermission] = useState<FlowPermissionProjection | null>(null)

  useEffect(() => {
    if (!flowId) return
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch(`/api/workflows/${encodeURIComponent(flowId)}`, { cache: 'no-store' })
        const json = (await res.json()) as { success?: boolean; data?: { flow?: { flowData?: unknown } } }
        if (cancelled) return
        if (json.success && json.data?.flow?.flowData) {
          setHumanSpecs(extractHumanInputPrompts(json.data.flow.flowData))
          try {
            setPermission(extractFlowPermissions(json.data.flow.flowData))
          } catch {
            /* 投影失败不影响运行（网关的运行门仍会把关） */
          }
        }
      } catch {
        // 提取失败不打扰 —— 没有 answers 时节点失败信息自带指引
      }
    })()
    return () => {
      cancelled = true
    }
  }, [flowId])

  // Escape 关闭（与 CreateFlowDialog 同款）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel])

  return (
    <>
      <div className="drawer-backdrop open" onClick={onCancel} aria-hidden="true" />
      <div
        className="modal-dialog open"
        role="dialog"
        aria-modal="true"
        aria-label={t('运行输入')}
      >
        <div className="modal-head">
          <h2 className="modal-title">
            {t('运行')} · {flowName}
          </h2>
          <button type="button" className="icon-btn" aria-label={t('关闭')} onClick={onCancel}>
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">
          {/* PX-F07：运行输入为主视觉在前；textarea 与下方 select 同宽对齐 */}
          <div className="form-section">
            <div className="form-section-label">{t('运行输入')}</div>
            <div className="field">
              <textarea
                className="textarea"
                rows={5}
                autoFocus
                value={input}
                placeholder={inputHint ?? t('描述这次要做的事，它会作为任务的起点交给第一个节点')}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault()
                    submit()
                  }
                }}
              />
              {inputExample ? (
                <div className="modal-hint" style={{ fontSize: 'var(--text-xs)', color: 'var(--meta)' }}>
                  {t('示例')}：{inputExample}
                </div>
              ) : null}
              {/* 模板变量语法是说给要自己连节点的人听的（2026-12-26 产品走查：此前它就是
                  占位文字，普通用户面对一个空框和一段引擎语法，不知道该写什么）。
                  2026-12-29 产品走查第 1 轮 P3-10：进一步折叠成「高级」——填输入的人
                  先看到「这是这次运行的输入」，不是引擎语法。 */}
              <div className="modal-hint">{t('这是这次运行的输入：流程里的第一个节点会收到它')}</div>
              <details className="run-dialog-advanced">
                <summary>{t('高级：在输入里引用别的东西')}</summary>
                <div className="modal-hint">
                  {t('可用 {{start.input}} 引用运行输入；节点里可用 {{<节点id>.output}} 引用上游节点的产出')}
                </div>
              </details>
            </div>
          </div>
          <div className="form-section">
            <div className="form-section-label">{t('项目目录')}</div>
            <div className="field">
              <DirectorySelect
                className="input"
                ariaLabel={t('项目目录')}
                directories={directories}
                value={dirId}
                onChange={onDirChange}
                onAdded={onDirAdded}
                emptyOption={t('（无目录 — Agent 在网关目录运行）')}
                testId="run-dialog-directory"
              />
              <div className="modal-hint" style={{ fontSize: 'var(--text-xs)', color: 'var(--meta)' }}>
                {t('Agent 将在所选项目目录中读写文件、执行命令')}
              </div>
            </div>
          </div>
          <HumanInputAnswerFields
            specs={humanSpecs}
            answers={humanAnswers}
            onAnswer={(nodeId, value) => setHumanAnswers((prev) => ({ ...prev, [nodeId]: value }))}
          />
          {permission ? <RunPermissionSummary projection={permission} /> : null}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            {t('取消')}
          </button>
          {/* PX-F07：墨色运行按钮 + 显式 ⌘⏎ kbd 徽标（与画布运行面板同款快捷键） */}
          <button
            type="button"
            className="btn btn-primary"
            // 输入记忆（⬆ 语义）：提交即记（2026-09-08 可操作终端 §4.2），与 ⌘⏎ 同一条路
            onClick={submit}
          >
            {t('开始运行')}
            <span className="btn-kbd" aria-hidden="true">⌘⏎</span>
          </button>
        </div>
      </div>
    </>
  )
}
