import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  AGENT_KINDS,
  type AgentDto,
  type CatalogAgent,
  type AgentFilters,
  DEFAULT_AGENT_KIND,
  NO_FILTERS,
  UNSUPPORTED_KIND,
  deriveAvailability,
  fetchAgentDetail,
  fetchAgents,
  filterAgents,
  isSupportedKind,
  kindBinary,
  kindLabel,
  mapDtoToCatalogAgent,
  resolveKind,
} from './agents-catalog'

/**
 * Pure-mapper unit tests for the agents catalogue.
 *
 * These target the domain logic that turns gateway DTOs into the catalogue
 * model — no network (fetch is stubbed), no React, no DB. The 2026-11 contract
 * is pinned here: the agent object is the `agents` row's own columns, kinds
 * are `claude` / `openclaw`, and legacy rows with a retired kind surface as
 * the explicit unsupported marker (never normalised into a runnable kind).
 * 2026-11-30：daemon 时代的 `status` / `activity` 列不再映射（见
 * `DAEMON_ERA_WIRE_FIELDS`）。
 */

/** The daemon-era columns the gateway STILL sends on every agent but never
 *  updates (`status` is always idle, `activity` always empty in practice —
 *  the values here are deliberately non-zero so "ignored" is observable). */
const DAEMON_ERA_WIRE_FIELDS = {
  status: 'running',
  activity: [{ total: 4, ok: 3, fail: 1 }],
  runCount: 4,
  failCount: 1,
}

/** One gateway DTO — the fields the console reads off `GET /api/v1/agents[/:id]`
 *  (the wire shape also carries `DAEMON_ERA_WIRE_FIELDS`). */
function dto(overrides: Partial<AgentDto> = {}): AgentDto {
  return {
    id: 'agent-1',
    name: 'reader-04',
    kind: 'claude',
    roles: ['reader', 'analysis'],
    instructions: '阅读论文并抽取核心论点。',
    skills: ['agent-reach'],
    visibility: 'workspace',
    concurrency: 1,
    model: '',
    runtime: '',
    owner: 'local',
    availability: 'online',
    summary: '阅读论文并抽取核心论点。',
    flow: null,
    inputSchema: '{pdf_uri}',
    outputSchema: '{summary}',
    created: '2026-07-09T10:00:00Z',
    lastActiveDays: 0,
    capability: {
      summary: '阅读论文并抽取核心论点。',
      tags: ['reader', 'analysis'],
      inputSchema: '{pdf_uri}',
      outputSchema: '{summary}',
    },
    ...overrides,
  }
}

function agent(overrides: Partial<AgentDto> = {}): CatalogAgent {
  return mapDtoToCatalogAgent(dto(overrides))
}

describe('kind catalogue', () => {
  it('lists exactly the two kinds the platform can run, each with a binary', () => {
    expect(AGENT_KINDS.map((m) => m.kind)).toEqual(['claude', 'openclaw'])
    for (const m of AGENT_KINDS) expect(m.binary.length).toBeGreaterThan(0)
    expect(DEFAULT_AGENT_KIND).toBe('claude')
  })

  it('isSupportedKind mirrors the gateway whitelist (case-sensitive, own property)', () => {
    expect(isSupportedKind('claude')).toBe(true)
    expect(isSupportedKind('openclaw')).toBe(true)
    // Retired adapter kinds, the legacy non-CLI kinds, and look-alikes.
    for (const k of [
      'codex',
      'qwen',
      'copilot',
      'gemini',
      'prompt',
      'remote',
      'Claude',
      'claude ',
      'toString',
      'constructor',
    ]) {
      expect(isSupportedKind(k)).toBe(false)
    }
    expect(isSupportedKind(undefined)).toBe(false)
    expect(isSupportedKind(42)).toBe(false)
  })
})

describe('resolveKind', () => {
  it('passes supported kinds through', () => {
    expect(resolveKind('claude')).toBe('claude')
    expect(resolveKind('openclaw')).toBe('openclaw')
  })

  it('maps every other stored kind to the explicit unsupported marker — never a runnable kind', () => {
    expect(resolveKind('codex')).toBe(UNSUPPORTED_KIND)
    expect(resolveKind('qwen')).toBe(UNSUPPORTED_KIND)
    expect(resolveKind('gemini')).toBe(UNSUPPORTED_KIND)
    expect(resolveKind('something-new')).toBe(UNSUPPORTED_KIND)
    // The legacy non-CLI kinds are no longer runnable either.
    expect(resolveKind('prompt')).toBe(UNSUPPORTED_KIND)
    expect(resolveKind('remote')).toBe(UNSUPPORTED_KIND)
    expect(resolveKind('')).toBe(UNSUPPORTED_KIND)
    expect(resolveKind(undefined)).toBe(UNSUPPORTED_KIND)
    expect(resolveKind(null)).toBe(UNSUPPORTED_KIND)
  })

  it('kindLabel / kindBinary: catalogue label for supported kinds, neutral text otherwise', () => {
    expect(kindLabel('claude')).toBe('Claude')
    expect(kindLabel('openclaw')).toBe('OpenClaw')
    expect(kindLabel(UNSUPPORTED_KIND)).toBe('不支持的类型')
    expect(kindBinary('claude')).toBe('claude')
    expect(kindBinary('openclaw')).toBe('openclaw')
    expect(kindBinary(UNSUPPORTED_KIND)).toBe('')
  })
})

describe('deriveAvailability', () => {
  it('only an explicit online reads online — presence is never invented', () => {
    expect(deriveAvailability('online')).toBe('online')
    expect(deriveAvailability('offline')).toBe('offline')
    expect(deriveAvailability('draining')).toBe('offline')
    expect(deriveAvailability('')).toBe('offline')
    expect(deriveAvailability(undefined)).toBe('offline')
  })
})

describe('mapDtoToCatalogAgent', () => {
  it('maps the agents-row columns 1:1', () => {
    const a = mapDtoToCatalogAgent(
      dto({
        concurrency: 2,
        model: 'claude-sonnet-4-5',
      }),
    )
    expect(a.id).toBe('agent-1')
    expect(a.kind).toBe('claude')
    expect(a.rawKind).toBe('claude')
    expect(a.roles).toEqual(['reader', 'analysis'])
    expect(a.skills).toEqual(['agent-reach'])
    expect(a.availability).toBe('online')
    expect(a.concurrency).toBe(2)
    expect(a.model).toBe('claude-sonnet-4-5')
  })

  it('ignores the daemon-era status / activity columns the wire still carries', () => {
    // 2026-11-30：网关从不更新这几列；控制台不再读，映射结果上没有这些键
    const wire = { ...dto(), ...DAEMON_ERA_WIRE_FIELDS } as AgentDto
    const a = mapDtoToCatalogAgent(wire)
    expect(a).not.toHaveProperty('status')
    expect(a).not.toHaveProperty('activity')
    expect(a).not.toHaveProperty('runCount')
    expect(a).not.toHaveProperty('failCount')
    // 其余列照常映射
    expect(a.id).toBe('agent-1')
    expect(a.availability).toBe('online')
    expect(a.concurrency).toBe(1)
  })

  it('renders a legacy row whose kind is retired: unsupported marker + raw kind kept', () => {
    const a = mapDtoToCatalogAgent(dto({ kind: 'codex', availability: 'offline' }))
    expect(a.kind).toBe(UNSUPPORTED_KIND)
    expect(a.rawKind).toBe('codex')
    expect(a.availability).toBe('offline')
    // Everything else on the row is intact — the row is not dropped or rewritten.
    expect(a.name).toBe('reader-04')
    expect(a.roles).toEqual(['reader', 'analysis'])
  })

  it('coerces malformed JSONB shapes instead of throwing', () => {
    const a = mapDtoToCatalogAgent(
      dto({
        roles: 'not-an-array' as unknown as string[],
        skills: null as unknown as string[],
        concurrency: 'x' as unknown as number,
      }),
    )
    expect(a.roles).toEqual([])
    expect(a.skills).toEqual([])
    expect(a.concurrency).toBe(0)
  })
})

describe('filterAgents', () => {
  const agents = [
    agent({ id: '1', name: 'a', roles: ['reader'] }),
    agent({ id: '2', name: 'b', kind: 'openclaw', roles: ['coding'] }),
    agent({ id: '3', name: 'c', kind: 'codex', roles: ['verify'] }),
  ]

  it('returns all when no filters set', () => {
    expect(filterAgents(agents, NO_FILTERS)).toHaveLength(3)
  })

  it('filters by supported kind (single-select)', () => {
    const f: AgentFilters = { ...NO_FILTERS, kind: 'claude' }
    expect(filterAgents(agents, f)).toEqual([agents[0]])
    const g: AgentFilters = { ...NO_FILTERS, kind: 'openclaw' }
    expect(filterAgents(agents, g)).toEqual([agents[1]])
  })

  it('the unsupported fallback chip gathers legacy rows of any retired kind', () => {
    const f: AgentFilters = { ...NO_FILTERS, kind: UNSUPPORTED_KIND }
    expect(filterAgents(agents, f)).toEqual([agents[2]])
  })

  it('has no status filter — the filter model carries kind / role / q only', () => {
    // 2026-11-30：状态筛选随生命周期状态模型退役
    expect(Object.keys(NO_FILTERS).sort()).toEqual(['kind', 'q', 'role'])
  })

  it('filters by role', () => {
    const f: AgentFilters = { ...NO_FILTERS, role: 'coding' }
    expect(filterAgents(agents, f)).toEqual([agents[1]])
  })

  it('free-text matches name / id / the raw stored kind (legacy rows stay findable)', () => {
    expect(filterAgents(agents, { ...NO_FILTERS, q: 'codex' })).toEqual([agents[2]])
    expect(filterAgents(agents, { ...NO_FILTERS, q: 'openclaw' })).toEqual([agents[1]])
    expect(filterAgents(agents, { ...NO_FILTERS, q: 'b' })).toEqual([agents[1]])
    expect(filterAgents(agents, { ...NO_FILTERS, q: '3' })).toEqual([agents[2]])
  })

  it('combines filters with AND', () => {
    const f: AgentFilters = { ...NO_FILTERS, kind: UNSUPPORTED_KIND, role: 'verify' }
    expect(filterAgents(agents, f)).toEqual([agents[2]])
    const none: AgentFilters = { ...NO_FILTERS, kind: 'claude', role: 'coding' }
    expect(filterAgents(agents, none)).toEqual([])
  })
})

describe('fetch wrappers', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  function stubEnvelope(payload: unknown, status = 200): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ success: true, data: payload }), {
          status,
          headers: { 'content-type': 'application/json' },
        }),
    )
    globalThis.fetch = fetchMock as unknown as typeof globalThis.fetch
    return fetchMock
  }

  it('fetchAgents maps every list row and forwards `truncated`', async () => {
    const fetchMock = stubEnvelope({
      agents: [dto(), dto({ id: 'agent-2', kind: 'qwen' })],
      truncated: true,
    })
    const { agents, truncated } = await fetchAgents()
    // apiFetch: the list path + the default `cache: 'no-store'`
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/agents')
    expect((fetchMock.mock.calls[0]![1] as RequestInit).cache).toBe('no-store')
    expect(truncated).toBe(true)
    expect(agents.map((a) => a.kind)).toEqual(['claude', UNSUPPORTED_KIND])
    expect(agents[1]!.rawKind).toBe('qwen')
  })

  it('fetchAgentDetail unwraps { data: { agent } } into one catalogue agent', async () => {
    const fetchMock = stubEnvelope({ agent: dto({ id: 'agent-9', kind: 'openclaw' }) })
    const a = await fetchAgentDetail('agent-9')
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/agents/agent-9')
    expect(a.id).toBe('agent-9')
    expect(a.kind).toBe('openclaw')
  })

  it('a non-2xx upstream rejects with the (status) message the detail page keys off', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: false, error: 'agent not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })) as typeof globalThis.fetch
    const err = await fetchAgentDetail('missing').catch((e: unknown) => e)
    expect((err as Error).message).toMatch(/agent detail failed \(404\)/)
  })
})
