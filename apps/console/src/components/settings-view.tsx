/**
 * Settings page tabbed UI — a sticky left sub-nav (tabs grouped 通用 / 密钥 /
 * 治理) switches the visible `<section>`.
 *
 * Every tab here is live-wired: 外观与语言 / 项目目录（2026-11：目录的
 * 添加·改名·删除从已退役的 Chat 会话树回迁到这里，DirectoriesTab）/
 * LLM Provider（CRUD via `/api/llm-providers/*`）/ CLI 运行时 / 用量与成本 /
 * 通知 / 审计日志。「规划中」是唯一的非功能页 —— 诚实列出延后的领域。
 *
 * 设计占位 tab（默认模型 / 预算配额 / 账户与团队 / 危险区）与其假数据
 * 2026-11-30 起全部撤下（方案 F 的收尾）：占位假数据是开源产品的负资产，
 * 真功能落地再回来开 tab。本文件只渲染接了线的东西。
 *
 * Tab buttons use role="tab" so the fidelity test can `getByRole('tab')`;
 * `aria-selected` is the active affordance.
 */

'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { PageShell } from '@/components/page-shell'
import { Icon } from '@/components/icon'
import { SecretStorageNotice } from '@/components/secret-storage-notice'
import { useToast } from '@/components/toast'
import { NotificationSettings } from '@/components/notification-settings'
import { AuditLog } from '@/components/audit-log'
import { UsageTab } from '@/components/usage-tab'
import { DirectoriesTab } from '@/components/directories-tab'
import { ThemeSettingControl } from '@/components/theme-toggle'
import { LocaleSettingControl } from '@/components/locale-toggle'
import { useRouter } from 'next/navigation'
import { AGENT_KINDS } from '@/lib/agents-catalog'
import { peekTemplateResume } from '@/lib/template-resume'
import type { DeploymentKind } from '@/lib/deployment'
import { cliInstallHint } from '@/lib/cli-install-hints'
import { useModelReadinessReport } from '@/lib/use-model-readiness'
import {
  createLlmProvider,
  deleteLlmProvider,
  listLlmProviders,
  testLlmProvider,
  updateLlmProvider,
} from '@/lib/llm-providers-client'
import {
  llmProviderStatusText,
  type LlmProvider,
  type LlmProviderFormInput,
  type LlmProviderStatus,
} from '@/lib/llm-providers'
import { useI18n } from '@/i18n'
import '@/styles/settings.css'

/** The settings tabs, grouped as the sub-nav renders them. */
type TabId = 'appearance' | 'directories' | 'keys' | 'runtimes' | 'usage' | 'notify' | 'audit' | 'planned'

type TabGroupKey = '通用' | '密钥' | '治理'

interface TabDef {
  id: TabId
  /** Visible label on the tab button AND section heading (long form). */
  label: string
  /**
   * Short form for the tab button's aria-label. The fidelity test keys tabs
   * by this short name (LLM Provider); the visible button text carries the
   * longer label, so aria-label carries the short form. Defaults to `label`
   * when the short and long forms are identical.
   */
  a11y?: string
  /** Sub-nav group label; omitted for the trailing ungrouped 「规划中」 tab. */
  group?: TabGroupKey
}

/**
 * Single source of truth for the settings tabs. Both the sub-nav grouping
 * (TAB_GROUPS) and the per-tab accessible name (TAB_A11Y) derive from this
 * array, so the long visible label and the short aria-label can never drift
 * apart — adding or renaming a tab only touches this list.
 */
const TABS: readonly TabDef[] = [
  { id: 'appearance', label: '外观与语言', a11y: '外观与语言', group: '通用' },
  { id: 'directories', label: '项目目录', group: '通用' },
  { id: 'keys', label: 'LLM Provider 管理', a11y: 'LLM Provider', group: '密钥' },
  { id: 'runtimes', label: 'CLI 运行时', a11y: 'CLI 运行时', group: '密钥' },
  { id: 'usage', label: '用量与成本', a11y: '用量与成本', group: '治理' },
  { id: 'notify', label: '通知', group: '治理' },
  { id: 'audit', label: '审计日志', a11y: '审计日志', group: '治理' },
  { id: 'planned', label: '规划中' },
] as const

type TabRef = { id: TabId; label: string }

interface TabGroup {
  label: TabGroupKey
  tabs: TabRef[]
}

/** Grouped tabs in sub-nav order; a group with no tabs is not rendered. */
const TAB_GROUPS: TabGroup[] = (['通用', '密钥', '治理'] as const)
  .map((g) => ({
    label: g,
    tabs: TABS.filter((t) => t.group === g).map((t) => ({ id: t.id, label: t.label })),
  }))
  .filter((g) => g.tabs.length > 0)

/** Tabs rendered after the groups, without a group heading. */
const UNGROUPED_TABS: TabRef[] = TABS.filter((t) => !t.group).map((t) => ({ id: t.id, label: t.label }))

const TAB_A11Y: Record<TabId, string> = TABS.reduce(
  (acc, t) => {
    acc[t.id] = t.a11y ?? t.label
    return acc
  },
  {} as Record<TabId, string>,
)

/** Canonical long-form label per tab — used by section aria-label and heading. */
const TAB_LABEL: Record<TabId, string> = TABS.reduce(
  (acc, t) => {
    acc[t.id] = t.label
    return acc
  },
  {} as Record<TabId, string>,
)

const PROVIDER_TYPES = ['openai', 'anthropic', 'google', 'azure', 'deepseek', 'moonshot', 'qwen', 'ollama', 'custom'] as const

const EMPTY_FORM: LlmProviderFormInput = {
  name: '',
  providerType: 'openai',
  baseUrl: '',
  apiKey: '',
  defaultModel: '',
  models: [],
  status: 'active',
  remark: '',
}

export function SettingsView({
  initialTab,
}: {
  /** URL 上的 ?tab=（settings/page.tsx 读）；不在清单里 / 缺省 → 'keys'。 */
  initialTab?: string
} = {}): React.ReactElement {
  const { t } = useI18n()
  const [tab, setTab] = useState<TabId>(() =>
    TABS.some((it) => it.id === initialTab) ? (initialTab as TabId) : 'keys',
  )

  // 手机上 tab 行横向滚动：切 tab（含 ?tab= 深链）时把选中的那个滚进视野——从运行失败的
  // 「去设置」深链进「CLI 运行时」时，选中的 tab 多半在视口外，用户不知道自己落在哪一页
  // （2026-12-31 产品经理走查第 2 轮 P3-2）。
  useEffect(() => {
    const el = document.getElementById(tab)
    if (!el) return
    const nav = el.closest('.settings-nav')
    if (!nav || nav.scrollWidth <= nav.clientWidth) return
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [tab])

  return (
    <PageShell>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label={t('设置分组')} role="tablist">
          {TAB_GROUPS.map((g) => (
            <div key={g.label}>
              <div className="settings-grp">{t(g.label)}</div>
              {g.tabs.map((it) => (
                <SettingsTabButton
                  key={it.id}
                  id={it.id}
                  label={it.label}
                  active={tab === it.id}
                  onSelect={setTab}
                />
              ))}
            </div>
          ))}
          {UNGROUPED_TABS.length > 0 ? (
            <div className="settings-nav-tail">
              {UNGROUPED_TABS.map((it) => (
                <SettingsTabButton
                  key={it.id}
                  id={it.id}
                  label={it.label}
                  active={tab === it.id}
                  onSelect={setTab}
                />
              ))}
            </div>
          ) : null}
        </nav>

        <div>
          {tab === 'appearance' && <AppearanceTab />}
          {tab === 'directories' && <DirectoriesTab />}
          {tab === 'keys' && <LlmProvidersTab onGoRuntimes={() => setTab('runtimes')} />}
          {tab === 'runtimes' && <RuntimesTab onGoProviders={() => setTab('keys')} />}
          {tab === 'usage' && <UsageTab label={TAB_LABEL.usage} />}
          {tab === 'notify' && <NotifyTab />}
          {tab === 'audit' && <AuditLog />}
          {tab === 'planned' && <PlannedTab />}
        </div>
      </div>
    </PageShell>
  )
}

function SettingsTabButton(props: {
  id: TabId
  label: string
  active: boolean
  onSelect: (id: TabId) => void
}): React.ReactElement {
  const { t } = useI18n()
  return (
    <button
      type="button"
      role="tab"
      id={props.id}
      className="settings-tab"
      aria-selected={props.active}
      aria-label={t(TAB_A11Y[props.id])}
      onClick={() => props.onSelect(props.id)}
    >
      {t(props.label)}
    </button>
  )
}

// ─── 外观与语言 tab（2026-09-06：明暗/语言切换从侧栏底部移入设置）─────

function AppearanceTab(): React.ReactElement {
  const { t } = useI18n()
  return (
    <section className="settings-section active" aria-label={t(TAB_LABEL.appearance)}>
      <div className="card-title mb-4 card-title-lg">{t(TAB_LABEL.appearance)}</div>

      <div className="card">
        <div className="card-head">
          <div className="card-title">{t('主题')}</div>
        </div>
        <div className="toggle-row">
          <div className="info">
            <div className="t">{t('界面主题')}</div>
            <div className="d">{t('浅色 / 深色 / 跟随系统；全站即时生效并跨刷新保留')}</div>
          </div>
          <ThemeSettingControl />
        </div>
      </div>

      <div className="card mt-4">
        <div className="card-head">
          <div className="card-title">{t('语言')}</div>
        </div>
        <div className="toggle-row">
          <div className="info">
            <div className="t">{t('界面语言')}</div>
            <div className="d">{t('切换全站文案语言，即时生效（未翻译词条回退中文）')}</div>
          </div>
          <LocaleSettingControl />
        </div>
      </div>
    </section>
  )
}

// ─── LLM Provider tab ───────────────────────────────────────────────

function LlmProvidersTab({ onGoRuntimes }: { onGoRuntimes: () => void }): React.ReactElement {
  const { t } = useI18n()
  const toast = useToast()
  const router = useRouter()
  // 空态措辞看「现在能不能跑模型」（2026-12-31 产品经理走查第 3 轮 P2-2）：CLI 与
  // Provider 皆无时，「不配置也能跑」是错的——照它做的人会跳过配置、之后每次运行都失败
  const readiness = useModelReadinessReport()
  const [providers, setProviders] = useState<LlmProvider[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<LlmProviderStatus | null>(null)

  const [editing, setEditing] = useState<{ id: string | null; form: LlmProviderFormInput } | null>(null)
  const [pendingDelete, setPendingDelete] = useState<LlmProvider | null>(null)
  const [busy, setBusy] = useState(false)
  const [testingId, setTestingId] = useState<string | null>(null)
  /** ST02：测试连接 inline 结果（✓/✗ + 语义色文字），按 provider 记住最近一次 */
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; msg: string }>>({})

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const list = await listLlmProviders()
      setProviders(list.providers)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return providers.filter((p) => {
      if (statusFilter && p.status !== statusFilter) return false
      if (q && !(
        p.name.toLowerCase().includes(q) ||
        p.providerType.toLowerCase().includes(q) ||
        p.baseUrl.toLowerCase().includes(q) ||
        p.defaultModel.toLowerCase().includes(q)
      )) return false
      return true
    })
  }, [providers, query, statusFilter])

  function openCreate(): void {
    setEditing({ id: null, form: { ...EMPTY_FORM } })
  }

  function openEdit(p: LlmProvider): void {
    setEditing({
      id: p.id,
      form: {
        name: p.name,
        providerType: p.providerType,
        baseUrl: p.baseUrl,
        apiKey: '',
        defaultModel: p.defaultModel,
        models: p.models ?? [],
        status: p.status,
        remark: p.remark ?? '',
      },
    })
  }

  async function save(): Promise<void> {
    if (!editing) return
    const name = editing.form.name.trim()
    const baseUrl = editing.form.baseUrl.trim()
    const defaultModel = editing.form.defaultModel.trim()
    if (!name || !baseUrl || !defaultModel) {
      // Button-disabled bypass (e.g. Enter in a form field) must not be silent.
      toast.error(t('请完整填写名称、Base URL 与默认模型'))
      return
    }
    setBusy(true)
    try {
      const form: LlmProviderFormInput = {
        ...editing.form,
        name,
        baseUrl,
        defaultModel,
      }
      // 从模板确认框点「去设置」过来配的（lib/template-resume 记着那张模板）：保存成功
      // 的 toast 带「继续创建」——一步回到确认框（2026-12-31 产品经理走查第 3 轮 P3-8）
      const resume = peekTemplateResume()
      const resumeAction = resume
        ? { action: { label: t('继续创建'), onClick: () => router.push('/') } }
        : undefined
      if (editing.id === null) {
        await createLlmProvider(form)
        toast.success(t('Provider「{name}」已创建', { name }), resumeAction)
      } else {
        const updatePayload: Partial<LlmProviderFormInput> = { ...form }
        if (!form.apiKey) {
          delete updatePayload.apiKey
        }
        await updateLlmProvider(editing.id, updatePayload)
        toast.success(t('Provider「{name}」已更新', { name }), resumeAction)
      }
      setEditing(null)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function toggleStatus(p: LlmProvider): Promise<void> {
    const nextStatus: LlmProviderStatus = p.status === 'active' ? 'disabled' : 'active'
    setBusy(true)
    try {
      await updateLlmProvider(p.id, { status: nextStatus })
      await load()
      toast.success(t(nextStatus === 'disabled' ? 'Provider「{name}」已禁用' : 'Provider「{name}」已启用', { name: p.name }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function testConnection(p: LlmProvider): Promise<void> {
    setTestingId(p.id)
    try {
      const result = await testLlmProvider(p.id)
      // inline 结果而非 toast —— 结果要能留在行内被反复查看（PX-ST02）
      setTestResults((prev) => ({
        ...prev,
        [p.id]: { ok: true, msg: t('连接成功 · {n} 个模型', { n: result.models.length }) },
      }))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setTestResults((prev) => ({ ...prev, [p.id]: { ok: false, msg } }))
    } finally {
      setTestingId(null)
    }
  }

  async function confirmDelete(): Promise<void> {
    if (!pendingDelete) return
    setBusy(true)
    try {
      await deleteLlmProvider(pendingDelete.id)
      toast.success(t('Provider「{name}」已删除', { name: pendingDelete.name }))
      setPendingDelete(null)
      await load()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-section active" aria-label={t(TAB_LABEL.keys)}>
      <div className="row-between mb-4">
        <div>
          <div className="card-title card-title-lg">{t(TAB_LABEL.keys)}</div>
          <div className="muted mt-2 settings-sub">
            {t('管理 LLM 服务商配置，支持多 Provider 接入与统一鉴权')}
          </div>
        </div>
      </div>

      <div className="tokens-toolbar">
        <div className="list-search">
          <Icon name="search" />
          <input
            type="search"
            placeholder={t('搜索 Provider 名称、类型、Base URL、默认模型…')}
            aria-label={t('搜索 Provider')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        {(['active', 'disabled'] as const).map((s) => (
          <button
            key={s}
            type="button"
            className="filter-chip"
            aria-pressed={statusFilter === s}
            onClick={() => setStatusFilter((prev) => (prev === s ? null : s))}
          >
            {t(llmProviderStatusText(s))}
          </button>
        ))}
        <span className="tk-count">
          {t('{n} / {total} 个 Provider', { n: filtered.length, total: providers.length })}
        </span>
        <div className="grow" />
        {/* 墨紫契约：主按钮 = 墨色（btn-primary），紫不上面板按钮底 */}
        <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>
          <Icon name="plus" className="ic-14" />
          {t('+ 新建 Provider')}
        </button>
      </div>

      {/* 存储事实：没配 ENCRYPTION_KEY 时 key 只是可逆编码存库——在贴 key 的地方说（挑刺客户第 4 轮） */}
      <SecretStorageNotice />

      <div className="table-wrap">
        <table className="data settings-table settings-providers">
          <thead>
            <tr>
              <th className="col-name">{t('名称')}</th>
              <th className="col-type">{t('类型')}</th>
              <th className="col-url">Base URL</th>
              <th className="col-model">{t('默认模型')}</th>
              <th className="col-status">{t('状态')}</th>
              <th className="col-actions">{t('操作')}</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={6} className="tc muted settings-empty">
                  {t('加载中…')}
                </td>
              </tr>
            ) : error ? (
              <tr>
                <td colSpan={6} className="tc settings-empty-danger">
                  {t('加载失败：{error}', { error })}
                  <div className="mt-2">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}>
                      {t('重试')}
                    </button>
                  </div>
                </td>
              </tr>
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={6} className="tc muted settings-empty">
                  {query || statusFilter ? (
                    t('没有匹配的 Provider。')
                  ) : readiness.state === 'missing' ? (
                    <>
                      {readiness.deployment === 'docker'
                        ? t('还没有 Provider，容器里也没有 CLI 运行时——先配一个 LLM Provider 才能跑。点击「+ 新建 Provider」开始配置。')
                        : t('还没有 Provider，本机也没有可用的 CLI 运行时——先配一个 LLM Provider（或装好 CLI）才能跑。点击「+ 新建 Provider」开始配置。')}
                      {readiness.deployment === 'native' ? (
                        <div className="mt-2">
                          <button type="button" className="btn btn-ghost btn-sm" onClick={onGoRuntimes}>
                            {t('查看 CLI 运行时')}
                          </button>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    t('还没有 Provider。不配置也能跑：工作流节点默认走本机 CLI（较慢、消耗订阅额度）。配置 HTTP Provider 可加速并统一计费。点击「+ 新建 Provider」开始配置。')
                  )}
                </td>
              </tr>
            ) : (
              filtered.map((p) => (
                <tr key={p.id}>
                  <td>
                    <div className="tk-name">
                      <div className="nm">{p.name}</div>
                      <div className="meta">
                        <span className="tk-key mono">{p.apiKey}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className="tk-group">{p.providerType}</span>
                  </td>
                  <td>
                    <span className="mono settings-mono-url">{p.baseUrl}</span>
                  </td>
                  <td>
                    <span className="mono t-xs">{p.defaultModel}</span>
                  </td>
                  <td>
                    <span className={`status ${p.status === 'active' ? 'running' : 'idle'}`}>
                      <span className="dot" />
                      {t(llmProviderStatusText(p.status))}
                    </span>
                  </td>
                  <td>
                    <div className="tk-actions">
                      <button
                        type="button"
                        className="mini-btn"
                        aria-label={t(p.status === 'active' ? '禁用' : '启用')}
                        title={t(p.status === 'active' ? '禁用' : '启用')}
                        disabled={busy}
                        onClick={() => void toggleStatus(p)}
                      >
                        <Icon name={p.status === 'active' ? 'pause' : 'play'} className="ic-12" />
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        aria-label={t('测试连接')}
                        title={t('测试连接')}
                        disabled={busy || testingId === p.id}
                        onClick={() => void testConnection(p)}
                      >
                        <Icon
                          name={testingId === p.id ? 'loader' : 'refresh'}
                          className={testingId === p.id ? 'icon-spin ic-12' : 'ic-12'}
                        />
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        aria-label={t('编辑')}
                        title={t('编辑')}
                        disabled={busy}
                        onClick={() => openEdit(p)}
                      >
                        <Icon name="pencil" className="ic-12" />
                      </button>
                      <button
                        type="button"
                        className="mini-btn danger"
                        aria-label={t('删除')}
                        title={t('删除')}
                        disabled={busy}
                        onClick={() => setPendingDelete(p)}
                      >
                        <Icon name="close" className="ic-12" />
                      </button>
                    </div>
                    {/* ST02：测试连接 inline 结果 —— 测试中 spinner，终态 ✓/✗ + 语义色文字 */}
                    {testingId === p.id ? (
                      <div className="tk-test-result">
                        <Icon name="loader" className="icon-spin ic-12" />
                        <span className="msg">{t('测试中…')}</span>
                      </div>
                    ) : testResults[p.id] ? (
                      <div
                        className={`tk-test-result ${testResults[p.id].ok ? 'ok' : 'err'}`}
                        title={testResults[p.id].msg}
                      >
                        <Icon
                          name={testResults[p.id].ok ? 'check' : 'close'}
                          className="ic-12"
                        />
                        <span className="msg">{testResults[p.id].msg}</span>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <p className="muted mt-3 settings-note">
        {t('Provider 配置由网关统一管理，API Key 以掩码形式显示，原文不返回前端。所有 LLM 调用经网关统一鉴权与路由。')}
      </p>

      {editing ? (
        <LlmProviderModal
          form={editing.form}
          isEdit={editing.id !== null}
          busy={busy}
          onChange={(form) => setEditing({ id: editing.id, form })}
          onCancel={() => setEditing(null)}
          onSave={() => void save()}
        />
      ) : null}

      {pendingDelete ? (
        <DeleteModal
          provider={pendingDelete}
          busy={busy}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}
    </section>
  )
}

// ─── CLI 运行时 tab ──────────────────────────────────────────────────
//
// A reference table of the CLI agent kinds the platform can run (claude /
// openclaw — the shared AGENT_KINDS catalogue), with their default binary,
// wire protocol, and a one-line description. The gateway's
// GET /api/v1/cli-runtimes scans PATH in real-time and reports which
// binaries are installed, so the status column reflects reality.

/** Protocol → short Chinese label for the runtimes table. */
const PROTOCOL_LABEL: Record<string, string> = {
  'stream-json': 'stream-json',
  'plain-text': 'plain-text',
}

interface RuntimeDetection {
  kind: string
  binary: string
  available: boolean
  path: string | null
}

function RuntimesTab({ onGoProviders }: { onGoProviders: () => void }): React.ReactElement {
  const { t } = useI18n()
  // 「复制安装命令」的回执（按 kind 记 2 秒）
  const [copiedKind, setCopiedKind] = useState<string | null>(null)
  const copyCommand = useCallback(async (kind: string, command: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(command)
      setCopiedKind(kind)
      window.setTimeout(() => setCopiedKind((cur) => (cur === kind ? null : cur)), 2000)
    } catch {
      // 剪贴板不可用（非安全上下文等）—— 命令仍可手动选中复制
    }
  }, [])
  const [detections, setDetections] = useState<Record<string, RuntimeDetection>>({})
  const [loading, setLoading] = useState(true)
  // Detection failure must not render as「未安装」.
  const [detectError, setDetectError] = useState<string | null>(null)
  // 网关跑在容器里时检测的是容器内的 PATH（不是用户电脑上的）——表头下
  // 多一段说明，并指向 Docker 下装 CLI 的做法（2026-12-26 产品走查）
  const [deployment, setDeployment] = useState<DeploymentKind>('native')

  const loadDetections = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const resp = await fetch('/api/cli-runtimes')
      const json = await resp.json()
      if (json.success) {
        const map: Record<string, RuntimeDetection> = {}
        for (const r of json.data.runtimes as RuntimeDetection[]) {
          map[r.kind] = r
        }
        setDetections(map)
        setDeployment(json.data.deployment === 'docker' ? 'docker' : 'native')
        setDetectError(null)
      } else {
        setDetectError(`HTTP ${resp.status}`)
      }
    } catch (err) {
      setDetectError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadDetections()
  }, [loadDetections])

  // Detection rows arrive keyed by kind (at most one per catalogue kind);
  // count only kinds the table actually lists, so a gateway that still
  // reports a removed kind cannot inflate the installed tally.
  const installedCount = AGENT_KINDS.filter((r) => detections[r.kind]?.available).length

  return (
    <section className="settings-section active" aria-label={t(TAB_LABEL.runtimes)}>
      <div className="row-between mb-4">
        <div>
          <div className="card-title card-title-lg">{t(TAB_LABEL.runtimes)}</div>
          <div className="muted mt-2 settings-sub">
            {t('平台支持的全部 CLI agent 运行时。Gateway 自动检测本机 ')}
            <code className="mono">PATH</code>
            {t('，已安装的可直接在工作流的 Agent 节点里使用。')}
          </div>
        </div>
        <div className="row-between settings-row-gap">
          {!loading && (
            <span className={`status settings-runtime-count ${installedCount > 0 ? 'running' : 'idle'}`}>
              <span className="dot" />
              {t('{n} 个已安装', { n: installedCount })}
            </span>
          )}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={loading}
            onClick={() => void loadDetections()}
          >
            <Icon name={loading ? 'loader' : 'refresh'} className="ic-12" />
            {t('重新检测')}
          </button>
        </div>
      </div>

      {detectError ? (
        <div className="agents-error settings-error-row" role="alert">
          <span>{t('CLI 检测失败：{error} — 表内「未安装」状态不可信', { error: detectError })}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadDetections()}>
            {t('重试')}
          </button>
        </div>
      ) : null}
      {deployment === 'docker' ? (
        <div className="settings-docker-note" role="note">
          <Icon name="info" className="ic-14" />
          <span>
            {t(
              'Dagents 正运行在 Docker 容器里：这里检测的是容器内的 PATH，不是你电脑上装了什么。镜像缺省不带 CLI，用 Provider 模式不需要它；要用 CLI 模式，在 docker-compose.yml 里打开 DAGENTS_CLI_INSTALL 并挂载登录目录——步骤见 README 的 Docker 一节。',
            )}
          </span>
        </div>
      ) : null}
      <div className="table-wrap">
        <table className="data settings-table settings-runtimes">
          <thead>
          <tr>
            <th className="col-name">{t('名称')}</th>
            <th className="col-binary">{t('二进制')}</th>
            <th className="col-proto">{t('协议')}</th>
            <th className="col-status">{t('状态')}</th>
            <th>{t('说明')}</th>
          </tr>
          </thead>
          <tbody>
            {AGENT_KINDS.map((r) => {
              const det = detections[r.kind]
              const available = det?.available ?? false
              return (
                <tr key={r.kind}>
                  <td>
                    <div className="tk-name">
                      <div className="nm">{t(r.label)}</div>
                      <div className="meta">
                        <span className="mono t-2xs">{r.kind}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className="mono t-xs">{r.binary}</span>
                    {det?.path && (
                      <div className="meta mono settings-cell-note">
                        {det.path}
                      </div>
                    )}
                  </td>
                  <td>
                    <span className="tk-group">{PROTOCOL_LABEL[r.protocol] ?? r.protocol}</span>
                  </td>
                  <td>
                    {loading ? (
                      <span className="status idle">
                        <span className="dot" />
                        {t('检测中…')}
                      </span>
                    ) : available ? (
                      <span className="status running">
                        <span className="dot" />
                        {t('已安装')}
                      </span>
                    ) : (
                      <span className="status idle">
                        <span className="dot" />
                        {t('未安装')}
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="muted t-xs">{t(r.hint)}</span>
                    {/* 未安装的就地安装入口（2026-12-31 产品经理走查第 3 轮 P3-5）：可复制的
                        命令 + 官方指南——此前只有一句「参考官方文档」，得离开产品自己搜。
                        容器里检测的是容器 PATH，装法在 compose 里（见上方说明），不出这行 */}
                    {!loading && !available && deployment === 'native' && cliInstallHint(r.kind) ? (
                      <div className="settings-install" data-testid={`cli-install-${r.kind}`}>
                        <code className="mono t-xs">{cliInstallHint(r.kind)!.command}</code>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => void copyCommand(r.kind, cliInstallHint(r.kind)!.command)}
                        >
                          {copiedKind === r.kind ? t('已复制') : t('复制')}
                        </button>
                        <a
                          href={cliInstallHint(r.kind)!.docsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          {t('安装指南')} ↗
                        </a>
                      </div>
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="muted mt-3 settings-note">
        {t(
          '状态由 Gateway 实时检测（在 PATH 上查找二进制）。已安装的 CLI 即可在工作流的 Agent / LLM 节点里直接使用；未安装的按行内命令装，装完点「重新检测」。',
        )}
      </p>
      {deployment === 'native' ? (
        <p className="muted mt-2 settings-note">
          {t('不想装 CLI？配一个 HTTP 模型服务同样能跑：')}{' '}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onGoProviders}>
            {t('去配 LLM Provider')}
          </button>
        </p>
      ) : null}
    </section>
  )
}

/** Eye glyph for the API-key show/hide toggle (icon.tsx has no eye; kept
 *  local to avoid growing the shared icon set for one consumer). */
const EYE_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>'

function LlmProviderModal(props: {
  form: LlmProviderFormInput
  isEdit: boolean
  busy: boolean
  onChange: (form: LlmProviderFormInput) => void
  onCancel: () => void
  onSave: () => void
}): React.ReactElement {
  const { t } = useI18n()
  const { form, isEdit, busy, onChange, onCancel, onSave } = props
  const [touched, setTouched] = useState(false)
  /** ST02：密钥掩码显隐 —— 按钮绝对定位在输入框右缘内 8px，错误信息出现不位移 */
  const [showKey, setShowKey] = useState(false)
  const nameInvalid = form.name.trim().length === 0
  const baseUrlInvalid = form.baseUrl.trim().length === 0
  const defaultModelInvalid = form.defaultModel.trim().length === 0
  const apiKeyRequired = !isEdit && !form.apiKey

  function set<K extends keyof LlmProviderFormInput>(key: K, value: LlmProviderFormInput[K]): void {
    onChange({ ...form, [key]: value })
  }

  return createPortal(
    <div className="modal-backdrop open" onClick={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="lp-title">
        <div className="modal-head">
          <div className="title" id="lp-title">{isEdit ? t('编辑 Provider') : t('新建 Provider')}</div>
          <button type="button" className="icon-btn" aria-label={t('关闭')} onClick={onCancel}>
            <Icon name="close" className="ic-14" />
          </button>
        </div>
        <div className="modal-body">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              setTouched(true)
              if (!nameInvalid && !baseUrlInvalid && !defaultModelInvalid && !apiKeyRequired) onSave()
            }}
          >
            <div className="modal-grid">
              <div className={`field full ${touched && nameInvalid ? 'invalid' : ''}`}>
                <label htmlFor="f-name">{t('名称 *')}</label>
                <input
                  id="f-name"
                  className="input"
                  required
                  maxLength={60}
                  placeholder={t('如：OpenAI 官方')}
                  value={form.name}
                  onChange={(e) => set('name', e.target.value)}
                  onBlur={() => setTouched(true)}
                  aria-invalid={touched && nameInvalid}
                />
                <span className="field-error">{t('名称不能为空。')}</span>
              </div>
              <div className="field">
                <label htmlFor="f-provider-type">{t('Provider 类型')}</label>
                <select
                  id="f-provider-type"
                  className="select"
                  value={form.providerType ?? 'openai'}
                  onChange={(e) => set('providerType', e.target.value)}
                >
                  {PROVIDER_TYPES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
              <div className={`field ${touched && baseUrlInvalid ? 'invalid' : ''}`}>
                <label htmlFor="f-base-url">{t('Base URL *')}</label>
                <input
                  id="f-base-url"
                  className="input"
                  required
                  placeholder="https://api.openai.com/v1"
                  value={form.baseUrl}
                  onChange={(e) => set('baseUrl', e.target.value)}
                  onBlur={() => setTouched(true)}
                  aria-invalid={touched && baseUrlInvalid}
                />
                <span className="field-error">{t('Base URL 不能为空。')}</span>
              </div>
              <div className={`field full api-key-field ${touched && apiKeyRequired ? 'invalid' : ''}`}>
                <label htmlFor="f-api-key">
                  API Key {isEdit ? <span className="hint">{t('（留空表示不修改）')}</span> : t(' *')}
                </label>
                <div className="api-key-input">
                  <input
                    id="f-api-key"
                    className="input"
                    type={showKey ? 'text' : 'password'}
                    placeholder={isEdit ? t('••••••••（留空不修改）') : 'sk-...'}
                    value={form.apiKey ?? ''}
                    onChange={(e) => set('apiKey', e.target.value)}
                    onBlur={() => setTouched(true)}
                    aria-invalid={touched && apiKeyRequired}
                  />
                  <button
                    type="button"
                    className="api-key-toggle"
                    aria-label={showKey ? t('隐藏密钥') : t('显示密钥')}
                    aria-pressed={showKey}
                    onClick={() => setShowKey((v) => !v)}
                  >
                    <span dangerouslySetInnerHTML={{ __html: EYE_SVG }} />
                    {showKey ? t('隐藏') : t('显示')}
                  </button>
                </div>
                {/* 与其他字段一致：错误 span 常驻 DOM，由 .invalid 控制显隐 ——
                    错误出现/消失零位移（PX-ST02） */}
                <span className="field-error">{t('API Key 不能为空。')}</span>
              </div>
              <div className={`field ${touched && defaultModelInvalid ? 'invalid' : ''}`}>
                <label htmlFor="f-default-model">{t('默认模型 *')}</label>
                <input
                  id="f-default-model"
                  className="input"
                  required
                  placeholder="gpt-4o-mini"
                  value={form.defaultModel}
                  onChange={(e) => set('defaultModel', e.target.value)}
                  onBlur={() => setTouched(true)}
                  aria-invalid={touched && defaultModelInvalid}
                />
                <span className="field-error">{t('默认模型不能为空。')}</span>
              </div>
              {/* 状态用「已启用 / 已禁用」，与行内动作的「启用 / 禁用」分开词条 ——
                  同一个中文词做两种词性，英文没法一词两译。 */}
              <div className="field">
                <label htmlFor="f-status">{t('状态')}</label>
                <select
                  id="f-status"
                  className="select"
                  value={form.status ?? 'active'}
                  onChange={(e) => set('status', e.target.value as LlmProviderStatus)}
                >
                  <option value="active">{t('已启用')}</option>
                  <option value="disabled">{t('已禁用')}</option>
                </select>
              </div>
              <div className="field full">
                <label htmlFor="f-models">{t('模型列表')}</label>
                <textarea
                  id="f-models"
                  className="textarea"
                  rows={2}
                  placeholder={t('可选，逗号分隔，如：gpt-4o, gpt-4o-mini, claude-3-opus')}
                  value={Array.isArray(form.models) ? form.models.join(', ') : ''}
                  onChange={(e) => {
                    const models = e.target.value
                      .split(',')
                      .map((m) => m.trim())
                      .filter((m) => m.length > 0)
                    set('models', models)
                  }}
                />
                <span className="hint">{t('留空则使用测试连接返回的模型列表')}</span>
              </div>
              <div className="field full">
                <label htmlFor="f-remark">{t('备注')}</label>
                <textarea
                  id="f-remark"
                  className="textarea"
                  maxLength={200}
                  rows={2}
                  placeholder={t('可选，便于团队识别用途')}
                  value={form.remark ?? ''}
                  onChange={(e) => set('remark', e.target.value)}
                />
              </div>
            </div>
          </form>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} disabled={busy}>
            {t('取消')}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={onSave}
            disabled={busy || nameInvalid || baseUrlInvalid || defaultModelInvalid || apiKeyRequired}
          >
            {busy ? t('保存中…') : t('保存')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function DeleteModal(props: {
  provider: LlmProvider
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}): React.ReactElement {
  const { t } = useI18n()
  const { provider, busy, onCancel, onConfirm } = props
  return createPortal(
    <div className="modal-backdrop open" onClick={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="modal settings-del-modal" role="alertdialog" aria-modal="true" aria-labelledby="del-title">
        <div className="modal-head">
          <div className="title" id="del-title">{t('删除 Provider')}</div>
        </div>
        <div className="modal-body">
          <p className="settings-del-body">
            {t('即将删除 Provider「{name}」。', { name: provider.name })}
          </p>
          <p className="muted mt-3 settings-note">
            {t('删除后该 Provider 配置立即失效，关联的调用会失败。此操作不可撤销。')}
          </p>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} disabled={busy}>
            {t('取消')}
          </button>
          <button type="button" className="btn btn-danger btn-sm" onClick={onConfirm} disabled={busy}>
            {busy ? t('删除中…') : t('确认删除')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** 通知 — 桌面通知与提示音（已接线：localStorage + Web Audio + Notifications API）。
 *  设计稿里的「通知事件 / 通知渠道」多渠道列表没有后端，2026-11-30 随占位
 *  tab 一并撤下 —— 不渲染没接线的开关。 */
function NotifyTab(): React.ReactElement {
  const { t } = useI18n()
  return (
    <section className="settings-section active" aria-label={t(TAB_LABEL.notify)}>
      <div className="card-title mb-4 card-title-lg">{t(TAB_LABEL.notify)}</div>
      <NotificationSettings />
    </section>
  )
}

/** 规划中 — 诚实列出延后的领域（产品方案 F：占位假数据是开源产品的负资产；
 *  等真功能落地再回来开 tab —— 默认模型 / 账户与团队 / 危险区三个设计稿
 *  tab 的收拢处。预算配额 2026-12-26 落地为「用量与成本」里的花费上限
 *  （components/budget-settings.tsx），从这里移除）。 */
const PLANNED_AREAS = [
  '账户与团队（多用户协作）',
  '危险区（暂停全部 / 数据清理）',
] as const

function PlannedTab(): React.ReactElement {
  const { t } = useI18n()
  return (
    <section className="settings-section active" aria-label={t('规划中')}>
      <div className="card-title mb-4 card-title-lg">{t('规划中')}</div>
      <div className="card">
        <p className="muted settings-planned-p">
          {t('以下能力在产品规划中，尚未实现 —— 当前版本是单机单人模式。')}
        </p>
        <ul className="settings-planned-list">
          {PLANNED_AREAS.map((a) => (
            <li key={a}>{t(a)}</li>
          ))}
        </ul>
      </div>
    </section>
  )
}

export default SettingsView
