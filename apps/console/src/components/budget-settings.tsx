'use client'

/**
 * BudgetSettings —— 设置 → 用量与成本 里的「花费上限」卡（2026-12-26 产品走查）。
 *
 * 无人值守的触发源（定时 / Webhook）会在没人看着的时候一遍遍起跑，流程本身
 * 没有总额上限。这张卡是整道刹车唯一的使用面：今日 / 本月已花各一条进度、
 * 超限时的横幅（说清何时恢复、在途不受影响）、两个上限输入框与保存。
 *
 * 数据只来自 gateway `GET/PUT /api/v1/budget`（lib/budget.ts）。口径原样
 * 转述给用户：只拦新的起跑、在途照常；按网关本地日历；未计价的用量不计入。
 * 进度条用 SVG 的 width 属性而不是内联 style——行内样式棘轮只降不升。
 */

import { useCallback, useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { useToast } from '@/components/toast'
import { useI18n } from '@/i18n'
import { formatUsd, formatUsdPrecise } from '@/lib/usage-summary'
import {
  type BudgetStatus,
  type BudgetWindow,
  type ExceededWindow,
  budgetPct,
  fetchBudget,
  formatLimit,
  formatSpend,
  limitInputValue,
  parseLimitInput,
  resetsAtMessage,
  saveBudgetLimits,
} from '@/lib/budget'
import './budget-settings.css'

const WINDOW_LABEL: Record<BudgetWindow, string> = { day: '今日', month: '本月' }

export function BudgetSettings(): React.ReactElement {
  const { t } = useI18n()
  const toast = useToast()
  const [status, setStatus] = useState<BudgetStatus | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dailyText, setDailyText] = useState('')
  const [monthlyText, setMonthlyText] = useState('')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null)
    try {
      const next = await fetchBudget()
      setStatus(next)
      setDailyText(limitInputValue(next.limits.dailyUsd))
      setMonthlyText(limitInputValue(next.limits.monthlyUsd))
      setDirty(false)
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const edit = (which: 'daily' | 'monthly', value: string): void => {
    setFormError(null)
    setDirty(true)
    if (which === 'daily') setDailyText(value)
    else setMonthlyText(value)
  }

  const save = async (): Promise<void> => {
    const daily = parseLimitInput(dailyText)
    const monthly = parseLimitInput(monthlyText)
    if (daily === 'invalid' || monthly === 'invalid') {
      setFormError(t('上限须是不小于 0 的美元金额'))
      return
    }
    setFormError(null)
    setSaving(true)
    try {
      const { status: next } = await saveBudgetLimits({ dailyUsd: daily, monthlyUsd: monthly })
      setStatus(next)
      setDirty(false)
      toast.success(next.exceeded ? t('花费上限已保存，但当前仍在超限状态') : t('花费上限已保存'))
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  const exceeded = status?.exceeded ?? null

  return (
    <section
      className="budget-settings"
      aria-label={t('花费上限')}
      data-testid="budget-settings"
      data-state={exceeded ? 'exceeded' : 'ok'}
    >
      {exceeded ? <BudgetBanner exceeded={exceeded} /> : null}

      <div className="budget-head">
        <div className="card-title">{t('花费上限')}</div>
        <div className="budget-desc">
          {t(
            '给整个网关设一道总额闸：日历日 / 日历月各设一个美元上限，花到了就不再起新的运行——没人看着的时候也不会刷爆。',
          )}
        </div>
      </div>

      {loadError ? (
        <div className="budget-inline-error" role="alert">
          <span>{t('读取失败：{error}', { error: loadError })}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}>
            {t('重试')}
          </button>
        </div>
      ) : !status ? (
        <div className="budget-loading muted">{t('加载中…')}</div>
      ) : (
        <div className="budget-windows">
          <BudgetWindowRow
            window="day"
            label={t('今日已花')}
            limit={status.limits.dailyUsd}
            spent={status.todayUsd}
            resetsAt={status.resetsAt.day}
          />
          <BudgetWindowRow
            window="month"
            label={t('本月已花')}
            limit={status.limits.monthlyUsd}
            spent={status.monthUsd}
            resetsAt={status.resetsAt.month}
          />
        </div>
      )}

      <div className="budget-form" data-testid="budget-form">
        <div className="field">
          <label htmlFor="budget-daily">{t('每日上限（美元）')}</label>
          <input
            id="budget-daily"
            className="input"
            type="number"
            min={0}
            step="0.01"
            inputMode="decimal"
            value={dailyText}
            placeholder={t('不限')}
            onChange={(e) => edit('daily', e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="budget-monthly">{t('每月上限（美元）')}</label>
          <input
            id="budget-monthly"
            className="input"
            type="number"
            min={0}
            step="0.01"
            inputMode="decimal"
            value={monthlyText}
            placeholder={t('不限')}
            onChange={(e) => edit('monthly', e.target.value)}
          />
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm budget-save"
          onClick={() => void save()}
          disabled={!dirty || saving}
          data-testid="budget-save"
        >
          {saving ? t('保存中…') : t('保存')}
        </button>
      </div>
      {formError ? (
        <div className="budget-inline-error" role="alert">
          {formError}
        </div>
      ) : null}

      <ul className="budget-notes">
        <li>{t('留空 = 不限；填 0 = 一律不起新的付费运行。')}</li>
        <li>{t('只拦新的起跑（含续跑与应答）；在途的运行照常跑完、照常计费。试运行不受限。')}</li>
        <li>{t('按网关本地日历计，到点自动恢复。')}</li>
        {status && status.unpricedEvents > 0 ? (
          <li>
            {t('本月有 {n} 条未计价的用量未计入，实际花费可能更高。', { n: status.unpricedEvents })}
          </li>
        ) : null}
      </ul>
    </section>
  )
}

/** 超限横幅：哪个窗口、花了多少、何时恢复、在途不受影响。 */
function BudgetBanner({ exceeded }: { exceeded: ExceededWindow }): React.ReactElement {
  const { t } = useI18n()
  const when = resetsAtMessage(exceeded.resetsAt)
  return (
    <div className="budget-banner" role="alert" data-testid="budget-banner">
      <Icon name="alertTriangle" className="ic-16" aria-hidden="true" />
      <div>
        <div className="budget-banner-title">
          {t('{window}花费上限已到：已花 {spent}，上限 {limit}', {
            window: t(WINDOW_LABEL[exceeded.window]),
            spent: formatUsd(exceeded.spentUsd),
            limit: formatUsd(exceeded.limitUsd),
          })}
        </div>
        <div className="budget-banner-body">
          {t('{when}。新的运行暂停起跑（含定时、Webhook、续跑与应答），在途的运行不受影响。', {
            when: t(when.key, when.params),
          })}
        </div>
      </div>
    </div>
  )
}

/** 一个窗口的读数：已花 / 上限、进度条（SVG）、恢复时刻。 */
function BudgetWindowRow(props: {
  window: BudgetWindow
  label: string
  limit: number | null
  spent: number
  resetsAt: string
}): React.ReactElement {
  const { t } = useI18n()
  const pct = budgetPct(props.limit, props.spent)
  const over = props.limit != null && props.spent >= props.limit
  // 没设上限时窗口终点只是「重新计数」；设了才是「恢复」
  const when = resetsAtMessage(
    props.resetsAt,
    new Date(),
    props.limit == null ? 'recount' : 'resume',
  )
  return (
    <div
      className={`budget-window${over ? ' is-over' : ''}`}
      data-testid={`budget-window-${props.window}`}
      data-over={over ? 'true' : 'false'}
    >
      <div className="budget-window-head">
        <span className="budget-window-label">{props.label}</span>
        <span className="budget-window-nums mono">
          <span className="budget-window-spent">{formatSpend(props.spent)}</span>
          <span className="budget-window-limit">
            / {props.limit == null ? t('不限') : formatLimit(props.limit)}
          </span>
        </span>
      </div>
      <svg
        className="budget-track"
        viewBox="0 0 100 6"
        preserveAspectRatio="none"
        aria-hidden="true"
        focusable="false"
      >
        <rect className="budget-track-bg" x="0" y="0" width="100" height="6" rx="3" />
        {pct != null ? (
          <rect
            className={`budget-track-fill${over ? ' is-over' : ''}`}
            x="0"
            y="0"
            width={Math.max(pct, 1)}
            height="6"
            rx="3"
          />
        ) : null}
      </svg>
      <div className="budget-window-when muted">{t(when.key, when.params)}</div>
    </div>
  )
}

export default BudgetSettings
