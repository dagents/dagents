/**
 * agent-factory tests — 智能体工厂编排管线。
 *
 * 覆盖：plan prompt 构建（首轮/优化轮）、方案 schema 解析、确定性编译
 * （线性 / 并行组 / 验收关 + 拓扑合法性 + 自动布局）、名单检查（越界键 /
 * 未使用成员）、以及 composeAgentPlan 编排（依赖注入，无 DB / 无真引擎）：
 * 成功（库成员复用 + 自动启用 + 已启用 agent 混选）、修复轮救援、修复耗尽
 * 显式失败、roster 失败（库条目缺失 / agent 缺失 / 优化轮回传缺失）、引擎异常。
 */
import { describe, it, expect } from 'vitest'
import { validateFlowTopology } from '@dagents/workflow'
import type { AgentLibraryEntry } from '../agent-library-registry.js'
import {
  buildFactoryPlanPrompt,
  buildPlanRepairInstruction,
  parseFactoryPlan,
  compilePlanToFlow,
  checkPlanAgainstRoster,
  composeAgentPlan,
  buildSuggestPool,
  buildSuggestPrompt,
  suggestRosterAgents,
  type FactoryMember,
  type FactoryPlan,
  type FactoryDeps,
  type SuggestDeps,
} from '../routes/agent-factory.js'

// ── fixtures ──────────────────────────────────────────────────────────────

function member(over: Partial<FactoryMember> = {}): FactoryMember {
  return {
    key: 'a1',
    agentId: '00000000-0000-4000-8000-000000000001',
    name: 'Researcher',
    kind: 'claude',
    emoji: '🔍',
    summary: 'does research',
    origin: 'library',
    libraryId: 'research/researcher',
    enabledBefore: true,
    ...over,
  }
}

function planJson(over: Partial<FactoryPlan> = {}): FactoryPlan {
  return {
    title: '调研流水线',
    strategy: '先调研后综合，串行推进。',
    stages: [
      {
        agentKey: 'a1',
        label: '调研',
        role: '信息收集',
        task: '根据任务输入产出调研简报。',
      },
      {
        agentKey: 'a2',
        label: '综合',
        role: '结论综合',
        task: '汇总上游简报，产出结论。',
      },
    ],
    optimizations: [],
    ...over,
  }
}

function libEntry(id: string, name: string): AgentLibraryEntry {
  return {
    id,
    division: id.split('/')[0]!,
    name,
    description: `${name} 的简介`,
    emoji: '🤖',
    color: null,
    vibe: null,
    tools: null,
    suggestedKind: 'claude',
    suggestedModel: null,
    sizeBytes: 1024,
    source: 'builtin',
    body: `# ${name}\npersona body`,
    filePath: `/tmp/${id}.md`,
    rawSha256: `sha-${id}`,
  }
}

function makeDeps(over: Partial<FactoryDeps> = {}): FactoryDeps {
  return {
    callEngine: async () => ({ text: JSON.stringify(planJson()), engineUsed: 'test-engine' }),
    loadAgentsByIds: async () => [],
    findInstantiatedRow: async () => null,
    getLibraryEntry: () => null,
    insertLibraryAgent: async () => '00000000-0000-4000-8000-000000000099',
    ...over,
  }
}

// ── prompt ────────────────────────────────────────────────────────────────

describe('buildFactoryPlanPrompt', () => {
  const roster = [
    member(),
    member({ key: 'a2', name: 'Writer', agentId: '00000000-0000-4000-8000-000000000002' }),
  ]

  it('lists roster keys and forbids out-of-roster keys', () => {
    const { system, user } = buildFactoryPlanPrompt('写一篇报告', roster)
    expect(system).toContain('- a1 | Researcher 🔍 | kind=claude')
    expect(system).toContain('- a2 | Writer')
    expect(system).toContain('绝不允许编造名单之外的键')
    expect(user).toContain('写一篇报告')
    expect(user).not.toContain('优化轮')
  })

  it('optimization round embeds feedback and previous plan', () => {
    const prev = planJson()
    const { user } = buildFactoryPlanPrompt('写一篇报告', roster, {
      feedback: '让 Writer 也参与复审',
      previousPlan: prev,
    })
    expect(user).toContain('优化轮')
    expect(user).toContain('让 Writer 也参与复审')
    expect(user).toContain('"title": "调研流水线"')
  })
})

// ── plan schema ───────────────────────────────────────────────────────────

describe('parseFactoryPlan', () => {
  it('accepts a valid plan', () => {
    const verdict = parseFactoryPlan(planJson())
    expect(verdict.ok).toBe(true)
  })

  it('rejects empty stages with path-qualified errors', () => {
    const verdict = parseFactoryPlan({ ...planJson(), stages: [] })
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.errors.join('; ')).toContain('stages')
  })

  it('defaults optimizations through catch when absent/invalid', () => {
    const verdict = parseFactoryPlan({ ...planJson(), optimizations: undefined })
    expect(verdict.ok).toBe(true)
    if (verdict.ok) expect(verdict.plan.optimizations).toEqual([])
  })
})

// ── compile ───────────────────────────────────────────────────────────────

describe('compilePlanToFlow', () => {
  const roster = [
    member(),
    member({ key: 'a2', name: 'Writer', agentId: '00000000-0000-4000-8000-000000000002' }),
    member({ key: 'a3', name: 'Critic', agentId: '00000000-0000-4000-8000-000000000003' }),
  ]

  it('compiles a linear plan into a valid DAG with start/agent/reply nodes', () => {
    const flow = compilePlanToFlow(planJson(), roster, '任务')
    const names = flow.nodes.map((n) => (n.data as { name: string }).name)
    expect(names[0]).toBe('startAgentflow')
    expect(names.filter((n) => n === 'platformAgentAgentflow')).toHaveLength(2)
    expect(names[names.length - 1]).toBe('directReplyAgentflow')
    expect(validateFlowTopology(flow).ok).toBe(true)
    const start = flow.nodes[0]!.data as Record<string, unknown>
    expect(start.inputExample).toBe('任务')
  })

  it('编译出的 Agent 节点显式带产品缺省思考档位 medium（案例盈利轮 R9）', () => {
    // 与内置模板、一句话生成同一缺省——运行时默认档比 medium 慢一个数量级；
    // 写进节点数据（而不是运行时暗补），检查器里一眼可见、随时可改。
    const flow = compilePlanToFlow(planJson(), roster, '任务')
    const agents = flow.nodes.filter(
      (n) => (n.data as { name: string }).name === 'platformAgentAgentflow',
    )
    expect(agents.length).toBeGreaterThan(0)
    for (const n of agents) {
      expect((n.data as { inputs: { thinkingLevel?: string } }).inputs.thinkingLevel).toBe('medium')
    }
  })

  it('marks the last agent stage as finalOutput — run.output is the real product', () => {
    const flow = compilePlanToFlow(planJson(), roster, '任务')
    const agents = flow.nodes.filter(
      (n) => (n.data as { name: string }).name === 'platformAgentAgentflow',
    )
    const finals = flow.nodes.filter(
      (n) => (n.data as { finalOutput?: unknown }).finalOutput === true,
    )
    expect(finals).toHaveLength(1)
    expect(finals[0]!.id).toBe(agents[agents.length - 1]!.id)
    // 末端 DirectReply 是固定完成文案，不能是最终产出
    expect((finals[0]!.data as { name: string }).name).not.toBe('directReplyAgentflow')
  })

  it('fans out adjacent same-group stages and converges on the next node', () => {
    const plan = planJson({
      stages: [
        { agentKey: 'a1', label: '路线一', role: '调研', task: 't1', parallelGroup: 1 },
        { agentKey: 'a2', label: '路线二', role: '调研', task: 't2', parallelGroup: 1 },
        { agentKey: 'a3', label: '综合', role: '汇总', task: 't3' },
      ],
    })
    const flow = compilePlanToFlow(plan, roster, '任务')
    const start = flow.nodes[0]!
    const byLabel = (label: string) =>
      flow.nodes.find((n) => (n.data as { label?: string }).label === label)!
    const lane1 = byLabel('路线一')
    const lane2 = byLabel('路线二')
    const synthesis = byLabel('综合')
    // 两条并行分支都从 start 扇出，且都汇入综合节点
    for (const lane of [lane1, lane2]) {
      expect(flow.edges.some((e) => e.source === start.id && e.target === lane.id)).toBe(true)
      expect(flow.edges.some((e) => e.source === lane.id && e.target === synthesis.id)).toBe(true)
    }
    // 两条分支之间没有边（真并行，非伪链）
    expect(flow.edges.some((e) => e.source === lane1.id && e.target === lane2.id)).toBe(false)
    expect(validateFlowTopology(flow).ok).toBe(true)
  })

  it('inserts a human review gate when reviewGate present', () => {
    const plan = planJson({ reviewGate: { question: '产出是否达到验收标准？' } })
    const flow = compilePlanToFlow(plan, roster, '任务')
    const gate = flow.nodes.find((n) => (n.data as { name: string }).name === 'humanInputAgentflow')
    expect(gate).toBeDefined()
    const data = gate!.data as { inputs: { prompt: string; inputType: string } }
    expect(data.inputs.prompt).toBe('产出是否达到验收标准？')
    expect(data.inputs.inputType).toBe('text')
    // 最后一个工作阶段 → gate → reply
    const reply = flow.nodes.find(
      (n) => (n.data as { name: string }).name === 'directReplyAgentflow',
    )!
    expect(flow.edges.some((e) => e.target === gate!.id)).toBe(true)
    expect(flow.edges.some((e) => e.source === gate!.id && e.target === reply.id)).toBe(true)
    expect(validateFlowTopology(flow).ok).toBe(true)
  })

  it('binds stage systemPrompt with role and task', () => {
    const flow = compilePlanToFlow(planJson(), roster, '任务')
    const first = flow.nodes.find(
      (n) => (n.data as { name: string }).name === 'platformAgentAgentflow',
    )!
    const inputs = first.data.inputs as { agentId: string; systemPrompt: string }
    expect(inputs.agentId).toBe(roster[0]!.agentId)
    expect(inputs.systemPrompt).toContain('角色：信息收集')
    expect(inputs.systemPrompt).toContain('你负责：根据任务输入产出调研简报。')
  })
})

// ── roster check ──────────────────────────────────────────────────────────

describe('checkPlanAgainstRoster', () => {
  const roster = [member(), member({ key: 'a2', name: 'Writer' })]

  it('flags out-of-roster keys as errors', () => {
    const plan = planJson({ stages: [{ agentKey: 'zz', label: 'X', role: 'r', task: 't' }] })
    const { errors } = checkPlanAgainstRoster(plan, roster)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('名单外的 agentKey「zz」')
  })

  it('reports unused members as advisory (not error)', () => {
    const plan = planJson({ stages: [{ agentKey: 'a1', label: 'X', role: 'r', task: 't' }] })
    const { errors, unusedAgents } = checkPlanAgainstRoster(plan, roster)
    expect(errors).toHaveLength(0)
    expect(unusedAgents.map((u) => u.key)).toEqual(['a2'])
  })
})

// ── compose orchestration ─────────────────────────────────────────────────

describe('composeAgentPlan', () => {
  it('resolves a mixed roster: reuse enabled library member, auto-enable missing, load agent by id', async () => {
    const deps = makeDeps({
      getLibraryEntry: (id) => {
        const names: Record<string, string> = {
          'research/researcher': 'Researcher',
          'writing/writer': 'Writer',
        }
        return names[id] ? libEntry(id, names[id]!) : null
      },
      findInstantiatedRow: async (id) =>
        id === 'research/researcher' ? { id: '00000000-0000-4000-8000-000000000001' } : null,
      loadAgentsByIds: async () => [
        {
          id: '00000000-0000-4000-8000-000000000003',
          name: 'Critic',
          kind: 'claude',
          summary: '挑刺',
        },
      ],
    })
    const result = await composeAgentPlan(
      {
        task: '做一份行业调研报告',
        selections: [
          { libraryId: 'research/researcher' },
          { libraryId: 'writing/writer' },
          { agentId: '00000000-0000-4000-8000-000000000003' },
        ],
      },
      deps,
    )
    expect(result.status).toBe('success')
    if (result.status !== 'success') return
    expect(result.members.map((m) => m.name)).toEqual(['Researcher', 'Writer', 'Critic'])
    expect(result.members[0]!.enabledBefore).toBe(true) // 已启用 → 复用
    expect(result.members[1]!.enabledBefore).toBe(false) // 未启用 → 自动启用
    expect(result.members[1]!.agentId).toBe('00000000-0000-4000-8000-000000000099')
    expect(result.engineUsed).toBe('test-engine')
    expect(validateFlowTopology(result.flowData).ok).toBe(true)
  })

  it('fails roster when library entry is unknown', async () => {
    const result = await composeAgentPlan(
      { task: 't', selections: [{ libraryId: 'x/y' }] },
      makeDeps(),
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') {
      expect(result.stage).toBe('roster')
      expect(result.error).toContain('库中未找到')
    }
  })

  it('fails roster when agent id is unknown', async () => {
    const result = await composeAgentPlan(
      { task: 't', selections: [{ agentId: '00000000-0000-4000-8000-0000000000ff' }] },
      makeDeps(),
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') expect(result.error).toContain('不存在')
  })

  it('repair round rescues an invalid first plan', async () => {
    let call = 0
    const deps = makeDeps({
      getLibraryEntry: () => libEntry('research/researcher', 'Researcher'),
      callEngine: async () => {
        call++
        if (call === 1) return { text: '{"title":"缺字段"}', engineUsed: 'e' }
        return {
          text: JSON.stringify(
            planJson({ stages: [{ agentKey: 'a1', label: '干', role: 'r', task: 't' }] }),
          ),
          engineUsed: 'e',
        }
      },
    })
    const result = await composeAgentPlan(
      { task: 't', selections: [{ libraryId: 'research/researcher' }] },
      deps,
    )
    expect(result.status).toBe('success')
    if (result.status === 'success') expect(result.repairRounds).toBe(1)
  })

  it('repair round rescues out-of-roster keys', async () => {
    let call = 0
    const deps = makeDeps({
      getLibraryEntry: () => libEntry('research/researcher', 'Researcher'),
      callEngine: async () => {
        call++
        if (call === 1)
          return {
            text: JSON.stringify(
              planJson({ stages: [{ agentKey: 'ghost', label: 'X', role: 'r', task: 't' }] }),
            ),
            engineUsed: 'e',
          }
        return {
          text: JSON.stringify(
            planJson({ stages: [{ agentKey: 'a1', label: 'X', role: 'r', task: 't' }] }),
          ),
          engineUsed: 'e',
        }
      },
    })
    const result = await composeAgentPlan(
      { task: 't', selections: [{ libraryId: 'research/researcher' }] },
      deps,
    )
    expect(result.status).toBe('success')
  })

  it('explicitly fails validation after repair budget exhausted', async () => {
    const deps = makeDeps({
      getLibraryEntry: () => libEntry('research/researcher', 'Researcher'),
      callEngine: async () => ({ text: '{"title":"still bad"}', engineUsed: 'e' }),
    })
    const result = await composeAgentPlan(
      { task: 't', selections: [{ libraryId: 'research/researcher' }] },
      deps,
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') {
      expect(result.stage).toBe('validation')
      expect(result.repairRounds).toBe(1)
      expect(result.validationErrors!.length).toBeGreaterThan(0)
    }
  })

  it('fails when feedback lacks a valid previousPlan', async () => {
    const result = await composeAgentPlan(
      {
        task: 't',
        selections: [{ libraryId: 'x' }],
        feedback: '更快',
        previousPlan: { broken: true },
      },
      makeDeps({ getLibraryEntry: () => libEntry('x/y', 'Y') }),
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') expect(result.stage).toBe('roster')
  })

  it('optimization round passes feedback into the engine prompt', async () => {
    const seen: { role: string; content: string }[][] = []
    const singleStagePlan = planJson({
      stages: [{ agentKey: 'a1', label: '干', role: 'r', task: 't' }],
    })
    const deps = makeDeps({
      getLibraryEntry: () => libEntry('research/researcher', 'Researcher'),
      callEngine: async (_e, messages) => {
        seen.push(messages)
        return { text: JSON.stringify(singleStagePlan), engineUsed: 'e' }
      },
    })
    const result = await composeAgentPlan(
      {
        task: 't',
        selections: [{ libraryId: 'research/researcher' }],
        feedback: '加一道复审',
        previousPlan: planJson(),
      },
      deps,
    )
    expect(result.status).toBe('success')
    const user = seen[0]!.find((m) => m.role === 'user')!
    expect(user.content).toContain('加一道复审')
    expect(user.content).toContain('上一轮方案')
  })

  it('engine failure surfaces as llm-stage failure', async () => {
    const deps = makeDeps({
      getLibraryEntry: () => libEntry('research/researcher', 'Researcher'),
      callEngine: async () => {
        throw new Error('claude CLI 不可用')
      },
    })
    const result = await composeAgentPlan(
      { task: 't', selections: [{ libraryId: 'research/researcher' }] },
      deps,
    )
    expect(result.status).toBe('failed')
    if (result.status === 'failed') {
      expect(result.stage).toBe('llm')
      expect(result.error).toContain('claude CLI')
    }
  })

  it('warns when one parallel group swallows four-plus stages (dependency mislabel)', async () => {
    const overParallel = planJson({
      stages: [1, 2, 3, 4].map((i) => ({
        agentKey: 'a1',
        label: `阶段${i}`,
        role: 'r',
        task: 't',
        parallelGroup: 1,
      })),
    })
    const deps = makeDeps({
      getLibraryEntry: () => libEntry('research/researcher', 'Researcher'),
      callEngine: async () => ({ text: JSON.stringify(overParallel), engineUsed: 'e' }),
    })
    const result = await composeAgentPlan(
      { task: 't', selections: [{ libraryId: 'research/researcher' }] },
      deps,
    )
    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.warnings.some((w) => w.message.includes('并行组 1 包含 4 个阶段'))).toBe(true)
    }
  })

  it('dedupes the same library member selected twice', async () => {
    const singleStagePlan = planJson({
      stages: [{ agentKey: 'a1', label: '干', role: 'r', task: 't' }],
    })
    const deps = makeDeps({
      getLibraryEntry: () => libEntry('research/researcher', 'Researcher'),
      findInstantiatedRow: async () => ({ id: '00000000-0000-4000-8000-000000000001' }),
      callEngine: async () => ({ text: JSON.stringify(singleStagePlan), engineUsed: 'e' }),
    })
    const result = await composeAgentPlan(
      {
        task: 't',
        selections: [{ libraryId: 'research/researcher' }, { libraryId: 'research/researcher' }],
      },
      deps,
    )
    expect(result.status).toBe('success')
    if (result.status === 'success') expect(result.members).toHaveLength(1)
  })
})

describe('buildPlanRepairInstruction', () => {
  it('enumerates errors and demands bare JSON', () => {
    const text = buildPlanRepairInstruction(['a: x', 'b: y'])
    expect(text).toContain('1. a: x')
    expect(text).toContain('2. b: y')
    expect(text).toContain('只输出 JSON 本体')
  })
})

// ── AI 点将（/suggest）─────────────────────────────────────────────────────

const LIB = [
  {
    id: 'product/trend-researcher',
    name: 'Trend Researcher',
    emoji: '🔭',
    description: '调研'.repeat(20),
  },
  { id: 'marketing/content-creator', name: 'Content Creator', emoji: '✍️', description: '写文案' },
  { id: 'testing/reality-checker', name: 'Reality Checker', emoji: '🧐', description: '审查' },
]

const ENABLED = [
  // 从库启用的行：应被库条目吸收，不重复出现在池里
  {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Trend Researcher',
    kind: 'claude',
    summary: '调研',
    libraryId: 'product/trend-researcher',
  },
  // 自定义 agent（不在库）：保留进池
  {
    id: '00000000-0000-4000-8000-000000000002',
    name: 'My Custom Bot',
    kind: 'claude',
    summary: '自定义',
    libraryId: null,
  },
]

function makeSuggestDeps(over: Partial<SuggestDeps> = {}): SuggestDeps {
  return {
    callEngine: async () => ({
      text: JSON.stringify({
        picks: [
          { key: 'L1', reason: '市场职能' },
          { key: 'L2', reason: '文案职能' },
        ],
      }),
      engineUsed: 'test-engine',
    }),
    loadEnabledAgents: async () => ENABLED,
    librarySummaries: () => LIB,
    ...over,
  }
}

describe('buildSuggestPool', () => {
  it('merges library + custom agents, deduping library-instantiated rows', () => {
    const pool = buildSuggestPool(LIB, ENABLED)
    const names = pool.map((p) => p.name)
    expect(names).toEqual([
      'Trend Researcher',
      'Content Creator',
      'Reality Checker',
      'My Custom Bot',
    ])
    expect(pool[3]!.key).toBe('E4')
    expect(pool[3]!.selection).toEqual({ agentId: '00000000-0000-4000-8000-000000000002' })
    expect(pool[0]!.selection).toEqual({ libraryId: 'product/trend-researcher' })
  })
})

describe('buildSuggestPrompt', () => {
  it('lists pool keys and the exact count to pick', () => {
    const pool = buildSuggestPool(LIB, ENABLED)
    const { system, user } = buildSuggestPrompt('做发布', pool, 3)
    expect(system).toContain('- L1 | Trend Researcher 🔭')
    expect(system).toContain('- E4 | My Custom Bot')
    expect(system).toContain('点出最适合的 3 员干将')
    expect(user).toContain('做发布')
  })
})

describe('suggestRosterAgents', () => {
  it('maps keys back to real selections with reasons', async () => {
    const result = await suggestRosterAgents({ task: 't', count: 2 }, makeSuggestDeps())
    expect(result.status).toBe('success')
    if (result.status !== 'success') return
    expect(result.picks).toHaveLength(2)
    expect(result.picks[0]!.selection).toEqual({ libraryId: 'product/trend-researcher' })
    expect(result.picks[0]!.reason).toBe('市场职能')
    expect(result.engineUsed).toBe('test-engine')
  })

  it('drops out-of-pool keys but keeps valid picks (surfaced in droppedKeys)', async () => {
    const deps = makeSuggestDeps({
      callEngine: async () => ({
        text: JSON.stringify({
          picks: [
            { key: 'ZZ', reason: '幻觉' },
            { key: 'L3', reason: '审查职能' },
          ],
        }),
        engineUsed: 'e',
      }),
    })
    const result = await suggestRosterAgents({ task: 't', count: 2 }, deps)
    expect(result.status).toBe('success')
    if (result.status !== 'success') return
    expect(result.picks.map((p) => p.name)).toEqual(['Reality Checker'])
    expect(result.droppedKeys).toEqual(['ZZ'])
  })

  it('fails explicitly when every pick references out-of-pool keys', async () => {
    const deps = makeSuggestDeps({
      callEngine: async () => ({
        text: JSON.stringify({ picks: [{ key: 'ZZ', reason: 'x' }] }),
        engineUsed: 'e',
      }),
    })
    const result = await suggestRosterAgents({ task: 't' }, deps)
    expect(result.status).toBe('failed')
    if (result.status === 'failed') {
      expect(result.stage).toBe('validation')
      expect(result.error).toContain('全部无效')
    }
  })

  it('repair round rescues malformed first output', async () => {
    let call = 0
    const deps = makeSuggestDeps({
      callEngine: async () => {
        call++
        if (call === 1) return { text: 'not json at all', engineUsed: 'e' }
        return {
          text: JSON.stringify({ picks: [{ key: 'L2', reason: '文案' }] }),
          engineUsed: 'e',
        }
      },
    })
    const result = await suggestRosterAgents({ task: 't' }, deps)
    expect(result.status).toBe('success')
    if (result.status === 'success') expect(result.repairRounds).toBe(1)
  })

  it('caps picks at the requested count and dedupes same names', async () => {
    const deps = makeSuggestDeps({
      callEngine: async () => ({
        text: JSON.stringify({
          picks: [
            { key: 'L1', reason: 'a' },
            { key: 'L1', reason: 'dup' },
            { key: 'L2', reason: 'b' },
            { key: 'L3', reason: 'c' },
          ],
        }),
        engineUsed: 'e',
      }),
    })
    const result = await suggestRosterAgents({ task: 't', count: 2 }, deps)
    expect(result.status).toBe('success')
    if (result.status === 'success') {
      expect(result.picks.map((p) => p.name)).toEqual(['Trend Researcher', 'Content Creator'])
    }
  })

  it('engine failure surfaces as llm-stage failure', async () => {
    const deps = makeSuggestDeps({
      callEngine: async () => {
        throw new Error('no engine')
      },
    })
    const result = await suggestRosterAgents({ task: 't' }, deps)
    expect(result.status).toBe('failed')
    if (result.status === 'failed') expect(result.stage).toBe('llm')
  })
})
