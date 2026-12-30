/**
 * run-error-explain —— 运行失败原因的人话层（2026-12-28 产品走查）。
 *
 *   §1 CLI 没装：spawn ENOENT → 说清「本机没有找到」+ 去 CLI 运行时
 *   §2 登录 / 鉴权：CLI 报的 → 登录；Provider 报的 → 密钥
 *   §3 限流 / 额度 / 超时 / 停滞 / 网络
 *   §4 权限拒绝 / 配置 / 空内容
 *   §5 CLI 异常退出兜底（具体结论优先）、HTTP 状态码、认不出来 → null
 */
import { describe, it, expect } from 'vitest'
import { explainRunError, runErrorTitle, SETTINGS_TAB_HREF } from '@/lib/run-error-explain'

describe('explainRunError', () => {
  it('§1 spawn claude ENOENT → 本机没有找到 claude 命令行，直达 CLI 运行时', () => {
    const ex = explainRunError('spawn claude ENOENT')
    expect(ex).toMatchObject({
      kind: 'cli-missing',
      title: '本机没有找到 {name} 命令行',
      params: { name: 'claude' },
      action: { label: '查看 CLI 运行时', href: SETTINGS_TAB_HREF.runtimes },
    })
    expect(ex?.hint).toContain('{name}')
    expect(explainRunError('Error: spawn openclaw ENOENT')?.params).toEqual({ name: 'openclaw' })
  })

  it('§2 CLI 报的鉴权错（退出码 + stderr 尾）→ 还没登录；Provider 报的 → 密钥无效', () => {
    const cli = explainRunError(
      'claude exited with code 1\n--- claude stderr (tail) ---\nInvalid API key · Please run /login',
    )
    expect(cli).toMatchObject({
      kind: 'cli-login',
      title: '{name} CLI 还没登录，或登录已失效',
      action: { href: SETTINGS_TAB_HREF.runtimes },
    })
    const prov = explainRunError(
      'LLM request failed: HTTP 401 {"error":{"type":"authentication_error"}}',
    )
    expect(prov).toMatchObject({
      kind: 'auth',
      title: '模型服务拒绝了请求：密钥无效或没有权限',
      action: { label: '去设置', href: SETTINGS_TAB_HREF.providers },
    })
  })

  it('§3 限流 / 额度 / 停滞 / 超时 / 网络各归各类', () => {
    expect(explainRunError('HTTP 429 {"error":"rate limit exceeded"}')?.kind).toBe('rate-limit')
    expect(explainRunError('api error [1302] overloaded')?.kind).toBe('rate-limit')
    expect(
      explainRunError('You exceeded your current quota, please check your plan and billing details')
        ?.kind,
    ).toBe('quota')
    expect(explainRunError('claude stalled: no output for 300000ms')?.kind).toBe('cli-stalled')
    expect(explainRunError('claude timed out after 120000ms')?.kind).toBe('timeout')
    expect(explainRunError('LLM HTTP request failed: TypeError: fetch failed')?.kind).toBe(
      'network',
    )
    expect(explainRunError('connect ECONNREFUSED 127.0.0.1:4010')?.kind).toBe('network')
  })

  it('§3b 应答窗口超时是「没人来应答」，不是「模型没响应」（挑刺客户第 3 轮）', () => {
    const e = explainRunError('应答窗口超时：等待人工输入超过 24 小时，运行已收敛为失败')
    expect(e?.kind).toBe('awaiting-timeout')
    expect(e?.title).toBe('应答窗口超时，运行按失败收尾')
    expect(e?.hint).not.toBeNull()
    expect(e?.hint).not.toContain('换个模型')
    expect(e?.action).toBeNull()
  })

  it('§4 权限拒绝 / 配置 / 空内容', () => {
    expect(explainRunError('节点被拒绝：http 节点没有声明 allowedDomains')?.kind).toBe('rejected')
    expect(explainRunError('LLM 节点的 outputSchema 不是合法 JSON——请修正节点配置')?.kind).toBe(
      'config',
    )
    expect(explainRunError('LLM 节点返回空内容（model=gpt）— 请检查上游输入与模型配置')?.kind).toBe(
      'empty-output',
    )
  })

  it('§4b 自定义代码节点抛了异常（产品经理走查第 1 轮 P2-4）：只取第一行当标题，上游 5xx / 超时给「直接重跑」', () => {
    const transient = explainRunError(
      'custom function threw: Error: upstream 503: service unavailable\n    at eval (eval at <anonymous> (node:1:1), <anonymous>:1:7)',
    )
    expect(transient).toMatchObject({
      kind: 'custom-function',
      title: '自定义代码节点抛了异常：{message}',
      params: { message: 'upstream 503: service unavailable' },
    })
    expect(transient?.hint).toMatch(/暂时不可用.*直接重跑/)
    const bug = explainRunError(
      'custom function threw: TypeError: Cannot read properties of undefined',
    )
    expect(bug?.kind).toBe('custom-function')
    expect(bug?.params).toEqual({ message: 'TypeError: Cannot read properties of undefined' })
    expect(bug?.hint).toMatch(/运行期抛了错.*到画布改这个节点/)
    // 紧凑版（卡片历史行用）也认得
    expect(runErrorTitle('custom function threw: Error: boom')?.title).toBe(
      '自定义代码节点抛了异常：{message}',
    )
  })

  it('§5 CLI 异常退出是兜底：没有更具体的线索时才说「异常退出」；HTTP 状态码；认不出来 → null', () => {
    const exit = explainRunError('openclaw exited with code 127\n--- openclaw stderr (tail) ---\n…')
    expect(exit).toMatchObject({
      kind: 'cli-exit',
      title: '{name} CLI 异常退出（退出码 {code}）',
      params: { name: 'openclaw', code: '127' },
      action: { href: SETTINGS_TAB_HREF.runtimes },
    })
    expect(explainRunError('LLM HTTP 503')?.params).toEqual({ status: '503' })
    expect(explainRunError('something went wrong somewhere')).toBeNull()
    expect(explainRunError('')).toBeNull()
    expect(explainRunError(null)).toBeNull()
    expect(explainRunError(undefined)).toBeNull()
  })

  it('runErrorTitle 只要标题与参数；认不出来 null', () => {
    expect(runErrorTitle('spawn claude ENOENT')).toEqual({
      title: '本机没有找到 {name} 命令行',
      params: { name: 'claude' },
    })
    expect(runErrorTitle('mystery')).toBeNull()
  })

  it('深链路径指向设置页真实存在的 tab', () => {
    expect(SETTINGS_TAB_HREF.runtimes).toBe('/settings?tab=runtimes')
    expect(SETTINGS_TAB_HREF.providers).toBe('/settings?tab=keys')
  })
})
