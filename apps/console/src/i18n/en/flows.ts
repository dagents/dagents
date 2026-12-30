/**
 * 英文词典 — flows 界面模块。
 * key 为现有中文文案（自然键）；zh-CN 模式直接显示 key，无需中文词典。
 */

export const flows: Record<string, string> = {
  // ── 列表页：scope tabs / 工具栏 ──
  '搜索工作流名称或 ID…': 'Search workflows by name or ID…',
  '搜索工作流': 'Search workflows',
  '{n} / {total} 个工作流': '{n} / {total} workflows',
  '新建工作流': 'New workflow',

  // ── 新建工作流 对话框 ──
  '基本信息': 'Basics',
  '例如 代码审查流程': 'e.g. Code review pipeline',
  '一句话说明这个工作流做什么': 'One line on what this workflow does',
  '创建后会自动跳转到画布编辑器，可在其中添加节点和连线。':
    'After creation you jump straight into the canvas editor to add nodes and edges.',
  '创建并编辑': 'Create & edit',

  // ── 列表页：空态 ──
  '还没有工作流': 'No workflows yet',
  '没有匹配的工作流': 'No matching workflows',
  '创建你的第一个工作流，编排 Agent 协作。': 'Create your first workflow to orchestrate agent collaboration.',

  // ── 列表页：flow 卡片 ──
  '展开 flow {name} 的运行记录': 'Expand run history of workflow {name}',
  '1 节点': '1 node',
  '{n} 节点': '{n} nodes',
  '1 次运行': '1 run',
  '{n} 次运行': '{n} runs',
  // ── 列表页：卡片面的「上次产出 + 下次触发」（2026-12-26 首页以结果为中心）──
  上次产出: 'Last output',
  '查看这次运行的完整结果': 'Open the full result of this run',
  '下次 {when}': 'Next {when}',
  '今天 {time}': 'Today {time}',
  '明天 {time}': 'Tomorrow {time}',
  '{weekday} {time}': '{weekday} {time}',
  '等 {n} 个定时': '{n} schedules in total',
  '已到点，等调度器起跑': 'Due — waiting for the scheduler',
  '已启用入站 Webhook：外部系统 POST 这个地址时运行':
    'Inbound webhook enabled — runs when an external system POSTs to its URL',
  // ── 案例账本（案例盈利轮 R5）：卡片面 + 展开区 ──
  '成品率 {rate}': 'Yield {rate}',
  '{cost}/份': '{cost} each',
  '{n} 次运行未计价——单位成本是下限': '{n} runs unpriced — cost per deliverable is a lower bound',
  '成品 = 完成的运行；成品率 = 成品 ÷ 已结束运行':
    'Delivered = completed runs; yield = delivered ÷ settled runs',
  总花销: 'Total spend',
  '总花销 ÷ 成品数': 'Total spend ÷ delivered',
  案例账本: 'Case ledger',
  成品: 'Delivered',
  '{done} / {total} 次': '{done} / {total} runs',
  成品率: 'Yield',
  单位成品成本: 'Cost per deliverable',
  浪费: 'Wasted',
  '（{rate}）': ' ({rate})',
  平均出品: 'Avg time',
  '{n} 次运行未计价（更早的运行或模型没有价格）——花销与单位成本是下限':
    '{n} runs unpriced (older runs or models without a price) — spend and cost per deliverable are lower bounds',
  '{n} 次运行在途，未计入': '{n} runs in flight — not counted',
  '在画布中编辑': 'Edit on the canvas',
  '编辑画布': 'Edit canvas',
  '运行此工作流': 'Run this workflow',
  '运行中…': 'Running…',
  '▶ 运行': '▶ Run',

  // ── 状态标签（STATUS_CN / SPAN_STATUS_CN，渲染处 t(map[status])）──
  '未触发': 'Not triggered',

  // ── 节点检查器 ──
  '状态': 'Status',
  '节点类型': 'Node type',
  '输入': 'Input',
  '输出': 'Output',
  '耗时': 'Duration',

  // ── 运行表头 / 图例 ──
  '成本': 'Cost',
  '时间': 'Time',

  // ── flow-template-gallery / save-flow-template-dialog（流程模板中心） ──
  // 画廊双 tab：模板库（内置模板，含「团队」分类筛选）/ 我的模板。
  '从模板创建工作流': 'Create workflow from template',
  '模板类型': 'Template type',
  模板库: 'Template library',
  我的模板: 'My templates',
  '模板包含变量，创建时回填到提示词（留空则按缺省值）。': 'This template has variables — they are substituted into prompts on creation (empty falls back to defaults).',
  '留空使用缺省值': 'Leave empty for default',
  '暂无模板。': 'No templates yet.',
  '还没有自己的模板 —— 在画布页点「另存为模板」把跑通的流程固化下来。': 'No templates of your own yet — click “Save as template” on the canvas to capture a working workflow.',
  '查看模板 {name}': 'View template {name}',
  '匿名节点': 'anonymous node',
  '降级 LLM': 'degrades to LLM',
  '节点': 'nodes',
  '删除模板 {name}': 'Delete template {name}',
  // 画布：编辑历史与控件的无障碍文案（2026-12-28 挑刺客户评审第 2 轮）
  '撤销': 'Undo',
  '重做': 'Redo',
  '撤销上一步（⌘/Ctrl + Z）': 'Undo last action (⌘/Ctrl + Z)',
  '重做（⌘/Ctrl + Shift + Z）': 'Redo (⌘/Ctrl + Shift + Z)',
  '画布控件': 'Canvas controls',
  '放大': 'Zoom in',
  '缩小': 'Zoom out',
  '适应画布': 'Fit view',
  '小地图': 'Minimap',
  // 节点类型的界面名（node-spec.ts 的展示名单源，2026-12-28）：面板 / 新建节点缺省名 /
  // 模板预览 / 检查器同一处。'开始' / '子流程' / '工具' 既有词条复用。
  'Agent (CLI)': 'Agent (CLI)',
  'HTTP 请求': 'HTTP request',
  '条件分支': 'Condition',
  '循环': 'Loop',
  '人工输入': 'Human input',
  '直接回复': 'Direct reply',
  '自定义函数': 'Custom function',
  '入口': 'Entry',
  '逻辑': 'Logic',
  '流程控制': 'Flow control',
  // 模板确认框的运行时就绪提示（2026-12-28）
  '纯 LLM 模板：不需要 Agent，用你配好的模型服务就能跑。':
    'Pure-LLM template: no Agent needed — it runs on the model service you have configured.',
  '本机还没有可用的模型服务——先配一个 LLM Provider（或装好 CLI）就能跑。':
    'No model service is available on this machine yet — add an LLM Provider (or install a CLI) and it will run.',
  '本机还没有可用的模型服务：绑定的人格与降级的 LLM 节点都跑不起来——先配一个 LLM Provider（或装好 CLI）。':
    'No model service is available on this machine: neither the bound personas nor the fallback LLM nodes can run — add an LLM Provider (or install a CLI) first.',
  '可解析的人格将绑定真实 Agent；未解析的节点自动降级为 LLM（任务指令照常执行）。': 'Resolvable personas bind to real agents; unresolved nodes degrade to LLM (tasks still run).',
  '将绑定 Agent': 'will bind agent',
  '将降级为 LLM': 'will degrade to LLM',
  '工作流已创建；{n} 个节点未解析到人格，已降级为 LLM 节点': 'Workflow created; {n} node(s) resolved to no persona and degraded to LLM nodes',
  '工作流「{name}」已创建': 'Workflow “{name}” created',
  '已删除模板「{name}」': 'Deleted template “{name}”',
  '另存为模板': 'Save as template',
  名称: 'Name',
  自定义: 'Custom',
  开发: 'Dev',
  调研: 'Research',
  运维: 'Ops',
  团队: 'Team',
  '这个模板适合什么场景？（可选）': 'What is this template for? (optional)',
  '模板名称不能为空': 'Template name is required',
  'Agent 节点将以「人格名」保存引用：实例化时自动重绑，未挂人格库则降级为 LLM 节点。': 'Agent nodes are saved as persona-name references: re-bound on instantiate, or degrade to LLM nodes without the persona library.',
  '已保存为模板（{n} 个 Agent 引用）': 'Saved as template ({n} agent reference(s))',
  '保存模板': 'Save template',

  // ── PX-CV04 另存为模板参数 chip 网格 ──
  '模板参数（实例化时回填）': 'Template params (filled on instantiate)',
  '默认值': 'Default',
  '{name} 的默认值': 'Default value of {name}',

  // ── flowise-canvas 保存拓扑干跑（方案 A4，toast 提示） ──
  '已保存，但该流程当前无法运行': 'Saved — but this workflow cannot run in its current state',
  '已保存，流程有可疑之处': 'Saved — the workflow looks suspicious',
  '等 {n} 条': '{n} issues in total',

  // ── 2026-08-26 全站 UX 优化新增词条 ──
  '工作流列表加载失败（HTTP {status}）': 'Workflow list failed to load (HTTP {status})',
  '运行失败（HTTP {status}）': 'Run failed (HTTP {status})',
  '运行已提交，但未能获取运行 ID': 'Run submitted, but no run id was returned',
  '工作流已删除': 'Workflow deleted',
  '删除工作流失败：{error}': 'Failed to delete workflow: {error}',
  '删除工作流「{name}」？此操作不可撤销。': 'Delete workflow “{name}”? This cannot be undone.',
  '新工作流名称': 'New workflow name',
  '流程结构': 'Workflow structure',
  '并行': 'parallel',
  '暂无运行记录 — 点「运行」或到画布中触发': 'No runs yet — press “Run” or trigger from the canvas',
  '运行记录': 'Run history',
  '进行中': 'In progress',
  // ── 2026-10-04 引擎新终态 + 节点画像 ──
  '部分成功': 'Partial success',
  '预算停机': 'Budget stop',
  '等待输入': 'Awaiting input',
  '节点画像': 'Node insights',
  '类节点': 'node types',
  '执行': 'Runs',
  '失败率': 'Fail rate',
  '平均': 'Avg',
  // ── 2026-10-04 版本化回滚（画布）──
  '历史版本': 'Version history',
  '版本': 'Versions',
  '回滚到此版本': 'Restore this version',
  '已回滚，画布即将刷新': 'Restored — the canvas will refresh',
  '回滚失败：{error}': 'Restore failed: {error}',
  '暂无历史版本（保存结构变更后自动存档）': 'No versions yet (snapshots are taken on structural saves)',
  '加载版本失败': 'Failed to load versions',
  '{n} 个节点': '{n} nodes',
  '查看与回滚历史版本（保存结构变更时自动存档）': 'View & restore version history (snapshots are taken on structural saves)',
  '（当前结构会先自动存档，可再回滚回来）': ' (the current structure is snapshotted first, so you can roll back again)',
  '回滚中…': 'Restoring…',
  '流程上下文': 'Workflow context',
  '上下文': 'Context',
  '运行时注入每个 LLM / Agent 节点的系统提示前部（预算内截断）；随版本快照与回滚。': 'Injected at the front of every LLM / Agent node system prompt at runtime (truncated to budget); snapshotted and restored with versions.',
  '例：本流程的领域背景、术语表、固定约束、输出风格要求…': 'e.g. domain background, glossary, fixed constraints, output style for this workflow…',
  '保存失败：{error}': 'Save failed: {error}',
  '编辑流程上下文（运行时注入 LLM / Agent 节点）': 'Edit workflow context (injected into LLM / Agent nodes at runtime)',
  '续跑': 'Resumed',
  '从断点续跑：{id}': 'Resumed from checkpoint of run {id}',
  'tokens': 'tokens',
  '创建失败（HTTP {status}）': 'Create failed (HTTP {status})',
  '未命名 Flow': 'Untitled workflow',
  '工作流加载失败': 'Failed to load workflow',
  // 画布页找不到 / 加载失败的空态（2026-12-28）
  '找不到这个工作流': 'Workflow not found',
  '回到工作流': 'Back to workflows',
  '加载失败：{reason}。请刷新重试。': 'Failed to load: {reason}. Refresh and try again.',
  '确认删除？': 'Delete?',

// ── /runs 运行历史页（PRD F5）──
'触发源': 'Source',
'画布': 'Canvas',
'画布旁观': 'Watch on canvas',
'状态筛选': 'Status filter',
'还没有运行记录': 'No runs yet',
'加载运行历史…': 'Loading run history…',
'（已删除的工作流）': '(deleted workflow)',

// ── 2026-09-04 像素级设计修复（PX-F01~F09）新增词条 ──
// generate-flow-dialog：说明行 + 生成中步骤文案轮换（PX-F06）
// 2026-12-26：说明行从引擎术语（CLI 优先 / 拓扑校验）改成「按下去会发生什么」
'生成后直接用这句话跑一次，带你到运行现场看结果':
  'Runs once with this sentence right away and takes you to the result',
'正在理解你的描述…': 'Understanding your description…',
'正在编排节点与连线…': 'Composing nodes and edges…',
'正在做拓扑校验…': 'Validating the topology…',
'仍在生成，CLI 实跑可能需要 1-3 分钟…': 'Still generating — a real CLI run may take 1–3 min…',
// flow-runs-panel：排队中状态词（PX-F08，其余状态词已在 common.ts）
'排队中': 'Queued',

  // ── 自研画布 Canvas Kit（2026-09-05，vendor/agentflow 退役） ──
  // 节点说明的界面文案（registry/node-spec.ts 的 NODE_DESCRIPTIONS，渲染处 t()）
  '工作流入口节点': 'Entry point of a workflow',
  '引用平台上的 Agent，使用其指令和模型配置进行推理': 'Runs a platform agent with its own instructions and model',
  '大语言模型调用': 'Large language model call',
  '发起 HTTP 请求': 'Makes an HTTP request',
  '基于条件的分支': 'Branches on conditions',
  '遍历列表项，逐项执行循环体': 'Runs the loop body once per item of a JSON array',
  '执行子工作流（共享本次运行的智能体与技能）': 'Runs another flow as a subflow — shares this run’s agents and skills',
  '暂停等待人工输入': 'Pauses the workflow until the user answers in the run panel',
  '直接回复用户': 'Sends a direct reply to the user',
  '执行自定义 JavaScript 代码': 'Runs custom JavaScript code',
  '添加节点': 'Add node',
  '关闭节点面板': 'Close node panel',
  '添加节点（拖拽或点击加到画布）': 'Add node (drag or click to place)',
  '搜索节点…': 'Search nodes…',
  '便签': 'Sticky note',
  '便签…': 'Sticky note…',
  '节点名称': 'Node name',
  '未知节点': 'Unknown node',
  '未知节点类型：{name}': 'Unknown node type: {name}',
  '插入变量': 'Insert variable',
  '无可用变量': 'No variables available',
  // 拓扑诊断人话层（lib/topology-explain）
  '流程数据读不出来：{detail}': 'Cannot read the flow data: {detail}',
  '流程还是空的，没有节点': 'The flow is empty — no nodes yet',
  '节点「{name}」没有类型，引擎不知道怎么跑': 'Node "{name}" has no type — the engine cannot run it',
  '节点「{name}」的类型「{type}」引擎不认识': 'Node "{name}" has an unknown type "{type}"',
  '没有「开始」节点，不知道从哪儿起跑': 'No Start node — nowhere to begin the run',
  '「开始」节点只能有一个，现在有：{names}': 'Only one Start node is allowed; found: {names}',
  '有连线指向不存在的节点': 'An edge points to a node that does not exist',
  '成环了：{path}——引擎只跑有向无环图，连线不能回指上游；要「循环直到」请用迭代节点':
    'Cycle: {path} — the engine runs DAGs only and edges must not point back upstream; use an Iteration node for "repeat until"',
  'Agent 节点「{name}」还没选 Agent，执行会失败':
    'Agent node "{name}" has no agent bound — it will fail when executed',
  '节点「{name}」引用了不存在的变量 {vars}，运行时会原样留着':
    'Node "{name}" references unknown variable(s) {vars} — they stay as literal text at run time',
  '节点「{name}」没连线，运行时会被跳过': 'Node "{name}" is not connected and will be skipped',
  '复制节点': 'Duplicate node',
  '删除节点': 'Delete node',
  '拖动便签': 'Drag note',
  '画布注释，不参与执行': 'Canvas annotation — not executed',

  // ── 重跑闭环（2026-09-08 operable terminal）──
  '以相同输入重跑（输入可再编辑）': 'Re-run with the same input (editable)',

  // ── 2026-09-17 补译（扫描测试补齐的缺项）──
  '项目目录': 'Project directory',
  '目录已添加：{name}': 'Directory added: {name}',
  '已保存 ✓': 'Saved ✓',
  '保存失败': 'Save failed',
  '把这个流程的当前配置存为可复用模板': 'Save the current workflow config as a reusable template',
  '添加新的项目目录': 'Add a new project directory',
  '模板已就绪 —— 填入任务输入，跑起来看看效果': 'Template ready — fill in the task input and give it a run',
  '立即运行': 'Run now',
  '删除此工作流': 'Delete this workflow',
  '生成中…': 'Generating…',
  // ── 轨迹视图（2026-10-01，参考 deepseek-harness Trajectory）──
  '轨迹': 'Trace',
  '时序': 'Sequence',
  '实际': 'Actual',
  '时间线投影': 'Timeline projection',
  '按记录顺序等宽排列（无需时间戳）': 'Equal-width record order (no timestamps needed)',
  '按执行时长排列，压缩空闲间隙': 'By recorded duration, idle gaps compressed',
  '按墙钟位置排列，并行与等待一目了然': 'Wall-clock positions — parallelism and waits at a glance',
  '无时间戳，已降级为时序投影': 'No timestamps — degraded to sequence projection',
  '清除框选': 'Clear selection',
  '展开全部': 'Expand all',
  '收起全部': 'Collapse all',
  '节点时间线：拖拽框选过滤台账，滚轮缩放，右键复位': 'Node timeline: drag to filter the ledger, scroll to zoom, right-click to reset',
  '暂无轨迹数据': 'No trace data yet',
  '条记录': 'records',
  '执行段数': 'Segments',
  '用量': 'Usage',
  '工具': 'Tool',
  '结果': 'Result',
  '错误': 'Error',
  '开始': 'Start',
  '结束': 'End',
  '待输入': 'Awaiting input',
  '（无输入）': '(no input)',
  '时间未知（旧数据）': 'Time unknown (legacy data)',
  '拖动调整宽度，双击复位': 'Drag to resize, double-click to reset',
  '节点泳道时间线 + 事件台账：按时间轴查看执行轨迹与过程事件':
    'Node-swimlane timeline + event ledger: execution trace on a time axis',

  // ── 产出清单聚合区（R6 渐进产物，2026-10-07）──
  '产出清单': 'Deliverables',
  // ── 删除流程的级联选项（2026-12-26 产品走查） ──
  '同时删除 {n} 条运行记录': 'Also delete its {n} run records',
  '同时删除它的运行记录': 'Also delete its run records',
  '运行记录只是执行轨迹；账单与审计不受影响':
    'Run records are only execution traces; billing and audit are unaffected',
  '工作流已删除，连同 {n} 条运行记录（账单保留）':
    'Workflow deleted, along with {n} run records (billing kept)',
  '{n} 条运行仍在进行，没有删——收尾后可在运行页删除':
    '{n} runs were still in progress and were kept — delete them from the Runs page once they finish',
  '共 {n} 项产出': '{n} deliverable(s)',
  '复制产出清单': 'Copy deliverables',
  '下载产出': 'Download deliverables',
  '{n} 项': '{n} items',
  '第 {k}/{n} 项': 'Item {k}/{n}',
  '继承自前次运行': 'Inherited from run',
  '子流程': 'Subflow',
  '未执行': 'Not executed',
  '执行中': 'Running',
  '在终端视图中查看该节点的完整过程': 'View this node’s full process in the terminal view',
  '（无产出）': '(no output)',

  // ── 运行前权限确认区（R4 声明式权限闭环，2026-10-07）──
  '权限确认': 'Permission check',
  '$exec 命令白名单': '$exec allowed commands:',
  '允许域名': 'Allowed domains:',
  '$exec 实际调用在白名单内即放行——运行时裁决':
    '$exec calls pass only if within the whitelist — decided at run time',
  'URL 含变量——运行时守卫裁决': 'URL contains variables — decided by the run-time guard',
  'URL 域名不在清单中——运行时将拒绝': 'URL hostname is not on the list — rejected at run time',
  '{n} 个 HTTP 节点未声明域名清单——起跑会被运行门拒绝；在节点里声明允许访问的域名':
    '{n} HTTP node(s) have no allowedDomains — the run gate will reject this run; declare the allowed domains on the node',
  '节点 {id} 的声明非法：{reason}': 'Node {id} has an invalid declaration: {reason}',
  '子流程内的声明以子流程画布为准':
    'Declarations inside a subflow are governed by that subflow’s own canvas',

  // ── 试运行（R10，2026-10-07 design-sharp §4.7）─────────────────────────
  '试运行': 'Trial run',
  '试运行此节点': 'Trial-run this node',
  '试运行全图': 'Trial-run the whole workflow',
  '试运行的模拟输入': 'Simulated input for the trial run',
  '外部上游输入（选中集外的入边来源）': 'External upstream inputs (incoming-edge sources outside the selection)',
  '正在查找最近一次运行的输出…': 'Looking up the latest run output…',
  '该上游节点的输出种子（留空 = 空串）': 'Output seed for this upstream node (blank = empty string)',
  '默认预填最近一次正式运行中该节点的输出；试运行不写正式历史与账单。':
    'Prefilled with this node’s output from the latest formal run; trial runs stay out of history and billing.',
  'Mock 规则（按序匹配，命中即应答）': 'Mock rules (matched in order, first hit responds)',
  '谓词值（子串/模型名）': 'Predicate value (substring / model name)',
  '应答文本（scripted 输出）': 'Response text (scripted output)',
  '添加规则': 'Add rule',
  '兜底应答（无规则命中时）': 'Fallback response (when no rule hits)',
  '真实发送请求（http 节点）': 'Send real requests (http nodes)',
  '默认跳过：http 节点不发真实请求，输出带「试运行」标注。':
    'Skipped by default: http nodes send no real requests; output carries a “trial” marker.',
  '预供 HumanInput 答案（可选）': 'Pre-supplied HumanInput answers (optional)',
  '提示语（prompt，精确匹配）': 'Prompt (exact match)',
  '预供答案': 'Pre-supplied answer',
  '添加答案': 'Add answer',
  '未预供答案的 HumanInput 将挂起（试运行不支持挂起应答）。':
    'HumanInput without a pre-supplied answer will hang (trial runs do not support awaited answers).',
  '开始试运行': 'Start trial run',
  '启动中…': 'Starting…',
  '启动失败': 'Failed to start',
  '试运行证据': 'Trial-run evidence',
  '未解析占位符 {n} 处': '{n} unresolved placeholder(s)',
  '进程内证据已随网关重启丢失，spans 仍可查（结果面板逐节点输入/输出）。':
    'In-process evidence was lost with the gateway restart; spans are still queryable (per-node input/output in the results panel).',
  '暂无 mock 调用记录': 'No mock call records yet',
  '命中': 'Hit',
  '未解析': 'Unresolved',
  '用 mock 执行通道试运行（不烧真实调用、不写正式历史）——选中节点即单点试跑':
    'Trial-run via the mock execution lane (no real calls, no formal history) — select a node to trial it alone',
  '试运行进行中 / 已收尾——本次运行不写入正式历史与用量账单':
    'Trial run in progress / finished — this run stays out of formal history and usage billing',
  // 试运行停在等待输入（产品经理走查第 3 轮 P2-3：试运行不能应答，网关收尾为已停止）
  '试运行停在「等待输入」节点「{node}」：试运行不支持应答——再试时在对话框里给它预供答案；要边跑边答请用正式运行。':
    'The trial run stopped at the “waiting for input” node “{node}”: trial runs cannot take answers — pre-fill an answer for it in the dialog when you trial again; to answer while it runs, use a real run.',
  // ── 诊断分级 + 节点拒绝（R9 9c/9d，design-sharp §2.3/§2.4）────────────
  '已拒绝（可重试）': 'Rejected (retryable)',
  '已保存，有 {n} 处可修复': 'Saved — {n} fixable issue(s)',
  '可修复：{repair}': 'Fixable: {repair}',

  // ── 可恢复性（2026-10-07，design-recover §4.3——R3 stopped / R2 暖缓存）──
  '已停止': 'Stopped',
  '已中断': 'Interrupted',
  '已中断（可恢复）': 'Interrupted (resumable)',
  '▶ 重新运行': '▶ Run again',
  '来自缓存': 'From cache',
  '暖缓存重跑': 'Warm re-run',
  '全新重跑': 'Fresh re-run',
  '暖缓存自 {id}': 'warm from {id}',
  '暖缓存自：{id}': 'Warm-cached from run {id}',
  '复用谱系链上未受影响节点的产出（⚡ 命中零调用），只重跑改过的部分':
    'Reuse outputs of unaffected nodes along the lineage (⚡ hits cost nothing) — only re-run what changed',
  // token 双口径（R2.3，2026-10-08 修复）
  '谱系继承': 'inherited',
  '谱系继承 = 前驱 runs 的累计用量（含本 run 复用的缓存产出）':
    'Inherited = total usage of ancestor runs (incl. outputs reused from cache by this run)',

  // ── 结果面板成本（案例盈利轮） ──
  '本次新增成本（不含复用的缓存节点）': 'Cost incurred by this run (excludes reused cached nodes)',
  // 首页：运行门拒绝横幅 / 卡片「等你应答」与「上次跳过」标签（2026-12-29 产品走查第 1 轮）
  '去画布修': 'Fix on canvas',
  '要改的节点：{nodes}': 'Nodes to fix: {nodes}',
  // 每份成本读数（2026-12-31 产品经理走查第 2 轮 P3-4）：有用量但没有一分钱计过价时直说
  '成本未计价': 'Cost unpriced',
  '有 token 用量但单价未知——成本读不出来': 'Token usage exists but the unit price is unknown — cost cannot be read',
  '{n} 条运行在等你应答': '{n} runs are waiting for your answer',
  '有运行在等你应答': 'A run is waiting for your answer',
  '流程停在「等待输入」——应答后它会从这里接着跑；不去应答，24 小时后自动结束':
    'The workflow is paused on “waiting for input” — it continues from here once you answer; without an answer it ends automatically after 24 hours',
  '上次跳过 · 上一轮没跑完': 'Last fire skipped · previous run still going',
  '上一次定时触发时上一轮还没结束（含在等你应答），重叠保护没有起新的一轮；想每期都跑就在定时对话框里关掉重叠保护或拉长间隔':
    'When the last scheduled fire came, the previous run had not finished yet (possibly waiting for your input), so overlap protection did not start a new one; to fire every time, turn overlap protection off or widen the interval in the schedule dialog',
}
