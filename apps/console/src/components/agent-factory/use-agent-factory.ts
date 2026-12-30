'use client'

/**
 * useAgentFactory — 智能体工厂的状态 + 动作（视图 agent-factory/*.tsx 只做渲染）。
 *
 * 三组领域状态：
 *   任务与点将 —— 任务一句话、阵容（Roster）、点将提示与理由；
 *   名单池数据 —— 人格库目录 + 已启用 agent（挂载加载一次；阵容记忆里的
 *                 失效人格成员在此剔除）；
 *   协作方案 —— compose 结果、优化轮次、反馈、落库。
 *
 * 阵容自动记忆（localStorage 键 dagents.factory.v1）：不在渲染期读取（SSR 无
 * window，读了必水合不匹配）—— 首帧统一渲染空态与服务端一致，挂载后
 * useEffect 再恢复；恢复完成前不回写存储，防止空态把用户已存的班子冲掉。
 *
 * 分工：纯规则（去重 / 封顶 / 随机取样 / 推荐阵容解析 / 记忆校验）在
 * lib/agent-factory-plan.ts，网络在 lib/agent-factory.ts，这里只做编排与文案。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useI18n } from '@/i18n'
import {
  composeAgentTeam,
  suggestRoster,
  type ComposeResponse,
  type SuggestPick,
} from '@/lib/agent-factory'
import {
  MAX_ROSTER,
  SUGGEST_COUNT,
  addRosterPicks,
  drawRandomPicks,
  libraryEntryToPick,
  loadPersistedState,
  pruneStalePicks,
  resolvePreset,
  rosterSelections,
  savePersistedState,
  suggestPicksToRoster,
  toggleRosterPick,
  toRoster,
  type Roster,
  type RosterPick,
  type SquadPreset,
} from '@/lib/agent-factory-plan'
import { fetchAgentLibrary, type AgentLibraryCatalog } from '@/lib/agent-library'
import { fetchAgents, type CatalogAgent } from '@/lib/agents-catalog'

/** 生成协作方案：首版 / 带反馈的优化轮。 */
export type ComposeMode = 'fresh' | 'optimize'

export function useAgentFactory() {
  const router = useRouter()
  const { t } = useI18n()

  // ── 任务与点将 ──
  const [task, setTask] = useState('')
  const [picked, setPicked] = useState<Roster>(() => new Map())
  const [restored, setRestored] = useState(false)
  const [suggesting, setSuggesting] = useState(false)
  const [suggestReasons, setSuggestReasons] = useState<SuggestPick[]>([])
  const [note, setNote] = useState<string | null>(null)

  // ── 名单池数据 ──
  const [library, setLibrary] = useState<AgentLibraryCatalog | null>(null)
  const [agentsList, setAgentsList] = useState<CatalogAgent[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)

  // ── 协作方案 ──
  const [composing, setComposing] = useState(false)
  const [result, setResult] = useState<ComposeResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [round, setRound] = useState(0)
  const [feedback, setFeedback] = useState('')
  const [creating, setCreating] = useState(false)

  // 阵容记忆恢复：挂载后读 localStorage（服务端无 window，渲染期读必水合不匹配）
  useEffect(() => {
    const saved = loadPersistedState()
    if (saved) {
      setTask(saved.task)
      setPicked(toRoster(saved.picked))
    }
    setRestored(true)
  }, [])

  // 阵容记忆落盘：任务 + 圈选变化即写（恢复完成前不写，防空态冲掉已存班子）
  useEffect(() => {
    if (!restored) return
    savePersistedState({ task, picked: [...picked.values()] })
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
        setPicked((prev) => pruneStalePicks(prev, new Set(lib.entries.map((e) => e.id))))
      } catch (err) {
        if (alive) setLoadError(err instanceof Error ? err.message : String(err))
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  // ── 阵容动作 ──

  /** 整队替换（AI 点将 / 套用阵容）：去重封顶，提示随行。 */
  const setSquad = useCallback((items: ReadonlyArray<RosterPick>, noteText: string): void => {
    setPicked(toRoster(items))
    setNote(noteText)
  }, [])

  const togglePick = useCallback((item: RosterPick): void => {
    setNote(null)
    setPicked((prev) => toggleRosterPick(prev, item))
  }, [])

  const clearRoster = useCallback((): void => {
    setPicked(new Map())
    setSuggestReasons([])
    setNote(null)
  }, [])

  /** AI 点将：任务 → LLM 全库点将（替换当前班子，理由随行）。 */
  const handleSuggest = useCallback(async (): Promise<void> => {
    if (suggesting || !task.trim()) return
    setSuggesting(true)
    setError(null)
    setNote(null)
    try {
      const res = await suggestRoster({ task: task.trim(), count: SUGGEST_COUNT })
      const items = suggestPicksToRoster(res.picks)
      setSquad(items, t('AI 已点 {n} 将——理由见左栏，可直接生成方案', { n: items.length }))
      setSuggestReasons(res.picks)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSuggesting(false)
    }
  }, [suggesting, task, setSquad, t])

  /** 随便点将：从全库随机补员（点兵点将的乐趣位，可反复点）。 */
  const handleShuffle = useCallback((): void => {
    if (suggesting || !library) return
    const drawn = drawRandomPicks(
      library.entries.map((entry) => libraryEntryToPick(entry)),
      picked,
    )
    if (drawn.length === 0) {
      setNote(t('全库都已入选，点将名额已满'))
      return
    }
    const { roster, added } = addRosterPicks(picked, drawn)
    setPicked(roster)
    setNote(
      added > 0
        ? t('随便点了 {n} 员（不满意可再点一次）', { n: added })
        : t('名单已满（{max} 员）', { max: MAX_ROSTER }),
    )
  }, [suggesting, library, picked, t])

  /** 名单池还没加载完就点了预设：暂存，加载完自动套用（2026-12-31 产品经理走查第 2 轮 P3-3：
   *  此前 `!library` 直接 return，第一次进工厂立刻点的那一下被无声丢掉——chip 高亮了、阵容还是 0/12）。 */
  const pendingPresetRef = useRef<SquadPreset | null>(null)
  /** 推荐阵容：按库 id 解析经典班子，缺员如实提示。 */
  const applyPreset = useCallback(
    (preset: SquadPreset): void => {
      if (suggesting) return
      if (!library) {
        pendingPresetRef.current = preset
        setNote(t('名单还在加载，加载完会自动套用「{name}」', { name: preset.label }))
        return
      }
      const { picks, missing } = resolvePreset(preset, library.entries)
      setSuggestReasons([])
      setSquad(
        picks,
        missing > 0
          ? t('已套用「{name}」（{n} 员未在库中，已略过）', { name: preset.label, n: missing })
          : t('已套用「{name}」', { name: preset.label }),
      )
    },
    [suggesting, library, setSquad, t],
  )

  useEffect(() => {
    if (!library) return
    const pending = pendingPresetRef.current
    if (!pending) return
    pendingPresetRef.current = null
    applyPreset(pending)
  }, [library, applyPreset])

  // ── 协作方案 ──

  const busy = suggesting || composing || creating
  const canCompose = !busy && picked.size > 0 && task.trim().length > 0
  const canOptimize = canCompose && feedback.trim().length > 0 && result !== null

  const runCompose = useCallback(
    async (mode: ComposeMode): Promise<void> => {
      if (!canCompose) return
      if (mode === 'optimize' && (!result || !feedback.trim())) return
      setComposing(true)
      setError(null)
      try {
        const res = await composeAgentTeam({
          task: task.trim(),
          selections: rosterSelections(picked),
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
    },
    [canCompose, result, feedback, task, picked],
  )

  /** 落库：方案编译出的 FlowData 走标准 POST /workflows，成功直达画布
   *  （?created=1 —— 与模板画廊实例化落地同一首跑引导语义）。 */
  const createWorkflow = useCallback(async (): Promise<void> => {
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
      router.push(`/workflows/${json.data.flow.id}/canvas?created=1`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setCreating(false)
    }
  }, [result, creating, router, t])

  return {
    // 任务与点将
    task,
    setTask,
    picked,
    pickedList: [...picked.values()],
    /** AI 点将理由（阵容行按成员名回挂）。 */
    suggestReasons,
    note,
    suggesting,
    togglePick,
    clearRoster,
    handleSuggest,
    handleShuffle,
    applyPreset,
    // 名单池数据
    library,
    agentsList,
    loadError,
    // 协作方案
    composing,
    result,
    round,
    feedback,
    setFeedback,
    creating,
    error,
    runCompose,
    createWorkflow,
    // 派生闸门
    busy,
    canCompose,
    canOptimize,
  }
}

export type AgentFactoryApi = ReturnType<typeof useAgentFactory>
