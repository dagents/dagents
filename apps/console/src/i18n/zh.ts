/**
 * 中文词典 — 极少数「英文源词条」的中文映射。
 *
 * 自然键方案下绝大多数界面文案本身就是中文 key（zh 模式直接显示），
 * 无需中文词典。例外是以英文为源串的少数名词（用量表「Flow」列头、
 * Agent 详情页的 Skills 分区）—— 这里提供英文 → 中文方向，使中文模式下
 * 它们显示为中文；英文模式走 en 词典（Flow → Flow）或回退 key。
 */

export const zh: Record<string, string> = {
  Flow: '工作流',
  Skills: '技能',
}
