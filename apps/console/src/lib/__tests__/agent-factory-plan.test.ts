import { describe, it, expect, beforeEach } from 'vitest'
import {
  EXAMPLE_TASKS,
  FACTORY_STORAGE_KEY,
  MAX_ROSTER,
  SHUFFLE_COUNT,
  SQUAD_PRESETS,
  addRosterPicks,
  agentToPick,
  drawRandomPicks,
  libraryEntryToPick,
  loadPersistedState,
  parsePersistedState,
  pruneStalePicks,
  resolvePreset,
  rosterSelections,
  savePersistedState,
  serializePersistedState,
  suggestPicksToRoster,
  toRoster,
  toggleRosterPick,
  type Roster,
  type RosterPick,
} from '@/lib/agent-factory-plan'
import type { AgentLibraryEntrySummary } from '@/lib/agent-library'

/** 智能体工厂纯逻辑：圈选篮的封顶 / 去重 / 增删 / 失效剔除 / 推荐阵容解析 / 记忆校验。 */

const entry = (id: string, name = id): AgentLibraryEntrySummary => ({
  id,
  division: 'marketing',
  name,
  description: '',
  emoji: '🧪',
  color: null,
  vibe: null,
  tools: null,
  sizeBytes: 0,
})

const libPick = (n: number): RosterPick => libraryEntryToPick(entry(`p${n}`, `成员 ${n}`))
const agtPick = (n: number): RosterPick => agentToPick({ id: `agt-${n}`, name: `Agent ${n}` })
const fullRoster = (): Roster =>
  toRoster(Array.from({ length: MAX_ROSTER + 3 }, (_, i) => libPick(i)))
const names = (roster: Roster): string[] => [...roster.values()].map((p) => p.name)

describe('名单项 → 圈选篮映射', () => {
  it('人格库条目与已启用 agent 各自铸出稳定去重键（lib: / agt:）', () => {
    expect(libraryEntryToPick(entry('marketing/content-creator', 'Content Creator'))).toEqual({
      selKey: 'lib:marketing/content-creator',
      kind: 'library',
      id: 'marketing/content-creator',
      name: 'Content Creator',
      emoji: '🧪',
    })
    expect(agentToPick({ id: 'a1', name: 'Local Agent' })).toEqual({
      selKey: 'agt:a1',
      kind: 'agents',
      id: 'a1',
      name: 'Local Agent',
      emoji: null,
    })
  })

  it('AI 点将结果按 selection 形状分流到库 / agent', () => {
    const picks = suggestPicksToRoster([
      {
        selection: { libraryId: 'design/ui-designer' },
        name: 'UI Designer',
        emoji: '🎨',
        reason: 'r1',
      },
      { selection: { agentId: 'agt-9' }, name: 'Local Agent', emoji: null, reason: 'r2' },
    ])
    expect(picks.map((p) => p.selKey)).toEqual(['lib:design/ui-designer', 'agt:agt-9'])
    expect(picks.map((p) => p.kind)).toEqual(['library', 'agents'])
  })

  it('阵容 → compose 圈选载荷：库成员给 libraryId，agent 给 agentId', () => {
    const roster = toRoster([libPick(1), agtPick(2)])
    expect(rosterSelections(roster)).toEqual([{ libraryId: 'p1' }, { agentId: 'agt-2' }])
  })
})

describe('toRoster（封顶 + 去重）', () => {
  it(`超过 ${MAX_ROSTER} 员截到上限`, () => {
    const roster = fullRoster()
    expect(roster.size).toBe(MAX_ROSTER)
    expect(names(roster)[0]).toBe('成员 0')
    expect(names(roster).at(-1)).toBe(`成员 ${MAX_ROSTER - 1}`)
  })

  it('同 selKey 只留首条，去重腾出的名额由后面的成员补上', () => {
    const dup = { ...libPick(1), name: '重复条目（应被丢弃）' }
    const items = [libPick(1), dup, ...Array.from({ length: MAX_ROSTER }, (_, i) => libPick(i + 2))]
    const roster = toRoster(items)
    expect(roster.size).toBe(MAX_ROSTER)
    expect(roster.get('lib:p1')?.name).toBe('成员 1')
    expect(names(roster).includes('重复条目（应被丢弃）')).toBe(false)
  })

  it('库成员与已启用 agent 的 id 相同也不冲突（键前缀区分）', () => {
    const roster = toRoster([
      libraryEntryToPick(entry('x', '库')),
      agentToPick({ id: 'x', name: 'agent' }),
    ])
    expect(roster.size).toBe(2)
  })
})

describe('toggleRosterPick（点选 / 取消点选）', () => {
  it('不在阵容 → 加入', () => {
    const roster = toggleRosterPick(new Map(), libPick(1))
    expect(names(roster)).toEqual(['成员 1'])
  })

  it('已在阵容 → 移除', () => {
    const roster = toggleRosterPick(toRoster([libPick(1), libPick(2)]), libPick(1))
    expect(names(roster)).toEqual(['成员 2'])
  })

  it('阵容已满 → 不加入，且返回同一引用（React 跳过重渲染）', () => {
    const full = fullRoster()
    const next = toggleRosterPick(full, libPick(99))
    expect(next).toBe(full)
    expect(next.size).toBe(MAX_ROSTER)
  })

  it('满员时移除一员后再点仍可加入（纯函数不改动入参）', () => {
    const full = fullRoster()
    toggleRosterPick(full, libPick(0))
    expect(full.size).toBe(MAX_ROSTER)
    const afterRemove = toggleRosterPick(full, libPick(0))
    expect(afterRemove.size).toBe(MAX_ROSTER - 1)
    expect(toggleRosterPick(afterRemove, libPick(99)).size).toBe(MAX_ROSTER)
  })
})

describe('addRosterPicks（批量加人）', () => {
  it('跳过已在阵容的成员，其余按序加入', () => {
    const { roster, added } = addRosterPicks(toRoster([libPick(1)]), [
      libPick(1),
      libPick(2),
      libPick(3),
    ])
    expect(added).toBe(2)
    expect(names(roster)).toEqual(['成员 1', '成员 2', '成员 3'])
  })

  it('加到上限即停，added 是真实新增数', () => {
    const nearFull = toRoster(Array.from({ length: MAX_ROSTER - 1 }, (_, i) => libPick(i)))
    const { roster, added } = addRosterPicks(nearFull, [libPick(50), libPick(51), libPick(52)])
    expect(added).toBe(1)
    expect(roster.size).toBe(MAX_ROSTER)
    expect(roster.has('lib:p50')).toBe(true)
    expect(roster.has('lib:p51')).toBe(false)
  })

  it('一个都没加到 → 返回原引用', () => {
    const roster = toRoster([libPick(1)])
    expect(addRosterPicks(roster, [libPick(1)])).toEqual({ roster, added: 0 })
  })
})

describe('pruneStalePicks（记忆里的失效成员剔除）', () => {
  it('库中已不存在的人格成员被剔除，仍在库的与已启用 agent 保留', () => {
    const roster = toRoster([libPick(1), libPick(2), agtPick(3)])
    const pruned = pruneStalePicks(roster, new Set(['p2', 'other']))
    expect(names(pruned)).toEqual(['成员 2', 'Agent 3'])
  })

  it('库为空 → 人格成员全剔，agent 成员不受影响', () => {
    const pruned = pruneStalePicks(toRoster([libPick(1), agtPick(2)]), new Set())
    expect(names(pruned)).toEqual(['Agent 2'])
  })

  it('没有失效成员 → 返回同一引用', () => {
    const roster = toRoster([libPick(1), agtPick(2)])
    expect(pruneStalePicks(roster, new Set(['p1']))).toBe(roster)
  })
})

describe('resolvePreset（推荐阵容按库 id 解析）', () => {
  it('命中的按 preset 顺序成军，缺员计数', () => {
    const preset = {
      id: 'p',
      label: '测试组',
      emoji: '🧪',
      members: ['a/one', 'a/missing', 'a/two'],
    }
    const { picks, missing } = resolvePreset(preset, [entry('a/two', '二'), entry('a/one', '一')])
    expect(picks.map((p) => p.name)).toEqual(['一', '二'])
    expect(missing).toBe(1)
  })

  it('全部命中 → missing 为 0，条目带库 id / 名字 / emoji', () => {
    const preset = { id: 'p', label: '测试组', emoji: '🧪', members: ['a/one'] }
    const { picks, missing } = resolvePreset(preset, [entry('a/one', '一')])
    expect(missing).toBe(0)
    expect(picks).toEqual([
      { selKey: 'lib:a/one', kind: 'library', id: 'a/one', name: '一', emoji: '🧪' },
    ])
  })

  it('内置推荐阵容的成员 id 都是库寻址键（division/slug），label 是 i18n 键', () => {
    expect(SQUAD_PRESETS.length).toBeGreaterThan(0)
    for (const preset of SQUAD_PRESETS) {
      expect(preset.members.length).toBeGreaterThan(0)
      for (const id of preset.members) expect(id).toMatch(/^[a-z-]+\/[a-z0-9-]+$/)
    }
    expect(new Set(SQUAD_PRESETS.map((p) => p.label)).size).toBe(SQUAD_PRESETS.length)
  })
})

describe('drawRandomPicks（随便点将）', () => {
  const pool = [libPick(1), libPick(2), libPick(3), libPick(4), libPick(5)]

  it('不重复抽已在阵容的成员，最多补 SHUFFLE_COUNT 员；注入随机数即确定', () => {
    const roster = toRoster([libPick(1), libPick(2)])
    const drawn = drawRandomPicks(pool, roster, SHUFFLE_COUNT, () => 0)
    expect(drawn).toHaveLength(SHUFFLE_COUNT)
    // 候选 [3,4,5] 经 random=0 的 Fisher–Yates：swap(2,0) → swap(1,0)
    expect(drawn.map((p) => p.selKey)).toEqual(['lib:p4', 'lib:p5', 'lib:p3'])
  })

  it('候选不足时有多少抽多少；全员已入选返回空', () => {
    expect(drawRandomPicks(pool, toRoster([libPick(1)]), SHUFFLE_COUNT, () => 0)).toHaveLength(
      SHUFFLE_COUNT,
    )
    expect(drawRandomPicks(pool, toRoster(pool), SHUFFLE_COUNT, () => 0)).toEqual([])
  })

  it('洗牌只动候选副本，不改入参顺序', () => {
    drawRandomPicks(pool, new Map(), SHUFFLE_COUNT, () => 0)
    expect(pool.map((p) => p.selKey)).toEqual(['lib:p1', 'lib:p2', 'lib:p3', 'lib:p4', 'lib:p5'])
  })
})

describe('阵容记忆（dagents.factory.v1）', () => {
  beforeEach(() => window.localStorage.clear())

  it('序列化 → 解析往返无损', () => {
    const state = { task: '发布策划', picked: [libPick(1), agtPick(2)] }
    expect(parsePersistedState(serializePersistedState(state))).toEqual(state)
  })

  it('空值 / 非 JSON / 形状不对一律当作没有记忆', () => {
    expect(parsePersistedState(null)).toBeNull()
    expect(parsePersistedState('')).toBeNull()
    expect(parsePersistedState('{oops')).toBeNull()
    expect(parsePersistedState('[]')).toBeNull()
    expect(parsePersistedState('{}')).toBeNull()
    expect(parsePersistedState(JSON.stringify({ task: 1, picked: [] }))).toBeNull()
    expect(parsePersistedState(JSON.stringify({ task: 't', picked: 'x' }))).toBeNull()
  })

  it('坏条目被丢弃、selKey 由 kind + id 重铸、emoji 归一，任务照常恢复', () => {
    const raw = JSON.stringify({
      task: '保留的任务',
      picked: [
        { selKey: 'lib:forged', kind: 'library', id: 'a/one', name: '一', emoji: '🎨' },
        { kind: 'agents', id: 'agt-1', name: '本地 Agent' },
        { kind: 'daemon', id: 'd/1', name: '未知来源' },
        { kind: 'library', name: '缺 id' },
        { kind: 'library', id: 'a/noname' },
        'garbage',
        null,
      ],
    })
    expect(parsePersistedState(raw)).toEqual({
      task: '保留的任务',
      picked: [
        { selKey: 'lib:a/one', kind: 'library', id: 'a/one', name: '一', emoji: '🎨' },
        { selKey: 'agt:agt-1', kind: 'agents', id: 'agt-1', name: '本地 Agent', emoji: null },
      ],
    })
  })

  it('记忆超过上限 / 含重复 → 封顶去重', () => {
    const picked = [...Array.from({ length: MAX_ROSTER + 5 }, (_, i) => libPick(i)), libPick(0)]
    const state = parsePersistedState(serializePersistedState({ task: 't', picked }))
    expect(state?.picked).toHaveLength(MAX_ROSTER)
  })

  it('load / save 走 localStorage，键名固定', () => {
    expect(loadPersistedState()).toBeNull()
    savePersistedState({ task: '发布策划', picked: [libPick(7)] })
    expect(window.localStorage.getItem(FACTORY_STORAGE_KEY)).toBe(
      serializePersistedState({ task: '发布策划', picked: [libPick(7)] }),
    )
    expect(loadPersistedState()).toEqual({ task: '发布策划', picked: [libPick(7)] })
  })
})

describe('静态表', () => {
  it('示例任务是去重的非空 i18n 键', () => {
    expect(EXAMPLE_TASKS.length).toBeGreaterThan(0)
    expect(new Set(EXAMPLE_TASKS).size).toBe(EXAMPLE_TASKS.length)
    for (const task of EXAMPLE_TASKS) expect(task.trim().length).toBeGreaterThan(0)
  })
})
