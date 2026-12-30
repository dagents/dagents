# Changelog

All notable changes to Dagents are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **产品经理走查第 3 轮（收口轮）：人话层接进真实链路、配置态的死路与自相矛盾（2026-12-31）**
  — 这轮的硬伤集中在一个模式：修复逻辑在、中间层把它断了。修了 8 条，其中 3 条是「写了但
  没送达」的真 bug：
  - **「一句话生成」没有模型时的预警前置**：打开对话框就读一次「现在能不能跑模型」，CLI 与
    Provider 皆无时在按钮上方出琥珀色一行「现在生成一定失败」+「去设置」（本机落「CLI 运行
    时」页、容器落 Provider 页），不拦提交。
  - **Provider 空态不再自相矛盾**：本机没有 CLI 时不再说「不配置也能跑」（首页横幅刚说完
    「不配置就不能跑」），改成「先配一个 LLM Provider（或装好 CLI）才能跑」+「查看 CLI 运行时」。
  - **「CLI 运行时」页就地给安装入口**：未安装的行显示可复制的安装命令（`npm install -g
    @anthropic-ai/claude-code@latest` / `npm install -g openclaw@latest`，与 docker-entrypoint
    装的是同一批包）+「安装指南」外链 +「去配 LLM Provider」的另一条路；首启横幅「去设置」
    按缺什么落 tab（本机缺 CLI → 运行时页）。单源 `lib/cli-install-hints.ts`。
  - **对结果提意见失败复用生成失败的人话层**：模型这一跳没成（502）时，「根本没模型」与
    「这次没答上来」分开说，前者给「去设置」（此前一段原文、没有去处）。`ReviseError` 带 `stage`。
  - **试运行停在等待输入有说明、有出口**：撞上没预供答案的 HumanInput 时，画布的试运行标记条
    说清「停在哪个节点、试运行不支持应答、再试时预供答案」，挂起节点的产出清单行标「已停止」
    （`lib/trial-stopped-at-input.ts`）。
  - **站外通知的说明列全四类事件**：补上「定时任务没起来」——无人值守场景里最值钱的一条推送，
    此前文案漏了。
  - **起跑被拒的横幅只说一遍**：网关原文折进「技术细节」（此前当第二行平铺，预算 402 时同一句
    连出两遍、日期一处带年一处不带）。
  - **模板确认框「去设置」后回得来**：记下「刚才是哪张」（sessionStorage，30 分钟内有效、读一次
    即清），回首页自动重开那张模板的确认框；设置页保存 Provider 成功的 toast 带「继续创建」。
    单源 `lib/template-resume.ts`。
- **产品经理走查第 2 轮：主线之外的短板（2026-12-31）** — 镜头转向运行页 / 设置页 / 智能体 /
  工厂 / 手机视口，修了 9 条，其中一条是真 bug：
  - **配好 Provider 之后全站仍说「没有模型」**（P1）：`use-model-readiness` 把清单按 `data`
    是数组读，而信封是 `data.providers`，`hasProvider` 恒 false——新用户按横幅指引配完回首页，
    横幅纹丝不动、模板确认框照样说「跑不起来」。修正解包 + 停用的 Provider 不算就绪。
  - **应用内的运行通知可点了**：完成 / 失败 toast 带「查看结果」、等待输入带「去应答」，直达
    现场页（此前只有桌面通知可点，而浏览器通知权限经常是「已拒绝」）；流程名缓存由首页列表 /
    运行页行预热，通知正文不再因为详情路由慢而退成 runId 短码。
  - **Agent 详情页常驻「使用它的流程」**：引用只在删除确认框里才出现，页面也没有「去用它」；
    现在有引用列流程（可点去画布），零引用给「去新建一个工作流」。
  - **审计日志**：删除流程的审计 detail 带被删流程的名字、目标列在 UUID 前缀旁显示名字；
    「动作类型」动词 chip（创建 / 更新 / 删除 / 其他，网关 `GET /api/v1/audit?verb=`）与精确
    动作名的候选下拉——此前得先猜中 `workflow.delete` 这种内部命名才筛得出来。
  - **手机上的设置页**：tab 行右缘渐隐提示可滑、切 tab 时把选中的滚进视野；Provider 表的
    「操作」列钉在右缘（此前四个按钮整体在 390px 视口外）。
  - **工厂**：名单池没加载完就点预设不再静默丢掉——先说一句，加载完自动套用。
  - **成本读数**：`$0.0000/份` → `$0/份`，不足一分 → `<$0.01/份`；有用量但没有一分钱计过价
    时说「成本未计价」而不是「≥$0.0000/份」。
  - **一句话生成失败**按原因分叉：模型没答上来（没模型 → 去设置；有模型 → 稍等重试）/ 答了
    但画不出流程（把需求说具体 + 示例）/ 输出太大（拆小）。单源 `lib/generate-failure-explain.ts`。
- **产品经理走查第 1 轮：缩短用户操作路径、补上看不见的信息（2026-12-29）** — 以「任务 →
  步数 → 阻塞点」把首页 / 运行页 / 现场页 / 画布走了一遍，修了 10 处，顺手修了三处走查中
  撞见的真 bug：
  - **入口统一落运行现场页**：首页卡片「运行」、展开区运行行的「打开」、续跑 / 重跑后的
    跳转、应用内与桌面通知的点击都去 `/runs/:runId`（`runPageHref` 单源；此前落画布旁观
    ——在卡片上点运行的人要的是结果，却先看到一张节点图）。画布旁观的页头新增「运行
    现场页」链接（画布 ↔ 现场页此前是单向桥）。
  - **起跑被运行门拒绝不再「点了没反应」**：首页顶部横幅 = 是什么 + 修法 + 「要改的节点：
    <画布上的名字>」+「去画布修」直达那个节点（只有一个节点时带 `?node=<id>`，画布直接
    打开它的检查器；预算 / 并发那类不是流程的问题，不出按钮）；运行对话框提交**之前**
    就显示权限摘要（未声明域名的 http 节点不必等被拒才知道）；引擎语法说明折进「高级」。
    单源 `lib/run-gate-rejection.ts`。
  - **挂起等输入在首页可见**：流程卡片出「有运行在等你应答 / N 条运行在等你应答」标签，
    点直达那条运行的应答框（此前被「最近一次已收尾」盖掉，无人值守的漏应答 = 漏交付）。
    网关 `POST /api/v1/runs/summary` 每行多回 `awaitingRunId` / `awaitingCount`。
  - **失败的运行说得出是哪个节点**：现场页错误块多一行「出错节点：<名字>」+「去画布改
    这个节点」（直达检查器）；运行页 / 卡片展开区的失败行先给人话结论（`lib/run-error-explain
    .ts` 新增 `custom-function` 一类：函数抛错，像 503 / 超时的提示「直接重跑」）。
    `?node=<id>` 深链由 `FlowEditor.initialOpenNodeId` 实现：选中节点、布局稳定后开一次
    检查器，节点不在眼前时挪到视野中间。
  - **首页卡片的「定时」「Webhook」标签可点**（直达画布的对应对话框，此前点了没反应、改
    时间要绕四步）；定时重叠保护的「上次跳过 · 上一轮没跑完」不再是看不见的状态。
  - **Webhook 示例地址不再写死 127.0.0.1:8080**：按本控制台连接的网关出（BFF
    `GET /api/gateway-info` 按 `GATEWAY_URL` 只认环回地址，桌面版端口让位 / 多开一份网关
    时复制出去的才是对的），并明说经反向代理 / Docker 对外时要换成实际地址。
  - 顺手修的真 bug：① **run 终态可能先于最后一个节点的终态可见**——点开「运行失败」通知
    时出错节点还亮着「运行中」、现场页找不到出错节点；`span-writer` 新增 `flush()`，直跑 /
    续跑·应答 / 试运行 / 子流程四条收尾路径都先等节点终态落库（上限 5 秒）。② `?node=`
    深链在开发模式永远开不出检查器（StrictMode 把 effect 跑两遍，清理那一拍清掉了计时器；
    且 React Flow 同步受控选中态时会先报一次空选择，把刚开的面板关掉）。③ 目录清单接口
    回包形状不对时首页整页白屏（`fetchDirectories` 形状不对当空清单）；预算 402 的拒绝
    横幅此前也给「去画布修」（去了也没得改）。

- **挂起应答有推荐选项了：节点没给选项时按需生成几条完整回答，点一下就能继续（2026-12-29，
  用户反馈「等待你的输入这个弹窗为什么没有推荐的选项？用户很懒的尽量提供选项，再提供
  其他可输入的输入框」）** — 此前「等待你的输入」只有两种长相：选择型是一个下拉，自由
  文本型是一个空文本框（一句话生成 / 工厂产出的节点多半是后者，问题是一大段「请提供
  姓名、职业、风格…」），懒用户对着空框不知从何写起。现在选项摆成可点的卡片，输入框
  始终在场；节点没给选项时，人打开应答面板的那一刻按需生成 3 条完整的、可直接提交的
  回答（第 1 条是「省事版」——把问题里的每一项用合理示例填上），点一条填进输入框、可改，
  再点「继续运行」。网关新增 `GET /api/v1/workflows/runs/:runId/answer-suggestions`：只
  生成一次（存进 checkpoint 的 `awaiting.suggestions`，之后走缓存），同一 run 并发只生成
  一次，这次调用的用量照常记账；模型失败只是没有推荐，文本框照常可用。为什么按需而不
  是挂起时就生成：没人来应答的挂起不该花这笔钱。现场页与画布应答条共用同一组件
  `AnswerSuggestionChips`。
- **项目目录在用的地方就能加：选目录的对话框里自带「添加目录」（2026-12-29，用户反馈
  「项目目录不能放在设置中，用户使用路径太长了」）** — 此前想用一个没登记过的目录，得
  关掉对话框 → 设置 → 项目目录 → 添加目录 → 回来重开；「一句话生成」在零目录时更是整段
  不渲染（新用户不知道有这回事，Agent 默认在网关目录里干活）。现在四个选目录的对话框
  （一句话生成 / 运行 / 定时 / Webhook）下拉旁就是「添加目录」，全程不离开对话框：本机
  拉系统文件夹选择框 → 登记 → 自动选中并记住（与画布运行面板同一个记忆键）；网关跑在
  Docker 里直接弹「输入目录路径」；网关所在机器没有选择框程序（容器 / 无显示器——此前
  与「用户取消」混成同一个回包，点了毫无反应）或选择框拉不起来，同一个按钮转手动输入并
  说清原因；选到的路径已经登记过就直接选中那一条，不重复登记。单源组件
  `DirectorySelect`（`components/directory-select.tsx`），手动输入弹窗
  `ManualDirectoryModal` 从设置页抽出来共用。网关 `GET /api/v1/directories/pick` 多回一个
  `unavailable: true`（旧客户端忽略即可）。设置页保留改名 / 删除，它的「添加目录」同样在
  选择框不可用时转手动输入。

- **说需求 → 直接出结果：一句话生成后自动起跑，落到运行现场页（2026-12-26，产品走查）** —
  此前三个免画布入口（模板 / 工厂 / 一句话生成）最后都把人摁在画布上——用户要的是结果，
  却得先学会读一张图。现在「一句话生成」= 生成 → 落库 → **用这句话当输入直接起跑** → 落到
  `/runs/:runId`：运行中看直播终端（在跑的节点、已用时、可停止），结束后终稿在上（按
  Markdown 渲染——标题、列表、表格；全文查看与复制仍是原文）、产出清单居中、「查看过程」
  折叠在下；再跑一次（同输入 + 暖缓存）、断点可续时「从这里继续」、「查看是怎么做的」回画布
  旁观。起跑被运行门拒绝（预算 402、并发 429…）不吞错：流程不白建，回画布并说明原因；
  「只生成，先看画布」保留旧路径。网关新增 `GET /api/v1/runs/:runId`（与列表行同一份映射）。
  侧栏「运行」在 `/runs/:runId` 上也点亮。新增零依赖的 Markdown 渲染器 `MarkdownView`
  （解析成 React 元素、不走 innerHTML；危险协议不成链；图片不加载）。
- **对结果提意见：按意见修改同一个流程，暖缓存重跑（2026-12-26，产品走查）** —
  此前对结果不满意只有两条路：回画布自己改节点，或者原样再跑一遍（结果还是那样）。
  运行现场页的结果下方现在有一个意见框：说一句哪里不对 → 网关按意见修改**这个流程**
  （`POST /api/v1/workflows/:id/revise`，与生成同一条管线：同一套规则、归一、校验与一轮
  修复；旧结构先存版本快照，画布的版本历史里可回滚）→ 用同一个输入 + 暖缓存重跑（没改的
  节点复用这次的结果，只有受意见影响的节点重新执行）→ 落到新运行的现场页，页头交代改了
  什么。没改的节点一律用原对象回填（模型重抄的配置不作数——暖缓存按输入哈希命中）；
  判「没改」时原节点先按同一套归一再比，用户手搭的流程不会因为缺 label / 思考档位被
  误判成「改了」。三个如实分支：模型判断不用改 → 不起跑；修改失败 → 流程一字不动；
  改好了但起跑被运行门拒绝 → 说清「已改好、只是没起来」。反馈针对的那次运行的产出会
  连同意见一起交给模型。
- **首页以结果为中心：流程卡片显示上次产出与下次触发（2026-12-26，产品走查）** —
  首页卡片此前只说「跑过几次、成没成」：想知道一条自动化上次交了什么，得进画布开
  结果面板；想知道哪些流程挂了定时、下次几点跑，得逐个开定时对话框。卡片标题行
  下面现在多一行——「上次产出」两行预览（点进那次运行的现场页看全文）+「定时 ·
  下次 今天 09:00」「Webhook」两个标签（悬停带调度名 / cron / 时区）。
  `POST /api/v1/runs/summary` 每行补 `latestOutputRunId` / `latestOutputAt` /
  `latestOutputPreview` 与触发源字段：产出取**最近一次留下东西的运行**（已收尾、
  非试运行——试运行产物隔离），最新一次失败时仍指向上一次的产出，与状态徽章各说
  各的；产出在 SQL 侧截短（摘要接口在有运行进行时每 3 秒轮询一次，不能把几十 KB
  的报告整篇带走），正文提取仍走 `extractDeliverableText` 单源。首页摘要的轮询
  原本「没有在跑的就停」，定时 / Webhook 在后台起跑时卡片会停在旧状态——现在接上
  全局 run 活动订阅，任何运行起跑 / 收尾都刷新卡片。没跑过也没配触发源的流程不加
  这一行。
- **运行产出按 Markdown 渲染：节点产出与全屏查看器也能读（2026-12-26）** —
  三步开发链这类流程里，Agent 的设计文档 / 审查报告以节点产出的形式带着 `**` 和 `#`
  原样显示。运行现场页的产出清单里，像 Markdown 的正文按渲染显示（标题、列表、表格、
  加粗成形），纯文本与 JSON 仍是原样（`lib/markdown-detect.ts`：要有明确的 Markdown
  结构才渲染，日志里的 `---` 分隔线不算）；全屏查看器加「原文 / 渲染」切换，复制始终
  是原始文本。画布产出清单卡的全屏查看同样按渲染读（内联仍是一行预览）。
- **一键打开项目目录：用 IDE 或文件管理器直接打开这次运行干活的地方（2026-12-26）** —
  看完一次运行的产出想接着干，此前得自己去文件管理器里找那个目录。现在运行现场页的
  页头显示项目目录名（悬停看全路径；目录登记已被注销就如实写「项目目录已删除」），
  旁边一个「打开目录」菜单：各 IDE（「用 VS Code 打开」「用 Cursor 打开」……只列网关
  所在机器上真装了的）+ 系统文件管理器（访达 / 资源管理器 / 文件管理器）；设置 →
  项目目录每一行也有同一个按钮，没有可用的打开器（Docker、无桌面机器）就不出现。网关
  新增 `GET /api/v1/directories/openers`（探测结果 30 秒缓存）与
  `POST /api/v1/directories/:id/open`：目录**只按数据库 id 解析**，浏览器永远不传路径；
  目录已不在磁盘上 → 410「目录已不在磁盘上：…」；可选 `reveal` 是目录内的相对路径，
  `realpath` 后必须落在目录里（防符号链接逃逸）。启动不走 shell（命令与参数是数组）：
  macOS 用应用包的完整路径 `open -a <App.app>`，Windows 只认安装位置上的真实 `.exe`
  （只有 npm 垫片 `.cmd` 的 IDE 起不来，如实不列），Linux 走 PATH 上的命令行入口。
  IDE 清单是单源表（VS Code / Cursor / Windsurf / Zed / Trae（含国内版与 SOLO）/
  Sublime Text），加一个 = 加一行；不提供「自定义命令」（那等于开一个任意执行面）。
- **运行期间改动的文件：Agent 写进项目目录的文档，在现场页直接读（2026-12-26）** —
  三步开发链这类流程把正文写进了项目目录的 md 文件，节点产出只是一段摘要，界面上
  读不到。运行现场页的产出之下多了一节「运行期间改动的文件」：按路径列出这次运行
  期间改动的文件（类型角标 / 大小 / 时间），点开行内预览——md 按 Markdown 渲染、
  文本原样、「查看全文」走全屏；每行「复制路径」与「在文件管理器中显示」（复用
  一键打开项目目录的 reveal）。**口径是推断**：引擎不记文件改动，清单取「修改时间
  落在这次运行的时间段里」的文件（`[开始 − 2s, 结束 + 2s]`），界面写明代价——同一
  时段里你自己改的文件也会列进来，运行后被删掉或又改过的不会出现。网关新增
  `GET /api/v1/runs/:runId/files`（有界扫描：跳过 node_modules / .git / dist / .next* /
  test-results 等依赖、构建与测试产物目录，6 万项与 200 条上限；超限按「markdown →
  文本 → 其余」挑、如实标 `truncated`——实测一个正在跑 e2e 的仓库，trace 分块几分钟
  就写上千个文件，不挑的话被挤掉的是 Agent 写的文档；前提不满足回 200 +
  `available:false` 与原因：在跑 / 没登记目录 / 登记已注销 / 目录不在磁盘上）与
  `GET /api/v1/runs/:runId/files/content?path=`（256KB 截断）。内容接口**只能读到
  窗口内的 markdown / 文本**：`..` / 绝对路径 / 符号链接逃逸 400，窗口外 404，
  其余类型（图片、二进制，以及 `.env` / `*.pem` 这类像密钥的文件）415——它不是项目
  目录的任意读口。

### Changed

- **挑刺客户评审 · 第 1 轮（2026-12-28，首次上手 + 核心闭环）** — 请一个「极其挑剔的付费客户」
  视角把产品从头走一遍，12 条意见逐条处理：
  - **运行现场页**：历史运行的「查看过程」不再满屏「（无产出）」、段头不再是内部类型名
    （直播帧现在带节点名；收尾后直播段与 spans 合并，产出回来）；**挂起等输入可以直接在本页应答**
    （读 checkpoint 的问题 / 选项 → 填 → 续跑，「去画布」退为备用入口——此前只有一张车票）；
    失败原因有**人话层**（`lib/run-error-explain.ts`：CLI 没装 / 没登录 / 限流 / 额度 / 超时 / 停滞 /
    网络 / 权限拒绝 / 配置错…→ 是什么、怎么办、直达入口；原文折叠在「技术细节」里，认不出来照旧
    原文直出）；「续跑」入口不再靠探 `GET /checkpoint`（运行行自带 `hasResumableCheckpoint`，
    网关列表与单行同一列）。
  - **手机端**：首页卡片有「运行」按钮、画布顶栏先露「运行 / 保存」（其余横向滚动并渐隐）。
  - **首页**：卡片里的运行历史面板**展开才挂载**（此前每张卡片无条件挂一个，27 个流程开一次首页
    就是 100+ 请求）；空态的「内置模板」行右缘渐隐、看得出能滑。
  - **画布**：找不到 / 加载失败是居中空态卡（此前是压着侧栏的裸文本）；**耗时单源**（顶栏摘要与
    结果面板头同一个数，取网关的 `runs.duration_ms`，此前顶栏用浏览器墙钟）；**节点类型的展示名
    单源**（面板 / 新建节点缺省名 / 检查器 / 模板预览同一个名字，此前三处三个叫法）。
  - **英文界面**：20 个内置模板的名字与描述有译文（`lib/builtin-template-i18n.ts`，按模板 id；
    网关新增模板漏翻有测试拦）；节点类型名、画布空态同样过 i18n。
  - **通知**：完成 / 失败 / 等待输入的正文写流程名（「周报生成 已完成」，不是「运行 a1b2c3d4 已完成」）。
  - **产出清单**不再把 start 节点的输入回显算成一件产出（三条产出路径同一处剔除）。
  - **模板确认框**不再无条件说「零依赖开箱即跑」：本机既没有 CLI 也没有 Provider 时改成「缺什么、
    去哪儿配」+ 直达（判定与首页首次运行横幅共用 `lib/use-model-readiness.ts`）；设置页支持
    `?tab=` 深链（失败提示里的「去设置」直达 CLI 运行时 / LLM Provider）。

- **挑刺客户评审 · 第 2 轮（2026-12-28，日常使用深度）** — 同一视角第二轮，12 条意见逐条处理：
  - **画布有撤销 / 重做了**（顶栏 ↶ ↷ + ⌘/Ctrl+Z / ⇧⌘Z / Ctrl+Y）：编辑历史栈（上限 100 步、同一
    节点的检查器改动 1 秒内合并、保存点以下的分支会让脏标记回来），删节点 / 连线 / 改字段 / 拖动都
    入栈；**复制粘贴与副本**（⌘C ⌘V ⌘D，粘贴偏移 40px、节点 id 与内部连线 id 重铸）。此前手滑一下
    只能听天由命。
  - **手机上打开画布首屏不再是空画布**：还原保存的视口后若没有任何节点落在可视区，自动 fitView 一次
    （桌面拖远了的流程，手机屏还原出来大概率不含节点）。缩放 / 适应 / 小地图控件的读屏文案随语言。
  - **拓扑诊断有人话层**（`lib/topology-explain.ts`）：校验器的每条诊断按机器可读 `code` 出译文、
    节点 id 换成画布上的名字（「节点「LLM」没连线，运行时会被跳过」），不再把
    `node "llmAgentflow_0" is not connected…` 拼在中文句子后面；保存 toast、节点悬停、运行门 422
    的启动失败提示同一套。校验器新增 `agent-unbound` / `unknown-template-root` / `unconnected-node`
    三个 code 与结构化定位（`type` / `nodes` / `path` / `vars`）。
  - **检查器数字字段有标签了**：`NumberWidget` 此前是唯一不渲染标签与描述的控件（Temperature 就是
    一个孤零零的「0.7」）；注册表数字字段补 min / max / step 与说明（并发 1–8、温度 0–2、迭代 ≥ 1、
    上下文预算 0 = 全局上限）。
  - **变量菜单显示节点名**：「运行输入 / 开始 / 调研取证」作主文案，插入的仍是 `{{id.output}}`
    （执行语义不变）；模板确认框的人格绑定行同样显示节点名、id 退为悬停。
  - **删 Agent 前就知道被谁引用**：新 `GET /api/v1/agents/:id/references`（与 DELETE 的 409 同形、
    单源 `scanAgentReferences`，带节点名）；删除确认框打开即预检，列出工作流（可点去画布）+ 节点名，
    「确认删除」禁用；预检之后又多了引用（409）把明细摆进对话框而不是只吐一句状态码。预检读不到
    不拦（旧网关），DELETE 自己会把关。
  - **Agent 广场冷加载**：扫描期间计数写「正在扫描人格库…」而不是「0 / 0 个人格」；底部「想要完整库？」
    的 git clone 引导只在本库不满（< 282）时出现，扫描中 / 出错 / 已挂满都不出现。
  - **中文界面的部门筛选是中文了**：广场 chips 与工厂名单池的 18 个英文部门标签有中文词条
    （`i18n/zh.ts`，dict-hygiene §3 盯着内置库每个标签都有译名）；**英文界面的两个快速开始人格卡**
    有译文（`lib/builtin-persona-i18n.ts`，按库 id，只换展示不改数据）；旧流程的缺省节点名（「开始」）
    在英文界面显示 Start（`displayNodeLabel`：label 等于类型缺省名才译，用户改过名的原样）。
  - **「用量与成本」**：已删除的工作流不再一行一个「（已删除）」铺满整屏——聚合成一行
    「已删除的 N 个流程」（成本 / token / 条数相加），每行带「最近用量」日期，超过 20 行折叠
    （`usageFlowRows` 纯函数；网关 byFlow 聚合多回 `events` / `lastUsedAt`）；手机上页头不再被挤成
    一根竖条（专属样式 `usage-tab.css`，页头可换行）。
  - **叫法统一为「工作流」**：中文界面里的英文 Flow / flow（「27 个 flow」「新建 Flow」「删除此 Flow」…）
    全部换成工作流，英文界面的 flow 统一为 workflow；「流程」与「工作流」在中文里同义、保留。

- **挑刺客户评审 · 第 3 轮（2026-12-29，无人值守主轴：定时 / Webhook / 挂起 / 取消 / 失败）** — 同一视角
  第三轮，8 条意见逐条处理，外加复核时自己撞见的 2 条：
  - **挂起等输入的运行可以取消了**（P1）：此前「取消」回「没有可取消的执行」（挂起时引擎已返回、句柄
    已注销）、「删除」回「仍在进行」、「清除孤儿记录」也不收它——三路全堵，只能等 24 小时应答窗超时。
    现在取消对「库里 awaiting、本进程没有句柄」的运行直接收敛：run → `stopped`（`stop_reason=user`）、
    checkpoint → `resumable`（还能「从这里继续」）、挂起的 span → `stopped`，并发完成通知；再取消一次
    如实回 409 `no_active_execution`；孤儿清理把这类记录算进去。真机：运行页「停止」→ toast
    「已请求停止」+ 通知「已停止」，行内出现「续跑 / 重跑」。
  - **应答窗有截止时间，超时不再被误诊**：挂起面板右侧显示「应答窗将于 12/30 18:49 关闭，过期自动结束」
    （checkpoint 载荷新增 `deadlineAt`）；「应答窗口超时」此前被人话层归到「等模型响应超时」、教用户去
    换模型查网络——新增 `awaiting-timeout` 一类（在超时规则之前判），说明是没人应答、怎么办。
  - **定时「上次没起来」在两个日常面上可见**：调度被花费上限拦下（`skipped_budget`）或起跑失败
    （`failed`）此前只有打开那个流程的定时对话框才看得到。首页卡片的触发源标签行多一枚琥珀色
    「上次没起来 · 花费已达上限 / 上次起跑失败」（悬停说明处置），点它**深链到画布并直接打开定时
    对话框**（`/workflows/:id/canvas?dialog=schedule`）；全局运行页的水位区多一条「N 条定时上次没起来」
    （`/runs/stats` 新增 `scheduleIssues`）。摘要接口每行补 `scheduleLastStatus / Error / RunAt`。
  - **cron / 时区报错是人话，中英各一份**：此前对话框直出 croner 的三层英文异常（`CronDate: Failed to
    convert date to timezone 'Mars/Olympus'. … Original error: …`），API 还把坏时区标成「cron 表达式非法」。
    网关 `validateCron` 先验时区再验表达式，按 croner 的真实报错归到 8 种 `reason`（段数 / 字段越界 /
    认不了的字符 / 空段 / 范围反了 / 步长写法 / 不支持的写法 / 认不出），预览回包与 400 信封都带
    `code + reason + params`；控制台 `cronIssueText` 按它出本地化文案（「分钟字段超出范围（允许 0–59）」
    「第 6 段「foo」有认不了的字符」「时区名不认识：「Mars/Olympus」——要填 IANA 名称…」），库的英文原文
    只进悬停；旧网关（没有 code）原样给 `error`。本地的空 / 超长 / 输入过大三条快速校验也走 i18n。
  - **网关拒绝信封的人话层**（`lib/gateway-error-explain.ts`）：网关给用户看的说明只有中文，EN 界面里
    「已达今日花费上限…」是外语。信封带机器 `code`（`budget_exceeded` / `run_in_flight` /
    `no_active_execution` / `rate_limited` / `payload_too_large`），控制台按 code + 读数出本地化文案
    （402 用窗口读数拼出「上限 $X，已花 $Y，到 HH:MM 自动恢复；上限在设置里调整」），原文降为技术细节；
    运行页的取消 / 续跑 / 重跑 / 删除、现场页停止、应答提交、起跑失败提示、意见重跑共用。
  - **站外入口契约对称**：Webhook 429 补 `code: rate_limited`（与 402 对称），413 补 `payload_too_large`，
    运行门拒绝原样透传 code；**调用约定常驻**——已配置态的 Webhook 对话框此前只剩一句「地址已在配置
    时显示过」，现在幂等 / 限流说明与不含真 token 的 curl 示例（`<token>` 占位）常驻，token 仍只显示一次。
  - **用户自己停止的运行不再显示成报错**：运行列表「错误」列对 `stopped + stop_reason=user` 显示
    「已按你的要求停止」，不再摆引擎内部串 `custom function cancelled`。
  - **四个入口落到运行现场页**：运行页的流程名 / 「打开」、续跑 / 重跑后的跳转、通知点击（桌面通知与
    应用内）、定时对话框的「查看运行」此前全去画布旁观——现在都去 `/runs/:runId`（终稿 / 产出 /
    应答在那儿）；「在画布中打开」仍留作显式入口。
  - **复核时自己撞见的**：①「定时 / Webhook」两个对话框挂在画布顶栏按钮组里——按钮组在 ≤768px 带
    `overflow` + `mask-image`（横向滚动 + 右缘渐隐），fixed 定位的对话框被裁成标题下的一条再被渐隐
    盖掉，**手机上根本打不开**；桌面端还继承按钮的 `nowrap`，整段说明不折行被右缘裁掉。两个对话框
    改为 portal 到 body。②croner 对星期字段的报错有 `day of week / dayOfWeek / weekday` 三种拼法，
    第一版归类漏了后两种（会落到通用句）。

- **挑刺客户评审 · 第 4 轮（2026-12-29，安全 / 数据 / 信任）** — 同一视角第四轮，9 条意见：8 条改掉、
  1 条评审后有意保留并写进文档（原因见下）。
  - **被守卫拒绝的运行不再被包装成「已完成 + 有产出」**（P1）：一个只有 start + 一个被 `[]` 空集声明
    拒掉的节点的流程，run 是 `partial_success`，但引擎的终稿规则「没有节点声明 finalOutput 就取拓扑
    最深节点的输出」退回到了 **start 的透传**——`run.output = "go"`，现场页顶着一篇「终稿」、首页卡片
    「上次产出」预览着运行输入、状态徽章是绿的。引擎的 `resolveFinalOutput` 不再把 start 的透传当终稿
    （只有 start 的流程除外——它确实没有别的产出）；结果信封多一个 `finalNote: 'partial' | 'none'`，
    现场页对 `partial` 显示「没有全部完成」徽章并说明终稿来自已跑完的节点、对 `none` 如实说「这次运行
    没有留下产出」；首页与运行页的徽章词表改到单源 `runStatusBadge`（`partial_success` / `budget_exceeded`
    = 琥珀（`draining`）、`stopped` / `cancelled` = 灰（`offline`），不再一律落进「已完成」绿点；状态词沿用既有词表）。e2e PG-01 钉住。
  - **审计日志配得上自己的广告词**：页面自称「全部写操作的安全审计轨迹」，实际只有流程 / Provider /
    运行三类在写。补齐：Webhook 凭证的铸造 / 轮换 / 启停 / 删除（目标类型 `token`，明细永不含 token）、
    定时的增删改、花费上限（`before / after`）、站外通知配置（`configured / urlHost / signed`，不含地址
    与密钥）、项目目录的增删改、Agent 的增删改、运行的取消（两条路径）。审计目标类型白名单（数据库
    CHECK + 实体 + 路由 zod + 页面筛选）新增 `app_settings` 与 `directory`；页面描述改为如实的清单。
    `audit-coverage.test.ts` 对每一类写操作钉住 recordAudit 调用与「明细里没有密钥」。
  - **跨源守卫补上 DNS rebinding 这一半**：此前只认 `Origin` 与请求 host 是否一致——rebinding 页面的
    Origin 与 Host 同名，自洽放行；环回任意端口的 Origin 还一律放行。网关中间件新增 **Host 校验**
    （先于 Origin）：Host 必须是环回名 / 私网 IP 字面量 / `GATEWAY_ALLOWED_ORIGINS` 里的主机，否则
    403 `host rejected`；绑在环回（本机模式缺省）时连私网 IP 也不认。`GATEWAY_STRICT_ORIGIN=1` 关掉
    「环回任意端口放行」。反向代理转发公网 Host 的部署要把 host 写进白名单（README / SECURITY 已写明）。
  - **`GATEWAY_API_KEY` 设了但不足 16 字符 → 拒绝启动**：此前短 key 一律当「没配置」——用户以为上了锁，
    门开着，无警告无日志。`lib/auth-config.ts` 在进程启动期判配置错误并退出，说清「换一个够长的 key
    （openssl rand -hex 32）或删掉变量明确表示本机模式」。安全配置状态多了 `GET /api/v1/security/status`
    （`encryptionConfigured` / `authRequired` 两个布尔，不带任何密钥信息）。
  - **贴 key 的界面说清存储事实**：没配 `ENCRYPTION_KEY` 时，README 写了「Base64 可逆」，设置页里一字不提。
    「LLM Provider 管理」页顶部多了存储提示（`SecretStorageNotice`）：没配 → 警示「现在保存的 API Key 以
    可逆编码存库（能从数据库和备份里还原），不是加密」；鉴权未开启 → 说明「本机模式的缺省，只在本机访问
    时够用」；两者都到位 / 状态读不到 → 什么都不说。
  - **Webhook 体限按字节算，且是有界读**：此前「64KB」上限实为 64K **字符**（`content-length` 只在声明时
    校验，chunked 请求体先 `await req.text()` 全读进内存再量长度）——90KB 的 CJK 请求体合法起跑。
    `lib/bounded-body.ts` 按字节流式读、超限即停（不读完），CJK 超限如实 413 `payload_too_large`。
  - **「空集声明」的拒绝文案不再自己戳自己**：「未在 allowedDomains 声明（已声明：）——」括号里是空的。
    `describeDeclared` 单源：声明为空集时明说「——声明为空集（[] = 当前全部拒绝）；在节点配置里补充后重试」，
    http 与 customFunction 两处同源。
  - **名字字段剥掉 bidi 控制符**：名字里的 `evil` 可以显示成 `live`（U+202E，评审者实测）。`lib/display-text.ts`
    在网关写入口剥掉 bidi 嵌入 / 覆盖 / 隔离 / 方向标记与 C0 / C1 控制字符（阿拉伯文 / 希伯来文、ZWJ
    emoji 序列、ZWNJ 正字法原样保留），覆盖流程名 / 画布节点标签（仓库层收口：路由、生成器、模板实例化、
    工厂都经这里）/ Agent / 定时 / 模板 / Provider / 目录 / 人格实例化名字；zod 模式先剥再验长度、剥完为空
    按空名字拒绝。
  - **有意保留（评审意见 #8）**：停用的 Webhook 对持旧 token 的调用方回 409「已停用」，与未知 token 的 404
    形成存在性对照。能走到 409 的人已经拿着正确的 token——token 即凭证，他们本来就有权知道「钩子停用了」
    而不是被当陌生人打回去排查配置；真要吊销用轮换（旧 token 立刻 404）。决定写进
    `docs/background-workflows.md`「已知取舍」。

- **挑刺客户评审 · 第 5 轮（2026-12-29，性能 / 细节 / 文档一致性 / 测试缺口）** — 最后一轮，10 条意见全部处理
  （评审者造量 123 个流程 / 360 条运行 / 41 节点画布实测，**没有 P1**：加载、轮询、并发、格式化都扛住了）：
  - **token 计数格式收成真单源**：`lib/format.ts` 自称「single source」的 `formatTokens` 是零消费的死代码，
    真正在跑的另有两套——用量页一套（小写 k、有 M 档）、轨迹徽章一套（无 M 档，180 万显示成 `1800.0k`）。
    现在三处都走 `lib/format.ts` 的那一个（k / M 两档），用量页经 re-export、徽章经 `formatTokensBadge`。
  - **首页「已归档 0」是伪概念，删掉**：控制台没有任何归档入口，`archived` 字段硬编码 false、注释里说的派生逻辑
    从未实现——与第 3 轮删「我的」tab 同一个道理（FR-14：恒 0 的 tab 是伪概念）。整个 scope tabs 行移除
    （计数在工具条「n / total 个工作流」里）。真要归档得先定调度 / Webhook 随不随之下线。
  - **运行页四档分组都有计数，页头不再重复**：`/runs/stats` 多回 `completed` / `failed`（「失败」与分组同词表：
    failed / partial_success / budget_exceeded / stopped / cancelled），「已完成 430」「失败 12」不用点进去才知道；
    页头那句「N 个进行中 · M 个待输入」删掉（同一屏里同一组数字说了两遍）。旧网关缺这两档时 tab 不显示计数。
  - **绝对时间跨年带年份**：保留期关掉（`DAGENTS_RETENTION_DAYS=0`）的实例里，去年 12 月与今年 12 月的运行此前都
    显示成「12/28 20:33」。`timeAgo` 的绝对兜底与 `formatDateTime` 同一口径：同年内仍「月-日 时:分」，别的年份带年份。
  - **⌘⏎ 提交也记忆运行输入**（补测试时撞见）：「输入按 flowId 记忆」只对点按钮的人生效，快捷键那条路绕过了
    `localStorage`——两条路走同一个 `submit()`。
  - **视口自愈等布局稳定再判**（补 e2e 时撞见）：自愈在节点测量完成的那一刻就判，容器若还在过渡中会误判成
    「全在视口外」多 fit 一次、再把改过的视口自动存回去（用户保存的缩放就丢了）。现在容器每变一次尺寸就重新
    计时，最后一次变化 300ms 后才判；几何判定抽成纯函数 `model/viewport-fit.ts`。
  - **补齐六处「文档承诺了但没有用例钉住」**：花费刹车的月窗口（运行门 402 + `window: month`；真库里
    `usage_events` 自本月 1 日零点合计、上月的不计）、运行页「加载更多」（e2e RN-08：120 条 → 50 → 100 → 120；
    刷新在途时加长不丢行的语义由单测钉住）、重跑输入按 flowId 记忆（组件测试 6 条）、视口自愈（纯函数 5 条 +
    e2e VF-01/02 真浏览器）、`?dialog=webhook` 深链（e2e WB-04，此前只钉了定时那半边）、四档计数的词表
    （和 = 非试运行总数）。
  - **首页列表不分页写进已知取舍**（带实测数字）：129 个流程 22KB / 1.23s / 摘要 18–25ms，几百个以内不做分页，
  超过后加「加载更多」+ 服务端搜索。
  - **画布检查器参数标签中英混排收掉**（第 3 轮记下的待办，评审前先做）：注册表的 label / description /
  出句柄锚点标签经 `t()`——英文源串的中文在 `i18n/zh.ts`（39 条），中文源串的英文在新词典 `i18n/en/canvas.ts`
  （27 条）；词典卫生护栏加 §4：从 `CANVAS_NODES` 收集注册表键，每条两个方向都要有译名。
  - **三处既有测试在慢机器上赌时序**（CI 红，与改动无关）：workflow 包「宿主取消」用例改为 exec 在途那一刻取消；
  网关「产出清单读面」轮询到带产出为止并就地断言；e2e 的 `Output Schema (JSON)` 选择器跟上翻译后的标签。

### Fixed

- **「一句话生成」失败的人话层在真机上从未送达**（2026-12-31 产品经理走查第 3 轮 P1）：console
  BFF `/api/flow-generator` 的非 2xx 分支把网关信封的 `stage` / `validationErrors` 丢了，对话框
  永远落 default 分支——新用户在主打入口上吃到一段中英混杂的原始报错，没有任何按钮（第 2 轮
  的单测直接喂带 stage 的 body，所以全绿）。BFF 原样透传 + BFF 路由单测（`route.test.ts`）。
- **试运行撞上 HumanInput 是个没人能应答的僵尸**（2026-12-31 产品经理走查第 3 轮 P2）：没有应答
  语义的试运行此前照直跑落 `awaiting_input`——面板「待输入」永远挂着、挂起节点一直「执行中」
  计时、顶栏按钮全禁用，cancel 端点也够不着（句柄已注销、无 checkpoint 可 JOIN）。网关现在把
  这类试运行直接收尾为 `stopped`（stop_reason=user），挂起节点的 span 标 stopped 并写明原因
  （`stopPendingRunSpans`），checkpoint 仍零行。
- **手机设置页「选中的 tab 滚进视野」没生效**（2026-12-31 产品经理走查第 3 轮 P3）：滚动逻辑找
  `document.getElementById(tab)`，而 tab 按钮根本没有 `id` 属性——锚点不存在。按钮带 id。
- 历史运行的「查看过程」终端每段都是「（无产出）」（2026-12-28）：journal 回放只带结构帧、不带产出，
  而现场页无条件优先用回放段——收尾后改为与 spans 合并。

## [0.3.0] - 2026-12-26

Background workflows + visual orchestration — and runs you can read without opening the canvas.

This release narrows the product to one axis: what starts a run when nobody is watching, and how you see what is running. Schedules, inbound webhooks and a global run center arrived; the chat surface, the daemon fleet, the browser terminal and 15 never-verified CLI adapters were retired. On top of that: a global spend brake, inline run results with run deletion, a plain-language schedule picker, outbound notifications configurable in the console, a Docker deployment that knows it is in a container, and desktop installers attached to the GitHub Release. A product walkthrough on 2026-12-26 drove the last batch — entries dated that day below.

### Added

- **全局花费刹车：日 / 月美元上限，花到了不再起新的运行（2026-12-26，产品走查）** —
  定时与 Webhook 会在没人看着的时候一遍遍起跑，流程本身没有总额上限。上限存 `app_settings`
  （`dailyUsd` / `monthlyUsd`，空 = 不限），已花 = `usage_events.cost` 自网关本地日历的今日 / 本月
  零点起的合计。运行门三处入口（手动运行 / 续跑 / 应答）超限回 402 `budget_exceeded` + 窗口读数；
  只拦新的起跑，在途的跑完照常计费，试运行豁免。调度器被拒记 `skipped_budget`，站外通知只在
  首次撞上限时发一次。设置页「用量与成本」新增「花费上限」卡与超限横幅。
- **运行页行内看产出 + 删除运行记录（2026-12-26，产品走查）** —
  此前想看一次运行交了什么只能进画布；运行记录不能删，删流程后它的记录永久留下。
  - `GET /api/v1/runs/:runId/result`（终稿 + 产出清单，超长截断并标注）；运行页行首展开钮在行下
    摊开终稿与按节点折叠的产出清单，按需取、取过即缓存。
  - `DELETE /api/v1/runs/:runId`（在途 / 待输入 409）、`DELETE /api/v1/runs/orphans`（清除已删流程
    留下的记录）、`DELETE /workflows/:id?deleteRuns=1`（删流程时级联删它已收尾的运行）。只删执行
    轨迹，`usage_events` 与 `audit_log` 永不删；审计目标类型新增 `run`。
  - 画布结果面板：已结束的运行在摘要视图首次渲染时把视线带到产出（每个 run 一次）。
- **站外通知可在设置页配置；新增应用设置表 `app_settings`（2026-12-26）** —
  `DAGENTS_RUN_WEBHOOK_URL` 此前只能靠环境变量。现在设置页「通知」里填地址与签名密钥（整体加密
  落库），可发测试事件；读取数据库优先、环境变量兜底，响应永不回完整地址和密钥。
- **定时对话框加「重复方式」白话选择器（2026-12-26，产品走查）** —
  每天 / 每周 / 每隔 N 与五字段 cron 互转（`lib/schedule-presets`），是 cron 的派生视图而不是第二份
  状态：点切换钮写回表达式，手改表达式时亮着的方式与控件一起跟着变。表单变高后操作栏吸底。
- **项目目录可手动输入路径；Docker 部署认得自己在容器里（2026-12-26，产品走查）** —
  镜像不带任何 agent CLI，README 却只说「compose up 就能用」；容器里没有系统文件夹选择框，
  「添加目录」点了没反应。
  - `docker-entrypoint.sh`：`DAGENTS_CLI_INSTALL=claude|openclaw` 时启动前从 npm 装缺的二进制，
    失败 / 超时（`DAGENTS_CLI_INSTALL_TIMEOUT`，缺省 300s）只记日志照常启动。
  - `/api/cli-runtimes` 带 `deployment`（native | docker）；首启提示、「CLI 运行时」页、「项目目录」页
    据此换说法，「添加目录」在容器里直接走手动输入。
  - README 两个语言版的 Docker 段重写为 Provider 模式（默认）/ CLI 模式（可选），说明 macOS
    钥匙串里的登录态带不进容器。
- **桌面版安装包进 GitHub Release（2026-12-26）** —
  `desktop.yml` 可被调用（`workflow_call`），`release.yml` 打标签时调用它出包，四个安装包
  （`dagents-<版本>-setup.exe` / `-arm64.dmg` / `-x64.dmg` / `-x86_64.AppImage`，文件名在
  `electron-builder.yml` 显式钉死）作为 Release 附件上传；Release 正文取 CHANGELOG 对应段落的
  导语与条目标题，附未签名安装说明。
- **节点思考档位：单期 18.6 → 7.0 分钟，三路吞吐 8.8 → 17.4 份 / 小时（2026-12-14，案例盈利轮 R9；逐轮记录 `docs/case-profit.md`）** —
  吞吐 = 并行路数 ÷ 单期周期。R8 量了并行，没动单期周期。动模板前先量：同一件约 600 字的写作任务让 CLI 用各档各跑一遍，
  运行时缺省档 268 秒、2.8 万输出 token（还报了错），`medium` 22 秒 / 2.0 千——案例里的写作与核查要的是读材料、下判断、
  改字句，缺省档是纯浪费。适配器早就能传 `--effort`，只是节点传不进去。
  - LLM 与 Agent（CLI）节点新增输入 `thinkingLevel`（default / low / medium / high / xhigh / max）：节点 → `llmClient.chat` /
    `chatStream` → 网关 CLI 客户端 → 适配器 `--effort`；default 与缺席都不传（运行时默认）；写错的值在节点处失败，不静默忽略。
    画布检查器里是下拉（注册表驱动）；HTTP 路径不读这个字段。
  - 案例模板 `case-weekly-deliverable` 三个 Agent 阶段设为 `medium`。
  - 实测（开发库，真实 CLI，同三题三路并行）：单期 20.4 / 17.4 / 17.9 → 4.1 / 10.4 / 6.5 分钟，批次墙钟 20.4 → 10.4 分钟，
    **吞吐 8.8 → 17.4 份 / 小时**；每份 $3.78 → $2.00；3 / 3。核查质量在线（逐条断言回溯一手来源原文，抓出稿子里编造的
    「约 50 人团队」）。
- **CLI 撞到模型侧限流时等待重跑，整期不再作废（2026-12-14，案例盈利轮 R9）** —
  八个选题同秒 8 路实测：14.4 分钟墙钟出 7 份（29.3 份 / 小时），败的一期在调研阶段 398 秒后被模型代理以 HTTP 429 / [1302]
  （账户速率限制）拒绝——CLI 自己重试几次后放弃，错误冒到节点，整期作废。并行的真实上限是**模型账户的限速**，不是本机闸门
  （8 路只用到 CLI 进程闸的一半）。HTTP 路径早有 `fetch-retry`，这是 CLI 路径的对应物。
  - `lib/cli-rate-limit-retry.ts`：只认限流（429 / 速率限制 / overloaded），超时、鉴权、配置错误不重试；预算有限
    （`DAGENTS_CLI_RATE_LIMIT_RETRIES` 缺省 3，设 0 关闭），20 秒起指数退避（`DAGENTS_CLI_RATE_LIMIT_BACKOFF_MS`）、
    单次封顶 120 秒。
  - `routes/workflow-clients.ts`：CLI 客户端外包一层重跑装饰器——`chat` 整段重跑，正文取成功那次，**失败那次的用量累进
    最终账单**（白花的 token 不丢账）；预算用尽上抛最后一次的错误，错误上挂的用量是全量；`chatStream` 只在还没吐出任何增量
    前重跑（已 yield 后重跑会重复输出）；等待期间外部取消立即中断；过程流留一行「模型侧限流（429）：N 秒后重试」，
    `/metrics` 计数 `dagents_cli_rate_limit_retries_total`。
  - 实测（同八题、同秒 8 路，带重跑）：**8 / 8**，17.7 分钟墙钟，27.2 份 / 小时，每份 $1.72。终局 429 出现 3 次（调研 2 次、
    撰稿 1 次），每次等 18–22 秒后一次重跑就成功，白烧 $0.45；其中一期的撰稿阶段第一步就被拒——没有重跑的话 25 秒的撰稿
    死在门口，前面几分钟的调研全白做。两批撞限流的轻重不同，折成「份 / 小时」C 略低于 B（27.2 对 29.3）；各一批八期，
    不能据此说重跑拉低吞吐。
- **开源提效：吞吐与单份产出第一次有了读数（2026-12-14，案例盈利轮 R8；章程 `docs/case-profit.md`）** —
  用户校正：利润的主杠杆是开源提效，不是节流。此前章程只定了成本 / 成品率 / 值守三个量，R2–R7 六轮里五轮在降成本；
  R7 每份便宜了 46%，单路吞吐却从 4.2 掉到 3.3 份 / 小时，单份产出没变。
  - 章程：进化函数扩成五个量，**吞吐**（成品数 / 小时）与**单份产出**（一期交几件）在前，成本 / 成品率 / 值守降为护栏；
    写明「护栏变好而吞吐或单份产出变差的改动不算进步」。
  - 案例模板 `case-weekly-deliverable` 加两个确定性节点「证据清单」「核查报告」：证据清单从调研产出的第一个 Markdown
    标题切到文末（跳过开头 3–5 千字符的抓取过程记录）；核查报告取最后一个「核查说明」节（括号写坏也算，其后若又出现
    「【…】」标题即到边界），标题统一成「# 核查报告」。找不到标记就原样返回。零模型成本；`run.output` 仍是终稿。
  - 实测（开发库，真实 CLI，三个不同选题同时起跑）：**吞吐 8.8 份 / 小时**（串行 3.3–4.2），3 / 3 完成，单期
    17.4 / 17.9 / 20.4 分钟——落在串行区间内，没有因并发变慢；**单份产出 1 件 → 3 件**（终稿 1.1–1.6 千字符 +
    证据清单 5.2–6.0 千 + 核查报告 3.8–4.6 千）。核查质量在线（0 处改动 / 16 条断言 7 处词句级精确化 / 逐条通过）。
  - `scripts/case-issue.sh`：`run` 可带选题；`report` 增加吞吐（批次墙钟折份 / 小时）与单份产出（三件各自的字符数）。
- **案例模板的核查阶段接入调研证据清单（2026-12-14，案例盈利轮 R7；逐轮记录 `docs/case-profit.md`）** —
  R5 两期实测核查占 65%–79% 的花销。逐事件回读基期的核对过程，根因不在核查深度，在于核查员拿不到调研员的证据清单：
  流程是一条直线，它只收到稿件和一张只有来源名称、没有链接的对照表，工作目录是空的，于是把调研重做一遍
  （第 2 期 30 次工具调用里 16 次重新搜索、10 次翻空目录，重读 430 万缓存 token）。
  - 模板 `case-weekly-deliverable` 加一条边 `调研取证 → 事实核查`（边序在 `撰稿 → 事实核查` 之前：合并输入 =
    证据清单在前、稿件在后）；核查指令写明材料都在输入里、工作目录没有证据文件、直接抓清单给出的链接不重新搜索，
    回溯一手来源优先花在可信度非「高」、未逐字核验、带精确数字、被多条断言共用的来源上。不换模型、不砍核查深度、
    不动引擎。画布上核查及其后的节点下移一行，给两路汇入留位置。
  - 实测（开发库，真实 CLI，基线与 R7 各两期、同一份选题）：每份 $7.18 → $3.89（−46%）；核查 $5.29 → $1.42
    （−73%），份额 74% → 36%；抓取来源约 28 / 55 次 → 4 / 6 次；两期各改 4 / 3 处，其中抓出调研清单自己标
    「已核验」却合并错两个案例的一处。整期耗时未改善（均值 14.3 → 18.3 分钟，变慢的是未改动的调研与撰稿阶段）。
  - `scripts/case-issue.sh`：整期案例的复现命令（`instantiate` → `run` → `wait` → `report`，全走网关 API）——
    此前每轮都是手工拼命令起跑。
- **入站 Webhook 起跑前护栏：重复投递只起跑一次 + 每钩子限流（2026-12-14，案例盈利轮 R6）** —
  外部系统的投递是 at-least-once：超时重试、并行重发都会让同一个事件 POST 好几次，每次重复都是
  一轮完整的 CLI 运行（重复交付 + 成倍成本）。
  - `lib/webhook-guard.ts`：带投递标识的请求（`Idempotency-Key`，或 GitHub / GitLab 的 delivery 头）
    在窗口内（1 小时，进程内、有界）重复到达 → `202 { runId, replayed: true }`，不再起跑；并发到达的
    同一投递汇到同一次起跑；起跑被运行门拒绝不留幂等痕迹（下一次重试是真正的重试）。
  - 限流：每个钩子每分钟至多 `DAGENTS_WEBHOOK_RATE_PER_MINUTE`（默认 30，0 = 关闭）次起跑，超出 →
    429 + `Retry-After`；回放不占额度。指标 `dagents_webhook_replays_total`。
  - 控制台「Webhook」对话框的 curl 示例带上 `Idempotency-Key`，并说明重复投递保护。
  - 未做：按钩子可选的 HMAC 签名校验（见 `docs/background-workflows.md` 已知取舍）。
  - 顺带补齐 17 号 e2e 对第 20 个内置模板（案例模板）的目录 / 分类断言。
- **案例账本：成品率 / 总花销 / 单位成品成本 / 浪费（2026-12-14，案例盈利轮 R5；章程 `docs/case-profit.md`）** —
  R2 之后每次运行的成本可测，但「这条流水线出了几份、花了多少、每份多少钱、浪费了多少」仍要导出 `/runs` 行手算。
  - `repositories/flow-economics.repo.ts` 口径单源：成品 = `completed` 的运行；成品率 = 成品 ÷ **已结束**运行（在途不计分母）；
    总花销 = 已结束运行的账单（`usage_events`）之和，失败照算；单位成品成本 = 总花销 ÷ 成品数（没有成品 = null）；
    浪费 = 非成品运行的花销；有未计价的运行时 `priced=false`（成本是下限）。试运行排除。
  - 两个读面同一把尺子：`POST /api/v1/runs/summary` 每行新增 `economics`（流程卡片面「成品率 · 每份成本」），
    `GET /api/v1/workflows/:id/analytics` 新增 `economics`（展开区「案例账本」明细，运行收尾即刷新）。
  - 控制台：成品率低于一半按警示色；未计价时单位成本带「≥」并点名；在途运行单独说明。
- **案例模板 `case-weekly-deliverable`「实证稿件 · 周更」**（`category: content`）——进化函数的参考案例：
  调研取证（Trend Researcher）→ 撰稿（Content Creator）→ 事实核查（Research Synthesist）→ **交付整理**
  （确定性 `customFunction`，`finalOutput`——`run.output` 是剪干净的终稿）→ 交付回复；三个人格都在内置库，
  开箱不降级。内置模板合计 20 个。
  - 「交付整理」来自真机首期的发现：核查员的输出是 2 万字符的工作全文（过程叙述 + 两版稿子 + 核查说明），
    交付前要人工剪裁。约定「【终稿全文】/【核查说明】」标题分段，整形节点取最后一个终稿段；没有标记则原样返回。
- **准时：调度唤醒补跑与重叠保护（2026-12-14，案例盈利轮 R4；真相源 `docs/background-workflows.md`）** —
  本机产品电脑会休眠：合盖过一夜，早上那次触发迟到超过宽限窗就被记成「停机期间错过，不补跑」，
  对按周期交付意味着那一期静默漏发；另一头，慢流程配高频 cron 会堆出并行的重复交付与双倍成本。
  - 调度新增两条**交付策略**（迁移 `1720000113000`，`flow_schedules.catch_up` / `overlap`）：
    `catchUp=run_once` 恢复后补跑**一次**（距原定时刻 7 天内；游标从「现在」推进，中间错过的时刻合并成
    这一次）；`overlap=skip` 上一轮 run 仍在进行（`pending` / `running` / `awaiting_input`）则本次只推进
    游标。准点触发与补跑一视同仁；上一轮结束后下一次到点自然放行。
  - `last_status` 扩到五值：新增 `catch_up`（`last_error` 带原定时刻与迟到分钟数）与 `skipped_overlap`
    （与「停机错过」的 `skipped` 分开——对交付者是两种处置）；没起跑的触发保留上一次真正起跑的
    `last_run_id`。指标 `dagents_scheduler_fires_total{outcome}` 新增 `catch_up`。
  - 控制台「定时」对话框：表单新增「交付策略」两个开关；清单行对非缺省策略出标签（错过补跑 / 允许并行），
    上次触发如实区分补跑 / 停机错过 / 上一轮仍在进行。
- **出事的时候有人知道：通知的两半（2026-12-14，案例盈利轮 R3；真相源 `docs/background-workflows.md`）** —
  此前 run 的完成 / 失败 / 待输入只有进程内 WS 帧一个出口，且只有「画布正开着并旁观这个 run」的
  浏览器才会把它变成桌面通知：定时 / Webhook 触发的运行没人看就是静默的。
  - **应用内**：通知链从画布页移到应用壳（`lib/use-run-event-notifications.ts`，通配订阅收**任何** run 的帧）；
    `awaiting_input` 同样通知（此前归为「非终态」零通知）。只要应用开着，停在列表页、窗口在后台都会说话。
  - **应用外**：`lib/run-events-webhook.ts` —— 设了 `DAGENTS_RUN_WEBHOOK_URL` 时，`run.finished` /
    `run.awaiting_input` / `schedule.failed_to_start`（定时触发被运行门拒绝 / 预检失败）各 POST 一条 JSON；
    载荷在落库之后组装（状态 / `stopReason` / 来源 / 耗时 / `cost`·`priced`·`tokens` / 首个失败节点错误 /
    产出预览）；可选 HMAC-SHA256 签名（`DAGENTS_RUN_WEBHOOK_SECRET`）；fire-and-forget，网络错误 / 5xx /
    429 重试一次；试运行与 superseded 不发。指标 `dagents_run_events_total{event, result}`。
  - **应答窗超时的运行期收敛**：`lib/awaiting-reaper.ts` 每分钟把挂起超过 `HUMAN_INPUT_CHECKPOINT_TIMEOUT_MS`
    仍无人应答的 run 收敛为 failed（挂起节点 span 标注「应答窗口超时…」）并通知——此前只有「有人来应答」
    与「网关重启」两个收敛点，长活网关上会永远停在「待输入」。
  - 设置 → 通知 →「站外通知」：出口状态（目标 host、是否签名）+「发送测试事件」
    （`GET /api/v1/run-events/config`、`POST /api/v1/run-events/test`）。
- **成本记账接通生产（2026-12-14，案例盈利轮 R2；进化函数见 `docs/case-profit.md`）** — 此前价格表 `pricing.ts` 与
  `computeCost()` 只有单测调用：全库 1382 条用量记录 0 条计价、`runs.cost` 恒 0。
  - 计价单源 `priceModelUsage`：优先级 `DAGENTS_PRICE_OVERRIDES` 覆写 → **CLI 上报的厂商金额**（claude 结果帧
    `modelUsage[model].costUSD`，适配器经 `TokenUsage.costUsd` 透传）→ 内置价格表（含缓存读 / 写档位，快照日期 /
    `[1m]` 窗口 / 厂商前缀归一）→ 都没有才 `priced=false`（不造假）。
  - 用量对象升级：`ITokenUsage` 新增 `cacheReadTokens` / `cacheWriteTokens` / `cost` / `models`（按真实模型的明细 +
    `basis` 来源）；加总单源 `@dagents/workflow` 的 `addTokenUsage`（任一有 token 的一侧未计价 → 整体未计价）。
    CLI 路径的 `resolvedModel` 是真实主模型（此前是合成名 `cli:<kind>`）。
  - 引擎把宿主上报的 `usage.cost` 落 `IExecutedNode.cost`（成功与失败节点）；`run_node_spans.cost` 实写。
  - `GET /api/v1/runs` 行新增 `cost` / `priced` / `tokens`（`usage_events` 按 run 聚合；无记账行 = null）；
    全局运行页「耗时 / 成本」列与画布结果面板摘要行显示单次运行成本，未计价如实标注。
  - `scripts/case-baseline.sh`：真实 CLI 跑微缩案例并核对成本落账全链。
- **i18n 词典卫生护栏**（2026-11-30 重构收尾走查）— `apps/console/src/i18n/__tests__/dict-hygiene.test.ts`：
  §0 每个词典文件都登记在测试里；§1 同一个 key 不出现在两个 en 词典（词典 spread 合并、同名键静默覆盖——
  实测 15 个键带着互相冲突的译文互相覆盖：「启用」被 settings 的 Enabled 盖掉 agents 的 Enable、动作按钮读起来像状态，
  「思考」被 Thinking 盖掉，「失败」变小写 failed）；§2 每个词条都有字面量消费面（删功能连词条一起删）。
- **画布节点说明按语言显示** — 引擎注册表的 `description` 是面向开发者的中英混排文案，此前原样上屏（中文界面里
  节点卡写着 "Entry point of an agent flow"）。`registry/node-spec.ts` 新增 `NODE_DESCRIPTIONS`（自然键），
  节点卡 / 节点面板 / 面板检索走 `t()`；引擎 HumanInput 节点说明里过期的 "answer in the chat" 同步改为 run panel。
- **后台工作流（2026-11-29，真相源 `docs/background-workflows.md`）** — 让流程在没人盯着时也能起跑，并回答「现在有什么在跑」：
  - **定时触发**：流程级 cron 调度（新表 `flow_schedules`；游标 `next_run_at` 由 `croner` 推算）。
    调度器 `lib/scheduler.ts` 每 30s tick，读到 → 原子认领（`UPDATE … WHERE next_run_at = $expected`）→ 起跑 → 记结果；
    重启不丢游标，停机期间错过的不补跑，被运行门拒绝的如实记 `failed`。API：`GET/POST /workflows/:id/schedules`、
    `PATCH/DELETE /schedules/:id`、`POST /schedules/preview`。画布工具栏「定时」对话框（实时预览未来 5 次触发）。
  - **Webhook 触发**：每流程一个入站钩子（新表 `flow_webhooks`，只存 token 的 sha-256，明文仅创建/轮换时返回一次）。
    `POST /api/v1/hooks/<token>` → 202 `{ runId }`；未知 token 404、停用 409、请求体 >64KB 413，运行门裁决原样透传。
    画布工具栏「Webhook」对话框（启停 / 轮换 / 复制 curl 示例）。
  - **全局运行页 `/runs`**（回归主导航「运行」，带运行中角标）：跨流程运行列表——状态分组 / 来源 / 流程筛选、
    「加载更多」分页、行内 打开·去应答·续跑·重跑·取消；WS 通配订阅（`runId: '*'`）实时刷新 + 10s 轮询兜底。
  - **触发源与手动运行同一道门**：调度 / Webhook 经进程内 `app.request()` 打到 `POST /workflows/:id/run?async=1`，
    请求头带本进程随机口令（`lib/run-triggers.ts`）——运行入口据此把 `runs.source` 记为 `schedule` / `webhook`，
    外部伪造同样的头一律按手动运行处理。
  - `GET /api/v1/runs` 扩展：`status` 支持逗号分隔的九态、`source` 词表加 `schedule` / `webhook`（`source=all` 不过滤）、
    `offset` 分页 + 信封 `hasMore`、行内透出 `stopReason`；新增 `GET /api/v1/runs/stats`（运行中 / 待输入水位）。
  - WS：起跑与挂起也发 `run-updated` 帧（不进完成 claim）；网关优雅停机前发 `gateway-shutdown` 关门帧。
  - 指标 `dagents_scheduler_fires_total{outcome}` / `dagents_webhook_requests_total{status}`；
    环境变量 `DAGENTS_SCHEDULER_DISABLED` / `DAGENTS_SCHEDULER_TICK_MS`。迁移 `1720000112000-flow-schedules-and-webhooks.ts`。
- **zcode-borrow 验收遗留项清偿（2026-10-08，验收报告「建议后续」#2–#6）** —
  - AC-R2-3 端到端复验通过并固化为常驻测试 `gateway __tests__/warm-cache-lineage-tokens.test.ts`
    （断言经 `@dagents/workflow` dist 引擎消费段，兼作 src↔dist 漂移门禁）——R2 升级整体通过，十项全过。
  - AC-R3-1 黄警行为断言：`__tests__/recover-budget-warning.test.ts` 去 mock 真执行，journal event 帧
    逐字钉「预算重新起算（谱系链累计已耗 N tokens）——本次续跑预算 X」。
  - OQ-4 终裁（版本线）：`DAGENTS_HTTP_DOMAIN_POLICY` **默认 warn → enforce**（warn/off 显式逃生门，
    未知值回落更严一侧）；内置模板扫描升级 CI 阻断层（`scan-template-permissions.mjs` 内置缺席即
    exit 1 + ci.yml `Template permission scan` 步；flow_templates 用户数据仍报告不阻断）。
  - `$exec` 超时交互裁决落地：CustomFunction worker 墙钟改 deadline 模型——在途受控 exec 把 deadline
    单调抬升「exec 超时 + 2s 余量」（等待宿主不烧计算预算、有界、宿主 abort 级联不变）。
  - 全量 e2e 三跑收口（隔离栈 fresh `dagents_e2e`）：首轮暴露本机 e2e 库 schema 陈旧（缺 14 轮迁移
    成片 502——环境性；「先迁移再起网关」配方补进 tests/e2e/README.md）；二轮 225/231，6 例失败全数
    修复（WF-04/ED-07/AC-R10-5 补 allowedDomains 声明、ED-03 对齐 R9d 节点拒绝档 partial_success、
    UI-02/OT-02a 定位器随 R6/R2 UI 演进消歧）；三轮全量全绿。
  - 工程清理：console `NodeRunStatus` 同名双轨收敛（lib/flows.ts 更名 `NodeCardStatus`）；gateway 存量
    lint warning 清零；「kill 网关」真 e2e 裁决维持等价模型并落档 `docs/workflow-engine.md`（锚点清单 +
    自托管 runner 升级路径）；真机冒烟复跑 claude PASS / codex 环境性 FAIL（403 region，如实不虚标）。
- **zcode-borrow：可恢复执行与权限闭环十项需求全量落地（2026-10-07/08，R1–R10，58 条 AC）** —
  需求定稿 `docs/zcode-borrow/requirements.md`（PRD v1.3），终验收结论 `docs/zcode-borrow/acceptance-report.md`
  （五路验收末轮 36 项通过 / 1 项未通过 AC-R2-3——该条已于 2026-10-08 复验通过并固化为常驻测试
  `warm-cache-lineage-tokens.test.ts`，十项全部通过；终门禁 typecheck/lint/test 全绿）：
  - **R1/R7 可恢复执行与统一回放**：新表 `run_node_journal` 为决策与事件流单一真相源
    （decision 按 `(run_id,node_id,ordinal)` 幂等 + input_hash；event `(run_id,seq)` 全序——结构帧
    write-through「先落库后发帧」、delta 帧 write-behind 微批，单 run 上限拒收留痕）；resume 种子
    journal 化（hash 漂移抛 `SeedHashMismatchError` 响亮失败、迭代 per-ordinal 断点续项）；boot sweep
    三件收敛（在途 runs→`stopped(interrupted)`、悬空 span、checkpoint→`resumable`）；live 404/断流 →
    journal 前缀回放（hello.replay 重建，回放 ⊇ 重启前已收结构帧前缀）。
  - **R2 暖缓存重跑**：run body `warmFromRunId` 沿谱系链 `(nodeId,inputHash)` 最近命中导入种子
    （改一个节点只烧下游）；cached span tokens 记前驱继承值 + node-spans 信封 `lineageTokens`，
    结果面板「谱系继承 · 本次新增 · 合计」双口径；`usage_events` 只记真实调用零重复记账；
    端到端对账常驻测试 `gateway __tests__/warm-cache-lineage-tokens.test.ts`（2026-10-08 复验 AC-R2-3
    固化——断言经 `@dagents/workflow` dist 引擎消费段，兼作 src↔dist 漂移门禁）。
  - **R3 结算状态机**：run 状态九态 + `stop_reason` 五值（user/interrupted/superseded/model/provider），
    cancelled→stopped 写新读旧双读兼容；failed/partial_success/budget_exceeded/stopped 全部保留可 resume；
    budget resume 双路径（携 `tokenBudget` 覆盖 / 缺省沿用前驱预算且从零起算 + 谱系黄警披露）；
    superseded 通知抑制；chat 执行卡 partial_success/budget_exceeded 轮询泄漏顺带修复。
  - **R4 声明式权限闭环**：http `allowedDomains` / customFunction `allowedCommands`（受控 `$exec`
    命令通道，缺席=通道不存在）fail-closed 三层（拓扑校验/保存门 422/运行时守卫）——详见
    AGENTS.md 对应段（2026-10-07 已先行入档）。
  - **R5 结构化提交裁决**：platformAgent `outputSchema` 三值裁决（accept 收 `json` 字段 / violations
    按 path/期望/实际同会话回喂修复 / NUDGE 追问；预算 3 次交互耗尽诚实失败走节点拒绝档）；claude 档
    `--resume` 会话延续（真机会话 id 守恒 PASS），其余 kind 逻辑会话重建留痕；裁决轮次 verdict 活动
    进 events/终端/轨迹。
  - **R6 渐进产物**：任意终态产出清单 `deliverables`（journal decision 主路 / spans 兜底，提取单源
    `extractDeliverableText`）挂终态响应与 node-spans 信封；结果面板「产出清单」聚合卡（拓扑序/迭代
    第 k 项/继承与子流程 chip/复制下载/终端锚点跳转）；`runs.output` 语义不变。
  - **R8 会话身份与模型 pin**：`deriveSessionId(runId,nodeId,ordinal)` 确定性铸造 + persona run
    创建期冻结（`runs.frozen_agents`/`models` 快照列，resume 跨进程注入）；显式声明模型的调用禁熔断降级
    （provider 故障响亮失败 `failed(provider)` +「因 pin 拒绝降级」活动行），未声明维持 CLI 第一性基线；
    插话 `POST /runs/:runId/message` 支持 ordinal 寻址（多实例 409 + 活跃清单）。
  - **R9 工程决策包**：挂起态纯内存红线 ADR（`docs/superpowers/specs/2026-10-07-pending-state-in-memory-red-line.md`）；
    run 终态通知 claim（`run-notify.ts` 单点 + ws `run-updated` `?run=` 订阅 + 跨标签页
    BroadcastChannel claim——多入口至多一次、superseded 零通知）；`validateFlowTopology` 诊断三级
    （error/warning/repairable，可修复不阻断保存）；上限失败语义两档对照表落 `docs/workflow-engine.md`
    （节点拒绝 `NodeRejectedError`→span rejected→run partial_success vs run 失败）。
  - **R10 画布试运行**：`POST /workflows/:id/trial`（gateway 内置 fake llmClient，单节点/全图、
    byNode/default 规则脚本）+ `GET /runs/:runId/trial-calls` 逐调用 prompt 与未解析占位符证据面板；
    `runs.source='trial'` 产物隔离（历史/账单/usage_events 不见，spans+journal 照写保三视图，无
    checkpoint）；customFunction 真跑（超时/异常如实），http 默认跳过标注、真发时 SSRF/R4 守卫照常。
  - 配套：迁移 4 条（run_node_journal / stop_reason+快照列 / spans 词表放宽 / runs.source）；新环境变量
    `DAGENTS_JOURNAL_MAX_ROWS_PER_RUN`、`DAGENTS_JOURNAL_REPLAY_MAX`（见 AGENTS.md 配置节）；测试库存
    增至 workflow 380 / gateway 626 / console 515 / contracts 20 / db 8 例级；e2e 新增 25/26×2/28 四份
    spec（验收轮未重跑，等价模型验证——见验收报告 notCovered）。

- **工作流多人格优化轮（2026-10-04，12 个人格 × 12 个方面）** — 从内置人格库选角，对
  `@dagents/workflow` 全链路的一揽子优化；引擎语义改动由新测试套 `executor-v2-semantics.test.ts`
  （17 例）钉死：
  - **失败分支隔离**（Backend Architect）：节点级 `isolateFailure` 输入——失败只塌缩本分支
    （下游 skipped 剪枝），run 不中断、终态 `partial_success`（有产出 + 失败记账）；默认语义
    不变。附带 `finalOutput` 显式指定（压过「拓扑最深」默认）。
  - **LLM 输出契约**（Prompt Engineer）：`outputSchema` 输入（JSON Schema 子集）——schema 编入
    system prompt（HTTP/CLI 同语义）、`json-schema-lite` 解析校验（零依赖手写子集：type/required/
    properties/items/enum/长度与数值界）、一轮「错误清单喂回」修复重试、命中后输出带 `json` 字段
    （下游 `{{id.json}}`）；声明契约禁用流式（修复重试无法撤回增量）。多入边合并 content 64KB
    截断（保头尾 + 对账省略标记，`DAGENTS_MERGE_CONTENT_CAP` 可调）。
  - **混合会话检索**（AI Engineer）：LLM 节点 `includeChatHistory`——宿主 `historyRetriever`
    按「关键词×3 + 时间衰减×2 + 同会话+2」融合排序，作用域当前会话 + 同目录（近 7 天）；
    向量升级路径 = 换实现不动契约。
  - **Iteration 双新语义**（DevOps + Product Manager）：`concurrency`（默认 1；1-8 有界并行，
    每项独立 runtime 覆盖层 + 收集器，项序归并保 executedNodes 确定性，游标沿连续前缀推进，
    嵌套迭代自动回退串行）与 `whileCondition`（JS 表达式，user-code-exec 硬化求值，真值停剩余项
    ——「循环直到 X」原生表达，聚合带 earlyExit）。
  - **run 级 tokenBudget**（DevOps Automator）：run body `tokenBudget`——波次结算对账，越线停机
    终态 `budget_exceeded`（产出截至停机点，错误带对账数字）；失控循环不再只靠上限兜底烧钱。
  - **ExecuteFlow 子流程复活**（Agents Orchestrator）：`executeFlowAgentflow` 一等画布节点
    （D8 删除后按引擎 DB-free 纪律重建）——宿主注入 `flowExecutor`（同 runId 递归装配子引擎，
    spans 并入父 run 旁观/轨迹无缝），深度上限 3 + 祖先链防环引用；生成器词汇同步。
  - **flow_versions 版本化回滚**（Codebase Archaeologist）：迁移 1720000102000 建快照表；结构
    保存自动存档被覆盖旧结构（保留 20 版），`GET /workflows/:id/versions` + restore 端点
    （回滚前先存档当前——回滚可撤销）+ BFF 代理 + 画布「版本」面板。
  - **节点类型画像**（Analytics Reporter）：`GET /workflows/:id/analytics`——run_node_spans 按
    node_type 聚合执行数/失败率/平均/P95/tokens + 近 30 run 趋势；FlowRunsPanel 新增「节点画像」
    折叠表（哪类节点最贵最慢最易失败一眼可见）。
  - **校验错误画布高亮**（Frontend Developer）：保存时拓扑校验的问题节点经 `applyRunStates` 标红
    + 悬停错误文案（校验器错误本就带 node/edge 定位，差最后一步可视化）；子图折叠待立项。
  - **HITL 应答条对齐**（UX Researcher）：聊天详情页补齐悬浮副驾 F6 的内联应答条——SSE
    `custom:human_input` 清 sending + 末条 human_input 提示时常驻「流程在等待你的输入」条。
  - **诚实清单纠偏**（AppSec + Reality Checker）：workflow-engine.md 三处过时条目修正——Tool/
    Loop/conditionAgent/retriever 节点已随 D8 删除（唯一用户 JS 是已硬化的 CustomFunction），
    whileCondition 求值同样走 user-code-exec；前端 HITL 输入框早已存在。新语义 17 例测试 +
    gateway 全量 449 例全绿。

- **工作流优化轮 · 端到端收尾与挂账清偿（2026-10-04 第二轮）**：
  - **真机黑盒 e2e（16 断言全过）**：经 dev 网关全链路验证子流程/迭代并发/失败隔离/whileCondition/
    finalOutput/版本回滚/analytics；实弹逮出两处——`runs_status_chk` 约束缺新终态（迁移
    1720000103000 放宽 partial_success/budget_exceeded，否则终态 upsert 被拒、runs 永停 running）
    与循环体取项陷阱（body 单入边是 content 字符串，当前项须 `$flow.state.iterationItem` /
    `{{iterationItem}}` 取用——已写入 workflow-engine.md）。
  - **运行谱系（挂账 #12 清偿）**：runs 列表带出 `resumedFromRunId`（repo/路由/面板三处），
    FlowRunsPanel 续跑行缩进 + ↩ chip + 悬停溯源。
  - **大图导航纠偏（挂账 #7 收口）**：核实画布 MiniMap（可平移缩放）+ Controls 早已在位；
    子图折叠确需产品裁决（折叠态持久化/引擎语义），文档明示不立项。
  - **向量检索（挂账 #3 收口）**：混合检索已上线；pgvector 路径 = 替换 `historyRetriever` 实现，
    embedding 供给方属产品决策，文档明示 blocked-by-decision。

- **上下文管理 P1-P3 落地（2026-10-04 第四轮，调研驱动）** — 依据 `docs/context-management-research.md`：
  - **P1a 总预算分配制**：LLM 节点组装从「各块独立上限」升级为牺牲序预算
    （常驻不裁 → 丢检索历史【摘要块最先、避免大摘要饿死短消息】→ 头尾保真截断上游输入），
    对账账目 `contextBudget` 进 span；http 节点与内置 http_request 改保尾截断（判决在末尾）。
    测试逮出并修复两个预算器真 bug（摘要饿死、超限放行）。
  - **P1b 两级历史**：chats 滚动摘要（迁移 1720000104000：`context_summary` + 水位列；
    `lib/chat-context-summary.ts`：阈值 40 折叠、保近 20、仅 HTTP provider、fire-and-forget
    钩子挂 persistComplete/聊天流式落库）；`includeChatHistory` 升级「滚动摘要 + 近期原文」
    混合注入（检索器契约升级 `{summary, messages}`）；dsh 技巧全量应用——摘要指令作末条
    user 消息保 KV 前缀、五节 checkpoint、前次摘要合并不照抄。
  - **P2a flow 级上下文**：`flows.context_md`（迁移 1720000105000，flow_versions 同列）；
    画布「上下文」面板（textarea + 计数 + 保存）；运行时 `DAGENTS_FLOW_CONTEXT_CAP` 预裁
    后注入 LLM/Agent 节点 system 前部（直跑/聊天流式/@flow 三路径全接）；版本快照与
    回滚连带上下文（真机冒烟验证往返）。
  - **P2b 收编结论**：dagents 聊天无在途增长上下文（flow 每消息全新引擎态、CLI 单发
    自理、节点一次性上下文）——压缩面即滚动摘要，独立 compaction 无对象（文档明示）。
  - **P3**：persona 本体预算（`DAGENTS_PERSONA_CONTEXT_CAP`，技能侧原有三层护栏不动）；
    `/metrics` 新增 `dagents_llm_assembled_nodes_total/chars_total/over_budget_total`
    （按节点类型，span 对账驱动）。
  - **验证**：workflow 267 + gateway 449 + console 428 全绿；真机冒烟（context.md CRUD/
    版本回滚恢复上下文/新指标出数）通过；新测试 10 例（预算分配序 7 + 注入语义 3）。

- **e2e 收尾（2026-10-04 第三轮）**：全量 Playwright 套件 240 用例，10 失败全数归因清偿——
  ① `DAGENTS_DISABLE_LLM_FALLBACK=1` e2e 总闸（新）：CLI 降级会把 mock 的确定性失败变成真
  claude 慢成功（15s+ 且烧 token），闸门保 e2e 确定性、生产默认不受影响（README/CI 配方同步，
  另补 `DAGENTS_HTTP_ALLOW_PRIVATE` 本地网关配方提醒）；② spec-16 ×5 对齐广场一等页面 IA
  （commit 4470a3b 的 spec 漂移欠账：旧「从人格库启用」对话框选择器全部改写为
  `/agents?tab=plaza` 页面流）；③ 5 个环境敏感 spec（WF-04/OB-03/ED-07/MA-10/MA-14）在
  e2e 环境下复跑全过。运行谱系（`resumedFromRunId` 贯通 repo/路由/面板）随本轮落地。

- **稳定性专项（2026-10-04，十个方面全面加固）** — 从进程兜底到前端边界的一揽子稳定性机制：
  - **进程级异常兜底**：`index.ts` 挂 `unhandledRejection`（记日志 + error-sink，进程继续服务）与
    `uncaughtException`（受控走优雅停机链，boot sweep 下次启动兜底）——此前任何漏接的后台 rejection
    都会按新版 Node 默认语义直接杀死网关，连带全部在跑 run 与 CLI 子进程。
  - **启动依赖重试**：`initDb` 包上预算内退避重试（`DB_INIT_RETRY_MS` 默认 60s）——Postgres 慢半拍
    （compose 竞态/开机顺序）不再让网关当场退出等人工 restart。
  - **LLM HTTP 重试退避**（`lib/fetch-retry.ts`）：429/5xx/瞬时网络错误指数退避 + jitter 有限重试
    （`LLM_HTTP_RETRY_ATTEMPTS` 默认 3），尊重 `Retry-After`；外部取消立即中断不重试；chatStream 仅在
    产出第一字节前重试（已 yield 的增量无法撤回）。
  - **LLM provider 熔断 → CLI 降级**（`lib/llm-breaker.ts`）：按 provider 记连续瞬时失败，达阈值
    （`LLM_HTTP_BREAKER_THRESHOLD` 默认 3）熔断 `LLM_HTTP_BREAKER_COOLDOWN_MS`（默认 60s），期间与单次
    瞬时失败都降级本地 CLI（过程流留可见活动标记）；冷却后半开探测自动恢复；配置错误（401/404 等）
    诚实抛出不掩盖。
  - **run 并发闸**（`lib/run-gate.ts`，`DAGENTS_MAX_CONCURRENT_RUNS` 默认 8）：画布直跑 / chat @flow /
    chat 流式 / 断点续跑（resume + answer）五条执行路径统一准入，满载诚实 429（排队是「已启动却永远
    running」的谎言）。
  - **CLI spawn 闸**（`lib/cli-spawn-gate.ts`，`DAGENTS_MAX_CLI_PROCESSES` 默认 16）：工作流节点 / 聊天
    inline / agent 单发调用三处 spawn 点的 FIFO 总量护栏——并发 run × 分支并行不再打爆本机。
  - **可观测性**：`GET /metrics`（手写 Prometheus 文本格式注册表 `lib/metrics.ts`，零依赖——run
    启动/终态计数、CLI/run 闸水位、run-live 缓冲截断与条目驱逐、熔断器状态、执行/PTY 活跃水位、进程
    基础指标）；`GET /livez` 与 `/health` 探针分离（liveness=进程活着，readiness=DB 可用——本机单进程
    模式下 DB 断连更该「活着等回来」而不是杀实例丢执行）。
  - **DB 连接池显式调优**（`DB_POOL_MAX`/`DB_POOL_IDLE_MS`/`DB_POOL_CONNECT_TIMEOUT_MS`）：池耗尽/DB
    抖动时请求 5s 快速失败（→ 503 + 错误信封），不再无限挂起堆叠超时。
  - **console 错误边界**：`app/global-error.tsx`（最外层，自带 html/body，双语直排零全局依赖）+
    `app/error.tsx`（根路由段，i18n 可用）+ 可复用 `components/error-boundary.tsx`（画布已挂局部边界）——
    任何渲染抛错从「整页白屏」降级为「错误卡 + 周围照常」；样式入 `error-boundary.css`（棘轮/孤儿
    CSS 双护栏合规）。
  - **e2e 残留自动清扫**：`createSeedContext` 前置清 `e2e-mock-%` provider 行——中途强杀后的尸体在
    下一轮首个 spec 的 beforeAll 就被清掉，不再劫持「首个 active provider」语义。
  - **注册表水位可观测**：run-live 缓冲截断/条目驱逐从静默降级变为计数 + 每 run 一次 warn（调参信号：
    `DAGENTS_RUNLIVE_BUFFER_BYTES` / `DAGENTS_RUNLIVE_MAX_RUNS`）；shell 会话数进 metrics。
  - **测试**：六个新模块 38 例单测（重试分类学 / 熔断状态机含 half-open 探测失败重开 / FIFO 槽位移交 /
    诚实 429 / Prometheus 渲染含 label 转义与 collect 异常降级 / 启动重试预算语义）；gateway 全量 449
    例全绿。

- **运行轨迹视图（结果面板第三视图，参考 deepseek-harness Trajectory）** — 执行 trace 从「事后列表」升级为
  「时间轴上的轨迹」：
  - **数据层**：run-live 帧带服务端 `at` 时间戳（`run-live-registry` `emit()` 单点打点，truncated 回放标记除外；
    契约 `@dagents/contracts/run-live.ts` 可选字段，旧网关兼容）——直播与回放事件摆上同一面墙钟；历史运行
    复用 span events 既有的 `at`（2026-09-06 起）。
  - **投影层**：新纯函数模块 `console/lib/run-trace-model.ts`（19 单测）——直播帧（`createLiveTraceBuilder`）
    与 DB spans 快照（`buildTraceFromSpans`）两路收敛为同一 `RunTraceModel`；迭代重跑 = 同 lane 多 segment；
    sequence/duration/actual 三投影（无时间戳旧数据自动降级 sequence 并诚实提示）；框选命中集
    `timelineFocusIndexes`。
  - **视图**：`canvas-trace-view.tsx` + `canvas-trace.css`——节点泳道甘特（拖拽框选过滤台账 / 滚轮缩放 /
    右键平移复位 / hover 起止·时长·状态 / 运行段随秒级 tick 延伸、时长显示 `—` 不造假）+ 事件台账
    （running/failed 状态驱动自动展开，手动开关优先）+ Inspector 覆盖层（节点概览/输入/输出/用量 + 事件
    全文，拖宽可调双击复位）；`use-run-live` 同一流解析喂双 builder（终端段 + 轨迹模型）；轨迹 tab 激活时
    结果面板加宽（480→760px）。零新依赖（交互语法照搬 dsh，视觉走既有 tokens，暗色自动适配）。
  - **测试**：单测 19 例（含「同一执行两路数据源产出等价模型」一致性钉子）；e2e 新 spec 24（甘特/台账/
    Inspector/无时间戳降级四景）；顺手修正存量过期用例 OT-02a（`.rti-done` 已于 2026-09-20 裁决移除，
    spec 未同步——改为断言结束态无底栏 + 标题行重跑）。

- **终端双锚点全家桶（P0/P1/P2/P4）** — 设计 `docs/design-terminal-anchors.md`（已归档至 `docs/archive/removed-2026-11/`） 剩余四项落地：
  - **P0 运行→目录数据链**：runs 表新增 `directory_id`（迁移 1720000097000），四个写入点
    （画布直跑/异步先行行/chat 继承/续跑回流）与两个读点（GET /runs、node-spans）全线打通；
    断点续跑的 `originalDirectoryId()` 收口改读列（原 envelope 读取是无写入方的假设）。
  - **P1 三入口**：失败运行的「在项目目录打开终端」直达 —— FlowRunsPanel 失败行「终端」按钮、
    画布失败摘要按钮、Chat 错误卡按钮；href 单源 `terminalHrefForDir`（一扇门原则）；解析不到
    目录不渲染（不回落主目录）。
  - **P2 多标签终端**：tab 条（切换/× 关闭/+ 同目录新开）+ tabs 持久化；决策层重写为
    `planTabsBoot`/`planOpenDir`（同目录复用 tab、活动 tab attach/recreate、旧版单会话 key 迁移）；
    「入口爆炸后杀旧建新」的取舍就此消解。
  - **P4 交互式 agent 会话**：终端承载 agent —— registry 支持按命令 spawn（`agt_` 会话 +
    kind/label 贯穿契约），Agent 详情「交互式会话」经 `/terminal?agent=` 深链直达，人格经
    `--system-prompt` 注入 claude（v1 唯一支持档，其余 kind 诚实 400 不裸启冒充）。
- **运行实时终端（live attach）** — 画布终端视图从 700ms 轮询策展快照升级为
  SSE 实时帧流：引擎钩子（`onNodeStart/End/Delta`，含插话 user_input 回显）在
  `assembleWorkflowEngine` 单一收口旁路进进程内 `run-live-registry`（per-run
  帧缓冲，512KB 环形截断 + truncated 标记），`GET /api/v1/workflows/runs/:runId/live`
  晚订阅者经 `hello.replay` 拿全量前缀再追直播，run settle 发 `runEnd` 关流
  （三入口显式 finish，清扫器对漏报/网关重启兜底收敛）。断点续跑/HumanInput
  应答同 runId 重开条目，replay 里的 runEnd 成为阶段边界。协议契约
  `@dagents/contracts/run-live.ts`（shell.ts 姊妹篇）；404 时 console 诚实回退
  node-spans 轮询渲染（DB 路径永远在）。设计：`docs/design-terminal-anchors.md`（已归档至 `docs/archive/removed-2026-11/`） P3。

- **Browser terminal (`/terminal`)** — a real shell in the console, not an
  agent relaying commands: the gateway spawns the user's `$SHELL` on a true
  PTY (`node-pty`), streams raw terminal bytes to `xterm.js` over SSE
  (base64 frames), and pipes keystrokes back to PTY stdin. Native prompt,
  colors, interactive programs (`top`/`vim`), `Ctrl-C` — everything behaves
  like the local terminal. Sessions survive page refresh (replay buffer +
  reconnect by stored session id; orphaned sessions are recycled after
  10 min with no subscriber). Nav entry「终端」; kill switch
  `DAGENTS_SHELL_DISABLED=1`, caps via `DAGENTS_SHELL_MAX_SESSIONS` /
  `DAGENTS_SHELL_ORPHAN_MS`. Note: pnpm unpacks node-pty's prebuilt
  `spawn-helper` without the exec bit — the gateway self-heals it at
  startup (chmod), and `pnpm-workspace.yaml` allows its build script.
- **Terminal × project directories** — the terminal grows into the
  workbench instead of a standalone toy: a header directory picker
  (home / registered project dirs / OS-native browse to register a new
  one) opens the next session directly in that project, remembers the
  preference per browser, and never disturbs a live session that is
  already in the target directory. The ⌘K command palette gained a
  「终端」jump via the shared NAV model.

### Fixed

-- **e2e：dev 监视器不再盯着 Playwright 产物目录（2026-12-26）** —
  `next dev`（webpack 模式）把 trace 分块的实时写入当成源码变更，触发 HMR 热更新，把用例里正在进行
  的客户端跳转冲掉（18-runs-page RN-03 开着 trace 2/2 失败、关掉 3/3 通过）。`next.config.mjs` 的
  webpack 钩子里把 `test-results/` 与 `playwright-report/` 加进忽略清单。
 **模板变量的匹配式是平方级的**（2026-12-14）：`{{path}}` 的正则写作 `[^}]+`，遇上一长串 `{{{{…` 时每个起点都要吃到串尾
  再回溯——本机实测 4 万个 `{` 0.8 秒，Webhook 请求体上限 64 KB 全是 `{` 时 3 秒。解析后的 prompt 里带着 Webhook 请求体与
  上游节点的产出（抓回的网页、模型输出），占位符复扫在每个 LLM 节点上都同步跑一遍，期间网关事件循环卡住。改成
  `[^{}]+`（线性，20 万个 `{` 0.2 毫秒），匹配式收成 `@dagents/workflow` 的 `hasTemplateVar` / `matchTemplateVars` 单源，
  网关、画布、试运行桩里各写一份的七处正则全部改用（不导出正则对象——带 g 标志的实例有 lastIndex 状态，共享会串场）。
  行为差异只在路径里带左花括号的写法：`{{a{b}}` 按字面量保留（原先也解析不出东西），`{{{a}}}` 的内层现在会被解析。
  同批把两份 mock 桩（e2e :4010 与画布试运行）的单次等待封顶 30 秒——时长来自请求体里的脚本。这两类是 PR #21 的代码
  扫描在 main 既有代码上报出的告警，不是这次重构引入的。
- **案例终稿的标题是真标题**（2026-12-14，案例盈利轮 R9）：撰稿员偶尔把「标题 / 导语 / 正文 / 结语」这些结构名称直接写成
  Markdown 标题（medium 档首批三份里有一份：`## 标题`、`## 导语`、`## 正文`、`## 结语`）。两处一起修：撰稿指令写明稿子要能
  直接发出、标题与小标题说内容；「交付整理」节点把这类骨架标题清掉（`标题` 下方的加粗行提升为二级标题）。修后两批 15 份终稿
  残留 0 处。
- **画布检查器的思考档位下拉对旧流程显示「运行时默认」**（2026-12-14，案例盈利轮 R9）：R9 之前建的流程，节点里没有
  `thinkingLevel` 键，运行时按默认档执行——下拉此前停在和漏填一样的「请选择」。静态清单里明确给出 `default` 项的下拉，空值按
  `default` 显示（只管显示，不回写数据）；没有 `default` 项的清单不变。
- **产出清单读不出确定性节点的输出**（2026-12-14，案例盈利轮 R8）：customFunction 节点把非对象返回值包成 `{ value }`，
  而 `extractDeliverableText` 只认 `text` / `content`——产出行没有预览，展开与下载都是带转义的 JSON。自 R5 加
  「交付整理」起，案例终稿在清单里就是这样显示的。现在「仅此一个键」的 `{ value }` 包装按正文直出；节点自己返回的
  `{ value, … }` 多字段对象仍走 JSON 兜底，不被截成只剩 value。
- **`restart-gateway.sh` 在 console 就绪前静默退出**（2026-12-14）：等待循环里 `CODE=$(curl …)` 在 console 还在编译时
  连不上、以非零退出，`set -e` 让脚本当场结束——「Console 就绪」与收尾提示从不打印（后台进程其实已经起着）。
  给这次命令替换兜 `|| true`。
- **用量 2 倍记账**（2026-12-14）：`aggregateExecutedNodesUsage` 对双命名计数器（`inputTokens` 与 `prompt_tokens`，值相同）
  逐键相加——CLI run 的账单恰为真实用量的 2 倍（实测 span 合计 16.6 万，账单 33.3 万）。改为任一命名取值，落库形状单一 camelCase。
- **续跑 / 应答 / 再挂起的执行段一条账都没记**（2026-12-14）：`resume-execution.ts` 把 rollup 包装对象当 usage 传，
  `hasTokens` 恒假。修正为每个执行段各记一条；`runs.cost` 由「后段覆盖前段」改为按执行段累加。
- PlatformAgent 工具循环的用量累加丢掉 `inputTokens` / `outputTokens` 双命名键（第二次调用起结果面板徽章读不到）；
  LLM 节点契约修复重试的第二次调用覆盖第一次的用量（少记一次调用）——两处改走 `addTokenUsage`。
- **重构收尾走查（2026-11-30，设计师 + 项目经理视角）** — 大重构之后逐页截图走查（空态 / 有数据 / 英文 / 深色 / 移动端）
  逮出的界面缺陷：
  - 设置页分组标题没有间距：shell.css 的 `.settings-grp:first-child` 意在只让第一组贴顶，但每个分组各包一层 div、组组都是
    first-child，「密钥」「治理」与上一组末项挤成一行，层级读不出来。改为 `.settings-nav > div:first-child .settings-grp`。
  - 窄屏（≤860px）设置页整体不可用：settings.css 的 `.settings-layout { grid-template-columns: 200px 1fr }` 晚于 shell.css
    加载、盖掉了它的窄屏媒体查询，两列布局在手机上把 tab 压成一字一行、内容顶出视口。settings.css 自带单列媒体查询，
    右列改 `minmax(0, 1fr)` 不让宽表格撑破网格。
  - 窄屏汉堡按钮 fixed 悬浮，压在各页第一行（scope tabs / 画布标题）上；壳改纵向、按钮进文档流占一行。
  - 画布顶栏按钮在窄屏被均分压成一字一行（「另存为模板」竖排）、流程标题被挤到 0 宽：按钮不收缩不折行、靠横向滚动；
    ≤768px 标题独占一行（规则带 `.fc-header-slot` 提特异性，否则被后加载的 flow-canvas.css 盖回 56px）。
  - CLI 运行时页：页脚裸露模板占位符 `which <binary>`；「1 个已安装」胶囊被压成三行；协议列 `stream-json` 折行。
  - 审计日志：「操作者」筛选标签贴死在「操作动作」输入框上；目标类型下拉只有 token / pipeline_version / llm_provider
    三个早已不再写入的类型，网关实际写入的 `workflow` 筛不出来（现覆盖 CHECK 约束全部六值）；占位符与空态文案还在讲「令牌」。
  - 首页空态的内置模板卡名被省略号截断（「三步开发链：规划 → 实现 →…」）→ 允许两行。
  - 人工确认节点预供答案的提示指向已移除的聊天路径（「其答案需走聊天运行路径」）→ 改为运行到该节点时挂起、在运行面板应答。
  - 英文界面：运行页「进行中」小写、「续跑」小写；导航「Workflow」单数与「Agents」不一致（运行页筛选标签改用独立 key
    「所属工作流」）；Provider 状态筛选项英文被动作词条覆盖成 Enable / Disable（状态态改「已启用 / 已禁用」）；
    新建 Agent 对话框「执行」分区与运行洞察表列名同词异性（英文一个要 Execution 一个要 Runs），源文案拆成「执行方式」。
    内置快速开始库的中文分区标签「快速开始」未译（部门标签渲染处补 `t()`）。

- **AI 生成工作流节点互相叠放**：LLM 坐标本就不可信（分叉挤同一 y、直接叠放、无视
  间距要求——历史 prompt 的 "~250px" 软约束连一个节点宽度 280px 都放不下），归一化
  又只在缺 position 时兜 grid，数字型重叠坐标原样透传画布。修复为成功产物一律按图
  拓扑确定性重排：`@dagents/workflow` 新增 `applyAutoLayout`（最长路径分层 + 层内
  BFS 序 + 垂直居中对齐父节点均值，步长 360×150 与节点物理尺寸匹配，环输入不悬挂），
  `generateFlow` 成功出口统一收口（chat 与 canvas 两入口同时生效）；验收不变量
  「任意两节点横向 ≥360 或纵向 ≥150 错开」进单测。prompt 措辞同步改为「坐标仅占位」。
- **续跑路径的人工输入应答窗用错了超时（2026-11-29）** — 直跑路径已改用 24h 的持久轨窗口，但 `resume-execution.ts`
  的挂起仍取聊天内存轨的 5 分钟：一个续跑后再次遇到 HumanInput 的运行只拿到 5 分钟应答窗。现与直跑同源
  （`checkpointAwaitingWindowMs()`），补回归测试 `awaiting-window-resume.test.ts`。
- **删除智能体时的引用保护认不出画布标准形态** — `findAgentReferences` 只认旧 vendor 形态的节点，`type: 'customNode'` +
  `data.name` 的节点被整段跳过，被流程引用的智能体实际删得掉。现认三种存储形态，并抽出单源读取器 `readNodeAgentId`。
- **`GET /api/v1/runs` 的状态白名单只有四值** — `partial_success` / `budget_exceeded` / `stopped` / `awaiting_input`
  被静默过滤成「不过滤」。现覆盖九态。
- **另存模板的分类校验放行 `team`** — 库表 CHECK 只认原五类，带 `team` 另存会在 INSERT 时 502；现入口 400。
- **断点续跑认领互斥三处漏洞**（架构审计轮）：① resume 路由认领后、起跑前的
  失败路径（flow 404 / 拓扑 422 / 种子组装抛错）泄漏进程内认领 —— 该 checkpoint
  从此 409 直到网关重启；修复为只读校验前置到认领之前 + 失败显式释放。
  ② `startWorkflowExecution` 同步装配段（坏 flowData 等）够不到 execute 的
  finally，同样泄漏认领 —— 拆 inner 函数 try/catch 兜底。③ `/runs/:id/answer`
  此前完全不认领，并发两发应答会各自起跑同 runId；chat 消息回流路径
  （`answerAwaitingRunForChat`）同步补认领，认领失败回落正常聊天路由。
- **run-live 收口路径**：`finish()` 幂等化（重复收口不重发 runEnd）；@flow
  触发的运行（此前把 live 丢给解构）与 chat 流式异常路径（live 不在 catch
  作用域）现在都显式关流 —— 画布旁观者不再靠 2 分钟 idle 兜底才发现结束。

### Changed

-- **20 个内置模板的描述与运行输入引导说人话（2026-12-26，产品走查）** —
  去掉 fan-out、DirectReply、思考档位 medium、run.output 这类引擎术语，改说用户拿到什么、要给什么；
  10 个通用模板补上 `inputHint` / `inputExample`（此前只有案例模板有），运行输入框的占位文字换成
  白话，`{{<节点id>.output}}` 语法降为一行「高级写法」。
- **触发源的目录缺省与显示（2026-12-26，产品走查）** —
  定时 / Webhook 新建时的项目目录缺省 = 画布记忆值，否则清单第一个（与手动运行对话框同规则），
  不再缺省落到「无目录」；三处目录下拉统一显示「名称 — 路径」，同名目录分得清。
- **删流程时可一并删它的运行记录（2026-12-26，产品走查）** —
  删除确认框加勾选项，缺省勾上并显示条数；在途的运行留下并在回执里说清。保留清理每次 sweep
  都顺带回收「run 行已不在」的轨迹碎片（此前只在有过期运行时才做）。
 **Dagents 自己产出的节点缺省用 medium 思考档位（2026-12-14，案例盈利轮 R9 续）** —
  运行时默认档比 medium 慢一个数量级。此前只有案例模板显式设了档位：其余 19 个内置模板、智能体工厂、
  一句话生成出来的节点都在跑默认档；「一句话生成」与工厂的引擎调用本身也是——新用户点一下「生成」
  要对着屏幕等 214 秒。现在一个产品缺省值（`DEFAULT_THINKING_LEVEL`，
  `packages/workflow/src/utils/thinking-level.ts`）四处落地：
  - 内置模板：19 个模板的 75 个 LLM / Agent 节点显式写 `thinkingLevel: "medium"`（格式保真的脚本插入；
    新增模板漏写或写了别的档位，`builtin-templates` 测试会红）；
  - 智能体工厂 `compilePlanToFlow`：编译出的 Agent 节点带档位；
  - 一句话生成 `normalizeToCanonicalFlow`：生成的 LLM / Agent 节点补档位（模型自己写了的不动）；
  - 画布调色板：LLM / Agent 节点的 `defaultData` 缺省 medium（「运行时默认」仍在下拉里）。
  引擎调用（`defaultGenerateDeps.callEngine`，生成器与工厂共用）对 CLI 一律带 medium；HTTP provider
  路径不认这个参数，不传。
  - 实测：同一句话的「一句话生成」**214 秒 → 22 秒**（先后各一次通过、零修复轮），生成的 Agent
    节点自带 medium。开发类模板「三步开发链」在 medium 下真跑一期：4 分 39 秒、$0.93，需求规划 /
    实现方案 / 代码审查三份文档（合计约 34 KB）前后咬合，审查抓出读写校验口径不一致等 3 项修订。
  - 边界：用户已有的流程不动（没有这个键 = 运行时默认），检查器里一眼可见、随时可改；长时间自主
    工具循环的编码型 Agent 没有单独量过。
- 调度的重叠保护缺省开启（`overlap=skip`，迁移 `1720000113000` 对存量行取缺省）：上一轮 run 仍在进行时
  不再叠新一轮——此前照常并行。需要并行的存量调度在「定时」对话框里关掉「上一轮没跑完就跳过本次」。
- `ModelPrice` 新增可选 `cacheRead` / `cacheWrite`（`DAGENTS_PRICE_OVERRIDES` 同步支持）；Anthropic 基线条目补官方缓存
  档位，新增 `claude-opus-5`（CLI 2.1.326 实测反推）。`computeCost()` 保留为兼容入口。
- 设置页「用量与成本」口径说明更新（CLI 用量优先取厂商上报金额）。
- **设计走查轮五**（异常态审计）：用路由拦截把各视图数据 API 打成 500 /
  慢网，审计错误态与加载态 —— ① 核心修复：`unwrapEnvelope` 非 2xx 时此前
  把原始 body 整段塞进错误消息，用户看到 `{"success":false,…}` 这样的 JSON
  转储（agents / skills 等列表页实测命中）；现解析信封只取 `error` 字段，
  BFF transformError 包裹的上游原因（`detail`）递归解一层，非 JSON 错误页
  保留文本摘要，`(status)` 契约不变 —— 一处修复全站错误横幅受益。
  ② 加载骨架屏（agents 列表）与 flows 居中错误态 + 重试钮实测质量良好，
  无需改动。③ 新增 2 个 api 契约测试钉住人话化格式。

- **聚焦「后台工作流 + 可视化编排」的简化重构（2026-11-29）** — 产品从「聊天副驾 + 智能体舰队 + 工作流平台」
  四种身份收敛为一条主线：后台工作流（定时 / Webhook / 运行中心）+ 可视化画布。移除项见下方 Removed；协作入口收敛如下：
  - **智能体协作：6 条入口 → 3 条**（模板中心 / 智能体工厂 / 画布），一套共用件。此前工作流生成、协作方案、AI 点将
    三处各手写一份「调用引擎 → 解析 → 校验 → 修复一轮」循环，成员解析也各写一份——收敛为单源：
    `lib/structured-llm.ts`（结构化 LLM 调用 + 修复循环）、`lib/persona-roster.ts`（成员解析：复用已启用 → 自动 slim 启用）、
    `lib/agent-kinds.ts`（kind 白名单与人格宿主策略）。
  - **团队模板数据化**：9 条团队场景模板（原独立路由 + 独立编译器 `agent-library-teams.ts`，手算坐标、不过拓扑校验）
    改写为普通内置流程模板 JSON（`category: 'team'`，`flow-templates/builtin/team-*.json`），与其余内置模板同一实例化管线；
    模板库三 tab → 「模板库（分类筛选含团队）/ 我的模板」，广场去掉「团队场景」模式，首页空态入口改为
    AI 组队 / 从模板开始 / 一句话生成 / 空白画布。
  - **生成的协作流程末阶段标 `finalOutput`**（工厂 `compilePlanToFlow` 与团队模板）：`run.output` 是真实产出，
    而不是末端 DirectReply 的固定完成文案。
  - **运行前拓扑预检**：`POST /workflows/:id/run` 提前拦截执行必然失败的结构错误（环 / 悬空边 / 节点类型缺失或未知），
    422 带节点/边定位——此前要进执行器才以「零 span 失败」收场。`TopologyError` 新增机器可读 `code` 与
    `isExecutionFatalError`；编辑约定类诊断（空流程 / 缺 start / 多个 start）保存面照常标红、运行面照常起跑（既有契约）。
  - **智能体模型**：agent = `agents` 表一行、按 kind 在本机经 CLI 执行；`availability` 读侧由 kind 推导（受支持 = online）。
  - **智能体工厂拆分**：919 行单组件 → `components/agent-factory/`（`use-agent-factory.ts` 编排 hook + 四个面板），
    纯逻辑下沉 `lib/agent-factory-plan.ts` 并单测；样式移到组件旁；创建后跳转带 `?created=1`。
  - **导航单一真相源**：`components/nav.ts`（`NAV_ITEMS`）同时驱动侧栏与 ⌘K 面板（此前各维护一份，已漂移）；
    `/flows` 改为重定向到 `/`。视口矩阵 e2e 改为覆盖真实页面（此前 10 屏里 5 个是 404 死路由）。
  - **文档**：`docs/ARCHITECTURE.md` 按现状重写；README（中英）修正过期描述（vendor/agentflow 画布、14 节点、SSO、daemon）；
    新增 `docs/background-workflows.md`、`docs/agent-factory.md`；终端设计文档归档至 `docs/archive/removed-2026-11/`。
- **设计走查轮四**（令牌对比度审计 / 品牌细节）：① WCAG 对比度全量审计 ——
  解析浅/深两套令牌、按实际使用配对（含半透明 soft 底合成）计算对比度：
  新增状态色「文字档」`--success-text` / `--warn-text` / `--danger-text`
  （基础档在浅色表面作正文仅 2.03-3.81:1，文字场景 78 处全部切到文字档，
  保色相压明度后 ≥4.5:1；填充场景——圆点/进度条/徽章底——继续用基础档，
  深色下文字档别名基础档）；`--meta` 浅色 #85858b→#6c6c71、深色
  #7f7f86→#88888f（辅助文字此前 3.1-4.0:1 不达标）；`--accent` 浅色
  #6c5ce7→#6859de（品牌紫压暗 3.7%，卡片上文字 4.46→4.5+，按钮白字
  4.86→5.17，视觉不可感）。② 品牌一致性：命令面板页脚「DAgent」→
  「Dagents」；新增 `src/app/icon.svg` favicon（此前浏览器 tab 无站点图标，
  无 public 目录与 icon 约定文件）。③ reduced-motion 全局兜底与深色令牌
  全量通过（40/40 配对）。

- **设计走查轮三**（动效可访问性 / 对话框与设置子页 / 窄视口）：① 全局
  `prefers-reduced-motion` 兜底 —— 此前全仓 74 处 animation + 134 处
  transition 中只有 5 个组件文件自带减弱动效覆盖，其余对开启「减弱动态」
  的用户照播不误；现于 shell.css 基础层统一压平时长（入场动画瞬间到终态、
  spinner 停为静态、平滑滚动改即达），个别组件自己的 reduce 覆盖继续生效；
  已用 Playwright reduce 仿真实证入场元素不被钉在透明态。② 走查覆盖生成
  对话框 / 运行对话框 / 新建 Agent / 设置外观·用量·审计子页 / 1280 窄视口
  —— 三轮修复后未再发现新视觉缺陷；focus-visible 体系（全局 `:focus-ring`
  + 组件级细化）确认健康。

- **设计走查轮二**（详情页 / 交互态 / CSS 补盲）：① composer 底栏重叠修复 ——
  悬浮 chat 窄面板下 FlowSelector 芯片与「⏎ 发送」提示文本互相叠压：trailing
  区从 `flex: none` 改为可收缩、提示文本省略号化、选择器芯片对齐
  flow-selector 的收缩规范（`min-width: 0` + span ellipsis，含组件包裹层）；
  宽面板视觉不变。② CSS 硬编码色补盲扫描（上轮只查了 TSX）：清除错误令牌名
  `var(--warn-border)`（从未定义，靠回退值蒙对便签色 → `var(--note-border)`）、
  死回退值（`--note-*`/`--success` 旁的过时色值）、模板实例化输入框未定义
  `--bg-elev`（浅色模式深底深字 → `--surface-warm`）；claude/codex 品牌色相
  收敛单源为 `--glyph-claude` / `--glyph-codex`（此前 agents.css 与
  agent-detail.css 各持一份字面值）。hover-card 的常暗设计有文档说明，保留。

- **架构优化轮二**：① `listFlows` 不再逐行拖全量 `flow_data` JSONB —— 完整
  画布文档单份可达数十 KB，此前工作流列表每次加载都把 N 份文档拽进 gateway
  仅为数节点数然后丢弃；节点数现于 SQL 侧计算（`jsonb_array_length` +
  `jsonb_typeof` 守卫，语义与原实现一致），HTTP 响应字节级不变。② resume /
  answer 路径的 runs 行落库从裸 SQL 收敛到 `persistWorkflowRunRow`（补
  `resumedFromRunId` 参数 + COALESCE 冲突更新）—— 消除 runs 表结构知识的
  第二份副本；`runAndPersist` 与 `startWorkflowExecution` 的整体收敛继续
  留档（同步响应 vs 纯异步、INSERT vs UPSERT、Langfuse/spans 差异是实质性
  语义，无专属 e2e 回归不合并）。③ fleet 仪表 finished_at 窗口索引
  （迁移 1720000099000）：`runs (finished_at DESC) INCLUDE (cost)` 部分覆盖
  索引 + `dispatch_tasks (finished_at DESC)` 部分索引 —— 资源仪表盘 UI
  轮询的吞吐/成本滚动查询从全表扫变 Index Only Scan（EXPLAIN 实证）。

- **设计走查轮**：机械审计（i18n / 硬编码色 / inline 棘轮 / 可访问性）+ 浅色/深色
  双主题浏览器逐页走查，修复 —— ① 画布小地图（React Flow minimap）此前白底
  不跟主题令牌：深色下死白、浅色下与画布无边界，现走 `--surface` /
  `--border-strong`；② flow 列表头像取字跳过前导标点（「【验收演示】…」头像
  从悬置的「【」变为「验」）；③ 11 个真实缺译词条补齐（无/今天/已保存/预览/
  图标/分类/内容/准备中/收尾中/正在执行/产出 —— 此前英文模式回退显示中文，
  缺译扫描测试因此处于红态）；④ daemon 注册对话框关闭钮补 `aria-label`；
  ⑤ create-agent 表单提示的 inline 色（含过时回退值 `#b45309`）正式化为
  `.field-hint` / `.field-hint-warn` 类；⑥ 新增 `.ic-16` 图标定寸工具类，
  inline 样式棘轮 267 → **265**（只降不升）。

- **热点查询索引补课 + 冗余索引清理**（迁移 1720000098000）：随 runs /
  dispatch_tasks / chats 线性增长此前全表扫的高频路径补齐 ——
  `dispatch_tasks(agent_daemon_id, created_at DESC)`（agents 目录页逐行
  LATERAL 探测 + 最近任务）、`runs(pipeline_id, created_at DESC)`（运行历史 /
  workflows 页徽标批量汇总）、`runs(created_at DESC)`（默认运行列表）、
  `chats(updated_at DESC)`（全局会话列表，chats 永不清理）、
  `runs(agent_daemon_calls) GIN jsonb_path_ops`（agent 详情 / fleet 仪表
  JSONB 包含查询）；同时删除被同列唯一索引完全遮蔽的
  `idx_run_node_spans_run_node` —— span-writer 每秒级 upsert 的最热写表
  停付双倍索引维护。


### Removed

- **重构收尾走查（2026-11-30）清出的残留** —
  - **英文词典死词条 220 条 + 跨词典重复 78 条**（997 条里 15% 无任何引用：聊天面 / 旧 Flow 详情页 / 设计占位页留下的）。
  - **设置页最后两处设计占位**：「默认模型」tab（假模型分派表 + 假回退链）与通知 tab 下半段的通知事件 / 渠道死开关列表
    —— 方案 F「占位假数据是开源产品的负资产」的收尾；「规划中」不再带「未接入」降权后缀，作为分组之外的信息页。
  - **用量页「按 Agent」表与 `GET /api/v1/usage/summary` 的 `byAgent`**：`usage_events.agent_id` 只有已移除的对话路径写过，
    工作流 run 记账不带 agent，该表对新数据永远为空（按 Agent 分摊待节点级记账，见 `docs/product-plan.md`）。
  - **智能体页的 daemon 时代残留**：四个永远筛不出东西的状态筛选项（运行 / 排队 / 空闲 / 失败）、每张卡片底部的「● 空闲」、
    详情页默认打开的「活动」tab（30 天总运行 / 成功率 / 失败次数 / 趋势线——数据源 `agents.activity` 自 daemon 移除后无人写入，
    恒为零）与属性面板的 状态 / 并发 / 负责人 三行。网关 DTO 字段保留（API 契约不动），console 不再读取。
  - **内置快速开始库里三个已退役适配器的人格**（codex-coder / qwen-coder / copilot-assistant）：启用后只会得到「不支持的类型」
    的智能体。快速开始库剩 claude sonnet 通用 / claude opus 专家两档。
  - **无引用代码**：console 的 `useSelectorDropdown`（选择器族随聊天面删除后失去全部调用方）、`formatClock*`、`fetchDirectory`、
    `getLlmProvider`、`DEFAULT_FLOW_ID`（聊天视图的默认流程 id）等；gateway 的 `listRunsForChat` / `upsertChatWorkflowRunRow`
    / `getFlowDataById` / `findRunnableFlowIdByName`（@flow 按名解析）/ `recordVersionLockAudit` / `listExpiredAwaiting`；
    workflow 包的 `utils/memory.ts`（"stub for Plan A"，从未被引用）；shared 的 `AppError`。
  - 占位专属 CSS：`.model-row` / `.danger-zone` / `.settings-stub` / `.settings-tab-stub*`。

聚焦「后台工作流 + 可视化编排」的简化重构（2026-11-29）。移除的都是与主线无关或没有消费者的面；数据库表与数据一律保留，不写破坏性迁移。

- **聊天面** — 悬浮副驾、`/chats` 页、侧栏会话历史树、`@flow/@workflow/@daemon/@agent` 命令、网关 `/api/v1/chats/*`、
  WS `chat:*` 帧、聊天内存轨的 HumanInput 挂起、`agent-invoke` 与 `internal-runs` 回调（无调用方）。
  引擎移除 LLM 节点的聊天历史注入（`includeChatHistory` / `historyRetriever`，上下文预算不再有历史层）与 SSE 令牌流
  （`sse-streamer`）。项目目录管理迁到「设置 → 项目目录」。`chat-layout.tsx` 更名 `app-shell.tsx`。
- **Daemon 机动队** — `packages/daemon`、网关 dispatch 协议路由、离线 reaper、守护进程页与舰队统计、
  `daemonId` / `executablePath`（运行时从未使用）、`GET /agents/:id/logs`、`agent-updated` WS 帧。inline 执行器本就是默认路径，
  这套在 inline 模式下没有消费者。
- **浏览器终端** — `/terminal` 页、`/api/v1/shell/*`、交互式 agent 会话、xterm 依赖。连带移除 `node-pty`：
  Dockerfile 与 CI 不再需要 C++ 编译工具链，`onlyBuiltDependencies` 清空（没有任何依赖需要构建脚本）。
- **15 个从未真机验证的 CLI 适配器**（codex / qwen / copilot / opencode / codebuddy / cursor / deveco / antigravity / pi /
  hermes / kimi / kiro / grok / qoder / traecli）与 ACP 后端、tiers、codex 抓取脚本/夹具。`AgentType` 收敛为 `claude | openclaw`；
  存量 agents 行里的旧 kind 不迁移，读侧显示「不支持的类型」，创建入口拒绝。
- **团队模板独立路由与编译器** `routes/agent-library-teams.ts`（见 Changed：已并入模板中心）。

### Security

- **入站 Webhook 入口 `/api/v1/hooks/<token>` 是公开路径**：配置了 `GATEWAY_API_KEY` 时也不要求网关 key——token 本身
  是凭证（32 字节随机，库内只存 sha-256，明文仅创建/轮换时返回一次）。未知 token 404、停用 409；停用或删除钩子即吊销。
  不做签名校验（HMAC / 防重放）：本机模式够用，对外暴露且载荷敏感时应在反向代理层加签。
- 移除 `DAEMON_REGISTER_TOKEN` / `INTERNAL_CALLBACK_TOKEN` 两个环境变量（对应的协议入口已删除）。

## [0.2.0] - 2026-09-04

Workflow-first, and execution you can watch.

### Changed

- **Workflow-First IA reversal** — `/` is now the Flows workbench (flow cards
  with run history, template gallery entry, one-line generator); chat demoted
  to a global floating copilot (draggable, position memory) present on every
  page. New app navigation (Workflows / Agents / Skills / Daemons +
  project-scoped chat tree). Rollback via `localStorage dagents.ia.workflow-first=off`.
- **One home per run: the canvas** — the old flow detail page is retired;
  starting a run lands on the canvas spectator view (`?run=<id>`), same entry
  as run-history rows and chat execution records. Sidebar template tab and
  standalone `/runs` page removed (history lives in each flow's card).
- **No wall-clock cap on CLI agents** — replaced by an inactivity watchdog
  (default 5 min, reset on every output line); long autonomous runs are the
  norm, a hard 180s cap was truncating real 4-agent parallel runs into false
  successes. Timeouts/cancellations now fail honestly with usage attached.
- List-page runs are async (`?async=1`) with a run-input dialog and
  project-directory selector — the button responds instantly instead of
  blocking for minutes.

### Added

- **Streaming node output** — LLM/Agent nodes stream text as they generate
  (live tail in the run panel, canvas badges flip in real time, edges light
  up); runs are no longer a black box until completion.
- **Activity stream while running** — CLI thinking (💭) and tool calls (🔧)
  surface as a live timeline per node, and are preserved in the final output
  for post-run replay ("dropping it on completion drops how the work was done").
- **Team-scenario templates expanded** — 9 multi-agent templates covering all
  10 documented agency-agents workflows (org-wide parallel discovery 8-way
  fan-out, landing-page sprint, book-chapter drafting…), with first-run input
  guidance (`inputHint`/`inputExample`) on start nodes.
- Template instantiation flow: structural preview in the confirm step,
  parameter defaults visible, per-node instruction audit.
- README demo GIF (17s canvas run) and a `docs/launch/` kit.

### Fixed

- **Engine: N-into-1 merge contract** — `mergeInputs` now concatenates
  `content`; downstream LLM/PlatformAgent nodes previously lost N-1 upstream
  outputs to shallow-merge overwrite (e2e WF-09 regression-pinned).
- **Engine: empty-output guard** — LLM/PlatformAgent nodes with empty bodies
  fail honestly instead of fake-succeeding (WF-10/11).
- Iteration/Loop final-state spans now report true whole-run duration and
  `completedIterations` (six previously failing e2e cases green).
- Gateway test suite isolated to an auto-provisioned `dagents_gw_test`
  database — running tests no longer wipes real run history from the dev DB.
- Canvas UI: run-button hover invisibility, checklist button overlaying
  dialogs, Esc/outside-click closes the run-input panel, MUI dropdown
  key-spread warning.

## [0.1.0] - 2026-08-22

First public release.

### Added

- **Chat-First console** (Next.js) — chat home + detail pages, agents / flows /
  daemons / settings / directories / skills pages, bilingual UI (Chinese +
  English, natural-key i18n with fallback).
- **Gateway** (Hono, :8080) — SSO/API-key auth, chats & chat-execution with
  `@workflow` / `@agent` mentions, workflow CRUD + runs with SSE streaming,
  dispatch protocol routes (daemon register/heartbeat/claim/complete), LLM
  provider CRUD with dynamic AES-256-GCM-encrypted proxying.
- **Workflow engine** (`@dagents/workflow`) — 14 node types, DAG executor with
  parallel waves / condition routing / loops / iteration, variable resolution,
  human-in-the-loop, sub-flow execution, Langfuse trace export.
- **Workflow canvas** — React Flow editor at `/workflows/[id]/canvas`
  (vendored from Flowise Agentflow, Apache-2.0).
- **CLI-first execution** — 17 CLI agent adapters (claude, codex, qwen, copilot,
  opencode, codebuddy, cursor, deveco, antigravity, openclaw, pi, hermes, kimi,
  kiro, grok, qoder, traecli); workflows and chat run with zero LLM-provider
  configuration, HTTP providers optional.
- **Skills registry** — filesystem-based skill discovery (`~/.agents/skills`),
  console-managed roots, system-prompt injection into chat and workflow agents.
- **Agent personality library** — mount agency-agents-style libraries
  (270+ personas), enable-on-demand compilation with slim tiers, upstream drift
  sync + reimport, 6 team-scenario templates.
- **Flow template center** — built-in templates, canvas "save as template",
  personaName re-binding with LLM-node degradation for missing personas.
- **Daemon** (`@dagents/daemon`) — pull-based remote execution loop with
  graceful drain.
- **Observability** — OTel tracing with `run_id` threading end-to-end,
  optional Langfuse v2 profile via `docker compose --profile obs up`.
- **Deployment** — single `docker compose up` full stack (Postgres + gateway +
  console, migrations automatic), localhost-only port binding by default.
- **Testing** — per-package Vitest suites, Playwright e2e against a
  OpenAI-compatible mock LLM provider (55+ execution-state cases).

### Security

- SSRF hardening on the LLM proxy (absolute-URL hijack + key exfiltration
  blocked); `/internal` and dispatch non-protocol routes gated by
  `GATEWAY_API_KEY`; WebSocket upgrades validate token + Origin; HTTP nodes
  enforce scheme allowlist, 15s timeout, 32KB truncation (2026-08-16 audit).

---

# 开发流水账（Dev Log）

> 2026-09-17 从 AGENTS.md「架构要点」拆出的带日期功能/修复记录，按时间倒序。条目描述「落地当时」的事实，后续演进由更晚条目覆盖，不回改。操作事实见 `AGENTS.md`，架构现状见 `docs/ARCHITECTURE.md`。

## 2026-09-08

- **可操作终端（PRD `docs/prd-operable-terminal.md`，用户四项裁决）**：终端视图从旁观窗升级为操作台（bash 四动词「看/停」已有，「说/再来」补齐）——①**运行中插话**：`POST /api/v1/workflows/runs/:runId/message`（nodeId+text）→ execution-registry `ExecutionHandle.sendToNode`（abort 的姊妹控制动词，同步回执 sent/unsupported/not_running）→ workflow-clients 汇点表（`runId:nodeId → 活 CLI 会话`；节点经 `llmClient.chat` 新参数 `nodeId` 上报，llm/platformAgent 节点传 `nodeData.id`；PlatformAgent 工具循环每轮新建会话按 nodeId 覆盖注册、same-sink 守卫防误删）→ contracts `AgentSession.send?` → claude 适配器 `--input-format stream-json`（prompt JSON 帧首帧化 + stdin 常开 + `session.send(text)` 写帧）。**claude 终态语义改静默判定**：openTurns 计数（stdin user 帧开 turn、result 帧关 turn，is_error 即终局），归零才 end stdin——进程在 result 后活着等下一帧是 stream-input 协议行为，不主动收尾运行永不结束；中间 result 的 completed status 抑制（turn 边界非终局）。插话是「排队补话」语义（下一 turn 消化，最终 output = 最后 turn 的 result，不承诺打断）。`user_input` 新 activity kind 经节点 onDelta 通道回写，span-writer 即时落库（不等 5s events 慢节拍）进 events/activity 双通道，终端渲染 `❯` accent 高亮行（回放审计「谁在何时对哪个节点说了什么」）。console `TerminalInputBar` 钉终端视图底部：`❯` 提示行 + 多 running 节点目标 select + 诚实三态回执 + 结束态原位变「重跑」入口；chat ProcessFold 不加（聊天输入框即其 stdin 行）。逃生门 `DAGENTS_CLAUDE_INPUT_FORMAT=text` 回退旧一次性 stdin；逐适配器放行（codex exec 一次性不支持 → 如实禁用）。②**重跑闭环（⬆ 等价物）**：运行输入按 flowId 记忆（`dagents.canvas.runInput.<flowId>`，画布运行面板与 FlowRunDialog 共键，打开预填、提交即记）；gateway runs 列表新增 `input` 全文字段（8k 保险丝——inputPreview 80 字只够展示）；FlowRunsPanel 历史行「重跑」按钮 → 预填对话框（输入可再编辑，⌘⏎ 已有）。③ BFF `/api/workflows/runs/[runId]/message` 透传 + node-spans 端点增 `inputSupported`（无 CLI 汇点 → stdin 行禁用态给原因，HTTP provider 运行如实不可插话；chat @flow 运行经 registry byRun 次键同样可插话）。**顺手修存量地雷**：canvas 页面图把 @dagents/workflow dist 拉进浏览器包撞上 user-code-exec.ts 的 worker_threads 静态 import（9-06 批次落地、此前无新编译未暴露，canvas 全页 500）——双路置空：next.config webpack resolve.fallback（next build/裸 dev 走 webpack）+ turbopack resolveAlias 指空模块替身 src/stubs/worker-threads-stub.js（dev 脚本 --turbopack 忽略 webpack() 配置，首次重启只修了一路、console 仍 500 即此因）。测试：adapter lifecycle 18 用例（stream-input 四例：argv 断言/静默判定收尾/插话时序（turn1 进行中 send → R2）/text 回退）、gateway message 路由 6 + span-writer user_input 快节拍 2、console format 2；e2e 23 号 spec OT-01~04（重跑全旅程/stdin 结束态/禁用态/BFF 409）；真机 claude 冒烟通过（stream-json 输入被本机 CLI 接受 + 静默收尾）。C 接龙（跨 run 管道）缓议未做。**turn 分隔符（同日真机复跑补钉）**：插话把节点产出拆成多 turn，adapter 在中间 result 帧发显式 `turn-boundary` status（completed 仍只留终局一个），CLI client（chat/chatStream 两路）收到即正文补 `\n\n` 分隔 + 过程流记「── 插话已并入，开始新的 turn ──」——修「40我此刻」粘连；gateway workflow-clients-cli.test.ts 2 用例（可编程后端桩）+ lifecycle 插话用例断言边界事件；真机复跑验证 `40\n\n我收到了…`。另：用户报的「正文空行」经查证为粘贴到富文本编辑器的段落化效果——数据 0 个双换行、页面 pre-wrap 渲染截图核实无空行，非产品缺陷。

## 2026-09-06

- **运行终端视图 + 采集端全量保真（PRD `docs/prd-run-terminal.md`）**：CLI Agent 的运行结果以终端形式展现，数据先行 —— ①数据层（保真契约「采集层保全文，展示层做策展」）：`IStreamDelta` activity kinds 扩至 thinking/tool/tool_result/status/log/error，CLI client（workflow-clients `forwardActivityDelta`）全事件转发零截断（此前 toolLabel 截 60 字 + thinking 落库前截 100 字 + tool-result/status/log 整体丢弃）；span-writer 双通道 —— `events` 全量过程日志（终端/回放唯一保真数据源，保险丝：单条 64KB / 800 条 / 总量 ~1MB 丢最旧保近因）+ `activity` 12 条环降级为面板策展缓存（summary ≤80 字是展示派生物），落库双节拍（text 1s / events 5s 同刷），终态合并保留。②console：`run-terminal.tsx` 的 `RunTerminal`（段头分隔线 + `$` 提示行 + 统一 Icon 事件行 + 正文全文直出 + streaming 光标 + 段级复制）挂进画布结果面板「摘要/终端」切换（`dagents.canvas.resultView` 记忆，摘要保持默认）；`TerminalSurface`（滚动跟随/上翻暂停/回到底部）被 chat ProcessFold 复用收敛（顺手补 48vh max-height，长过程不再无限撑高聊天流；ToolCallCard 含 diff 保留为终端内富卡片）。用户裁决：切换式不替换默认、全部保真、含 chat 收敛、采集端截断拿掉。明确不做 xterm.js/ANSI（结构化事件流非 pty 字节流，DOM 行渲染）。旧运行无 events，终端视图降级显示 activity 环摘要级内容。**长输出「查看全文」（同日设计师裁决）**：结果面板的输出块被 max-height 小滚动框困住 —— 新共享组件 `result-viewer.tsx`（`ResultViewer` 包装块 + maximize 角标悬浮露出 → 全屏模态：完整未截断正文/JSON + 复制 + Esc/点背景关闭，portal 到 body）；摘要视图四块（正文/产出 JSON/输入/原始数据，模态给全量 stringify 而非 500/900 截断版）与终端视图（成品正文/裸 JSON/事件详情行）全部接入。**图标统一（同日设计师验收追加裁决）**：功能位 emoji 文本标记全部废除（💭🔧↳✗⚡🤖✨⚠ 及 chat 工具卡 🔍✏️💻），统一 `@/components/icon` stroke 体系 —— Icon 集新增 wrench/cornerDownRight/point/sparkles；语义映射三处共用：`lineIcon`（终端）/`activityIcon`（画布摘要活动流）/`CATEGORY_ICON`（ToolCallCard）；`CATEGORY_GLYPH` emoji 表已删；产品约定「Icon 包装 span 不约束 svg，逐面 `.wrapper svg {width;height}` 定尺寸」照抄（run-terminal.css/tool-call.css/canvas.css/workflow-run-card.css/flows.css 五处补规则）；人格库角色头像 emoji 是数据内容不属 UI chrome，保留。
- **单机还债批次（架构师盘点 → 用户裁决「除用户相关外全修」）**：①**dispatch/daemon 远程任务取消**（spec §7 Deferred 补齐）：迁移 `1720000094000` 给 dispatch_tasks 加 `cancel_requested_at`；`cancelDispatchTask`（queued/claimed 直接落终态 failed/'cancelled'，running 打标记）+ `POST /tasks/:id/cancel`（daemon 协议面，白名单已加）；daemon 执行环 2s 轮询 cancelRequested → AbortController 注入 execOptions.signal → 子进程 SIGTERM/SIGKILL → failTask('cancelled')；chat/run 取消端点级联名下非终态任务；**@daemon 命令现落真实 runs 行（path='direct'）**——取消可级联、boot 清扫可收敛、usage rollup 不再跳过。②**CustomFunction worker 硬化**：`user-code-exec.ts` worker_threads 执行（超时强杀默认 5s `CUSTOM_FN_TIMEOUT_MS`、AbortSignal 贯穿、危险全局形参遮蔽）——死循环只死节点不再冻住 gateway；**是隔离不是沙箱**（constructor 逃逸拦不住，多用户前换 isolated-vm；Tool/Loop condition 仍同步）。③**执行轨迹 retention**：`retention.ts` boot+每日清 runs/run_node_spans/dispatch 轨迹（`DAGENTS_RETENTION_DAYS` 默认 90，0 关闭；聊天内容/flow 配置永不清）。④**HumanInput boot 孤儿标记**：`markOrphanedHumanInputs` 把「聊天最后一条是 human_input 提示」的会话补中断说明（挂起 Promise 恢复=持久化 DAG 执行态，单机不立项）。⑤**备份**：`scripts/backup.sh`（pg_dump -Fc + ~/.agents tar，保留 db30/fs10 份，实跑验证过）。⑥**Workflow-First 回滚双壳退役**：`ia-flag`/`ChatHome`/`ChatNavSidebar` 删除，`/` 恒 FlowsView，FloatingChat 只在聊天详情隐藏；e2e IA-04 已删。⑦**dev/build 互踩工程化**：turbo `test` 改 `dependsOn: ^build`（pnpm test 不再建 console 的 .next）；`next.config` 支持 `NEXT_DIST_DIR`（`build:isolated` 写 .next-build 不碰 dev）；根 build/test/typecheck 挂 `scripts/guard-build.mjs`（dev 在跑出警告+出路，`DAGENTS_SKIP_GUARD=1` 跳过，CI 零打扰）。⑧ e2e 兜底：seed dispose 自动清 `e2e-mock-%` provider 残留；**终端视图 e2e**（22 号 spec，RT-01~03：全量事件流/查看全文/旧运行「早于全量采集」提示——派生层新增 `lineSource` 如实标注数据来源）。**明示不做**：多实例（单机单进程成立）、认证多用户（用户裁决排除）。适配器真机回归仍欠（本机无 codex/qwen/codebuddy/copilot CLI，无法跑）。
- **画布布局自动保存（架构师裁决）**：此前节点坐标/视口虽在文档模型里（serialize 写 `position:{x,y}`+viewport），但**只有显式「保存」才落库** —— 拖完布局刷新即回退。现在布局走独立静默管线：FlowEditor 在拖拽停/视口停后 debounce 800ms 调 `onLayoutPersist`（position 逐帧变更合并到停手后一拍；readOnly 跳过），CanvasKitPage 静默 fire-and-forget `PUT /api/workflows/:id/layout`（BFF 透传），gateway 服务端 merge —— 只更新 flow_data 里**已存在节点**的 position（取整）与顶层 viewport，未知 id 静默忽略，节点配置一字不动；布局无语义价值不进审计日志。脏标记语义不变：布局自动保存不翻脏、不清脏（未保存的配置编辑仍是草稿，全量保存管线原样）；全量自动保存被否（违背「尊重草稿自由」，会把半配置节点静默落库）。e2e `20-canvas-layout-autosave.spec.ts`（CV-LAY-01~03）真实 CDP 拖拽钉全链路 —— IAB webview 的合成输入驱动不了 RF 的 d3-drag 层（连 cua.click 都选不中节点），画布拖拽类交互验证一律走 playwright。
- **`{{$start.input}}` 别名修复（review 发现的存量引擎 bug）**：executor 此前只把 Start 输出挂在节点 id 键下，resolveAlias 的 `state.start.content` 永远落空（画布运行面板文案宣传的语法实际失效，condition 里写它恒走 False）——Start 节点输出现额外登记 `state.start`（executor.ts，回归测试双向钉住）。

## 2026-09-05

- **Canvas Kit 上线 / vendor/agentflow 整体退役**：Workflow 画布编辑器 `/workflows/[id]/canvas` 改用**自研 Canvas Kit `apps/console/src/components/flow-canvas/`**；vendor/agentflow（Flowise fork）整体删除——含 MUI/emotion/tiptap 依赖树、`/api/flowise/*` BFF 与 `convertToFlowiseFormat` 形状税。架构与实施记录见 `docs/canvas-replacement-architecture.md`。
- **画布 Canvas Kit**：`@xyflow/react` v12 单运行时依赖；`model/normalize` 读写规范化（读宽容三类存量形状、写统一扁平规范形，golden 测试钉往返）；registry 从 `CANVAS_NODES` 派生 NodeSpec（图标/选项源 console 侧注入：agentId→平台 agents、model→providers+agents）；连线环检测（图环不允许，循环走 Iteration 锚点）；`FlowEditorHandle` 命令式 API；运行态单向注入（节点徽章 + 边状态由 nodeStates 派生，不进文档不落库）。已知防御：Turbopack 不解析 `.js`→`.tsx` 后缀映射（kit 内部 import 无后缀）；RF v12 的 RO→updateNodeInternals 回路在 IAB webview 不触发，FlowEditor 有测量加固。
- **节点体系 D8 精简（CLI-Agent 核心）**：15→9 类（start / platformAgent（展示名 Agent (CLI)）/ llm / directReply / condition / iteration / humanInput / http / customFunction）。agent/tool/conditionAgent/loop/executeFlow/retriever 六类连同引擎 handler、`flowExecutor`/`historyRetriever` 宿主注入、executor loop 分支一并删除（用户裁决：无真实用户、零兼容包袱）；生成器别名 `agent→llm`、`loop→iteration`、`conditionagent→condition`。`validateFlowTopology` 的 KNOWN_NODE_TYPES 随 allNodes() 自动收敛。
- **生成器 BFF 迁移**：`POST /api/flow-generator` 纯透传 gateway canonical（旧 `/api/flowise/api/v1/agentflowv2-generator` 的 vendor 形状转换层已删）；`generate-flow-dialog` 消费 canonical；模型/Agent 下拉由 Canvas Kit 的 option-providers 聚合 `/api/llm-providers` + `/api/agents`。

## 2026-08-31

- **团队场景模板扩至 agency-agents 全量**（隶属 2026-08-19 人格库条目的 Phase 3）：`GET/POST /api/v1/agent-library/team-templates*`，9 个多 Agent 模板覆盖 agency-agents 全部 10 条文档化工作流（README Scenario 1~6 + examples/ 的落地页冲刺、全机构并行发现 8 路 fan-out、书籍章节起草；startup-mvp 按 examples 版增强为 7 人格并行发现头，with-memory 变体不立项——边数据流已天然取代其 copy-paste 交接）。按人格 name 解析成员 → 复用/自动启用 → 生成 draft flow（start 节点带 inputHint/inputExample 运行输入引导，画布/列表运行面板与确认步透出）。形态三选 `linear` / `fan-out` / `parallel-head`（前 N 步从 Start 并行扇出、汇入顺序尾，吃 N 进 1 合并契约）（注意：teams 路由须在 `/:division/:slug` 前注册）。

## 2026-08-30

- **运行中活动流**：真实复跑发现 PlatformAgent 节点 running 期间 output 恒空 —— 根因是 CLI agent 干活的大头在 thinking 和工具调用，text 事件要到收尾才出现，此前的 delta 通道只转发 text（旁观端全程「（执行中…）」黑盒）。修复：onNodeDelta 载荷结构化 IStreamDelta（text 正文增量 | activity 过程活动），CLI client 把 thinking（截 100 字）与 tool-use（工具名+参数摘要 60 字）作为 activity 发射，span-writer 按节点维护 text 缓冲 + activity 环形队列（最近 12 条），节流落 {text, content, activity}；画布结果面板运行中行渲染 💭/🔧 时间线（最近 6 条，mono 小字）+ live 正文，摘要行无正文时显示最近活动。**活动流随终态保留**（onNodeEnd 把 activity 并入最终 output —— 过程回放有审计价值，用户裁决「跑完即丢等于丢掉它是怎么干的」）。线上探针验证：running 期间 acts≥1（thinking 可见）、终态 text+acts 并存。
- **详情页退役 —— 一次运行一个家 = 画布旁观（三方协商：PM/设计师/资深用户）**：原列表内详情页（.flow-detail-page，DAG 缩略 + inspector）与画布旁观 80% 功能重叠且入口不对称（详情页唯一入口是发起运行后自动落地，返回即不可回访），用户分不清两个视图。定稿收敛：发起运行（列表「开始运行」后）直接 router.push 画布旁观 ?run=，与卡片运行历史行、chat 执行记录入口完全一致。删除面：flows-view 详情状态/effects/JSX/NodeInspector/FlowOverview/mapFlowDetail/hash 深链（#flow=&run= 通道随之退役）、flow-dag.tsx 组件、shell.css 详情专属规则 —— flows-view 从 1343 行减到 635 行。轻量瞄状态由卡片 FlowRunsPanel 行承担。e2e：WF-12/UI-01 改 waitForURL 断言（dev 冷编译放宽 15s），UI-02 重写为画布旁观渲染断言，flows-detail 单测文件删除。
- **运行历史进 flow 卡片（用户裁决）**：/runs 独立页与导航 tab 已删（与模板同理：历史属于 flow 自己的上下文）。列表卡片展开区的静态「暂无运行记录」提示行换为 **`FlowRunsPanel`**（`/api/runs?flowId=` 数据源不变）：紧凑行（状态点+状态文本/触发源 chip/起止/耗时/输入预览/失败摘要/画布旁观直链），空历史才显示提示；发起运行成功即 bump 刷新（新 run 立即可见），存在 running 行时 3s 轻轮询到终态。gateway `runs.ts` 顺手修 inputPreview：JSONB `{"input":"…"}` 解包为文本（此前对象透传，消费端恒显 '—'）。e2e NAV-02 改断言导航无运行历史项，IA-01 重写为卡片展开区断言。
- **节点产出流式展示**：运行中的 LLM/Agent 节点边生成边可见，不再黑箱到节点收尾。链路四段：①引擎 `IExecutionContext.onNodeDelta` + executor `onNodeDelta` 钩子（按当前节点绑定，并行波次各报各的）；②LLM 节点流式门控放宽——只要 llmClient 有 `chatStream` 就走流式（此前要求 isLastNode+SSE，画布/详情旁观全程黑箱），SSE token 仍只推末节点；`chat` 参数新增 `onDelta`（PlatformAgent 工具循环每轮生成过程可旁观）；③gateway CLI client 消费 `AgentSession.events` 真逐帧流式（`chatStream` 不再等 result 一次性吐），span-writer 新增 `onNodeDelta`：按节点累积 + 1s 节流 `UPDATE run_node_spans SET output`（`WHERE status='running'` 守卫，永不覆盖终态全文）；④console：画布结果面板 running 行自动展开 + live tail 单行预览 + 光标呼吸动画（`.canvas-result-text.streaming`），详情页 inspector 输出正文直出（`{text,content}` 解包）。e2e WF-13 钉死全链路（慢速 mock 流中途轮询断言 running+partial、终态全文覆盖）。顺手修 mock server 调速 bug：`resolveResponse` 投影漏掉 `streamChunkSize/streamIntervalMs`（注释宣传了但从未生效，慢速流此前测不了）。

## 2026-08-29

- **Workflow-First IA 反转（PRD `docs/prd-workflow-first.md` v1.1 已评审）**：`/` = Flows 工作台（空态三入口：团队场景模板 / 一句话生成 / 空白画布，`flows-empty-hero`）；新主导航 `app-nav-sidebar`（工作流 / Agents / 技能 / Daemons + 项目维度会话树 `chat-history-tree`；**模板不占导航位**——原 `/templates` 路由与「模板」tab 已删（用户裁决），入口收敛到工作流工具栏「从模板创建」按钮 + Hero 三入口；运行历史同理不占导航位）；**Chat 降为全局悬浮副驾**（`floating-chat` 除 `/chats/[id]` 外全路由常驻，可拖动/拉大/位置记忆，画布页避让 minimap，历史抽屉承接旧会话树，HITL 内联应答条）；执行核心收敛到 `use-chat-execution`（F0 单一实现，WS 帧语义 `applyChatFrame` 纯函数可复用）；`@workflow` 生成落点 toast+直达（toast 支持 action 按钮）；gateway `GET /api/v1/runs` 端点新挂载（跨流查询 + 失败原因摘要）。**回滚通道**：`localStorage dagents.ia.workflow-first=off` 恢复 Chat-First 首页+旧侧栏（e2e IA-04 钉住；flag 存续期 ≤1 迭代，2026-09-06 回滚壳退役后失效）。e2e：01/03/08 重写为新 IA 断言 + 新增 19 号冒烟（IA-01~04）。
- **列表页运行异步化 + 运行输入面板 + 详情页进度轮询**：Flows 列表「运行」按钮此前 POST 同步 run 端点 —— HTTP 响应被压住直到整个流程跑完（CLI Agent 动辄几分钟），期间无跳转无进度，用户感知「点了没反应」；含 HumanInput 节点的流程更是永久挂起。现在三点闭环：①点「运行」先开 `flow-run-dialog`（输入作为 `{{$start.input}}` 传入 + 项目目录选择器，记忆键与画布共用 `dagents.canvas.runDir`）；②提交走 `?async=1` 立即返回 runId 并打开详情页；③详情页 node-spans 从一次性拉取改为 **1.2s 轮询到终态**（终态依据 runs 行 runStatus，`fetchRunNodeSpans` 现返回 `{spans, runStatus}`；无 runs 行的旧运行退化为画布同款启发式收尾），终态时 toast + 刷新详情/列表，打开旧运行详情不重复打扰。e2e WF-12 钉住整条 UI 旅程。
- **侧栏会话树回归项目维度（用户裁决）**：Workflow-First 主壳的会话历史从扁平「最近对话」列表改回**以项目目录为第一维度的树** —— 旧 ChatNavSidebar 的目录树整体抽成共享组件 `chat-history-tree.tsx`（搜索胶囊/目录重命名删除/每目录新建 ➕/会话重命名删除/HoverCard 预览/显示更多溢出/活动目录自动展开，全套功能单一来源），`AppNavSidebar` 主导航下方与 `ChatNavSidebar`（回滚壳）共用同一实现；样式复用 chat-nav-sidebar.css 的类（含折叠态）。ChatNavSidebar 瘦身为壳（品牌/新建对话/NAV/树/页脚）。e2e UC-NAV-05 重写为目录树断言（分组展开/会话行/详情页 aria-current）。
- **gateway 单测专用库自动供给**：`apps/gateway` 的 vitest `globalSetup`（`src/test-support/gw-test-db.ts`）把整套集成测试（15 个 DB-backed 文件）钉到 `dagents_gw_test` —— 连 `postgres` 维护库建库、经 `@dagents/db` 的 dist 迁移（幂等可增量）、在 worker fork **之前**注入 `POSTGRES_URL`（`AppDataSource` 在模块构造时捕获 env，与 e2e `seed.ts` 同款约束）。此前这些测试直连 dev 库，dispatch 两个文件还 `DELETE FROM runs` 全表 wipe——**每跑一次 gateway 单测就清空 dev 库全部真实运行历史**，且末用例种子（`flow-1`/`running` 行）残留成「孤儿 running」。服务器地址沿用 `POSTGRES_URL` 只换库名：本机 :15432 与 CI 服务容器 :5432 均适用，dev 库从此零触碰（CI `ci.yml` 无需改动，服务容器用户具备建库权限）。

## 2026-08-27

- **多实例 CLI 协作引擎修复（真实复跑驱动）**：对「产品发现（并行）」（7 节点菱形，4 并行 claude 实例）做真实复跑暴露三个 mock 测不出的引擎缺陷并已修复——①**N 进 1 合并契约**：`mergeInputs` 拼接 `content`，下游 LLM/PlatformAgent 节点优先取 `content`（`text` 被浅合并覆盖只剩最后一条边；修复前汇总节点丢 N-1 份上游产出，e2e WF-09 钉住）；②**空产出守卫**：LLM/PlatformAgent 空正文抛错标 failed，不再假成功（WF-10/11）；③**Iteration/Loop 终态 span**：controller 体内执行完成后重发 `onNodeEnd`，`completedIterations`/`iterations` 落库、endedAt 为整轮真实耗时（OB-05/MA-06/07/16/ED-03/04 六例既有 e2e 失败全部转绿）。真实终验：汇总节点 209s（> 旧 180s 墙）正常完成、四份简报全到达、逐节点 tokens 完整。详见 `docs/workflow-engine.md` 执行模型速查。

## 2026-08-23

- **结果面板 v2**：节点产出按内容渲染——LLM/DirectReply 的 text/content 双重解包后**正文直出**（DirectReply 的字符串化 JSON 也会二次解包），JSON 降为「原始数据」二级折叠；折叠行内联**正文预览**（首行截断）；**tokens 徽章** ↑输入↓输出（CLI 兜底 client 此前丢 usage，现已从 result.usage 聚合返回，双命名 prompt_tokens/inputTokens 兼容）；运行中**已完成的节点自动展开**（用户手动收起则记住不强开）。进度分母 = 流程总节点数（initialFlowData），非已出现 span 数。
- **画布运行项目目录**：运行输入面板含**项目目录选择器**（`dagents.canvas.runDir` 记忆）。run body `directoryId` → gateway 解析 `directories.path` → `createDefaultLlmClient('claude', { cwd })` 闭包注入 → 所有 LLM/Agent/PlatformAgent 节点的 CLI 在选定项目目录执行（此前 CLI 一律在网关进程 cwd 跑——Agent 在错误的项目里干活）。chat 流式路径同样注入会话绑定目录的 cwd。HTTP provider 路径不受影响（无文件系统语义）。
- **画布异步运行**：`POST /workflows/:id/run?async=1` —— 先落 status='running' 的 runs 行、后台执行、**立即返回 runId**（同步等待会让 5-9 分钟的多 Agent 链撞上代理层 300s 超时，客户端误报失败）。画布统一走 `watchLoop` 轮询终态；任一 span failed 时**立即**置失败态并提示节点名（不等 runs 行落库）。结果面板：运行中显示「正在执行：节点X（n/m 完成）」呼吸行 + 节点开始时间 + 输入折叠。
- **画布运行输入 + 运行结果面板**：点「▶ 运行」先弹输入面板（输入作为 `{{$start.input}}` 传入，支持 `{{<节点id>.output}}` 引用；⌘⏎ 快捷运行）——不再空跑。顶栏「运行结果（n）」按钮打开逐节点面板：状态点（旋转/绿/红）+ 耗时 + 展开看产出 JSON（`latestSpans` 来自 node-spans 轮询，旁观模式同样可用）。
- **画布旁观任意运行**：画布页支持 `?run=<runId>` 自动旁观任意运行（chat @flow 触发的也行）；入口在 chat 详情右栏「执行记录」和 Flows 详情页的「画布查看」。chat 流式执行路径（`GET /chats/:id/stream`）与画布直跑共用 `span-writer.ts` 增量进度（按节点串行化防终态被并发 start 覆盖；`run_node_spans` 有 `(run_id,node_id)` 唯一索引 + 幂等 upsert），并在结束后补写 `runs` 行（chat 触发的运行从此进 flow 运行历史）。连线随进度点亮：完成段静态绿、活动段 dash 流动（`canvas-kit-page.tsx` 移植版，边状态现由 FlowEditor 从 nodeStates 单向派生）。node-spans 读端点附带 `runStatus/runDurationMs` 供旁观端判断终态。
- **agent-templates 已退役（方案 B）**：原「从模板创建」的 5 个静态模板翻译为人格库「快速开始」分区（`apps/gateway/quickstart-library/`，内置库根 rank 50，frontmatter `kind`/`model` 为建议运行时）。instantiate 默认采用人格建议（请求体可覆盖）；人格库确认步新增运行时/模型档位选择器。Agents 页只剩「新建 Agent」+「从人格库启用」两个互补入口。`routes/agent-templates.ts` 与 console 的 gallery/lib/BFF 已删除（flow-templates 是另一套，未动）。

## 2026-08-22

- **画布内运行 + 节点实时进度**：画布顶栏「▶ 运行」自带 `x-run-id` 请求头发起 POST（run 端点接受客户端 runId），同时 700ms 轮询 `GET /runs/:runId/node-spans`，把节点状态刷到节点徽章（running=旋转 / done=绿勾 / failed=红叉）。数据源是引擎新钩子：`DagExecutor.execute` 的 `onNodeStart/onNodeEnd` → gateway `run_node_spans` 增量 UPDATE-then-INSERT（事后批量落库跳过已写节点防重复）。引擎钩子测试在 `packages/workflow/src/__tests__/executor.test.ts`。
- **模板参数化（产品方案 G）**：节点文案里的 `{{变量名}}`（支持中文，与引擎变量语法共用）在「另存为模板」时扫描入 `flow_templates.params`；实例化确认框表单回填（`answers`），缺省回落 defaultValue/空串，未声明占位符保留原样交给引擎运行时解析。
- **统一 AI 生成管线（产品方案 A1/A2/A5）**：chat `@workflow` 与画布 GenerateFlowDialog 共用 gateway 单一服务 `routes/flow-generator.ts`（CLI 优先/HTTP 兜底，canvas 可指定 `providerId::model` 或 `agent::<id>` 引擎；别名归一 → `@dagents/workflow` 的 `validateFlowTopology` 拓扑校验 → 一轮修复循环 → **显式失败，静默兜底已删除**；每次生成写 `generator_attempts` 埋点）。console BFF 只做 vendor 形状适配（薄代理 `POST /api/v1/flow-generator/generate`）。画布保存走同一校验器做非阻断干跑警告。
- **执行可取消 + 超时（产品方案 B / 执行取消 spec；2026-08-27 修订 CLI 时长策略）**：HTTP LLM 调用超时 `LLM_HTTP_TIMEOUT_MS`（默认 120s，流式为空闲看门狗）；**CLI 执行不设墙钟上限**（Agent 自主长跑是常态，曾有 4 路并行 Agent 在 180s 墙被截断成「部分文本 + done」假成功）——inline 聊天 `INLINE_INACTIVITY_TIMEOUT_MS`、工作流节点 `WORKFLOW_CLI_INACTIVITY_TIMEOUT_MS`（均默认 300s 静默看门狗，逐行输出即重置）；看门狗触发/取消 → 非完成状态（timeout/aborted/cancelled）诚实抛错，usage 附着错误对象、失败节点 span 仍记 tokens；显式取消 `POST /api/v1/chats/:id/cancel` 与 `POST /api/v1/workflows/runs/:runId/cancel` → `execution-registry.ts` 内存注册表（单进程红线）→ AbortSignal 贯穿引擎/llmClient/adapters（SIGTERM→SIGKILL）→ `chat:cancelled` WS 帧 + `persistCancelled`；gateway boot 清扫悬空 running（chats/runs→failed）。console 停止按钮接真取消。**dispatch/daemon 远程任务取消当时未做**（spec §7 Deferred；2026-09-06 补齐）。适配器维护分级单源在 `packages/agent-adapters/src/tiers.ts`（core：claude/codex/qwen）。

## 2026-08-20

- **流程模板中心**：三层模板收拢 —— 内置（`gateway/src/flow-templates/builtin/*.json`，import 内联含 `with { type: 'json' }`，社区 PR 见其 README）/ 团队场景（agent-library）/ 我的模板（画布顶部操作条「另存为模板」→ `flow_templates` 表）。`POST /api/v1/flow-templates/:id/instantiate` 按 personaName 重绑（复用/自动启用），未命中降级 LLM 节点（模板零依赖可跑）；`builtin/<slug>` 含斜杠有专属路由形态。console：/flows「从模板创建」三 tab 画廊。详见 `docs/flow-templates.md`

## 2026-08-19

- **Agent 人格库**：registry-not-database 模式承载 agency-agents 人格库（默认根 `~/.agents/agent-library`，软链到 clone 即挂载；`DAGENTS_AGENT_LIBRARY_DIRS` + `POST/DELETE /api/v1/agent-library/roots`）。**库/目录分离：人格住文件系统，agents 表只装「已启用」的**（`POST /api/v1/agent-library/:division/:slug/instantiate`，默认 kind=claude + slim 三档编译 + 语言包络 + `library_meta` 溯源），`@workflow` 清单注入天然不爆（另有 80 条防御上限）。上游同步 = 挂载目录 `git pull` + `GET /drift` 三态 + `reimport`（覆盖 instructions、id 不变、工作流引用不失效）。console：/agents 页「从人格库启用」。团队场景模板见 2026-08-31 条目。中文人格衍生库在 `~/.agents/agent-library-zh`（不挂载；同名覆盖语义见其 README）。详见 `docs/agent-library.md`
- **执行态 e2e**：`apps/console/tests/e2e/` spec 11~15（57 用例：工作流执行契约（含 WF-09~11 合并/空产出回归钉）/ 多 Agent 协作 MA-01~18 / 聊天触发 SSE / 边界 / UI 旅程），地基是 **Mock LLM Provider**（`tests/e2e/fixtures/mock-llm-server/`，OpenAI 兼容 + `/__control/*` 控制面，端口 4010，playwright webServer 自动拉起）。`seedMockLlmProvider` 会临时切换 dev 库的 active provider —— **测试中途强杀可能残留 `e2e-mock-%` 行，导致真实 LLM 调用指向死 mock；清理：`DELETE FROM llm_providers WHERE name LIKE 'e2e-mock-%'`**。DAG 构造用 `tests/e2e/helpers/flow-builder.ts`（平铺 `data.<field>`）。专用测试库 `dagents_e2e` 已建（全栈隔离需 gateway 以 `POSTGRES_URL=…dagents_e2e` 启动，见 `tests/e2e/README.md`）；CI 在 `.github/workflows/e2e.yml`。详见 `docs/e2e-test-plan.md` §12 执行记录。

## 2026-08-18

- **CLI 第一性**：本地 CLI agent 是基线执行引擎，HTTP LLM Provider 只是可选加速 —— ①`@workflow` 生成默认走 CLI spawn（prompt 注入真实 agent 清单 + 技能清单，"claude a 做规划"可映射到真实 agentId 的 platformAgentAgentflow 节点），CLI 失败才降级 HTTP；②工作流执行的 llmClient 无 provider 时用 CLI 兜底（`createDefaultLlmClient`），LLM/Agent 节点零配置可跑。配置了 provider 则自动用 HTTP。

## 2026-08-16

- **中英双语 i18n**：自然键 i18n（`apps/console/src/i18n/`）——中文文案即 key，`en/` 词典分模块维护（common/agents/flows/daemons/settings/chat），缺译自动回退中文；`useI18n()` 无 Provider 也能用（默认 zh）。语言切换在设置页「通用 · 外观与语言」tab（2026-09-06 从侧栏底部移入；`dagents.locale` 持久化，明暗切换同页同 tab —— `ThemeSettingControl`/`LocaleSettingControl` 分段控件，旧侧栏 ThemeToggle/LocaleToggle 按钮已删）。新增界面文案直接写中文并用 `t('中文')` 包裹，英文词条加到对应 `en/*.ts`。
- **审计修复（摘要）**——全库审计后修复的主要问题（详见当次会话）：
  - **安全**：llm 代理 SSRF（绝对 URL 劫持 + 密钥外泄）已封堵；`/internal` 与 dispatch 非 daemon-protocol 路由纳入 `GATEWAY_API_KEY` 门禁；dispatch 任务生命周期路由校验认领 daemon 的 token；WS 升级在 key 模式下校验 token + Origin、非 `/ws` 升级请求显式拒绝；HTTP 节点加 scheme 白名单/15s 超时/32KB 截断；pi 适配器 resumeSessionId 约束到会话目录。
  - **引擎**：画布 `data.inputs` 配置归一化（此前画布 flow 全部按空配置跑）；锚点 handle 路由修复（普通数据节点的下游不再被静默跳过，画布 Condition 数字/Else 锚点映射 true/false）；DirectReply/CustomFunction 字段名对齐；workflow LLM client 改用 AES-GCM 解密（此前开加密必 401）；Iteration 100 项上限；HumanInput/ExecuteFlow 无注入时显式报错。
  - **适配器**：codex 重写为 `codex exec --json` + 真实事件流（旧版双幻觉）；openclaw 支持多行 JSON blob + 纯文本错误行判失败（实测 openclaw 失败时退出码是 0）；codebuddy 去掉自相矛盾的 `--input-format`；copilot 加自主 flag；gemini 模板移除（无适配器，建了也跑不了）。**注意：codex/codebuddy/copilot/qwen 本机未安装，修复基于官方文档格式，未经真实 CLI 回归。**
  - **前端**：daemon 删除死按钮接通代理；Daemons「日志」改为真实 task events；Settings 五个假数据 tab 标注「未接入」；onboarding 条件对齐 inline 架构；AgentSelector 快速创建 bug 修复；Flows 假筛选/假运行记录移除；cost/load 标注估算。
  - **基础设施**：`@dagents/db` 构建产物现在包含 entities/migrations（此前 dist 下 `runMigrations()` 静默 no-op）；audit 测试不再回退 CHECK 约束（dev 库已同步修复）；daemon 401/403 触发重注册（此前只听 404 永不触发）、注册失败 exit 1；空壳 e2e 包已删除。

[Unreleased]: https://github.com/dagents/dagents/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/dagents/dagents/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/dagents/dagents/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/dagents/dagents/releases/tag/v0.1.0
