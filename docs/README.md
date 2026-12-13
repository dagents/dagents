# 文档索引

> 文档地图：新来的读者从这里找到一切。维护规则见文末。

## 根目录指南

| 文档 | 读者 | 内容 |
|---|---|---|
| [`README.md`](../README.md) | 所有人 | 项目简介、安全须知（对外暴露必读）、架构、快速启动 |
| [`AGENTS.md`](../AGENTS.md) | AI agent / 开发者 | 一键重启脚本、常用命令、端口表、架构总览、已知问题、配置 |
| [`CHANGELOG.md`](../CHANGELOG.md) | 所有人 | 发布日志（Keep a Changelog）+ 开发流水账（带日期的功能/修复记录，时间倒序） |
| [`CLAUDE.md`](../CLAUDE.md) | Claude Code | 薄指针：跳转 AGENTS.md（操作）/ ARCHITECTURE.md（架构）/ docs/README.md（地图） |

## 主题文档（docs/ 顶层，随代码同步维护）

| 文档 | 内容 |
|---|---|
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | **架构总览（现状真相源）**：分层/执行链路全景/权限模型/数据模型/console 模块地图/测试体系 |
| [`background-workflows.md`](background-workflows.md) | **后台工作流（真相源）**：定时调度（`flow_schedules`）/ 入站 Webhook（`flow_webhooks`）/ 运行中心 `/runs` 与侧栏角标 / WS 通配订阅 / 调度器环境变量 |
| [`case-profit.md`](case-profit.md) | **案例盈利 · 进化函数**：自选案例（按周交付的实证稿件）、三个可测量的量（单位成品成本 / 成品率 / 值守时间）、基线与逐轮记录 |
| [`agent-dev-guide.md`](agent-dev-guide.md) | **Agent 开发手册（cookbook）**：开发红线 + 常见任务（加文案/加页面/改引擎/加 CLI 适配器/技能人格库/运行执行）|
| [`workflow-engine.md`](workflow-engine.md) | 工作流引擎：执行模型（并行波次/条件路由/循环）、流式、人机协同（持久挂起）、子流程、Langfuse、已知限制 |
| [`canvas-replacement-architecture.md`](canvas-replacement-architecture.md) | 自研画布（Canvas Kit）替换 vendor/agentflow 的决策与实施记录（2026-09-05）+ 结果面板「轨迹」视图（2026-10-01） |
| [`context-management-research.md`](context-management-research.md) | 上下文管理调研：五层心智模型 + deepseek-harness/everything-claude-code/AgentSpace/openworker 方案对比 + dagents 落地记录（聊天历史层已于 2026-11-29 移除） |
| [`skills-registry.md`](skills-registry.md) | 技能运行时注册表：发现根/rank、API、Agent 挂载、system prompt 注入 |
| [`agent-library.md`](agent-library.md) | Agent 人格库（2026-08-19）：registry-not-database 挂载 agency-agents 类人格库、启用/drift 同步、中文衍生目录（团队场景 2026-11 并入模板中心） |
| [`agent-plaza.md`](agent-plaza.md) | Agent 广场（2026-10-01）：`/agents?tab=plaza` 一等页面、in-repo 内置精选库（rank 900 内容兜底）、curation 策略、测试守卫 |
| [`flow-templates.md`](flow-templates.md) | 流程模板中心（2026-08-20）：内置 19 个（10 通用 + 9 团队剧本）/ 我的模板、画布「另存为模板」、personaName 重绑与 LLM 降级 |
| [`agent-factory.md`](agent-factory.md) | 智能体工厂（2026-11-08）：/factory 圈批智能体 → LLM 协作方案 → 确定性编译 FlowData → 反馈优化 → 一键落库直达画布 |
| [`test-cases.md`](test-cases.md) | 测试用例目录 v2.0（331 条，2026-08-11）+ 执行态增量索引（2026-11-29 注：聊天 / Daemon 相关用例的对象已移除）；历史测试报告在 `archive/testing/` |
| [`e2e-test-plan.md`](e2e-test-plan.md) | 执行态 e2e 测试计划：Mock LLM 地基、Tier A-D 分层、spec 11~17 执行记录（2026-11-29 注：聊天触发层与 daemon spec 已删除；现行清单见 `apps/console/tests/e2e/README.md`） |
| [`product-review.md`](product-review.md) | 产品推敲（2026-08-22 快照）：定位、四个核心张力、旅程漏洞、竞品坐标、优先级总览 |
| [`product-plan.md`](product-plan.md) | 产品方案（活文档）：工作流生成质量闭环 / 可中断执行 / 成本实测 / 模板参数化等 7 个方案的设计与验收标准（部分产物已随后续重构移除，见文首注） |
| [`product-architecture.md`](product-architecture.md) | 产品方案架构分析（活文档）：AD-1~AD-6 架构决策、逐方案受力点、BFF 边界规则、里程碑修订 |
| `prd-*.md`（4 篇） | 产品需求与评审记录：[工作流主场 IA](prd-workflow-first.md) · [深度试用整改](prd-deep-review-remediation.md) · [运行终端视图](prd-run-terminal.md) · [可操作终端](prd-operable-terminal.md)——各篇文首有 2026-11-29 更新注 |
| [`design-run-checkpoint-resume.md`](design-run-checkpoint-resume.md) | 设计：执行状态检查点与断点续跑（2026-09-18 已实施）——失败节点续跑/迭代项级游标/HumanInput 挂起持久化（checkpoint 串行链/resume·answer 端点/e2e RM-01~03 零重跑证明） |
| [`design-pixel-polish-plan.md`](design-pixel-polish-plan.md) | Console 像素级设计优化任务清单（2026-09-04/05，59/60 完成）——含聊天 / Daemons 页条目，对应页面已于 2026-11-29 移除 |
| [`desktop-architecture.md`](desktop-architecture.md) | 桌面客户端选型与架构（2026-10-06 设计定稿）：Electron 路线论证（win32 真机实测含真实 NSIS 打包）、供应链机制（electron 44.x 无 install script）、进程编排器状态机、三平台打包与 CI 兑现 |
| [`desktop-ux-spec.md`](desktop-ux-spec.md) | 桌面客户端体验规格（2026-10-07）：启动态页 / 首启 onboarding / 兼容体验矩阵 / 验收判据（聊天 / 终端相关项已于 2026-11-29 标注移除） |
| [`desktop-compat-matrix.md`](desktop-compat-matrix.md) | Electron 兼容矩阵（M7 v1 → U2 v2，2026-10-07）：页面 × 功能 × 结论 × 真机证据全表（20 项；终端行已标移除） |
| [`zcode-borrow/`](zcode-borrow/requirements.md) | 可恢复执行与权限闭环批次（2026-10-07/08）：需求（R1–R10）/ 设计（恢复、权限、裁决…）/ 终验收报告 / 环境变量报告 |

## 流程文档（docs/superpowers/）

- [`superpowers/specs/`](superpowers/specs/) — 活跃 spec。**架构现状真相源是 [`ARCHITECTURE.md`](ARCHITECTURE.md)**（2026-09-12 起）；这些 spec 是各专题的决策快照，`2026-07-25-system-architecture-redesign.md` 顶部「实现状态总览」表反映历史进度。
- [`superpowers/plans/`](superpowers/plans/) — 活跃 plan（TDD 任务清单）。

新功能走 brainstorm → spec → plan → issue → execute 四阶段流水线，见 `.claude/skills/dagents-patterns/`。

## 归档（docs/archive/，只读快照）

| 目录 | 内容 |
|---|---|
| `architecture/` | v0.1–v0.3 架构文档 + Gate-2 决策记录 |
| `design/` | 9 屏控制台原型 + Chat-First 原型 |
| `design-audit/` | v0.3 设计保真审计 |
| `plans/` | 已完成的 plans |
| `specs/` | 历史 specs |
| `verification/` | Gate-1/2、M0/M1/M2/M6.7 验证证据 |
| `testing/` | 历史测试报告（按日期归档） |
| `removed-2026-11/` | 2026-11 简化重构移除的功能文档（文首带归档横幅）：[浏览器终端架构](archive/removed-2026-11/terminal-architecture.md) · [终端双锚点设计](archive/removed-2026-11/design-terminal-anchors.md) |

## 其他

- [`infra/README.md`](../infra/README.md) — 本地基础设施（Postgres :15432 + Langfuse :3001，v2 pin 原因）
- [`opensource-release-checklist.md`](opensource-release-checklist.md) — 开源发布操作手册（org 迁移 / 占位符替换 / 首个 Release / 发布渠道）
- [`launch/`](launch/README.md) — Launch Kit 发布材料包（2026-09-04）：HN / Reddit / 中文渠道帖子、发布清单、指标看板
- `.claude/skills/dagents-patterns/` — 提交与文档约定（conventional commits 中文描述、spec/plan 命名）

仓库根目录的开源治理文件：`LICENSE`（Apache-2.0）· `CONTRIBUTING.md`（[中文版](../CONTRIBUTING.zh-CN.md)）· `CODE_OF_CONDUCT.md` · `SECURITY.md` · `CHANGELOG.md`。

## 维护规则

1. **历史 spec/plan/报告不修改内容**——它们是当时决策的快照；当前状态以架构真相源顶部状态表为准。
2. **命名**：`YYYY-MM-DD-<topic>-<kind>.md`（kind = design / analysis / implementation / compat / readiness）。
3. **测试报告按日期归档**到 `archive/testing/`，`test-cases.md` 作为活文档随用例增改更新。
4. 主题文档（workflow-engine / skills-registry）与代码同 PR 更新，不滞后。
