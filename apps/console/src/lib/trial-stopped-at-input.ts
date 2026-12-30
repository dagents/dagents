/**
 * trial-stopped-at-input.ts —— 「试运行停在等待输入」的判据（2026-12-31 产品经理走查
 * 第 3 轮 P2-3）。
 *
 * 试运行没有应答语义：撞上没预供答案的 HumanInput 时，网关把这次试运行直接收敛为
 * stopped，并把挂起节点的 span 标 stopped、写明原因（`routes/workflow-trial.ts`）。
 * 此前它落 awaiting_input——面板「待输入」永远挂着、节点一直「执行中」计时、顶栏按钮
 * 全禁用，而出不了应答。现在运行是「已停止」，光看状态词不知道为什么停：画布的试运行
 * 标记条据此补一句「停在哪个节点、接下来怎么试」。
 */
import type { RunNodeSpan } from './node-spans'

/**
 * 这次试运行是不是停在 HumanInput；是则返回那个节点在画布上的名字（没有 label 退回
 * 节点 id），否则 null。只认试运行 + stopped + 一个 stopped 的人审节点。
 */
export function trialStoppedAtInputNode(
  spans: readonly RunNodeSpan[],
  runState: string,
  trialActive: boolean,
): string | null {
  if (!trialActive || runState !== 'stopped') return null
  const span = spans.find((s) => isHumanInputType(s.nodeType) && s.status === 'stopped')
  if (!span) return null
  return span.nodeLabel?.trim() || span.nodeId
}

/** span 的 nodeType 是节点的 `data.name`（画布手搭 / e2e 是 `humanInputAgentflow`），
 *  生成器产物归一后是 `humanInput`——两种都认。 */
function isHumanInputType(nodeType: string | null): boolean {
  return nodeType === 'humanInput' || nodeType === 'humanInputAgentflow'
}
