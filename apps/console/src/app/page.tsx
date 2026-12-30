import { FlowsView } from '@/components/flows-view'

/**
 * Home route —— Workflow-First IA（docs/prd-workflow-first.md）。
 *
 * `/` = Flows 工作台（空态四入口承接新用户，`flows-empty-hero`）。
 * Chat-First 回滚通道（`dagents.ia.workflow-first=off`）已于 2026-09-06
 * 退役删除 —— 观察期结束，双壳维护税不再付；Chat 会话面（悬浮副驾 +
 * 侧栏会话树 + /chats/[id]）于 2026-11 整体退役，首页即工作流工作台。
 */
export default function Home(): React.ReactElement {
  return <FlowsView home />
}
