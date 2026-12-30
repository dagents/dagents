'use client'

/**
 * use-model-readiness —— 「现在能不能跑模型」的一个判定（2026-12-28 产品走查）。
 *
 * 两个来源：`/api/cli-runtimes`（本机 PATH 上有没有可用的 CLI 运行时）与
 * `/api/llm-providers`（有没有配 HTTP 模型服务）。任一就绪 = 能跑；皆无 = LLM /
 * Agent 节点一定在运行时失败。此前这个判定只写在首页的首次运行横幅里，而横幅
 * 可以被「不再提示」关掉——关掉之后，模板对话框还在说「零依赖开箱即跑」。
 * 判定抽到这里，横幅与模板对话框共用一个结论。
 *
 * 检测失败（网关没起来 / 超时）一律按「不知道」处理：宁可少提醒，不误报。
 */
import { useEffect, useState } from 'react'

export interface ModelReadinessReport {
  hasCli: boolean
  hasProvider: boolean
  deployment: 'native' | 'docker'
}

export type ModelReadiness = 'checking' | 'ready' | 'missing' | 'unknown'

interface CliRuntimeLike {
  kind?: string
  available?: boolean
}

interface CliRuntimesEnvelope {
  success?: boolean
  data?: { deployment?: unknown; runtimes?: CliRuntimeLike[] }
}

interface ProviderLike {
  status?: string
}

/** `/api/llm-providers` 的信封：`{ success, data: { providers: [...] } }`。 */
interface ProvidersEnvelope {
  success?: boolean
  data?: { providers?: ProviderLike[] } | ProviderLike[]
}

/** 读一次事实（不缓存——首页横幅与模板对话框各读各的，量很小）。失败即抛。 */
export async function fetchModelReadiness(signal?: AbortSignal): Promise<ModelReadinessReport> {
  const [cliRes, provRes] = await Promise.all([
    fetch('/api/cli-runtimes', signal ? { signal } : undefined)
      .then((r) => r.json() as Promise<CliRuntimesEnvelope>)
      .catch(() => null),
    fetch('/api/llm-providers', signal ? { signal } : undefined)
      .then((r) => r.json() as Promise<ProvidersEnvelope>)
      .catch(() => null),
  ])
  const hasCli = Boolean(
    cliRes?.success &&
    Array.isArray(cliRes.data?.runtimes) &&
    // 字段是 available（2026-09-19 行为测试修正：此前读 r.installed ——
    // 该字段不存在，恒 undefined → 已装 CLI 也误报「未检测到」）
    cliRes.data.runtimes.some((r: CliRuntimeLike) => r.available),
  )
  // provider 清单在 data.providers 里（data 是对象不是数组）——此前按数组读，
  // hasProvider 恒 false：配好 Provider 回到首页，横幅照样说「未配置 LLM Provider」
  // （2026-12-31 产品经理走查第 2 轮 P1-1）。停用的 Provider 不算就绪。
  const providerList = Array.isArray(provRes?.data)
    ? provRes.data
    : (provRes?.data?.providers ?? [])
  const hasProvider = Boolean(
    provRes?.success &&
    Array.isArray(providerList) &&
    providerList.some((p: ProviderLike) => p && typeof p === 'object' && p.status !== 'disabled'),
  )
  return {
    hasCli,
    hasProvider,
    deployment: cliRes?.data?.deployment === 'docker' ? 'docker' : 'native',
  }
}

/** 组件里用：挂载时判一次（连带部署形态——Docker 下的措辞不一样）。 */
export function useModelReadinessReport(): {
  state: ModelReadiness
  deployment: 'native' | 'docker'
} {
  const [state, setState] = useState<ModelReadiness>('checking')
  const [deployment, setDeployment] = useState<'native' | 'docker'>('native')
  useEffect(() => {
    const controller = new AbortController()
    void fetchModelReadiness(controller.signal)
      .then((r) => {
        if (controller.signal.aborted) return
        setDeployment(r.deployment)
        setState(r.hasCli || r.hasProvider ? 'ready' : 'missing')
      })
      .catch(() => {
        if (!controller.signal.aborted) setState('unknown')
      })
    return () => controller.abort()
  }, [])
  return { state, deployment }
}

/** 组件里用：挂载时判一次（只要结论）。 */
export function useModelReadiness(): ModelReadiness {
  return useModelReadinessReport().state
}
