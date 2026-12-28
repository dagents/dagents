/**
 * run-live-registry —— 运行实时终端的进程内帧注册表（live attach，2026-09）。
 *
 * 把引擎钩子（onNodeStart/onNodeEnd/onNodeDelta）旁路成 per-run 的帧序列：
 *  - 每个 run 一条环形缓冲（字节上限，头部截断 + truncated 标记），晚订阅者
 *    经 hello.replay 拿到完整前缀再追 live —— 与 shell-registry 的回放语义
 *    同构，这是「DB 快照 + 追尾」方案的根治替代（无合并乱序问题）。
 *  - run settle 时由执行路径显式 finish(status)；断点续跑/HumanInput 应答
 *    复用同一 runId 再执行时，新帧会**重开**已结束的条目（replay 里的
 *    runEnd 成为阶段边界，不是终点）。
 *  - 清扫器兜底：已结束条目过保留期回收；长时间无帧且无执行句柄的条目
 *    强制收敛为 runEnd('unknown')（覆盖 chat 流式等未显式 finish 的路径
 *    与异常退出）。持有执行句柄的静默 run（如 HumanInput 挂起后应答前）
 *    不误伤。
 *
 * 与 execution-registry 的分工：那边是**控制通道**（abort/sendToNode 的
 * 句柄真相源），这边是**镜像通道**（输出帧的缓冲与分发）；run 状态的
 * 真相源永远是 DB runs 行，本注册表重启即丢、不承担持久化语义。
 */

import type { RunLiveDelta, RunLiveFrame, RunLiveHello } from '@dagents/contracts'
import type { IExecutedNode, IStreamDelta } from '@dagents/workflow'
import { executionRegistry } from './execution-registry.js'
import { createLogger } from '@dagents/shared'
import { declareCounter, declareGauge } from './lib/metrics.js'

const log = createLogger({ svc: 'gateway:run-live' })

interface RunLiveEntry {
  runId: string
  flowId: string
  startedAt: number
  updatedAt: number
  /** 有序帧缓冲（头部可能带 truncated 标记）。 */
  frames: RunLiveFrame[]
  /** 近似字节量（JSON.stringify 逐帧长度），O(1) 维护。 */
  approxBytes: number
  /** 头部累计丢弃帧数（truncated 标记的载荷）。 */
  droppedCount: number
  /** 该 run 是否已因截断打过 warn（每 run 一次，避免刷屏）。 */
  truncationLogged: boolean
  ended: boolean
  finalStatus?: string
  subscribers: Set<(frame: RunLiveFrame) => void>
  /**
   * per-run 单调全序计数器（R7，design-recover §3.4(a)，AD-R5）：emit()
   * 单点分配 `frame.seq`——live 帧与 journal 行共用同一取号空间，跨源排序
   * 不依赖墙钟；decision 行取号同源（journal-writer 经 allocRunLiveSeq）。
   * run 执行的帧发射都在 gateway 进程内串行（引擎钩子同步语义），无跨进程
   * 取号（单写者模型，(run_id, seq) 唯一索引只是抢号保险丝）。
   */
  seqCounter: number
}

/** 引擎侧的发射入口（assembleWorkflowEngine 组合钩子时持有）。 */
export interface RunLiveTap {
  nodeStart: (node: { nodeId: string; nodeName: string; ordinal?: number }) => void
  nodeEnd: (node: IExecutedNode) => void
  delta: (node: { nodeId: string; nodeName: string }, chunk: IStreamDelta) => void
  /** run settle（终态写入 runs 行时调用；status 与 runs 行一致）。
   *  stopReason（R3.5 最小实现，design-recover §3.3(e)）：stopped/failed 行的
   *  中止来源（user/interrupted/superseded/model/provider）——runEnd 帧携带，
   *  客户端据此过滤 superseded 等不该产生用户可见通知的终态。 */
  finish: (status: string, stopReason?: string) => void
}

/**
 * journal 持久层挂点（R7，design-recover §3.4；实现 = journal-writer.ts，
 * registry 只依赖此接口）：`run_node_journal` 是本协议帧流的持久层——
 *  - 结构帧（nodeStart/nodeEnd/runEnd）write-through：captureStructural
 *    resolve 后 registry 才把帧投给缓冲与订阅者（「先落库后发帧」——任意
 *    kill 时机下回放 ⊇ 客户端已收前缀、至多多一条在途边界帧，AC-R7-1）；
 *  - delta 帧 write-behind：captureDelta 异步微批落库（崩溃窗口的未落库
 *    尾部允许丢失，回放侧如实截断呈现）。
 */
export interface RunLiveJournalSink {
  captureStructural(frame: RunLiveFrame): Promise<void>
  captureDelta(frame: RunLiveFrame): void
}

const entries = new Map<string, RunLiveEntry>()

/**
 * decision 行的 seq 取号（journal-writer 用）：与 emit() 同一 per-run 计数器
 * （AD-R5 单点）——decision 行与 nodeEnd event 行在同一取号空间交错，
 * (run_id, seq) 唯一索引兜底。entry 惰性存在（journal-writer 与 live tap
 * 同一装配点创建，同 runId 恒有 entry）。
 */
export function allocRunLiveSeq(runId: string): number {
  const entry = entries.get(runId)
  if (!entry) throw new Error(`allocRunLiveSeq: no live entry for run ${runId}`)
  entry.seqCounter += 1
  return entry.seqCounter
}

// 水位指标（稳定性专项 2026-10-04）：缓冲截断与条目驱逐从「静默发生的
// 降级」变成可观测事件——截断意味着晚订阅者丢前缀（回放降级），驱逐
// 意味着旁观者会 404 回退轮询。两者都不是错误，但持续高位 = 需要调大
// DAGENTS_RUNLIVE_BUFFER_BYTES / MAX_RUNS 的信号。
declareGauge('dagents_runlive_entries', 'run-live registry entries (active + retained)', {
  collect: () => entries.size,
})
const truncatedTotal = declareCounter(
  'dagents_runlive_truncated_total',
  'Runs whose live replay buffer was head-truncated (late subscribers lose the prefix)',
)
const evictedTotal = declareCounter(
  'dagents_runlive_evicted_total',
  'Registry entries evicted to make room under the entry cap',
)

const numEnv = (name: string, fallback: number): number => {
  const raw = Number(process.env[name])
  return Number.isFinite(raw) && raw > 0 ? raw : fallback
}
/** 回放缓冲字节上限（默认 512KB —— 覆盖长跑节点的主要输出，超限头部截断）。 */
const bufferCapBytes = (): number => numEnv('DAGENTS_RUNLIVE_BUFFER_BYTES', 524_288)
/** 已结束条目的保留期（默认 10 分钟，之后清扫回收 → attach 404 → 客户端回退 DB）。 */
const retainMs = (): number => numEnv('DAGENTS_RUNLIVE_RETAIN_MS', 600_000)
/** 无帧 + 无执行句柄的强制收敛窗（默认 2 分钟）。 */
const idleEndMs = (): number => numEnv('DAGENTS_RUNLIVE_IDLE_END_MS', 120_000)
/** 清扫节拍（默认 60s）。 */
const sweepIntervalMs = (): number => numEnv('DAGENTS_RUNLIVE_SWEEP_MS', 60_000)
/** 条目总数上限（默认 64；超限时优先挤最旧已结束条目）。 */
const maxEntries = (): number => numEnv('DAGENTS_RUNLIVE_MAX_RUNS', 64)

const frameBytes = (frame: RunLiveFrame): number => JSON.stringify(frame).length

function helloOf(entry: RunLiveEntry): RunLiveHello {
  const hello: RunLiveHello = {
    replay: [...entry.frames],
    ended: entry.ended,
    flowId: entry.flowId,
    startedAt: new Date(entry.startedAt).toISOString(),
  }
  if (entry.finalStatus != null) hello.finalStatus = entry.finalStatus
  return hello
}

function trimToCap(entry: RunLiveEntry): void {
  const cap = bufferCapBytes()
  if (entry.approxBytes <= cap) return
  const droppedBefore = entry.droppedCount
  // 连同旧 truncated 标记一起丢，再压一枚携带累计数的新标记到头部。
  while (entry.approxBytes > cap * 0.75 && entry.frames.length > 0) {
    const head = entry.frames.shift()
    if (!head) break
    if (head.type === 'truncated') continue
    entry.droppedCount += 1
    entry.approxBytes -= frameBytes(head)
  }
  if (entry.droppedCount > 0) {
    const marker: RunLiveFrame = { type: 'truncated', dropped: entry.droppedCount }
    const existing = entry.frames[0]
    if (existing?.type === 'truncated') entry.frames.shift()
    entry.frames.unshift(marker)
  }
  // 水位事件（稳定性专项）：每 run 只 warn 一次，指标持续累计。
  if (entry.droppedCount > droppedBefore) {
    truncatedTotal.inc()
    if (!entry.truncationLogged) {
      entry.truncationLogged = true
      log.warn('run-live replay buffer truncated (raise DAGENTS_RUNLIVE_BUFFER_BYTES if frequent)', {
        runId: entry.runId,
        droppedTotal: entry.droppedCount,
        capBytes: cap,
      })
    }
  }
}

/** 结构帧 = 需 write-through 先落库后发帧的事件类型（R7 一致性模型）。 */
const isStructuralFrame = (frame: RunLiveFrame): boolean =>
  frame.type === 'nodeStart' || frame.type === 'nodeEnd' || frame.type === 'runEnd'

function emit(entry: RunLiveEntry, frame: RunLiveFrame, journal?: RunLiveJournalSink): void {
  // 服务端时间戳（2026-10-01 轨迹时间线）+ seq（2026-10-07 R7 全序）：
  // 单点收口打点——真实事件一律带入缓冲时刻与 per-run 单调序号，客户端
  // 把直播与回放事件摆上同一面墙钟/同一全序；truncated 是回放标记不是
  // 事件，不打。就地补字段：帧在各 tap 调用点现造现传，无共享引用。
  if (frame.type !== 'truncated') {
    frame.at = new Date().toISOString()
    frame.seq = ++entry.seqCounter
  }
  // 重开语义：runEnd 之外的任何帧都会唤醒已结束的条目（断点续跑同 runId）。
  if (entry.ended && frame.type !== 'runEnd' && frame.type !== 'truncated') {
    entry.ended = false
    entry.finalStatus = undefined
  }
  const deliver = (): void => {
    entry.frames.push(frame)
    entry.approxBytes += frameBytes(frame)
    entry.updatedAt = Date.now()
    trimToCap(entry)
    // 复制遍历：runEnd 送达时订阅方可能当场退订（路由关流）。
    for (const sub of [...entry.subscribers]) {
      try {
        sub(frame)
      } catch {
        /* 单个订阅方异常不波及其他 */
      }
    }
  }
  // 结构帧 write-through（R7 §3.4(b)）：先落库（journal INSERT 排进 per-run
  // 串行链）再发帧——落库失败也照发（journal 是持久层不是直播闸门，丢失
  // 由回放侧诚实呈现）。delta 帧 write-behind：入 journal-writer 微批缓冲
  // 后立即发帧。无 journal 挂点（旧装配/测试）行为不变。
  if (journal && isStructuralFrame(frame)) {
    journal.captureStructural(frame).then(deliver, deliver)
    return
  }
  if (journal && frame.type === 'delta') journal.captureDelta(frame)
  deliver()
}

/** IStreamDelta → 契约帧（显式映射，杜绝 contracts 反向依赖 workflow）。 */
function toDeltaFrame(
  node: { nodeId: string; nodeName: string },
  chunk: IStreamDelta,
): RunLiveFrame {
  const delta: RunLiveDelta =
    chunk.type === 'text'
      ? { type: 'text', text: chunk.text }
      : chunk.detail != null
        ? { type: 'activity', kind: chunk.kind, label: chunk.label, detail: chunk.detail }
        : { type: 'activity', kind: chunk.kind, label: chunk.label }
  return { type: 'delta', nodeId: node.nodeId, nodeName: node.nodeName, delta }
}

/** 腾条目额度：优先最旧已结束；否则最旧无订阅者。全忙（都有订阅者）时放行。 */
function evictForSlot(): void {
  if (entries.size < maxEntries()) return
  const pickOldest = (pred: (e: RunLiveEntry) => boolean): RunLiveEntry | null => {
    let found: RunLiveEntry | null = null
    for (const e of entries.values()) {
      if (pred(e) && (!found || e.updatedAt < found.updatedAt)) found = e
    }
    return found
  }
  const victim = pickOldest((e) => e.ended) ?? pickOldest((e) => e.subscribers.size === 0)
  if (victim) {
    entries.delete(victim.runId)
    evictedTotal.inc()
    log.warn('run-live entry evicted for slot (raise DAGENTS_RUNLIVE_MAX_RUNS if frequent)', {
      runId: victim.runId,
      entries: entries.size,
    })
  }
}

/** 取（或惰性创建）run 的发射入口。assembleWorkflowEngine 装配时调用一次。
 *  journal（R7 §3.4，design-recover）：run_node_journal 持久层挂点——结构帧
 *  先落库后发帧、delta 帧异步微批；缺省无持久层（行为与既有完全一致）。 */
export function forRunLive(
  runId: string,
  flowId: string,
  nodeTypeOf?: (nodeId: string) => string | null | undefined,
  journal?: RunLiveJournalSink,
  nodeNameOf?: (nodeId: string) => string | null | undefined,
): RunLiveTap {
  startSweeper()
  let entry = entries.get(runId)
  if (!entry) {
    evictForSlot()
    entry = {
      runId,
      flowId,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      frames: [],
      approxBytes: 0,
      droppedCount: 0,
      truncationLogged: false,
      ended: false,
      subscribers: new Set(),
      seqCounter: 0,
    }
    entries.set(runId, entry)
  }
  return {
    nodeStart: (n) => {
      emit(
        entry,
        {
          type: 'nodeStart',
          nodeId: n.nodeId,
          // 展示名优先取画布上的节点 label（宿主的 nodeNameOf：label ?? id）。引擎钩子
          // 给的 nodeName 是节点的类型注册名（startAgentflow），不该出现在终端段头；
          // 没注入解析器时（旧调用方 / 单测）照旧透传。
          nodeName: nodeNameOf?.(n.nodeId) || n.nodeName,
          nodeType: nodeTypeOf?.(n.nodeId) ?? null,
          // 2026-10-07 地基：per-node 实例序号（AD-R4）随帧透传——终端 stdin
          // 行 `nodeId[ordinal]` 与并发迭代插话寻址用；缺省 0。
          ...(n.ordinal != null ? { ordinal: n.ordinal } : {}),
        },
        journal,
      )
    },
    nodeEnd: (en) => {
      const durationMs = Math.max(
        0,
        (Date.parse(en.endedAt) || Date.now()) - (Date.parse(en.startedAt) || Date.now()),
      )
      const frame: RunLiveFrame = {
        type: 'nodeEnd',
        nodeId: en.nodeId,
        nodeName: nodeNameOf?.(en.nodeId) || en.nodeName,
        // 2026-10-07 地基：cached（种子命中跳过）作为独立帧终态（契约枚举
        // 追加，帧形状不变——console 双 builder 兼容）；rejected（工程决策
        // 9d，design-sharp §2.4）= 声明型超限拒绝的可重试黄警档。
        status:
          en.status === 'failed'
            ? 'failed'
            : en.status === 'cached'
              ? 'cached'
              : en.status === 'rejected'
                ? 'rejected'
                : 'done',
      }
      if (en.error) frame.error = en.error
      if (Number.isFinite(durationMs)) frame.durationMs = durationMs
      if (en.ordinal != null) frame.ordinal = en.ordinal
      emit(entry, frame, journal)
    },
    delta: (n, chunk) => {
      // 与 span-writer 同款噪音闸：空文本 / 空 label 且无 detail 的活动不发射。
      if (chunk.type === 'text' && chunk.text.length === 0) return
      if (chunk.type === 'activity' && chunk.label.length === 0 && chunk.detail == null) return
      emit(
        entry,
        toDeltaFrame({ nodeId: n.nodeId, nodeName: nodeNameOf?.(n.nodeId) || n.nodeName }, chunk),
        journal,
      )
    },
    finish: (status, stopReason) => {
      // 幂等：终态可能从多条路径收口（正常 settle + 异常 catch 兜底），
      // 已 ended 再 finish 直接吞掉，不重发 runEnd（重开由 emit 的非 runEnd 帧负责）。
      if (!entries.has(runId) || entry.ended) return
      entry.ended = true
      entry.finalStatus = status
      const frame: RunLiveFrame = { type: 'runEnd', status }
      if (stopReason != null) frame.stopReason = stopReason
      emit(entry, frame, journal)
    },
  }
}

export interface RunLiveAttachment {
  hello: RunLiveHello
  unsubscribe: () => void
}

/**
 * 订阅 run 的 live 帧。返回 null = 无条目（run 未知 / 网关重启过 / 保留期
 * 已过清扫回收）→ 调用方 404，客户端回退 node-spans 轮询渲染。
 *
 * 竞态安全（与 shell-registry attach 同构）：先挂缓冲订阅者再快照 replay，
 * 快照与正式订阅之间到达的帧进队列、快照后按序补投 —— 订阅瞬间结束的 run
 * 不会丢 runEnd（hello.ended 如实上报）。
 */
export function attachRunLive(
  runId: string,
  onFrame: (frame: RunLiveFrame) => void,
): RunLiveAttachment | null {
  const entry = entries.get(runId)
  if (!entry) return null
  if (entry.ended) {
    // 已结束：replay（含 runEnd）一次性交付，无需订阅。
    return { hello: helloOf(entry), unsubscribe: () => {} }
  }
  const queue: RunLiveFrame[] = []
  const buffering = (f: RunLiveFrame) => queue.push(f)
  entry.subscribers.add(buffering)
  const hello = helloOf(entry)
  entry.subscribers.delete(buffering)
  entry.subscribers.add(onFrame)
  for (const f of queue) onFrame(f)
  return {
    hello,
    unsubscribe: () => {
      entry.subscribers.delete(onFrame)
    },
  }
}

/** 清扫（导出供测试注入时钟与句柄谓词）。 */
export function sweepRunLive(
  now = Date.now(),
  hasExecution: (runId: string) => boolean = (runId) => executionRegistry.getByRun(runId) != null,
): void {
  for (const [runId, entry] of entries) {
    if (entry.ended) {
      if (now - entry.updatedAt > retainMs()) entries.delete(runId)
      continue
    }
    // 未结束但久无新帧且无执行句柄 → 强制收敛（chat 流式路径未显式 finish、
    // 异常退出的兜底）。有句柄的静默 run（HumanInput 挂起等应答）不碰。
    if (now - entry.updatedAt > idleEndMs() && !hasExecution(runId)) {
      const tap = forRunLive(runId, entry.flowId)
      tap.finish('unknown')
    }
  }
}

let sweeperStarted = false
function startSweeper(): void {
  if (sweeperStarted) return
  sweeperStarted = true
  const timer = setInterval(() => sweepRunLive(), sweepIntervalMs())
  timer.unref?.()
}

/** 测试隔离：清空全部条目并停清扫器（生产代码禁用）。 */
export function resetRunLiveForTest(): void {
  entries.clear()
}

/** 注册表水位快照（/metrics gauge 之外的可编程读取口）。 */
export function runLiveStats(): { entries: number; subscribers: number } {
  let subscribers = 0
  for (const e of entries.values()) subscribers += e.subscribers.size
  return { entries: entries.size, subscribers }
}
