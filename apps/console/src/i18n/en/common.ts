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
  // 运行通知的应用内 toast 也可点（2026-12-31 产品经理走查第 2 轮 P2-1）
  '查看结果': 'View result',
  '❌ 工作流运行失败': '❌ Workflow run failed',
  '⏸ 工作流等待输入': '⏸ Workflow awaiting input',
  '运行 {id} {label}': 'Run {id} {label}',
  '运行 {id} 等待输入': 'Run {id} is awaiting input',
  // 通知正文查得到流程名时用名字（2026-12-28）
  '「{name}」{label}': '“{name}” {label}',
  '「{name}」等待输入': '“{name}” is awaiting input',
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
  // 一句话生成失败的人话层（lib/generate-failure-explain，2026-12-31 产品经理走查第 2 轮 P3-6）
  '本机没有可用的 CLI 运行时，也没配 LLM Provider——模型根本没被调用。配好任一个再试。':
    'No usable CLI runtime and no LLM Provider configured — the model was never called. Set up either one and try again.',
  '模型这次没答上来（限流 / 超时 / 登录态过期都可能）——稍等一下重试；反复失败就去「CLI 运行时」页看状态。':
    'The model did not answer this time (rate limit, timeout or an expired login are all possible) — wait a moment and retry; if it keeps failing, check the “CLI runtimes” page.',
  '模型答了，但画不出可用的流程。试试把需求说具体一点：分几步、每步做什么、最后交什么。例如「先搜某主题的最新资料，再整理成对比表，最后写成一份报告」。':
    'The model answered but could not produce a usable workflow. Try being more specific: how many steps, what each does, what gets delivered. For example: “First search the latest sources on a topic, then organize them into a comparison table, and finally write it up as a report.”',
  '生成的流程太大被截断了——把需求拆小一点，或分成两个工作流。':
    'The generated workflow was too large and got truncated — narrow the request or split it into two workflows.',
  // 一句话生成对话框的提交前预警（产品经理走查第 3 轮 P1：没有模型时生成一定失败）
  '本机没有可用的 CLI 运行时，也没配 LLM Provider——现在生成一定失败。先装好 CLI 或配一个 LLM Provider。':
    'No usable CLI runtime and no LLM Provider on this machine — generation will fail right now. Install a CLI or configure an LLM Provider first.',
  '容器里没有 CLI 运行时，也没配 LLM Provider——现在生成一定失败。先在「设置」里配一个 LLM Provider。':
    'The container has no CLI runtime and no LLM Provider configured — generation will fail right now. Configure an LLM Provider in Settings first.',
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
  '流程已修改，旧断点失效 —— 已改为全新运行': 'Workflow topology changed, the old checkpoint is stale — starting a fresh run instead',
  '输入答案后继续': 'Type an answer to continue',
  '这是这次运行的输入：流程里的第一个节点会收到它':
    'This is the input for this run — the first node of the workflow receives it',
  '高级：在输入里引用别的东西': 'Advanced: reference other things in the input',
  '可用 {{start.input}} 引用运行输入；节点里可用 {{<节点id>.output}} 引用上游节点的产出':
    'Use {{start.input}} to reference the run input; inside nodes use {{<node id>.output}} to reference an upstream node’s output',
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
  // 运行失败的人话层（lib/run-error-explain.ts，2026-12-28）
  '技术细节': 'Technical details',
  '查看 CLI 运行时': 'CLI runtimes',
  '本机没有找到 {name} 命令行': 'The {name} command was not found on this machine',
  '这个节点靠本机的 {name} CLI 执行（Agent 节点，或没配 Provider 时 LLM 节点的兜底），而网关在 PATH 上找不到它。装好并登录后再运行；或者改走 HTTP 模型服务——在「设置」里配一个 Provider。':
    'This node runs through the local {name} CLI (Agent nodes, or LLM nodes when no Provider is configured), and the gateway cannot find it on PATH. Install it and sign in, then run again — or switch to an HTTP model service by adding a Provider in Settings.',
  '模型账户被限速': 'The model account is being rate-limited',
  '同一时间段请求太多（并行的运行、或你正在用的交互会话也在挤同一个账户）。稍等再试，或把并行数降下来；CLI 模式会自动重试几次，重试耗尽才会停在这里。':
    'Too many requests in a short window (parallel runs, or an interactive session sharing the same account). Wait a moment and retry, or lower the parallelism; CLI mode retries a few times on its own and only stops here once those retries are used up.',
  '模型账户额度不足或已欠费': 'The model account is out of quota or in arrears',
  '到模型服务的控制台看一下余额 / 用量；CLI 模式是订阅或账户额度，HTTP 模式是 Provider 的密钥额度。':
    'Check the balance / usage on the model service console; in CLI mode it is the subscription or account quota, in HTTP mode the Provider key’s quota.',
  '{name} CLI 还没登录，或登录已失效': 'The {name} CLI is not signed in, or its session has expired',
  '在终端里跑一次 {name} 完成登录（或 claude /login），再重新运行。':
    'Run {name} once in a terminal to sign in (or claude /login), then run again.',
  '模型服务拒绝了请求：密钥无效或没有权限': 'The model service rejected the request: invalid key or no access',
  '到「设置 → 模型服务」检查这个 Provider 的密钥，或换一个你有权限的模型。':
    'Check this Provider’s key under Settings → LLM Provider, or switch to a model you have access to.',
  'CLI 卡住了：很长时间没有任何输出': 'The CLI stalled: no output for a long time',
  'CLI 进程活着但一直不说话（卡在工具调用 / 等待确认）。已自动中止；重试一次，还卡就检查这个节点的指令是不是让它陷入了等待。':
    'The CLI process stayed alive but went silent (stuck in a tool call / waiting for confirmation). It was stopped automatically; retry once, and if it stalls again check whether this node’s instructions leave it waiting.',
  '应答窗口超时，运行按失败收尾': 'The answer window expired — the run was closed as failed',
  '这条运行在等人工输入，24 小时内没人应答就自动结束了——无人值守时这是一次漏交付。重跑一次，并在挂起时及时应答；或者把这一步改成自动判定（条件节点）。':
    'This run was waiting for a human answer and nobody answered within 24 hours, so it was ended automatically — for unattended delivery that is a silently missed delivery. Run it again and answer when it pauses, or replace the step with an automatic check (a Condition node).',
  '等模型响应超时': 'Timed out waiting for the model',
  '模型服务长时间没有响应。重试一次；总是超时就换个模型，或检查网络 / 代理。':
    'The model service did not respond for a long time. Retry once; if it keeps timing out, switch models or check the network / proxy.',
  '连不上模型服务': 'Cannot reach the model service',
  '检查网络、代理，以及 Provider 的地址是否可达。':
    'Check the network, the proxy, and that the Provider’s address is reachable.',
  '节点被权限规则拒绝': 'The node was rejected by a permission rule',
  'http 节点要声明允许访问的域名，customFunction 节点要声明允许执行的命令。到画布里打开这个节点补上声明。':
    'http nodes must declare the domains they may call, and customFunction nodes the commands they may run. Open the node on the canvas and add the declaration.',
  '节点配置有误': 'The node is misconfigured',
  '错误指向的节点配置不合法（结构化输出的 schema / 请求头 JSON / URL）。到画布里改这个节点。':
    'The node the error points to has an invalid setting (structured-output schema / headers JSON / URL). Fix it on the canvas.',
  '模型返回了空内容': 'The model returned empty content',
  '检查上游输入是不是空的、模型是不是拒绝了这个指令；把指令写得更具体一些。':
    'Check whether the upstream input was empty or the model refused the instruction; make the instruction more specific.',
  '{name} CLI 异常退出（退出码 {code}）': 'The {name} CLI exited abnormally (exit code {code})',
  '多半是登录态、权限模式或模型账户的问题。原始输出在下面的「技术细节」里；「CLI 运行时」页能看到本机的安装与登录状态。':
    'Most likely the sign-in state, permission mode, or model account. The raw output is under “Technical details” below; the CLI runtimes page shows the local install and sign-in state.',
  '模型服务返回了 HTTP {status}': 'The model service returned HTTP {status}',
  '多半是请求本身的问题（模型名 / 参数 / 上下文过长）。看下面的原始响应；换个模型再试。':
    'Most likely the request itself (model name / parameters / context too long). See the raw response below; try another model.',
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
