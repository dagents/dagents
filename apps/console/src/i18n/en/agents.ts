/**
 * 英文词典 — agents 界面模块（agents-view / agent-detail-view /
 * create-agent-dialog / agent-template-gallery）。key 为现有中文文案
 * （自然键），zh-CN 模式直接显示 key，无需中文词典。
 */
export const agents: Record<string, string> = {
  // ── 状态词（lib/flows.ts 的运行状态映射表经 t() 渲染；智能体卡片不再带状态） ──
  运行: 'Run',
  排队: 'Queued',
  人工暂停: 'Paused (manual)',
  完成: 'Done',

  // ── agents-view（列表页） ──
  我的: 'Mine',
  全部: 'All',
  已归档: 'Archived',
  'agent 范围': 'agent scope',
  '{n} / {total} 个 agent': '{n} / {total} agents',
  从模板创建: 'Create from template',
  '新建 Agent': 'New agent',
  '搜索名称 / ID / 类型…': 'Search name / ID / kind…',
  '搜索 agents': 'Search agents',
  '加载失败：{error}': 'Failed to load: {error}',
  重试: 'Retry',
  '还没有 Agent': 'No agents yet',
  '没有匹配的 Agent': 'No matching agents',
  '试试调整筛选条件或清除搜索。': 'Try adjusting the filters or clearing the search.',
  清除过滤器: 'Clear filters',
  '查看 agent {name} 详情': 'View agent {name} details',

  // ── agent-detail-view（详情页） ──
  指令: 'Instructions',
  日志: 'Logs',
  使用它的流程: 'Workflows using it',
  还没有流程用它: 'No workflow uses it yet',
  去新建一个工作流: 'Create a workflow',
  '在画布加一个 Agent 节点就能选它': 'Add an Agent node on the canvas to pick it',
  '{n} 个流程在用': '{n} workflow(s) use it',
  '返回 Agent 列表': 'Back to agents',
  '删除 Agent': 'Delete agent',
  '确定要删除「{name}」吗？此操作不可撤销。': 'Delete “{name}”? This cannot be undone.',
  确认删除: 'Confirm delete',
  'agent 详情标签页': 'agent detail tabs',
  '找不到这个 Agent': 'Agent not found',
  'id “{id}” 不存在，可能已被归档或删除。':
    'id “{id}” does not exist — it may have been archived or deleted.',
  在线: 'Online',
  离线: 'Offline',
  编辑: 'Edit',
  归档: 'Archive',
  属性: 'Properties',
  类型: 'Type',
  模型: 'Model',
  运行时: 'Runtime',
  可见性: 'Visibility',
  公开: 'Public',
  工作区: 'Workspace',
  创建于: 'Created',
  '{n} 天前': '{n} days ago',
  系统提示词: 'System prompt',
  能力描述符: 'Capability descriptor',
  '输入 schema': 'Input schema',
  '输出 schema': 'Output schema',
  '已挂载 Skills（{n}）': 'Mounted skills ({n})',
  '保存中…': 'Saving…',
  保存挂载: 'Save mounts',
  '保存失败（HTTP {status}）': 'Save failed (HTTP {status})',
  '移除技能 {name}': 'Remove skill {name}',
  移除挂载: 'Unmount',
  '（本地目录中未找到 — 可能已被删除）':
    '(not found in the local directory — it may have been deleted)',
  '无挂载 Skills — 从下方本地技能库选择导入':
    'No mounted skills — import from the local skill library below',
  本地技能库: 'Local skill library',
  '本地技能目录加载失败：{error}': 'Failed to load the local skill directory: {error}',
  '加载本地技能目录…': 'Loading the local skill directory…',
  '本地没有可用技能（~/.agents/skills 为空）。放入 <name>/SKILL.md 即可被发现。':
    'No skills available locally (~/.agents/skills is empty). Add <name>/SKILL.md to make one discoverable.',

  // ── create-agent-dialog（新建对话框） ──
  身份: 'Identity',
  '名称 *': 'Name *',
  '例如 claude-code': 'e.g. claude-code',
  描述: 'Description',
  '一句话说明这个 agent 做什么': 'One line on what this agent does',
  // 「执行方式」：新建对话框里选 kind 的分区标题（运行洞察表里的列名「执行」在 flows.ts）
  执行方式: 'Execution',
  // 只读信息：所选 kind 的 CLI 二进制由网关从 PATH 解析（不再是表单字段）
  'CLI 二进制 {binary} — 由网关按类型从 PATH 解析，无需填写路径':
    'CLI binary {binary} — resolved from PATH by the gateway per kind; no path to enter',
  访问: 'Access',
  '创建中…': 'Creating…',
  创建: 'Create',

  // ── kind 标签 / hint（lib 值经 t() 包裹渲染） ──
  // '其他' 另被审计日志的目标类型兜底复用。
  其他: 'Other',
  '开源 agent 引擎': 'Open-source agent engine',
  // 存量旧 kind（已退役适配器的 agents 行）的中性 chip 文案
  不支持的类型: 'Unsupported kind',

  // 内置快速开始库（quickstart-library/divisions.json）的分区标签，渲染处走 t(label)
  快速开始: 'Quick start',

  // ── agent-template-gallery（模板库） ──
  模板分类: 'Template categories',
  '加载模板失败：{error}': 'Failed to load templates: {error}',
  '该分类暂无模板。': 'No templates in this category yet.',
  返回: 'Back',

  // ── agent-plaza（Agent 广场；原 agent-library-gallery modal 于 2026-10-01 升格页面） ──
  '我的 Agents': 'My Agents',
  'Agent 广场': 'Agent Plaza',
  'Agents 页视图': 'Agents page view',
  去广场逛逛: 'Browse the plaza',
  '创建你的第一个 Agent，或去广场启用一个现成的专家人格。':
    'Create your first agent, or enable a ready-made specialist from the plaza.',
  '已启用「{name}」': 'Enabled “{name}”',
  '已重新导入「{name}」': 'Re-imported “{name}”',
  '已挂载目录：{dir}': 'Mounted directory: {dir}',
  '搜索人格名称 / 简介 / 标语…': 'Search persona name / description / vibe…',
  搜索人格库: 'Search persona library',
  '{n} / {total} 个人格': '{n} / {total} personas',
  '正在扫描人格库…': 'Scanning the persona library…',
  '删不了：这个 Agent 正被 {n} 个工作流引用。先在这些工作流里换人或解绑，再回来删除。':
    "Can't delete: {n} workflows still reference this agent. Rebind or replace it in those workflows first, then come back.",
  '节点：{nodes}': 'Nodes: {nodes}',
  先到引用它的工作流里换人或解绑: 'Rebind or replace it in the referencing workflows first',
  部门筛选: 'Division filter',
  '没有匹配的人格。': 'No matching personas.',
  部门: 'Division',
  声明工具: 'Declared tools',
  '导入档位（systemPrompt 体积）': 'Import profile (systemPrompt size)',
  导入档位: 'Import profile',
  '均衡（推荐）': 'Balanced (recommended)',
  完整: 'Full',
  精简: 'Minimal',
  '人格为英文原文；启用后自动附加「跟随用户语言回复」指令。':
    'Personas are in English; enabling appends a follow-the-user-language instruction automatically.',
  覆盖本地修改并更新: 'Overwrite local edits and update',
  重新导入: 'Re-import',
  '启用中…': 'Enabling…',
  '更新中…': 'Updating…',
  启用: 'Enable',
  '挂载中…': 'Mounting…',
  挂载: 'Mount',
  '库是空的 —— 挂载一个人格库目录': 'Library is empty — mount a persona library directory',
  '在下面直接添加本机路径，或用底部的命令挂载完整 The Agency 库：':
    'Add a local path below, or use the command at the bottom to mount the full The Agency library:',
  库目录路径: 'Library directory path',
  '当前挂载：{dirs}': 'Mounted: {dirs}',
  已启用: 'Enabled',
  有更新: 'Update available',
  已本地修改: 'Locally edited',
  双方已改: 'Diverged',
  库中已移除: 'Removed upstream',
  '加载人格库失败：{error}': 'Failed to load persona library: {error}',
  内置: 'Built-in',
  人格文件体积: 'Persona file size',
  返回广场: 'Back to plaza',
  '想要完整库（282+ 人格）？': 'Want the full library (282+ personas)?',
  复制命令: 'Copy command',
  '复制失败，请手动复制': 'Copy failed — please copy manually',

  // 共用键：流程模板画廊（确认步「创建工作流」）/ 运行对话框与画布运行面板（「示例」）。
  // 原「团队场景」tab 的词条已随协作入口收敛退役（2026-11）。
  创建工作流: 'Create workflow',
  示例: 'Example',

  // ── 人格库运行时选择（模板体系退役后） ──
  模型档位: 'Model tier',
  默认模型: 'Default model',

  // ── 2026-08-26 全站 UX 优化新增词条 ──
  '名称需 1–128 个字符': 'Name must be 1–128 characters',
  '名称需 1–200 个字符': 'Name must be 1–200 characters',
  '加载失败（HTTP {status}）': 'Load failed (HTTP {status})',
  '归档失败（HTTP {status}）': 'Archive failed (HTTP {status})',
  '删除失败（HTTP {status}）': 'Delete failed (HTTP {status})',
  '归档中…': 'Archiving…',
  '还没有归档的 Agent': 'No archived agents yet',
  '归档的 Agent 会显示在这里，可在详情页归档。':
    'Archived agents appear here — archive from the detail page.',
  按名称排序: 'Sort by name',
  'id “{id}” 不存在，可能已被删除。': 'id “{id}” does not exist — it may have been deleted.',
  '编辑 Agent': 'Edit agent',
  未保存的更改: 'Unsaved changes',
  '有未保存的更改，确定离开？': 'You have unsaved changes. Leave anyway?',

  // ── 2026-09-17 补译（扫描测试补齐的缺项）──
  '返回 Agent 详情': 'Back to agent detail',
  '指令 (Instructions)': 'Instructions',
  '留空使用 CLI 默认模型': 'Leave empty to use the CLI default model',
  刷新列表: 'Refresh list',
}
