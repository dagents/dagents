# Agent 开发手册（cookbook）

> 面向 AI agent / 新成员的"常见任务怎么做"。按任务组织，每条给文件位置 + 惯例 + 红线。
> 全景架构见 [`ARCHITECTURE.md`](ARCHITECTURE.md)；命令与端口见 [`AGENTS.md`](../AGENTS.md)。

---

## 0. 开发红线（先读）

1. **dev server 运行期间勿跑 `pnpm build` / 全仓 `pnpm test`**——会覆盖 `.next` 或重建 packages/dist，导致 dev 全站 500 / gateway tsx watch 重启杀掉进行中的 run。误跑后用 `bash restart-gateway.sh` 恢复。
2. **服务无响应先跑一键重启**：`bash restart-gateway.sh`（杀进程链 + 清缓存 + 健康检查 + 日志到 /tmp）。
3. **gateway 集成测试自动用 `dagents_gw_test` 库**（globalSetup `src/test-support/gw-test-db.ts` 建库 + 迁移 + 注入 `POSTGRES_URL`），不碰 dev 库；新增会全表 DELETE 的测试时先确认它走这条供给链、没有直连 dev 库（原先 `chat-execute.test.ts` 的全表备份/恢复先例已随聊天面删除，仓内暂无同类用例）。
4. **改动未提交时说清楚**——多 agent 并行开发是常态，提交前 `git status` 核对只含自己的改动；大文件（备份/tar）绝不入库（.gitignore 已含 backups/）。
5. **测试 flow 数据会变**——别硬编码 flow id/名字到测试；用 API 动态查找或自己创建。

## 1. 加一条界面文案（i18n）

1. 组件里直接写中文并用 `t('中文')` 包裹（`import { useI18n } from '@/i18n'`，组件体首行 `const { t } = useI18n()`）。
2. 英文词条加到 `apps/console/src/i18n/en/` 对应模块（`common` / `agents` / `flows` / `settings` / `agent-factory`；文件名沿用的 `chat.ts` 现收录画布运行 / 运行终端 / 命令面板与跨模块共用词条；`daemons.ts` 已随 Daemon 移除）。
3. 插值用 `t('{n} 个', { n })`；属性字符串改 `aria-label={t('…')}`。
4. 模块级常量表里的中文值：值保留中文作 key，渲染处 `t(map[x])`。
5. 测试断言中文不受影响（zh 默认下 `t()` 返回原文）。

## 2. 加一个页面

1. `apps/console/src/app/<route>/page.tsx`：服务端组件拉数据 → 渲染 client 组件；数据经 BFF `/api/*`（gateway URL 只在服务端，参考 `lib/config.ts` 的 `gatewayUrl()`）。
2. BFF 路由：`app/api/<resource>/route.ts`，用 `lib/workflow-proxy.ts` / `lib/proxy-headers.ts` 的公共助手。
3. 导航：`components/nav.ts`（sidebar 条目 + breadcrumb）；i18n 词条同步 `en/common.ts`。
4. 大客户端组件（画布类）必须 `next/dynamic` + `ssr:false`（经 loader 组件），避免顶层 `document` 访问炸 SSR。

## 3. 改工作流引擎 / 加节点类型

1. 节点实现：`packages/workflow/src/nodes/<type>/`；画布元数据（label/inputs/outputs/颜色）在 `nodes/node-registry-canvas.ts` 的 `CANVAS_NODES`。
2. 引擎钩子：`DagExecutor.execute` 的 `onNodeStart/onNodeEnd`（span-writer 消费，画布进度数据源）——不要在钩子里做长阻塞操作（fire-and-forget 惯例）。
3. 测试：`packages/workflow/src/__tests__/executor.test.ts`（纯引擎，无 DB）。
4. 改完 `pnpm --filter @dagents/workflow build`（gateway 消费 dist；dev 模式 tsx watch 会自动重启——注意会杀进行中的 run）。

## 4. 加/改一个 CLI 适配器

> 2026-11-29：适配器收敛为 `claude` / `openclaw` 两个（其余 15 个未真机验证的适配器、`tiers.ts` 分级与 `inline-executor` 已删除）。

1. 实现：`packages/agent-adapters/src/<cli>.ts`，导出 `build<Cli>Args` + backend（事件流解析成 contracts 的 `AgentEvent`；共享的流式 spawn / 取消栈在 `stream-backend.ts`）。
2. **非交互权限**：必须带自动授权标志（claude=`--permission-mode bypassPermissions`，可用 `DAGENTS_CLAUDE_PERMISSION_MODE` 覆盖；openclaw=`agent --local`），否则写类工具全被拒、模型绕路后报"没权限"。提供 env 覆盖开关。
3. 注册链（按序改）：`AgentType`（`packages/contracts/src/agent.ts`）→ `FACTORIES`（`packages/agent-adapters/src/factory.ts`，`Record<AgentType, …>` 的 exhaustiveness 检查会拦漏注册）→ 网关白名单 `SUPPORTED_AGENT_KINDS`（`apps/gateway/src/lib/agent-kinds.ts`）→ console 目录 `AGENT_KIND_MAP`（`apps/console/src/lib/agents-catalog.ts`）→ CLI 运行时探测（`apps/gateway/src/routes/cli-runtimes.ts`）。
4. 只收有真机回归覆盖的适配器：新适配器先过 `scripts/real-cli-smoke.sh [kind]`（nightly `.github/workflows/real-cli.yml`），未真机验证的不合入。

## 5. 技能 / 人格库

- 均为 registry-not-database：文件系统是真相源，不落库、正文不缓存（60s TTL 目录 + 强制 refresh）。
- 技能：`~/.agents/skills`（`DAGENTS_SKILL_DIRS` 追加）；扫描在 `apps/gateway/src/skills-registry.ts`。
- 人格：`~/.agents/agent-library`（`DAGENTS_AGENT_LIBRARY_DIRS`）；扫描 `agent-library-registry.ts`；启用 = instantiate（`agent-library-instantiate.ts`，frontmatter `kind`/`model` 为建议运行时——kind 只接受 `claude` / `openclaw`，白名单 `apps/gateway/src/lib/agent-kinds.ts`）。
- 内置库根（in-repo，各带 `divisions.json`）：`apps/gateway/quickstart-library/`（rank 50，快速开始档位）与 `apps/gateway/builtin-library/`（rank 900，Agent 广场的内容兜底）。

## 6. 运行 / 执行相关

> 2026-11-29：原「聊天 / 执行相关」的 `use-chat-execution.ts`、`workflow-run-card.tsx` 与「回复来自工作流」判别已随聊天面删除。

- 起跑入口只有一个：`POST /api/v1/workflows/:id/run?async=1`（画布、列表运行对话框、续跑·应答、试运行、定时、Webhook 都经它，没有旁路）；触发源细节见 `docs/background-workflows.md`。
- 画布页装配（运行输入 / 进度 / 结果面板 / 挂起应答）：`components/canvas/canvas-kit-page.tsx`；直播帧解析 `lib/use-run-live.ts` + `lib/run-live-protocol.ts`；轮询与直播喂给同一套投影 `lib/run-trace-model.ts`。
- 拒绝黄警：新增拒绝话术进 `lib/refusal-detect.ts`（保守优先，配单测）。

## 7. 提交与验证惯例

```bash
pnpm --filter @dagents/console typecheck   # 0 error 是底线
cd apps/console && npx vitest run          # 包级全量（避免全仓 turbo 触发 build）
bash restart-gateway.sh                    # 改了 gateway/engine 后重启验证
```
- 真机验证：Playwright 临时脚本（`node /tmp/xx.mjs`，从 `node_modules/.pnpm/playwright@1.61.1/...` 直接 import）+ 截图取证。
- 提交信息：中文、说清"为什么"，多行 body 列验证证据；按主题分笔提交（feat/fix/refactor/chore）。
