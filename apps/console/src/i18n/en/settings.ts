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
  '治理': 'Governance',
  'LLM Provider 管理': 'LLM Providers',
  'CLI 运行时': 'CLI runtimes',
  '用量与成本': 'Usage & cost',
  '审计日志': 'Audit log',
  '危险区': 'Danger zone',

  // ── LLM Provider tab ──
  '管理 LLM 服务商配置，支持多 Provider 接入与统一鉴权':
    'Manage LLM provider configs — multi-provider access with unified auth',
  '搜索 Provider 名称、类型、Base URL、默认模型…': 'Search provider name, type, base URL, default model…',
  '搜索 Provider': 'Search providers',
  '禁用': 'Disable',
  '已禁用': 'Disabled',
  '{n} / {total} 个 Provider': '{n} / {total} providers',
  '+ 新建 Provider': '+ New provider',
  '操作': 'Actions',
  '没有匹配的 Provider。': 'No matching providers.',
  '还没有 Provider。不配置也能跑：工作流节点默认走本机 CLI（较慢、消耗订阅额度）。配置 HTTP Provider 可加速并统一计费。点击「+ 新建 Provider」开始配置。':
    'No providers yet — and that’s fine: flow nodes fall back to the local CLI (slower, uses your subscription). Configure an HTTP provider for speed and unified billing. Click “+ New provider” to get started.',
  // 空态按就绪状态分叉（产品经理走查第 3 轮 P2-2：没有 CLI 时「不配置也能跑」是错的）
  '还没有 Provider，本机也没有可用的 CLI 运行时——先配一个 LLM Provider（或装好 CLI）才能跑。点击「+ 新建 Provider」开始配置。':
    'No providers, and no usable CLI runtime on this machine either — you need an LLM Provider (or an installed CLI) before anything runs. Click “+ New provider” to get started.',
  '还没有 Provider，容器里也没有 CLI 运行时——先配一个 LLM Provider 才能跑。点击「+ 新建 Provider」开始配置。':
    'No providers, and no CLI runtime inside the container either — you need an LLM Provider before anything runs. Click “+ New provider” to get started.',
  '继续创建': 'Continue creating',
  '测试连接': 'Test connection',
  'Provider 配置由网关统一管理，API Key 以掩码形式显示，原文不返回前端。所有 LLM 调用经网关统一鉴权与路由。':
    'Provider configs are managed by the gateway; API keys are shown masked and never returned in full. All LLM calls go through the gateway for auth and routing.',
  'Provider「{name}」已创建': 'Provider “{name}” created',
  'Provider「{name}」已更新': 'Provider “{name}” updated',
  'Provider「{name}」已禁用': 'Provider “{name}” disabled',
  'Provider「{name}」已启用': 'Provider “{name}” enabled',
  'Provider「{name}」已删除': 'Provider “{name}” deleted',
  '编辑 Provider': 'Edit provider',
  '新建 Provider': 'New provider',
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
  '删除 Provider': 'Delete provider',
  '删除后该 Provider 配置立即失效，关联的调用会失败。此操作不可撤销。':
    'Once deleted, this provider config stops working immediately and calls using it will fail. This cannot be undone.',

  // ── CLI 运行时 tab ──
  '平台支持的全部 CLI agent 运行时。Gateway 自动检测本机 ':
    'Every CLI agent runtime the platform supports. The gateway auto-detects the local ',
  '，已安装的可直接在工作流的 Agent 节点里使用。':
    ' — installed ones can be used directly by Agent nodes in workflows.',
  '{n} 个已安装': '{n} installed',
  '重新检测': 'Re-detect',
  'Dagents 正运行在 Docker 容器里：这里检测的是容器内的 PATH，不是你电脑上装了什么。镜像缺省不带 CLI，用 Provider 模式不需要它；要用 CLI 模式，在 docker-compose.yml 里打开 DAGENTS_CLI_INSTALL 并挂载登录目录——步骤见 README 的 Docker 一节。':
    'Dagents is running in a Docker container: what is detected here is the PATH inside the container, not what is installed on your computer. The image ships without a CLI and Provider mode does not need one; for CLI mode, enable DAGENTS_CLI_INSTALL in docker-compose.yml and mount the login directory — see the Docker section of the README.',
  '二进制': 'Binary',
  '协议': 'Protocol',
  '说明': 'Description',
  '检测中…': 'Detecting…',
  '已安装': 'Installed',
  '未安装': 'Not installed',
  '状态由 Gateway 实时检测（在 PATH 上查找二进制）。已安装的 CLI 即可在工作流的 Agent / LLM 节点里直接使用；未安装的按行内命令装，装完点「重新检测」。':
    'Status is detected live by the gateway (binaries are looked up on PATH). Installed CLIs can be used directly by Agent / LLM nodes in workflows; for missing ones, run the inline command, then click “Re-detect”.',
  // 未安装 CLI 的就地安装入口（产品经理走查第 3 轮 P3-5）
  '安装指南': 'Install guide',
  '不想装 CLI？配一个 HTTP 模型服务同样能跑：': 'Rather not install a CLI? An HTTP model provider works just as well: ',
  '去配 LLM Provider': 'Set up an LLM Provider',
  // （AGENT_KINDS 的 hint 词条在 agents.ts 单源维护。）

  // ── 规划中（诚实列出延后的领域；设计占位 tab 2026-11-30 全部撤下） ──
  '规划中': 'Planned',
  '以下能力在产品规划中，尚未实现 —— 当前版本是单机单人模式。':
    'These capabilities are planned but not implemented yet — the current version is single-user, single-machine.',
  '账户与团队（多用户协作）': 'Accounts & teams (multi-user collaboration)',
  '危险区（暂停全部 / 数据清理）': 'Danger zone (pause all / data cleanup)',

  // ── 用量与成本（方案 D / AD-3 账单页） ──
  '按实测 token 用量与模型单价汇总的成本账单。数据自埋点上线起累计，历史执行不回填。':
    'A cost bill aggregated from measured token usage × per-model unit prices. Data accrues from the day billing telemetry shipped; past executions are not backfilled.',
  '{n} 天': '{n} days',
  '还没有用量记录': 'No usage recorded yet',
  '运行一次工作流后，实测 token 与成本会出现在这里。账单自埋点上线起累计，历史执行不回填。':
    'Run a workflow and the measured tokens + cost will show up here. Billing accrues from the day telemetry shipped; past executions are not backfilled.',
  '已计价事件的成本合计': 'Total cost of priced events',
  'Token 用量': 'Token usage',
  '已计价事件的 token 合计': 'Total tokens of priced events',
  '未计价 Token': 'Unpriced tokens',
  '单价未知的 token，价格表补齐后可回算':
    'Tokens whose unit price is unknown — repriced once the price table covers them',
  '事件数': 'Events',
  '工作流运行的终态记账条数': 'Terminal-state billing entries for workflow runs',
  '按天成本': 'Cost by day',
  '{n} 天窗口': '{n}-day window',
  // 站外通知（设置 → 通知：状态面 + 保存表单，2026-12-26 起配置存数据库、环境变量兜底）
  '站外通知': 'Outbound notifications',
  '应用没开着的时候，把运行的完成、失败、等待输入，以及定时任务没起来，推送到一个 Webhook（Slack、飞书、企业微信机器人或 n8n 均可）。':
    'When the app is closed, push run completion, failure, awaiting-input and schedule-failed-to-start events to a webhook (a Slack, Lark or WeCom bot, n8n, anything that accepts JSON).',
  '已配置：{host}': 'Configured: {host}',
  '发送测试事件': 'Send test event',
  '当前用的是网关环境变量里的配置；在这里保存后以这里为准。':
    'Currently using the gateway environment variable; saving here takes precedence.',
  '签名密钥（可选）': 'Signing secret (optional)',
  '已保存：{host}。输入新地址可替换': 'Saved: {host}. Type a new URL to replace it',
  '已设置（不修改请留空）': 'Set (leave blank to keep)',
  '清除': 'Clear',
  '站外通知已保存': 'Outbound notifications saved',
  '已清除保存的配置': 'Saved configuration cleared',
  '填一个接收 JSON 的机器人地址即可。地址与密钥加密保存在本机数据库，保存后立即生效，不用重启。':
    'Paste a bot URL that accepts JSON. The URL and secret are stored encrypted in the local database and take effect immediately — no restart needed.',
  '测试事件已送达': 'Test event delivered',
  '测试事件投递失败——查看网关日志': 'Test event delivery failed — check the gateway log',
  '尚未配置站外通知地址': 'No outbound webhook URL configured yet',
  '按工作流': 'By workflow',
  '工作流 run 的执行用量': 'Workflow-run execution usage',
  '最近用量': 'Last used',
  '已删除的 {n} 个流程': '{n} deleted workflows',
  '流程删除后账单不再带名字，这里合并显示；想留名字就先别删流程。':
    'Deleting a workflow strips its name from the bill, so these are merged here; keep the workflow if you want the name to stay.',
  '显示全部 {n} 行': 'Show all {n} rows',
  '只显示前 {n} 行': 'Show only the first {n} rows',
  'Token': 'Tokens',
  '窗口内没有工作流用量。': 'No workflow usage in this window.',
  '成本 = 实测 token × 模型单价。本地 CLI 的用量优先取 CLI 上报的厂商金额，其余按内置参考价（可用环境变量 DAGENTS_PRICE_OVERRIDES 校正）。单价未知的模型只记 token，不计成本。':
    'Cost = measured tokens × per-model unit price. Local CLI usage takes the vendor-reported amount from the CLI first; everything else uses built-in reference prices (correctable via the DAGENTS_PRICE_OVERRIDES env var). Models with unknown prices record tokens only — never a fabricated cost.',

  // ── 花费上限（BudgetSettings，2026-12-26：从「规划中」落地） ──
  花费上限: 'Spend limit',
  '给整个网关设一道总额闸：日历日 / 日历月各设一个美元上限，花到了就不再起新的运行——没人看着的时候也不会刷爆。':
    'One spending brake for the whole gateway: set a USD cap per calendar day and per calendar month. Once it is reached, no new runs start — so nothing burns through your account unattended.',
  今日已花: 'Spent today',
  本月已花: 'Spent this month',
  不限: 'No limit',
  '每日上限（美元）': 'Daily limit (USD)',
  '每月上限（美元）': 'Monthly limit (USD)',
  '上限须是不小于 0 的美元金额': 'Limits must be USD amounts of 0 or more',
  '读取失败：{error}': 'Failed to load: {error}',
  '花费上限已保存': 'Spend limits saved',
  '花费上限已保存，但当前仍在超限状态': 'Spend limits saved — still over the limit right now',
  '{window}花费上限已到：已花 {spent}，上限 {limit}':
    '{window} spend limit reached: {spent} spent of {limit}',
  今日: 'Today’s',
  本月: 'This month’s',
  '{when}。新的运行暂停起跑（含定时、Webhook、续跑与应答），在途的运行不受影响。':
    '{when}. New runs are paused (scheduled, webhook, resume and answer alike); runs already in flight are not affected.',
  '留空 = 不限；填 0 = 一律不起新的付费运行。':
    'Leave blank for no limit; enter 0 to block every new paid run.',
  '只拦新的起跑（含续跑与应答）；在途的运行照常跑完、照常计费。试运行不受限。':
    'Only new starts are blocked (including resume and answer); runs already in flight finish and are billed as usual. Trial runs are exempt.',
  '按网关本地日历计，到点自动恢复。':
    'Windows follow the gateway’s local calendar; runs resume automatically when the window resets.',
  '本月有 {n} 条未计价的用量未计入，实际花费可能更高。':
    '{n} unpriced usage records this month are not counted — actual spend may be higher.',
  '{time} 恢复': 'Restarts at {time}',
  '{date} {time} 恢复': 'Restarts at {date} {time}',
  即将恢复: 'Restarts any moment',
  '{time} 重新计数': 'Starts counting again at {time}',
  '{date} {time} 重新计数': 'Starts counting again at {date} {time}',
  即将重新计数: 'Starts counting again any moment',

  // ── 技能库 ──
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
  '没有发现技能': 'No skills found',
  '没有匹配的技能': 'No matching skills',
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
  '还没有项目目录。点击右上角「添加目录」，填一个容器内的路径（例如 /projects/我的项目）。':
    'No project directories yet. Click “添加目录” in the top-right corner and enter a path inside the container (e.g. /projects/my-project).',
  '手动输入路径': 'Enter a path',
  '输入目录路径': 'Enter directory path',
  '目录路径': 'Directory path',
  '填容器内的绝对路径，例如 /projects/我的项目（对应 docker-compose.yml 里挂载进来的目录）。':
    'Enter an absolute path inside the container, e.g. /projects/my-project (a directory mounted in via docker-compose.yml).',
  '填网关所在这台机器上的绝对路径，例如 /Users/me/code/my-project。':
    'Enter an absolute path on the machine running the gateway, e.g. /Users/me/code/my-project.',
  '请填绝对路径（以 / 开头；Windows 以盘符开头）':
    'Enter an absolute path (starting with / — or a drive letter on Windows)',
  '这个目录已经登记过了': 'This directory is already registered',
  '添加中…': 'Adding…',
  '已添加目录「{name}」': 'Added directory “{name}”',
  '添加项目目录失败：{error}': 'Failed to add project directory: {error}',
  // 就地添加目录（DirectorySelect，2026-12-29）：选到已登记的目录直接选中；选择框不可用转手动输入时的解释
  '这个目录已经登记过了，已帮你选中': 'This directory is already registered — selected it for you',
  '这台机器上没有可用的文件夹选择框，直接填路径登记。':
    'This machine has no folder-picker dialog available — enter the path directly.',
  'Dagents 运行在容器里，没有系统文件夹选择框——直接填路径。':
    'Dagents is running in a container, where the system folder picker is unavailable — enter the path directly.',
  '系统文件夹选择框没能打开：{error}': 'The system folder picker could not be opened: {error}',
  // 一键打开（DirectoryOpenButton，2026-12-26；运行现场页页头也用这组词）
  '打开目录': 'Open folder',
  '打开目录「{name}」': 'Open folder “{name}”',
  '用 {app} 打开': 'Open in {app}',
  '在访达中打开': 'Open in Finder',
  '在资源管理器中打开': 'Open in File Explorer',
  '在文件管理器中打开': 'Open in file manager',
  '显示这个文件': 'Reveal this file',
  '重命名目录「{name}」': 'Rename directory “{name}”',
  '重命名目录失败：{error}': 'Failed to rename directory: {error}',
  '删除目录「{name}」': 'Delete directory “{name}”',
  '删除目录失败：{error}': 'Failed to delete directory: {error}',
  '即将删除目录「{name}」。': 'About to delete directory “{name}”.',
  '只会移除 Dagents 中的目录登记，磁盘上的文件不会被删除；引用该目录的历史运行记录会保留。':
    'This only removes the directory registration from Dagents — files on disk are not deleted, and past runs that referenced it are kept.',
  '「+ 添加目录」会打开系统原生的文件夹选择框（由本机网关拉起）；选不了的时候用「手动输入路径」直接登记。删除只移除 Dagents 里的登记，不会动磁盘上的文件。':
    '“+ 添加目录” opens the native folder picker (launched by the local gateway); when the picker is unavailable, use “手动输入路径” to register a path directly. Deleting only removes the registration in Dagents; files on disk are untouched.',
  'Dagents 正运行在 Docker 容器里：系统文件夹选择框在容器里用不了，「添加目录」改为直接填路径——填容器内的路径（对应 docker-compose.yml 里挂载进来的目录），不是你电脑上的路径。删除只移除 Dagents 里的登记，不会动磁盘上的文件。':
    'Dagents is running in a Docker container: the native folder picker cannot work there, so “添加目录” asks for a path instead — a path inside the container (a directory mounted in via docker-compose.yml), not a path on your computer. Deleting only removes the registration in Dagents; files on disk are untouched.',

  // ── 审计日志 ──
  '全部目标': 'All targets',
  '工作流 (workflow)': 'Workflows (workflow)',
  '运行 (run)': 'Runs (run)',
  'Agent (agent)': 'Agents (agent)',
  '对话 (chat)': 'Chats (chat)',
  '令牌 / Webhook 凭证 (token)': 'Tokens / webhook credentials (token)',
  '平台设置 (app_settings)': 'Platform settings (app_settings)',
  '项目目录 (directory)': 'Project folders (directory)',
  '流水线版本 (pipeline_version)': 'Pipeline versions (pipeline_version)',
  'LLM Provider (llm_provider)': 'LLM providers (llm_provider)',
  '全部操作者': 'All actors',
  '用户': 'User',
  '系统': 'System',
  '更新': 'Update',
  '{n} 分钟前': '{n} min ago',
  '{n} 小时前': '{n} h ago',
  '关键写操作的安全审计轨迹：工作流、运行（删除 / 取消）、Agent、项目目录、Webhook 凭证、定时调度、LLM Provider、花费上限与站外通知的增删改。记录操作者、动作、目标与来源 IP；账单与审计不随删除消失。':
    'Security audit trail for sensitive writes: workflows, runs (delete / cancel), agents, project folders, webhook credentials, schedules, LLM providers, spend limits and the outbound notification config. Records the actor, action, target and source IP; billing and audit rows survive deletes.',
  '目标类型': 'Target type',
  // 密钥页的存储事实（secret-storage-notice，挑刺客户第 4 轮）
  '网关没有配置 ENCRYPTION_KEY：现在保存的 API Key 以可逆编码存库（能从数据库和备份里还原），不是加密。配置后新建 / 更新的密钥才走 AES-256-GCM。':
    'ENCRYPTION_KEY is not configured: API keys you save now are stored with reversible encoding (recoverable from the database and backups), not encrypted. Keys created or updated after configuring it use AES-256-GCM.',
  '网关鉴权未开启（本机模式的缺省）：只在本机访问时够用；要暴露给其他设备或公网，先给网关配 GATEWAY_API_KEY（至少 16 字符）。':
    'Gateway auth is off (the local-mode default): fine only while access is local. Before exposing it to other devices or the internet, set GATEWAY_API_KEY (at least 16 characters).',
  '按目标类型筛选': 'Filter by target type',
  // 审计筛选（2026-12-31 产品经理走查第 2 轮 P3-5）：动词 chip + 精确动作名的候选下拉
  '动作类型': 'Action type',
  '按动作类型筛选': 'Filter by action type',
  '全部动作': 'All actions',
  '精确动作': 'Exact action',
  '可选，如 workflow.delete': 'Optional, e.g. workflow.delete',
  '按动作筛选': 'Filter by action',
  '按操作者类型筛选': 'Filter by actor type',
  '操作者': 'Actor',
  '刷新审计日志': 'Refresh audit log',
  '加载失败': 'Load failed',
  '暂无审计记录': 'No audit records',
  '当前筛选条件下没有匹配的审计记录。试试调整或清空筛选。':
    'No audit records match the current filters. Try adjusting or clearing them.',
  '还没有任何审计事件被记录。当平台发生写操作（工作流、Provider 等）时，事件会出现在这里。':
    'No audit events recorded yet. When the platform performs writes (workflows, providers, …), events show up here.',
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
  '权限请求失败 — 请在浏览器站点设置中手动允许通知': 'Permission request failed — allow notifications in the browser site settings',
  '桌面通知未授权 — 本次仅播放声音': 'Desktop notifications not granted — playing sound only',
  '已加载 {n} 条': '{n} loaded',
  'CLI 检测失败：{error} — 表内「未安装」状态不可信': 'CLI detection failed: {error} — “not installed” in the table is unreliable',

  // ── 2026-09-04 像素级设计修复（PX-ST01/ST02）──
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
