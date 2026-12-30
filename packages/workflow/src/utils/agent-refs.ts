/**
 * Platform Agent node references inside a flow — the single reader for a
 * node's agent binding, independent of serialisation shape.
 *
 * Three shapes are in the wild: canonical canvas nodes (`type: 'customNode'`
 * with the agentflow name in `data.name` — what the canvas saves today), the
 * vendor shape (`type` IS the agentflow name), and flattened `data.<field>`
 * payloads. Used by the gateway before deleting an agent (any flow whose
 * Platform Agent node points at the agent blocks deletion) and wherever a
 * node's agent binding is read.
 */

const PLATFORM_AGENT = 'platformAgentAgentflow'

/** True for Platform Agent nodes in any of the stored shapes. */
export function isPlatformAgentNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false
  const n = node as { type?: unknown; name?: unknown; data?: unknown }
  const dataName = (n.data as { name?: unknown } | undefined)?.name
  return n.type === PLATFORM_AGENT || n.name === PLATFORM_AGENT || dataName === PLATFORM_AGENT
}

/**
 * The agent a Platform Agent node is bound to, or `undefined` when unbound.
 * `data.inputs.agentId` wins over flattened `data.agentId`; both are checked
 * because serialisations differ.
 */
export function readNodeAgentId(node: unknown): string | undefined {
  if (!node || typeof node !== 'object') return undefined
  const data = (node as { data?: unknown }).data
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  const inputs = d.inputs
  const fromInputs =
    inputs && typeof inputs === 'object' ? (inputs as Record<string, unknown>).agentId : undefined
  const candidate = fromInputs ?? d.agentId
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : undefined
}

/**
 * Return the canvas node instance ids of Platform Agent nodes that reference
 * `agentId`.
 */
export function findAgentReferences(flowData: unknown, agentId: string): string[] {
  if (!flowData || typeof flowData !== 'object') return []
  const nodes = (flowData as { nodes?: unknown }).nodes
  if (!Array.isArray(nodes)) return []

  const matched: string[] = []
  for (const n of nodes) {
    if (!isPlatformAgentNode(n)) continue
    const id = (n as { id?: unknown }).id
    if (readNodeAgentId(n) === agentId && typeof id === 'string') matched.push(id)
  }
  return matched
}
