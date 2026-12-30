/**
 * run-gate-rejection.ts —— 起跑被运行门拒绝时，把网关的整份信封翻成「是什么 + 怎么修 + 去哪改」
 * （产品经理走查第 1 轮 P1-2，2026-12-29）。
 *
 * 网关的拒绝信封早就带齐了修法——权限 400 带 `nodes`（要改的节点）与 `hint`（怎么改）、拓扑
 * 422 带逐条 `errors`（带节点定位）、预算 402 带 `code`——但首页起跑失败只取了 `error`
 * 一句：「存在未声明 allowedDomains 的 HTTP 节点（网关已启用 enforce 策略）」，没有节点、
 * 没有修法、没有入口。这里单源产出四样东西：一句话、修法、要改的节点、直达画布的链接
 * （只有一个节点时带 `?node=`，画布会直接打开它的检查器）。带 `code` 的拒绝仍走
 * `explainGatewayRejection`（预算 / 并发的人话在那边）。
 */
import type { TopologyError } from '@dagents/workflow'
import { explainGatewayRejection } from './gateway-error-explain'
import { explainTopologyIssues } from './topology-explain'

export interface RunGateRejection {
  /** 给用户看的一句（已过 t()）。 */
  text: string
  /** 网关随信封给的修法（权限声明那类）；没有 → null。 */
  hint: string | null
  /** 逐条诊断（拓扑 422）的人话；其它拒绝为空数组。 */
  details: string[]
  /** 要改的节点 id（去重）；拓扑错误与权限声明都算。 */
  nodes: string[]
  /** 「要改的节点：a、b」一句（已过 t()；首页没有流程文档，只能给 id）；没有 → null。 */
  nodeText: string | null
  /** 直达画布——**只在有节点要改时**：一个 → `?node=<id>`（画布直接打开它的检查器），多个 → 画布本身；
   *  预算 / 并发那类不是流程的问题，不给「去画布修」（去了也没得改，文案里已说了去处）。 */
  canvasHref: string | null
  /** 已知 code 时折叠的网关原文；认不出的 code / 无 code 为 null（原文就是正文）。 */
  technical: string | null
}

interface RejectionBody {
  success?: boolean
  error?: string
  code?: string
  hint?: unknown
  nodes?: unknown
  errors?: unknown
  [k: string]: unknown
}

export function canvasFixHref(flowId: string, nodes: string[]): string {
  const base = `/workflows/${encodeURIComponent(flowId)}/canvas`
  return nodes.length === 1 ? `${base}?node=${encodeURIComponent(nodes[0]!)}` : base
}

export function explainRunGateRejection(args: {
  flowId: string
  status: number
  body: RejectionBody | null
  /** 节点 id → 画布上的名字（首页没有流程文档时退回 id）。 */
  nodeLabel?: (id: string) => string
  t: (key: string, params?: Record<string, string | number>) => string
}): RunGateRejection {
  const { flowId, status, body, t } = args
  const nodeLabel = args.nodeLabel ?? ((id: string) => id)
  const coded = body?.code
    ? explainGatewayRejection(
        { status, code: body.code, error: body.error, data: body.data ?? body.budget },
        t,
      )
    : null
  const text = coded?.text ?? body?.error ?? t('运行失败（HTTP {status}）', { status })
  const hint = typeof body?.hint === 'string' && body.hint.trim() ? body.hint : null

  const rawErrors = Array.isArray(body?.errors) ? (body.errors as unknown[]) : []
  const issues = rawErrors
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .map(
      (e) =>
        ({
          code: typeof e.code === 'string' ? e.code : 'unknown',
          message: typeof e.message === 'string' ? e.message : '',
          severity: 'error',
          ...(typeof e.node === 'string' ? { node: e.node } : {}),
          ...(typeof e.edge === 'string' ? { edge: e.edge } : {}),
        }) as TopologyError,
    )
  const details = issues.length
    ? explainTopologyIssues(issues, { nodeLabel, t })
    : rawErrors.filter((e) => typeof e === 'string').map((e) => e as string)

  const nodes = [
    ...new Set([
      ...(Array.isArray(body?.nodes)
        ? (body.nodes as unknown[]).filter((n): n is string => typeof n === 'string')
        : []),
      ...issues.map((i) => i.node).filter((n): n is string => !!n),
    ]),
  ]
  return {
    text,
    hint,
    details,
    nodes,
    nodeText:
      nodes.length > 0
        ? t('要改的节点：{nodes}', { nodes: nodes.map(nodeLabel).join('、') })
        : null,
    canvasHref: flowId && nodes.length > 0 ? canvasFixHref(flowId, nodes) : null,
    technical: coded?.technical ?? null,
  }
}
