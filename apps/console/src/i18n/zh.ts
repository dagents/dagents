/**
 * 中文词典 — 极少数「英文源词条」的中文映射。
 *
 * 自然键方案下绝大多数界面文案本身就是中文 key（zh 模式直接显示），
 * 无需中文词典。例外是以英文为源串的少数名词（用量表「Flow」列头、
 * Agent 详情页的 Skills 分区）—— 这里提供英文 → 中文方向，使中文模式下
 * 它们显示为中文；英文模式走 en 词典（Flow → Flow）或回退 key。
 *
 * 另一类是**库目录里的英文数据**：人格库的部门标签（agency-agents 上游
 * divisions.json 的 label，内置库与用户自挂库同名同值）—— 广场 chips 与
 * 工厂名单池经 t(d.label) 渲染，这里补上中文；英文模式回退 key 本身。
 */

export const zh: Record<string, string> = {
  Skills: '技能',
  // 人格库部门（apps/gateway/builtin-library/divisions.json 的 13 个 +
  // agency-agents 上游完整库另有 5 个；挑刺客户第 2 轮：此前中文界面整排英文）
  Academic: '学术',
  Design: '设计',
  Engineering: '工程',
  Finance: '财务',
  'Game Development': '游戏开发',
  GIS: '地理信息',
  Healthcare: '医疗健康',
  Marketing: '市场营销',
  'Paid Media': '付费媒体',
  Product: '产品',
  'Project Management': '项目管理',
  Research: '研究',
  Sales: '销售',
  Security: '安全',
  'Spatial Computing': '空间计算',
  Specialized: '专项',
  Support: '客户支持',
  Testing: '测试',
}
