import { RunDetail } from '@/components/run-detail'

/**
 * /runs/[runId] —— 运行现场页（2026-12-26，说需求 → 直接出结果的落点）。
 *
 * 服务端只做参数形状校验：不像样的 id 不发请求，直接进组件的「找不到」态。
 * 数据全在客户端取（运行中要轮询 + SSE 直播，本来就没有可缓存的静态壳）。
 */
interface RunPageProps {
  params: Promise<{ runId: string }>
}

const RUN_ID_RE = /^[0-9a-zA-Z-]{8,64}$/

export default async function RunPage({ params }: RunPageProps): Promise<React.ReactElement> {
  const { runId } = await params
  return <RunDetail runId={RUN_ID_RE.test(runId) ? runId : ''} />
}
