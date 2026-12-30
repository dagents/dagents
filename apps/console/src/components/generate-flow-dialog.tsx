'use client'

/**
 * GenerateFlowDialog — 「一句话生成」对话框（PRD F7）。
 *
 * 与画布共用同一后端管线（gateway flow-generator.ts：CLI 优先/HTTP 兜底 →
 * 拓扑校验 → 一轮修复 → 显式失败）。2026-12-26 起这里是「说需求 → 直接出
 * 结果」的入口：生成 → 落库 → **用这句话当输入直接起跑** → 落到运行现场页
 * （`/runs/:runId`）。此前三个免画布入口（模板 / 工厂 / 一句话生成）都把人
 * 摁在画布上——用户要的是结果，画布退为「查看是怎么做的」。
 *
 * - 起跑被运行门拒绝（预算 402 / 并发 429 / 权限与拓扑 422…）不吞错：流程
 *   已经建好，带回画布 `?created=1` 并用 toast 说明没起来的原因；
 * - 「只生成，先看画布」保留旧路径——想先审流程、改节点再花 token 的人有路可走；
 * - 工作目录缺省与运行对话框同规则（记忆值 → 清单第一个），选择即记忆；
 * - 没有模型（CLI 与 Provider 皆无）时打开即预警 + 「去设置」（2026-12-31 产品经理
 *   走查第 3 轮 P1）；生成了仍失败则按网关信封的 `stage` 出人话（BFF 原样透传）。
 *
 * BFF（/api/flow-generator）透传 gateway 的 canonical flowData（customNode +
 * data.name），无形状转换（2026-09-05 画布自研化后的契约）。
 */
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import type { FlowData } from '@dagents/workflow'
import { DirectorySelect } from '@/components/directory-select'
import { type Directory, fetchDirectories } from '@/lib/directories'
import { runPageHref, startRun } from '@/lib/runs'
import { gatewayErrorText } from '@/lib/gateway-error-explain'
import { SETTINGS_TAB_HREF } from '@/lib/run-error-explain'
import {
  explainGenerateFailure,
  type GenerateFailure,
  type GenerateFailureBody,
} from '@/lib/generate-failure-explain'
import { fetchModelReadiness } from '@/lib/use-model-readiness'
import '@/styles/dialog.css'
// flows.css 提供 PX-F06 增强态（.genflow-prompt/.genflow-engine/.genflow-progress/
// .btn-spinner）；选择器均为 flow 对话框专属类名，无页面级副作用。
import '@/styles/flows.css'

interface GenerateBindings {
  agentNodeCount: number
  unboundAgentNodeCount: number
  note: string
}

/** 工作目录的记忆键——与运行对话框 / 画布运行面板共用同一个「运行目录」。 */
const RUN_DIR_KEY = 'dagents.canvas.runDir'

export interface GenerateFlowDialogProps {
  open: boolean
  onClose: () => void
  /** 流程已落库（调用方据此刷新列表等）。跳转由对话框自己负责——落点取决于
   *  起跑成没成，调用方不该再推一次路由。 */
  onCreated?: (flowId: string) => void
}

type Phase = 'idle' | 'generating' | 'starting'

export function GenerateFlowDialog({
  open,
  onClose,
  onCreated,
}: GenerateFlowDialogProps): React.ReactElement | null {
  const router = useRouter()
  const { t } = useI18n()
  const toast = useToast()
  const [question, setQuestion] = useState('')
  const [phase, setPhase] = useState<Phase>('idle')
  /** 生成失败的人话层（2026-12-31 产品经理走查第 2 轮 P3-6）：是什么 + 怎么办 + 去哪儿配。
   *  此前只把网关的 error 原样一贴——模型没就绪与描述有毛病长得一模一样。 */
  const [failure, setFailure] = useState<GenerateFailure | null>(null)
  /** 打开对话框时读一次「现在能不能跑模型」（2026-12-31 产品经理走查第 3 轮 P1）：
   *  皆无时生成一定失败——提交前就说，并给「去设置」；与首页横幅 / 模板确认框同一份
   *  判定（fetchModelReadiness）。检测失败按「不知道」处理，不打扰。 */
  const [readiness, setReadiness] = useState<'checking' | 'missing' | 'ready' | 'unknown'>('checking')
  const [deployment, setDeployment] = useState<'native' | 'docker'>('native')
  const [directories, setDirectories] = useState<Directory[]>([])
  const [dirId, setDirId] = useState('')
  // PX-F06：生成中步骤文案轮换（每 2.6s），等待期对话框内始终有动的东西
  const [stepIdx, setStepIdx] = useState(0)
  const stepTimer = useRef<number>(0)

  const GEN_STEPS = [
    t('正在理解你的描述…'),
    t('正在编排节点与连线…'),
    t('正在做拓扑校验…'),
    t('仍在生成，CLI 实跑可能需要 1-3 分钟…'),
  ] as const

  useEffect(() => {
    if (!open) {
      setQuestion('')
      setFailure(null)
      setPhase('idle')
      setStepIdx(0)
      setReadiness('checking')
      return
    }
    const controller = new AbortController()
    setReadiness('checking')
    void fetchModelReadiness(controller.signal)
      .then((r) => {
        if (controller.signal.aborted) return
        setDeployment(r.deployment)
        setReadiness(r.hasCli || r.hasProvider ? 'ready' : 'missing')
      })
      .catch(() => {
        if (!controller.signal.aborted) setReadiness('unknown')
      })
    return () => controller.abort()
  }, [open])

  // 工作目录：首次打开时拉清单；缺省 = 记忆值（还在清单里），否则清单第一个。
  useEffect(() => {
    if (!open || directories.length > 0) return
    let cancelled = false
    void (async () => {
      try {
        const dirs = await fetchDirectories()
        if (cancelled) return
        // 清单在途时用户已就地添加过：并进来，别被迟到的清单冲掉
        setDirectories((prev) => {
          const extra = prev.filter((p) => !dirs.some((d) => d.id === p.id))
          return extra.length ? [...extra, ...dirs] : dirs
        })
        let remembered: string | null = null
        try {
          remembered = window.localStorage.getItem(RUN_DIR_KEY)
        } catch {
          /* 私隐模式等场景忽略 */
        }
        setDirId(
          remembered && dirs.some((d) => d.id === remembered)
            ? remembered
            : (dirs[0]?.id ?? ''),
        )
      } catch {
        // 目录清单拉不到 → 下拉停在「无目录」（不带目录起跑，Agent 在网关目录运行），
        // 不拦着生成；「添加目录」不依赖这份清单，仍然可用
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, directories.length])

  const selectDir = (id: string): void => {
    setDirId(id)
    try {
      window.localStorage.setItem(RUN_DIR_KEY, id)
    } catch {
      /* 记不住不影响本次运行 */
    }
  }

  /** 对话框里就地添加的目录：并进清单、选中、记住（下次打开还是它）。 */
  const dirAdded = (dir: Directory): void => {
    setDirectories((prev) => [dir, ...prev.filter((d) => d.id !== dir.id)])
    selectDir(dir.id)
  }

  const generating = phase === 'generating'
  const busy = phase !== 'idle'

  useEffect(() => {
    if (!generating) return
    setStepIdx(0)
    // TODO(轮询收敛,2026-09-17): 本轮未迁移 —— 可换 @/lib/use-polling 单点实现。
    stepTimer.current = window.setInterval(() => {
      setStepIdx((i) => Math.min(i + 1, GEN_STEPS.length - 1))
    }, 2600)
    return () => {
      window.clearInterval(stepTimer.current)
    }
    // GEN_STEPS 由 t() 派生，语言切换才换引用 —— 步进逻辑只依赖 generating
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generating])

  // Escape 关闭（与 CreateFlowDialog 同契约）
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose, busy])

  if (!open) return null

  const canSubmit = question.trim().length > 0 && !busy

  const handleSubmit = async (runNow: boolean): Promise<void> => {
    if (!canSubmit) return
    const sentence = question.trim()
    setPhase('generating')
    setFailure(null)
    try {
      // ① 生成（BFF → gateway 统一管线；失败显式抛出，无静默兜底）
      const res = await fetch('/api/flow-generator', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: sentence }),
      })
      const json = (await res.json().catch(() => null)) as
        | (GenerateFailureBody & { success?: false; message?: string })
        | { success: true; data: { flowData: FlowData; bindings: GenerateBindings | null } }
        | null
      if (!res.ok || !json || json.success !== true) {
        // 按 stage 出人话；模型没答上来那一档要先知道「现在有没有模型」（只在那一刻读一次）
        const body = json && json.success !== true ? json : null
        const report =
          body?.stage === 'llm' ? await fetchModelReadiness().catch(() => null) : null
        const readiness = report ? (report.hasCli || report.hasProvider ? 'ready' : 'missing') : null
        throw new GenerateFailedError(
          explainGenerateFailure({
            status: res.status,
            body: body
              ? { ...body, error: body.error ?? body.message }
              : null,
            readiness,
            t,
          }),
        )
      }
      const flowData = json.data.flowData
      if (!Array.isArray(flowData.nodes) || flowData.nodes.length === 0) {
        throw new Error(t('未生成有效的流程节点，请换一种描述重试'))
      }

      // ② 落库
      // FR-13：bindings 写进 flow 描述 —— 列表/画布长期可见「生成的流将以
      // 什么档位跑」，不止 toast 一闪而过。
      const bindingsNote = json.data.bindings
        ? `${json.data.bindings.note}（Agent 节点 ${json.data.bindings.agentNodeCount}，未绑定 ${json.data.bindings.unboundAgentNodeCount}）`
        : ''
      const createRes = await fetch('/api/workflows', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: sentence.slice(0, 60),
          description: bindingsNote || undefined,
          flowData,
        }),
      })
      const createJson = (await createRes.json()) as {
        success: boolean
        data?: { flow: { id: string } }
        error?: string
      }
      if (!createRes.ok || !createJson.success || !createJson.data) {
        throw new Error(createJson.error ?? t('创建失败（HTTP {status}）', { status: createRes.status }))
      }
      const flowId = createJson.data.flow.id
      onClose()
      onCreated?.(flowId)

      // ③ 直接起跑：这句话就是本次运行的输入。被运行门拒绝不算失败——流程已经
      // 建好，回画布并把原因说清楚（此前任何免画布入口都没有「直接出结果」的路）。
      let runId: string | null = null
      let startFailure: string | null = null
      // 被运行门拒绝时网关点名的节点（产品经理走查第 1 轮 P1-2）：只有一个就直接落到它的检查器
      let fixNodes: string[] = []
      if (runNow) {
        setPhase('starting')
        try {
          runId = await startRun(flowId, { input: sentence, directoryId: dirId })
        } catch (err) {
          startFailure = gatewayErrorText(err, t)
          const data = (err as { data?: { nodes?: unknown; hint?: unknown } } | null)?.data
          const hint = typeof data?.hint === 'string' && data.hint ? `（${data.hint}）` : ''
          if (hint) startFailure = `${startFailure}${hint}`
          fixNodes = Array.isArray(data?.nodes)
            ? data.nodes.filter((n): n is string => typeof n === 'string')
            : []
        }
      }
      if (runId) {
        router.push(runPageHref(runId))
        return
      }
      if (startFailure) {
        toast.warning(
          t('流程已生成，但没能自动起跑：{reason} —— 已带你到画布，可调整后手动运行', {
            reason: startFailure,
          }),
          8000,
        )
      }
      router.push(
        `/workflows/${flowId}/canvas?created=1${fixNodes.length === 1 ? `&node=${encodeURIComponent(fixNodes[0]!)}` : ''}`,
      )
    } catch (err) {
      setFailure(
        err instanceof GenerateFailedError
          ? err.failure
          : { text: err instanceof Error ? err.message : String(err), hint: null, action: null },
      )
      setPhase('idle')
    }
  }

  return (
    <>
      <div className="drawer-backdrop open" onClick={busy ? undefined : onClose} aria-hidden="true" />
      <div className="modal-dialog open" role="dialog" aria-modal="true" aria-label={t('一句话生成工作流')}>
        <div className="modal-head">
          <h2 className="modal-title">{t('一句话生成工作流')}</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('关闭')}
            onClick={onClose}
            disabled={busy}
          >
            <Icon name="close" />
          </button>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void handleSubmit(true)
          }}
        >
          <div className="modal-body">
            <div className="form-section">
              <div className="form-section-label">{t('描述你要的流程')}</div>
              <div className="field">
                {/* PX-F06：prompt 框是主视觉 —— 大一档字、autofocus、行高放宽 */}
                <textarea
                  className="textarea genflow-prompt"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder={t('例如：调研三个竞品的定价策略，给我一份对比报告')}
                  rows={4}
                  maxLength={500}
                  autoFocus
                  disabled={busy}
                />
                {/* 说清楚按下去会发生什么（这句话同时是首次运行的输入） */}
                <div className="genflow-engine">
                  <Icon name="bot" style={{ width: 13, height: 13 }} />
                  {t('生成后直接用这句话跑一次，带你到运行现场看结果')}
                </div>
              </div>
            </div>
            {/* 项目目录始终在场（2026-12-29：此前零目录时整段不渲染——新用户不知道有
                这回事，Agent 默认在网关目录里干活）；下拉旁就是「添加目录」，不必去设置页 */}
            <div className="form-section">
              <div className="form-section-label">{t('项目目录')}</div>
              <div className="field">
                <DirectorySelect
                  className="input"
                  ariaLabel={t('项目目录')}
                  directories={directories}
                  value={dirId}
                  onChange={selectDir}
                  onAdded={dirAdded}
                  disabled={busy}
                  emptyOption={t('（无目录 — Agent 在网关目录运行）')}
                  testId="genflow-directory"
                />
              </div>
            </div>
            {/* 提交前的预警：没有模型时生成一定失败（生成要调模型）——此前要等失败后
                才知道，而失败态又没有去处（产品经理走查第 3 轮 P1）。不拦提交：检测可能
                过时，失败态另有按 stage 出的人话。 */}
            {readiness === 'missing' ? (
              <div className="fdialog-readiness" role="status" data-testid="genflow-readiness">
                <span>
                  {deployment === 'docker'
                    ? t('容器里没有 CLI 运行时，也没配 LLM Provider——现在生成一定失败。先在「设置」里配一个 LLM Provider。')
                    : t('本机没有可用的 CLI 运行时，也没配 LLM Provider——现在生成一定失败。先装好 CLI 或配一个 LLM Provider。')}
                </span>
                <Link
                  href={deployment === 'docker' ? SETTINGS_TAB_HREF.providers : SETTINGS_TAB_HREF.runtimes}
                  className="btn btn-secondary btn-sm fdialog-error-action"
                >
                  {t('去设置')}
                </Link>
              </div>
            ) : null}
            {/* 生成中动态进度（PX-F06）：呼吸点 + 步骤文案轮换，不许死白屏 */}
            {busy ? (
              <div className="genflow-progress" role="status" aria-live="polite">
                <span className="genflow-dot" aria-hidden="true" />
                <span>
                  {phase === 'starting' ? t('流程已生成，正在起跑…') : GEN_STEPS[stepIdx]}
                </span>
              </div>
            ) : null}
            {failure ? (
              <div className="fdialog-field-error" role="alert">
                <div>{failure.text}</div>
                {failure.hint ? <div className="fdialog-error-hint">{failure.hint}</div> : null}
                {failure.action ? (
                  <Link href={failure.action.href} className="btn btn-secondary btn-sm fdialog-error-action">
                    {failure.action.label}
                  </Link>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="modal-foot">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              {t('取消')}
            </button>
            {/* 旧路径保留：只生成流程、进画布审一遍再决定跑不跑 */}
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!canSubmit}
              onClick={() => void handleSubmit(false)}
              data-testid="genflow-generate-only"
            >
              {t('只生成，先看画布')}
            </button>
            <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
              {busy ? (
                <>
                  <span className="btn-spinner" aria-hidden="true" />
                  {phase === 'starting' ? t('正在起跑…') : t('生成中…')}
                </>
              ) : (
                t('生成并运行')
              )}
            </button>
          </div>
        </form>
      </div>
    </>
  )
}

/** 生成失败：带着人话层穿过 catch（与其它异常区分——落库 / 起跑那两步的失败没有 stage）。 */
class GenerateFailedError extends Error {
  failure: GenerateFailure
  constructor(failure: GenerateFailure) {
    super(failure.text)
    this.failure = failure
  }
}
