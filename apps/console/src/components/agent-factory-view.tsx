'use client'

/**
 * AgentFactoryView — 智能体工厂（docs/agent-factory.md）。
 *
 * 单屏高密度「指挥台」布局（零步进，一切直达）：
 *   顶栏 —— 任务一句话 + AI 点将 + 生成方案，常驻操作位；
 *   左栏 —— 已点阵容（理由随行，紧凑行）+ 名单池（搜索/部门下拉/双源，
 *            密排行，加人即点）；
 *   右栏 —— 协作方案（策略/阶段/并行/验收 + 优化建议 + 反馈修订 + 落库）。
 *
 * 阵容自动记忆（localStorage）；AI 点将（/suggest）/协作方案（/compose）
 * 经 BFF → gateway routes/agent-factory.ts；落库走标准 POST /api/workflows。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Icon } from '@/components/icon'
import { useI18n } from '@/i18n'
import { fetchAgentLibrary, type AgentLibraryCatalog } from '@/lib/agent-library'
import { fetchAgents, type CatalogAgent } from '@/lib/agents-catalog'
import {
  composeAgentTeam,
  suggestRoster,
  type ComposeResponse,
  type SuggestPick,
} from '@/lib/agent-factory'
import '@/styles/agent-factory.css'
// flows.css 提供 .genflow-progress/.genflow-dot/.btn-spinner（生成中进度原语）；
// 均为生成对话框专属类名，无页面级副作用（与 generate-flow-dialog 同借用方式）。
import '@/styles/flows.css'

/** 圈选上限（与网关 MAX_ROSTER 对齐）。 */
const MAX_ROSTER = 12
/** 阵容记忆键（任务 + 已圈选；刷新/重开不丢班子）。 */
const STORAGE_KEY = 'dagents.factory.v1'
/** AI 点将缺省点将数。 */
const SUGGEST_COUNT = 4

/** 示例任务：空态一键填入（比 placeholder 更进一步的引导）。 */
const EXAMPLE_TASKS = [
  '为一款新 SaaS 产品做发布策划：市场调研、文案与发布计划',
  '深度调研一个行业机会，输出一份有证据的研究报告',
  '把一份粗糙的产品想法打磨成可执行的 MVP 方案',
]

/** 圈选篮里的一项（统一人格库条目与已启用 agent 的展示形状）。 */
interface PickItem {
  selKey: string // 'lib:<libraryId>' | 'agt:<agentId>'
  kind: 'library' | 'agents'
  id: string
  name: string
  emoji: string | null
  division: string | null
  desc: string
}

/** 推荐阵容：经典多人格班子（成员按库 id 解析，缺员如实提示）。 */
interface SquadPreset {
  id: string
  label: string
  emoji: string
  members: string[] // library ids
}

const SQUAD_PRESETS: SquadPreset[] = [
  {
    id: 'discovery',
    label: '产品发现组',
    emoji: '🔍',
    members: [
      'product/trend-researcher',
      'design/ux-researcher',
      'engineering/backend-architect',
      'design/brand-guardian',
    ],
  },
  {
    id: 'landing',
    label: '落地页组',
    emoji: '🎯',
    members: [
      'marketing/content-creator',
      'design/ui-designer',
      'engineering/frontend-developer',
      'marketing/growth-hacker',
    ],
  },
  {
    id: 'writing',
    label: '写作质检组',
    emoji: '✍️',
    members: ['marketing/content-creator', 'testing/reality-checker'],
  },
]

interface PersistedState {
  task: string
  picked: PickItem[]
}

function loadPersisted(): PersistedState | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as PersistedState
    if (typeof parsed.task !== 'string' || !Array.isArray(parsed.picked)) return null
    return { task: parsed.task, picked: parsed.picked.slice(0, MAX_ROSTER) }
  } catch {
    return null
  }
}

export function AgentFactoryView(): React.ReactElement {
  const router = useRouter()
  const { t } = useI18n()

  // ── 任务与点将（顶栏）──
  // 阵容记忆不在渲染期读取（SSR 无 window，读了必水合不匹配）——首帧统一
  // 渲染空态与服务端一致，挂载后 useEffect 再恢复；恢复完成前不回写存储，
  // 防止空态把用户已存的班子冲掉。
  const [task, setTask] = useState('')
  const [picked, setPicked] = useState<Map<string, PickItem>>(() => new Map())
  const [restored, setRestored] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const [suggestStep, setSuggestStep] = useState(0)
  const suggestTimer = useRef<number>(0)
  const [suggestReasons, setSuggestReasons] = useState<SuggestPick[]>([])
  const [note, setNote] = useState<string | null>(null)

  // ── 名单池（左栏）──
  const [library, setLibrary] = useState<AgentLibraryCatalog | null>(null)
  const [agentsList, setAgentsList] = useState<CatalogAgent[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [sourceTab, setSourceTab] = useState<'library' | 'agents'>('library')
  const [division, setDivision] = useState<string>('')
  const [search, setSearch] = useState('')

  // ── 协作方案（右栏）──
  const [composing, setComposing] = useState(false)
  const [genStep, setGenStep] = useState(0)
  const genTimer = useRef<number>(0)
  const [result, setResult] = useState<ComposeResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const [feedback, setFeedback] = useState('')
  const [creating, setCreating] = useState(false)

  const SUGGEST_STEPS = [
    t('正在盘点候选名单…'),
    t('正在为任务点将…'),
    t('点将仍在进行，CLI 实跑可能需要几十秒…'),
  ] as const

  const GEN_STEPS = [
    t('正在理解任务与圈选名单…'),
    t('正在设计分工与协作策略…'),
    t('正在编译工作流拓扑…'),
    t('仍在生成，CLI 实跑可能需要 1-3 分钟…'),
  ] as const

  // 阵容记忆恢复：挂载后读 localStorage（服务端无 window，渲染期读必水合不匹配）
  useEffect(() => {
    const saved = loadPersisted()
    if (saved) {
      setTask(saved.task)
      setPicked(new Map(saved.picked.map((p) => [p.selKey, p])))
    }
    setRestored(true)
  }, [])

  // 阵容记忆落盘：任务 + 圈选变化即写（恢复完成前不写，防空态冲掉已存班子）
  useEffect(() => {
    if (!restored) return
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ task, picked: [...picked.values()] } satisfies PersistedState),
      )
    } catch {
      // 私隐模式/存储满：记忆是锦上添花，失败不打扰
    }
  }, [task, picked, restored])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [lib, agts] = await Promise.all([fetchAgentLibrary(), fetchAgents()])
        if (!alive) return
        setLibrary(lib)
        setAgentsList(agts.agents)
        // 记忆里的库成员可能已不在库中（上游改名/删条）——剔除防 compose 404
        const libIds = new Set(lib.entries.map((e) => e.id))
        setPicked((prev) => {
          const next = new Map(prev)
          for (const [key, item] of prev) {
            if (item.kind === 'library' && !libIds.has(item.id)) next.delete(key)
          }
          return next
        })
      } catch (err) {
        if (alive) setLoadError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!suggesting) return
    setSuggestStep(0)
    suggestTimer.current = window.setInterval(() => {
      setSuggestStep((i) => Math.min(i + 1, SUGGEST_STEPS.length - 1))
    }, 2600)
    return () => {
      window.clearInterval(suggestTimer.current)
    }
    // SUGGEST_STEPS 由 t() 派生，语言切换才换引用
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggesting])

  useEffect(() => {
    if (!composing) return
    setGenStep(0)
    genTimer.current = window.setInterval(() => {
      setGenStep((i) => Math.min(i + 1, GEN_STEPS.length - 1))
    }, 2600)
    return () => {
      window.clearInterval(genTimer.current)
    }
    // GEN_STEPS 由 t() 派生，语言切换才换引用
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composing])

  // ── 点将动作 ──

  const setSquad = (items: PickItem[], noteText: string): void => {
    setPicked(new Map(items.slice(0, MAX_ROSTER).map((p) => [p.selKey, p])))
    setNote(noteText)
  }

  const addPicks = (items: PickItem[], noteText: string): void => {
    setPicked((prev) => {
      const next = new Map(prev)
      let added = 0
      for (const item of items) {
        if (next.size >= MAX_ROSTER) break
        if (next.has(item.selKey)) continue
        next.set(item.selKey, item)
        added++
      }
      setNote(added > 0 ? noteText : t('名单已满（{max} 员）', { max: MAX_ROSTER }))
      return next
    })
  }

  const togglePick = (item: PickItem): void => {
    setNote(null)
    setPicked((prev) => {
      const next = new Map(prev)
      if (next.has(item.selKey)) {
        next.delete(item.selKey)
        return next
      }
      if (next.size >= MAX_ROSTER) return prev
      next.set(item.selKey, item)
      return next
    })
  }

  /** AI 点将：任务 → LLM 全库点将（替换当前班子，理由随行）。 */
  const handleSuggest = async (): Promise<void> => {
    if (suggesting || !task.trim()) return
    setSuggesting(true)
    setError(null)
    setNote(null)
    try {
      const res = await suggestRoster({ task: task.trim(), count: SUGGEST_COUNT })
      const items: PickItem[] = res.picks.map((p) => ({
        selKey:
          'libraryId' in p.selection
            ? `lib:${p.selection.libraryId}`
            : `agt:${p.selection.agentId}`,
        kind: 'libraryId' in p.selection ? 'library' : 'agents',
        id: 'libraryId' in p.selection ? p.selection.libraryId : p.selection.agentId,
        name: p.name,
        emoji: p.emoji,
        division: null,
        desc: p.reason,
      }))
      setSquad(items, t('AI 已点 {n} 将——理由见左栏，可直接生成方案', { n: items.length }))
      setSuggestReasons(res.picks)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSuggesting(false)
    }
  }

  /** 随便点将：从全库随机补员（点兵点将的乐趣位，可反复点）。 */
  const handleShuffle = (): void => {
    if (suggesting || !library) return
    const pool = library.entries.map(libEntryToPick)
    const candidates = pool.filter((p) => !picked.has(p.selKey))
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!]
    }
    const n = Math.min(3, candidates.length)
    if (n === 0) {
      setNote(t('全库都已入选，点将名额已满'))
      return
    }
    addPicks(candidates.slice(0, n), t('随便点了 {n} 员（不满意可再点一次）', { n }))
  }

  /** 推荐阵容：按库 id 解析经典班子，缺员如实提示。 */
  const applyPreset = (preset: SquadPreset): void => {
    if (suggesting || !library) return
    const byId = new Map(library.entries.map((e) => [e.id, e]))
    const resolved = preset.members.flatMap((id) => {
      const e = byId.get(id)
      return e ? [libEntryToPick(e)] : []
    })
    const missing = preset.members.length - resolved.length
    setSuggestReasons([])
    setSquad(
      resolved,
      missing > 0
        ? t('已套用「{name}」（{n} 员未在库中，已略过）', { name: preset.label, n: missing })
        : t('已套用「{name}」', { name: preset.label }),
    )
  }

  // ── 名单池派生 ──

  const visibleLibraryEntries = useMemo(() => {
    if (!library) return []
    const q = search.trim().toLowerCase()
    return library.entries.filter(
      (e) =>
        (!division || e.division === division) &&
        (!q || e.name.toLowerCase().includes(q) || e.description.toLowerCase().includes(q)),
    )
  }, [library, division, search])

  const visibleAgents = useMemo(() => {
    const q = search.trim().toLowerCase()
    return agentsList.filter(
      (a) => !q || a.name.toLowerCase().includes(q) || (a.summary ?? '').toLowerCase().includes(q),
    )
  }, [agentsList, search])

  const reasonByName = useMemo(() => {
    const map = new Map<string, string>()
    suggestReasons.forEach((r) => map.set(r.name, r.reason))
    return map
  }, [suggestReasons])

  const memberByKey = useMemo(() => {
    const map = new Map<string, ComposeResponse['members'][number]>()
    result?.members.forEach((m) => map.set(m.key, m))
    return map
  }, [result])

  /** 相邻同 parallelGroup 的并行组规模（渲染「并行 ×N」角标）。 */
  const parallelSizes = useMemo(() => {
    if (!result) return new Map<number, number>()
    const sizes = new Map<number, number>()
    for (const s of result.plan.stages) {
      if (s.parallelGroup != null) sizes.set(s.parallelGroup, (sizes.get(s.parallelGroup) ?? 0) + 1)
    }
    return sizes
  }, [result])

  const busy = suggesting || composing || creating
  const canCompose = !busy && picked.size > 0 && task.trim().length > 0
  const canOptimize = canCompose && feedback.trim().length > 0 && result !== null

  const runCompose = async (mode: 'fresh' | 'optimize'): Promise<void> => {
    if (!canCompose) return
    if (mode === 'optimize' && (!result || !feedback.trim())) return
    setComposing(true)
    setError(null)
    try {
      const selections = [...picked.values()].map((p) =>
        p.kind === 'library' ? { libraryId: p.id } : { agentId: p.id },
      )
      const res = await composeAgentTeam({
        task: task.trim(),
        selections,
        ...(mode === 'optimize' ? { feedback: feedback.trim(), previousPlan: result!.plan } : {}),
      })
      setResult(res)
      setRound((r) => (mode === 'optimize' ? r + 1 : 0))
      if (mode === 'optimize') setFeedback('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setComposing(false)
    }
  }

  const createWorkflow = async (): Promise<void> => {
    if (!result || creating) return
    setCreating(true)
    setError(null)
    try {
      const res = await fetch('/api/workflows', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: result.plan.title.slice(0, 60),
          description: t('智能体工厂 · {n} 名成员协作方案', { n: result.members.length }),
          flowData: result.flowData,
        }),
      })
      const json = (await res.json()) as {
        success: boolean
        data?: { flow: { id: string } }
        error?: string
      }
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error ?? t('创建失败（HTTP {status}）', { status: res.status }))
      }
      router.push(`/workflows/${json.data.flow.id}/canvas`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setCreating(false)
    }
  }

  const divisions = library?.divisions ?? []
  const pickedList = [...picked.values()]

  return (
    <div className="af-page">
      {/* ── 顶栏：标题 + 任务 + 常驻操作（一屏直达，零步进）── */}
      <section className="af-command" aria-label={t('任务与点将')}>
        <div className="af-command-head">
          <div className="af-command-brand">
            <span className="af-hero-icon">
              <Icon name="lab" />
            </span>
            <div>
              <h1 className="af-hero-title">{t('智能体工厂')}</h1>
              <p className="af-hero-sub">
                {t('说清任务点将组班子，方案右侧即出——全程一屏，无需来回翻页')}
              </p>
            </div>
          </div>
          <div className="af-command-quick">
            <button
              type="button"
              className="btn btn-secondary af-btn-sm"
              disabled={busy}
              onClick={handleShuffle}
              title={t('从全库随机补员')}
            >
              🎲 {t('随便点将')}
            </button>
            {SQUAD_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className="af-chip"
                disabled={busy}
                onClick={() => applyPreset(p)}
                title={t('一键套用阵容')}
              >
                {p.emoji} {t(p.label)}
              </button>
            ))}
          </div>
        </div>
        <div className="af-command-row">
          <textarea
            className="textarea af-task"
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder={t('一句话描述任务：目标是什么、要哪些方面的工作（调研 / 文案 / 审查…）')}
            rows={2}
            maxLength={2000}
            disabled={busy}
          />
          <div className="af-command-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={suggesting || !task.trim() || composing || creating}
              title={task.trim() ? t('按任务从全库点一批干将') : t('先写任务再点将')}
              onClick={() => void handleSuggest()}
            >
              {suggesting ? (
                <>
                  <span className="btn-spinner" aria-hidden="true" />
                  {t('点将中…')}
                </>
              ) : (
                <>
                  <Icon name="sparkles" />
                  {t('AI 点将')}
                </>
              )}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canCompose}
              title={
                task.trim() && picked.size > 0
                  ? t('生成协作方案')
                  : task.trim()
                    ? t('先在左侧圈选或点将')
                    : t('先写任务再点将')
              }
              onClick={() => void runCompose('fresh')}
            >
              {composing ? (
                <>
                  <span className="btn-spinner" aria-hidden="true" />
                  {t('设计中…')}
                </>
              ) : (
                t('生成协作方案 · {n} 员', { n: picked.size })
              )}
            </button>
          </div>
        </div>
        {!task ? (
          <div className="af-example-row">
            <span className="af-preset-label">{t('试试这些')}</span>
            {EXAMPLE_TASKS.map((ex) => (
              <button
                key={ex}
                type="button"
                className="af-chip"
                disabled={busy}
                onClick={() => setTask(ex)}
              >
                {ex}
              </button>
            ))}
          </div>
        ) : null}
        {suggesting || composing ? (
          <div className="genflow-progress" role="status" aria-live="polite">
            <span className="genflow-dot" aria-hidden="true" />
            <span>{suggesting ? SUGGEST_STEPS[suggestStep] : GEN_STEPS[genStep]}</span>
          </div>
        ) : null}
        {note ? (
          <div className="af-note af-note-ok" role="status">
            {note}
          </div>
        ) : null}
        {error ? (
          <div className="af-error" role="alert">
            {error}
          </div>
        ) : null}
      </section>

      {loadError ? (
        <div className="af-error" role="alert">
          {loadError}
        </div>
      ) : null}

      {/* ── 双栏：左 阵容+名单池 · 右 方案（同屏并列）── */}
      <div className="af-cols">
        {/* 左：阵容与名单池 */}
        <section className="af-card af-side" aria-label={t('圈选智能体')}>
          <div className="af-side-head">
            <h2 className="af-side-title">
              {t('已点阵容')}{' '}
              <span className="af-count">
                {t('{n} / {max}', { n: picked.size, max: MAX_ROSTER })}
              </span>
            </h2>
            {picked.size > 0 ? (
              <button
                type="button"
                className="af-basket-clear"
                disabled={busy}
                onClick={() => {
                  setPicked(new Map())
                  setSuggestReasons([])
                  setNote(null)
                }}
              >
                {t('清空')}
              </button>
            ) : null}
          </div>

          {pickedList.length > 0 ? (
            <div className="af-lineup" aria-label={t('已圈选')}>
              {pickedList.map((p) => {
                const reason = reasonByName.get(p.name)
                return (
                  <div key={p.selKey} className="af-lineup-row">
                    <span className="af-lineup-emoji">{p.emoji ?? '🤖'}</span>
                    <span className="af-lineup-body">
                      <span className="af-lineup-name">{p.name}</span>
                      {reason ? <span className="af-lineup-reason">{reason}</span> : null}
                    </span>
                    <button
                      type="button"
                      className="af-basket-x"
                      aria-label={t('移除 {name}', { name: p.name })}
                      onClick={() => togglePick(p)}
                      disabled={busy}
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="af-basket-empty">{t('AI 点将、套用阵容，或点击下方名单圈选')}</div>
          )}

          <div className="af-side-head af-pool-head">
            <h2 className="af-side-title">{t('名单池')}</h2>
            <div className="af-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={sourceTab === 'library'}
                className={`af-tab${sourceTab === 'library' ? ' active' : ''}`}
                onClick={() => setSourceTab('library')}
              >
                {t('人格库')}
                {library ? <span className="af-tab-count">{library.entries.length}</span> : null}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sourceTab === 'agents'}
                className={`af-tab${sourceTab === 'agents' ? ' active' : ''}`}
                onClick={() => setSourceTab('agents')}
              >
                {t('已启用')}
                <span className="af-tab-count">{agentsList.length}</span>
              </button>
            </div>
          </div>
          <div className="af-pool-filters">
            <input
              className="input af-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('搜索名称或简介…')}
              disabled={busy}
            />
            {sourceTab === 'library' && divisions.length > 0 ? (
              <select
                className="input af-division-select"
                value={division}
                onChange={(e) => setDivision(e.target.value)}
                disabled={busy}
                aria-label={t('按部门过滤')}
              >
                <option value="">{t('全部部门')}</option>
                {divisions.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.label}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="af-pool">
            {sourceTab === 'library'
              ? visibleLibraryEntries.map((e) => {
                  const item = libEntryToPick(e)
                  const on = picked.has(item.selKey)
                  return (
                    <button
                      key={e.id}
                      type="button"
                      className={`af-pick${on ? ' on' : ''}`}
                      aria-pressed={on}
                      onClick={() => togglePick(item)}
                      disabled={busy}
                      title={e.description}
                    >
                      <span className="af-pick-check" aria-hidden="true">
                        {on ? <Icon name="check" /> : <Icon name="plus" />}
                      </span>
                      <span className="af-pick-emoji">{e.emoji ?? '🤖'}</span>
                      <span className="af-pick-body">
                        <span className="af-pick-name">{e.name}</span>
                        <span className="af-pick-desc">{e.description}</span>
                      </span>
                    </button>
                  )
                })
              : visibleAgents.map((a) => {
                  const item = agentToPick(a)
                  const on = picked.has(item.selKey)
                  return (
                    <button
                      key={a.id}
                      type="button"
                      className={`af-pick${on ? ' on' : ''}`}
                      aria-pressed={on}
                      onClick={() => togglePick(item)}
                      disabled={busy}
                    >
                      <span className="af-pick-check" aria-hidden="true">
                        {on ? <Icon name="check" /> : <Icon name="plus" />}
                      </span>
                      <span className="af-pick-emoji">🤖</span>
                      <span className="af-pick-body">
                        <span className="af-pick-name">{a.name}</span>
                        <span className="af-pick-desc">{a.summary ?? a.kind}</span>
                      </span>
                    </button>
                  )
                })}
            {sourceTab === 'library' && library && visibleLibraryEntries.length === 0 ? (
              <div className="af-pool-empty">{t('没有匹配的人格，换个关键词或部门试试')}</div>
            ) : null}
            {sourceTab === 'agents' && visibleAgents.length === 0 && !loadError ? (
              <div className="af-pool-empty">{t('暂无已启用的 agent，先从人格库圈选')}</div>
            ) : null}
            {!library && !loadError ? (
              <div className="af-pool-empty">{t('正在加载名单…')}</div>
            ) : null}
          </div>
        </section>

        {/* 右：协作方案（与阵容同屏，生成即见） */}
        <section className="af-card af-plan" aria-label={t('协作方案')}>
          {result ? (
            <>
              <div className="af-card-head">
                <h2 className="af-side-title">{t('协作方案')}</h2>
                <span className="af-plan-meta">
                  {round > 0 ? t('第 {n} 轮优化', { n: round }) : t('初版')}
                  {' · '}
                  {t('{n} 名成员 · {m} 个阶段', {
                    n: result.members.length,
                    m: result.plan.stages.length,
                  })}
                </span>
              </div>

              <h3 className="af-plan-title">{result.plan.title}</h3>
              <p className="af-plan-strategy">{result.plan.strategy}</p>

              {result.unusedAgents.length > 0 ? (
                <div className="af-note af-note-warn" role="status">
                  {t('方案未用到：{names}（可优化时点名安排，或从圈选中移除）', {
                    names: result.unusedAgents.map((u) => u.name).join('、'),
                  })}
                </div>
              ) : null}

              {result.warnings.length > 0 ? (
                <div className="af-note af-note-info" role="status">
                  {result.warnings.map((w, i) => (
                    <div key={i}>{w.message}</div>
                  ))}
                </div>
              ) : null}

              <ol className="af-stages">
                {result.plan.stages.map((s, i) => {
                  const m = memberByKey.get(s.agentKey)
                  const pSize =
                    s.parallelGroup != null ? (parallelSizes.get(s.parallelGroup) ?? 1) : 1
                  return (
                    <li key={`${s.agentKey}-${i}`} className="af-stage">
                      <span className="af-stage-idx">{i + 1}</span>
                      <div className="af-stage-body">
                        <div className="af-stage-head">
                          <span className="af-stage-label">{s.label}</span>
                          <span className="af-stage-member">
                            <span className="af-basket-emoji">{m?.emoji ?? '🤖'}</span>
                            {m?.name ?? s.agentKey}
                            {m && !m.enabledBefore ? (
                              <span className="af-stage-new">{t('新启用')}</span>
                            ) : null}
                          </span>
                          {pSize > 1 ? (
                            <span className="af-stage-parallel">
                              {t('并行 ×{n}', { n: pSize })}
                            </span>
                          ) : null}
                        </div>
                        <div className="af-stage-role">{s.role}</div>
                        <div className="af-stage-task">{s.task}</div>
                      </div>
                    </li>
                  )
                })}
                {result.plan.reviewGate ? (
                  <li className="af-stage af-stage-gate">
                    <span className="af-stage-idx">
                      <Icon name="user" />
                    </span>
                    <div className="af-stage-body">
                      <div className="af-stage-head">
                        <span className="af-stage-label">{t('人工验收')}</span>
                      </div>
                      <div className="af-stage-role">{result.plan.reviewGate.question}</div>
                    </div>
                  </li>
                ) : null}
              </ol>

              {/* 优化建议：点击直接填入反馈框 */}
              {result.plan.optimizations.length > 0 ? (
                <div className="af-opts">
                  <div className="af-opts-label">{t('系统优化建议（点击采纳）')}</div>
                  <div className="af-opts-list">
                    {result.plan.optimizations.map((o, i) => (
                      <button
                        key={i}
                        type="button"
                        className="af-opt-chip"
                        onClick={() => setFeedback(o)}
                        disabled={busy}
                        title={t('填入优化反馈')}
                      >
                        <Icon name="sparkles" />
                        {o}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* 反馈修订（不断优化） */}
              <div className="af-feedback">
                <textarea
                  className="textarea af-feedback-input"
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  placeholder={t('优化意见，例如：让「Writer」也参与最后复审；前两步可以并行…')}
                  rows={2}
                  maxLength={1000}
                  disabled={busy}
                />
                <div className="af-feedback-row">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={!canOptimize}
                    onClick={() => void runCompose('optimize')}
                  >
                    {composing ? t('优化中…') : t('按反馈优化方案')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => void createWorkflow()}
                  >
                    {creating ? (
                      <>
                        <span className="btn-spinner" aria-hidden="true" />
                        {t('创建中…')}
                      </>
                    ) : (
                      t('创建专属工作流')
                    )}
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="af-plan-empty">
              <Icon name="sparkles" />
              <p>
                {t(
                  '点将后点「生成协作方案」，方案在这里即时呈现——分工、并行与验收一屏可见，可反复优化',
                )}
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}

// ── 名单项 → 圈选篮的映射 ─────────────────────────────────────────────────

type LibraryEntry = AgentLibraryCatalog['entries'][number]

function libEntryToPick(e: LibraryEntry): PickItem {
  return {
    selKey: `lib:${e.id}`,
    kind: 'library',
    id: e.id,
    name: e.name,
    emoji: e.emoji,
    division: e.division,
    desc: e.description,
  }
}

function agentToPick(a: CatalogAgent): PickItem {
  return {
    selKey: `agt:${a.id}`,
    kind: 'agents',
    id: a.id,
    name: a.name,
    emoji: null,
    division: null,
    desc: a.summary ?? '',
  }
}
