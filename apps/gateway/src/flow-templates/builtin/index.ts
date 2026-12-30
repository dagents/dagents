/**
 * builtin/index.ts — 内置流程模板聚合（docs/flow-templates.md D3）。
 *
 * 静态 import 而非运行时 fs 读：gateway 以 `tsup src/index.ts` 单入口构建，
 * dist 不含额外源文件，JSON import 由打包器内联。新增内置模板 = 加一个
 * *.json + 下面一行 import + BUILTIN_TEMPLATES 一项（格式见 README.md）。
 *
 * `team-*` 是多人格协作剧本（2026-11 协作收敛）：原「团队场景模板」是独立
 * 路由 + 独立编译器，现改为普通内置模板数据，与其余内置模板同一实例化
 * 管线（成员复用/自动启用/缺失降级 LLM）。
 */
import devThreeStep from './dev-three-step.json' with { type: 'json' }
import researchFanout from './research-fanout.json' with { type: 'json' }
import contentPipeline from './content-pipeline.json' with { type: 'json' }
import codeReviewChain from './code-review-chain.json' with { type: 'json' }
import refactorPlan from './refactor-plan.json' with { type: 'json' }
import bugTriage from './bug-triage.json' with { type: 'json' }
import techComparison from './tech-comparison.json' with { type: 'json' }
import docsReadme from './docs-readme.json' with { type: 'json' }
import translateLocalize from './translate-localize.json' with { type: 'json' }
import releaseChecklist from './release-checklist.json' with { type: 'json' }
import teamStartupMvp from './team-startup-mvp.json' with { type: 'json' }
import teamEnterpriseFeature from './team-enterprise-feature.json' with { type: 'json' }
import teamMarketingLaunch from './team-marketing-launch.json' with { type: 'json' }
import teamPaidMediaTakeover from './team-paid-media-takeover.json' with { type: 'json' }
import teamProductDiscovery from './team-product-discovery.json' with { type: 'json' }
import teamCampusTwin from './team-campus-twin.json' with { type: 'json' }
import teamLandingPageSprint from './team-landing-page-sprint.json' with { type: 'json' }
import teamFullAgencyDiscovery from './team-full-agency-discovery.json' with { type: 'json' }
import teamBookChapter from './team-book-chapter.json' with { type: 'json' }
import caseWeeklyDeliverable from './case-weekly-deliverable.json' with { type: 'json' }
import {
  isTemplateCategory,
  type FlowTemplateSpec,
  type TemplateCategory,
} from '../../flow-template-pipeline.js'

interface BuiltinFile {
  name: string
  description: string
  icon: string
  category: string
  flowData: { nodes: Record<string, unknown>[]; edges: Record<string, unknown>[] }
  agentRefs: FlowTemplateSpec['agentRefs']
}

const FILES: Array<{ slug: string; file: BuiltinFile }> = [
  { slug: 'dev-three-step', file: devThreeStep as BuiltinFile },
  { slug: 'research-fanout', file: researchFanout as BuiltinFile },
  { slug: 'content-pipeline', file: contentPipeline as BuiltinFile },
  { slug: 'code-review-chain', file: codeReviewChain as BuiltinFile },
  { slug: 'refactor-plan', file: refactorPlan as BuiltinFile },
  { slug: 'bug-triage', file: bugTriage as BuiltinFile },
  { slug: 'tech-comparison', file: techComparison as BuiltinFile },
  { slug: 'docs-readme', file: docsReadme as BuiltinFile },
  { slug: 'translate-localize', file: translateLocalize as BuiltinFile },
  { slug: 'release-checklist', file: releaseChecklist as BuiltinFile },
  // 案例盈利轮 R5：进化函数的参考案例（docs/case-profit.md）——按周交付的实证稿件。
  // 排在通用模板末尾、团队剧本之前（团队剧本保持「最后 9 个」的既有约定）。
  { slug: 'case-weekly-deliverable', file: caseWeeklyDeliverable as BuiltinFile },
  { slug: 'team-startup-mvp', file: teamStartupMvp as BuiltinFile },
  { slug: 'team-enterprise-feature', file: teamEnterpriseFeature as BuiltinFile },
  { slug: 'team-marketing-launch', file: teamMarketingLaunch as BuiltinFile },
  { slug: 'team-paid-media-takeover', file: teamPaidMediaTakeover as BuiltinFile },
  { slug: 'team-product-discovery', file: teamProductDiscovery as BuiltinFile },
  { slug: 'team-campus-twin', file: teamCampusTwin as BuiltinFile },
  { slug: 'team-landing-page-sprint', file: teamLandingPageSprint as BuiltinFile },
  { slug: 'team-full-agency-discovery', file: teamFullAgencyDiscovery as BuiltinFile },
  { slug: 'team-book-chapter', file: teamBookChapter as BuiltinFile },
]

export const BUILTIN_FLOW_TEMPLATES: FlowTemplateSpec[] = FILES.map(({ slug, file }) => ({
  id: `builtin/${slug}`,
  name: file.name,
  description: file.description,
  icon: file.icon,
  category: (isTemplateCategory(file.category) ? file.category : 'custom') as TemplateCategory,
  source: 'builtin',
  flowData: file.flowData,
  agentRefs: file.agentRefs ?? [],
}))
