/**
 * run-gate-rejection —— 首页起跑被运行门拒绝时的整份信封（产品经理走查第 1 轮 P1-2）。
 *   §1 权限 400：一句话 + 修法（网关 hint）+ 要改的节点 + 直达画布的链接
 *   §2 拓扑 422：逐条诊断的人话（节点 id 换成画布上的名字）、节点并进 nodes
 *   §3 带 code 的拒绝（预算 402）走 gateway-error-explain，原文降为技术细节
 *   §4 没信封 / 认不出：原文直出；没有要改的节点 → 不给画布链接
 */
import { describe, it, expect } from 'vitest'
import { canvasFixHref, explainRunGateRejection } from '@/lib/run-gate-rejection'

const zh = (k: string, p?: Record<string, string | number>) =>
  p ? k.replace(/\{(\w+)\}/g, (_, x) => String(p[x])) : k

describe('canvasFixHref', () => {
  it('只有一个节点要改 → ?node=<id>（画布直接打开它的检查器）；没有 / 多个 → 画布本身', () => {
    expect(canvasFixHref('f1', ['httpAgentflow_2'])).toBe(
      '/workflows/f1/canvas?node=httpAgentflow_2',
    )
    expect(canvasFixHref('f1', [])).toBe('/workflows/f1/canvas')
    expect(canvasFixHref('f1', ['a', 'b'])).toBe('/workflows/f1/canvas')
    expect(canvasFixHref('a b', ['x y'])).toBe('/workflows/a%20b/canvas?node=x%20y')
  })
})

describe('explainRunGateRejection', () => {
  const label = (id: string): string => ({ httpAgentflow_2: '抓汇率', llm_0: '写稿' })[id] ?? id

  it('§1 权限 400：error 为正文、hint 为修法、nodes 去重并出直达链接', () => {
    const r = explainRunGateRejection({
      flowId: 'flow-1',
      status: 400,
      body: {
        success: false,
        error: '存在未声明 allowedDomains 的 HTTP 节点（网关已启用 enforce 策略）',
        hint: '在节点里声明允许访问的域名，或在设置里把 DAGENTS_HTTP_DOMAIN_POLICY 设为 warn',
        nodes: ['httpAgentflow_2', 'httpAgentflow_2'],
      },
      nodeLabel: label,
      t: zh,
    })
    expect(r.text).toBe('存在未声明 allowedDomains 的 HTTP 节点（网关已启用 enforce 策略）')
    expect(r.hint).toContain('在节点里声明允许访问的域名')
    expect(r.details).toEqual([])
    expect(r.nodes).toEqual(['httpAgentflow_2'])
    // 节点 id 换成画布上的名字（调用方给的 nodeLabel）
    expect(r.nodeText).toBe('要改的节点：抓汇率')
    expect(r.canvasHref).toBe('/workflows/flow-1/canvas?node=httpAgentflow_2')
    expect(r.technical).toBeNull()
  })

  it('§2 拓扑 422：逐条出人话（节点 id → 画布上的名字），定位到的节点并进 nodes', () => {
    const r = explainRunGateRejection({
      flowId: 'flow-2',
      status: 422,
      body: {
        success: false,
        error: 'Flow topology validation failed',
        errors: [
          { code: 'missing-node-type', message: 'node "llm_0" has no type', node: 'llm_0' },
          { code: 'no-start', message: 'flow has no start node' },
        ],
      },
      nodeLabel: label,
      t: zh,
    })
    expect(r.text).toBe('Flow topology validation failed')
    expect(r.hint).toBeNull()
    expect(r.details).toEqual([
      '节点「写稿」没有类型，引擎不知道怎么跑',
      '没有「开始」节点，不知道从哪儿起跑',
    ])
    expect(r.nodes).toEqual(['llm_0'])
    expect(r.nodeText).toBe('要改的节点：写稿')
    expect(r.canvasHref).toBe('/workflows/flow-2/canvas?node=llm_0')
  })

  it('§2b 没有结构化 code 的诊断（权限声明那类）原样给 message；纯字符串的 errors 也接', () => {
    const strings = explainRunGateRejection({
      flowId: 'f',
      status: 422,
      body: { errors: ['bad thing', 42, null] },
      t: zh,
    })
    expect(strings.details).toEqual(['bad thing'])
    const objects = explainRunGateRejection({
      flowId: 'f',
      status: 422,
      body: { errors: [{ message: 'node "x" declares malformed allowedDomains', node: 'x' }] },
      t: zh,
    })
    expect(objects.details).toEqual(['node "x" declares malformed allowedDomains'])
    expect(objects.nodes).toEqual(['x'])
  })

  it('§3 预算 402：走 explainGatewayRejection，读数从 body.budget 取，原文降为技术细节', () => {
    const r = explainRunGateRejection({
      flowId: 'f',
      status: 402,
      body: {
        success: false,
        code: 'budget_exceeded',
        error: '已达今日花费上限（上限 $1.00，已花 $1.20）——新的运行暂停起跑',
        budget: {
          window: 'day',
          limitUsd: 1,
          spentUsd: 1.2,
          resetsAt: '2026-12-30T16:00:00.000Z',
        },
      },
      t: zh,
    })
    expect(r.text).toContain('已达今日花费上限（上限 $1.00，已花 $1.20）')
    expect(r.technical).toContain('已达今日花费上限')
    // 没有要改的节点：不给「去画布修」（那是去改流程的，预算不是流程的问题）
    expect(r.canvasHref).toBeNull()
    expect(r.nodeText).toBeNull()
    expect(r.nodes).toEqual([])
  })

  it('§4 没信封（网关挂了 / 非 JSON）：按 HTTP 状态出一句；hint 空白不算有', () => {
    const none = explainRunGateRejection({ flowId: 'f', status: 502, body: null, t: zh })
    expect(none.text).toBe('运行失败（HTTP 502）')
    expect(none.hint).toBeNull()
    const blank = explainRunGateRejection({
      flowId: 'f',
      status: 400,
      body: { error: 'nope', hint: '   ', nodes: [7] },
      t: zh,
    })
    expect(blank.hint).toBeNull()
    expect(blank.nodes).toEqual([])
    // 没有节点可改 → 不给画布链接（组件测试钉住「预算 402 不出『去画布修』」）
    expect(blank.canvasHref).toBeNull()
  })

  it('没有 flowId（理论上不该发生）→ 不出链接而不是拼出 /workflows//canvas', () => {
    const r = explainRunGateRejection({
      flowId: '',
      status: 400,
      body: { error: 'x', nodes: ['n'] },
      t: zh,
    })
    expect(r.canvasHref).toBeNull()
  })
})
