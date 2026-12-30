/**
 * run-terminal-format.ts —— 运行终端视图的纯派生层。
 *
 * 把 run_node_spans 行映射成 RunTerminal 组件的 section/line 结构
 * （2026-09-06 终端视图 PRD）：
 *  - `events`（span-writer 全量过程日志，2026-09-06 起落库）是终端行序的
 *    首选数据源；旧运行 / running 早期只有 `activity` 环（策展缓存），
 *    降级用它 —— 行内容是 summary 级摘要，不是全文（全文在那之后的
 *    运行里才采集）。
 *  - 正文提取与画布摘要面板同语义（text/content 直出 + DirectReply 的
 *    字符串化 JSON 二次解包），但**不截断** —— 终端视图是保真视图，
 *    策展（单行预览/折叠）属于组件层。
 *  - span 行形状由 lib/node-spans.ts 单源提供（RunNodeSpan，规范
 *    camelCase；nodeId/node_id 双写在边界归一函数里已处理）。
 */

import type { RunNodeSpan } from '@/lib/node-spans'
import { formatTokens } from '@/lib/format'
import { extractDeliverableText, type DeliverableItem, type RunLiveFrame } from '@dagents/contracts'

/** 终端行类型 —— 与引擎 IStreamActivityKind 对齐。`user_input`（2026-09-08
 *  可操作终端）是插话回写行：label = 消息全文。`verdict`（2026-10-07 R5
 *  三值裁决）是节点层合成的审计行：第 N 轮裁决 / 回喂内容 / 会话延续方式。 */
export type TerminalLineKind =
  | 'thinking'
  | 'tool'
  | 'tool_result'
  | 'status'
  | 'log'
  | 'error'
  | 'user_input'
  | 'verdict'

/** 终端里的一行过程事件。 */
export interface TerminalLine {
  kind: TerminalLineKind
  label: string
  detail?: string
  at?: string
}

/** 终端里的一个节点段（section）。`ordinal`（2026-10-07 R8 §4.2）：
 *  per-node 实例序号——stdin 活跃节点行显示 `nodeId[ordinal]` 区分并发
 *  迭代的同节点多会话；非迭代恒 0。 */
export interface TerminalSection {
  id: string
  title: string
  status: string
  ordinal?: number
  durationMs?: number | null
  tokensBadge: string | null
  nodeType?: string | null
  /** 提示行（$ 前缀）：`$ claude · model-x` / `$ llm` / `$ start` … */
  command: string
  lines: TerminalLine[]
  /** 节点产出正文（终态全文 / running partial），无正文为空串。 */
  output: string
  /** 无正文时的裸 JSON 产出（iteration/controller 等节点），终端兜底显示。 */
  rawJson: string
  /** 行数据来源：events=全量日志（2026-09-06 起）；activity=旧运行降级
   *  （摘要级）；none=无过程数据。终端视图据此提示旧运行。 */
  lineSource: 'events' | 'activity' | 'none'
  error: string | null
  /** 产出是「正文」而非裸 JSON（决定正文直出 vs 原始 JSON 折叠）。 */
  hasText: boolean
}

const LINE_KINDS: readonly TerminalLineKind[] = [
  'thinking',
  'tool',
  'tool_result',
  'status',
  'log',
  'error',
  'user_input',
  'verdict',
]

/** 宽容解析 output.events / output.activity —— 形状不符返回空数组。
 *  返回 [lines, 来源]：events 优先（全量），否则降级 activity 环（摘要级）。 */
function spanLines(payload: RunNodeSpan['output']): {
  lines: TerminalLine[]
  source: 'events' | 'activity' | 'none'
} {
  if (!payload || typeof payload !== 'object') return { lines: [], source: 'none' }
  const obj = payload as Record<string, unknown>
  const preferEvents = Array.isArray(obj.events) && obj.events.length > 0
  const source = preferEvents ? obj.events : obj.activity
  const kindOfSource: 'events' | 'activity' = preferEvents ? 'events' : 'activity'
  if (!Array.isArray(source)) return { lines: [], source: 'none' }
  const lines: TerminalLine[] = []
  for (const raw of source) {
    if (!raw || typeof raw !== 'object') continue
    const e = raw as Record<string, unknown>
    const kind = e.kind
    if (typeof kind !== 'string' || !LINE_KINDS.includes(kind as TerminalLineKind)) continue
    const label = typeof e.label === 'string' ? e.label : ''
    if (!label && typeof e.detail !== 'string') continue
    const line: TerminalLine = { kind: kind as TerminalLineKind, label }
    if (typeof e.detail === 'string' && e.detail) line.detail = e.detail
    // activity 环旧形状：detail 缺席但 summary 在（策展摘要级）
    else if (typeof e.summary === 'string' && e.summary) line.detail = e.summary
    if (typeof e.at === 'string') line.at = e.at
    lines.push(line)
  }
  return { lines, source: lines.length > 0 ? kindOfSource : 'none' }
}

/**
 * 正文提取：text/content 直出；DirectReply 的字符串化 JSON 二次解包。
 *
 * R6 渐进产物（2026-10-07）单源上移：实现原样搬到 @dagents/contracts 的
 * `extractDeliverableText`（gateway 投影端与 console 消费端共用的物理
 * 载体，R6 需求 4「同一提取单源」），这里 re-export 旧名——既有 import
 * 面（canvas-results-panel 的 spanToDisplay、本文件 spanToTerminalSection）
 * 零改动，语义逐字不变（搬家回归钉子在两侧单测）。
 */
export const extractOutputText = extractDeliverableText

/** tokens 载荷 → 紧凑徽章（↑输入 ↓输出），无用量返回 null。 */
export function formatTokensBadge(tokens: unknown): string | null {
  if (!tokens || typeof tokens !== 'object') return null
  const u = tokens as { inputTokens?: number; outputTokens?: number }
  if (u.inputTokens == null && u.outputTokens == null) return null
  // 数字走 lib/format 的 formatTokens 单源（k / M 两档——此前这里自带的 fmt 没有 M 档，
  // 180 万显示成 1800.0k）；缺的一侧照旧显示 0
  const fmt = (n?: number): string => (n == null ? '0' : formatTokens(n))
  return `↑${fmt(u.inputTokens)} ↓${fmt(u.outputTokens)}`
}

/** 提示行（$ 前缀）：节点类型 × input.model 组合成「这条 CLI 在跑什么」。
 *  兼容三种存量形态：引擎注册名（'llmAgentflow'，2026-09-22 起 span/live
 *  统一写这个 —— gateway resolveNodeType 单源）、旧类型名（'llm'，直存
 *  类型的 flow）、画布渲染类型（'customNode'，旧 run 的 node_type 列）。
 *  未知类型兜底用节点名（label）—— 旧 run 的 '$ customNode'×N 无区分度
 *  （用户实测「只看到一个 $」的根源），退到 label 至少每段可辨。
 *  导出（2026-10-01）：run-trace-model 的 lane command 复用此单源。 */
export function commandOf(
  nodeType: string | null | undefined,
  input: RunNodeSpan['input'],
  label?: string | null,
): string {
  const model =
    input && typeof input === 'object' && typeof input.model === 'string' && input.model
      ? input.model
      : ''
  // 注册名归一：去 'Agentflow' 后缀（'llmAgentflow' → 'llm'），
  // 与旧类型名共用同一张映射表
  const kind = (nodeType ?? '').replace(/Agentflow$/, '')
  const known =
    kind === 'platformAgent' || kind === 'llm' || kind === 'directReply' ||
    kind === 'customFunction' || kind === 'http' || kind === 'humanInput' ||
    kind === 'start' || kind === 'condition' || kind === 'iteration'
  const base = known
    ? kind === 'platformAgent'
      ? 'agent'
      : kind === 'llm'
        ? 'llm'
        : kind === 'directReply'
          ? 'reply'
          : kind === 'customFunction'
            ? 'fn'
            : kind === 'http'
              ? 'http'
              : kind === 'humanInput'
                ? 'input'
                : kind === 'start'
                  ? 'start'
                  : kind === 'condition'
                    ? 'cond'
                    : 'loop'
    : (label && label.trim()) || kind || 'node'
  return `$ ${base}${model ? ` · ${model}` : ''}`
}

/** span 行 → 终端段。 */
export function spanToTerminalSection(sp: RunNodeSpan): TerminalSection {
  const text = extractOutputText(sp.output)
  const { lines, source: lineSource } = spanLines(sp.output)
  const rawJson =
    text == null &&
    sp.output &&
    typeof sp.output === 'object' &&
    Object.keys(sp.output).length > 0
      ? JSON.stringify(sp.output, null, 1)
      : ''
  return {
    id: sp.nodeId || '?',
    title: sp.nodeLabel || sp.nodeId || '?',
    status: sp.status ?? '',
    // R8：spans 路的实例序号（node-spans 端点透出；旧网关 0）。
    ordinal: sp.ordinal ?? 0,
    durationMs: sp.durationMs ?? null,
    tokensBadge: formatTokensBadge(sp.tokens),
    nodeType: sp.nodeType ?? null,
    command: commandOf(sp.nodeType, sp.input, sp.nodeLabel),
    lines,
    lineSource,
    output: text ?? '',
    rawJson,
    error: sp.error ?? null,
    hasText: text != null,
  }
}

/**
 * 直播 / 回放段与 node-spans 合并——收尾后的定稿视图（2026-12-28 挑刺客户评审第 1 轮）。
 *
 * 回放帧只有过程：journal 里的结构帧不带 input / output，delta 只带流式文本——
 * directReply / customFunction 这类不流式的节点在回放里永远是一副空壳，终端上
 * 每段都写「（无产出）」，而同一运行在画布里（走 spans）是全的。收尾后 spans 才是
 * 定稿：产出全文、耗时、状态、tokens 都在。以直播段为底（保留事件行与流式正文），
 * 缺的从同节点的 span 补；回放里没有的节点（截断 / 回放不可用）整段追加。
 * 老运行的回放段头还是类型注册名（当时 nodeName 没解析），一并换成 span 的 label。
 */
export function mergeSectionsWithSpans(
  sections: TerminalSection[],
  spans: readonly RunNodeSpan[] | null | undefined,
): TerminalSection[] {
  if (!spans || spans.length === 0) return sections
  const keyOf = (nodeId: string, ordinal: number | null | undefined): string =>
    `${nodeId}#${ordinal ?? 0}`
  const byKey = new Map<string, RunNodeSpan>()
  for (const sp of spans) {
    const k = keyOf(sp.nodeId || '?', sp.ordinal)
    if (!byKey.has(k)) byKey.set(k, sp)
  }
  const seen = new Set<string>()
  const out = sections.map((s) => {
    const k = keyOf(s.id, s.ordinal)
    const sp = byKey.get(k)
    if (!sp) return s
    seen.add(k)
    const fromSpan = spanToTerminalSection(sp)
    // 纯骨架（只有结构帧、没事件也没正文）：直接换成 span 的定稿投影
    if (s.lines.length === 0 && !s.output && !s.rawJson) return fromSpan
    return {
      ...s,
      title: sp.nodeLabel || s.title,
      status: sp.status || s.status,
      ordinal: s.ordinal ?? sp.ordinal,
      durationMs: s.durationMs ?? sp.durationMs ?? null,
      tokensBadge: s.tokensBadge ?? fromSpan.tokensBadge,
      nodeType: s.nodeType ?? sp.nodeType ?? null,
      command: fromSpan.command,
      output: s.output || fromSpan.output,
      hasText: s.hasText || fromSpan.hasText,
      rawJson: s.rawJson || fromSpan.rawJson,
      error: s.error ?? sp.error ?? null,
    }
  })
  for (const sp of spans) {
    const k = keyOf(sp.nodeId || '?', sp.ordinal)
    if (!seen.has(k)) out.push(spanToTerminalSection(sp))
  }
  return out
}

/** section → 可复制的过程实录文本（段头 + 提示行 + 事件行 + 正文）。 */
export function sectionTranscript(s: TerminalSection): string {
  const parts: string[] = [`── ${s.title} · ${s.status} ──`, s.command]
  for (const line of s.lines) {
    const icon =
      line.kind === 'thinking'
        ? '💭'
        : line.kind === 'tool'
          ? '🔧'
          : line.kind === 'tool_result'
            ? '↳'
            : line.kind === 'error'
              ? '✗'
              : line.kind === 'user_input'
                ? '❯'
                : '·'
    parts.push(`${icon} ${line.label}${line.detail ? `\n${line.detail}` : ''}`)
  }
  if (s.error) parts.push(`✗ ${s.error}`)
  if (s.output) parts.push(s.output)
  return parts.join('\n')
}

/**
 * 产出清单 → markdown 实录（R6 渐进产物聚合区的复制/下载载荷）。
 *
 * 模式仿 sectionTranscript：节点名标题 + 提取正文（extractDeliverableText
 * 同一单源）/JSON 兜底 + tokens 徽章行；继承标注（cached 行）与子流程归属
 * 以引用行呈现。迭代体同一 nodeId 多 ordinal 聚合为一个小节、逐项编号
 * （与聚合区行内「第 k/n 项」同粒度——机器面条目 = 实例键，人行 = 节点）。
 */
export function buildDeliverablesTranscript(deliverables: DeliverableItem[]): string {
  const byNode = new Map<string, DeliverableItem[]>()
  for (const item of deliverables) {
    const list = byNode.get(item.nodeId)
    if (list) list.push(item)
    else byNode.set(item.nodeId, [item])
  }
  const sections: string[] = []
  for (const [nodeId, items] of byNode) {
    const name = items[0]?.nodeLabel || nodeId
    const head = items.length > 1 ? `## ${name}（${nodeId} · ${items.length} 项）` : `## ${name}（${nodeId}）`
    const lines: string[] = [head]
    const inherited = items.find((i) => i.inheritedFromRunId)?.inheritedFromRunId
    if (inherited) {
      lines.push(`> 继承自前次运行 ${inherited.slice(0, 8)}`)
    }
    const subflow = items.find((i) => i.subflowName)?.subflowName
    if (subflow) lines.push(`> 子流程：${subflow}`)
    items.forEach((item, idx) => {
      if (items.length > 1) lines.push(`### 第 ${idx + 1}/${items.length} 项`)
      const text = extractDeliverableText(item.output)
      lines.push(text ?? (item.output != null ? JSON.stringify(item.output, null, 1) : '（无产出）'))
      const badge = formatTokensBadge(item.tokens)
      if (badge) lines.push(`_${badge}_`)
    })
    sections.push(lines.join('\n'))
  }
  return sections.join('\n\n')
}

/* ── 运行实时终端（live attach，2026-09）：帧 → 段的增量构建器 ──
 *
 * 与 spanToTerminalSection 平行的入口：那边吃 DB 的 span 快照（终态/节流
 * 快照，含 tokens/model 等完整元数据），这边吃 run-live 帧流（执行顺序、
 * 逐帧到达、只有节点名/类型/耗时）。共享 TerminalSection 形状 —— RunTerminal
 * 渲染层完全无感数据来自哪条路。
 *
 * 语义对齐点：
 *  - 迭代控制器对同一 nodeId 重发 start/end —— 合并进同一 section，状态取
 *    最新（running→done→running→…），行与正文跨迭代累积。
 *  - 未知 kind 的活动帧降级为 log 行（契约 kind 是开放 string，引擎加新
 *    活动类型时直播先以原文呈现，不丢内容）。
 *  - runEnd 不产出内容（关流状态机属于 useRunLive）。
 */

export interface LiveSectionBuilder {
  push(frame: RunLiveFrame): void
  /** 当前段序（执行顺序）。返回新数组，段对象稳定原地更新。 */
  sections(): TerminalSection[]
}

export function createLiveSectionBuilder(): LiveSectionBuilder {
  const byId = new Map<string, TerminalSection>()
  const order: string[] = []
  // 头部截断标记可能先于任何 nodeStart 到达 —— 挂起，等首段出现时插到段首。
  let pendingTruncationNote: string | null = null

  const sectionOf = (nodeId: string, nodeName: string, nodeType?: string | null): TerminalSection => {
    let s = byId.get(nodeId)
    if (!s) {
      s = {
        id: nodeId,
        title: nodeName || nodeId,
        status: 'running',
        durationMs: null,
        tokensBadge: null,
        nodeType: nodeType ?? null,
        command: commandOf(nodeType ?? null, null, nodeName),
        lines: [],
        lineSource: 'events',
        output: '',
        rawJson: '',
        error: null,
        hasText: false,
      }
      byId.set(nodeId, s)
      order.push(nodeId)
      if (pendingTruncationNote) {
        s.lines.push({ kind: 'status', label: pendingTruncationNote })
        pendingTruncationNote = null
      }
    }
    return s
  }

  return {
    push(frame: RunLiveFrame): void {
      if (frame.type === 'nodeStart') {
        const s = sectionOf(frame.nodeId, frame.nodeName, frame.nodeType)
        s.status = 'running'
        // R8：帧携带的实例序号（地基起 nodeStart 透传 ordinal）。
        if (frame.ordinal != null) s.ordinal = frame.ordinal
        return
      }
      if (frame.type === 'nodeEnd') {
        const s = sectionOf(frame.nodeId, frame.nodeName)
        s.status = frame.status
        s.error = frame.error ?? null
        if (frame.durationMs != null) s.durationMs = frame.durationMs
        return
      }
      if (frame.type === 'delta') {
        const s = sectionOf(frame.nodeId, frame.nodeName)
        if (frame.delta.type === 'text') {
          if (!frame.delta.text) return
          s.output += frame.delta.text
          s.hasText = true
        } else {
          const kind = (LINE_KINDS as readonly string[]).includes(frame.delta.kind)
            ? (frame.delta.kind as TerminalLineKind)
            : 'log'
          // at 优先取帧携带的服务端时间戳（2026-10-01 轨迹时间线起网关统一
          // 打点）；旧网关无此字段时退回接收时刻（展示够用，时间线定位有
          // 网络延迟误差）。
          const line: TerminalLine = {
            kind,
            label: frame.delta.label,
            at: frame.at ?? new Date().toISOString(),
          }
          if (frame.delta.detail) line.detail = frame.delta.detail
          s.lines.push(line)
        }
        return
      }
      if (frame.type === 'truncated') {
        pendingTruncationNote = `…（更早的 ${frame.dropped} 帧超出回放上限被截断，全文见运行历史）`
        // 已有段：把标记补进首段段首（晚到的截断标记较少见，但同样处理）。
        if (order.length > 0 && pendingTruncationNote) {
          const first = byId.get(order[0])
          first?.lines.unshift({ kind: 'status', label: pendingTruncationNote })
          pendingTruncationNote = null
        }
      }
      // runEnd：无内容产出（关流状态机在 useRunLive）
    },
    sections(): TerminalSection[] {
      return order.map((id) => byId.get(id) as TerminalSection)
    },
  }
}
