import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  ACTIVITY_BUCKET_COUNT,
  AGENT_KINDS,
  type AgentDto,
  type CatalogAgent,
  type AgentFilters,
  DEFAULT_AGENT_KIND,
  NO_FILTERS,
  UNSUPPORTED_KIND,
  deriveAvailability,
  deriveStatus,
  fetchAgentDetail,
  fetchAgents,
  filterAgents,
  isSupportedKind,
  kindBinary,
  kindLabel,
  mapDtoToCatalogAgent,
  normalizeActivityBuckets,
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
 */

/** One gateway DTO — the complete field set `GET /api/v1/agents[/:id]` sends. */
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
    activity: [],
    status: 'idle',
    availability: 'online',
    summary: '阅读论文并抽取核心论点。',
    flow: null,
    inputSchema: '{pdf_uri}',
    outputSchema: '{summary}',
    created: '2026-07-09T10:00:00Z',
    lastActiveDays: 0,
    runCount: 0,
    failCount: 0,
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

describe('deriveStatus', () => {
  it('keeps the stored lifecycle statuses', () => {
    expect(deriveStatus('running')).toBe('running')
    expect(deriveStatus('queued')).toBe('queued')
    expect(deriveStatus('idle')).toBe('idle')
    expect(deriveStatus('failed')).toBe('failed')
    expect(deriveStatus('paused')).toBe('paused')
    expect(deriveStatus('done')).toBe('done')
  })

  it('reads an unknown or missing value as idle', () => {
    expect(deriveStatus('archived-ish')).toBe('idle')
    expect(deriveStatus('')).toBe('idle')
    expect(deriveStatus(undefined)).toBe('idle')
    expect(deriveStatus(null)).toBe('idle')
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

describe('normalizeActivityBuckets', () => {
  it('always returns exactly the fixed 30-day window', () => {
    expect(normalizeActivityBuckets([])).toHaveLength(ACTIVITY_BUCKET_COUNT)
    expect(normalizeActivityBuckets(undefined)).toHaveLength(ACTIVITY_BUCKET_COUNT)
    expect(normalizeActivityBuckets([{ total: 3, fail: 1 }])).toHaveLength(ACTIVITY_BUCKET_COUNT)
  })

  it('left-aligns the stored buckets and zero-pads the trailing days', () => {
    const buckets = normalizeActivityBuckets([
      { total: 3, fail: 1 },
      { total: 2, ok: 2, fail: 0 },
    ])
    expect(buckets[0]).toEqual({ total: 3, ok: 2, fail: 1 }) // ok derived as total - fail
    expect(buckets[1]).toEqual({ total: 2, ok: 2, fail: 0 }) // stored ok wins
    expect(buckets.slice(2).every((b) => b.total === 0 && b.fail === 0)).toBe(true)
  })

  it('keeps only the most recent 30 when more are stored', () => {
    const raw = Array.from({ length: 40 }, (_, i) => ({ total: i + 1, fail: 0 }))
    const buckets = normalizeActivityBuckets(raw)
    expect(buckets).toHaveLength(ACTIVITY_BUCKET_COUNT)
    expect(buckets[0]!.total).toBe(11) // entries 1..10 dropped
    expect(buckets[29]!.total).toBe(40)
  })

  it('tolerates malformed entries without throwing', () => {
    const buckets = normalizeActivityBuckets([
      null,
      'x',
      { total: 'many', fail: -3 },
      { total: 2.9, fail: 5 },
      {},
    ])
    expect(buckets).toHaveLength(ACTIVITY_BUCKET_COUNT)
    // invalid numbers read as 0; fail never exceeds total; totals are floored
    expect(buckets[0]).toEqual({ total: 0, ok: 0, fail: 0 })
    expect(buckets[1]).toEqual({ total: 2, ok: 0, fail: 2 })
    expect(buckets[2]).toEqual({ total: 0, ok: 0, fail: 0 })
  })
})

describe('mapDtoToCatalogAgent', () => {
  it('maps the agents-row columns 1:1 and pads the activity window', () => {
    const a = mapDtoToCatalogAgent(
      dto({
        activity: [{ total: 4, fail: 1 }],
        runCount: 4,
        failCount: 1,
        concurrency: 2,
        model: 'claude-sonnet-4-5',
      }),
    )
    expect(a.id).toBe('agent-1')
    expect(a.kind).toBe('claude')
    expect(a.rawKind).toBe('claude')
    expect(a.roles).toEqual(['reader', 'analysis'])
    expect(a.skills).toEqual(['agent-reach'])
    expect(a.status).toBe('idle')
    expect(a.availability).toBe('online')
    expect(a.concurrency).toBe(2)
    expect(a.model).toBe('claude-sonnet-4-5')
    expect(a.runCount).toBe(4)
    expect(a.failCount).toBe(1)
    expect(a.activity).toHaveLength(ACTIVITY_BUCKET_COUNT)
    expect(a.activity[0]).toEqual({ total: 4, ok: 3, fail: 1 })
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
        activity: { total: 3 } as unknown as AgentDto['activity'],
        concurrency: 'x' as unknown as number,
        runCount: undefined as unknown as number,
      }),
    )
    expect(a.roles).toEqual([])
    expect(a.skills).toEqual([])
    expect(a.activity).toHaveLength(ACTIVITY_BUCKET_COUNT)
    expect(a.concurrency).toBe(0)
    expect(a.runCount).toBe(0)
  })
})

describe('filterAgents', () => {
  const agents = [
    agent({ id: '1', name: 'a', roles: ['reader'], status: 'running' }),
    agent({ id: '2', name: 'b', kind: 'openclaw', roles: ['coding'], status: 'idle' }),
    agent({ id: '3', name: 'c', kind: 'codex', roles: ['verify'], status: 'failed' }),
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

  it('filters by status', () => {
    const f: AgentFilters = { ...NO_FILTERS, status: 'failed' }
    expect(filterAgents(agents, f)).toEqual([agents[2]])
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
    const f: AgentFilters = { ...NO_FILTERS, kind: UNSUPPORTED_KIND, status: 'failed' }
    expect(filterAgents(agents, f)).toEqual([agents[2]])
    const none: AgentFilters = { ...NO_FILTERS, kind: 'claude', status: 'failed' }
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
