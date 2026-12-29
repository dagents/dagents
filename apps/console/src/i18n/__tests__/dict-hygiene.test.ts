import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { common } from '@/i18n/en/common'
import { agents } from '@/i18n/en/agents'
import { flows } from '@/i18n/en/flows'
import { settings } from '@/i18n/en/settings'
import { chat } from '@/i18n/en/chat'
import { agentFactory } from '@/i18n/en/agent-factory'
import { runs } from '@/i18n/en/runs'
import { canvas } from '@/i18n/en/canvas'
import { CANVAS_NODES } from '@dagents/workflow'
import { zh } from '@/i18n/zh'

/**
 * 词典卫生护栏（2026-11-30 重构收尾走查新增）。此前这三件事全靠人眼：
 *
 *   §0 每个词典文件都登记在本测试里 —— 新增词典文件必须来这里报到；
 *   §1 一个 key 只在一个词典里 —— 词典 spread 合并、同名键静默覆盖，曾让
 *      15 个键带着互相冲突的译文互相覆盖（「启用」被 settings 的 Enabled 盖掉
 *      agents 的 Enable，动作按钮读起来像状态；「思考」被 Thinking 盖掉）；
 *   §2 没有死词条 —— 每个 key 都得能在源码里按字面找到。删功能不删词条是
 *      大重构后的头号残留（聊天面 / 旧详情页 / 设计占位页留下 220 条）。
 *
 * §2 的判定与删除脚本同口径：key 以引号字面量出现在 i18n/ 之外的非测试源码
 * （components/ app/ lib/）即算在用 —— 经映射表渲染的词条（渲染处 t(label)）
 * 其 label 也是源码里的字面量，照样找得到。真找不到的进 DYNAMIC_KEYS 并写明原因。
 */

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** 词典文件（相对 i18n/）→ 导出对象。新增词典文件时在此登记（§0 拦漏登记）。 */
const DICTIONARIES: Record<string, Record<string, string>> = {
  'en/common.ts': common,
  'en/agents.ts': agents,
  'en/flows.ts': flows,
  'en/settings.ts': settings,
  'en/chat.ts': chat,
  'en/agent-factory.ts': agentFactory,
  'en/runs.ts': runs,
  'en/canvas.ts': canvas,
  'zh.ts': zh,
}

/**
 * 源码里没有字面量、却确有消费面的 key（渲染处走 t(变量)，变量值来自运行时数据）。
 * 新增前先确认真的无法按字面找到。
 */
const DYNAMIC_KEYS: string[] = [
  // 内置快速开始库的分区标签：值在 apps/gateway/quickstart-library/divisions.json，
  // console 经 t(d.label) / t(divisionLabel(key)) 渲染（agent-plaza / factory-pool）。
  '快速开始',
  // 人格库部门标签（agency-agents 上游 divisions.json 的 label，内置库 + 用户自挂库）：
  // 同样经 t(d.label) 渲染，值是数据不是源码字面量；§3 盯着内置库的每个标签都有译文。
  'Academic',
  'Design',
  'Engineering',
  'Finance',
  'Game Development',
  'GIS',
  'Healthcare',
  'Marketing',
  'Paid Media',
  'Product',
  'Project Management',
  'Research',
  'Sales',
  'Security',
  'Spatial Computing',
  'Specialized',
  'Support',
  'Testing',
]

/** 画布检查器的注册表键（@dagents/workflow CANVAS_NODES 里会显示给人看的字符串：参数
 *  label / description / 静态选项名 / 出句柄锚点名）。它们是 workspace 包里的字面量，不在本
 *  包源码里——§2 的字面量消费面找不到，按「数据键」豁免；§4 另行盯着每一条两个方向都有译名。 */
const REGISTRY_KEYS: Set<string> = new Set()
for (const node of CANVAS_NODES) {
  for (const input of node.inputs ?? []) {
    if (input.label) REGISTRY_KEYS.add(input.label)
    if (input.description) REGISTRY_KEYS.add(input.description)
    for (const o of input.options ?? []) {
      const label = typeof o === 'string' ? o : o?.label
      if (label) REGISTRY_KEYS.add(String(label))
    }
  }
  for (const o of node.outputs ?? []) REGISTRY_KEYS.add(o.label)
}

/** 去掉纯注释行 —— 注释里引号包着的旧文案（如 format.ts 注释里的「"30 天前"」）
 *  不算消费面，否则死词条能借一句注释活下来。 */
function stripCommentLines(source: string): string {
  return source
    .split('\n')
    .filter((line) => {
      const t = line.trim()
      return !(t.startsWith('//') || t.startsWith('/*') || t.startsWith('*'))
    })
    .join('\n')
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'i18n' || entry.name === '__tests__') continue
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(p, out)
    else if (/\.(tsx?|ts)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) out.push(p)
  }
  return out
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

describe('i18n 词典卫生', () => {
  const haystack = walk(srcRoot)
    .map((f) => stripCommentLines(fs.readFileSync(f, 'utf8')))
    .join('\n')

  it('§0 i18n/ 下的每个词典文件都登记在本测试里', () => {
    const onDisk = [
      ...fs.readdirSync(path.join(srcRoot, 'i18n', 'en')).map((f) => `en/${f}`),
      'zh.ts',
    ]
      .filter((f) => f.endsWith('.ts') && f !== 'en/index.ts')
      .sort()
    expect(Object.keys(DICTIONARIES).sort()).toEqual(onDisk)
  })

  it('§1 同一个 key 不出现在两个 en 词典里（spread 合并会静默覆盖译文）', () => {
    // zh.ts 是另一个 locale（英文源串 → 中文），同一个 key 与 en 并存是设计使然，不在比对范围
    const owner = new Map<string, string[]>()
    for (const [file, dict] of Object.entries(DICTIONARIES)) {
      if (!file.startsWith('en/')) continue
      for (const key of Object.keys(dict)) {
        owner.set(key, [...(owner.get(key) ?? []), file])
      }
    }
    const clashes = [...owner]
      .filter(([, files]) => files.length > 1)
      .map(([key, files]) => `${JSON.stringify(key)} <- ${files.join(' + ')}`)
    expect(
      clashes,
      '以下 key 在多个词典里重复定义 —— 后 spread 的会静默覆盖先前的译文。只保留一处（模块专属词条归各自词典，跨模块的归 common.ts）；同一个中文词在不同处词性不同（如「启用」既是动作又是状态），改源文案拆成两个 key，不要靠覆盖。\n',
    ).toEqual([])
  })

  it('§2 每个词条都有消费面（没有死词条）', () => {
    const dead: string[] = []
    for (const [file, dict] of Object.entries(DICTIONARIES)) {
      for (const key of Object.keys(dict)) {
        if (DYNAMIC_KEYS.includes(key) || REGISTRY_KEYS.has(key)) continue
        if (!new RegExp(`['"\`]${escapeRe(key)}['"\`]`).test(haystack))
          dead.push(`${file}: ${JSON.stringify(key)}`)
      }
    }
    expect(
      dead,
      '以下词条在源码里找不到任何引用 —— 删功能请连词条一起删（或把新增的 t() 调用写上）。\n',
    ).toEqual([])
  })

  it('§2b DYNAMIC_KEYS 里没有已经能按字面找到或已删除的 key（清单保持诚实）', () => {
    const allKeys = new Set(Object.values(DICTIONARIES).flatMap((dict) => Object.keys(dict)))
    const stale = DYNAMIC_KEYS.filter(
      (key) => !allKeys.has(key) || new RegExp(`['"\`]${escapeRe(key)}['"\`]`).test(haystack),
    )
    expect(stale).toEqual([])
  })

  it('§3 人格库的每个部门标签在中英文界面都有译名（新增分部漏翻就红）', () => {
    const enDict: Record<string, string> = Object.assign(
      {},
      ...Object.entries(DICTIONARIES)
        .filter(([file]) => file.startsWith('en/'))
        .map(([, dict]) => dict),
    )
    const gateway = path.resolve(srcRoot, '..', '..', 'gateway')
    const missing: string[] = []
    for (const lib of ['builtin-library', 'quickstart-library']) {
      const file = path.join(gateway, lib, 'divisions.json')
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        divisions: Record<string, { label?: string }>
      }
      for (const [key, div] of Object.entries(data.divisions)) {
        const label = div.label ?? key
        // 中文标签在 zh 模式回退 key 本身、英文标签在 en 模式回退 key 本身，只需补另一个方向
        const cjk = /[\u4e00-\u9fff]/.test(label)
        if (!cjk && !zh[label]) missing.push(`zh: ${lib}/${key} → ${JSON.stringify(label)}`)
        if (cjk && !enDict[label]) missing.push(`en: ${lib}/${key} → ${JSON.stringify(label)}`)
      }
    }
    expect(
      missing,
      '部门标签是库目录数据、经 t(label) 渲染：中文写进 i18n/zh.ts、英文写进 en 词典；英文标签在 en 模式回退 key 本身，也要显式登记一条。\n',
    ).toEqual([])
  })

  it('§4 画布检查器的每个注册表文案在中英文界面都有译名（新增参数漏翻就红）', () => {
    const enDict: Record<string, string> = Object.assign(
      {},
      ...Object.entries(DICTIONARIES)
        .filter(([file]) => file.startsWith('en/'))
        .map(([, dict]) => dict),
    )
    const missing: string[] = []
    // 与 §3 同一口径：英文源串只需中文方向（zh.ts）、中文源串只需英文方向（en 词典）
    for (const key of REGISTRY_KEYS) {
      // CLI 档位名与 HTTP 动词是机器值，两个界面都原样显示
      if (/^(low|medium|high|xhigh|max|GET|POST|PUT|DELETE)$/.test(key)) continue
      const cjk = /[\u4e00-\u9fff]/.test(key)
      if (!cjk && !zh[key]) missing.push(`zh: ${JSON.stringify(key)}`)
      if (cjk && !enDict[key]) missing.push(`en: ${JSON.stringify(key)}`)
    }
    expect(
      missing,
      '注册表（packages/workflow CANVAS_NODES）里这些参数标签 / 说明 / 选项 / 锚点名缺译名 —— 英文源串补 i18n/zh.ts，中文源串补 i18n/en/canvas.ts。\n',
    ).toEqual([])
  })

  it('§4b 注册表键的豁免不是空话：注册表文案至少占词典的一小部分（CANVAS_NODES 读得到）', () => {
    expect(REGISTRY_KEYS.size).toBeGreaterThan(40)
    expect(REGISTRY_KEYS.has('Prompt')).toBe(true)
  })
})
