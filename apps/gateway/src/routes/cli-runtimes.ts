/**
 * CLI Runtime detection route — scans the gateway host's PATH for the CLI
 * binaries of the supported agent kinds (claude, openclaw) so the console can
 * show real install status instead of a hardcoded "未配置".
 *
 * GET /api/v1/cli-runtimes → { success, data: { deployment, runtimes: [{ kind, binary, available, path }] } }
 *
 * Detection is intentionally cheap (each `which` call is ~1–5ms). The result
 * is cached in-process for 60s to avoid re-scanning on every page refresh.
 * 2026-11：随未验证适配器一并收敛到两个受支持 kind（与 lib/agent-kinds 同源）。
 *
 * 2026-12-26：响应带 `deployment`（native | docker）——网关跑在容器里时，
 * 这里的检测针对的是**容器内**的 PATH，不是用户电脑上的：镜像缺省不带任何
 * CLI（Provider 模式即可用），控制台据这个字段给出不同的指引，而不是让人
 * 对着「未安装」纳闷。判定：显式 `DAGENTS_DEPLOYMENT=docker|native` 优先，
 * 否则看 `/.dockerenv` 是否存在。
 */
import { Hono } from 'hono'
import { execSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { SUPPORTED_AGENT_KINDS } from '../lib/agent-kinds.js'
import type { AgentType } from '@dagents/contracts'

/** 网关的部署形态。 */
export type DeploymentKind = 'native' | 'docker'

export function detectDeployment(
  env: { DAGENTS_DEPLOYMENT?: string } = process.env,
  dockerenvExists: () => boolean = () => existsSync('/.dockerenv'),
): DeploymentKind {
  const explicit = env.DAGENTS_DEPLOYMENT
  if (explicit === 'docker' || explicit === 'native') return explicit
  try {
    return dockerenvExists() ? 'docker' : 'native'
  } catch {
    // 探测不到就按本机：这个字段只影响提示文案，不该让路由 500
    return 'native'
  }
}

/** kind → PATH 上的可执行文件名。 */
const CLI_BINARY: Record<AgentType, string> = {
  claude: 'claude',
  openclaw: 'openclaw',
}

export const cliRuntimeRoutes = new Hono()

// ── Cache ──────────────────────────────────────────────────────────
let cachedAt = 0
let cachedResult: { kind: string; binary: string; available: boolean; path: string | null }[] | null =
  null
const CACHE_TTL_MS = 60_000 // 60s
/** 部署形态在进程生命周期内不变，判一次即可。 */
const deployment: DeploymentKind = detectDeployment()

function detectAll(): { kind: string; binary: string; available: boolean; path: string | null }[] {
  return SUPPORTED_AGENT_KINDS.map((kind) => {
    const binary = CLI_BINARY[kind]
    let available = false
    let path: string | null = null
    try {
      // `which` on macOS/Linux, `where` on Windows
      const cmd = process.platform === 'win32' ? 'where' : 'which'
      const out = execSync(`${cmd} ${binary}`, {
        timeout: 3000,
        encoding: 'utf-8',
        stdio: ['pipe', 'pipe', 'pipe'], // suppress stderr
      }).trim()
      if (out) {
        available = true
        path = out.split('\n')[0].trim()
      }
    } catch {
      // not found — leave available=false
    }
    return { kind, binary, available, path }
  })
}

cliRuntimeRoutes.get('/', (c) => {
  const now = Date.now()
  if (cachedResult && now - cachedAt < CACHE_TTL_MS) {
    return c.json({ success: true, data: { runtimes: cachedResult, deployment } })
  }
  const runtimes = detectAll()
  cachedResult = runtimes
  cachedAt = now
  return c.json({ success: true, data: { runtimes, deployment } })
})
