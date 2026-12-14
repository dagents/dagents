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
