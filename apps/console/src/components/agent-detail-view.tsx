'use client'

/**
 * AgentDetailView — agent-detail 左右分栏 + 2 tabs.
 *
 * Ports design/agent-detail.html to React. The design read its data from a
 * static `window.OD_AGENTS` fixture keyed by `?id=`; the console binds to the
 * live agent payload (`fetchAgentDetail` — since 2026-11 the detail payload is
 * the same shape as a list row). The page model is derived purely in
 * `lib/agent-detail.ts:derivePageModel`.
 *
 * ## Layout
 *
 * `.detail-layout` = CSS grid `320px minmax(0,1fr)`. Left `.inspector` (sticky;
 * ≤1024px collapses to a stacked single column): identity head (kind-tinted
 * avatar + name + summary + presence pill), 属性 prop-rows (Agent ID / 类型 /
 * 模型 / 运行时 / 可见性 / 创建于), Skills chip rail.
 * Right `.overview` = `role="tablist"` 2 tabs — Instructions (default) /
 * Skills — with `.tab-body` swapping on click + keyboard
 * ArrowLeft/Right/Home/End (design agent-detail.html:327-337),
 * `aria-selected`/`tabindex` roving.
 *
 * ## 2026-11：随 daemon 派遣模型 / 浏览器终端移除的部分
 *
 * 「当前任务」（run / 进度 / 已用时）、「日志」tab 与「最近活动」日志流、
 * 「交互式会话」入口（浏览器 PTY 终端）、`agent-updated` WS 监听与断线轮询
 * —— 这些全部依赖 daemon 心跳 / 派遣任务 / 终端会话，数据源已删除。详情页
 * 现在是一次快照：挂载拉取一次，不猜不补。
 *
 * ## 2026-11-30：随生命周期状态 / 活动模型移除的部分
 *
 * 「活动」tab（30 天总运行 / 成功率 / 失败次数 + 逐日趋势线）与 属性 里的
 * 状态 / 并发 / 负责人 三行 —— 读自网关从不更新的 `agents.status` /
 * `activity`（恒为 idle / 空），渲染出来的永远是零值占位。「指令」接任
 * 默认 tab。
 *
 * ## 存量旧 kind
 *
 * `agents.kind` 是自由文本，旧适配器 kind 的行不迁移。这类行渲染中性的
 * 「不支持的类型」chip（title 保留原始 kind 名），不崩溃、不改写成别的类型。
 *
 * ## Testing seam
 *
 * The fetch behavior: mount → fetch detail, best-effort `cancelled` guard,
 * loading skeleton, error card (retry re-runs the load), not-found.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  UNSUPPORTED_KIND,
  fetchAgentDetail,
  fetchAgentReferences,
  kindLabel,
  referencesFromDeleteResponse,
  type AgentFlowReference,
  type CatalogAgent,
} from '@/lib/agents-catalog'
import {
  derivePageModel,
  availabilityClass,
  availabilityLabel,
  type AgentDetailPageModel,
} from '@/lib/agent-detail'
import { fetchSkills, type SkillSummary } from '@/lib/skills'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import { formatDateTime } from '@/lib/format'
import '@/styles/agents.css' // shared agents-domain primitives (.kind-badge)
import '@/styles/agent-detail.css'

type TabKey = 'instructions' | 'skills'

const TABS: readonly { key: TabKey; label: string }[] = [
  { key: 'instructions', label: '指令' },
  { key: 'skills', label: 'Skills' },
]

export interface AgentDetailViewProps {
  /** Route param `id`. */
  id: string
}

export function AgentDetailView({ id }: AgentDetailViewProps): React.ReactElement {
  const { t } = useI18n()
  const toast = useToast()
  const [agent, setAgent] = useState<CatalogAgent | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<TabKey>('instructions')
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  // In-flight guards for the destructive actions (no double-PATCH/DELETE,
  // and failures surface instead of silently keeping the user on the page).
  const [archiving, setArchiving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  /** 删除预检：还在引用这个 Agent 的工作流（null = 未知 / 还没读到；读不到不拦，DELETE 自己会 409）。 */
  const [deleteRefs, setDeleteRefs] = useState<AgentFlowReference[] | null>(null)
  /** 「使用它的流程」（2026-12-31 产品经理走查第 2 轮 P2-2）：同一个引用扫描，在详情页常驻——
   *  此前只有点「删除」才看得见它被谁用着，页面也没有任何「下一步」。null = 还没读到。 */
  const [usageRefs, setUsageRefs] = useState<AgentFlowReference[] | null>(null)
  useEffect(() => {
    if (!showDeleteConfirm) return
    let cancelled = false
    setDeleteRefs(null)
    fetchAgentReferences(id)
      .then((refs) => {
        if (!cancelled) setDeleteRefs(refs)
      })
      .catch(() => {
        if (!cancelled) setDeleteRefs(null)
      })
    return () => {
      cancelled = true
    }
  }, [showDeleteConfirm, id])
  // Retry tick for the page-level error card — bumps re-run the load effect.
  const [reloadTick, setReloadTick] = useState(0)
  const router = useRouter()

  useEffect(() => {
    let cancelled = false
    setUsageRefs(null)
    fetchAgentReferences(id)
      .then((refs) => {
        if (!cancelled) setUsageRefs(refs)
      })
      .catch(() => {
        if (!cancelled) setUsageRefs(null)
      })
    return () => {
      cancelled = true
    }
  }, [id, reloadTick])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setNotFound(false)
    setAgent(null)
    fetchAgentDetail(id)
      .then((a) => {
        if (!cancelled) setAgent(a)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const msg = err instanceof Error ? err.message : String(err)
        if (/\(404\)/.test(msg)) setNotFound(true)
        else setError(msg)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [id, reloadTick])

  const model = useMemo<AgentDetailPageModel | null>(
    () => (agent ? derivePageModel(agent) : null),
    [agent],
  )

  return (
    <div className="page agents-detail-page">
      <div className="mb-4">
        <Link className="detail-back" href="/agents">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
          </svg>
          {t('返回 Agent 列表')}
        </Link>
      </div>

      <div className="detail-layout" data-od-id="detail-layout">
        {loading ? (
          <DetailSkeleton />
        ) : notFound ? (
          <NotFound id={id} />
        ) : error ? (
          <div className="detail-error card-flat detail-span-cols detail-pad detail-error-flex">
            <span>{t('加载失败：{error}', { error })}</span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setReloadTick((n) => n + 1)}
            >
              <Icon name="refresh" className="ic-12" />
              {t('重试')}
            </button>
          </div>
        ) : model ? (
          <>
            <Inspector
              model={model}
              references={usageRefs}
              archiving={archiving}
              onEdit={() => { router.push(`/agents/${encodeURIComponent(id)}/edit`) }}
              onArchive={async () => {
                if (archiving) return
                setArchiving(true)
                try {
                  const resp = await fetch(`/api/agents/${encodeURIComponent(id)}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ visibility: 'archived' }),
                  })
                  if (resp.ok) {
                    router.push('/agents')
                    return
                  }
                  toast.error(t('归档失败（HTTP {status}）', { status: resp.status }))
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : String(err))
                } finally {
                  setArchiving(false)
                }
              }}
              onDelete={() => setShowDeleteConfirm(true)}
            />
            <Overview
              model={model}
              activeTab={activeTab}
              onSelectTab={setActiveTab}
              agentId={id}
              onSkillsSaved={(skills) => {
                setAgent((prev) => (prev ? { ...prev, skills } : prev))
              }}
            />
            {showDeleteConfirm && (
              <div
                className="agent-delete-overlay"
                role="presentation"
                onClick={() => { if (!deleting) setShowDeleteConfirm(false) }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !deleting) setShowDeleteConfirm(false)
                }}
              >
                <div
                  className="agent-delete-dialog"
                  role="dialog"
                  aria-modal="true"
                  aria-label={t('删除 Agent')}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="agent-delete-title">{t('删除 Agent')}</div>
                  <div className="agent-delete-desc">
                    {t('确定要删除「{name}」吗？此操作不可撤销。', { name: model.name })}
                  </div>
                  {deleteRefs && deleteRefs.length > 0 && (
                    <div className="agent-delete-refs" data-testid="agent-delete-refs">
                      <div>
                        {t('删不了：这个 Agent 正被 {n} 个工作流引用。先在这些工作流里换人或解绑，再回来删除。',
                          { n: deleteRefs.length })}
                      </div>
                      <ul>
                        {deleteRefs.map((r) => (
                          <li key={r.flowId}>
                            <Link
                              href={`/workflows/${encodeURIComponent(r.flowId)}/canvas`}
                              onClick={(e) => e.stopPropagation()}
                            >
                              {r.flowName}
                            </Link>
                            <span className="agent-delete-ref-nodes muted">
                              {' · '}
                              {t('节点：{nodes}', {
                                nodes: (r.nodeLabels?.length ? r.nodeLabels : r.nodeIds).join('、'),
                              })}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="agent-delete-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={deleting}
                      ref={(el) => {
                        // Focus the SAFE action first — keyboard users must not
                        // Enter-through into the destructive default.
                        if (el && !el.dataset.focused) {
                          el.dataset.focused = '1'
                          el.focus()
                        }
                      }}
                      onClick={() => setShowDeleteConfirm(false)}
                    >
                      {t('取消')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={deleting || (deleteRefs?.length ?? 0) > 0}
                      title={
                        (deleteRefs?.length ?? 0) > 0
                          ? t('先到引用它的工作流里换人或解绑')
                          : undefined
                      }
                      onClick={async () => {
                        if (deleting) return
                        setDeleting(true)
                        // 409 带明细时对话框留在原地（新读到的引用下帧才渲染出来，不能靠 state 判断）
                        let keepOpen = false
                        try {
                          const resp = await fetch(`/api/agents/${encodeURIComponent(id)}`, { method: 'DELETE' })
                          if (resp.ok) {
                            router.push('/agents')
                            return
                          }
                          // 409：预检之后又有工作流引用了它 —— 把明细摆进对话框，不关、不只吐一句状态码
                          const body = await resp.json().catch(() => null)
                          const refs = resp.status === 409 ? referencesFromDeleteResponse(body) : null
                          if (refs && refs.length > 0) {
                            setDeleteRefs(refs)
                            keepOpen = true
                            return
                          }
                          toast.error(t('删除失败（HTTP {status}）', { status: resp.status }))
                        } catch (err) {
                          toast.error(err instanceof Error ? err.message : String(err))
                        } finally {
                          setDeleting(false)
                          if (!keepOpen) setShowDeleteConfirm(false)
                        }
                      }}
                    >
                      {deleting ? t('删除中…') : t('确认删除')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        ) : null}
      </div>
    </div>
  )
}

/** Loading skeleton — the shimmer `.sk` blocks the design shows for 200ms
 *  before `render(a)`. Ported 1:1 so the loading state matches the design. */
function DetailSkeleton(): React.ReactElement {
  const { t } = useI18n()
  return (
    <>
      <aside className="inspector" aria-busy="true">
        <div className="sk" style={{ width: 56, height: 56, borderRadius: 12 }} />
        <div>
          <div className="sk" style={{ width: 140, height: 16 }} />
          <div className="sk" style={{ width: 200, height: 12, marginTop: 6 }} />
        </div>
        <div className="sk" style={{ width: '100%', height: 48 }} />
        <div className="sk" style={{ width: '100%', height: 120 }} />
      </aside>
      <section className="overview">
        <div className="tabs" role="tablist" aria-label={t('agent 详情标签页')}>
          {TABS.map((tab) => (
            <span key={tab.key} className="tab" role="tab">
              {t(tab.label)}
            </span>
          ))}
        </div>
        <div className="tab-body">
          <div className="sk" style={{ width: '60%', height: 16 }} />
          <div className="sk" style={{ width: '100%', height: 120, marginTop: 12 }} />
        </div>
      </section>
    </>
  )
}

/** Not-found state — design agent-detail.html:172-179 renderNotFound(). */
function NotFound({ id }: { id: string }): React.ReactElement {
  const { t } = useI18n()
  return (
    <div className="not-found detail-span-cols">
      <div className="h">{t('找不到这个 Agent')}</div>
      <div className="d">
        {t('id “{id}” 不存在，可能已被归档或删除。', { id })}
      </div>
      <Link className="btn btn-secondary btn-sm" href="/agents">
        {t('返回 Agent 列表')}
      </Link>
    </div>
  )
}

interface InspectorProps {
  model: AgentDetailPageModel
  /** 还在引用这个 Agent 的工作流（null = 还没读到 / 读不到）。 */
  references?: AgentFlowReference[] | null
  archiving?: boolean
  onEdit?: () => void
  onArchive?: () => void
  onDelete?: () => void
}

function Inspector({
  model,
  references = null,
  archiving,
  onEdit,
  onArchive,
  onDelete,
}: InspectorProps): React.ReactElement {
  const { t } = useI18n()
  const kindUnsupported = model.kind === UNSUPPORTED_KIND
  // 类型行：不支持的类型带原始 kind 名（title 之外再明文一次 —— 触屏没有 hover）
  const kindText = kindUnsupported
    ? `${t(kindLabel(model.kind))} · ${model.rawKind}`
    : t(kindLabel(model.kind))
  return (
    <aside className="inspector" id="inspector" data-od-id="inspector">
      {/* identity card (PX-AD01): warm surface, name md/600 + kind ghost
       * badge + availability pill on the shared shell .status baseline. */}
      <div className="ins-head">
        <div className={`ins-avatar kind-${model.kind}`} aria-hidden="true">
          {(model.name.trim().charAt(0) || '?').toUpperCase()}
        </div>
        <div className="ins-head-info">
          <div className="ins-name-row">
            <div className="ins-name">{model.name}</div>
            {/* 存量旧 kind：中性 chip + title 保留原始 kind 名（不改写、不崩溃） */}
            <span className="kind-badge" title={kindUnsupported ? model.rawKind : undefined}>
              {t(kindLabel(model.kind))}
            </span>
          </div>
          <div className="ins-desc">{model.summary}</div>
          <div className="ins-presence">
            <span className={`status ${availabilityClass(model.availability)}`}>
              <span className="dot" />
              {t(availabilityLabel(model.availability))}
            </span>
          </div>
        </div>
      </div>
      {/* Action buttons — 编辑 secondary（组内主操作）/ 归档 ghost / 删除
          收进右端、hover danger（确认弹窗在下方）。 */}
      {(onEdit || onArchive || onDelete) && (
        <div className="ins-actions">
          {onEdit && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onEdit}>
              <Icon name="pencil" className="ic-12" />
              <span>{t('编辑')}</span>
            </button>
          )}
          {onArchive && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onArchive} disabled={archiving}>
              <Icon name={archiving ? 'loader' : 'folder'} className="ic-12" />
              <span>{archiving ? t('归档中…') : t('归档')}</span>
            </button>
          )}
          {onDelete && (
            <button type="button" className="btn btn-ghost btn-sm ins-action-danger" onClick={onDelete}>
              <Icon name="close" className="ic-12" />
              <span>{t('删除')}</span>
            </button>
          )}
        </div>
      )}
      <div>
        <div className="ins-section-label">{t('属性')}</div>
        <PropRow label="Agent ID" mono value={model.id} />
        <PropRow label={t('类型')} value={kindText} pick />
        <PropRow label={t('模型')} value={model.model} pick />
        <PropRow label={t('运行时')} mono value={model.runtime} />
        <PropRow
          label={t('可见性')}
          value={
            model.visibility === 'public' ? t('公开')
            : model.visibility === 'archived' ? t('已归档')
            : t('工作区')
          }
        />
        <PropRow label={t('创建于')} mono value={formatDateTime(model.createdAt)} />
      </div>
      {/* 使用它的流程（2026-12-31 产品经理走查第 2 轮 P2-2）：引用只在删除确认框里才出现，
          不点删除就永远看不见；页面也没有「去用它」。读不到就整节不渲染（不说「没有」）。 */}
      {references ? (
        <div className="ins-refs" data-testid="agent-usage-refs">
          <div className="ins-section-label">{t('使用它的流程')}</div>
          {references.length === 0 ? (
            <>
              <div className="muted t-xs">{t('还没有流程用它')}</div>
              <Link className="btn btn-secondary btn-sm ins-refs-cta" href="/">
                {t('去新建一个工作流')}
              </Link>
              <div className="muted t-xs ins-refs-hint">
                {t('在画布加一个 Agent 节点就能选它')}
              </div>
            </>
          ) : (
            <>
              <div className="muted t-xs">
                {t('{n} 个流程在用', { n: references.length })}
              </div>
              <ul className="ins-refs-list">
                {references.map((r) => (
                  <li key={r.flowId}>
                    <Link href={`/workflows/${encodeURIComponent(r.flowId)}/canvas`}>
                      {r.flowName}
                    </Link>
                    <span className="muted ins-refs-nodes">
                      {t('节点：{nodes}', {
                        nodes: (r.nodeLabels?.length ? r.nodeLabels : r.nodeIds).join('、'),
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}
      <div>
        <div className="ins-section-label">Skills</div>
        <div className="skill-chips">
          {model.skills.length > 0 ? (
            model.skills.map((s) => (
              <span key={s} className="skill-chip">
                {s}
              </span>
            ))
          ) : (
            <span className="muted t-xs">
              {t('无')}
            </span>
          )}
        </div>
      </div>
    </aside>
  )
}

interface PropRowProps {
  label?: string
  value: string
  mono?: boolean
  pick?: boolean
}

function PropRow({ label, value, mono, pick }: PropRowProps): React.ReactElement {
  return (
    <div className="prop-row">
      {label ? <div className="lbl">{label}</div> : null}
      <div className={`val${mono ? ' mono' : ''}`}>
        {pick ? <span className="pick">{value}</span> : value}
      </div>
    </div>
  )
}

interface OverviewProps {
  model: AgentDetailPageModel
  activeTab: TabKey
  onSelectTab: (tab: TabKey) => void
  agentId: string
  onSkillsSaved: (skills: string[]) => void
}

function Overview({
  model,
  activeTab,
  onSelectTab,
  agentId,
  onSkillsSaved,
}: OverviewProps): React.ReactElement {
  const { t } = useI18n()
  // Fixed-length ref array for the tab buttons — one slot per tab so the
  // keyboard handler can focus the next/prev/Home/End tab. Roving tabindex:
  // the active tab is in the tab sequence (tabindex=0), the rest are -1
  // (design agent-detail.html:325).
  const tabRefs = useRef<(HTMLButtonElement | null)[]>(Array.from({ length: TABS.length }, () => null))
  return (
    <section className="overview" data-od-id="overview">
      <div className="tabs" role="tablist" aria-label={t('agent 详情标签页')}>
        {TABS.map((tab, i) => (
          <button
            key={tab.key}
            ref={(el) => {
              tabRefs.current[i] = el
            }}
            type="button"
            className="tab"
            role="tab"
            aria-selected={activeTab === tab.key}
            tabIndex={activeTab === tab.key ? 0 : -1}
            data-tab={tab.key}
            onClick={() => onSelectTab(tab.key)}
            onKeyDown={(e) => onTabKeyDown(e, i, onSelectTab, tabRefs)}
          >
            {t(tab.label)}
          </button>
        ))}
      </div>
      <div className="tab-body">
        {activeTab === 'instructions' ? <InstructionsPanel model={model} /> : null}
        {activeTab === 'skills' ? (
          <SkillsPanel model={model} agentId={agentId} onSkillsSaved={onSkillsSaved} />
        ) : null}
      </div>
    </section>
  )
}

/** Tablist keyboard navigation — ArrowLeft/Right wrap, Home/End jump
 *  (design agent-detail.html:327-337). Focus follows the activated tab so the
 *  roving tabindex is observable. */
function onTabKeyDown(
  e: React.KeyboardEvent<HTMLButtonElement>,
  i: number,
  onSelectTab: (t: TabKey) => void,
  refs: React.RefObject<(HTMLButtonElement | null)[]>,
): void {
  const count = TABS.length
  let nextIdx: number | null = null
  if (e.key === 'ArrowRight') nextIdx = (i + 1) % count
  else if (e.key === 'ArrowLeft') nextIdx = (i - 1 + count) % count
  else if (e.key === 'Home') nextIdx = 0
  else if (e.key === 'End') nextIdx = count - 1
  if (nextIdx == null) return
  e.preventDefault()
  onSelectTab(TABS[nextIdx]!.key)
  refs.current[nextIdx]?.focus()
}

function InstructionsPanel({ model }: { model: AgentDetailPageModel }): React.ReactElement {
  const { t } = useI18n()
  return (
    <>
      <div className="ins-section-label">{t('系统提示词')}</div>
      <div className="instr">{model.instructions}</div>
      <div className="ins-section-label mt-6">{t('能力描述符')}</div>
      <div className="card-flat detail-pad">
        <PropRow label={t('输入 schema')} mono value={model.inputSchema} />
        <PropRow label={t('输出 schema')} mono value={model.outputSchema} />
      </div>
    </>
  )
}

/**
 * Skills tab — 已挂载列表 + 本地技能库导入。
 *
 * 本地目录来自 gateway 的运行时注册表（`~/.agents/skills` +
 * `DAGENTS_SKILL_DIRS`，跨客户端约定）。勾选后 PATCH 保存到 agent.skills
 * （仅存名称引用；技能本体始终以文件系统为真相源，目录里删掉即失效）。
 */
function SkillsPanel({
  model,
  agentId,
  onSkillsSaved,
}: {
  model: AgentDetailPageModel
  agentId: string
  onSkillsSaved: (skills: string[]) => void
}): React.ReactElement {
  const { t } = useI18n()
  const [catalog, setCatalog] = useState<SkillSummary[] | null>(null)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string[]>(model.skills)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState(0)
  const savedHideRef = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(savedHideRef.current), [])

  // 面板随 tab 挂载/卸载，目录在挂载时拉一次（gateway 侧有 60s TTL 缓存）。
  useEffect(() => {
    let cancelled = false
    fetchSkills()
      .then(({ skills }) => {
        if (!cancelled) setCatalog(Array.isArray(skills) ? skills : [])
      })
      .catch((err: unknown) => {
        if (!cancelled) setCatalogError(err instanceof Error ? err.message : String(err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const catalogByName = useMemo(() => {
    const m = new Map<string, SkillSummary>()
    for (const s of catalog ?? []) m.set(s.name, s)
    return m
  }, [catalog])

  const dirty = useMemo(() => {
    const a = [...selected].sort()
    const b = [...model.skills].sort()
    return a.length !== b.length || a.some((v, i) => v !== b[i])
  }, [selected, model.skills])

  const toggle = (name: string): void => {
    setSelected((prev) => (prev.includes(name) ? prev.filter((n) => n !== name) : [...prev, name]))
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    setSaveError(null)
    try {
      const res = await fetch(`/api/agents/${encodeURIComponent(agentId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skills: selected }),
      })
      if (!res.ok) throw new Error(t('保存失败（HTTP {status}）', { status: res.status }))
      onSkillsSaved(selected)
      setSavedAt(Date.now())
      // The "已保存" marker is a transient confirmation — clear it after 2s
      // so it can't sit there contradicting a later dirty state.
      window.clearTimeout(savedHideRef.current)
      savedHideRef.current = window.setTimeout(() => setSavedAt(0), 2000)
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="row-between">
        <div className="ins-section-label">{t('已挂载 Skills（{n}）', { n: selected.length })}</div>
        <div className="detail-row">
          {savedAt ? (
            <span className="meta t-2xs detail-presence">
              {t('已保存')}
            </span>
          ) : null}
          <button
            type="button"
            className="btn btn-primary btn-compact"
            onClick={() => void save()}
            disabled={!dirty || saving}
          >
            {saving ? t('保存中…') : t('保存挂载')}
          </button>
        </div>
      </div>
      {saveError ? (
        <div className="meta detail-error-inline detail-save-error" role="alert">
          {saveError}
        </div>
      ) : null}
      <div className="skills-grid">
        {selected.length > 0 ? (
          selected.map((s) => {
            const meta = catalogByName.get(s)
            return (
              <div className="skill-card" key={s}>
                <div className="skill-card-head">
                  <div className="nm">{s}</div>
                  <button
                    type="button"
                    className="skill-remove"
                    aria-label={t('移除技能 {name}', { name: s })}
                    title={t('移除挂载')}
                    onClick={() => toggle(s)}
                  >
                    <Icon name="close" className="ic-12" />
                  </button>
                </div>
                <div className="ds">{meta ? meta.description : t('（本地目录中未找到 — 可能已被删除）')}</div>
              </div>
            )
          })
        ) : (
          <div className="muted t-xs">
            {t('无挂载 Skills — 从下方本地技能库选择导入')}
          </div>
        )}
      </div>

      <div className="ins-section-label mt-6">{t('本地技能库')}</div>
      {catalogError ? (
        <div className="meta detail-error-inline" role="alert">
          {t('本地技能目录加载失败：{error}', { error: catalogError })}
        </div>
      ) : catalog === null ? (
        <div className="muted t-xs">
          {t('加载本地技能目录…')}
        </div>
      ) : catalog.length === 0 ? (
        <div className="muted t-xs">
          {t('本地没有可用技能（~/.agents/skills 为空）。放入 <name>/SKILL.md 即可被发现。')}
        </div>
      ) : (
        <div className="skill-import-grid">
          {catalog.map((s) => {
            const on = selected.includes(s.name)
            return (
              <button
                key={s.name}
                type="button"
                className={`skill-chip${on ? ' on' : ''}`}
                aria-pressed={on}
                title={s.description}
                onClick={() => toggle(s.name)}
              >
                <span className="skill-chip-check" aria-hidden="true">
                  {on ? '✓' : '+'}
                </span>
                <span className="skill-chip-name">{s.name}</span>
              </button>
            )
          })}
        </div>
      )}
    </>
  )
}
