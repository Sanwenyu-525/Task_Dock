export const messages = {
  // 能力中心 context 工作台 v118 文案（按域独立维护；共享基础键见 capability-center/capture）。

  // ── Profile 列表 ──────────────────────────────────────────────
  "cap.ctx.scope.global": "全局",
  "cap.ctx.scope.project": "项目",
  "cap.ctx.scope.orphaned": "孤儿配置",
  "cap.ctx.defaultBadge": "默认",
  "cap.ctx.setDefault": "设为默认",
  "cap.ctx.defaultDeleteHint":
    "该 Profile 是项目的显式默认项；删除后项目将没有默认 Profile，未显式绑定的任务按安全回退策略处理。",
  "cap.ctx.entrySummary": "{kb} 库 · {skills} Skill · {tools} 工具 · {tasks} 任务",
  "cap.ctx.setDefaultDone": "已设为项目默认 Profile",
  "cap.ctx.setDefaultError": "设为默认失败：{error}",
  "cap.ctx.nameRequired": "Profile 名称不能为空",
  "cap.ctx.orphanHint": "原项目已删除；转为全局前请确认其中绑定的资源仍然可用。",

  // ── 资源配置选择器 ────────────────────────────────────────────
  "cap.ctx.resourceSection": "资源配置",
  "cap.ctx.pickKb": "选择知识库",
  "cap.ctx.pickSkills": "选择 Skill",
  "cap.ctx.pickTools": "选择 MCP 工具",
  "cap.ctx.pickTasks": "选择任务",
  "cap.ctx.pickerSearch": "搜索候选…",
  "cap.ctx.pickerEmpty": "没有可选项",
  "cap.ctx.pickerSelected": "已选 {count} 项",
  "cap.ctx.scopeHint": "作用域：{scope}",
  "cap.ctx.riskHint": "风险：{risk}",
  "cap.ctx.optionsLoading": "候选加载中…",
  "cap.ctx.optionsError": "候选加载失败：{error}",

  // ── 装配预览 ───────────────────────────────────────────────────
  "cap.ctx.previewSection": "装配预览",
  "cap.ctx.previewRun": "刷新预览",
  "cap.ctx.previewLoading": "正在装配…",
  "cap.ctx.previewError": "装配预览失败：{error}",
  "cap.ctx.previewEmpty": "尚无预览结果；调整资源配置后点击「装配预览」。",
  "cap.ctx.previewProfile": "Profile：{name}",
  "cap.ctx.previewProject": "项目：{project}",
  "cap.ctx.previewNoProject": "项目：未绑定",
  "cap.ctx.queryLabel": "检索关键词",
  "cap.ctx.budgetTitle": "字符预算",
  "cap.ctx.budgetUsed": "已用 {used} / {max} 字符",
  "cap.ctx.budgetTruncated": "预算已截断：超出上限的内容未装配",
  "cap.ctx.sectionChars": "{chars} 字符",
  "cap.ctx.excludedTitle": "被排除资源",
  "cap.ctx.excludedEmpty": "没有被排除的资源",
  "cap.ctx.excludedReason": "原因：{reason}",

  // ── 任务级绑定 ─────────────────────────────────────────────────
  "cap.ctx.taskBindingSection": "任务级 Profile 绑定",
  "cap.ctx.bindingTask": "任务",
  "cap.ctx.bindingCurrent": "当前绑定",
  "cap.ctx.bindingProfile": "绑定 Profile",
  "cap.ctx.bindingNone": "未绑定 Profile",
  "cap.ctx.bindingUnbind": "解除绑定",
  "cap.ctx.bindingSave": "保存绑定",
  "cap.ctx.bindingCleared": "已解除任务绑定",
  "cap.ctx.bindingSaved": "任务绑定已保存",
  "cap.ctx.bindingHint":
    "任务显式指定的 Profile 优先于项目默认项；未绑定时按项目默认 Profile 与安全回退策略处理。",

  // ── 状态与边界说明 ────────────────────────────────────────────
  "cap.ctx.agentAccessNote":
    "Agent 实际可访问的资源以 Agent 身份授权（agent_access）为准；本页只做装配预览，不修改 Agent 权限与上下文加载逻辑。",
  "cap.ctx.discardTitle": "放弃未保存修改？",
  "cap.ctx.discardDetail": "当前 Profile 有未保存修改，切换 Profile 或离开页面将丢失草稿。",
  "cap.ctx.conflict": "归属冲突：该 Profile 绑定的项目或部分资源已不可用，请检查归属后重新保存。",
  "cap.ctx.notFound": "该 Profile 不存在或已被删除。",
  "cap.ctx.loadError": "加载上下文失败：{error}",
  "cap.ctx.saveError": "保存失败：{error}",
  "cap.ctx.deleteError": "删除失败：{error}",
} as const;
