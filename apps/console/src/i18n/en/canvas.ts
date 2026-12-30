/**
 * 画布词典：检查器参数标签 / 说明里以中文为源串的那一半（@dagents/workflow 注册表的
 * INodeParams；英文源串的中文在 i18n/zh.ts）+ 表单引擎自己的几句。注册表每一条两个方向
 * 都要有译名——词典卫生测试 §4 盯着，新增参数漏翻就红。
 */
export const canvas: Record<string, string> = {
  任务指令: 'Task instructions',
  思考档位: 'Thinking level',
  失败隔离: 'Isolate failure',
  指定为最终输出: 'Mark as final output',
  '上下文预算（字符）': 'Context budget (chars)',
  域名清单: 'Allowed domains',
  命令白名单: 'Allowed commands',
  运行时默认: 'Runtime default',
  '平台 Agent ID（UUID）': 'Platform agent ID (UUID)',
  '节点级任务指令，追加在 Agent 自身 instructions 之后':
    "Node-level task instructions, appended after the agent's own instructions",
  'Agent 自主工具循环的最大轮数；到上限即停，产出可能不完整。留空用 10':
    "Maximum rounds of the agent's autonomous tool loop; stops at the cap and the output may be incomplete. Leave empty for 10",
  '推理投入档位（CLI 即 --effort）。缺省用运行时默认；机械性的整理、改写用 low / medium 快得多也便宜得多，核查、推理类再往上调':
    "Reasoning effort (the CLI's --effort). Defaults to the runtime default; mechanical tidy-up and rewrites are much faster and cheaper on low / medium — go higher for verification and reasoning work",
  '可选 JSON Schema：要求 Agent 最终交付符合该结构的 JSON。三值裁决——合规收下（输出带 json 字段）/ 违规回喂修复 / 未交付追问；预算 3 次交互内仍不合规则节点诚实失败':
    "Optional JSON Schema: the agent's final delivery must be JSON of this shape. Three-way verdict — accepted (output carries a json field) / violations fed back for repair / nudged if not delivered; if still non-compliant within 3 interactions the node fails honestly",
  '开启后本节点失败只剪枝其下游分支，run 以 partial_success 收尾——不拖垮其他分支':
    "When on, this node's failure only prunes its downstream branch and the run ends as partial_success — other branches are unaffected",
  '开启后本节点输出压过「拓扑最深节点」默认，成为 run 的最终输出':
    'When on, this node\'s output overrides the "deepest node" default and becomes the run\'s final output',
  '采样随机性：0 最确定，越大越发散（常用 0–1）。留空用 0.7':
    'Sampling randomness: 0 is most deterministic, higher is more varied (0–1 is typical). Leave empty for 0.7',
  '可选 JSON Schema：要求只输出符合结构的 JSON（输出带 json 字段；做一轮格式修复重试；禁用流式）':
    'Optional JSON Schema: require JSON of this shape only (the output carries a json field; one format-repair retry; streaming disabled)',
  '本节点上下文总预算（字符，0=默认 131072）——常驻不裁，超限截上游输入（对账进 span）':
    'Total context budget for this node in characters (0 = default 131072) — resident content is never trimmed; upstream input is truncated when over (accounted in the span)',
  'JSON 字符串数组（如 ["api.github.com"]）——请求与重定向的每个目标域名必须在列；留空 = 未声明，起跑会被运行门拒绝':
    'JSON array of strings (e.g. ["api.github.com"]) — every target domain of the request and its redirects must be listed; empty = undeclared — the run gate will reject the run',
  '逐项并行度（默认 1 = 串行；2-8 各项独立并行，体内嵌套迭代自动回退串行）':
    'Per-item concurrency (default 1 = sequential; 2–8 runs items independently in parallel, nested iteration inside the body falls back to sequential)',
  '可选 JS 表达式（如 $input.approved === true）——每项完成后求值，真值即停止剩余项（「循环直到 X」，仍受上限保护）':
    'Optional JS expression (e.g. $input.approved === true) — evaluated after each item; a truthy value stops the remaining items ("loop until X", still capped)',
  '目标流程 id（打开目标画布，URL /workflows/<id>/canvas 中的 id）':
    'Target flow id (open the target canvas; the id in the URL /workflows/<id>/canvas)',
  '传给子流程的输入（支持模板变量）；留空透传上游输出':
    'Input passed to the subflow (template variables supported); empty passes the upstream output through',
  'JSON 字符串数组（如 ["git","rg"]）——声明后代码内可用 $exec(cmd, args) 执行白名单命令；留空 = $exec 不可用':
    'JSON array of strings (e.g. ["git","rg"]) — once declared, code can run allowlisted commands via $exec(cmd, args); empty = $exec unavailable',
  请选择: 'Select…',
  '从广场启用 Agent ↗': 'Enable an agent from the plaza ↗',
  'JSON 无效：{error}': 'Invalid JSON: {error}',
  // 画布顶栏「运行现场页」链接 / 节点工具条 ✎ 提示 / Webhook 示例地址 / 运行面板高级提示（2026-12-29 产品走查第 1 轮）
  '打开这次运行的现场页：终稿、产出清单、改动文件都在那里':
    'Open this run’s page: final output, deliverables and changed files live there',
  运行现场页: 'Run page',
  '编辑参数（双击节点同效）': 'Edit parameters (same as double-clicking the node)',
  '示例地址就是本控制台连接的网关（{origin}）；经反向代理或 Docker 对外暴露时换成实际地址。':
    'The example uses the gateway this console talks to ({origin}); behind a reverse proxy or a published Docker port, use the real address instead.',
  '高级：节点里可用 {{<节点id>.output}} 引用上游节点的产出':
    'Advanced: inside a node, use {{<node id>.output}} to reference an upstream node’s output',
}
