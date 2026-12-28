'use client'

/**
 * AgentPlaza — Agent 广场页面组件（docs/agent-plaza.md D4）。
 *
 * 人格库的前端面从 modal 升格为一等页面：浏览（分部 chips + 搜索 + 分区分组）
 * → 确认步（三档瘦身 profile + 运行时/模型）→ 启用/更新（instantiate/reimport）
 * → 跳转 Agent 详情。内置精选库（builtin-library，source=builtin）开箱即有
 * 内容，卡片带「内置」角标；完整库通过底部 clone 引导挂载。
 *
 * 与退役的 agent-library-gallery.tsx（modal）的差异：
 * - 分区陈列：quickstart 置顶 → 各分部独立小节（原来是单块「全部人格」），
 *   配合 content-visibility 廉价虚拟化承接 300+ 卡。
 * - 卡片新增 vibe 人格标语行；体积降级为 hover 次要信息。
 * - 只做人格（浏览 / 启用 / 重新导入）：原「团队场景」tab 已随协作入口收敛
 *   退役（2026-11），多人格协作模板并入流程模板库的「团队」分类。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import {
  AGENT_KINDS,
  DEFAULT_AGENT_KIND,
  isSupportedKind,
  type AgentKind,
} from '@/lib/agents-catalog'
import { formatBytes } from '@/lib/format'
import { localizePersona } from '@/lib/builtin-persona-i18n'
import {
  type AgentLibraryCatalog,
  type AgentLibraryDetail,
  type AgentLibraryDriftItem,
  type PersonaProfile,
  addAgentLibraryRoot,
  fetchAgentLibrary,
  fetchAgentLibraryDrift,
  fetchAgentLibraryEntry,
  instantiateAgentFromLibrary,
  reimportAgentFromLibrary,
} from '@/lib/agent-library'
import '@/styles/agent-templates.css'
import '@/styles/agent-library.css'

/** Quickstart division key (gateway quickstart-library root) — pinned as the
 *  first section above the per-division grid. */
const QUICKSTART_DIVISION = 'quickstart'

const PROFILE_LABELS: { key: PersonaProfile; zh: string }[] = [
  { key: 'slim', zh: '均衡（推荐）' },
  { key: 'full', zh: '完整' },
  { key: 'minimal', zh: '精简' },
]

const DRIFT_BADGES: Record<string, string> = {
  'up-to-date': '已启用',
  'upstream-updated': '有更新',
  'locally-modified': '已本地修改',
  diverged: '双方已改',
  'missing-upstream': '库中已移除',
}

/** 完整 The Agency 库的挂载引导命令（docs/agent-plaza.md §7）。 */
const FULL_LIBRARY_CLONE_CMD =
  'git clone https://github.com/msitarzewski/agency-agents ~/.agents/agent-library'
/** 完整库的人格数（同上文档）；本库少于这个数才提「想要完整库？」。 */
const FULL_LIBRARY_SIZE = 282

export function AgentPlaza(): React.ReactElement {
  const router = useRouter()
  const toast = useToast()
  const { t, locale } = useI18n()

  const [catalog, setCatalog] = useState<AgentLibraryCatalog | null>(null)
  const [drift, setDrift] = useState<AgentLibraryDriftItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [division, setDivision] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [detail, setDetail] = useState<AgentLibraryDetail | null>(null)
  const [profile, setProfile] = useState<PersonaProfile>('slim')
  // 运行时档位：预填人格 frontmatter 建议（快速开始人格锁定 kind/model），可改。
  // 可选值 = 受支持的两类（claude / openclaw）；建议值不受支持时回落缺省
  // （与网关 personaHostKind 同一策略 —— 网关对其它 kind 返回 400）。
  const [runtimeKind, setRuntimeKind] = useState<AgentKind>(DEFAULT_AGENT_KIND)
  const [runtimeModel, setRuntimeModel] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [rootInput, setRootInput] = useState('')
  const [addingRoot, setAddingRoot] = useState(false)
  const [copied, setCopied] = useState(false)

  const driftById = useMemo(() => {
    const map = new Map<string, AgentLibraryDriftItem>()
    for (const item of drift) map.set(item.libraryId, item)
    return map
  }, [drift])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [cat, driftItems] = await Promise.all([
        fetchAgentLibrary({ refresh: true }),
        fetchAgentLibraryDrift(),
      ])
      setCatalog(cat)
      setDrift(driftItems)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setCatalog(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // 搜索变更时退出确认步（返回列表看新结果）。
  useEffect(() => {
    setDetail(null)
  }, [division])

  const entries = catalog?.entries ?? []
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    return entries.filter((e) => {
      if (division !== 'all' && e.division !== division) return false
      if (!q) return true
      return (
        e.name.toLowerCase().includes(q) ||
        e.description.toLowerCase().includes(q) ||
        (e.vibe ?? '').toLowerCase().includes(q)
      )
    })
  }, [entries, division, search])

  const divisionCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const e of entries) counts.set(e.division, (counts.get(e.division) ?? 0) + 1)
    return counts
  }, [entries])

  // 部门标签是库目录（divisions.json）里的数据：内置库与上游完整库的英文标签
  // 经 zh 词典译出（Engineering → 工程，i18n/zh.ts；dict-hygiene §3 盯着内置库
  // 每个标签都有译名），中文标签「快速开始」经 en 词典译出；自挂库的自定义
  // 部门没有词条、原样回退。
  const divisionLabel = useCallback(
    (key: string): string => {
      const label = catalog?.divisions.find((d) => d.key === key)?.label ?? key
      return t(label)
    },
    [catalog, t],
  )

  /** 分区陈列：搜索 = 单块无题结果网格；选中部门 = 单分区；全部 =
   *  quickstart 置顶 + 各分部独立小节（catalog.divisions 顺序 = 字母序）。 */
  const sections = useMemo(() => {
    const searching = search.trim().length > 0
    if (searching) return [{ key: '__results__', title: '', entries: visible }]
    if (division !== 'all') {
      return [{ key: division, title: divisionLabel(division), entries: visible }]
    }
    const quick = visible.filter((e) => e.division === QUICKSTART_DIVISION)
    const rest = visible.filter((e) => e.division !== QUICKSTART_DIVISION)
    const byDivision = new Map<string, typeof visible>()
    for (const e of rest) {
      const list = byDivision.get(e.division) ?? []
      list.push(e)
      byDivision.set(e.division, list)
    }
    const divisionOrder = (catalog?.divisions ?? [])
      .map((d) => d.key)
      .filter((k) => byDivision.has(k))
    const out: { key: string; title: string; entries: typeof visible }[] = []
    if (quick.length > 0) {
      out.push({
        key: QUICKSTART_DIVISION,
        title: divisionLabel(QUICKSTART_DIVISION),
        entries: quick,
      })
    }
    for (const key of divisionOrder) {
      out.push({ key, title: divisionLabel(key), entries: byDivision.get(key)! })
    }
    return out
  }, [visible, division, search, divisionLabel, catalog])

  const openDetail = async (id: string) => {
    setError(null)
    try {
      const d = await fetchAgentLibraryEntry(id)
      setDetail(d)
      // 快速开始人格锁定档位（建议值受支持才采纳）；普通人格默认 claude
      setRuntimeKind(isSupportedKind(d.suggestedKind) ? d.suggestedKind : DEFAULT_AGENT_KIND)
      setRuntimeModel(d.suggestedModel ?? '')
      setProfile('slim')
      window.scrollTo({ top: 0 })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    }
  }

  const handleInstantiate = async () => {
    if (!detail) return
    setSubmitting(true)
    try {
      const { id } = await instantiateAgentFromLibrary(detail.id, {
        profile,
        kind: runtimeKind,
        ...(runtimeModel ? { model: runtimeModel } : {}),
      })
      toast.success(t('已启用「{name}」', { name: detail.name }))
      router.push(`/agents/${id}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleReimport = async () => {
    if (!detail) return
    setSubmitting(true)
    try {
      await reimportAgentFromLibrary(detail.id, { confirm: true, profile })
      toast.success(t('已重新导入「{name}」', { name: detail.name }))
      setDetail(null)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  const handleAddRoot = async () => {
    const dir = rootInput.trim()
    if (!dir) return
    setAddingRoot(true)
    try {
      await addAgentLibraryRoot(dir)
      toast.success(t('已挂载目录：{dir}', { dir }))
      setRootInput('')
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setAddingRoot(false)
    }
  }

  const copyCloneCmd = async () => {
    try {
      await navigator.clipboard.writeText(FULL_LIBRARY_CLONE_CMD)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error(t('复制失败，请手动复制'))
    }
  }

  const previewChars = (p: PersonaProfile): number | null =>
    detail?.previews.find((v) => v.profile === p)?.chars ?? null

  const fmtChars = (n: number | null): string =>
    n === null ? '—' : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)

  const hasAnyEntry = entries.length > 0

  return (
    <div className="agent-plaza">
      {detail ? (
        <div className="alib-confirm">
          <div className="alib-confirm-head">
            <span className="alib-confirm-emoji" aria-hidden="true">
              {detail.emoji ?? '🤖'}
            </span>
            <div>
              <div className="alib-confirm-name">{localizePersona(detail, locale).name}</div>
              <div className="alib-confirm-desc">{localizePersona(detail, locale).description}</div>
            </div>
          </div>
          <dl className="alib-confirm-meta">
            <div>
              <dt>{t('部门')}</dt>
              <dd>{divisionLabel(detail.division)}</dd>
            </div>
            <div>
              <dt>{t('运行时')}</dt>
              <dd className="alib-runtime-dd">
                <select
                  className="alib-runtime-select"
                  value={runtimeKind}
                  onChange={(e) => {
                    const next = isSupportedKind(e.target.value)
                      ? e.target.value
                      : DEFAULT_AGENT_KIND
                    setRuntimeKind(next)
                    // 非 claude 无模型档位概念，清空
                    if (next !== 'claude') setRuntimeModel('')
                  }}
                  aria-label={t('运行时')}
                >
                  {AGENT_KINDS.map((k) => (
                    <option key={k.kind} value={k.kind}>
                      {t(k.label)}
                    </option>
                  ))}
                </select>
                {runtimeKind === 'claude' ? (
                  <select
                    className="alib-runtime-select"
                    value={runtimeModel}
                    onChange={(e) => setRuntimeModel(e.target.value)}
                    aria-label={t('模型档位')}
                  >
                    <option value="">{t('默认模型')}</option>
                    <option value="sonnet">sonnet</option>
                    <option value="opus">opus</option>
                    <option value="haiku">haiku</option>
                  </select>
                ) : null}
              </dd>
            </div>
            {detail.tools && detail.tools.length > 0 && (
              <div>
                <dt>{t('声明工具')}</dt>
                <dd>{detail.tools.join('、')}</dd>
              </div>
            )}
          </dl>
          <div className="alib-profile-fieldset">
            <div className="alib-profile-label">{t('导入档位（systemPrompt 体积）')}</div>
            <div className="alib-profile-options" role="radiogroup" aria-label={t('导入档位')}>
              {PROFILE_LABELS.map(({ key, zh }) => (
                <label
                  key={key}
                  className={`alib-profile-option${profile === key ? ' active' : ''}`}
                >
                  <input
                    type="radio"
                    name="alib-profile"
                    value={key}
                    checked={profile === key}
                    onChange={() => setProfile(key)}
                  />
                  <span className="alib-profile-name">{t(zh)}</span>
                  <span className="alib-profile-chars">{fmtChars(previewChars(key))}</span>
                </label>
              ))}
            </div>
            <div className="alib-profile-hint">
              {t('人格为英文原文；启用后自动附加「跟随用户语言回复」指令。')}
            </div>
          </div>
          <div className="alib-confirm-actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setDetail(null)}
              disabled={submitting}
            >
              {t('返回广场')}
            </button>
            {detail.instantiated ? (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void handleReimport()}
                disabled={submitting}
              >
                {submitting
                  ? t('更新中…')
                  : detail.instantiated.drift === 'locally-modified' ||
                      detail.instantiated.drift === 'diverged'
                    ? t('覆盖本地修改并更新')
                    : t('重新导入')}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void handleInstantiate()}
                disabled={submitting}
              >
                {submitting ? t('启用中…') : t('启用')}
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="alib-toolbar">
            <div className="list-search alib-search">
              <Icon name="search" />
              <input
                type="search"
                placeholder={t('搜索人格名称 / 简介 / 标语…')}
                aria-label={t('搜索人格库')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <span className="alib-count" data-testid="alib-count">
              {loading
                ? t('正在扫描人格库…')
                : t('{n} / {total} 个人格', { n: visible.length, total: entries.length })}
            </span>
          </div>

          {hasAnyEntry && (
            <div className="alib-divisions" role="tablist" aria-label={t('部门筛选')}>
              <button
                type="button"
                role="tab"
                aria-selected={division === 'all'}
                className={`alib-chip${division === 'all' ? ' active' : ''}`}
                onClick={() => setDivision('all')}
              >
                {t('全部')}
              </button>
              {catalog?.divisions
                .filter((d) => divisionCounts.get(d.key))
                .map((d) => (
                  <button
                    key={d.key}
                    type="button"
                    role="tab"
                    aria-selected={division === d.key}
                    className={`alib-chip${division === d.key ? ' active' : ''}`}
                    onClick={() => setDivision(d.key)}
                  >
                    {t(d.label)}
                    <span className="alib-chip-count">{divisionCounts.get(d.key)}</span>
                  </button>
                ))}
            </div>
          )}

          {loading ? (
            <div className="atg-grid">
              {Array.from({ length: 8 }, (_, i) => (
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
              <div>{t('加载人格库失败：{error}', { error })}</div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void load()}
              >
                {t('重试')}
              </button>
            </div>
          ) : !hasAnyEntry ? (
            <div className="alib-empty">
              <div className="alib-empty-title">{t('库是空的 —— 挂载一个人格库目录')}</div>
              <div className="alib-empty-hint">
                {t('在下面直接添加本机路径，或用底部的命令挂载完整 The Agency 库：')}
              </div>
              <div className="alib-empty-form">
                <input
                  type="text"
                  className="input"
                  placeholder="/Users/you/Projects/agency-agents"
                  aria-label={t('库目录路径')}
                  value={rootInput}
                  onChange={(e) => setRootInput(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void handleAddRoot()}
                  disabled={addingRoot || !rootInput.trim()}
                >
                  {addingRoot ? t('挂载中…') : t('挂载')}
                </button>
              </div>
            </div>
          ) : visible.length === 0 ? (
            <div className="atg-empty">{t('没有匹配的人格。')}</div>
          ) : (
            sections.map((section) => (
              <div key={section.key} className="alib-section">
                {section.title ? (
                  <div className="alib-section-title">
                    {t(section.title)}
                    <span className="alib-chip-count">{section.entries.length}</span>
                  </div>
                ) : null}
                <div className="atg-grid">
                  {section.entries.map((entry) => {
                    const d = driftById.get(entry.id)
                    const isBuiltin = entry.source === 'builtin'
                    // 展示文案随界面语言（quickstart 两个人格是中文数据，EN 界面换译文）
                    const shown = localizePersona(entry, locale)
                    return (
                      <div
                        key={entry.id}
                        className="atg-card alib-card"
                        onClick={() => void openDetail(entry.id)}
                      >
                        <div className="atg-card-icon" aria-hidden="true">
                          {entry.emoji ?? '🤖'}
                        </div>
                        <div className="atg-card-body">
                          <div className="atg-card-name">{shown.name}</div>
                          <div className="atg-card-desc">{shown.description}</div>
                          {shown.vibe ? <div className="alib-card-vibe">{shown.vibe}</div> : null}
                        </div>
                        {/* 唯一主操作（启用/更新 = 墨色）；整卡可点开预览确认步。
                                角标优先级：drift 状态 > 内置 > 体积（hover 次要信息）。 */}
                        <div className="alib-card-side">
                          {d ? (
                            <span className={`alib-badge alib-badge-${d.state}`}>
                              {t(DRIFT_BADGES[d.state] ?? d.state)}
                            </span>
                          ) : isBuiltin ? (
                            <span className="alib-badge alib-badge-builtin">{t('内置')}</span>
                          ) : null}
                          <span className="alib-card-size" title={t('人格文件体积')}>
                            {formatBytes(entry.sizeBytes)}
                          </span>
                          <span className="alib-card-preview" aria-hidden="true">
                            {t('预览')}
                          </span>
                          <button
                            type="button"
                            className="btn btn-primary btn-sm"
                            onClick={(e) => {
                              e.stopPropagation()
                              void openDetail(entry.id)
                            }}
                          >
                            {d ? t('重新导入') : t('启用')}
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))
          )}

          {/* 广场脚注：完整库挂载引导 + 当前挂载根（docs/agent-plaza.md D4）。 */}
          {!detail && !loading && !error && catalog && (
            <div className="alib-footer">
              {/* 完整库引导只在本库不满时出现：扫描中 / 已挂满还教人 git clone 是噪音（挑刺客户第 2 轮）。 */}
              {entries.length < FULL_LIBRARY_SIZE && (
                <div className="alib-footer-clone">
                  <span className="alib-footer-label">{t('想要完整库（282+ 人格）？')}</span>
                  <code className="alib-footer-cmd">{FULL_LIBRARY_CLONE_CMD}</code>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void copyCloneCmd()}
                  >
                    <Icon name={copied ? 'check' : 'copy'} style={{ width: 12, height: 12 }} />
                    {copied ? t('已复制') : t('复制命令')}
                  </button>
                </div>
              )}
              {catalog && catalog.roots && catalog.roots.length > 0 && (
                <div className="alib-roots">
                  {t('当前挂载：{dirs}', {
                    dirs: catalog.roots.map((r) => `${r.dir}（${r.source}）`).join('、') || t('无'),
                  })}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
