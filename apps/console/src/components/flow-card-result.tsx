'use client'

/**
 * FlowCardResult —— 流程卡片标题行下面那一行：上次交了什么 + 下次什么时候自己跑
 * （2026-12-26 首页以结果为中心）。
 *
 * 此前首页卡片只说「跑过几次、成没成」——想知道一条自动化上次交了什么，得进
 * 画布开结果面板；想知道哪些流程挂了定时、下次几点跑，得逐个开定时对话框。
 * 这一行动把两件事放到打开首页第一眼：
 *   - 「上次产出」两行预览，点进运行现场页（/runs/:runId）看全文；
 *   - 「定时 · 下次 今天 09:00」「Webhook」两个标签（悬停带调度名 / cron / 时区；
 *     2026-12-29 产品走查第 1 轮 P2-6 起可点——直达画布的定时 / Webhook 对话框，
 *     此前点了没反应，改时间得绕四步）；
 *   - 「有运行在等你应答」标签（P1-3：挂起此前被「最近一次已收尾」盖掉，首页毫无痕迹；
 *     点直达那条运行的现场页应答框）；「上次跳过 · 上一轮没跑完」（P3-8，重叠保护）。
 * 什么都没有（没跑过、也没配触发源、也没人在等）的流程不渲染这一行——新流程的卡片保持安静。
 *
 * 它是 .flow-card-head 的兄弟而不是子元素：卡头整体是 role="button"（点开运行
 * 记录），预览是链接——嵌进去点击会被卡头吃掉，也是按钮里套链接。
 * 数据与文案的纯逻辑在 lib/flow-card-result.ts（边界归一 / 下次的说法）。
 */
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useI18n } from '@/i18n'
import { timeAgo } from '@/lib/format'
import { runPageHref } from '@/lib/runs'
import {
  awaitingText,
  hasTriggerInfo,
  nextRunWhen,
  nextRunWhenLabel,
  scheduleIssueText,
  scheduleTitle,
  type FlowAwaitingInfo,
  type FlowLatestOutput,
  type FlowTriggerInfo,
} from '@/lib/flow-card-result'
import './flow-card-result.css'

export function FlowCardResult({
  flowId,
  output,
  triggers,
  awaiting = null,
}: {
  flowId?: string
  output: FlowLatestOutput | null
  triggers: FlowTriggerInfo | null
  /** 等人应答的运行（P1-3）；没有 = null。 */
  awaiting?: FlowAwaitingInfo | null
}): React.ReactElement | null {
  const { t } = useI18n()
  const nextRunAt = triggers?.nextRunAt ?? null
  // 「今天 / 明天」是相对日历的说法：每分钟对一次表（到点、过了午夜都要跟着变）。
  // 只在挂着启用调度时走表；没有就不空转。
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!nextRunAt) return
    const id = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(id)
  }, [nextRunAt])

  const showTriggers = hasTriggerInfo(triggers)
  // 等人应答的标签：有 runId 才能点（旧网关只给条数时不出标签——没地方去）
  const awaitingTag = awaiting && awaiting.runId ? awaitingText(awaiting, t) : null
  if (!output && !showTriggers && !awaitingTag) return null

  const when =
    nextRunAt && triggers ? nextRunWhen(nextRunAt, now, triggers.scheduleTimezone ?? '') : null
  const scheduleLabel = when
    ? when.kind === 'due'
      ? t('已到点，等调度器起跑')
      : t('下次 {when}', { when: nextRunWhenLabel(when, t) })
    : (triggers?.scheduleName ?? t('定时'))
  const moreSchedules =
    triggers && triggers.scheduleCount > 1
      ? t('等 {n} 个定时', { n: triggers.scheduleCount })
      : null
  // 上次没起来（失败 / 预算）：变黄 + 一句短语，点进画布的定时对话框看详情
  const issue = triggers?.scheduleIssue ? scheduleIssueText(triggers.scheduleIssue, t) : null
  const issueProps = issue
    ? {
        className: 'flow-trigger-chip is-issue',
        'data-testid': 'flow-card-schedule-issue',
        title: issue.title,
        children: issue.label,
      }
    : null
  const canvasDialogHref = (dialog: 'schedule' | 'webhook') =>
    flowId ? `/workflows/${encodeURIComponent(flowId)}/canvas?dialog=${dialog}` : null

  return (
    <div className="flow-card-result" data-testid="flow-card-result">
      {output ? (
        <Link
          href={runPageHref(output.runId)}
          className="flow-result-link"
          data-testid="flow-card-latest-output"
          title={t('查看这次运行的完整结果')}
        >
          <span className="flow-result-label">
            {t('上次产出')}
            {output.at ? ` · ${timeAgo(output.at, t)}` : ''}
          </span>
          <span className="flow-result-preview">{output.preview}</span>
        </Link>
      ) : null}
      {showTriggers || awaitingTag ? (
        <div className="flow-result-triggers">
          {awaitingTag && awaiting?.runId ? (
            <Link
              href={runPageHref(awaiting.runId)}
              className="flow-trigger-chip is-awaiting"
              data-testid="flow-card-awaiting"
              title={awaitingTag.title}
            >
              {awaitingTag.label}
            </Link>
          ) : null}
          {triggers && showTriggers ? (
            <>
              {triggers.scheduleCount > 0
                ? (() => {
                    const props = {
                      className: `flow-trigger-chip${when?.kind === 'due' ? ' is-due' : ''}`,
                      'data-testid': 'flow-card-next-run',
                      title: scheduleTitle(triggers, t),
                      children: `${t('定时')} · ${scheduleLabel}${moreSchedules ? ` · ${moreSchedules}` : ''}`,
                    }
                    const href = canvasDialogHref('schedule')
                    // 可点（P2-6）：直达画布的定时对话框；没有 flowId（不该发生）退回纯标签
                    return href ? <Link href={href} {...props} /> : <span {...props} />
                  })()
                : null}
              {triggers.webhookEnabled
                ? (() => {
                    const props = {
                      className: 'flow-trigger-chip',
                      'data-testid': 'flow-card-webhook',
                      title: t('已启用入站 Webhook：外部系统 POST 这个地址时运行'),
                      children: t('Webhook'),
                    }
                    const href = canvasDialogHref('webhook')
                    return href ? <Link href={href} {...props} /> : <span {...props} />
                  })()
                : null}
              {issueProps ? (
                // 深链 ?dialog=schedule：进画布即打开定时对话框（详情 / 上次结果都在那里）
                flowId ? (
                  <Link
                    href={`/workflows/${encodeURIComponent(flowId)}/canvas?dialog=schedule`}
                    {...issueProps}
                  />
                ) : (
                  <span {...issueProps} />
                )
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export default FlowCardResult
