'use client'

/**
 * RunResultDetail —— 运行页展开行里「这次运行交了什么」（2026-12-26 产品走查）。
 *
 * 此前想看一次运行的产出只能进画布：打开画布、等它加载、在结果面板里找。
 * 这里直接在运行行的下面摊开：终稿在最上（可全屏查看、复制），其下是按节点
 * 折叠的产出清单。数据来自 `GET /api/v1/runs/:runId/result`（终稿 + 产出清单，
 * 不带过程）；超长正文由网关截断并标注，全文与逐节点细节仍回画布看。
 *
 * 取数与缓存归父组件（RunsView）——折叠再展开不重拉：已收尾的运行产出不会变。
 * 正文提取口径与画布产出清单同一处（网关 @dagents/contracts）。
 */

import Link from 'next/link'
import { Icon } from '@/components/icon'
import { MarkdownView } from '@/components/markdown-view'
import { ResultViewer } from '@/components/result-viewer'
import { useI18n } from '@/i18n'
import { looksLikeMarkdown } from '@/lib/markdown-detect'
import {
  runCanvasHref,
  runStatusLabel,
  type RunResult,
  type RunResultItem,
} from '@/lib/runs'

/** 折叠标题里的一行预览长度。 */
const PREVIEW_CHARS = 120

export type LoadedRunResult =
  { state: 'loading' } | { state: 'ready'; result: RunResult } | { state: 'error'; error: string }

/** 产出按节点聚合成一行（迭代体同节点多实例并在一行里）。 */
export interface RunResultGroup {
  nodeId: string
  label: string
  items: RunResultItem[]
}

/**
 * 产出清单 → 按节点分行。含终稿的那一行排最前（读产出先看成品），其余按
 * 服务端顺序（实例键序）。导出供组件测试直测纯逻辑。
 */
export function groupRunResultItems(
  items: RunResultItem[],
  finalText: string | null,
): RunResultGroup[] {
  const byNode = new Map<string, RunResultItem[]>()
  for (const item of items) {
    const list = byNode.get(item.nodeId)
    if (list) list.push(item)
    else byNode.set(item.nodeId, [item])
  }
  const groups = [...byNode.entries()].map(([nodeId, list]) => ({
    nodeId,
    label: list.find((i) => i.nodeLabel)?.nodeLabel || nodeId,
    items: [...list].sort((a, b) => a.ordinal - b.ordinal),
  }))
  if (finalText == null) return groups
  const isFinal = (g: RunResultGroup): boolean => g.items.some((i) => i.text?.text === finalText)
  return [...groups.filter(isFinal), ...groups.filter((g) => !isFinal(g))]
}

/** 一段产出的一行预览（折叠标题用）：压掉换行、截到 120 字。 */
export function previewLine(text: string | null | undefined): string {
  if (!text) return ''
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS)}…` : line
}

export function RunResultDetail(props: {
  loaded: LoadedRunResult
  flowId: string
  flowName: string | null
  runId: string
  /** 收起头部那个「在画布中打开」——运行现场页自己的页头已有「查看是怎么做的」。 */
  hideOpenLink?: boolean
  /**
   * 终稿按 Markdown 渲染，节点产出里像 Markdown 的正文也渲染（运行现场页：结果是
   * 主角，Agent 写的文档带着 `**` 和 `#` 没法读）。运行页的展开行空间局促，保持
   * 原文。全屏查看与复制仍是原始文本（全屏里可切「渲染 / 原文」）。
   */
  markdown?: boolean
}): React.ReactElement {
  const { t } = useI18n()
  const { loaded, flowId, flowName, runId, hideOpenLink = false, markdown = false } = props

  if (loaded.state === 'loading') {
    return (
      <div className="runs-detail" data-testid={`runs-detail-${runId}`} data-state="loading">
        <span className="muted">{t('加载产出…')}</span>
      </div>
    )
  }
  if (loaded.state === 'error') {
    return (
      <div className="runs-detail" data-testid={`runs-detail-${runId}`} data-state="error">
        <span className="runs-error" role="alert">
          {t('读取产出失败：{error}', { error: loaded.error })}
        </span>
      </div>
    )
  }

  const { result } = loaded
  const canvasHref = runCanvasHref(flowId, runId)
  const groups = groupRunResultItems(result.deliverables, result.final?.text ?? null)
  const empty = !result.final && groups.length === 0

  return (
    <div className="runs-detail" data-testid={`runs-detail-${runId}`} data-state="ready">
      <div className="runs-detail-head">
        <span className="runs-detail-title">{t('产出')}</span>
        {groups.length > 0 ? (
          <span className="chip chip-outline">
            {t('产出清单')} · {groups.length}
          </span>
        ) : null}
        {hideOpenLink ? null : (
          <Link className="btn btn-ghost btn-sm runs-detail-open" href={canvasHref}>
            {t('在画布中打开')}
          </Link>
        )}
      </div>

      {result.finalNote === 'running' ? (
        <p className="muted runs-detail-empty">{t('运行还没结束，收尾后在这里看产出。')}</p>
      ) : empty ? (
        <p className="muted runs-detail-empty">
          {t('这次运行没有留下产出——看行里的错误摘要，或在画布里查过程。')}
        </p>
      ) : null}

      {result.final ? (
        <section className="runs-result-final" aria-label={t('终稿')}>
          <div className="runs-result-label">
            {t('终稿')}
            {result.finalNote === 'partial' ? (
              <span
                className="chip chip-outline runs-result-partial"
                data-testid="runs-final-partial"
                title={t('这次运行没有全部完成——终稿来自已跑完的节点，没跑成的部分看过程')}
              >
                {t('没有全部完成 · {status}', {
                  status: t(runStatusLabel(result.status)),
                })}
              </span>
            ) : null}
          </div>
          <ResultViewer title={flowName ?? t('终稿')} text={result.final.text} markdown={markdown}>
            {markdown ? (
              <div data-testid="runs-final-text">
                <MarkdownView text={result.final.text} className="md-report" />
              </div>
            ) : (
              <pre className="runs-result-pre" data-testid="runs-final-text">
                {result.final.text}
              </pre>
            )}
          </ResultViewer>
          {result.final.truncated ? (
            <div className="runs-result-note muted">
              {t('正文较长，只显示前 {n} 字（共 {total} 字）——全文在画布里', {
                n: result.final.text.length.toLocaleString(),
                total: result.final.chars.toLocaleString(),
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      {groups.length > 0 ? (
        <div className="runs-delv-list">
          {groups.map((g) => {
            const isFinal = g.items.some((i) => i.text?.text === result.final?.text)
            const preview = previewLine(g.items.find((i) => i.text)?.text?.text)
            return (
              <details className="runs-delv" key={g.nodeId} data-testid="runs-delv-group">
                <summary className="runs-delv-summary">
                  <Icon
                    name="chevronRight"
                    className="ic-12 runs-delv-chevron"
                    aria-hidden="true"
                  />
                  <span className="runs-delv-label" title={g.nodeId}>
                    {g.label}
                  </span>
                  {g.items.length > 1 ? (
                    <span className="runs-delv-count tnum">
                      {t('{n} 项', { n: g.items.length })}
                    </span>
                  ) : null}
                  {isFinal ? <span className="chip chip-outline">{t('终稿')}</span> : null}
                  {g.items[0]?.subflowName ? (
                    <span className="runs-delv-subflow muted">↳ {g.items[0].subflowName}</span>
                  ) : null}
                  <span className="runs-delv-preview">{preview}</span>
                </summary>
                <div className="runs-delv-body">
                  {g.items.map((item) => {
                    const text = item.text?.text ?? ''
                    const title = g.items.length > 1 ? `${g.label} #${item.ordinal}` : g.label
                    // 运行现场页（markdown 模式）里 Agent 写的文档按 Markdown 读；
                    // 纯文本 / JSON 仍是原样的 <pre>。运行页的展开行不走这里。
                    const rendered = markdown && looksLikeMarkdown(text)
                    return text ? (
                      <ResultViewer
                        key={item.ordinal}
                        title={title}
                        text={text}
                        markdown={markdown}
                      >
                        {rendered ? (
                          <div className="runs-result-md">
                            <MarkdownView text={text} className="md-report" />
                          </div>
                        ) : (
                          <pre className="runs-result-pre">{text}</pre>
                        )}
                      </ResultViewer>
                    ) : (
                      <pre key={item.ordinal} className="runs-result-pre muted">
                        {t('这一项没有可显示的正文')}
                      </pre>
                    )
                  })}
                </div>
              </details>
            )
          })}
          {result.deliverablesTruncated ? (
            <div className="runs-result-note muted">
              {t('产出项数较多，只列出前一部分——完整清单在画布里')}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export default RunResultDetail
