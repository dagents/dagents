/**
 * builtin-template-i18n.ts —— 内置模板的英文名与描述（2026-12-28 产品走查）。
 *
 * 内置模板的真相源是网关的 builtin JSON（中文名与描述，随 `GET /api/v1/flow-templates`
 * 原样下发）。英文界面里模板中心与首页空态的模板行此前是整片中文。这里按模板 id
 * 放译文——**只放译文，不是第二份模板**：id 对不上的（用户新存的模板、网关新加而
 * 这里还没翻的）原样返回。
 *
 * 网关新增内置模板时这里要跟一笔：`builtin-template-i18n.test.ts` 会把网关的
 * builtin 清单与这里的 key 对一遍，漏了就红。
 */

export interface LocalizableTemplate {
  id: string
  name: string
  description: string
}

/** 模板 id（`builtin/<文件名>`）→ 英文。 */
export const BUILTIN_TEMPLATE_EN: Record<string, { name: string; description: string }> = {
  'builtin/bug-triage': {
    name: 'Bug triage: root-cause hypotheses → fix & verification',
    description:
      'Describe a bug’s symptoms, error or repro steps and get: likely causes ranked (with how to tell them apart), a recommended fix, and verification steps.',
  },
  'builtin/case-weekly-deliverable': {
    name: 'Evidence-based article · weekly',
    description:
      'Ship one verifiable article every week: research → draft → fact-check → finalize. Each issue delivers three artifacts: a publish-ready final draft, an evidence list and a fact-check report. Pair it with a schedule (e.g. Mondays 09:00 with catch-up enabled) and outbound notifications to produce weekly, unattended; yield and cost per issue are on the flow card’s case ledger.',
  },
  'builtin/code-review-chain': {
    name: 'Code review chain: review → fix list → go/no-go',
    description:
      'Hand over code or a change for a three-stage review: an overall review first (optionally focused, e.g. on security or performance), then a fix list ordered by severity, and finally a go/no-go verdict.',
  },
  'builtin/content-pipeline': {
    name: 'Content pipeline: generate → review → publish',
    description:
      'Write a first draft, have an independent review stage check and revise it, then deliver the final ready-to-use text.',
  },
  'builtin/dev-three-step': {
    name: 'Three-step dev chain: plan → implement → review',
    description:
      'Hand a development task to three experts in relay: requirements planning, then implementation, then code review. All three are hands-on Agents and need the Claude CLI installed locally; if those personas are not enabled, a general assistant takes over and it still runs.',
  },
  'builtin/docs-readme': {
    name: 'README generator: extract responsibilities → draft',
    description:
      'Give it the project’s code or a description of its structure; it first extracts each module’s responsibilities, then generates a README draft. Put the project name directly in the input.',
  },
  'builtin/refactor-plan': {
    name: 'Refactoring plan: identify → prioritize → regression checks',
    description:
      'Give it code or a module description and get a structured refactoring plan: what is worth refactoring, prioritized by payoff and risk, how to change each item, and how to regression-test afterwards.',
  },
  'builtin/release-checklist': {
    name: 'Release check: checklist → risks & rollback',
    description:
      'Give it the list of changes in this release to generate a release checklist and a risk / rollback plan. Leave the version out and it is treated as “this release”.',
  },
  'builtin/research-fanout': {
    name: 'Parallel research ×3 + summary',
    description:
      'Research a topic from three angles at once — market, users, competitors — then consolidate into one conclusion. Three tracks run in parallel, so it is fast.',
  },
  'builtin/tech-comparison': {
    name: 'Tech selection: parallel research → comparison & recommendation',
    description:
      'Compare several candidate technologies: one research track per candidate, then a comparison matrix and a recommendation. You can simply write “compare A / B / C”.',
  },
  'builtin/translate-localize': {
    name: 'Translation & localization: first pass → terminology check',
    description:
      'Translate a text into the target language with localization, then a second step checks terminology consistency and tone. Defaults to English when no language is specified.',
  },
  'builtin/team-book-chapter': {
    name: 'Book chapter drafting',
    description:
      'Turn rough material (voice notes, fragments, scattered ideas) into a first-person chapter draft for a book that sharpens the category positioning, with revision loops and editor notes.',
  },
  'builtin/team-campus-twin': {
    name: 'Smart campus digital twin',
    description:
      'Strategy definition → BIM/GIS conversion → web dashboard → imagery extraction → data QA — a geospatial-pipeline-style digital twin flow.',
  },
  'builtin/team-enterprise-feature': {
    name: 'Enterprise feature development',
    description:
      'PM scopes it → UI design → senior dev implements → experiment design → evidence-based acceptance → production-readiness sign-off.',
  },
  'builtin/team-full-agency-discovery': {
    name: 'Full-agency parallel discovery',
    description:
      'Eight tracks evaluate one opportunity at the same time (market validation, architecture, brand, growth, support, UX, execution plan, spatial interface), then cross-consolidate into one opportunity conclusion and roadmap.',
  },
  'builtin/team-landing-page-sprint': {
    name: 'Landing page sprint',
    description:
      'Ship a landing page in a day: copy and design spec produced in parallel, a front-end composes a single-file page, then a growth-oriented conversion review.',
  },
  'builtin/team-marketing-launch': {
    name: 'Marketing campaign launch',
    description:
      'Plan a campaign and prepare the multi-platform rollout: content planning plus Twitter, Instagram and Reddit community plans, consolidated into dashboard recommendations.',
  },
  'builtin/team-paid-media-takeover': {
    name: 'Paid media takeover',
    description:
      'Account audit → tracking verification → account restructure → search-term cleanup → creative refresh → reporting dashboard — a systematic 30-day takeover.',
  },
  'builtin/team-product-discovery': {
    name: 'Product discovery (parallel)',
    description:
      'Evaluate a product opportunity from four angles at once — trends, users, technical feasibility, brand positioning — then consolidate into a product plan.',
  },
  'builtin/team-startup-mvp': {
    name: 'Startup MVP build',
    description:
      'Seven experts turn a product idea into a deliverable prototype: sprint planning and user validation start in parallel, followed by backend architecture, front-end implementation, prototype integration, launch plan and release QA.',
  },
}

/** 界面语言是否英文（useI18n 的 locale：'zh-CN' | 'en'）。 */
export function isEnglishLocale(locale: string): boolean {
  return locale === 'en'
}

/**
 * 按界面语言给模板换文案。英文界面 + 内置模板 + 这里有译文 → 英文；其余原样
 * （用户自己存的模板、没翻的新模板、中文界面）。返回新对象，不改入参。
 */
export function localizeTemplate<T extends LocalizableTemplate>(tpl: T, locale: string): T {
  if (!isEnglishLocale(locale)) return tpl
  const en = BUILTIN_TEMPLATE_EN[tpl.id]
  return en ? { ...tpl, name: en.name, description: en.description } : tpl
}
