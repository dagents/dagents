/**
 * 英文词典 — settings / skills / notification / audit 界面模块。
 * key 为现有中文文案（自然键）；zh-CN 模式直接显示 key，无需中文词典。
 * 与 common.ts 重复的通用词（删除 / 取消 / 保存 / 刷新 / 加载中… / 刚刚 /
 * 详情 等）不在此重复维护。
 */
export const settings: Record<string, string> = {
  // ── 设置页 · 侧栏分组与 tab（模块级 TABS/TAB_GROUPS 常量，渲染处 t() 包裹） ──
  '设置分组': 'Settings sections',
  '密钥': 'Keys',
  '模型': 'Models',
  '治理': 'Governance',
  '账户': 'Account',
  'LLM Provider 管理': 'LLM Providers',
  'CLI 运行时': 'CLI runtimes',
  '默认模型': 'Default models',
  '用量与成本': 'Usage & cost',
  '预算与配额': 'Budget & quotas',
  '预算配额': 'Budget & quotas',
  '通知': 'Notifications',
  '审计日志': 'Audit log',
  '账户与团队': 'Account & team',
  '账户团队': 'Account & team',
  '危险区': 'Danger zone',

  // ── LLM Provider tab ──
  '管理 LLM 服务商配置，支持多 Provider 接入与统一鉴权':
    'Manage LLM provider configs — multi-provider access with unified auth',
  '搜索 Provider 名称、类型、Base URL、默认模型…': 'Search provider name, type, base URL, default model…',
  '搜索 Provider': 'Search providers',
  '启用': 'Enabled',
  '禁用': 'Disabled',
  '{n} / {total} 个 Provider': '{n} / {total} providers',
  '+ 新建 Provider': '+ New provider',
  '名称': 'Name',
  '类型': 'Type',
  '状态': 'Status',
  '操作': 'Actions',
  '重试': 'Retry',
  '加载失败：{error}': 'Failed to load: {error}',
  '没有匹配的 Provider。': 'No matching providers.',
  '还没有 Provider。不配置也能跑：Flow 节点默认走本机 CLI（较慢、消耗订阅额度）。配置 HTTP Provider 可加速并统一计费。点击「+ 新建 Provider」开始配置。':
    'No providers yet — and that’s fine: flow nodes fall back to the local CLI (slower, uses your subscription). Configure an HTTP provider for speed and unified billing. Click “+ New provider” to get started.',
  '测试连接': 'Test connection',
  '编辑': 'Edit',
  'Provider 配置由网关统一管理，API Key 以掩码形式显示，原文不返回前端。所有 LLM 调用经网关统一鉴权与路由。':
    'Provider configs are managed by the gateway; API keys are shown masked and never returned in full. All LLM calls go through the gateway for auth and routing.',
  'Provider「{name}」已创建': 'Provider “{name}” created',
  'Provider「{name}」已更新': 'Provider “{name}” updated',
  'Provider「{name}」已禁用': 'Provider “{name}” disabled',
  'Provider「{name}」已启用': 'Provider “{name}” enabled',
  '连接成功，发现 {n} 个模型': 'Connection OK — {n} models found',
  'Provider「{name}」已删除': 'Provider “{name}” deleted',
  '编辑 Provider': 'Edit provider',
  '新建 Provider': 'New provider',
  '关闭': 'Close',
  '名称 *': 'Name *',
  '如：OpenAI 官方': 'e.g. OpenAI official',
  '名称不能为空。': 'Name is required.',
  'Provider 类型': 'Provider type',
  'Base URL *': 'Base URL *',
  'Base URL 不能为空。': 'Base URL is required.',
  '（留空表示不修改）': '(leave blank to keep unchanged)',
  ' *': ' *',
  '••••••••（留空不修改）': '•••••••• (leave blank to keep unchanged)',
  'API Key 不能为空。': 'API key is required.',
  '默认模型 *': 'Default model *',
  '默认模型不能为空。': 'Default model is required.',
  '模型列表': 'Model list',
  '可选，逗号分隔，如：gpt-4o, gpt-4o-mini, claude-3-opus':
    'Optional, comma-separated, e.g. gpt-4o, gpt-4o-mini, claude-3-opus',
  '留空则使用测试连接返回的模型列表': 'Leave blank to use the models returned by Test connection',
  '备注': 'Remark',
  '可选，便于团队识别用途': 'Optional — helps the team identify its purpose',
  '保存中…': 'Saving…',
  '删除 Provider': 'Delete provider',
  '即将删除 Provider ': 'You are about to delete the provider ',
  '。': '.',
  '删除后该 Provider 配置立即失效，关联的调用会失败。此操作不可撤销。':
    'Once deleted, this provider config stops working immediately and calls using it will fail. This cannot be undone.',
  '确认删除': 'Confirm delete',

  // ── CLI 运行时 tab ──
  '平台支持的全部 CLI agent 运行时。Gateway 自动检测本机 ':
    'Every CLI agent runtime the platform supports. The gateway auto-detects the local ',
  '，已安装的可直接在对话中使用。': ' — installed ones can be used in chats right away.',
  '{n} 个已安装': '{n} installed',
  '↻ 重新检测': '↻ Re-detect',
  '二进制': 'Binary',
  '协议': 'Protocol',
  '分组': 'Group',
  '说明': 'Description',
  '检测中…': 'Detecting…',
  '已安装': 'Installed',
  '未安装': 'Not installed',
  '规划中': 'Planned',
  '以下能力在产品规划中，尚未实现 —— 当前版本是单机单人模式（docs/product-plan.md Non-Goals）。': 'These capabilities are planned but not implemented yet — the current version is single-user, single-machine (see docs/product-plan.md Non-Goals).',
  '预算与配额（成本熔断 / 月度告警）': 'Budgets & quotas (cost circuit-breakers / monthly alerts)',
  '账户与团队（多用户协作）': 'Accounts & teams (multi-user collaboration)',
  '危险区（暂停全部 / 数据清理）': 'Danger zone (pause all / data cleanup)',
  '状态由 Gateway 实时检测（': 'Status is detected live by the gateway (',
  '）。已安装的 CLI 可直接在对话中选择对应 Agent 使用——无需手动启动 daemon。未安装的请参考各 CLI 官方文档安装。':
    "). Installed CLIs are usable in chats via the matching agent — no daemon needed. For missing ones, see each CLI's official install docs.",
  // AGENT_KINDS 的中文 hint / group（渲染处 t() 包裹）
  '通义千问编码助手': 'Tongyi Qwen coding assistant',
  '开源编码 agent': 'Open-source coding agent',
  '腾讯 CodeBuddy（Claude fork）': 'Tencent CodeBuddy (Claude fork)',
  '华为鸿蒙编码助手': 'Huawei HarmonyOS coding assistant',
  'Qoder CLI（ACP）': 'Qoder CLI (ACP)',
  '字节 TRAE CLI': 'ByteDance TRAE CLI',
  'Hermes Agent（ACP）': 'Hermes Agent (ACP)',
  '开源 agent 引擎': 'Open-source agent engine',
  'Pi CLI（JSON mode）': 'Pi CLI (JSON mode)',
  '主流': 'Mainstream',
  '国产': 'Homegrown',
  '特殊': 'Special',
  '其他': 'Other',

  // ── 用量与成本（方案 D / AD-3 账单页） ──
  '按实测 token 用量与模型单价汇总的成本账单。数据自埋点上线起累计，历史执行不回填。':
    'A cost bill aggregated from measured token usage × per-model unit prices. Data accrues from the day billing telemetry shipped; past executions are not backfilled.',
  '{n} 天': '{n} days',
  '还没有用量记录': 'No usage recorded yet',
  '执行一次对话或工作流后，实测 token 与成本会出现在这里。账单自埋点上线起累计，历史执行不回填。':
    'Run a chat or a workflow and the measured tokens + cost will show up here. Billing accrues from the day telemetry shipped; past executions are not backfilled.',
  '成本': 'Cost',
  '已计价事件的成本合计': 'Total cost of priced events',
  'Token 用量': 'Token usage',
  '已计价事件的 token 合计': 'Total tokens of priced events',
  '未计价 Token': 'Unpriced tokens',
  '单价未知的 token，价格表补齐后可回算':
    'Tokens whose unit price is unknown — repriced once the price table covers them',
  '事件数': 'Events',
  '对话 / 工作流 / 任务的终态记账条数':
    'Terminal-state billing entries for chats / workflows / tasks',
  '按天成本': 'Cost by day',
  '{n} 天窗口': '{n}-day window',
  '按 Agent': 'By agent',
  '仅统计对话路径（Agent 直接执行）': 'Chat-path executions only (agent-driven)',
  '计价状态': 'Pricing status',
  '已计价': 'Priced',
  '含未计价': 'Has unpriced',
  '（已删除）': '(deleted)',
  '窗口内没有 Agent 对话用量。': 'No agent chat usage in this window.',
  '按 Flow': 'By flow',
  '工作流 run 的执行用量': 'Workflow-run execution usage',
  'Token': 'Tokens',
  '窗口内没有工作流用量。': 'No workflow usage in this window.',
  '成本 = 实测 token × 模型单价（内置参考价可用环境变量 DAGENTS_PRICE_OVERRIDES 校正）。单价未知的模型只记 token，不计成本。':
    'Cost = measured tokens × per-model unit price (built-in reference prices can be corrected via the DAGENTS_PRICE_OVERRIDES env var). Models with unknown prices record tokens only — never a fabricated cost.',

  // ── 占位 tab 公共提示（StubNotice） ──
  '⚠️ 未接入后端 — ': '⚠️ Not wired to a backend — ',
  '本页为设计占位数据，不反映真实配置': 'this page shows design placeholder data, not real config',
  '本页为设计占位数据（成员名单非真实），不反映真实配置':
    'this page shows design placeholder data (the member list is not real), not real config',
  '本页为设计占位，功能未实现（按钮均不可用）':
    'this page is a design placeholder; nothing is implemented (buttons are disabled)',
  '下方通知事件 / 渠道列表为设计占位数据，开关未接线（上方的任务通知已生效）':
    'the event / channel lists below are design placeholder data with unwired toggles (the task notifications above are live)',

  // ── 默认模型（占位） ──
  '按角色分派': 'Per-role assignment',
  '编排器使用': 'used by orchestrator',
  '阅读 / reader': 'Reading / reader',
  '长上下文 · 便宜': 'Long context · cheap',
  '编码 / coding': 'Coding / coding',
  '工具调用强': 'Strong tool use',
  '验证 / verify': 'Verification / verify',
  '推理深': 'Deep reasoning',
  '编排 / orchestrator': 'Orchestration / orchestrator',
  '分派与计划': 'Dispatch & planning',
  '抓取 / fetcher': 'Fetching / fetcher',
  '便宜快': 'Cheap & fast',
  '默认': 'Default',
  '回退链': 'Fallback chain',
  '主模型失败时按序回退（待接入）': 'Fall back in order when the primary model fails (not wired yet)',
  '主模型 · 限流时自动切池内其他 key': 'Primary · auto-switches to other keys in the pool on rate limits',
  '跨渠道回退': 'Cross-channel fallback',
  '最终兜底 · 不消耗外部配额': 'Final fallback · consumes no external quota',
  '3. 本地 llama-3.1-70b': '3. Local llama-3.1-70b',
  '主': 'Primary',
  '回退': 'Fallback',
  '兜底': 'Last resort',

  // ── 预算与配额（占位） ──
  '全平台预算': 'Platform-wide budget',
  '月度': 'Monthly',
  '月预算': 'Monthly budget',
  '已用 $41,820 (31%)': 'Used $41,820 (31%)',
  '熔断阈值 90%': 'Circuit-break threshold 90%',
  '熔断规则': 'Circuit-breaker rules',
  '单 run 成本超 $5 暂停': 'Pause a run that exceeds $5',
  '超阈值自动暂停并通知 owner': 'Auto-pause past the threshold and notify the owner',
  'workspace 月配额 90% 告警': 'Alert at 90% of workspace monthly quota',
  '达到 90% 通知，100% 阻断新 run': 'Notify at 90%, block new runs at 100%',
  '令牌限流自动切换': 'Auto-switch on token rate limits',
  '429/5xx 时切换网关内其他令牌，3 次失败标记不健康':
    'On 429/5xx switch to another gateway token; mark unhealthy after 3 failures',
  'daemon 超时熔断': 'Daemon timeout circuit-breaker',
  '静默 120s 触发双层 watchdog，回收任务重排':
    '120s of silence triggers a two-tier watchdog; reclaimed tasks are rescheduled',
  '熔断由 scheduler 实现并下发策略（spec P1.7.T6，coverage analysis §2.1 ✅）。本 tab 待资源面板聚合 API（P1.11.T6）接入后回填实时数据与策略开关。':
    'Circuit-breaking is implemented in the scheduler, which pushes policies down (spec P1.7.T6, coverage analysis §2.1 ✅). Live data and policy toggles land here once the resource-board aggregate API (P1.11.T6) is wired in.',

  // ── 通知（占位事件 / 渠道） ──
  '通知事件': 'Notification events',
  'Run 失败': 'Run failed',
  '任何 run 进入 failed 状态时通知': 'Notify whenever a run enters the failed state',
  '成本熔断': 'Cost circuit-break',
  'workspace 或全平台触达熔断阈值': 'A workspace or the whole platform hits the circuit-break threshold',
  '令牌不健康': 'Token unhealthy',
  'new-api 令牌限流、失效或过期': 'A new-api token is rate-limited, revoked, or expired',
  'Human Input 等待': 'Human input waiting',
  'HITL 节点等待人工审批时': 'When a HITL node awaits human approval',
  'Daemon 离线': 'Daemon offline',
  'daemon 心跳丢失超 60s': 'Daemon heartbeat lost for over 60s',
  '每日成本摘要': 'Daily cost digest',
  '每天 09:00 推送昨日成本与 Top 5 run': 'Yesterday’s cost + top 5 runs, pushed daily at 09:00',
  '通知渠道': 'Notification channels',
  '站内': 'In-app',
  '顶栏铃铛': 'Top-bar bell',
  '邮件': 'Email',
  '平台级通知事件与多渠道（邮件 / Webhook）由网关统一调度，`notifications` 表落地后接入；上方的桌面通知与提示音已即时生效。':
    'Platform-level events and multi-channel delivery (email / webhook) are scheduled by the gateway and land once the `notifications` table ships; the desktop notifications and sound above work right now.',

  // ── 账户与团队（占位） ──
  '个人': 'Personal',
  '姓名': 'Name',
  '邮箱': 'Email',
  '角色': 'Role',
  '默认 workspace': 'Default workspace',
  '团队 · 38 成员': 'Team · 38 members',
  '邀请': 'Invite',
  '你': 'You',
  'MVP 用 workspace 软隔离 + 最小 RBAC（spec P1.2.T6）。强多租户账户/团队管理推迟（coverage analysis §2.3）；成员管理待 workspace_members 表（M5b.1）接入后回填。':
    'The MVP uses soft workspace isolation + minimal RBAC (spec P1.2.T6). Strong multi-tenant account/team management is deferred (coverage analysis §2.3); member management lands once the workspace_members table (M5b.1) is wired in.',

  // ── 危险区（占位） ──
  '暂停所有运行中的 run': 'Pause all running runs',
  '立即暂停全平台运行中 agent。可恢复。': 'Immediately pause every running agent platform-wide. Recoverable.',
  '暂停全部': 'Pause all',
  '轮换全部令牌': 'Rotate all tokens',
  '在 new-api 标记所有令牌为待轮换并生成新 key，旧 key 立即吊销。不可逆。':
    'Mark every token for rotation in new-api and issue new keys; old keys are revoked immediately. Irreversible.',
  '轮换全部': 'Rotate all',
  '删除 workspace 及全部数据': 'Delete workspace and all data',
  'runs、对话、artifact、版本快照全部删除（软删除，30 天可恢复）。':
    'Runs, chats, artifacts, and version snapshots are all deleted (soft delete, recoverable for 30 days).',

  // ── 技能库 ──
  '全部': 'All',
  '本机 ~/.agents': 'Local ~/.agents',
  '自定义目录': 'Custom directories',
  '自定义技能目录路径': 'Custom skill directory path',
  '加载技能': 'Load skills',
  '该技能已不存在（目录里可能已被删除），列表已自动刷新。':
    'This skill no longer exists (it may have been deleted from its directory) — the list refreshed automatically.',
  '加载失败：{msg}': 'Failed to load: {msg}',
  '移除目录失败：{msg}': 'Failed to remove directory: {msg}',
  '搜索技能名 / 描述…': 'Search skill name / description…',
  '搜索技能': 'Search skills',
  '{n} / {total} 个技能': '{n} / {total} skills',
  '添加自定义技能目录': 'Add a custom skill directory',
  '输入本机目录路径，立即加载其中的技能包（': 'Type a local directory path to load its skill packs instantly (',
  ' 或 ': ' or ',
  '，frontmatter 含 ': ', frontmatter with ',
  ' 与 ': ' and ',
  '）。支持 ': '). Supports ',
  ' 展开，保存后无需重启。': ' expansion; no restart needed after saving.',
  '没有发现技能': 'No skills found',
  '没有匹配的技能': 'No matching skills',
  '技能来自运行时目录（不落库）：在 ':
    'Skills come from runtime directories (nothing lives in a DB): drop Agent Skills-format packs in ',
  ' 或 自定义目录放置 Agent Skills 标准格式的技能包后刷新。': ' or a custom directory, then refresh.',
  '已配置的自定义目录（当前未扫出技能，请检查目录内容与格式）：':
    'Configured custom directories (nothing scanned yet — check contents and format): ',
  '删除此技能 = 删除磁盘上的该目录（技能不落库，文件即真相；删后点「刷新」）':
    'Deleting a skill = deleting its directory on disk (skills don’t live in a DB — files are the truth; hit “Refresh” after deleting)',
  '发现根 · ': 'Discovered root · ',
  '移除目录 {dir}': 'Remove directory {dir}',
  '从列表移除（不删除磁盘文件）': 'Remove from the list (files stay on disk)',
  '+ 添加目录': '+ Add directory',

  // ── 桌面通知与提示音（NotificationSettings） ──
  '未授权': 'Not requested',
  '已授权': 'Granted',
  '已拒绝': 'Denied',
  '不支持': 'Unsupported',
  '🔔 Dagents 测试通知': '🔔 Dagents test notification',
  '如果你看到这条消息，说明桌面通知已正确配置。':
    'If you can read this, desktop notifications are set up correctly.',
  '桌面通知与提示音': 'Desktop notifications & sound',
  '当长时间运行的 Agent 任务完成或失败时，即使你切换了浏览器标签页也会收到通知。':
    'Get notified when long-running agent tasks finish or fail, even if you switch browser tabs.',
  '通知权限状态': 'Notification permission',
  '请求通知权限': 'Request notification permission',
  '浏览器已拒绝。请在站点设置中重新允许通知。': 'The browser denied it. Re-allow notifications in the site settings.',
  '当前浏览器不支持桌面通知。': 'This browser doesn’t support desktop notifications.',
  '桌面通知': 'Desktop notifications',
  '任务完成或失败时弹出系统级桌面通知': 'Pop a system-level desktop notification when a task finishes or fails',
  '通知声音': 'Notification sound',
  '任务完成或失败时播放一声轻柔提示音（音量已限制在较低水平）':
    'Play a soft chime when a task finishes or fails (volume capped low)',
  '仅标签页失焦时通知': 'Notify only when the tab is hidden',
  '开启后仅在你切走当前标签页时通知；关闭则停留在页面内时也通知':
    'On: notify only when you switch away from this tab; off: also notify while you stay on the page',
  '测试通知': 'Test notification',

  // ── 项目目录 tab（DirectoriesTab：添加 / 改名 / 删除） ──
  '登记本机上的项目目录。运行工作流时可为 Agent 指定其中一个作为工作目录（读写文件、执行命令）。':
    'Register project directories on this machine. When running a workflow you can pick one as the working directory for agents (file reads/writes, command execution).',
  '路径': 'Path',
  '添加时间': 'Added',
  '还没有项目目录。点击右上角「+ 添加目录」选择一个本地文件夹。':
    'No project directories yet. Click “+ 添加目录” in the top-right corner to pick a local folder.',
  '已添加目录「{name}」': 'Added directory “{name}”',
  '添加项目目录失败：{error}': 'Failed to add project directory: {error}',
  '重命名目录「{name}」': 'Rename directory “{name}”',
  '重命名目录失败：{error}': 'Failed to rename directory: {error}',
  '删除目录「{name}」': 'Delete directory “{name}”',
  '删除目录失败：{error}': 'Failed to delete directory: {error}',
  '即将删除目录「{name}」。': 'About to delete directory “{name}”.',
  '只会移除 Dagents 中的目录登记，磁盘上的文件不会被删除；引用该目录的历史运行记录会保留。':
    'This only removes the directory registration from Dagents — files on disk are not deleted, and past runs that referenced it are kept.',
  '「+ 添加目录」会打开系统原生的文件夹选择框（由本机网关拉起）。删除只移除 Dagents 里的登记，不会动磁盘上的文件。':
    '“+ 添加目录” opens the native folder picker (launched by the local gateway). Deleting only removes the registration in Dagents; files on disk are untouched.',

  // ── 审计日志 ──
  '全部目标': 'All targets',
  '令牌 (token)': 'Tokens (token)',
  '流水线版本 (pipeline_version)': 'Pipeline versions (pipeline_version)',
  'LLM Provider (llm_provider)': 'LLM providers (llm_provider)',
  '全部操作者': 'All actors',
  '用户': 'User',
  '系统': 'System',
  '创建': 'Create',
  '更新': 'Update',
  '{n} 分钟前': '{n} min ago',
  '{n} 小时前': '{n} h ago',
  '{n} 天前': '{n} d ago',
  '平台全部写操作的安全审计轨迹。记录操作者、动作、目标与来源 IP，便于追溯与合规排查。':
    'Security audit trail of every write on the platform. Records actor, action, target, and source IP for traceability and compliance.',
  '目标类型': 'Target type',
  '按目标类型筛选': 'Filter by target type',
  '操作动作': 'Action',
  '如 token.create…': 'e.g. token.create…',
  '按动作筛选': 'Filter by action',
  '按操作者类型筛选': 'Filter by actor type',
  '操作者': 'Actor',
  '{n} 条记录': '{n} records',
  '刷新审计日志': 'Refresh audit log',
  '加载失败': 'Load failed',
  '暂无审计记录': 'No audit records',
  '当前筛选条件下没有匹配的审计记录。试试调整或清空筛选。':
    'No audit records match the current filters. Try adjusting or clearing them.',
  '还没有任何审计事件被记录。当平台发生写操作（令牌、Provider、版本等）时，事件会出现在这里。':
    'No audit events recorded yet. When the platform performs writes (tokens, providers, versions, …), events show up here.',
  '时间': 'Time',
  '动作': 'Action',
  '目标': 'Target',
  '来源 IP': 'Source IP',
  '加载更多失败：{msg}': 'Failed to load more: {msg}',
  '加载更多': 'Load more',
  '已到达最旧记录': 'You’ve reached the oldest record',
  '折叠详情': 'Collapse details',
  '展开详情': 'Expand details',
  '折叠': 'Collapse',

  // ── 2026-08-26 全站 UX 优化新增词条 ──
  '请完整填写名称、Base URL 与默认模型': 'Please fill in name, Base URL and default model',
  '即将删除 Provider「{name}」。': 'You are about to delete provider “{name}”.',
  '占位 — 未接线': 'Placeholder — not wired',
  '关闭 · 占位': 'Off · placeholder',
  '启用 · 占位': 'On · placeholder',
  '权限请求失败 — 请在浏览器站点设置中手动允许通知': 'Permission request failed — allow notifications in the browser site settings',
  '桌面通知未授权 — 本次仅播放声音': 'Desktop notifications not granted — playing sound only',
  '已加载 {n} 条': '{n} loaded',
  'CLI 检测失败：{error} — 表内「未安装」状态不可信': 'CLI detection failed: {error} — “not installed” in the table is unreliable',

  // ── 2026-09-04 像素级设计修复（PX-ST01/ST02）──
  '未接入': 'not wired',
  '显示密钥': 'Show API key',
  '隐藏密钥': 'Hide API key',
  '显示': 'Show',
  '隐藏': 'Hide',
  '测试中…': 'Testing…',
  '连接成功 · {n} 个模型': 'Connected · {n} models',

  // ── 2026-09-17 补译（扫描测试补齐的缺项）──
  '强制重扫技能目录': 'Force rescan skill directories',
  '确认？': 'Confirm?',
  '输入本机目录路径，立即加载其中的技能包（<名称>/SKILL.md 或 <名称>.md，frontmatter 含 name 与 description）。支持 ~/ 展开，保存后无需重启。':
    'Enter a local directory path to load skill packs immediately (<name>/SKILL.md or <name>.md, frontmatter with name and description). Supports ~ expansion; no restart needed after saving.',
  '技能来自运行时目录（不落库）：在 ~/.agents/skills/<name>/SKILL.md 或自定义目录放置 Agent Skills 标准格式的技能包后刷新。':
    'Skills come from runtime directories (not stored in the DB): drop Agent Skills-format packs in ~/.agents/skills/<name>/SKILL.md or a custom directory, then refresh.',
}
