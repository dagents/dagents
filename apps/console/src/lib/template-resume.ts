/**
 * template-resume.ts —— 「从模板创建」确认框点「去设置」之后回得来（2026-12-31 产品经理
 * 走查第 3 轮 P3-8）。
 *
 * 确认框发现没有模型时给「去设置」；此前点过去、配完、回到首页，对话框状态已经没了——
 * 要重新点「从模板创建」、在二十张卡里找回刚才那张、再走一遍确认（约 10 步里 4 步
 * 纯粹是「回到刚才」）。现在点「去设置」时把模板 id 记进 sessionStorage（标签页级、
 * 关标签即忘）：回到首页时自动重开那张模板的确认框；设置页保存 Provider 成功的 toast
 * 也带一个「继续创建」。读一次即清；超过 30 分钟的不再恢复（那已经不是「刚才是哪张」）。
 */
const KEY = 'dagents.ftpl.resume.v1'
const TTL_MS = 30 * 60_000

export interface TemplateResume {
  templateId: string
  /** 模板名（给 toast / 调试用）。 */
  templateName: string
  at: number
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function store(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage
  } catch {
    return null // 私隐模式等场景：记不住就退回原路径
  }
}

function parse(raw: string | null, now: number): TemplateResume | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<TemplateResume>
    if (typeof v.templateId !== 'string' || !v.templateId) return null
    if (typeof v.at !== 'number' || now - v.at > TTL_MS) return null
    return {
      templateId: v.templateId,
      templateName: typeof v.templateName === 'string' ? v.templateName : '',
      at: v.at,
    }
  } catch {
    return null
  }
}

/** 点「去设置」时记下「刚才是哪张模板」。 */
export function rememberTemplateResume(
  templateId: string,
  templateName: string,
  storage: StorageLike | null = store(),
  now = Date.now(),
): void {
  try {
    storage?.setItem(
      KEY,
      JSON.stringify({ templateId, templateName, at: now } satisfies TemplateResume),
    )
  } catch {
    /* 配额满等场景忽略 */
  }
}

/** 读一次即清（首页恢复确认框用）；过期 / 坏数据一并清掉。 */
export function takeTemplateResume(
  storage: StorageLike | null = store(),
  now = Date.now(),
): TemplateResume | null {
  try {
    const raw = storage?.getItem(KEY) ?? null
    storage?.removeItem(KEY)
    return parse(raw, now)
  } catch {
    return null
  }
}

/** 只看不读（设置页判断「要不要给『继续创建』」）。 */
export function peekTemplateResume(
  storage: StorageLike | null = store(),
  now = Date.now(),
): TemplateResume | null {
  try {
    return parse(storage?.getItem(KEY) ?? null, now)
  } catch {
    return null
  }
}

/** 用于测试。 */
export const TEMPLATE_RESUME_KEY = KEY
export const TEMPLATE_RESUME_TTL_MS = TTL_MS
