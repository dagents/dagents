# 内置流程模板（Built-in Flow Templates）

随仓库分发的官方流程模板，console `/`（流程工作台）→「从模板创建」→「模板库」tab 展示。
设计与契约见 `docs/flow-templates.md`。

## 新增一个内置模板（PR 指南）

1. 在本目录新增 `your-template.json`，格式：

```jsonc
{
  "name": "模板名（中文即可）",
  "description": "一句话说清用户给什么、拿到什么；不写引擎术语（见下方约束）",
  "icon": "🧩",
  "category": "dev | research | content | ops | team | custom",
  "flowData": {
    "nodes": [
      /* 第一个节点固定：start 节点必须带运行输入引导 */
      { "id": "node_1", "type": "customNode", "position": { "x": 0, "y": 300 },
        "data": { "name": "startAgentflow", "label": "任务输入", "inputHint": "这次运行该输入什么", "inputExample": "一条可直接照抄的示例输入" } },
      /* 其余画布节点，平铺 data.<field>；platformAgent 节点 inputs.agentId 留空 */
    ],
    "edges": [ /* 连线 */ ]
  },
  "agentRefs": [
    { "nodeId": "node_2", "personaName": "Software Architect", "task": "该节点的任务指令" }
  ]
}
```

2. 在 `index.ts` 加一行 `import` 并加入 `FILES` 数组。
3. 若模板含 `agentRefs`：`personaName` 必须与挂载人格库（如
   [agency-agents](https://github.com/msitarzewski/agency-agents)）的 frontmatter
   `name` **完全一致** —— 未挂库时该节点自动降级为 LLM 节点（任务指令当
   systemPrompt），模板仍可运行；命中则复用已启用成员或自动 slim 启用。
4. 节点类型与 `data.<field>` 约定参考现有模板或
   `apps/console/tests/e2e/helpers/flow-builder.ts`。
5. 多人格协作剧本用 `category: "team"`（2026-11 起原「团队场景模板」并入此处，
   `team-*.json`）：末阶段节点标 `"finalOutput": true`，`run.output` 即该阶段产出。

## 约束

- 第一个节点必须是 `startAgentflow`；
- 不写任何本机状态（agentId / 运行输出）—— 模板要能在任何环境实例化；
- 节点任务指令用中文（与生成器的语言约定一致）；
- **LLM / Agent 节点必须显式写思考档位 `"thinkingLevel": "medium"`**（有 `inputs` 对象的写在里面，
  平铺写法的纯 LLM 节点平铺在 data 上）：运行时默认档比 medium 慢一个数量级，而模板是用户第一次
  跑的东西。`builtin-templates` 测试会把漏写或写成别的档位的模板拦下来（2026-12-14，案例盈利轮 R9）。
- **start 节点必须带 `inputHint`（> 8 字）与 `inputExample`**：运行输入对话框据此给引导与示例；
  没有它们时用户面对的是一个空框。`builtin-templates` 测试对全部模板断言（2026-12-26 产品走查：
  此前 10 个通用模板里只有案例模板带）。
- **名称与描述是说给用户听的**：不出现 DirectReply / fan-out / run.output / 思考档位 / 零依赖 /
  CLI 兜底 / 人格库 / `{{var}}` 这类引擎术语（模板卡片直接原样渲染这两段文字，不走翻译）。
  同一个测试里有一份禁用词表，新增术语往 `CARD_JARGON` 里加。
