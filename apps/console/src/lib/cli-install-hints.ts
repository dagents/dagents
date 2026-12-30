/**
 * cli-install-hints.ts —— 每个 CLI 运行时的安装入口（2026-12-31 产品经理走查第 3 轮 P3-5）。
 *
 * 「CLI 运行时」页此前对未安装的运行时只说一句「请参考各 CLI 官方文档安装」——没有
 * 链接、没有命令，用户只能离开产品自己去搜（≥3 步、大概率装错）。这里给两个就地入口：
 * 可复制的安装命令 + 官方安装指南。npm 包名与 `docker-entrypoint.sh` 的
 * `DAGENTS_CLI_INSTALL` 装的是同一批；加一个运行时 = agents-catalog 加一条 + 这里加一条。
 */
import type { AgentKind } from './agents-catalog'

export interface CliInstallHint {
  /** 一行可复制的安装命令（npm 全局安装——两个运行时官方文档给的都是这条）。 */
  command: string
  /** 官方安装指南（含 Node 版本要求、登录步骤）。 */
  docsUrl: string
}

export const CLI_INSTALL_HINTS: Record<AgentKind, CliInstallHint> = {
  claude: {
    command: 'npm install -g @anthropic-ai/claude-code@latest',
    docsUrl: 'https://code.claude.com/docs/en/setup',
  },
  openclaw: {
    command: 'npm install -g openclaw@latest',
    docsUrl: 'https://docs.openclaw.ai/install',
  },
}

/** 没在表里的 kind（旧网关多报了一个） → null，界面不出安装行。 */
export function cliInstallHint(kind: string): CliInstallHint | null {
  return Object.hasOwn(CLI_INSTALL_HINTS, kind) ? CLI_INSTALL_HINTS[kind as AgentKind] : null
}
