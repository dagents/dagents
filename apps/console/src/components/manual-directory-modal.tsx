'use client'

/**
 * ManualDirectoryModal — 手动输入目录路径的弹窗（登记一个项目目录，不走系统选择框）。
 *
 * 从设置页「项目目录」抽出来共用（2026-12-29：项目目录不该只在设置里加——运行 /
 * 一句话生成 / 定时 / Webhook 对话框里的「添加目录」在网关所在机器没有选择框程序
 * （容器、无显示器）时，直接转到这个弹窗）。失败时保持打开、原因显示在输入框下方
 * （用户改了再试）；「取消」autoFocus 与删除确认弹窗同一个理由——回车不会穿透到提交。
 *
 * 样式复用 settings.css 的既有原语（modal 基座在 shell.css），零内联 style。
 */
import { createPortal } from 'react-dom'
import { useI18n } from '@/i18n'
import { Icon } from '@/components/icon'
import '@/styles/settings.css'

export function ManualDirectoryModal(props: {
  value: string
  error: string | null
  busy: boolean
  /** 网关跑在 Docker 里：说明文字换成容器内路径。 */
  docker: boolean
  /** 弹窗为什么弹出来的一句解释（例如「这台机器上没有可用的文件夹选择框」）；没有就不显示。 */
  notice?: string | null
  onChange: (value: string) => void
  onCancel: () => void
  onSubmit: () => void
}): React.ReactElement {
  const { t } = useI18n()
  const { value, error, busy, docker, notice, onChange, onCancel, onSubmit } = props
  return createPortal(
    <div
      className="modal-backdrop open"
      onClick={(e) => e.target === e.currentTarget && !busy && onCancel()}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !busy) {
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      <div
        className="modal settings-del-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dir-manual-title"
        data-testid="dir-manual-modal"
      >
        <div className="modal-head">
          <div className="title" id="dir-manual-title">
            {t('输入目录路径')}
          </div>
        </div>
        <div className="modal-body">
          {notice ? (
            <p
              className="settings-del-body dir-manual-notice"
              role="status"
              data-testid="dir-manual-notice"
            >
              <Icon name="info" className="ic-14" />
              <span>{notice}</span>
            </p>
          ) : null}
          <p className="settings-del-body">
            {docker
              ? t(
                  '填容器内的绝对路径，例如 /projects/我的项目（对应 docker-compose.yml 里挂载进来的目录）。',
                )
              : t('填网关所在这台机器上的绝对路径，例如 /Users/me/code/my-project。')}
          </p>
          <input
            type="text"
            className="input mono settings-manual-input"
            value={value}
            maxLength={1024}
            autoFocus
            spellCheck={false}
            placeholder="/path/to/project"
            aria-label={t('目录路径')}
            data-testid="dir-manual-input"
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !busy) {
                e.preventDefault()
                onSubmit()
              }
            }}
          />
          {error ? (
            <p className="settings-manual-error" role="alert" data-testid="dir-manual-error">
              {error}
            </p>
          ) : null}
        </div>
        <div className="modal-foot">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            autoFocus
            disabled={busy}
            onClick={onCancel}
          >
            {t('取消')}
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || !value.trim()}
            onClick={onSubmit}
            data-testid="dir-manual-submit"
          >
            {busy ? t('添加中…') : t('添加目录')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
