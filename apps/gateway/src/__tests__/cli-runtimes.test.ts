/**
 * CLI 运行时检测路由（routes/cli-runtimes.ts）——部署形态字段（2026-12-26）。
 *
 * 镜像缺省不带任何 CLI；网关跑在容器里时检测的是容器内的 PATH，所以响应
 * 要带 `deployment`，控制台据此说人话（「容器里没有本机 CLI 是正常的」），
 * 而不是让人对着「未安装」纳闷。判定纯函数，不打库。
 */
import { describe, it, expect } from 'vitest'
import { detectDeployment } from '../routes/cli-runtimes.js'
import { app } from '../app.js'
import { SUPPORTED_AGENT_KINDS } from '../lib/agent-kinds.js'

describe('detectDeployment', () => {
  it('显式 DAGENTS_DEPLOYMENT 优先于 /.dockerenv 探测', () => {
    expect(detectDeployment({ DAGENTS_DEPLOYMENT: 'docker' }, () => false)).toBe('docker')
    expect(detectDeployment({ DAGENTS_DEPLOYMENT: 'native' }, () => true)).toBe('native')
  })

  it('没设（或写成别的值）时看 /.dockerenv 在不在', () => {
    expect(detectDeployment({}, () => true)).toBe('docker')
    expect(detectDeployment({}, () => false)).toBe('native')
    expect(detectDeployment({ DAGENTS_DEPLOYMENT: 'k8s' }, () => true)).toBe('docker')
  })

  it('探测函数抛错（极端的文件系统权限）按本机处理，不让路由 500', () => {
    expect(
      detectDeployment({}, () => {
        throw new Error('EACCES')
      }),
    ).toBe('native')
  })
})

describe('GET /api/v1/cli-runtimes', () => {
  it('带 deployment 与受支持 kind 的检测行', async () => {
    const res = await Promise.resolve(app.request('/api/v1/cli-runtimes'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      success: boolean
      data: { deployment: string; runtimes: Array<Record<string, unknown>> }
    }
    expect(body.success).toBe(true)
    expect(['native', 'docker']).toContain(body.data.deployment)
    expect(body.data.runtimes.map((r) => r.kind)).toEqual(SUPPORTED_AGENT_KINDS)
    for (const r of body.data.runtimes) {
      expect(typeof r.available).toBe('boolean')
      // 不在本机 / 容器的 PATH 上就没有路径；在就有
      expect(r.available || r.path === null).toBe(true)
    }
  })
})
