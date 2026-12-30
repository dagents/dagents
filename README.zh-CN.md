<div align="center">

# Dagents 平台

**把本地 CLI coding agent 编排成并行团队 —— 跑在你自己的机器上，对接你自己的 LLM Provider。**

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A522-339933)

Dagents 协调你的本地 CLI agent（`claude`、`openclaw`）：可视化 DAG 画布编排并行工作流、逐节点流式旁观执行过程、一句话说出需求直接跑出结果，以及后台工作流 —— 定时调度、入站 Webhook 与运行中心。**起步不需要 API Key —— 本地 CLI 就是执行引擎，数据不离开你的机器。**

[English](./README.md) · [简体中文](./README.zh-CN.md)

<img src="docs/assets/canvas-demo.gif" alt="Dagents 画布 —— 三个分析节点并行运行，流式汇入汇总节点" width="860">

*一个 5 节点产品发现流程：三路分析并行扇出、逐节点流式输出（运行面板 live tail），汇成一份结论。真实本地 `claude` CLI 运行 —— 约 2 分钟压缩为 25 秒。*

<img src="docs/assets/flows-home-zh.png" alt="Dagents —— Flows 工作台" width="860">

</div>

---

## 下载桌面版

Dagents 也有桌面版（Electron）：由它来启动并看管 gateway、console 与本地 Postgres，双击即用。从 0.3.0 起，安装包挂在每个 [GitHub Release](https://github.com/dagents/dagents/releases/latest) 的附件里：

| 平台 | 文件 |
|---|---|
| Windows | `dagents-<版本>-setup.exe` |
| macOS（Apple Silicon） | `dagents-<版本>-arm64.dmg` |
| macOS（Intel） | `dagents-<版本>-x64.dmg` |
| Linux | `dagents-<版本>-x86_64.AppImage` |

**安装包不签名**（没有证书），首次启动需要点一下：

| 平台 | 首次启动会看到 | 怎么做 |
|---|---|---|
| Windows | SmartScreen「Windows 已保护你的电脑」 | 「更多信息」→「仍要运行」 |
| macOS | Gatekeeper「无法打开，因为无法验证开发者」 | 右键 App →「打开」，或 `xattr -dr com.apple.quarantine /Applications/dagents.app` |
| Linux | 无（AppImage 需要 `chmod +x`） | — |

一个前提：桌面版**不带** agent CLI。Agent（CLI）节点需要电脑上已安装并登录 `claude`（或 `openclaw`）；LLM 节点配好设置里的 Provider 就能跑。想从源码跑或用 Docker？见[跑起来](#跑起来)。

## 为什么是 Dagents

多数 agent 平台想自己做后端，Dagents 相反：**本地 CLI agent 就是基线执行引擎**，其他一切都是可选加速。

- **CLI 第一性** —— 工作流默认 spawn 本地 CLI agent（`claude` 与 `openclaw`，仅有的两个有真机回归覆盖的适配器）；HTTP LLM Provider 是可选快路径而非依赖。没配 provider？照样跑。
- **Workflow-First 工作台** —— 首页 `/` 就是 Flows 工作台：流程卡片 + 运行历史 + 一键带输入运行；画布在 `/workflows/[id]/canvas` —— 10 节点 DAG 引擎：并行波次、条件路由、循环、人机协同（React Flow）。
- **执行过程看得见** —— 节点徽章实时刷新（旋转 → 绿勾/红叉）、连线随进度点亮、运行面板逐节点流式输出正文；每次运行都有旁观直链（`canvas?run=<id>`），随时回看。
- **后台工作流** —— 给任意流程配 cron 定时或入站 Webhook；无人值守的起跑与手动运行走同一道门（权限预检 / 拓扑预检 / 并发闸）。`/runs` 运行中心跨流程列出每次运行并实时刷新，侧栏显示运行中的数量。
- **三种方式组建智能体团队** —— 挑一条现成模板（11 个通用 + 9 个团队剧本）、让智能体工厂为你圈选的智能体设计协作方案，或者自己画。**一句话生成**更进一步 —— 说出你要什么，它生成流程、直接跑一次，把你带到结果页（想先审流程，可以只生成不跑）。
- **Agent 人格库** —— 文件系统挂载任意 [agency-agents](https://github.com/msitarzewski/agency-agents) 类人格库（270+ 专家人格），按需启用、drift 三态同步上游；库里只装「已启用」的，天然不爆。
- **流程模板中心** —— 内置模板（通用 + 团队）与画布「另存为模板」；实例化按 personaName 重绑人格，缺的自动降级 LLM 节点，模板永远可跑。
- **本地优先、隐私为王** —— Postgres 在本机，无遥测、无账号、不回传。LLM API Key 落库加密（AES-256-GCM）。
- **中英双语界面** —— 设置页一键切换。

<img src="docs/assets/canvas-run-done.png" alt="一次完成的运行 —— 逐节点结果面板（耗时 + 产出）" width="860">

## 为什么不是 X

- **对比云端编排平台（Dify / n8n / LangFlow / Flowise）** —— 起步不需要 API Key，流程/模板/人格库都在本机，执行引擎就是你自己的本地 CLI。
- **对比单一 CLI 的原生多 Agent 模式** —— 在一处编排异构 CLI，提供 CLI 原生给不了的原语（并行波次、条件路由、人机协同），工作流是可沉淀、可分享的资产而非会话状态。
- **对比单 CLI 的 GUI 壳** —— 不锁任何厂商；画布与模板库是可沉淀、可版本化的资产。

## 架构

```
console (Next.js :3000) → gateway (Hono :8080) → @dagents/workflow 引擎 → 本地 CLI agent
                              ↑ 定时调度 · Webhook（后台触发源，同一道运行门）
```

| 组成 | 位置 | 说明 |
|---|---|---|
| Console | `apps/console` | Next.js App Router，所有后端调用经 gateway |
| Gateway | `apps/gateway` | Hono：工作流 CRUD 与执行、定时调度、Webhook、LLM Provider CRUD + 动态代理；可选 `GATEWAY_API_KEY` bearer 门 |
| 工作流引擎 | `packages/workflow` | 10 节点、DB-free DAG 执行器、变量解析、拓扑校验器 |
| CLI 适配器 | `packages/agent-adapters` | `claude` 与 `openclaw` —— 仅有的两个有真机回归覆盖的适配器（`scripts/real-cli-smoke.sh`） |
| 画布 | `apps/console/src/components/flow-canvas` | 自研 Canvas Kit（`@xyflow/react`），不再 vendored 第三方编辑器 |

依赖方向无环：`contracts ← {agent-adapters, db} ← gateway`；`workflow ← gateway`；`apps/desktop` 不依赖任何 workspace 包。

## 跑起来

### Docker 全栈

```bash
git clone https://github.com/dagents/dagents.git
cd dagents
docker compose pull dagents   # 可选：拉预构建多架构镜像，免去本地构建
docker compose up             # Postgres + gateway + console
```

打开 http://localhost:3000 —— 迁移在启动时自动执行；所有端口只绑定
`127.0.0.1`。（compose 中 `image: ghcr.io/dagents/dagents:latest` 与 `build: .`
并存；不先 pull 的话 `up` 会本地构建，首次需要几分钟。）

**镜像里不带任何 agent CLI —— LLM / Agent 节点要跑起来，二选一：**

| | Provider 模式（默认） | CLI 模式（可选） |
|---|---|---|
| 节点怎么跑 | 你在控制台里添加的 HTTP 模型服务 | 容器内真实的 `claude` / `openclaw` 进程 |
| 需要什么 | 什么都不用装 —— 在「设置 → LLM Provider」里加一个 | 启动时能联网、在容器里登录一次 CLI、把项目目录挂进去 |

**Provider 模式**是容器化部署的推荐方式：在控制台里添加一个 LLM Provider
（地址 + API Key），所有节点类型都能跑。网关会告诉控制台「我在容器里」
（`deployment: docker`），所以首启提示与「CLI 运行时」页说的是「容器里没有
CLI 是正常的」，而不是「什么都没装」。

**CLI 模式**在容器里跑真正的 CLI agent。在 `docker-compose.yml` 的 `dagents`
服务上：

1. 设 `DAGENTS_CLI_INSTALL: claude`（或 `openclaw`，或两个都写、逗号分隔）。
   启动时入口脚本发现二进制不在就从 npm 装（最多等 5 分钟；网络慢就调大
   `DAGENTS_CLI_INSTALL_TIMEOUT`，或用 `npm_config_registry` 指到镜像源）。
   装失败只记日志、照常启动——CLI 节点会在运行时失败，Provider 模式不受影响。
2. 保留 `claude-home:/root/.claude` 挂载，重建容器后登录态还在。
3. 把项目目录挂到容器里看得见的位置（示例把 `~/Projects` 挂到 `/projects`），
   然后在「设置 → 项目目录」里登记**容器内**的路径（`/projects/foo`）。容器里
   打不开系统文件夹选择框，所以「添加目录」在这里改为直接填路径。
4. 在容器里登录一次：`docker compose exec dagents claude`，再在电脑上的浏览器
   里完成授权；或者直接给 `ANTHROPIC_API_KEY`。

CLI 模式有两点要知道：

- **电脑上的登录态带不进来。** macOS 上 CLI 的凭据存在钥匙串里，不在
  `~/.claude` 目录下——挂载它带来的是设置、agent 与记忆，不包括登录。
- **容器以 root 运行**，而 Claude Code 拒绝「root + 跳过权限确认」，除非设了
  `IS_SANDBOX=1`（它给容器留的口子）——compose 文件里把它列在 CLI 模式下
  就是这个原因。

### 开发模式

```bash
pnpm install                       # .npmrc 设 ignore-scripts=true；没有依赖需要构建脚本
cd infra && docker compose up -d   # Postgres :15432 + Langfuse :3001
pnpm --filter @dagents/db migration:run
pnpm --filter @dagents/gateway dev          # :8080
pnpm --filter @dagents/console dev          # :3000
```

前置：Node ≥ 22、pnpm 10（`corepack enable`）、Docker。PATH 上有 `claude`
CLI 时，整个工作台零配置即可用 —— 这就是 CLI 第一性的含义。

| 服务 | 端口 | 说明 |
|---|---|---|
| Gateway | 8080 | 默认绑定 `127.0.0.1` |
| Console | 3000 | |
| Postgres | host **15432** → 5432 | 重映射避免端口冲突 |
| Langfuse | 3001 | 可选观测 profile |

## ⚠️ 安全须知 —— 对外暴露前必读

默认一切只监听本机。若计划把 gateway 挂到反代或网络上，先配好认证：

| 变量 | 用途 | 生成方式 |
|---|---|---|
| `GATEWAY_API_KEY` | API 路由鉴权——**至少 16 个字符** | `openssl rand -hex 32` |
| `ENCRYPTION_KEY` | LLM API Key 与站外通知密钥的加密（AES-256-GCM） | `openssl rand -hex 32` |
| `GATEWAY_ALLOWED_ORIGINS` | 允许调用网关的浏览器来源 / 主机，逗号分隔（见下） | `https://dagents.example.com` |

**`GATEWAY_API_KEY` 不足 16 个字符时，网关拒绝启动。** 鉴权只对 16 字符以上的 key
生效，所以以前一个短 key 的含义是「以为配置了、门却开着」，而且哪里都不吭声。现在进程
直接退出，并告诉你换一个够长的 key、或者本机模式就把它删掉。只有网关确实只在本机可达
时，才应该不设这个变量。

不设 `ENCRYPTION_KEY` 时，LLM API Key 以 Base64 存储（可逆、不安全），
gateway 会打印警告；控制台的**设置 → LLM Provider 管理**页（「密钥」组）在你贴 key 的表单旁边也会提示同一句话。
之后再配 `ENCRYPTION_KEY` 只加密此后新建 / 更新的 Provider——想让存量也加密，重新保存一次。
配置了 API Key 时 Webhook 入口（`/api/v1/hooks/<token>`）
仍然可达 —— token 本身就是凭证；停用或删除钩子即吊销。

**浏览器来源防线（跨站与 DNS rebinding）。** 网关拒绝 `Origin` 与请求自己的 host 不一致的
请求；另外**单独**拒绝 `Host` 既不是环回（`127.0.0.1` / `localhost` / `::1`）、也不在
`GATEWAY_ALLOWED_ORIGINS` 里的请求（403 `host rejected`）。Host 这条挡的是 DNS
rebinding——攻击者的页面把自己的域名解析到 `127.0.0.1`，此时 Origin 与 Host 是一致的。两点
需要知道：

- 走反向代理、代理转发了公网 `Host` 时，要把那个 host 写进 `GATEWAY_ALLOWED_ORIGINS`，
  否则所有请求都会被拒。
- 缺省放行**环回地址任意端口**的来源，控制台（`:3000`）调网关（`:8080`）零配置就靠它。
  这也意味着本机任何进程（或它托管的页面）都能调网关。要严格就设
  `GATEWAY_STRICT_ORIGIN=1` 只认精确来源；只要网关不是严格的单用户本机工具，就配上
  `GATEWAY_API_KEY`。
- 网关绑在非环回地址时（`GATEWAY_HOST=0.0.0.0`，Docker 镜像就是这么设的），私网 IP
  （`192.168.x.x`、`10.x.x.x`、`172.16–31.x.x`、`fe80::/10`、`fc00::/7`）也当合法 Host，
  局域网设备零配置可用；**主机名**——`mybox.local`、反向代理的公网域名——仍要写进
  `GATEWAY_ALLOWED_ORIGINS`，否则网关回 403 `host rejected`。

## 已知限制（诚实清单）

我们宁可先说清楚：

- **JS 节点非沙箱** —— `CustomFunction` / 工具 / 循环条件走 `new Function`。flow 的信任对象是机器所有者；不要把 flow 编排开放给不受信任的用户。
- **CLI agent 不设墙钟上限，只有静默看门狗** —— Agent 自主长跑是常态（曾以 180s 硬墙把 4 路并行真实运行截成假成功，已移除）；`WORKFLOW_CLI_INACTIVITY_TIMEOUT_MS`（默认 5 分钟，逐行输出重置）静默超时才判失败，usage 随错误如实记录。
- **普通 `LLM` 节点是单次调用** —— 需要工具循环请用 `PlatformAgent` 节点。
- **人工输入的挂起态在数据库里**（checkpoint 轨，应答窗默认 24 小时）—— gateway 重启后仍可续跑；超时的挂起自愈收敛为 `failed`。
- 只支持 `claude` 与 `openclaw` 两个适配器；库里其它 kind 的智能体显示为「不支持的类型」，且不能再创建。
- **调度器是单网关的** —— 进程内 ticker 靠原子认领不会重复起跑，但没有 leader 选举；一个数据库只跑一个调度器。停机期间错过的触发跳过、不补跑。

完整取舍清单与升级路径：`docs/workflow-engine.md` § 现状与限制。

## 文档

文档地图见 [`docs/README.md`](./docs/README.md)。核心入口：

- [`docs/workflow-engine.md`](./docs/workflow-engine.md) —— 引擎架构 / 执行模型 / Langfuse 开启方式
- [`docs/skills-registry.md`](./docs/skills-registry.md) —— 技能发现与 system prompt 注入
- [`docs/agent-library.md`](./docs/agent-library.md) —— 人格库挂载与 drift 同步
- [`docs/background-workflows.md`](./docs/background-workflows.md) —— 定时调度、Webhook、运行中心
- [`docs/agent-factory.md`](./docs/agent-factory.md) —— 为你圈选的智能体组建协作团队
- [`docs/flow-templates.md`](./docs/flow-templates.md) —— 三层模板中心
- [`docs/e2e-test-plan.md`](./docs/e2e-test-plan.md) —— 执行态 e2e 与 Mock LLM 测试地基
- [`CLAUDE.md`](./CLAUDE.md) · [`AGENTS.md`](./AGENTS.md) —— AI coding agent（和人类）的工作约定

## 贡献

欢迎 PR —— 环境搭建、测试与约定见
[CONTRIBUTING.zh-CN.md](./CONTRIBUTING.zh-CN.md)（英文版
[CONTRIBUTING.md](./CONTRIBUTING.md)）。参与即表示同意
[行为准则](./CODE_OF_CONDUCT.md)。安全报告走 [SECURITY.md](./SECURITY.md)
—— 私密披露，7 个工作日内响应。

## 许可

Apache-2.0 —— 见 [LICENSE](./LICENSE)。

