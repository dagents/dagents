import { AgentFactoryView } from '@/components/agent-factory/agent-factory-view'

/**
 * 智能体工厂页 route（docs/agent-factory.md）。
 *
 * 薄服务端入口：渲染客户端 AgentFactoryView（圈选智能体 → 协作方案 →
 * 优化 → 创建专属工作流）。数据获取与状态全部在客户端组件内。
 */
export default function FactoryPage(): React.ReactElement {
  return <AgentFactoryView />
}
