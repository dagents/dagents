/**
 * gateway-error-explain.ts —— 网关拒绝信封的人话层（挑刺客户第 3 轮，2026-12-29）。
 *
 * 网关给用户看的说明只有中文（「已达今日花费上限（上限 $0.00，已花 $0.00）——…」），
 * 控制台的 toast 只翻前缀、reason 原文透传——EN 界面里这些句子是外语。网关信封
 * 带机器可读 `code`（budget_exceeded / run_in_flight / rate_limited /
 * payload_too_large / no_active_execution）与结构化读数（402 的 budget 窗口），
 * 这里按 code + 读数出本地化文案；网关原文降为「技术细节」；认不出的 code 原样。
 * 与 run-error-explain / topology-explain 同一个原则：措辞集中在这一个文件 + 词典。
 */
import { formatDateTime } from './format'

export interface GatewayRejection {
  status?: number
  code?: string | null
  error?: string | null
  /** 信封里随 code 带的读数（402：`{ window, limitUsd, spentUsd, resetsAt }`）。 */
  data?: unknown
}

export interface ExplainedGatewayError {
  /** 给用户看的一句（已过 t()）。 */
  text: string
  /** 网关原文（已知 code 时折叠进「技术细节」；认不出的 code 为 null——原文就是正文）。 */
  technical: string | null
}

type TFn = (key: string, params?: Record<string, string | number>) => string

interface BudgetWindow {
  window: 'day' | 'month'
  limitUsd: number
  spentUsd: number
  resetsAt: string
}

const usd = (value: number): string => `$${value.toFixed(2)}`

/** 拒绝信封 → 本地化文案。 */
export function explainGatewayRejection(rej: GatewayRejection, t: TFn): ExplainedGatewayError {
  const raw = rej.error ?? (rej.status ? `HTTP ${rej.status}` : '')
  switch (rej.code) {
    case 'budget_exceeded': {
      const b = rej.data as Partial<BudgetWindow> | null | undefined
      if (b && typeof b.limitUsd === 'number' && typeof b.spentUsd === 'number' && b.resetsAt) {
        return {
          text: t(
            '已达{window}花费上限（上限 {limit}，已花 {spent}）——新的运行暂停起跑，到 {time} 自动恢复；在途的运行不受影响。上限在「设置 → 用量与成本」里调整',
            {
              window: t(b.window === 'month' ? '本月' : '今日'),
              limit: usd(b.limitUsd),
              spent: usd(b.spentUsd),
              time: formatDateTime(b.resetsAt),
            },
          ),
          technical: raw || null,
        }
      }
      return { text: raw, technical: null }
    }
    case 'run_in_flight':
      return {
        text: t('运行仍在进行（或正在等待输入）——先取消，收尾后再删除'),
        technical: raw || null,
      }
    case 'no_active_execution':
      return {
        text: t('这条运行已经结束了，没有可取消的执行'),
        technical: raw || null,
      }
    case 'rate_limited':
      return {
        text: t('触发过于频繁——同一个 Webhook 每分钟至多 30 次起跑，稍后再试'),
        technical: raw || null,
      }
    case 'payload_too_large':
      return { text: t('请求体过大（上限 64KB）'), technical: raw || null }
    default:
      return { text: raw || t('请求失败'), technical: null }
  }
}

/** 抛出来的错误（ApiError / RunStartError 带了 code 与读数）→ 给用户看的一句。 */
export function gatewayErrorText(err: unknown, t: TFn): string {
  const e = err as {
    code?: string | null
    data?: unknown
    reason?: string
    message?: string
    status?: number
  }
  if (e && typeof e === 'object' && e.code) {
    return explainGatewayRejection(
      { status: e.status, code: e.code, error: e.reason ?? e.message, data: e.data },
      t,
    ).text
  }
  return e?.message ?? String(err)
}
