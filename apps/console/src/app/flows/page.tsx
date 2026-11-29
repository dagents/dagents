import { redirect } from 'next/navigation'

/**
 * `/flows` is a legacy alias of the flows home. The Workflow-First IA made
 * `/` the flows workbench; this route only keeps old links and bookmarks
 * working by redirecting there.
 */
export default function FlowsPage(): never {
  redirect('/')
}
