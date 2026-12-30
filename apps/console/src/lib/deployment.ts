/**
 * 网关的部署形态（2026-12-26 产品走查）：`/api/cli-runtimes` 的 `deployment`。
 *
 * `docker` = 网关跑在容器里——它的 CLI 检测针对的是容器内的 PATH（不是用户
 * 电脑上的），系统文件夹选择框也拉不起来。首启提示、「CLI 运行时」与
 * 「项目目录」两个设置页据此换一套说法与入口。读不到一律按本机：这个字段
 * 只影响提示，不该让页面因为一次探测失败而卡住。
 */
export type DeploymentKind = 'native' | 'docker'

export async function fetchDeployment(signal?: AbortSignal): Promise<DeploymentKind> {
  try {
    const res = await fetch('/api/cli-runtimes', { cache: 'no-store', signal })
    const json = (await res.json()) as { success?: boolean; data?: { deployment?: unknown } }
    return res.ok && json.success && json.data?.deployment === 'docker' ? 'docker' : 'native'
  } catch {
    return 'native'
  }
}
