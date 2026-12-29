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

  // 画布检查器的参数标签 / 说明 / 出句柄锚点名（@dagents/workflow 注册表 CANVAS_NODES 里的英文源串；
  // form-engine / NodeView / EdgeView 经 t(label) 渲染，词典卫生 §4 盯着注册表每一条都有译名）
  Variables: '变量',
  Agent: '智能体',
  'Max Iterations': '最大轮数',
  'Output Schema (JSON)': '输出结构（JSON）',
  Model: '模型',
  'System Prompt': '系统提示词',
  Prompt: '提示词',
  Temperature: '采样温度',
  Method: '请求方法',
  URL: 'URL',
  Headers: '请求头',
  Body: '请求体',
  Conditions: '条件',
  'Default Output': '默认输出',
  Items: '数据项',
  Concurrency: '并行度',
  'While Condition': '继续条件',
  'Flow ID': '目标流程',
  Input: '输入',
  'Input Type': '输入类型',
  Options: '选项',
  Text: '文本',
  Code: '代码',
  Parameters: '参数',
  Output: '输出',
  Data: '数据',
  Status: '状态',
  True: '是',
  False: '否',
  'Iteration Body': '迭代体',
  Result: '结果',
  'Subflow Output': '子流程输出',
  Response: '响应',
  Select: '下拉选择',
  Confirm: '确认',
  'Initial variables for the flow': '流程的初始变量',
  'Array of condition rules (OR logic)': '条件规则数组（OR 逻辑）',
  'JSON array — the body connected to the Iteration anchor runs once per item':
    'JSON 数组——连接到「迭代体」锚点的节点对每一项各跑一次',
  'Choices for inputType=select': 'inputType=select 时的选项',
}
