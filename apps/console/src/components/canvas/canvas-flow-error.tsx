'use client'

/**
 * CanvasFlowError —— 画布页的「找不到这个工作流 / 加载失败」（2026-12-28）。
 *
 * 此前是页面里的一段裸文本：`.not-found` 的样式只随智能体详情页加载，画布页上
 * 根本不生效，标题和说明直接怼在页面最顶端压着侧栏；文案也没过 i18n（中文界面
 * 里夹着「Flow」），与「找不到这次运行」空态、通用 404 页三种待遇。现在与运行
 * 现场页的空态同一副长相：居中卡 + 人话 + 出口。
 */
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useI18n } from '@/i18n'
import './canvas-flow-error.css'

export function CanvasFlowError({
  kind,
  detail,
}: {
  kind: 'not-found' | 'failed'
  /** 加载失败时的原因（HTTP 状态 / 异常文案），原样显示。 */
  detail?: string
}): React.ReactElement {
  const { t } = useI18n()
  const router = useRouter()
  return (
    <div
      className="empty-state canvas-flow-error"
      data-testid="canvas-flow-error"
      role={kind === 'failed' ? 'alert' : undefined}
    >
      <div className="h">{kind === 'not-found' ? t('找不到这个工作流') : t('工作流加载失败')}</div>
      <div className="d">
        {kind === 'not-found'
          ? t('它可能已被删除，或链接不对。')
          : t('加载失败：{reason}。请刷新重试。', { reason: detail ?? '' })}
      </div>
      <div className="canvas-flow-error-actions">
        {kind === 'not-found' ? (
          <Link href="/" className="btn btn-secondary btn-sm">
            {t('回到工作流')}
          </Link>
        ) : (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => router.refresh()}
          >
            {t('刷新')}
          </button>
        )}
      </div>
    </div>
  )
}

export default CanvasFlowError
