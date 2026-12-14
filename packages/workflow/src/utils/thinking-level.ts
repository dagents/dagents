/**
 * thinking-level.ts —— 节点思考档位的取值单源（案例盈利轮 R9）。
 *
 * 通路：节点输入 `thinkingLevel` → llmClient.chat 参数 → CLI 宿主的
 * `ExecOptions.thinkingLevel` → claude `--effort`。契约层早就有后两跳，
 * 此前工作流路径从不传，每个节点都在用运行时默认档——真机实测同一个约
 * 600 字的写作任务：默认档 268 秒 / 2.8 万输出 token 且报错，medium 22 秒 /
 * 2 千。档位是单期周期（也就是吞吐）最大的一根杠杆。
 *
 * 取值：'default' 或空 = 不传（运行时默认）；其余必须是契约 `ThinkingLevel`
 * 之一（大小写不敏感）。写错的值到这里就响亮失败——放行到 CLI 那头是
 * 参数错误，报出来更难读。HTTP provider 路径不认这个参数，宿主自行忽略。
 */
const THINKING_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

/**
 * Dagents 自己产出流程时，给 LLM / Agent 节点写的缺省思考档位。
 *
 * 依据（案例盈利轮 R9）：运行时默认档比 medium 慢一个数量级；案例模板的
 * 调研 / 撰稿 / 核查三类阶段在 medium 下 14 期质量在线，「一句话生成」本身
 * 也是读材料、出结构化文本（缺省档 214 秒对 medium 见 docs/case-profit.md）。
 * 内置模板的每个阶段都是这一类（读上游、产出结构化结果）。所以内置模板、
 * 智能体工厂、一句话生成、画布调色板新建的节点都显式写 medium。
 *
 * 边界：用户已有的流程不动（没有这个键 = 运行时默认）；长时间自主工具循环
 * （几小时的编码型 Agent）没有单独量过——要更深在节点上改 high。
 */
export const DEFAULT_THINKING_LEVEL = 'medium'

const THINKING_NODE_NAMES = new Set(['llmAgentflow', 'platformAgentAgentflow'])

/** 归一节点输入的思考档位：返回可下发的档位，或 undefined（= 运行时默认）。 */
export function resolveThinkingLevel(raw: unknown, nodeId: string): string | undefined {
  if (raw == null) return undefined
  const value = String(raw).trim().toLowerCase()
  if (value === '' || value === 'default') return undefined
  if (!THINKING_LEVELS.has(value)) {
    throw new Error(
      `节点「${nodeId}」的思考档位配置无效：${JSON.stringify(raw)}（可选 default / low / medium / high / xhigh / max）`,
    )
  }
  return value
}

/**
 * 给节点 data 补上产品缺省档位：LLM / Agent 节点且没有显式声明思考档位时写入；
 * 其余节点与已声明的原样返回。不改入参。
 *
 * 两种写法都认（引擎运行前 `mergedNodeInputs` 把平铺字段与嵌套 `inputs` 合并）：
 * 节点有 `inputs` 对象就写进去，没有就平铺在 data 上；任一处已声明都不动——
 * 显式写 `default`（运行时默认）是用户的选择。
 */
export function withDefaultThinkingLevel<T extends Record<string, unknown>>(data: T): T {
  if (!THINKING_NODE_NAMES.has(String(data.name ?? ''))) return data
  const raw = data.inputs
  const inputs =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  const declared = [inputs?.thinkingLevel, data.thinkingLevel].some(
    (level) => level != null && String(level).trim() !== '',
  )
  if (declared) return data
  if (inputs) return { ...data, inputs: { ...inputs, thinkingLevel: DEFAULT_THINKING_LEVEL } }
  return { ...data, thinkingLevel: DEFAULT_THINKING_LEVEL }
}
