import { RunsView } from '@/components/runs-view'

/**
 * `/runs` —— 全局运行页（2026-11 后台工作流）。
 *
 * 薄服务端入口：渲染客户端 RunsView（跨工作流的运行总表：状态 / 来源 / 工作流
 * 筛选、加载更多、WS 通配帧实时刷新、行内 续跑 / 重跑 / 取消）。数据获取与
 * 状态全部在客户端组件内。
 *
 * 历史：2026-08-30 曾按裁决删除（历史收进 flow 卡片展开区 FlowRunsPanel）；
 * 产品聚焦「后台工作流」后回归 —— 定时 / Webhook 起跑的运行没有人盯着画布，
 * 需要一个不依赖具体流程的集中视图。卡片展开区保留（单流程视角）。
 */
export default function RunsPage(): React.ReactElement {
  return <RunsView />
}
