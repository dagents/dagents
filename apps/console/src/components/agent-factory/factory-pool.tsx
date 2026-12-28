'use client'

/**
 * FactoryPool — 左栏下半：名单池（人格库 ∪ 已启用 agent 双源，搜索 / 部门
 * 下拉，密排行，加人即点）。筛选（来源 tab / 部门 / 搜索）是本面板私有的
 * UI 态；圈选结果与动作由 useAgentFactory 注入。纯渲染。
 */
import { useMemo, useState } from 'react'
import { Icon } from '@/components/icon'
import { useI18n } from '@/i18n'
import type { CatalogAgent } from '@/lib/agents-catalog'
import type { AgentLibraryCatalog } from '@/lib/agent-library'
import {
  agentToPick,
  libraryEntryToPick,
  type Roster,
  type RosterPick,
  type RosterSource,
} from '@/lib/agent-factory-plan'
import { localizePersona } from '@/lib/builtin-persona-i18n'

export interface FactoryPoolProps {
  library: AgentLibraryCatalog | null
  agents: CatalogAgent[]
  loadError: string | null
  /** 当前阵容（决定每一行的选中态）。 */
  picked: Roster
  busy: boolean
  onTogglePick: (pick: RosterPick) => void
}

export function FactoryPool({
  library,
  agents,
  loadError,
  picked,
  busy,
  onTogglePick,
}: FactoryPoolProps): React.ReactElement {
  const { t, locale } = useI18n()
  const [sourceTab, setSourceTab] = useState<RosterSource>('library')
  const [division, setDivision] = useState('')
  const [search, setSearch] = useState('')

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
    return agents.filter(
      (a) => !q || a.name.toLowerCase().includes(q) || a.summary.toLowerCase().includes(q),
    )
  }, [agents, search])

  const divisions = library?.divisions ?? []

  return (
    <>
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
            <span className="af-tab-count">{agents.length}</span>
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
                {t(d.label)}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <div className="af-pool">
        {sourceTab === 'library'
          ? visibleLibraryEntries.map((e) => (
              <PickRow
                key={e.id}
                item={libraryEntryToPick(e)}
                picked={picked}
                disabled={busy}
                // 展示文案随界面语言；pick.name 仍是原名（协作方案按名匹配）
                displayName={localizePersona(e, locale).name}
                title={localizePersona(e, locale).description}
                emoji={e.emoji ?? '🤖'}
                desc={localizePersona(e, locale).description}
                onToggle={onTogglePick}
              />
            ))
          : visibleAgents.map((a) => (
              <PickRow
                key={a.id}
                item={agentToPick(a)}
                picked={picked}
                disabled={busy}
                emoji="🤖"
                desc={a.summary || a.rawKind}
                onToggle={onTogglePick}
              />
            ))}
        {sourceTab === 'library' && library && visibleLibraryEntries.length === 0 ? (
          <div className="af-pool-empty">{t('没有匹配的人格，换个关键词或部门试试')}</div>
        ) : null}
        {sourceTab === 'agents' && visibleAgents.length === 0 && !loadError ? (
          <div className="af-pool-empty">{t('暂无已启用的 agent，先从人格库圈选')}</div>
        ) : null}
        {!library && !loadError ? <div className="af-pool-empty">{t('正在加载名单…')}</div> : null}
      </div>
    </>
  )
}

interface PickRowProps {
  item: RosterPick
  picked: Roster
  disabled: boolean
  emoji: string
  desc: string
  /** 悬停全文（人格条目的简介）；已启用 agent 行不带。 */
  title?: string
  /** 展示名（随界面语言译过的）；缺省用 item.name。 */
  displayName?: string
  onToggle: (pick: RosterPick) => void
}

/** 名单池一行：勾选框 + 头像 + 名字/简介；在阵容中即高亮。 */
function PickRow({
  item,
  picked,
  disabled,
  emoji,
  desc,
  title,
  displayName,
  onToggle,
}: PickRowProps): React.ReactElement {
  const on = picked.has(item.selKey)
  return (
    <button
      type="button"
      className={`af-pick${on ? ' on' : ''}`}
      aria-pressed={on}
      onClick={() => onToggle(item)}
      disabled={disabled}
      title={title}
    >
      <span className="af-pick-check" aria-hidden="true">
        {on ? <Icon name="check" /> : <Icon name="plus" />}
      </span>
      <span className="af-pick-emoji">{emoji}</span>
      <span className="af-pick-body">
        <span className="af-pick-name">{displayName ?? item.name}</span>
        <span className="af-pick-desc">{desc}</span>
      </span>
    </button>
  )
}
