'use client'

/**
 * FactoryRoster — 左栏上半：已点阵容（紧凑行；AI 点将的理由随行）。
 * 纯渲染：阵容与动作由 useAgentFactory 注入。
 */
import { useMemo } from 'react'
import { Icon } from '@/components/icon'
import { useI18n } from '@/i18n'
import type { SuggestPick } from '@/lib/agent-factory'
import { MAX_ROSTER, type RosterPick } from '@/lib/agent-factory-plan'

export interface FactoryRosterProps {
  picked: RosterPick[]
  /** AI 点将理由（按成员名回挂到阵容行）。 */
  suggestReasons: ReadonlyArray<SuggestPick>
  busy: boolean
  onRemove: (pick: RosterPick) => void
  onClear: () => void
}

export function FactoryRoster({
  picked,
  suggestReasons,
  busy,
  onRemove,
  onClear,
}: FactoryRosterProps): React.ReactElement {
  const { t } = useI18n()

  const reasonByName = useMemo(() => {
    const map = new Map<string, string>()
    suggestReasons.forEach((r) => map.set(r.name, r.reason))
    return map
  }, [suggestReasons])

  return (
    <>
      <div className="af-side-head">
        <h2 className="af-side-title">
          {t('已点阵容')}{' '}
          <span className="af-count">
            {t('{n} / {max}', { n: picked.length, max: MAX_ROSTER })}
          </span>
        </h2>
        {picked.length > 0 ? (
          <button type="button" className="af-basket-clear" disabled={busy} onClick={onClear}>
            {t('清空')}
          </button>
        ) : null}
      </div>

      {picked.length > 0 ? (
        <div className="af-lineup" aria-label={t('已圈选')}>
          {picked.map((p) => {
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
                  onClick={() => onRemove(p)}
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
    </>
  )
}
