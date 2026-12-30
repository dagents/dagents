import { describe, it, expect, vi } from 'vitest'
import { executionRegistry, type ExecutionHandle } from '../execution-registry.js'

type FakeHandle = ExecutionHandle & { abortMock: ReturnType<typeof vi.fn> }

/** 造一个可观测的假句柄：abort 时 done 随之 settle（模拟执行站点的收尾）。 */
function fakeHandle(runId: string): FakeHandle {
  let resolveDone!: () => void
  const done = new Promise<void>((r) => {
    resolveDone = r
  })
  const abortMock = vi.fn(() => resolveDone())
  return {
    runId,
    kind: 'workflow-run',
    startedAt: Date.now(),
    abort: abortMock,
    done,
    abortMock,
  } as FakeHandle
}

describe('execution-registry（run 维度索引：进程内 = 控制通道）', () => {
  it('register / getByRun / unregister：注销只移除仍指向本句柄的条目', () => {
    const a = fakeHandle('run-a')
    executionRegistry.register(a)
    expect(executionRegistry.getByRun('run-a')?.runId).toBe('run-a')

    // 同 runId 被新句柄接管后，旧句柄的迟到注销不得清掉新句柄
    const b = fakeHandle('run-a')
    executionRegistry.register(b)
    executionRegistry.unregister(a)
    expect(executionRegistry.getByRun('run-a')).toBe(b)

    executionRegistry.unregister(b)
    expect(executionRegistry.getByRun('run-a')).toBeUndefined()
  })

  it('cancelRun：命中 → abort 并等其 settle；未命中 → found=false', async () => {
    const a = fakeHandle('run-cancel')
    executionRegistry.register(a)
    const result = await executionRegistry.cancelRun('run-cancel', 'test cancel')
    expect(result).toMatchObject({ found: true, settled: true, kind: 'workflow-run' })
    expect(a.abortMock).toHaveBeenCalledWith('test cancel')
    executionRegistry.unregister(a)

    expect(await executionRegistry.cancelRun('run-missing')).toEqual({
      found: false,
      settled: false,
    })
  })

  it('abortAll 触发全部句柄并返回清单（优雅停机用）', () => {
    const a = fakeHandle('run-x')
    const b = fakeHandle('run-y')
    executionRegistry.register(a)
    executionRegistry.register(b)
    expect(executionRegistry.activeCount()).toBeGreaterThanOrEqual(2)
    const handles = executionRegistry.abortAll('test shutdown')
    expect(handles).toHaveLength(2)
    expect(a.abortMock).toHaveBeenCalledWith('test shutdown')
    expect(b.abortMock).toHaveBeenCalledWith('test shutdown')
    executionRegistry.unregister(a)
    executionRegistry.unregister(b)
    expect(executionRegistry.activeCount()).toBe(0)
  })
})
