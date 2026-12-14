# 智能体工厂（Agent Factory）

> 状态真相源：本文 + `apps/gateway/src/routes/agent-factory.ts`（后端）+
> `apps/console/src/components/agent-factory/`（前端：`agent-factory-view.tsx` 组合根 + `use-agent-factory.ts` hook +
> 四个面板 `factory-command` / `factory-roster` / `factory-pool` / `factory-plan`）+ `apps/console/src/lib/agent-factory-plan.ts`（纯逻辑）。
> 单测：`apps/gateway/src/__tests__/agent-factory.test.ts`；console `lib/__tests__/agent-factory-plan.test.ts`（28 例）+
> `components/agent-factory/__tests__/use-agent-factory.test.ts`；e2e `apps/console/tests/e2e/27-agent-factory.spec.ts`（UI 外壳）。
> 文件布局见文末。

## 解决什么问题

工作流模板（含模板中心的 9 条团队剧本）与「一句话生成」各有盲区：模板成员与步骤写死，
一句话生成不能圈定智能体 roster。用户想要的是**圈批智能体 → 自由组织成
专属协作工作流**：分工怎么排、哪里并行、要不要人工验收，由方案驱动，且能
**带反馈反复优化**，满意后才落成工作流。

## 用户闭环（/factory 页面，主导航「工厂」）

单屏高密度「指挥台」布局（零步进：任务/阵容/名单池/方案全部同屏，操作
直达——顶栏常驻「AI 点将」与「生成协作方案 · N 员」双按钮）：

1. **顶栏 · 任务与点将**：说清要做什么（空态给 3 个示例任务一键填入），
   三种点将方式任选——
   - **AI 点将**（`POST /agent-factory/suggest`）：LLM 从「人格库 ∪ 已启用
     agent」候选池（库启用行按 library_meta 去重）点一批干将（默认 4 员，
     2-8 可调），每员附一句点将理由；名单外键丢弃并如实上报，全部无效则 422。
   - **推荐阵容**：经典班子一键套用（产品发现组 / 落地页组 / 写作质检组，
     按库 id 解析，缺员如实提示「已略过」）。
   - **随便点将**：从全库随机补员 3 名（可反复点）。
2. **左栏 · 阵容与名单池**（粘性同屏）：已点班子紧凑行（点将理由随行 +
   移除）；名单池常开（搜索 + 部门下拉 + 人格库/已启用双源，密排行），
   点击即加人/移除；上限 12，未启用的库人格在 compose 时自动 slim 启用
   （幂等）。
3. **右栏 · 协作方案**（生成原地呈现，不打断上下文）：LLM 产出结构化方案——标题 / 协作策略总述 / 阶段表
   （每阶段绑定成员 + 职责 + 自包含任务指令，可标 `parallelGroup` 并行）/
   可选人工验收关 / 系统优化建议（点击即填入反馈框）；「按反馈优化方案」
   反复修订（round 递增），满意后「创建专属工作流」走标准
   `POST /api/v1/workflows` 直达画布（落点带首跑提示 `?created=1`，与模板库实例化同一语义）。

任务 + 圈选阵容持久化在 `localStorage dagents.factory.v1`（刷新/重开不丢
班子）；记忆里已不在库的成员在加载目录后自动剔除（防 compose
404）。

## 架构决策

- **plan-first，编译不靠 LLM 画图**：LLM 只产出方案 JSON（stages 引用
  roster 短键 `a1..aN`，不可编造名单外的键）；图结构由 `compilePlanToFlow`
  机械编译——Start → 阶段链（相邻同 `parallelGroup` 扇出汇合）→ 可选
  humanInput 验收关 → DirectReply，再过 `applyAutoLayout` +
  `validateFlowTopology` 兜底。LLM 不擅长的拓扑合法性由构造保证。
- **最后一个 agent 阶段标 `finalOutput`**：`compilePlanToFlow` 给末阶段 agent 节点打
  `finalOutput: true`——`run.output` / 产出清单拿到的是真实产出，而不是末端 DirectReply
  的固定完成文案（后台运行按 `output` 取交付物）。模板中心的 9 条团队剧本同样如此。
- **roster 幂等解析**：成员解析走单源 `apps/gateway/src/lib/persona-roster.ts`
  （`ensurePersonasEnabled`：库成员按 `library_meta` 稳定键复用已启用行 → 未启用则
  自动 slim 启用；模板实例化是同一机制），优化多轮不重复启用；混选已启用 agent
  按 agentId 去重。人格宿主 kind 由 `apps/gateway/src/lib/agent-kinds.ts` 的
  `personaHostKind` 决定（frontmatter 建议值受支持则采纳，否则 `claude`）——
  **受支持 kind 只有 `claude` / `openclaw`**（`SUPPORTED_AGENT_KINDS`），工厂上报的
  kind 即落库值。
- **引擎调用 + 修复循环走单源 `apps/gateway/src/lib/structured-llm.ts`**
  （`runStructuredLlm`，与工作流生成、AI 点将三处共用同一份）：CLI 优先 / HTTP 兜底
  （`defaultGenerateDeps.callEngine`）、`parseSelectedModel` 引擎选择、
  `extractJson` 提取、一轮修复、显式失败不静默降级。名单外 agentKey 与
  schema 违规都会进修复轮，修复耗尽 → 422。
- **compose 不落库**：优化循环不产生垃圾 flow；落库由控制台在用户满意后
  显式走标准 workflows 创建（与一句话生成同契约）。
- **超大并行组提示**：单并行组 ≥4 阶段多半是把依赖链误标成并行（实测
  修复前发生过），结构上判不了语义依赖——prompt 明令禁止 + 响应 warnings
  给用户复查信号。

## API

`POST /api/v1/agent-factory/compose`（console BFF `/api/agent-factory/compose`
薄代理，200s 超时）

```jsonc
// 请求
{
  "task": "…",
  "selections": [{ "libraryId": "product/trend-researcher" }, { "agentId": "<uuid>" }],
  "feedback": "…",            // 优化轮可选；给 feedback 必须带 previousPlan
  "previousPlan": { … },      // 上一轮响应的 plan 原样回传
  "selectedChatModel": "…"    // 可选，与 flow-generator 同语法
}
// 成功 data：{ plan, flowData, members, unusedAgents, warnings, engine, repairRounds }
// 失败：400 roster/参数 · 422 校验（含 validationErrors）· 502 引擎
```

`POST /api/v1/agent-factory/suggest`（AI 点将，BFF `/api/agent-factory/suggest`
薄代理，200s 超时）

```jsonc
// 请求
{ "task": "…", "count": 4, "selectedChatModel": "…" }  // count 2-8 默认 4
// 成功 data：{ picks: [{ selection, name, emoji, reason }], droppedKeys, engine, repairRounds }
// 候选池 = 库条目 ∪ 非库自定义 agent（同名/库启用行去重，短键 L*/E* 防幻觉）
```

## 与相邻路径的分工

> 2026-11-29 更新：协作入口收敛为三条——模板中心 / 工厂 / 画布。团队剧本不再是独立路由
> （`agent-library-teams` 已删除），改为模板中心的内置模板（`category: team`，见 `flow-templates.md`）。

| 路径 | roster | 步骤设计 | 适合 |
|---|---|---|---|
| 模板中心（通用内置 10 条 + 团队剧本 9 条，`category: team`） | 写死 | 写死 | 开箱即用的成熟剧本 |
| 一句话生成（画布「一句话生成」，`flow-generator.ts`） | 不可圈定 | LLM 自由画图 | 快速起稿任意流程 |
| **智能体工厂（本路径）** | **用户圈批** | **LLM 方案 + 确定性编译 + 反馈优化** | 专属协作流水线 |

## 文件布局（2026-11-29）

```
apps/gateway/src/
  routes/agent-factory.ts         # POST /compose（含 compilePlanToFlow）· POST /suggest；依赖经 FactoryDeps 注入，供单测替换
  lib/structured-llm.ts           # runStructuredLlm：结构化 LLM 调用 + 修复循环（单源，flow-generator 共用）
  lib/persona-roster.ts           # ensurePersonasEnabled：成员复用 / 自动 slim 启用（单源，模板实例化共用）
  lib/agent-kinds.ts              # SUPPORTED_AGENT_KINDS = claude | openclaw · personaHostKind
apps/console/src/
  components/agent-factory/
    agent-factory-view.tsx        # 组合根：三块怎么摆（顶栏 / 左栏 阵容+名单池 / 右栏 方案）
    use-agent-factory.ts          # 状态 + 动作（hook）：任务、阵容、名单池数据、协作方案
    factory-command.tsx           # 顶栏：任务 + AI 点将 + 生成方案（纯渲染）
    factory-roster.tsx            # 左栏上半：已点阵容（纯渲染）
    factory-pool.tsx              # 左栏下半：名单池（纯渲染；筛选是面板私有 UI 态）
    factory-plan.tsx              # 右栏：协作方案 + 反馈修订 + 落库（纯渲染）
    agent-factory.css             # 样式随组件走
  lib/agent-factory-plan.ts       # 纯逻辑：去重 / 封顶 / 随机取样 / 推荐阵容解析 / 记忆校验与序列化
  lib/agent-factory.ts            # API client（compose / suggest，经 BFF 薄代理，200s 超时）
```

分工纪律：纯规则只住在 `lib/agent-factory-plan.ts`，网络只住在 `lib/agent-factory.ts`，
面板文件纯渲染——状态与动作全部由 `useAgentFactory` 注入。
