/**
 * 英文词典 — 跨模块共用词条（应用壳 / 导航 / 空态入口 / 运行动作 / 错误边界）。
 * key 为现有中文文案（自然键）；zh-CN 模式直接显示 key，无需中文词典。
 *
 * 词典 spread 合并、同名键静默覆盖 —— 一个 key 只能在一个词典里出现
 * （i18n-dict-hygiene.test.ts 把守）。模块专属词条放各自词典，别往这里加。
 */

export const common: Record<string, string> = {
  // ── 应用壳（侧栏 / ⌘K 面板） ──
  '搜索…': 'Search…',
  '搜索或跳转': 'Search or jump to',
  '展开侧栏': 'Expand sidebar',
  '折叠侧栏': 'Collapse sidebar',
  '删除目录': 'Delete directory',
  '目录名称': 'Directory name',
  '重命名': 'Rename',
  '删除': 'Delete',
  '删除中…': 'Deleting…',
  '详情': 'Details',
  '设置': 'Settings',
  '概览': 'Overview',
  '技能': 'Skills',
  '打开导航': 'Open navigation',
  '关闭导航': 'Close navigation',
  '加载中…': 'Loading…',

  // ── 主导航（nav.ts 的 label 经 t() 包裹） ──
  '工作流': 'Workflows',
  '智能体': 'Agents',
  '主导航': 'Main navigation',
  // 英文源串：用量表「Flow」列头（zh.ts 把它映射回「工作流」）
  Flow: 'Flow',

  // ── 通用状态与动作 ──
  '刚刚': 'now',
  '运行中': 'Running',
  '已完成': 'Completed',
  '失败': 'Failed',
  '已取消': 'Cancelled',
  '复制': 'Copy',
  '已复制': 'Copied',
  '取消': 'Cancel',
  '保存': 'Save',
  '已保存': 'Saved',
  '刷新': 'Refresh',
  '关闭': 'Close',
  '重跑': 'Rerun',
  '无': 'None',
  '预览': 'Preview',
  '图标': 'Icon',
  '分类': 'Category',
  '内容': 'Content',
  '产出': 'Output',

  // 成本口径（运行页 / 画布结果面板共用）
  '未计价': 'Unpriced',
  '有 token 用量但单价未知': 'Tokens were used but the unit price is unknown',
  // run 通知（应用壳通配订阅：任何 run 的终态 / 等待输入）
  '✅ 工作流运行完成': '✅ Workflow run completed',
  '❌ 工作流运行失败': '❌ Workflow run failed',
  '⏸ 工作流等待输入': '⏸ Workflow awaiting input',
  '运行 {id} {label}': 'Run {id} {label}',
  '运行 {id} 等待输入': 'Run {id} is awaiting input',
  '预算超限停机': 'Stopped: budget exceeded',

  // ── 主题 ──
  '跟随系统': 'Follow system',
  '浅色': 'Light',
  '深色': 'Dark',
  '通知': 'Notifications',
  '通知消息': 'Notification toasts',
  '关闭通知': 'Close notification',
  '思考': 'Thought',

  // ── Flows 工作台空态四入口（flows-empty-hero）与一句话生成 ──
  '把你的 Agent 团队编成一条流程': 'Turn your agent team into a pipeline',
  '本地 CLI 执行 · 多 Agent 并行 · 运行可旁观': 'Local CLI execution · multi-agent parallel · observable runs',
  'AI 组队': 'Build an agent team',
  '圈选智能体，AI 生成协作方案': 'Pick your agents, AI drafts the collaboration plan',
  '从模板开始': 'Start from a template',
  '内置多 Agent 模板，一键启用': 'Built-in multi-agent templates, one click to enable',
  '一句话生成': 'Generate in one sentence',
  '描述目标，自动编排画布': 'Describe the goal, the canvas is orchestrated for you',
  '空白画布': 'Blank canvas',
  '从零搭建节点与连线': 'Build nodes and edges from scratch',
  '内置模板': 'Built-in templates',
  '一句话生成工作流': 'Generate a workflow in one sentence',
  '描述你要的流程': 'Describe the workflow you want',
  '例如：调研三个竞品的定价策略，给我一份对比报告':
    'e.g. Research how three competitors price their plans and give me a comparison report',
  // 说需求 → 直接出结果（2026-12-26）：生成后用这句话直接起跑，落到运行现场页
  '生成并运行': 'Generate & run',
  '只生成，先看画布': 'Generate only — open the canvas',
  '正在起跑…': 'Starting…',
  '流程已生成，正在起跑…': 'Workflow generated — starting the run…',
  '流程已生成，但没能自动起跑：{reason} —— 已带你到画布，可调整后手动运行':
    'The workflow was generated but could not start: {reason} — you are in the canvas; adjust it and run it manually',
  '生成失败（HTTP {status}）': 'Generation failed (HTTP {status})',
  '未生成有效的流程节点，请换一种描述重试': 'No valid nodes generated — try another description',
  '添加目录': 'Add directory',

  // ── 设置 · 外观与语言 ──
  '通用': 'General',
  '外观与语言': 'Appearance & language',
  '主题': 'Theme',
  '界面主题': 'Interface theme',
  '浅色 / 深色 / 跟随系统；全站即时生效并跨刷新保留': 'Light / dark / follow system — applies site-wide instantly and survives refresh',
  '语言': 'Language',
  '界面语言': 'Interface language',
  '切换全站文案语言，即时生效（未翻译词条回退中文）': 'Switch UI copy site-wide, instant (untranslated keys fall back to Chinese)',

  // ── 运行输入 / 人工确认节点预供答案 ──
  '人工确认节点': 'Human confirmation nodes',
  '（待选择）': '(pick one)',
  '另有 {n} 个提示含模板变量或为空，无法在运行前预填 —— 运行到这些节点时会挂起，在运行面板里应答后继续':
    '{n} other prompt(s) contain template variables or are empty and can’t be pre-filled — the run suspends at those nodes; answer in the run panel to continue',
  '用相同输入重跑（可修改后提交）': 'Rerun with the same input (editable before submit)',
  '从此处继续': 'Continue from here',
  '跳过 {n} 个节点': 'skip {n} nodes',
  '跳过 {n} 个已完成节点，从失败处继续': 'Skip {n} completed nodes and continue from the failure point',
  '已从断点继续 —— 跳过 {n} 个已完成节点': 'Resumed from checkpoint — skipped {n} completed nodes',
  '流程已修改，旧断点失效 —— 已改为全新运行': 'Flow topology changed, the old checkpoint is stale — starting a fresh run instead',
  '输入答案后继续': 'Type an answer to continue',
  '继续运行': 'Continue run',
  '提交答案失败': 'Failed to submit answer',
  '⏸ 待输入': '⏸ Awaiting input',
  '停止': 'Stop',
  '停止失败': 'Failed to stop',
  '已请求停止，等待运行收敛…': 'Stop requested — waiting for the run to settle…',
  '中止本次运行': 'Abort this run',

  // ── 首次运行环境自检（first-run-readiness） ──
  '未检测到任何 CLI 运行时，也未配置 LLM Provider —— LLM/Agent 节点将无法运行': 'No CLI runtime detected and no LLM provider configured — LLM/Agent nodes will not run',
  'Dagents 正运行在 Docker 容器里：容器内没有 CLI 运行时，也没有配置 LLM Provider。在「设置」里添加一个 LLM Provider 就能开始；想用 CLI 模式请看 README 的 Docker 一节':
    'Dagents is running in a Docker container: there is no CLI runtime inside it and no LLM provider configured. Add an LLM provider in Settings to get started; for CLI mode see the Docker section of the README.',
  '去设置': 'Open settings',
  '不再提示': "Don't show again",

  // ── 404 / 错误边界 ──
  '页面不存在或已被移动。': 'This page does not exist or has been moved.',
  '返回上一页': 'Go back',
  '返回首页': 'Back to home',
  '回到首页': 'Back to home',
  '此区域渲染出错': 'This section failed to render',
  '画布渲染出错': 'Canvas rendering error',
  '页面出了点问题': 'Something went wrong',
  '渲染这个页面时发生错误。其余界面不受影响，可重试或返回首页。':
    'An error occurred while rendering this page. The rest of the app is unaffected — retry or go back home.',
}
