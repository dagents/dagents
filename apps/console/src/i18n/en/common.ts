/**
 * 英文词典 — 核心界面（侧栏 / 导航 / 首页 / composer / 目录选择）。
 * key 为现有中文文案（自然键）；zh-CN 模式直接显示 key，无需中文词典。
 */

export const common = {
  // ── 侧栏 ──
  '新建对话': 'New chat',
  '搜索…': 'Search…',
  '搜索或跳转': 'Search or jump to',
  '显示更多': 'Show more',
  '展开侧栏': 'Expand sidebar',
  '折叠侧栏': 'Collapse sidebar',
  '删除目录': 'Delete directory',
  '目录名称': 'Directory name',
  '重命名': 'Rename',
  删除: 'Delete',
  '删除中…': 'Deleting…',
  详情: 'Details',
  设置: 'Settings',
  概览: 'Overview',
  技能: 'Skills',
  '本机模式 — 无需登录': 'Local mode — no login',
  本地工作台: 'Local workbench',
  本机模式: 'Local mode',

  // ── 导航（nav.ts 的 label 经 t() 包裹） ──
  Agent: 'Agents',
  Flow: 'Flows',
  Daemon: 'Daemons',

  // ── 首页 ──
  '选择项目目录，输入指令，Agent 会理解你的意图并执行。':
    'Pick a project directory and type an instruction — the agent will understand and execute.',
  '开始前，请先添加一个项目目录': 'Add a project directory to get started',
  'DAgent 需要知道在哪里运行 Agent。添加一个本地目录即可开始对话。':
    'DAgent needs to know where to run agents. Add a local directory to start chatting.',
  '浏览本地目录…': 'Browse local directory…',
  '或前往目录管理页 →': 'Or open directory management →',
  '创建 Agent': 'Create an agent',
  '开始对话 ': 'Start chatting',
  '请先添加项目目录': 'Please add a project directory first',
  '等待选择…': 'Waiting for selection…',

  // ── Composer ──
  '发送消息…（输入 @ 触发命令）': 'Send a message… (type @ for commands)',
  '打开导航': 'Open navigation',
  '关闭导航': 'Close navigation',
  '选择 ↑↓ · 确认 Tab · 关闭 Esc': 'Navigate ↑↓ · Confirm Tab · Close Esc',

  // ── 目录选择器 ──
  '自动选择': 'Auto select',
  未绑定: 'Not bound',

  // ── 相对时间 ──
  刚刚: 'now',

  // ── 通用状态 ──
  空闲: 'Idle',
  运行中: 'Running',
  已完成: 'Completed',
  失败: 'Failed',
  复制: 'Copy',
  已复制: 'Copied',
  取消: 'Cancel',
  保存: 'Save',
  刷新: 'Refresh',

  // ── 建议卡片 ──
  // ⚠️ @workflow 前缀必须原样保留：onPick 发送的是翻译后文本，前缀丢了
  // 命令解析（parseCommand）就匹配不上生成管线。

  // ── 侧栏补充 ──
  '加载中…': 'Loading…',

  // ── @ 命令菜单 ──

  // ── 主题/通知/搜索/悬浮窗 ──
  跟随系统: 'Follow system',
  浅色: 'Light',
  深色: 'Dark',
  '主题：{label}（点击切换 · Shift+点击跟随系统）': 'Theme: {label} (click to toggle · Shift+click for system)',
  '切换主题，当前：{label}': 'Toggle theme, current: {label}',
  通知: 'Notifications',
  '关闭通知': 'Close notification',
  '{n} 步骤': '{n} steps',
  思考中: 'Thinking',
  思考: 'Thought',
  '打开聊天': 'Open chat',
  聊天: 'Chat',
  关闭: 'Close',
  '实时连接断开，回退到轮询': 'Live connection lost — falling back to polling',
  '选择目录与 Agent，发送消息即可触发任务': 'Pick a directory and agent, then send a message to trigger a task',

  // ── 2026-08-26 全站 UX 优化新增词条 ──
  '页面不存在或已被移动。': 'This page does not exist or has been moved.',
  '返回上一页': 'Go back',
  '查看 Daemon': 'View Daemons',


// ── Workflow-First IA（PRD docs/prd-workflow-first.md，2026-08-29）──
'工作流': 'Workflows',
// FR-08（PRD）：主导航门面补译 —— 此前切 EN 后导航混排
// “Workflow / 智能体 / Skills / 守护进程”
'智能体': 'Agents',
'守护进程': 'Daemons',
'已取消': 'Cancelled',
'运行历史': 'Run history',
'主导航': 'Main navigation',
'最近对话': 'Recent chats',
'暂无最近对话': 'No recent chats',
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
'例如：claude a 做需求规划，claude b 做开发，最后审查': 'e.g. claude a plans, claude b develops, then review',
'生成中（CLI 实跑可能需要 1-3 分钟）…': 'Generating (a real CLI run may take 1–3 min)…',
'生成后自动进入画布，可继续编辑节点与连线。': 'You land on the canvas afterwards to refine nodes and edges.',
'生成并进入画布': 'Generate & open canvas',
'生成失败（HTTP {status}）': 'Generation failed (HTTP {status})',
'未生成有效的流程节点，请换一种描述重试': 'No valid nodes generated — try another description',

// ── 2026-09-04 像素级设计修复（PX-S01 技能库工具栏）──
'添加目录': 'Add directory',

// ── 2026-09-06 外观与语言设置（侧栏切换移入设置页）──
'通用': 'General',
'外观与语言': 'Appearance & language',
'主题': 'Theme',
'界面主题': 'Interface theme',
'浅色 / 深色 / 跟随系统；全站即时生效并跨刷新保留': 'Light / dark / follow system — applies site-wide instantly and survives refresh',
'语言': 'Language',
'界面语言': 'Interface language',
'切换全站文案语言，即时生效（未翻译词条回退中文）': 'Switch UI copy site-wide, instant (untranslated keys fall back to Chinese)',

  // ── 2026-09-17 补译（扫描测试补齐的缺项）──
  '返回首页': 'Back to home',
  '人工确认节点': 'Human confirmation nodes',
  '（待选择）': '(pick one)',
  '另有 {n} 个提示含模板变量或为空 —— 其答案需走聊天运行路径': '{n} other prompt(s) contain template variables or are empty — answer them via the chat run path',
  '未检测到任何 CLI 运行时，也未配置 LLM Provider —— LLM/Agent 节点将无法运行': 'No CLI runtime detected and no LLM provider configured — LLM/Agent nodes will not run',
  '去设置': 'Open settings',
  '不再提示': "Don't show again",
  '重跑': 'Rerun',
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

  // ── 终端（ShellTerminal / 浏览器里的真终端）──
  '终端': 'Terminal',
  '正在连接…': 'Connecting…',
  '正在启动 shell…': 'Starting shell…',
  '主目录': 'Home directory',
  '新会话的工作目录': 'Working directory for new sessions',
  '会话进行中': 'Session live',
  '会话已结束': 'Session ended',
  '连接断开': 'Connection lost',
  '终端连接失败': 'Terminal connection failed',
  '重连': 'Reconnect',
  '新开会话': 'New session',
  '在项目目录打开终端': 'Open terminal in project directory',
  '终端标签': 'Terminal tabs',
  '关闭终端标签': 'Close terminal tab',
  '新开终端标签': 'New terminal tab',
  '新开终端标签（与当前标签同目录）': 'New terminal tab (same directory as current)',
  '交互式会话': 'Interactive session',

  // ── 2026-09-19 设计走查补齐（真实缺口；注意 en 词典存在不带引号的中文键，
  // 正则扫描需同时匹配两种形态，勿再误报大面积缺失）──
  '无': 'None',
  '今天': 'Today',
  '已保存': 'Saved',
  '预览': 'Preview',
  '图标': 'Icon',
  '分类': 'Category',
  '内容': 'Content',
  '准备中': 'Preparing',
  '收尾中': 'Finalizing',
  '正在执行': 'Executing',
  '产出': 'Output',

  // ── 2026-10-04 稳定性专项：错误边界文案 ──
  '此区域渲染出错': 'This section failed to render',
  '画布渲染出错': 'Canvas rendering error',
  '页面出了点问题': 'Something went wrong',
  '渲染这个页面时发生错误。其余界面不受影响，可重试或返回首页。':
    'An error occurred while rendering this page. The rest of the app is unaffected — retry or go back home.',
  '回到首页': 'Back to home',
} as const
