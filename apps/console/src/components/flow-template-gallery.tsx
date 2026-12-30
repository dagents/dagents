'use client'

/**
 * FlowTemplateGallery — 「从模板创建」双 tab 画廊（docs/flow-templates.md §5）。
 *
 * 模板库（内置模板，带分类筛选 chip 行；「团队」= 多人格协作剧本，2026-11
 * 协作收敛后从独立入口并入）/ 我的模板（画布另存抽取）。确认步展示成员
 * 解析状态：可解析 → 将绑定 Agent；不可解析 → 将降级为 LLM 节点（模板零
 * 依赖可跑的核心 UX）。降级数量在创建 toast 中显式告知。
 *
 * 入口语义由调用方经 initialTab / initialCategory / initialTemplateId 指定：
 * 工具栏「从模板创建」→ 模板库·全部；空态 Hero「从模板开始」→ 模板库·团队；
 * Hero 模板卡 → 直达该模板的确认步。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import { useModelReadiness } from '@/lib/use-model-readiness'
import { rememberTemplateResume } from '@/lib/template-resume'
import {
  FLOW_TEMPLATE_CATEGORIES,
  type FlowTemplateCategory,
  type FlowTemplateSummary,
  deleteFlowTemplate,
  fetchFlowTemplates,
  flowTemplateCategoryLabel,
  instantiateFlowTemplate,
} from '@/lib/flow-templates'
import { nodeTypeLabelOfKind } from '@/components/flow-canvas/registry/node-spec'
import { localizeTemplate } from '@/lib/builtin-template-i18n'
import '@/styles/dialog.css'
import '@/styles/agent-templates.css'
import '@/styles/agent-library.css'
import '@/styles/flow-templates.css'

export type FlowTemplateGalleryTab = 'library' | 'user'

/** 模板库 tab 的分类筛选（'all' = 全部）。 */
export type FlowTemplateGalleryCategory = FlowTemplateCategory | 'all'

const TABS: { key: FlowTemplateGalleryTab; label: string }[] = [
  { key: 'library', label: '模板库' },
  { key: 'user', label: '我的模板' },
]

const CATEGORY_FILTERS: ReadonlyArray<{ key: FlowTemplateGalleryCategory; label: string }> = [
  { key: 'all', label: '全部' },
  ...FLOW_TEMPLATE_CATEGORIES,
]

/**
 * 调用方指定的画廊入口（= 三个 initial* props；全缺省 = 模板库·全部）。
 * 调用方持有它作为打开状态，画廊每次打开都回到这里指定的位置。
 */
export interface FlowTemplateGalleryEntry {
  /** 打开时落在哪个 tab（缺省模板库）。 */
  initialTab?: FlowTemplateGalleryTab
  /** 模板库 tab 的分类筛选（缺省全部；Hero「从模板开始」传 'team'）。 */
  initialCategory?: FlowTemplateGalleryCategory
  /** 打开后直达该模板的确认步（Hero 模板卡）；列表里找不到则留在列表。 */
  initialTemplateId?: string | null
}

export interface FlowTemplateGalleryProps extends FlowTemplateGalleryEntry {
  open: boolean
  onClose: () => void
}

export function FlowTemplateGallery({
  open,
  onClose,
  initialTab = 'library',
  initialCategory = 'all',
  initialTemplateId = null,
}: FlowTemplateGalleryProps): React.ReactElement | null {
  const router = useRouter()
  const toast = useToast()
  const { t, locale } = useI18n()

  const [tab, setTab] = useState<FlowTemplateGalleryTab>('library')
  const [category, setCategory] = useState<FlowTemplateGalleryCategory>('all')
  const [templates, setTemplates] = useState<FlowTemplateSummary[]>([])
  // 内置模板按界面语言换文案（2026-12-28）：英文界面里模板中心不再是整片中文；
  // 用户自己存的模板与没翻的新模板原样
  const shownTemplates = useMemo(
    () => templates.map((tpl) => localizeTemplate(tpl, locale)),
    [templates, locale],
  )
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmTpl, setConfirmTpl] = useState<FlowTemplateSummary | null>(null)
  const [paramAnswers, setParamAnswers] = useState<Record<string, string>>({})
  // 新工作流命名：默认模板名，用户可改 —— 此前不能命名，重复创建只能撞名。
  const [flowName, setFlowName] = useState('')
  // 结构预览里展开指令摘要的节点 id（同层多节点独立展开）
  const [expandedNode, setExpandedNode] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  // Two-step delete confirmation — the armed template id awaiting a second click.
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  // 现在能不能跑模型（2026-12-28）：皆无时不再说「开箱即跑」，改成先去配
  const readiness = useModelReadiness()
  // 加载请求序号：关闭 / 重新发起时递增，在途的旧响应作废 —— 否则关闭后才
  // 返回的「直达模板」会把确认步状态留在已关闭的对话框里。
  const loadSeq = useRef(0)

  /** 拉目录；focusId 命中则直接进入该模板的确认步（Hero 模板卡入口）。 */
  const load = useCallback(async (focusId?: string | null) => {
    const seq = ++loadSeq.current
    setLoading(true)
    setError(null)
    try {
      const all = await fetchFlowTemplates()
      if (seq !== loadSeq.current) return
      setTemplates(all)
      const target = focusId ? all.find((x) => x.id === focusId) : undefined
      if (target) {
        setTab('library')
        setConfirmTpl(target)
      }
    } catch (err) {
      if (seq !== loadSeq.current) return
      setError(err instanceof Error ? err.message : String(err))
      setTemplates([])
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    // 每次打开都回到调用方指定的入口（tab / 分类 / 直达模板），用户上次浏览
    // 停留的位置不该劫持下一次的入口语义。
    setTab(initialTab)
    setCategory(initialCategory)
    void load(initialTemplateId)
  }, [open, initialTab, initialCategory, initialTemplateId, load])

  useEffect(() => {
    if (open) return
    loadSeq.current++
    setLoading(false)
    setTab('library')
    setCategory('all')
    setConfirmTpl(null)
    setError(null)
    setConfirmDeleteId(null)
  }, [open])

  // 切换确认模板时清空参数答案，避免上一个模板的值带进下一个。
  useEffect(() => {
    setParamAnswers({})
  }, [confirmTpl])
  useEffect(() => {
    // 缺省名 = 模板名（英文界面用英文模板名，2026-12-28）
    setFlowName(confirmTpl ? localizeTemplate(confirmTpl, locale).name : '')
  }, [confirmTpl, locale])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        if (confirmTpl) setConfirmTpl(null)
        else onClose()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose, submitting, confirmTpl])

  const builtin = useMemo(
    () => shownTemplates.filter((x) => x.source === 'builtin'),
    [shownTemplates],
  )
  const userTemplates = useMemo(
    () => shownTemplates.filter((x) => x.source === 'user'),
    [shownTemplates],
  )
  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const tpl of builtin) counts.set(tpl.category, (counts.get(tpl.category) ?? 0) + 1)
    return counts
  }, [builtin])
  const visible = useMemo(
    () =>
      tab === 'user'
        ? userTemplates
        : category === 'all'
          ? builtin
          : builtin.filter((x) => x.category === category),
    [tab, category, builtin, userTemplates],
  )

  if (!open) return null

  const handleInstantiate = async () => {
    if (!confirmTpl) return
    setSubmitting(true)
    try {
      const result = await instantiateFlowTemplate(confirmTpl.id, {
        flowName: flowName.trim() || localizeTemplate(confirmTpl, locale).name,
        answers: paramAnswers,
      })
      const degraded = result.members.filter((m) => m.degraded).length
      toast.success(
        degraded > 0
          ? t('工作流已创建；{n} 个节点未解析到人格，已降级为 LLM 节点', { n: degraded })
          : t('工作流「{name}」已创建', {
              name: localizeTemplate(confirmTpl, locale).name,
            }),
      )
      onClose()
      router.push(`/workflows/${result.flowId}/canvas?created=1`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleDelete = async (tpl: FlowTemplateSummary) => {
    setDeleting(tpl.id)
    try {
      await deleteFlowTemplate(tpl.id)
      toast.success(t('已删除模板「{name}」', { name: tpl.name }))
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setDeleting(null)
    }
  }

  const tplCard = (tpl: FlowTemplateSummary, deletable: boolean) => (
    <div key={tpl.id} className="ftpl-card-wrap">
      <button
        type="button"
        className="atg-card ftpl-card"
        onClick={() => setConfirmTpl(tpl)}
        aria-label={t('查看模板 {name}', { name: tpl.name })}
      >
        <div className="atg-card-icon" aria-hidden="true">
          {tpl.icon}
        </div>
        {/* PX-F04：节点数徽章移出标题行，归入 meta 行（不再挤压标题换行）；
            分类标签随行 —— 「全部」视图里混合分类，卡片自报门类。 */}
        <div className="atg-card-body">
          <div className="atg-card-name">{tpl.name}</div>
          <div className="atg-card-desc">{tpl.description}</div>
          <div className="ftpl-card-meta">
            {tpl.nodeCount} {t('节点')} · {t(flowTemplateCategoryLabel(tpl.category))}
          </div>
          {tpl.agentRefs.length > 0 && (
            <div className="alib-team-members">
              {tpl.agentRefs.map((r) => (
                <span
                  key={r.nodeId}
                  className={`alib-member-chip${r.available || !r.personaName ? '' : ' missing'}`}
                >
                  {r.personaName ?? t('匿名节点')}
                  {r.available ? '' : ` · ${t('降级 LLM')}`}
                </span>
              ))}
            </div>
          )}
        </div>
      </button>
      {deletable && (
        <button
          type="button"
          className={`btn btn-ghost btn-sm ftpl-delete${confirmDeleteId === tpl.id ? ' btn-danger' : ''}`}
          aria-label={t('删除模板 {name}', { name: tpl.name })}
          onClick={() => {
            // Two-step confirm — first click arms, second click deletes.
            if (confirmDeleteId !== tpl.id) {
              setConfirmDeleteId(tpl.id)
              return
            }
            setConfirmDeleteId(null)
            void handleDelete(tpl)
          }}
          onBlur={() => {
            if (confirmDeleteId === tpl.id) setConfirmDeleteId(null)
          }}
          disabled={deleting === tpl.id}
        >
          <Icon name="close" className="ic-12" />
          {deleting === tpl.id
            ? t('删除中…')
            : confirmDeleteId === tpl.id
              ? t('确认删除？')
              : t('删除')}
        </button>
      )}
    </div>
  )

  return (
    <>
      <div
        className="drawer-backdrop open"
        onClick={submitting ? undefined : onClose}
        aria-hidden="true"
      />
      <div
        className="modal-dialog open alib-dialog ftpl-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('从模板创建工作流')}
      >
        <div className="modal-head">
          <h2 className="modal-title">{t('从模板创建')}</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('关闭')}
            onClick={onClose}
            disabled={submitting}
          >
            <Icon name="close" />
          </button>
        </div>

        <div className="modal-body">
          {confirmTpl ? (
            <div className="alib-team-confirm">
              <div className="alib-confirm-head">
                <span className="alib-confirm-emoji" aria-hidden="true">
                  {confirmTpl.icon}
                </span>
                <div>
                  <div className="alib-confirm-name">
                    {localizeTemplate(confirmTpl, locale).name}
                  </div>
                  <div className="alib-confirm-desc">
                    {localizeTemplate(confirmTpl, locale).description}
                  </div>
                </div>
              </div>
              <label className="ftpl-name-row">
                <span className="ftpl-name-label">{t('新工作流名称')}</span>
                <input
                  className="input ftpl-name-input"
                  value={flowName}
                  maxLength={128}
                  placeholder={localizeTemplate(confirmTpl, locale).name}
                  onChange={(e) => setFlowName(e.target.value)}
                />
              </label>
              {(confirmTpl.layers?.length ?? 0) > 1 && (
                <div className="ftpl-layers" aria-label={t('流程结构')}>
                  <div className="ftpl-layers-title">{t('流程结构')}</div>
                  {confirmTpl.layers!.map((layer, i) => (
                    <div key={i} className="ftpl-layer">
                      {i > 0 && (
                        <span className="ftpl-layer-arrow" aria-hidden="true">
                          ↓
                        </span>
                      )}
                      <div className={`ftpl-layer-nodes${layer.length > 1 ? ' parallel' : ''}`}>
                        {layer.length > 1 && <span className="ftpl-parallel-tag">{t('并行')}</span>}
                        {layer.map((n) => (
                          <span key={n.id} className="ftpl-node-wrap">
                            <button
                              type="button"
                              className="ftpl-node-chip"
                              title={n.persona ?? undefined}
                              onClick={() => setExpandedNode((cur) => (cur === n.id ? null : n.id))}
                            >
                              <span className="ftpl-node-kind">{t(nodeTypeLabelOfKind(n.kind))}</span>
                              <span className="ftpl-node-label">{n.label}</span>
                              {n.prompt ? (
                                <span className="ftpl-node-more" aria-hidden="true">
                                  {expandedNode === n.id ? '▴' : '▾'}
                                </span>
                              ) : null}
                            </button>
                            {n.prompt && expandedNode === n.id ? (
                              <div className="ftpl-node-prompt">{n.prompt}</div>
                            ) : null}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="alib-team-shape-hint">
                {confirmTpl.agentRefs.length === 0
                  ? t('纯 LLM 模板：不需要 Agent，用你配好的模型服务就能跑。')
                  : t(
                      '可解析的人格将绑定真实 Agent；未解析的节点自动降级为 LLM（任务指令照常执行）。',
                    )}
              </div>
              {/* 环境没就绪就别再说「开箱即跑」（2026-12-28）：先说清楚缺什么、去哪儿配 */}
              {readiness === 'missing' ? (
                <div className="alib-team-shape-hint ftpl-not-ready">
                  {confirmTpl.agentRefs.length === 0
                    ? t('本机还没有可用的模型服务——先配一个 LLM Provider（或装好 CLI）就能跑。')
                    : t(
                        '本机还没有可用的模型服务：绑定的人格与降级的 LLM 节点都跑不起来——先配一个 LLM Provider（或装好 CLI）。',
                      )}{' '}
                  {/* 去设置时记住「刚才是哪张」：回首页自动重开这张的确认框（lib/template-resume） */}
                  <a
                    href="/settings?tab=keys"
                    data-testid="ftpl-go-settings"
                    onClick={() =>
                      rememberTemplateResume(
                        confirmTpl.id,
                        localizeTemplate(confirmTpl, locale).name,
                      )
                    }
                  >
                    {t('去设置')}
                  </a>
                </div>
              ) : null}
              {(confirmTpl.params?.length ?? confirmTpl.paramNames?.length ?? 0) > 0 && (
                <div className="ft-params">
                  <div className="alib-team-shape-hint">
                    {t('模板包含变量，创建时回填到提示词（留空则按缺省值）。')}
                  </div>
                  {(
                    confirmTpl.params ??
                    (confirmTpl.paramNames ?? []).map((name) => ({ name, defaultValue: undefined }))
                  ).map((param) => (
                    <label key={param.name} className="ft-param-row">
                      <span className="ft-param-name">{`{{${param.name}}}`}</span>
                      <input
                        className="ft-param-input"
                        value={paramAnswers[param.name] ?? ''}
                        placeholder={param.defaultValue || t('留空使用缺省值')}
                        title={param.defaultValue || undefined}
                        onChange={(e) =>
                          setParamAnswers((prev) => ({ ...prev, [param.name]: e.target.value }))
                        }
                      />
                    </label>
                  ))}
                </div>
              )}
              {confirmTpl.agentRefs.length > 0 && (
                <div className="alib-team-member-list">
                  {confirmTpl.agentRefs.map((r) => (
                    <div key={r.nodeId} className="alib-team-member">
                      <span className="alib-member-emoji" aria-hidden="true">
                        🤖
                      </span>
                      <div className="alib-member-body">
                        <div className="alib-member-name">{r.personaName ?? t('匿名节点')}</div>
                        <div className="alib-member-label" title={r.nodeId}>
                          {r.nodeLabel || r.nodeId}
                        </div>
                      </div>
                      <span
                        className={`alib-badge ${r.available ? 'alib-badge-up-to-date' : 'alib-badge-locally-modified'}`}
                      >
                        {r.available ? t('将绑定 Agent') : t('将降级为 LLM')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="alib-mode-tabs" role="tablist" aria-label={t('模板类型')}>
                {TABS.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={tab === item.key}
                    className={`alib-chip${tab === item.key ? ' active' : ''}`}
                    onClick={() => setTab(item.key)}
                  >
                    {t(item.label)}
                    {item.key === 'user' && userTemplates.length > 0 && (
                      <span className="alib-chip-count">{userTemplates.length}</span>
                    )}
                  </button>
                ))}
              </div>

              {/* 分类筛选 chip 行（仅模板库）：分类顺序与计数同源 lib/flow-templates。 */}
              {tab === 'library' && (
                <div className="alib-divisions" role="tablist" aria-label={t('模板分类')}>
                  {CATEGORY_FILTERS.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="tab"
                      aria-selected={category === item.key}
                      className={`alib-chip${category === item.key ? ' active' : ''}`}
                      onClick={() => setCategory(item.key)}
                    >
                      {t(item.label)}
                      {item.key !== 'all' && (
                        <span className="alib-chip-count">{categoryCounts.get(item.key) ?? 0}</span>
                      )}
                    </button>
                  ))}
                </div>
              )}

              {/* PX-F04：tab / 分类切换 140ms 淡入 + 4px 上移（key 重挂载触发，
                  无布局跳动）；grid 同高（CSS grid-auto-rows: 1fr）。 */}
              <div className="ftpl-tabpan" key={`${tab}:${category}`}>
                {loading ? (
                  <div className="atg-grid">
                    {Array.from({ length: 4 }, (_, i) => (
                      <div key={i} className="atg-card atg-skeleton">
                        <div className="atg-card-icon skeleton" />
                        <div className="atg-card-body">
                          <div className="skeleton-text alib-skel-w1" />
                          <div className="skeleton-text alib-skel-w2" />
                          <div className="skeleton-text alib-skel-w3" />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : error ? (
                  <div className="atg-error">
                    <div>{t('加载模板失败：{error}', { error })}</div>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void load()}
                    >
                      {t('重试')}
                    </button>
                  </div>
                ) : visible.length === 0 ? (
                  <div className="atg-empty">
                    {tab === 'user'
                      ? t('还没有自己的模板 —— 在画布页点「另存为模板」把跑通的流程固化下来。')
                      : category === 'all'
                        ? t('暂无模板。')
                        : t('该分类暂无模板。')}
                  </div>
                ) : (
                  <div className="atg-grid">
                    {visible.map((tpl) => tplCard(tpl, tab === 'user'))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="modal-foot">
          {confirmTpl ? (
            <>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setConfirmTpl(null)}
                disabled={submitting}
              >
                {t('返回')}
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void handleInstantiate()}
                disabled={submitting}
              >
                {submitting ? t('创建中…') : t('创建工作流')}
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
              {t('取消')}
            </button>
          )}
        </div>
      </div>
    </>
  )
}
