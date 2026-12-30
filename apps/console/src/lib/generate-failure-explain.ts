/**
 * generate-failure-explain.ts —— 「一句话生成」失败时的人话层（产品经理走查第 2 轮 P3-6，2026-12-31）。
 *
 * 网关的失败信封带 `stage`：`llm`（模型没答上来）/ `validation`（答了，但画不出可用的流程）/
 * `too_large`（输出太大被截断）。此前对话框把 `error` 原样一贴——「LLM 输出中找不到可解析的
 * 工作流 JSON，请换个描述重试」诚实，但「换个描述」没给方向，模型没就绪与描述有毛病长得
 * 一模一样。这里按 stage + 当时的模型就绪状态出：是什么问题、怎么办、去哪儿配。与
 * run-error-explain / gateway-error-explain 同一个原则——措辞集中在一个文件 + 词典。
 */
import { SETTINGS_TAB_HREF } from './run-error-explain'
import type { ModelReadiness } from './use-model-readiness'

export interface GenerateFailureBody {
  error?: string
  stage?: string
  [k: string]: unknown
}

export interface GenerateFailure {
  /** 一句话（网关原文；网关的中文说明本来就是给人看的）。 */
  text: string
  /** 怎么办（i18n key）；null = 没有具体建议。 */
  hint: string | null
  /** 直达入口；null = 没有具体去处。 */
  action: { label: string; href: string } | null
}

type TFn = (key: string, params?: Record<string, string | number>) => string

/** 失败信封 → 人话。`readiness` 只在 llm 阶段用到（判「去设置」还是「稍等重试」）。 */
export function explainGenerateFailure(args: {
  status: number
  body: GenerateFailureBody | null
  readiness?: ModelReadiness | null
  t: TFn
}): GenerateFailure {
  const { status, body, readiness, t } = args
  const text = body?.error?.trim() || t('生成失败（HTTP {status}）', { status })
  const goSettings = { label: t('去设置'), href: SETTINGS_TAB_HREF.runtimes }
  switch (body?.stage) {
    case 'llm': {
      // 模型没答上来：先分「根本没模型」与「有模型但这次没成」——前者去配，后者重试
      if (readiness === 'missing') {
        return {
          text,
          hint: t(
            '本机没有可用的 CLI 运行时，也没配 LLM Provider——模型根本没被调用。配好任一个再试。',
          ),
          action: goSettings,
        }
      }
      return {
        text,
        hint: t(
          '模型这次没答上来（限流 / 超时 / 登录态过期都可能）——稍等一下重试；反复失败就去「CLI 运行时」页看状态。',
        ),
        action: goSettings,
      }
    }
    case 'validation':
      return {
        text,
        hint: t(
          '模型答了，但画不出可用的流程。试试把需求说具体一点：分几步、每步做什么、最后交什么。例如「先搜某主题的最新资料，再整理成对比表，最后写成一份报告」。',
        ),
        action: null,
      }
    case 'too_large':
      return {
        text,
        hint: t('生成的流程太大被截断了——把需求拆小一点，或分成两个工作流。'),
        action: null,
      }
    default:
      return { text, hint: null, action: null }
  }
}
