'use client'

/**
 * RunErrorTitle —— 失败原因的一句话结论（2026-12-28 产品走查）。
 *
 * `lib/run-error-explain.ts` 把机器错翻成人话；这里只负责把标题过 t() 渲染出来，
 * 给窄地方用（运行列表的错误列、画布结果面板的失败行）：结论先行，原文放悬停 /
 * 留在下面。认不出来的错误渲染 `fallback`（给了的话，通常是原文），否则不渲染。
 */
import { useI18n } from '@/i18n'
import { runErrorTitle } from '@/lib/run-error-explain'
import './run-error-title.css'

export function RunErrorTitle({
  error,
  fallback,
}: {
  error: string | null | undefined
  /** 认不出来时显示什么（通常是原文）；不给就不渲染。 */
  fallback?: string | null
}): React.ReactElement | null {
  const { t } = useI18n()
  const why = runErrorTitle(error)
  if (why) {
    return (
      <span className="run-error-why" data-testid="run-error-why">
        {t(why.title, why.params)}
      </span>
    )
  }
  return fallback ? <span className="run-error-raw">{fallback}</span> : null
}

export default RunErrorTitle
