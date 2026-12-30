/**
 * 英文词典 — 全局运行页 / 侧栏活动角标 / 画布「定时」与「Webhook」对话框
 * （2026-11 后台工作流）。
 *
 * key 为中文文案（自然键）；zh-CN 模式直接显示 key，无需中文词典。
 *
 * 本模块只收**新**词条：与既有六模块（common / agents / flows / settings /
 * chat / agent-factory）零同键 —— 词典 spread 合并、同名键静默覆盖，重定义既有
 * 键会悄悄改掉别处的译文（如「运行」已被运行按钮与状态词共用）。唯一性由
 * `__tests__/runs-dict.test.ts` 钉住。
 *
 * 来源 / 分组标签（lib/runs 的 RUN_SOURCE_LABEL 等映射表经 `t(label)` 渲染）
 * 与 STOP_REASON_LABEL 里此前缺译的两词也在这里 —— 扫描测试只看字面量键，
 * 映射表的词条由 lib 单测钉住。
 */
export const runs: Record<string, string> = {
  // ── 来源 / 分组 / 状态词（lib/runs 映射表 + 页面共用）──
  全部来源: 'All sources',
  所属工作流: 'Workflow', // 运行页的筛选标签与列头（单数）；导航里的「工作流」在 common.ts 译作 Workflows
  手动: 'Manual',
  定时: 'Scheduled',
  Webhook: 'Webhook',
  历史: 'Legacy',
  // STOP_REASON_LABEL 里此前缺译的三词（扫描测试只看字面量，映射表词条不在其内）
  已被新执行取代: 'Superseded',
  模型错误: 'Model error',
  'Provider 故障': 'Provider failure',
  已起跑: 'Started',
  补跑: 'Ran late (catch-up)',
  已跳过: 'Skipped',
  // 花费上限已到（2026-12-26）：不叫「已跳过」——之后的每一次都会被拦
  '预算已超，未起跑': 'Over budget — not started',
  起跑失败: 'Failed to start',

  // ── 侧栏「进行中」角标 ──
  '{n} 个进行中': '{n} in progress',
  // 耗时列的在途占位（与分组标签「进行中」分开成键：那一处译作 in progress）
  '进行中…': 'Running',

  // ── /runs 页头 ──
  全部运行: 'All runs',
  '跨工作流的全部运行 —— 手动、定时、Webhook 触发的都在这里，状态实时刷新。':
    'Every run across your workflows — manual, scheduled and webhook-triggered — with live status.',
  实时: 'Live',
  轮询: 'Polling',
  '实时连接已建立 —— 任意运行状态变化会立即刷新':
    'Live connection established — any run status change refreshes the list instantly',
  '实时连接断开 —— 每 10 秒轮询刷新': 'Live connection down — refreshing every 10 seconds',

  // ── /runs 筛选 ──
  来源筛选: 'Source filter',
  按工作流筛选: 'Filter by workflow',
  全部工作流: 'All workflows',

  // ── /runs 表格与行内动作 ──
  输入预览: 'Input preview',
  打开: 'Open',
  去应答: 'Answer',
  '取消这次运行？正在执行的节点会被中止。':
    'Cancel this run? Nodes that are executing will be aborted.',
  已从断点继续: 'Resumed from checkpoint',
  '续跑失败：{reason}': 'Resume failed: {reason}',
  '重跑失败：{reason}': 'Re-run failed: {reason}',
  已加载全部: 'All runs loaded',

  // ── /runs 空态（三种来源）──
  没有匹配的运行: 'No matching runs',
  '试试调整筛选条件，或清除筛选。': 'Try adjusting the filters, or clear them.',
  '运行有三种来源 —— 任选其一开始：': 'Runs come from three sources — pick one to begin:',
  手动运行: 'Run manually',
  '在工作流页或画布上点「运行」，输入任务后立即起跑。':
    'Click “Run” on the workflows page or the canvas; enter a task and it starts right away.',
  '在画布顶栏「定时」里配一条 cron，到点自动在后台起跑。':
    'Set up a cron in the canvas toolbar’s “Schedule” — it fires on its own in the background.',
  '在画布顶栏「Webhook」里拿到一个地址，让外部系统 POST 来触发。':
    'Get a URL from the canvas toolbar’s “Webhook” and let external systems trigger it with a POST.',
  去工作流: 'Open workflows',

  // ── 画布顶栏触发入口 ──
  有启用中的定时配置: 'Has an enabled schedule',
  '配置 cron 定时在后台起跑': 'Set up a cron schedule to run in the background',
  'Webhook 已启用': 'Webhook enabled',
  '配置入站 Webhook 地址': 'Set up an inbound webhook URL',

  // ── 「定时」对话框 ──
  定时触发: 'Scheduled triggers',
  '按 cron 表达式在后台按时起跑「{name}」，无需开着任何页面。':
    'Run “{name}” in the background on a cron schedule — no page needs to stay open.',
  定时配置: 'Schedules',
  '还没有定时配置。': 'No schedules yet.',
  网关本地时区: 'gateway local time',
  下次运行: 'Next run',
  已停用: 'Disabled',
  停用: 'Disable',
  从未触发: 'Never triggered',
  '（网关停机期间错过，不补跑）': '(missed while the gateway was down — not backfilled)',
  '（上一轮仍在进行，没有叠新一轮）': '(the previous run is still in progress — no new run)',
  '（花费已达上限，新的运行暂停起跑）':
    '(spend limit reached — new runs are paused; change it in Settings → Usage & cost)',
  错过补跑: 'Catch-up on',
  允许并行: 'Overlap allowed',
  查看运行: 'View run',
  新建定时: 'New schedule',
  编辑定时: 'Edit schedule',
  '删除这条定时配置？之后不会再自动起跑。':
    'Delete this schedule? It will not run automatically any more.',
  已删除定时配置: 'Schedule deleted',
  删除失败: 'Delete failed',
  已创建定时配置: 'Schedule created',
  该表达式不会触发: 'This expression never fires',
  '可选，便于识别，如「每天九点晨报」': 'Optional, for reference — e.g. “9am brief”',
  时区: 'Timezone',
  '留空 = 网关本地时区': 'Leave blank for the gateway’s local time',
  'cron 表达式': 'Cron expression',
  '例如 0 9 * * *（每天 09:00）': 'e.g. 0 9 * * * (every day at 09:00)',
  '输入表达式后即时预览未来 5 次触发时刻。': 'Type an expression to preview the next 5 runs.',
  '校验中…': 'Checking…',
  '预览不可用 —— 提交时由网关校验。': 'Preview unavailable — the gateway validates on submit.',
  '接下来 {n} 次': 'Next {n}',
  // 重复方式（2026-12-26 产品走查：会写 cron 的人不需要帮助，不会写的只能去查资料）
  重复方式: 'Repeats',
  每天: 'Daily',
  每周: 'Weekly',
  每隔: 'Every',
  星期: 'Weekdays',
  周日: 'Sun',
  周一: 'Mon',
  周二: 'Tue',
  周三: 'Wed',
  周四: 'Thu',
  周五: 'Fri',
  周六: 'Sat',
  小时: 'hours',
  分钟: 'minutes',
  '至少选一天': 'Pick at least one day',
  '由上面的选择生成；直接修改这里就变成自定义表达式':
    'Generated from the choices above; edit this directly to make it a custom expression',
  '每次起跑时交给流程的任务内容；留空则不带输入':
    'Task content handed to the flow on each start; leave blank for no input',
  '（已删除的目录）': '(deleted directory)',
  创建后立即启用: 'Enable right away',
  交付策略: 'Delivery policy',
  '错过的触发补跑一次': 'Run once after a missed trigger',
  '电脑休眠或网关停机期间错过的触发，恢复后立即补跑（7 天内）':
    'A trigger missed while the computer was asleep or the gateway was down runs once on resume (within 7 days)',
  '上一轮没跑完就跳过本次': 'Skip while the previous run is still going',
  '上一轮运行仍在进行（含等待输入）时不叠新一轮，避免重复交付与双倍成本':
    'Do not stack a new run while the previous one is still running (including awaiting input) — avoids duplicate deliveries and double cost',

  // ── 「Webhook」对话框 ──
  'Webhook 触发': 'Webhook trigger',
  '重复投递保护：带相同 Idempotency-Key 的请求只起跑一次，重复的请求拿回同一个 runId；触发过于频繁会得到 429（每个 Webhook 每分钟至多 30 次起跑，响应带 Retry-After）。':
    'Duplicate protection: requests with the same Idempotency-Key start the flow once — repeats get the same runId back; too many triggers return 429 (at most 30 starts per minute per webhook; the response carries Retry-After).',
  '调用示例——把 <token> 换成你保存的地址。': 'Example call — replace <token> with the address you saved.',
  '给外部系统一个地址：POST 到它就在后台起跑「{name}」，请求体作为运行输入。':
    'Give external systems a URL: a POST to it runs “{name}” in the background, with the request body as the run input.',
  未配置: 'Not configured',
  '启用 Webhook': 'Enable webhook',
  上次触发: 'Last triggered',
  尚未触发: 'Never triggered',
  'Webhook 地址': 'Webhook URL',
  'Token 只显示这一次 —— 网关只保存它的哈希，关掉后就无法再查看。请立即复制保存。':
    'The token is shown only once — the gateway stores just its hash and cannot show it again. Copy it now.',
  '地址相对于网关（本机默认 {origin}）—— 替换成你的网关地址即可。':
    'The URL is relative to the gateway ({origin} locally by default) — swap in your own gateway address.',
  '复制 curl 示例': 'Copy curl example',
  复制地址: 'Copy URL',
  '地址已在配置时显示过（只显示一次）。没有保存？点下方「重新生成 token」换一个新地址。':
    'The URL was shown when it was configured (once only). Lost it? Use “Regenerate token” below to get a new one.',
  '已停用：外部系统 POST 该地址会得到 409，重新启用后原地址继续有效。':
    'Disabled: external POSTs to this URL get a 409; the same URL works again once re-enabled.',
  '启用后得到一个地址 /api/v1/hooks/<token>，外部系统 POST 到它即起跑。':
    'Enabling issues a URL, /api/v1/hooks/<token>; an external POST to it starts a run.',
  '请求体若是含字符串 input 字段的 JSON 对象，取该字段作为运行输入；否则整个请求体原文即输入（上限 64KB）。':
    'If the body is a JSON object with a string `input` field, that field becomes the run input; otherwise the raw body is the input (64KB max).',
  'Webhook 触发的运行在这个目录里执行。': 'Webhook-triggered runs execute in this directory.',
  保存目录: 'Save directory',
  启用失败: 'Failed to enable',
  停用失败: 'Failed to disable',
  '重新生成 token': 'Regenerate token',
  '换一个新地址；旧地址立即失效，新 token 同样只显示一次。':
    'Issue a new URL; the old one stops working immediately, and the new token is again shown only once.',
  '重新生成 token？旧地址立即失效，新 token 只显示一次。':
    'Regenerate the token? The old URL stops working immediately, and the new token is shown only once.',
  重新生成失败: 'Failed to regenerate',
  '删除 Webhook': 'Delete webhook',
  '外部系统将无法再触发这个流程。': 'External systems will no longer be able to trigger this workflow.',
  '删除 Webhook？外部系统将无法再触发这个流程。':
    'Delete the webhook? External systems will no longer be able to trigger this workflow.',
  '已删除 Webhook': 'Webhook deleted',

  // ── 行内看产出 / 删除运行记录（2026-12-26 产品走查） ──
  '展开这次运行的产出': 'Show what this run delivered',
  '收起这次运行的产出': 'Hide what this run delivered',
  '加载产出…': 'Loading output…',
  '读取产出失败：{error}': 'Failed to load output: {error}',
  '在画布中打开': 'Open in canvas',
  终稿: 'Final output',
  '运行还没结束，收尾后在这里看产出。': 'This run is still going — its output shows here once it finishes.',
  '这次运行没有留下产出——看行里的错误摘要，或在画布里查过程。':
    'This run left no output — see the error in the row, or open it in canvas for the details.',
  '正文较长，只显示前 {n} 字（共 {total} 字）——全文在画布里':
    'Long text — showing the first {n} of {total} characters. The full text is in the canvas.',
  '这一项没有可显示的正文': 'This item has no text to show',
  '产出项数较多，只列出前一部分——完整清单在画布里':
    'Many output items — only the first part is listed. The full list is in the canvas.',
  '删除这条运行记录？执行轨迹会一并删除，账单保留；此操作不可撤销。':
    'Delete this run record? Its execution trace is removed too; billing is kept. This cannot be undone.',
  已删除运行记录: 'Run record deleted',
  '删除运行记录失败：{reason}': 'Failed to delete run record: {reason}',
  '清除已删除流程的记录（{n}）': 'Clear records of deleted workflows ({n})',
  '流程已经删了、运行记录还留着的行': 'Runs whose workflow has since been deleted',
  '清除 {n} 条已删除流程的运行记录？账单保留；此操作不可撤销。':
    'Clear {n} run records of deleted flows? Billing is kept. This cannot be undone.',
  '已清除 {n} 条运行记录': 'Cleared {n} run records',
  '清除失败：{reason}': 'Clear failed: {reason}',

  // ── 成本（案例盈利轮：每次运行的实测成本上表） ──
  '耗时 / 成本': 'Duration / cost',
  成本按厂商上报金额或内置价格表估算:
    'Cost is the vendor-reported amount or an estimate from the built-in price table',

  // ── 运行现场页 /runs/:runId（2026-12-26，说需求 → 直接出结果） ──
  '找不到这次运行': 'Run not found',
  '它可能已被删除，或链接不对。': 'It may have been deleted, or the link is wrong.',
  '去运行页': 'Go to runs',
  '回到运行页': 'Back to runs',
  运行页: 'Runs',
  '查看是怎么做的': 'See how it was done',
  '项目目录已删除': 'Project folder unregistered',
  '从这里继续': 'Resume from here',
  '再跑一次': 'Run again',
  '提交中…': 'Submitting…',
  '同样的输入再跑一遍；没变的节点直接复用上次的结果':
    'Run the same input again; unchanged nodes reuse their previous results',
  '这次给的输入': 'Input for this run',
  // 现场页直接应答（2026-12-28）
  '也可以去画布里应答（还能插话）': 'Or answer on the canvas (where you can also interject)',
  '等待你的输入': 'Waiting for your input',
  '应答窗将于 {time} 关闭，过期自动结束': 'The answer window closes at {time}; the run ends automatically after that',
  '流程在等你的输入，但它所属的流程已被删除——没法在这里应答。':
    'The run is waiting for your input, but its workflow has been deleted — it cannot be answered here.',
  '已提交，等待流程继续…': 'Submitted — waiting for the run to continue…',
  '已提交，流程接着跑…': 'Submitted — the run continues.',
  '回答后流程会从这里接着跑。': 'Answer and the run continues from here.',
  // 可点的选项 / 推荐回答（answer-suggestions.tsx，2026-12-29）
  '选项': 'Options',
  '推荐回答': 'Suggested answers',
  '正在准备几个推荐回答…': 'Preparing a few suggested answers…',
  '点一个填入，也可在下面自己写': 'Click one to fill it in, or write your own below',
  '点一条填入，可再改': 'Click one to fill it in — you can still edit it',
  '其他（自己写）…': 'Other (write your own)…',
  '流程在等你的输入——到画布里应答，它会接着跑。':
    'The workflow is waiting for your input — answer in the canvas and it continues.',
  '这次运行读不出来——网关可能暂时不可用。':
    'This run could not be loaded — the gateway may be temporarily unavailable.',
  '运行过程': 'Run process',
  '正在跑：{nodes}': 'Working on: {nodes}',
  '正在启动，等第一个节点开始…': 'Starting — waiting for the first node…',
  '已完成 {n} 个节点': '{n} nodes done',
  '还没有输出——节点一开始工作，这里就会滚动显示。':
    'No output yet — it starts streaming here as soon as a node begins working.',
  '过程读取失败——运行可能还在后台跑。':
    'Could not read the process — the run may still be going in the background.',
  '有节点没跑成，其余产出如下': 'Some nodes failed — the rest of the output is below',
  '花费超出这次运行的预算，已停机': 'This run exceeded its budget and was stopped',
  '运行没跑成': 'The run did not finish',
  '是哪个节点出的问题，在「查看是怎么做的」里能看到。':
    'Open "See how it was done" to find which node failed.',
  '查看过程': 'View process',
  '没有留下过程记录': 'No process record was kept',
  '这个流程已经被删除——产出还在，但没法再跑或查看过程。':
    'This workflow has been deleted — the output is still here, but it cannot be rerun or inspected.',

  // ── 对结果提意见（运行现场页的意见框，2026-12-26） ──
  '对结果提意见': 'Give feedback on the result',
  '结果不满意？说一句，我改了流程再跑一遍':
    'Not happy with the result? Say what to change — the workflow is revised and run again',
  '没跑成？说说哪里不对，我改了流程再跑一遍':
    'Did not finish? Say what went wrong — the workflow is revised and run again',
  '例如：太长了，压到 500 字以内；再加一节「风险提示」':
    'e.g. Too long — keep it under 500 words; add a "Risks" section',
  '例如：第二步总失败，换一种做法': 'e.g. The second step keeps failing — try another approach',
  '按意见修改并重跑': 'Revise & run again',
  '正在按意见修改…': 'Revising the workflow…',
  '改好了，正在起跑…': 'Revised — starting the run…',
  '只改受意见影响的节点，其余节点复用这次的结果；上一版可在画布的版本历史里回滚':
    'Only the affected nodes change; the rest reuse this run\'s results. The previous version can be restored from the canvas version history',
  '看过意见后判断流程不用改。把意见说得更具体些（改哪一部分、改成什么样），或直接点「再跑一次」。':
    'The workflow was left as is. Be more specific (which part, change it to what), or just click "Run again".',
  '改出来的流程没通过校验（已自动修复一轮）：{errors}':
    'The revised workflow failed validation (one automatic repair was tried): {errors}',
  '没能按意见修改：{reason}': 'Could not revise the workflow: {reason}',
  '流程已按你的意见改好了，但没能起跑：{reason}':
    'The workflow was revised, but the run could not start: {reason}',
  '已按你的意见修改了流程：{changes}': 'The workflow was revised per your feedback: {changes}',
  '（改动了 {n} 个节点，其余复用了上次的结果）':
    ' ({n} node(s) changed; the rest reused the previous results)',
  知道了: 'Got it',

  // ── 运行期间改动的文件（运行现场页，2026-12-26） ──
  '运行期间改动的文件': 'Files changed during this run',
  '按修改时间推断': 'Inferred from modification time',
  '按修改时间落在这次运行的时间段里推断：同一时段里你自己改的文件也会列进来；运行结束后被删掉或又改过的文件不会出现。':
    'Inferred from file modification times within this run’s window — files you edited yourself during that time are listed too; files deleted or edited again after the run do not appear.',
  '正在读取改动…': 'Loading changes…',
  '项目目录已不在磁盘上：{path}': 'Project folder is no longer on disk: {path}',
  '运行期间项目目录里没有文件变动': 'No files in the project folder changed during this run',
  '改动较多，只列出前 {n} 个': 'Many changes — showing the first {n}',
  '文件较大，只显示前面的部分': 'Large file — only the first part is shown',
  '这类文件只列出路径，不提供预览': 'This file type is listed by path only — no preview',
  '复制路径': 'Copy path',
  '已复制路径': 'Path copied',
  '再试一次': 'Try again',
  // 网关拒绝信封的人话层（lib/gateway-error-explain）
  '已达{window}花费上限（上限 {limit}，已花 {spent}）——新的运行暂停起跑，到 {time} 自动恢复；在途的运行不受影响。上限在「设置 → 用量与成本」里调整':
    '{window} spending limit reached (limit {limit}, spent {spent}) — new runs are paused until {time}; running runs are unaffected. Change the limit under Settings → Usage & cost',
  '运行仍在进行（或正在等待输入）——先取消，收尾后再删除':
    'The run is still in progress (or waiting for input) — cancel it first, then delete once it has finished',
  '这条运行已经结束了，没有可取消的执行': 'This run has already ended — there is nothing to cancel',
  '触发过于频繁——同一个 Webhook 每分钟至多 30 次起跑，稍后再试':
    'Too many triggers — a webhook can start at most 30 runs per minute; try again shortly',
  '请求体过大（上限 64KB）': 'Request body too large (limit 64KB)',
  请求失败: 'Request failed',
  '已按你的要求停止': 'Stopped at your request',
  '上次没起来 · 花费已达上限': 'Last fire skipped · spend limit reached',
  '上次起跑失败': 'Last fire failed to start',
  '上一次定时触发被花费上限拦下了，没有起跑；上限在「设置 → 用量与成本」里调整':
    'The last scheduled fire was blocked by the spend limit and never started; change the limit under Settings → Usage & cost',
  '上一次定时触发没能起跑': 'The last scheduled trigger did not start a run',
  '{n} 条定时上次没起来': 'Schedules that did not start last time: {n}',
  // 首页卡片状态徽章走运行页词表（lib/runs 的 runStatusBadge；「排队中」词条在 flows 词典）+ 终稿的状态帽（挑刺客户第 4 轮）
  '没有全部完成 · {status}': 'Not fully completed · {status}',
  '这次运行没有全部完成——终稿来自已跑完的节点，没跑成的部分看过程':
    'This run did not finish completely — the final output comes from the nodes that did; see the process for what did not',

  // cron / 时区校验的人话（lib/flow-triggers 的 cronIssueText，按网关 code + reason 出）
  '时区名不认识：「{zone}」——要填 IANA 名称（如 Asia/Shanghai），留空 = 网关本地时区':
    'Unrecognized timezone “{zone}” — use an IANA name such as Asia/Shanghai, or leave it empty for the gateway’s local time',
  '表达式要正好 5 段（分 时 日 月 周），用空格隔开——现在是 {n} 段':
    'The expression needs exactly 5 fields (minute hour day month weekday), separated by spaces — it has {n} now',
  '分钟字段超出范围（允许 0–59）': 'The minute field is out of range (allowed 0–59)',
  '小时字段超出范围（允许 0–23）': 'The hour field is out of range (allowed 0–23)',
  '日字段超出范围（允许 1–31）': 'The day-of-month field is out of range (allowed 1–31)',
  '月字段超出范围（允许 1–12）': 'The month field is out of range (allowed 1–12)',
  '星期字段超出范围（允许 0–7）': 'The weekday field is out of range (allowed 0–7)',
  '第 {n} 段「{text}」有认不了的字符': 'Field {n} (“{text}”) contains characters that can’t be read',
  '有一段是空的——多半是结尾多了逗号或空格':
    'A field is empty — usually a trailing comma or space',
  '范围的起点比终点大：「{text}」': 'Range start is greater than its end: “{text}”',
  '步长要写在通配符或范围上（如 */5、0-30/5），不能写「{text}」':
    'Steps go on a wildcard or a range (e.g. */5, 0-30/5), not on “{text}”',
  '这种写法不支持：「{text}」': 'Unsupported syntax: “{text}”',
  '表达式解析不了——按「分 时 日 月 周」五段写，如「*/10 * * * *」':
    'The expression can’t be parsed — write five fields (minute hour day month weekday), e.g. */10 * * * *',
  'cron 表达式非法': 'Invalid cron expression',
  时区名非法: 'Unrecognized timezone',
  '该 cron 表达式不会触发': 'This cron expression never fires',
  '运行输入过大（{chars} 字符，上限 {limit}）': 'Run input is too large ({chars} chars, limit {limit})',
  'cron 表达式过长（上限 {limit} 字符）': 'Cron expression is too long (limit {limit} characters)',
  '请填写 cron 表达式': 'Enter a cron expression',
  // 现场页：出错节点 / 自定义代码节点的人话层（2026-12-29 产品走查第 1 轮）
  '出错节点：{name}': 'Failing node: {name}',
  '去画布改这个节点': 'Fix this node on canvas',
  '自定义代码节点抛了异常：{message}': 'A custom code node threw: {message}',
  '（没有错误信息）': '(no error message)',
  '错误像是上游服务暂时不可用（503 / 超时一类）——通常是临时故障，可以直接重跑；反复出现再打开这个节点的代码，看它调用的服务。':
    'The error looks like an upstream service being temporarily unavailable (503 / timeout) — usually transient, so you can simply rerun; if it keeps happening, open this node’s code and check the service it calls.',
  '这个节点的代码在运行期抛了错。展开「查看过程」看完整栈，到画布改这个节点的代码。':
    'This node’s code threw at run time. Expand “View process” for the full stack, then fix the node’s code on the canvas.',
}
