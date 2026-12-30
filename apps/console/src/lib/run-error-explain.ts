/**
 * run-error-explain.ts —— 运行失败原因的「人话层」（2026-12-28 产品走查）。
 *
 * 此前失败只把机器错原样怼给人：`spawn claude ENOENT`、
 * `claude exited with code 1\n--- claude stderr (tail) ---\n…`、`LLM HTTP 429`。
 * 第一次见到的人不知道这是「本机没装 CLI」还是「流程写错了」，更不知道去哪儿修。
 *
 * 本文件是纯函数：把一段原始错误文本归到一类，给出标题（说清是什么）、怎么办、
 * 直达入口。原文永远保留（折叠在「技术细节」里）——人话是解释，不是替代。
 *
 * 判定规则按「越具体越靠前」排序；认不出来返回 null，调用方照旧显示原文。
 * 模式只认确凿的措辞（与网关 `cli-rate-limit-retry.ts` 的限流词表同源思路：
 * 宁可漏判也不误判）。
 *
 * 文案是 i18n 自然键（中文即 key），渲染处过 t()；带参的用 {name} / {code} 占位。
 */

export type RunErrorKind =
  | 'cli-missing'
  | 'cli-login'
  | 'cli-exit'
  | 'cli-stalled'
  | 'auth'
  | 'rate-limit'
  | 'quota'
  | 'timeout'
  | 'network'
  | 'http'
  | 'custom-function'
  | 'rejected'
  | 'config'
  | 'empty-output'
  | 'awaiting-timeout'

export interface RunErrorAction {
  /** 按钮文案（i18n key）。 */
  label: string
  href: string
}

export interface RunErrorExplanation {
  kind: RunErrorKind
  /** 说了是什么问题（i18n key；可能带 {name} / {code} / {status} 占位）。 */
  title: string
  /** 占位参数。 */
  params: Record<string, string | number>
  /** 怎么办（i18n key）。 */
  hint: string | null
  /** 直达入口；null = 没有具体去处。 */
  action: RunErrorAction | null
}

/** 入口路径单源（设置页的 tab 经 ?tab= 深链，settings/page.tsx 读它）。 */
export const SETTINGS_TAB_HREF = {
  /** CLI 运行时（装没装、登录态）。 */
  runtimes: '/settings?tab=runtimes',
  /** LLM Provider（密钥 / 地址）。 */
  providers: '/settings?tab=keys',
} as const

/** 模型侧限流的措辞——与网关 lib/cli-rate-limit-retry.ts 的 RATE_LIMIT_RE 同一词表。 */
const RATE_LIMIT_RE =
  /\b429\b|rate[\s_-]?limit|速率限制|请求过于频繁|too many requests|overloaded|\[1302\]/i
const AUTH_RE =
  /\b401\b|invalid api key|unauthori[sz]ed|authentication_error|incorrect api key|invalid[_ ]x[_ -]?api[_ -]?key|not logged in|please run \/login|login required/i
const QUOTA_RE =
  /\b402\b|insufficient_quota|exceeded your current quota|billing|credit balance|余额不足|额度/i
const TIMEOUT_RE = /timed out|timeout|ETIMEDOUT|静默超时|超时/i
const STALLED_RE = /stalled: no output|went silent/i
const NETWORK_RE =
  /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|network error|socket hang up|无法连接|服务不可达/i
const CONFIG_RE =
  /outputSchema 不是合法 JSON|Invalid headers JSON|URL is not absolute|only allows? http|requires? a URL|不是合法|配置有误/i
const EMPTY_RE = /返回空内容|empty (content|response|output)/i
const REJECTED_RE = /^节点被拒绝|allowedDomains|allowedCommands|DOMAIN_POLICY|节点被权限规则拒绝/

/** 文本里提到的 CLI 名（claude / openclaw），没有则 null。 */
function cliNameOf(text: string): 'claude' | 'openclaw' | null {
  if (/\bopenclaw\b/i.test(text)) return 'openclaw'
  if (/\bclaude\b/i.test(text)) return 'claude'
  return null
}

/** 这段错误是不是 CLI 适配器报的（spawn 失败 / 退出码 / 停滞）。 */
const fromCli = (text: string): boolean =>
  /spawn (claude|openclaw) ENOENT|--- (claude|openclaw) stderr|\b(claude|openclaw) (exited|stalled|cancelled|timed out)/i.test(
    text,
  )

/**
 * 把原始错误文本翻成人话。认不出来 → null（调用方照旧显示原文）。
 * 只看第一行与 stderr 尾部以外的「结论行」也行——模式都是全文匹配，顺序保证
 * 具体结论（没装 / 没登录）压过笼统结论（异常退出）。
 */
export function explainRunError(raw: string | null | undefined): RunErrorExplanation | null {
  const text = raw?.trim()
  if (!text) return null
  const name = cliNameOf(text)

  // ── CLI：没装 ──
  if (
    /spawn (claude|openclaw) ENOENT|(claude|openclaw).*ENOENT|ENOENT.*(claude|openclaw)/i.test(text)
  ) {
    const cli = name ?? 'claude'
    return {
      kind: 'cli-missing',
      title: '本机没有找到 {name} 命令行',
      params: { name: cli },
      hint: '这个节点靠本机的 {name} CLI 执行（Agent 节点，或没配 Provider 时 LLM 节点的兜底），而网关在 PATH 上找不到它。装好并登录后再运行；或者改走 HTTP 模型服务——在「设置」里配一个 Provider。',
      action: { label: '查看 CLI 运行时', href: SETTINGS_TAB_HREF.runtimes },
    }
  }

  // ── 应答窗口超时（先于笼统的「超时」规则：这是没人来应答，不是模型没响应）──
  // 挑刺客户第 3 轮：「应答窗口超时」撞上 TIMEOUT_RE，被解释成「等模型响应超时、
  // 换个模型 / 查网络」——三个建议没一条能用。
  if (/应答窗口超时|等待人工输入超过/.test(text)) {
    return {
      kind: 'awaiting-timeout',
      title: '应答窗口超时，运行按失败收尾',
      params: {},
      hint: '这条运行在等人工输入，24 小时内没人应答就自动结束了——无人值守时这是一次漏交付。重跑一次，并在挂起时及时应答；或者把这一步改成自动判定（条件节点）。',
      action: null,
    }
  }

  // ── 限流 / 额度（先于鉴权：代理的限流文案里常带 401 字样的极少，反之 429 很确凿）──
  if (RATE_LIMIT_RE.test(text)) {
    return {
      kind: 'rate-limit',
      title: '模型账户被限速',
      params: {},
      hint: '同一时间段请求太多（并行的运行、或你正在用的交互会话也在挤同一个账户）。稍等再试，或把并行数降下来；CLI 模式会自动重试几次，重试耗尽才会停在这里。',
      action: null,
    }
  }
  if (QUOTA_RE.test(text)) {
    return {
      kind: 'quota',
      title: '模型账户额度不足或已欠费',
      params: {},
      hint: '到模型服务的控制台看一下余额 / 用量；CLI 模式是订阅或账户额度，HTTP 模式是 Provider 的密钥额度。',
      action: null,
    }
  }

  // ── 鉴权 / 登录 ──
  if (AUTH_RE.test(text)) {
    if (fromCli(text) || /\/login|not logged in/i.test(text)) {
      return {
        kind: 'cli-login',
        title: '{name} CLI 还没登录，或登录已失效',
        params: { name: name ?? 'claude' },
        hint: '在终端里跑一次 {name} 完成登录（或 claude /login），再重新运行。',
        action: { label: '查看 CLI 运行时', href: SETTINGS_TAB_HREF.runtimes },
      }
    }
    return {
      kind: 'auth',
      title: '模型服务拒绝了请求：密钥无效或没有权限',
      params: {},
      hint: '到「设置 → 模型服务」检查这个 Provider 的密钥，或换一个你有权限的模型。',
      action: { label: '去设置', href: SETTINGS_TAB_HREF.providers },
    }
  }

  // ── 超时 / 停滞 ──
  if (STALLED_RE.test(text)) {
    return {
      kind: 'cli-stalled',
      title: 'CLI 卡住了：很长时间没有任何输出',
      params: {},
      hint: 'CLI 进程活着但一直不说话（卡在工具调用 / 等待确认）。已自动中止；重试一次，还卡就检查这个节点的指令是不是让它陷入了等待。',
      action: null,
    }
  }
  if (TIMEOUT_RE.test(text)) {
    return {
      kind: 'timeout',
      title: '等模型响应超时',
      params: {},
      hint: '模型服务长时间没有响应。重试一次；总是超时就换个模型，或检查网络 / 代理。',
      action: null,
    }
  }

  // ── 网络 ──
  if (NETWORK_RE.test(text)) {
    return {
      kind: 'network',
      title: '连不上模型服务',
      params: {},
      hint: '检查网络、代理，以及 Provider 的地址是否可达。',
      action: { label: '去设置', href: SETTINGS_TAB_HREF.providers },
    }
  }

  // ── 自定义代码节点抛了异常（产品经理走查第 1 轮 P2-4）——用户代码异常是高频类，此前
  //    现场页直接贴整段栈。排在 HTTP 状态码规则之前：函数里写的「upstream 503」是用户
  //    代码的措辞，该按「代码节点抛错」说，不是「模型服务返回了 HTTP 503」。
  const cf = /custom function threw:\s*([\s\S]*)/i.exec(text)
  if (cf) {
    const firstLine = (cf[1] ?? '')
      .split('\n')[0]!
      .replace(/^Error:\s*/, '')
      .trim()
    const transient =
      /\b(50[234]|429)\b|timed? ?out|ECONNRESET|ECONNREFUSED|unavailable|temporar/i.test(firstLine)
    return {
      kind: 'custom-function',
      title: '自定义代码节点抛了异常：{message}',
      params: { message: firstLine.slice(0, 120) || '（没有错误信息）' },
      hint: transient
        ? '错误像是上游服务暂时不可用（503 / 超时一类）——通常是临时故障，可以直接重跑；反复出现再打开这个节点的代码，看它调用的服务。'
        : '这个节点的代码在运行期抛了错。展开「查看过程」看完整栈，到画布改这个节点的代码。',
      action: null,
    }
  }

  // ── 权限拒绝 / 配置错误 ──
  if (REJECTED_RE.test(text)) {
    return {
      kind: 'rejected',
      title: '节点被权限规则拒绝',
      params: {},
      hint: 'http 节点要声明允许访问的域名，customFunction 节点要声明允许执行的命令。到画布里打开这个节点补上声明。',
      action: null,
    }
  }
  if (CONFIG_RE.test(text)) {
    return {
      kind: 'config',
      title: '节点配置有误',
      params: {},
      hint: '错误指向的节点配置不合法（结构化输出的 schema / 请求头 JSON / URL）。到画布里改这个节点。',
      action: null,
    }
  }
  if (EMPTY_RE.test(text)) {
    return {
      kind: 'empty-output',
      title: '模型返回了空内容',
      params: {},
      hint: '检查上游输入是不是空的、模型是不是拒绝了这个指令；把指令写得更具体一些。',
      action: null,
    }
  }

  // ── CLI 异常退出（兜底：登录态 / 权限 / 账户都会走到这）──
  const exit = /\b(claude|openclaw) exited with code (-?\d+)/i.exec(text)
  if (exit) {
    return {
      kind: 'cli-exit',
      title: '{name} CLI 异常退出（退出码 {code}）',
      params: { name: exit[1]!, code: exit[2]! },
      hint: '多半是登录态、权限模式或模型账户的问题。原始输出在下面的「技术细节」里；「CLI 运行时」页能看到本机的安装与登录状态。',
      action: { label: '查看 CLI 运行时', href: SETTINGS_TAB_HREF.runtimes },
    }
  }

  // ── HTTP 状态码 ──
  const http = /\bHTTP\s*(4|5)(\d{2})\b/i.exec(text)
  if (http) {
    return {
      kind: 'http',
      title: '模型服务返回了 HTTP {status}',
      params: { status: `${http[1]}${http[2]}` },
      hint: '多半是请求本身的问题（模型名 / 参数 / 上下文过长）。看下面的原始响应；换个模型再试。',
      action: null,
    }
  }

  return null
}

/** 紧凑版：只要标题（列表 / 画布行这类窄地方用）；认不出来返回 null。 */
export function runErrorTitle(
  raw: string | null | undefined,
): { title: string; params: Record<string, string | number> } | null {
  const ex = explainRunError(raw)
  return ex ? { title: ex.title, params: ex.params } : null
}
