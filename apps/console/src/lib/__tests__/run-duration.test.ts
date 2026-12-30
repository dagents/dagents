/**
 * 运行总耗时的单源（2026-12-28 产品走查）：`runDurationMsOf` / `runDurationOf`。
 *
 * 此前画布上两本账——顶栏用浏览器墙钟（含轮询延迟），结果面板用 spans 时间窗，
 * 同一次失败运行两个耗时。现在网关的 runs.duration_ms 优先，退回时间窗；展示统一
 * 走 formatDuration（与运行列表 / 运行现场页同一种写法）。
 */
import { describe, it, expect } from 'vitest'
import { runDurationMsOf, runDurationOf } from '@/lib/node-spans'
import { formatDuration } from '@/lib/format'

const T0 = Date.parse('2026-12-28T10:00:00.000Z')
const at = (offsetMs: number): string => new Date(T0 + offsetMs).toISOString()

const spans = [
  { startedAt: at(0), finishedAt: at(4_000) },
  { startedAt: at(3_000), finishedAt: at(9_500) },
  // 没写完的节点（在途 / 被中止）：只有 startedAt
  { startedAt: at(9_000), finishedAt: null },
]

describe('runDurationMsOf', () => {
  it('网关报了 runDurationMs 就用它（与运行列表 / 现场页同一个数），不自己拼 spans', () => {
    expect(runDurationMsOf(spans, 11_000)).toBe(11_000)
  })

  it('没有（在途 / 老网关 / 0）→ 退回 spans 时间窗 max − min', () => {
    expect(runDurationMsOf(spans, null)).toBe(9_500)
    expect(runDurationMsOf(spans, undefined)).toBe(9_500)
    expect(runDurationMsOf(spans, 0)).toBe(9_500)
  })

  it('算不出来就是 null：没有 spans、没有时间戳、或只有同一个时刻', () => {
    expect(runDurationMsOf([], 12_000)).toBe(12_000)
    expect(runDurationMsOf([], null)).toBeNull()
    expect(runDurationMsOf([{ startedAt: null, finishedAt: null }], null)).toBeNull()
    expect(runDurationMsOf([{ startedAt: at(0), finishedAt: at(0) }], null)).toBeNull()
    // 坏时间戳不当 0 算（否则会把窗口拉到 1970 年）
    expect(
      runDurationMsOf(
        [
          { startedAt: 'not a date', finishedAt: null },
          { startedAt: at(0), finishedAt: at(2_000) },
        ],
        null,
      ),
    ).toBe(2_000)
  })
})

describe('runDurationOf（信封入口）', () => {
  it('非 ok / null 信封 → null；ok 信封按单源取', () => {
    expect(runDurationOf(null)).toBeNull()
    expect(runDurationOf({ ok: false, spans: [], runDurationMs: 5 })).toBeNull()
    expect(
      runDurationOf({
        ok: true,
        spans: [{ startedAt: at(0), finishedAt: at(3_000) }],
        runDurationMs: null,
      }),
    ).toBe(3_000)
  })
})

describe('展示：formatDuration 是唯一写法', () => {
  it('秒 / 分钟一级，不再出现「753.2s」或「12m 5s」两种写法', () => {
    expect(formatDuration(runDurationMsOf(spans, 9_500)!)).toBe('9.5s')
    expect(formatDuration(runDurationMsOf(spans, 753_200)!)).toBe('12.6m')
  })
})
