/**
 * 英文词典 — 原 Chat 界面模块词典。Chat 会话面 2026-11 退役后会话相关词条
 * 已删除；文件名与导出名（`chat`）沿用，现收录：画布运行 / 旁观 / 结果面板 /
 * 运行终端 / 可操作终端词条，命令面板、快捷键说明，以及若干跨模块共用的
 * 公共词条。key 为现有中文文案（自然键）；与 common.ts 重复的词条（如
 * 保存/取消/复制）不在此重复维护。
 */
export const chat: Record<string, string> = {
  // ── 跨模块共用（原 chat-detail / 上下文面板 / 选择器族留下的公共词条） ──
  '未知错误': 'Unknown error',

  // ── command-palette（命令面板） ──
  '命令面板': 'Command palette',
  '搜索页面或操作…': 'Search pages or actions…',
  '搜索命令': 'Search commands',
  '没有匹配的命令': 'No matching commands',
  '导航': 'Navigate',
  '选择': 'Select',
  '开合面板': 'Toggle palette',
  '跳转': 'Go to',
  '页面': 'Pages',

  // ── keyboard-shortcuts（快捷键说明） ──
  '键盘快捷键': 'Keyboard shortcuts',
  '搜索和导航（命令面板）': 'Search and navigate (command palette)',
  '显示快捷键帮助': 'Show keyboard shortcuts help',
  '关闭弹窗 / 菜单': 'Close dialog / menu',
  '前往首页': 'Go to Home',
  '前往 Agent': 'Go to Agents',
  '前往 Flow': 'Go to Flows',
  '前往设置': 'Go to Settings',
  '全局': 'Global',
  '按': 'Press',
  '随时打开此面板': 'anytime to open this panel',

  // ── 画布运行 ──
  '运行完成 · {n}s': 'Run finished · {n}s',
  '▶ 再次运行': '▶ Run again',
  '▶ 重试运行': '▶ Retry run',
  '在画布上运行此工作流，节点将实时显示执行进度': 'Run this workflow on the canvas — nodes show live execution progress',

  // ── 画布旁观入口 ──
  '运行完成': 'Run finished',
  '运行失败': 'Run failed',

  // ── 画布运行输入/结果面板 ──
  '运行输入': 'Run input',
  '描述这次要做的事，它会作为任务的起点交给第一个节点':
    'Describe what to do this time — it is handed to the first node as the starting point',
  '高级：节点里可用 {{<节点id>.output}} 引用上游节点的产出':
    'Advanced: a node can reference an upstream node’s output via {{<nodeId>.output}}',
  '开始运行': 'Start run',
  '运行结果': 'Run results',
  '运行结果（{n}）': 'Results ({n})',
  '未执行任何节点': 'no node was executed',
  '查看每个节点的执行状态与产出': 'Inspect per-node status and output',

  // ── 异步运行/失败即时检测 ──
  '启动失败 · {reason}': 'Failed to start · {reason}',
  '启动失败：{reason}': 'Failed to start: {reason}',
  '运行失败 · {n}s': 'Run failed · {n}s',
  '运行失败 · {node}': 'Run failed · {node}',
  '运行失败 — 详见「运行结果」面板中红色节点': 'Run failed — see the red node in the results panel',
  '节点 {node} 失败 — 展开运行结果查看详情': 'Node {node} failed — expand results for details',
  '已取消 · {n}s': 'Cancelled · {n}s',

  // ── 运行目录选择 ──
  '（无目录 — Agent 在网关目录运行）': '(no directory — agents run in the gateway dir)',
  'Agent 将在所选项目目录中读写文件、执行命令': 'Agents will read/write files and run commands inside the selected project',

  // ── 结果面板 v2 ──
  '原始数据': 'Raw data',
  '（执行中…）': '(running…)',
  'token 用量（输入/输出）': 'Token usage (input/output)',
  '执行活动': 'Activity',

  '此运行早于全量过程采集（2026-09-06 之前）—— 终端视图显示摘要级内容': 'This run predates full process capture (before 2026-09-06) — the terminal view shows summary-level content only',
  '查看全文': 'View full text',
  '查看全文：{title}': 'View full text: {title}',
  // 全屏查看器的「原文 / 渲染」切换（Markdown 正文，2026-12-26）
  原文: 'Raw text',
  渲染: 'Rendered',

  // ── 结果面板终端视图（2026-09-06 run-terminal）──
  '结果视图': 'Result view',
  '摘要': 'Summary',
  '终端': 'Terminal',
  '以终端形式查看完整过程（thinking/工具调用/输出全文）':
    'View the full process as a terminal (thinking / tool calls / full outputs)',
  '运行终端': 'Run terminal',
  '回到最新': 'Jump to latest',
  '复制本段过程实录': 'Copy section transcript',

  // ── 可操作终端：stdin 行（2026-09-08 run-message）──
  '该运行不可插话 — 仅 CLI Agent 执行支持运行中输入':
    'This run cannot receive input — only CLI Agent executions accept mid-run input',
  '（当前没有运行中的 CLI 节点）': '(no CLI node currently running)',
  '已送达 {node}': 'Delivered to {node}',
  '节点已结束，消息未送达': 'Node already finished — message not delivered',
  '当前执行路径不支持运行中插话': 'This execution path does not support mid-run input',
  '发送失败': 'Send failed',
  '对运行中的 Agent 补一句话（Enter 发送）…': 'Say something to the running agent (Enter to send)…',
  '插话目标节点': 'Input target node',
  '运行中插话': 'Mid-run input',

  // ── 执行卡 / 结果面板的权限受限标注 ──
  '疑似权限受限': 'Possible permission refusal',

  // ── 运行面板：添加项目目录 ──
  '添加项目目录失败': 'Failed to add project directory',
}
