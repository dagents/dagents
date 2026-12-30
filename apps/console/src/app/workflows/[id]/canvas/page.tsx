import { PageShell } from '@/components/page-shell'
import { CanvasFlowError } from '@/components/canvas/canvas-flow-error'
import { CanvasKitLoader } from '@/components/canvas/canvas-kit-loader'
import { ErrorBoundary } from '@/components/error-boundary'
import { gatewayUrl } from '@/lib/config'
// FR-01（PRD 决议 D1）：本页复用 ftpl-canvas-column / ftpl-canvas-body 布局类，
// 而这两条规则此前只被 flow-template-gallery.tsx 导入 —— 直接打开 / 刷新 /
// 外部旁观链接时样式表不在页面上，画布容器塌缩成 0 高（客户端导航进来
// 才碰巧正常）。显式导入消除对画廊路由的隐式依赖。
import '@/styles/flow-templates.css'

interface CanvasWorkflowPageProps {
  params: Promise<{ id: string }>
  searchParams?: Promise<{ run?: string; created?: string; dialog?: string; node?: string }>
}

export default async function CanvasWorkflowPage({
  params,
  searchParams,
}: CanvasWorkflowPageProps): Promise<React.ReactElement> {
  const { id } = await params
  // ?run=<runId> — 旁观一个已有运行（如 chat @flow 触发），画布自动点亮进度
  const runParam = (await searchParams)?.run ?? null
  // ?created=1 —— 模板实例化落地（首跑引导条来源，见 FlowiseCanvas）
  const firstRunHint = (await searchParams)?.created === '1'
  // ?dialog=schedule|webhook —— 进画布即打开那个触发源对话框（首页卡片的「上次没起来」深链）
  const dialogParam = (await searchParams)?.dialog
  const initialDialog = dialogParam === 'schedule' || dialogParam === 'webhook' ? dialogParam : null
  // ?node=<id> —— 运行门拒绝 / 失败定位的深链（2026-12-29）：进画布即打开那个节点的检查器
  const nodeParam = (await searchParams)?.node
  const initialNodeId = nodeParam && nodeParam.length <= 128 ? nodeParam : null
  const watchRunId = /^[0-9a-fA-F-]{8,64}$/.test(runParam ?? '') ? runParam : null

  let flowData = {
    nodes: [],
    edges: [],
    viewport: { x: 0, y: 0, zoom: 1 },
  }
  let flowName = '未命名 Flow'
  // flow 级上下文（P2a）：画布「上下文」面板的初值
  let flowContextMd: string | null = null
  // Fetch failure previously rendered an EMPTY editable canvas named
  // "Untitled" — indistinguishable from a brand-new flow, and saving it
  // would blank the real one. Now it's an explicit error state.
  let flowError: string | null = null

  try {
    const res = await fetch(`${gatewayUrl()}/api/v1/workflows/${id}`, {
      cache: 'no-store',
    })

    if (res.ok) {
      const data = await res.json()
      if (data.success && data.data) {
        // API 返回结构是 { data: { flow: { flowData: {...}, name: '...' } } }
        // 列表页 flows-view.tsx 的 mapFlowDetail 也按此结构解析
        const flow = (
          data.data as {
            flow?: { flowData?: typeof flowData; name?: string; contextMd?: string | null }
          }
        ).flow
        if (flow?.flowData) {
          flowData = flow.flowData
        }
        if (flow?.name) {
          flowName = flow.name
        }
        if (typeof flow?.contextMd === 'string') {
          flowContextMd = flow.contextMd
        }
      } else {
        flowError = `HTTP ${res.status}`
      }
    } else if (res.status === 404 || res.status === 400) {
      // 404 = 没有这个流程；400 = id 连格式都不对——对人来说都是「找不到这个工作流」
      //（2026-12-28：此前 400 显示成「加载失败：HTTP 400，请刷新重试」，刷新一百次也没用）
      flowError = 'not-found'
    } else {
      flowError = `HTTP ${res.status}`
    }
  } catch (error) {
    console.error('获取工作流数据失败:', error)
    flowError = error instanceof Error ? error.message : String(error)
  }

  return (
    <PageShell fullBleed flush>
      {flowError ? (
        // 找不到 / 加载失败：与运行现场页同一副空态长相（CanvasFlowError 里过 i18n）
        <CanvasFlowError
          kind={flowError === 'not-found' ? 'not-found' : 'failed'}
          detail={flowError === 'not-found' ? undefined : flowError}
        />
      ) : (
        <div className="ftpl-canvas-column">
          {/* 单一顶栏（2026-08-30 设计收敛）：流程名/运行/保存/另存为模板
              全部在画布自带 header 里。引擎 = 自研 Canvas Kit（2026-09-05 起，
              vendor/agentflow 已退役，详见 docs/canvas-replacement-architecture.md）。 */}
          <div className="ftpl-canvas-body">
            {/* 局部错误边界（稳定性专项 2026-10-04）：画布渲染抛错塌成
                错误卡而非整页白屏——顶栏/侧栏照常可用。 */}
            <ErrorBoundary title="画布渲染出错">
              <CanvasKitLoader
                flowId={id}
                flowName={flowName}
                initialFlow={flowData}
                watchRunId={watchRunId}
                firstRunHint={firstRunHint}
                initialDialog={initialDialog}
                initialNodeId={initialNodeId}
                initialContextMd={flowContextMd}
              />
            </ErrorBoundary>
          </div>
        </div>
      )}
    </PageShell>
  )
}
