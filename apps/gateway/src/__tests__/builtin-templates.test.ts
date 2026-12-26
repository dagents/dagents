/**
 * Builtin template gate (产品方案 G 验收)：all shipped templates must pass
 * the single-source topology validator, the 2026-08-22 batch (7 new) must be
 * zero-dependency (no agentRefs → runs with no persona library and no
 * provider), and parameterized templates must surface their `{{var}}` params.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { validateFlowTopology, readNodePermission, PERMISSION_FIELDS } from '@dagents/workflow'
import { BUILTIN_FLOW_TEMPLATES } from '../flow-templates/builtin/index.js'
import { scanTemplateParams } from '../flow-template-pipeline.js'

/** The 2026-08-22 batch: pure-LLM chains, zero dependency by design. */
const ZERO_DEP_SLUGS = new Set([
  'builtin/code-review-chain',
  'builtin/refactor-plan',
  'builtin/bug-triage',
  'builtin/tech-comparison',
  'builtin/docs-readme',
  'builtin/translate-localize',
  'builtin/release-checklist',
])

describe('BUILTIN_FLOW_TEMPLATES gate', () => {
  it('ships at least 10 templates', () => {
    expect(BUILTIN_FLOW_TEMPLATES.length).toBeGreaterThanOrEqual(10)
  })

  it('every template passes topology validation with zero errors', () => {
    for (const tpl of BUILTIN_FLOW_TEMPLATES) {
      const verdict = validateFlowTopology(tpl.flowData)
      expect(verdict.ok, `${tpl.id}: ${verdict.ok ? '' : JSON.stringify(verdict.errors)}`).toBe(
        true,
      )
    }
  })

  it('every template starts from startAgentflow and ends at a reply-capable node', () => {
    for (const tpl of BUILTIN_FLOW_TEMPLATES) {
      const names = tpl.flowData.nodes.map((n) => (n.data as { name?: string }).name)
      expect(names[0], tpl.id).toBe('startAgentflow')
      expect(
        names.includes('directReplyAgentflow') || names.includes('platformAgentAgentflow'),
        tpl.id,
      ).toBe(true)
    }
  })

  it('the 2026-08-22 batch is zero-dependency (no persona refs)', () => {
    for (const tpl of BUILTIN_FLOW_TEMPLATES) {
      if (ZERO_DEP_SLUGS.has(tpl.id)) {
        expect(tpl.agentRefs, tpl.id).toEqual([])
        // 零依赖同时意味着：全部节点为 start/LLM/DirectReply（无人格绑定节点）
        const kinds = new Set(tpl.flowData.nodes.map((n) => (n.data as { name?: string }).name))
        for (const kind of kinds) {
          expect(
            ['startAgentflow', 'llmAgentflow', 'directReplyAgentflow'].includes(kind as string),
            `${tpl.id}: unexpected node kind ${kind}`,
          ).toBe(true)
        }
      }
    }
  })

  // 运行输入引导（2026-12-26 产品走查）：模板是用户第一次跑的东西。start 节点没有
  // inputHint / inputExample 时，运行对话框是一个空框加一段模板变量语法，用户不知道
  // 该写什么——此前 10 个通用模板里只有案例模板带引导。
  it('every template ships run-input guidance on its start node', () => {
    for (const tpl of BUILTIN_FLOW_TEMPLATES) {
      const start = tpl.flowData.nodes[0]!.data as { inputHint?: string; inputExample?: string }
      expect(String(start.inputHint).length, `${tpl.id} inputHint`).toBeGreaterThan(8)
      expect(String(start.inputExample).length, `${tpl.id} inputExample`).toBeGreaterThan(0)
    }
  })

  // 模板卡片上的名称与描述是说给用户听的（2026-12-26 产品走查）：引擎术语不进卡片。
  const CARD_JARGON = [
    'DirectReply',
    'fan-out',
    'run.output',
    '思考档位',
    '零依赖',
    'CLI 兜底',
    '人格库',
    '{{',
  ]
  it('template names and descriptions avoid engine jargon', () => {
    for (const tpl of BUILTIN_FLOW_TEMPLATES) {
      for (const term of CARD_JARGON) {
        expect(`${tpl.name}\n${tpl.description}`, `${tpl.id} 含「${term}」`).not.toContain(term)
      }
    }
  })

  it('parameterized templates scan their {{var}} params', () => {
    const byId = new Map(BUILTIN_FLOW_TEMPLATES.map((t) => [t.id, t]))
    const docs = byId.get('builtin/docs-readme')!
    expect(scanTemplateParams(docs.flowData).map((p) => p.name)).toEqual(['项目名'])
    const translate = byId.get('builtin/translate-localize')!
    expect(scanTemplateParams(translate.flowData).map((p) => p.name)).toEqual(['目标语言'])
    const release = byId.get('builtin/release-checklist')!
    expect(scanTemplateParams(release.flowData).map((p) => p.name)).toEqual(['版本号'])
    const review = byId.get('builtin/code-review-chain')!
    expect(scanTemplateParams(review.flowData).map((p) => p.name)).toEqual(['关注点'])
  })

  it('tech-comparison fans out in parallel (three branches from start)', () => {
    const tpl = byIdHelper('builtin/tech-comparison')
    const fanoutEdges = tpl.flowData.edges.filter((e) => e.source === 'node_1')
    expect(fanoutEdges.length).toBe(3)
    const convergeEdges = tpl.flowData.edges.filter((e) => e.target === 'node_5')
    expect(convergeEdges.length).toBe(3)
  })

  // R4 权限声明 gate（2026-10-07，AC-R4-6 内置半边）：现状 10 个内置模板
  // 零 http/customFunction 节点（断言空转通过）；未来新增模板凡出现此类
  // 节点必须带合法声明——gate 钉住「模板中心不发货未声明的权限面」。
  it('http/customFunction templates must carry valid permission declarations (R4 gate)', () => {
    for (const tpl of BUILTIN_FLOW_TEMPLATES) {
      for (const raw of tpl.flowData.nodes) {
        // 内置模板的 nodes 是宽松 JSON（Record<string, unknown>）——按引擎
        // 消费形态收窄（data.name 分发即 resolveNodeType 同款规则）
        const node = raw as unknown as { id: string; data: Record<string, unknown> }
        const kind = (node.data as { name?: string }).name
        if (kind === 'httpAgentflow') {
          const perm = readNodePermission(node, PERMISSION_FIELDS.domain)
          expect(
            perm.kind === 'declared' || perm.kind === 'absent',
            `${tpl.id}/${node.id}: allowedDomains ${perm.kind === 'invalid' ? `invalid: ${perm.reason}` : 'unexpected'}`,
          ).toBe(true)
          if (perm.kind === 'declared') {
            expect(
              perm.values.length,
              `${tpl.id}/${node.id}: 空 declared 等于全拒，模板不应声明空集`,
            ).toBeGreaterThan(0)
          }
        }
        if (kind === 'customFunctionAgentflow') {
          const perm = readNodePermission(node, PERMISSION_FIELDS.command)
          expect(perm.kind !== 'invalid', `${tpl.id}/${node.id}: allowedCommands invalid`).toBe(
            true,
          )
          const code = String(
            (node.data as Record<string, unknown>).functionCode ??
              (node.data as Record<string, unknown>).code ??
              '',
          )
          if (code.includes('$exec')) {
            expect(
              perm.kind === 'declared' && perm.values.length > 0,
              `${tpl.id}/${node.id}: 代码用 $exec 必须带非空 allowedCommands`,
            ).toBe(true)
          }
        }
      }
    }
  })
})

/**
 * 团队剧本（2026-11 协作收敛）：原「团队场景模板」是独立路由 + 独立编译器
 * （agent-library-teams.ts），现改为内置模板数据——与其余内置模板同一实例化
 * 管线。这里钉住迁移保真：数量、分类、输入引导、并行结构、finalOutput。
 */
describe('team templates（原团队场景模板 → 内置模板数据）', () => {
  const TEAM_SLUGS = [
    'startup-mvp',
    'enterprise-feature',
    'marketing-launch',
    'paid-media-takeover',
    'product-discovery',
    'campus-twin',
    'landing-page-sprint',
    'full-agency-discovery',
    'book-chapter',
  ]
  const team = () => BUILTIN_FLOW_TEMPLATES.filter((t) => t.category === 'team')
  const nodeName = (n: Record<string, unknown>): string =>
    String((n.data as { name?: unknown }).name)
  const nodeById = (tpl: (typeof BUILTIN_FLOW_TEMPLATES)[number]) =>
    new Map(tpl.flowData.nodes.map((n) => [String(n.id), n]))

  it('9 条团队剧本以 category=team 入库，id 为 builtin/team-*', () => {
    expect(
      team()
        .map((t) => t.id)
        .sort(),
    ).toEqual(TEAM_SLUGS.map((s) => `builtin/team-${s}`).sort())
  })

  it('每条都带运行输入引导与逐节点人格引用（personaName + task 与节点指令一致）', () => {
    for (const tpl of team()) {
      const start = tpl.flowData.nodes[0]!.data as Record<string, unknown>
      expect(String(start.inputHint).length, tpl.id).toBeGreaterThan(8)
      expect(String(start.inputExample).length, tpl.id).toBeGreaterThan(0)
      const agentNodes = tpl.flowData.nodes.filter((n) => nodeName(n) === 'platformAgentAgentflow')
      expect(agentNodes.length, tpl.id).toBeGreaterThan(0)
      expect(tpl.agentRefs.map((r) => r.nodeId).sort(), tpl.id).toEqual(
        agentNodes.map((n) => String(n.id)).sort(),
      )
      for (const ref of tpl.agentRefs) {
        expect(ref.personaName, `${tpl.id}/${ref.nodeId}`).toBeTruthy()
        const inputs = (nodeById(tpl).get(ref.nodeId)!.data as { inputs: { systemPrompt: string } })
          .inputs
        expect(inputs.systemPrompt, `${tpl.id}/${ref.nodeId}`).toBe(ref.task)
      }
    }
  })

  it('末阶段节点标 finalOutput——run.output 是真实产出而非末端完成文案', () => {
    for (const tpl of team()) {
      const finals = tpl.flowData.nodes.filter(
        (n) => (n.data as { finalOutput?: unknown }).finalOutput === true,
      )
      expect(finals.length, tpl.id).toBe(1)
      const finalName = nodeName(finals[0]!)
      expect(['platformAgentAgentflow', 'llmAgentflow'], `${tpl.id}: ${finalName}`).toContain(
        finalName,
      )
    }
  })

  it('并行结构保留：startup-mvp 头部两路并行；product-discovery 四路扇出 + LLM 汇总', () => {
    const startup = byIdHelper('builtin/team-startup-mvp')
    const heads = startup.flowData.edges.filter((e) => e.source === 'node_1')
    expect(heads.length).toBe(2)
    const headIds = heads.map((e) => e.target)
    // 两个头部汇入同一个顺序节点
    const joinTargets = new Set(
      startup.flowData.edges.filter((e) => headIds.includes(e.source)).map((e) => e.target),
    )
    expect(joinTargets.size).toBe(1)

    const discovery = byIdHelper('builtin/team-product-discovery')
    const branches = discovery.flowData.edges.filter((e) => e.source === 'node_1')
    expect(branches.length).toBe(4)
    const synthesis = discovery.flowData.nodes.find((n) => nodeName(n) === 'llmAgentflow')
    expect(synthesis).toBeTruthy()
    const intoSynthesis = discovery.flowData.edges.filter((e) => e.target === synthesis!.id)
    expect(intoSynthesis.length).toBe(4)
  })

  it('坐标经自动布局：并行节点互不重叠', () => {
    for (const tpl of team()) {
      const positions = tpl.flowData.nodes.map((n) => {
        const p = n.position as { x: number; y: number }
        return `${p.x},${p.y}`
      })
      expect(new Set(positions).size, tpl.id).toBe(positions.length)
    }
  })
})

/**
 * 案例模板（案例盈利轮 R5，docs/case-profit.md）：进化函数的参考案例——按周交付的
 * 实证稿件。它要开箱即用（引用的人格都在内置库里，不降级），且交付物是真实产出
 * （run.output = 事实核查后的终稿）。
 */
describe('案例模板：实证稿件 · 周更', () => {
  const tpl = () => byIdHelper('builtin/case-weekly-deliverable')
  const nodeData = () =>
    tpl().flowData.nodes.map(
      (n) => n.data as { name: string; label?: string; finalOutput?: boolean },
    )

  it('以 content 类入库：调研取证 → 撰稿 → 事实核查 → 交付整理 → 交付，另切出证据清单与核查报告', () => {
    expect(tpl().category).toBe('content')
    expect(nodeData().map((d) => d.label)).toEqual([
      '本期选题',
      '调研取证',
      '撰稿',
      '事实核查',
      '交付整理',
      '交付',
      '证据清单',
      '核查报告',
    ])
    // 只有「交付整理」标 finalOutput——run.output 是剪干净的终稿，不是核查员的
    // 工作全文（过程叙述 + 两版稿子 + 核查说明），也不是「已完成」文案
    expect(
      nodeData()
        .filter((d) => d.finalOutput === true)
        .map((d) => d.label),
    ).toEqual(['交付整理'])
  })

  it('交付整理是确定性的：取最后一个「终稿」节；没有标记就原样返回全文', () => {
    const shaper = tpl().flowData.nodes.find((n) => n.id === 'node_6')!
    const data = shaper.data as { name: string; inputs: { code: string } }
    expect(data.name).toBe('customFunctionAgentflow')
    expect(data.inputs.code).not.toContain('$exec') // 纯字符串整形，不声明命令通道
    // 与 worker 同款包装（user-code-exec.ts）
    const fn = new Function('$input', '$inputText', '$flow', '$exec', data.inputs.code)
    const run = (text: string): unknown => fn(text, text, { state: {} }, undefined)

    // 真机形态（案例盈利轮 R5 两期实测的偏差都收进来）：过程叙述 + 初版终稿 +
    // 对照表 + 核查说明 + 最终版终稿（标题行被缩进——核查员把稿子放进了代码块）
    // + 最终核查说明（标题的括号写坏了：「【核查说明**」）
    const transcript = [
      '我先把核对工作做实。**🌐 Built-in Tool: webReader**',
      '*Executing on server...*',
      '# 【终稿全文】',
      '初版稿子。',
      '# 【修订版断言—证据对照表】',
      '- A1',
      '# 【核查说明】',
      '第一轮说明。',
      '                                                # 【终稿全文（最终版）】',
      '## 稿件标题',
      '',
      '终稿正文第一段。',
      '',
      '终稿正文第二段。',
      '# 【修订版断言—证据对照表（最终）**',
      '- A1 修订',
      '## 一、核查方法与边界',
      '最终说明。',
    ].join('\n')
    expect(run(transcript)).toBe('## 稿件标题\n\n终稿正文第一段。\n\n终稿正文第二段。')
    // 没有标记 → 原样返回（不交出被截坏的稿子）
    expect(run('没有分段的全文')).toBe('没有分段的全文')
    // 终稿在最后一段（后面没有别的标题）
    expect(run('过程\n## 【终稿】\n正文')).toBe('正文')
    // 结构名小标题（案例盈利轮 R9 真机：撰稿员把「标题 / 导语 / 正文」原样写成小标题）：
    // 删掉；「标题」下的加粗真实标题提成二级标题
    expect(
      run(
        '# 【终稿全文】\n## 标题\n\n**真实的标题**\n\n## 导语\n\n导语段。\n\n## 正文\n\n### 一、甲\n\n正文。\n\n## 结语\n\n结语段。',
      ),
    ).toBe('## 真实的标题\n\n导语段。\n\n### 一、甲\n\n正文。\n\n结语段。')
    // 「标题」下没有加粗标题：只删这一行；带冒号也算
    expect(run('# 【终稿全文】\n## 标题：\n正文。')).toBe('正文。')
  })

  it('一期交三件：证据清单与核查报告由确定性节点切出（案例盈利轮 R8）', () => {
    // 这两份材料各阶段本来就产出，此前随工作全文一起被丢掉——四期真机里证据清单
    // 5–6 千字符、核查说明 2–5 千字符交不出去。纯字符串整形，零模型成本。
    const shaper = (id: string) => {
      const data = tpl().flowData.nodes.find((n) => n.id === id)!.data as {
        name: string
        finalOutput?: boolean
        inputs: { code: string }
      }
      expect(data.name).toBe('customFunctionAgentflow')
      expect(data.inputs.code).not.toContain('$exec')
      expect(data.finalOutput).toBeUndefined() // run.output 仍是终稿
      const fn = new Function('$input', '$inputText', '$flow', '$exec', data.inputs.code)
      return (text: string): unknown => fn(text, text, { state: {} }, undefined)
    }
    const edges = tpl().flowData.edges
    expect(edges.filter((e) => e.target === 'node_7').map((e) => e.source)).toEqual(['node_2'])
    expect(edges.filter((e) => e.target === 'node_8').map((e) => e.source)).toEqual(['node_4'])

    // 证据清单：调研员的最终消息开头夹着抓取过程的原始输出，清单从第一个标题开始
    const evidence = shaper('node_7')
    expect(
      evidence(
        '我先做几轮检索。**🌐 Built-in Tool: webReader**\n\n**Input:**\n```json\n{"url":"https://a"}\n```\n' +
          '*Executing on server...*\n\n# 证据清单：选题\n\n## A. 案例\n\n- 事实甲\n',
      ),
    ).toBe('# 证据清单：选题\n\n## A. 案例\n\n- 事实甲')
    // 标题行被缩进也算；没有标题 → 原样返回
    expect(evidence('过程\n        ## A. 案例\n正文')).toBe('## A. 案例\n正文')
    expect(evidence('没有任何标题的全文')).toBe('没有任何标题的全文')

    // 核查报告：取最后一个「核查说明」节（括号写坏也算）；其后再出现「【…】」标题即到边界
    const report = shaper('node_8')
    expect(
      report(
        [
          '我先把核对工作做实。',
          '# 【终稿全文】',
          '初版稿子。',
          '# 【核查说明】',
          '第一轮说明。',
          '# 【终稿全文（最终版）】',
          '终稿正文。',
          '# 【核查说明（最终）**',
          '',
          '## 改了什么',
          '',
          '- 删掉了站不住的那句。',
        ].join('\n'),
      ),
    ).toBe('# 核查报告\n\n## 改了什么\n\n- 删掉了站不住的那句。')
    expect(report('# 【核查说明】\n第一轮说明。\n# 【终稿全文】\n终稿')).toBe(
      '# 核查报告\n\n第一轮说明。',
    )
    expect(report('没有分段的全文')).toBe('没有分段的全文')
  })

  it('三个阶段引用的人格都在内置人格库里（开箱即用不降级），任务与节点指令一致', () => {
    const libraryDir = fileURLToPath(new URL('../../builtin-library', import.meta.url))
    const names = new Set(
      readdirSync(libraryDir, { recursive: true })
        .filter((f): f is string => typeof f === 'string' && f.endsWith('.md'))
        .map((f) =>
          /^name:\s*(.+)$/m.exec(readFileSync(`${libraryDir}/${f}`, 'utf8'))?.[1]?.trim(),
        ),
    )
    const refs = tpl().agentRefs
    expect(refs.map((r) => r.personaName)).toEqual([
      'Trend Researcher',
      'Content Creator',
      'Research Synthesist',
    ])
    for (const ref of refs) {
      expect(names.has(ref.personaName!), String(ref.personaName)).toBe(true)
      const node = tpl().flowData.nodes.find((n) => n.id === ref.nodeId)!
      const inputs = (node.data as { inputs?: { systemPrompt?: string } }).inputs
      expect(inputs?.systemPrompt).toBe(ref.task)
    }
  })

  it('事实核查拿得到证据清单（案例盈利轮 R7）：调研产出与稿件两路汇入，清单在前', () => {
    // R5 两期实测：核查员只收到稿件 + 对照表（来源只有名称、没有链接），只能把
    // 调研重做一遍——第 2 期 30 次工具调用里 16 次是重新搜索、10 次是翻空目录，
    // 核查占当期 79% 的花销。
    const edges = tpl().flowData.edges
    expect(edges.filter((e) => e.target === 'node_4').map((e) => e.source)).toEqual([
      'node_2',
      'node_3',
    ])
    // 合并顺序 = 边序（executor.mergeInputs 按边序拼接 content）：证据清单在前、
    // 稿件在后
    const order = edges.map((e) => e.id)
    expect(order.indexOf('edge_node_2_node_4')).toBeLessThan(order.indexOf('edge_node_3_node_4'))
    // 指令认得这份清单，并把力气从「重找来源」挪到「核对断言」上
    const verify = tpl().flowData.nodes.find((n) => n.id === 'node_4')!
    const prompt = (verify.data as { inputs: { systemPrompt: string } }).inputs.systemPrompt
    expect(prompt).toContain('工作目录里没有证据文件')
    expect(prompt).toContain('直接抓取清单给出的地址')
    expect(prompt).toContain('可信度不是「高」的')
  })

  it('三个 Agent 阶段都声明思考档位 medium（案例盈利轮 R9）', () => {
    // 不声明 = 运行时默认档：真机同一个约 600 字的写作任务，默认档 268 秒 / 2.8 万
    // 输出 token 且报错，medium 22 秒 / 2 千。档位是单期周期（吞吐）最大的一根杠杆。
    const levels = tpl()
      .flowData.nodes.filter((n) => (n.data as { name: string }).name === 'platformAgentAgentflow')
      .map((n) => ((n.data as { inputs: { thinkingLevel?: string } }).inputs ?? {}).thinkingLevel)
    expect(levels).toEqual(['medium', 'medium', 'medium'])
  })

  it('全部内置模板的 LLM / Agent 节点都显式声明思考档位，且是 medium（案例盈利轮 R9）', () => {
    // 模板是用户第一次跑的东西：不声明 = 运行时默认档，比 medium 慢一个数量级。
    // 两种写法都认（嵌套 inputs / 平铺）。新增模板漏写、或写了别的档位，这里会红。
    const missing: string[] = []
    const offDefault: string[] = []
    for (const t of BUILTIN_FLOW_TEMPLATES) {
      for (const n of t.flowData.nodes) {
        const data = n.data as {
          name: string
          thinkingLevel?: string
          inputs?: { thinkingLevel?: string }
        }
        if (data.name !== 'llmAgentflow' && data.name !== 'platformAgentAgentflow') continue
        const tag = `${t.id}/${n.id}`
        const level = data.inputs?.thinkingLevel ?? data.thinkingLevel
        if (!level) missing.push(tag)
        else if (level !== 'medium') offDefault.push(`${tag}:${level}`)
      }
    }
    expect(missing).toEqual([])
    expect(offDefault).toEqual([])
  })

  it('带运行输入引导；说明里点明定时与账本（案例的三件事：无人值守、准时、可算账）', () => {
    const start = nodeData()[0] as { inputHint?: string; inputExample?: string }
    expect(start.inputHint).toBeTruthy()
    expect(start.inputExample).toContain('选题')
    expect(tpl().description).toContain('定时')
    expect(tpl().description).toContain('案例账本')
  })
})

function byIdHelper(id: string) {
  const tpl = BUILTIN_FLOW_TEMPLATES.find((t) => t.id === id)
  if (!tpl) throw new Error(`template not found: ${id}`)
  return tpl
}
