'use client'

/**
 * Create Agent dialog (multica-inspired).
 *
 * Modal form for registering a new agent. Collects name / kind / summary /
 * visibility, then POSTs /api/agents (→ gateway POST /api/v1/agents). On
 * success the parent navigates to the new agent's detail page and the dialog
 * closes.
 *
 * The gateway POST only truly requires `name` + `kind`. There is no login
 * (本机模式), so `ownerId` defaults to `'local'`; `workspaceId` is omitted —
 * the gateway assigns the Default workspace (…0001) automatically.
 *
 * 2026-11：kind 只剩 claude / openclaw（平台能在本机经 CLI 运行的两类）。
 * 「执行位置」（绑定 daemon）与「可执行路径」输入随 daemon 派遣模型移除 ——
 * 可执行路径在运行时从未被使用，CLI 二进制由网关按 kind 从 PATH 解析；
 * 这里只把它作为只读信息展示，不再让人填写。
 *
 * multica's full AgentCreationStudio (mode chooser → templates → AI builder)
 * is intentionally out of scope for the initial version — this is the simpler
 * CreateAgentDialog pattern (single modal, single form).
 */

import { useEffect, useState } from 'react'
import { Icon } from '@/components/icon'
import { useI18n } from '@/i18n'
import '@/styles/dialog.css'
import '@/styles/agents.css' // .icon-spin loading state
import { type AgentKind, AGENT_KINDS, DEFAULT_AGENT_KIND, createAgent } from '@/lib/agents-catalog'

const VISIBILITY_OPTIONS: { value: 'workspace' | 'public'; label: string }[] = [
  { value: 'workspace', label: '工作区' },
  { value: 'public', label: '公开' },
]

export interface CreateAgentDialogProps {
  open: boolean
  onClose: () => void
  onCreated: (id: string) => void
}

export function CreateAgentDialog({
  open,
  onClose,
  onCreated,
}: CreateAgentDialogProps): React.ReactElement | null {
  const { t } = useI18n()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Form state
  const [name, setName] = useState('')
  const [kind, setKind] = useState<AgentKind>(DEFAULT_AGENT_KIND)
  const [summary, setSummary] = useState('')
  const [visibility, setVisibility] = useState<'workspace' | 'public'>('workspace')

  // Escape to close
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose, submitting])

  // Reset form when closed
  useEffect(() => {
    if (open) return
    setName('')
    setKind(DEFAULT_AGENT_KIND)
    setSummary('')
    setVisibility('workspace')
    setError(null)
  }, [open])

  if (!open) return null

  const nameValid = name.trim().length > 0 && name.trim().length <= 128
  // 本机模式无登录：owner 固定 'local'（与 gateway POST 默认值一致）。
  const ownerId = 'local'
  // workspace 不收集 — gateway 端默认 Default 工作区（...0001）。
  const canSubmit = nameValid && !submitting
  // 只读信息：所选 kind 的 CLI 二进制由网关从 PATH 解析，不是表单字段。
  const kindMeta = AGENT_KINDS.find((m) => m.kind === kind)

  const handleSubmit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    setError(null)
    try {
      const id = await createAgent({
        name: name.trim(),
        kind,
        ownerId,
        visibility,
        summary: summary.trim() || undefined,
      })
      onCreated(id)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <div
        className="drawer-backdrop open"
        onClick={submitting ? undefined : onClose}
        aria-hidden="true"
      />
      <div
        className="modal-dialog open"
        role="dialog"
        aria-modal="true"
        aria-label={t('新建 Agent')}
      >
        <div className="modal-head">
          <h2 className="modal-title">{t('新建 Agent')}</h2>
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
          {/* Identity */}
          <div className="form-section">
            <div className="form-section-label">{t('身份')}</div>
            <div className="field">
              <label htmlFor="agent-name">{t('名称 *')}</label>
              <input
                id="agent-name"
                type="text"
                className={`input${name.length === 0 ? '' : nameValid ? '' : ' invalid'}`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('例如 claude-code')}
                maxLength={128}
                autoFocus
                aria-invalid={name.length > 0 && !nameValid}
                aria-describedby={name.length > 0 && !nameValid ? 'agent-name-error' : undefined}
              />
              {name.length > 0 && !nameValid ? (
                <div id="agent-name-error" className="field-error" role="alert">
                  {t('名称需 1–128 个字符')}
                </div>
              ) : null}
            </div>
            <div className="field">
              <label htmlFor="agent-summary">{t('描述')}</label>
              <textarea
                id="agent-summary"
                className="textarea"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder={t('一句话说明这个 agent 做什么')}
                rows={2}
                maxLength={2000}
              />
            </div>
          </div>

          {/* Execution */}
          <div className="form-section">
            {/* 「执行方式」而非「执行」：后者在运行洞察表里是列名（英文 Runs），
                同一词两处词性不同，英文没法一词两译。 */}
            <div className="form-section-label">{t('执行方式')}</div>
            <div className="field">
              {/* Segmented kind chips (dialog.css .kind-option) — same visual
                 language as the persona library's profile picker (PX-A02).
                 The chips are buttons, so the label associates via
                 aria-labelledby instead of htmlFor. Only supported kinds are
                 offered; the gateway rejects anything else. */}
              <label id="agent-kind-label">{t('类型')}</label>
              <div className="kind-options" role="group" aria-labelledby="agent-kind-label">
                {AGENT_KINDS.map((k) => (
                  <button
                    key={k.kind}
                    type="button"
                    className={`kind-option${kind === k.kind ? ' active' : ''}`}
                    aria-pressed={kind === k.kind}
                    onClick={() => setKind(k.kind)}
                    title={t(k.hint)}
                  >
                    {t(k.label)}
                  </button>
                ))}
              </div>
              {/* 只读：所选类型的 CLI 二进制由网关从 PATH 解析，无需填写路径 */}
              {kindMeta ? (
                <div className="field-hint">
                  {t('CLI 二进制 {binary} — 由网关按类型从 PATH 解析，无需填写路径', {
                    binary: kindMeta.binary,
                  })}
                </div>
              ) : null}
            </div>
          </div>

          {/* Access */}
          <div className="form-section">
            <div className="form-section-label">{t('访问')}</div>
            <div className="field">
              <label id="agent-visibility-label">{t('可见性')}</label>
              <div className="kind-options" role="group" aria-labelledby="agent-visibility-label">
                {VISIBILITY_OPTIONS.map((v) => (
                  <button
                    key={v.value}
                    type="button"
                    className={`kind-option${visibility === v.value ? ' active' : ''}`}
                    aria-pressed={visibility === v.value}
                    onClick={() => setVisibility(v.value)}
                  >
                    {t(v.label)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {error ? <div className="modal-error">{error}</div> : null}
        </div>

        <div className="modal-foot">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onClose}
            disabled={submitting}
          >
            {t('取消')}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => void handleSubmit()}
            disabled={!canSubmit}
          >
            {submitting ? <Icon name="loader" className="icon-spin" style={{ width: 13, height: 13 }} /> : null}
            {submitting ? t('创建中…') : t('创建')}
          </button>
        </div>
      </div>
    </>
  )
}
