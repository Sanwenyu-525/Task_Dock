export const messages = {
  // 能力中心 recipes 工作台 v118 文案（按域独立维护；共享基础键见 capability-center/capture）。

  // ── 列表分组 ──────────────────────────────────────────────────
  "cap.recipe.group.global": "全局模板",
  "cap.recipe.group.project": "项目配方",
  "cap.recipe.ownerProject": "归属项目：{name}",
  "cap.recipe.noProject": "全局模板",
  "cap.recipe.lastRun": "最近运行：{status} · {time}",
  "cap.recipe.lastRunNone": "尚未运行",
  "cap.recipe.newOwnerProject": "归属项目（可空：全局模板）",

  // ── 步骤编排 ───────────────────────────────────────────────────
  "cap.recipe.stepSettings": "步骤配置",
  "cap.recipe.moveUp": "上移",
  "cap.recipe.moveDown": "下移",
  "cap.recipe.insertStep": "插入步骤",
  "cap.recipe.removeStep": "删除步骤",
  "cap.recipe.stepCountMax": "步骤数已达上限 20",
  "cap.recipe.argsEditor": "参数 JSON 编辑器",

  // ── 保存前校验 ────────────────────────────────────────────────
  "cap.recipe.validation.nameRequired": "配方名称不能为空",
  "cap.recipe.validation.kbRequired": "知识检索步骤至少选择一个知识库",
  "cap.recipe.validation.queryRequired": "知识检索步骤需要填写查询词",
  "cap.recipe.validation.limitRange": "返回条数需在 1–20 之间",
  "cap.recipe.validation.toolRequired": "MCP 步骤需要选择 Server 与工具",
  "cap.recipe.validation.argsInvalid": "参数 JSON 不合法：{error}",
  "cap.recipe.validation.noteTitleRequired": "保存笔记步骤需要填写标题",

  // ── 运行检查器 ─────────────────────────────────────────────────
  "cap.recipe.runChecker": "运行检查器",
  "cap.recipe.savedVersion": "已保存版本：{version}",
  "cap.recipe.saveBeforeRun": "请先保存配方修改，再检查并执行已保存版本。",
  "cap.recipe.versionChanged": "配方已在其他窗口修改，请重新选择配方以载入最新版本后运行。",
  "cap.recipe.discardDetail": "当前配方有未保存修改，切换将丢失草稿。",
  "cap.recipe.kbScopeHint": "未选择知识库时，检索当前运行作用域内可见的资料。",
  "cap.recipe.prepareTitle": "运行检查结果",
  "cap.recipe.selectProject": "运行项目",
  "cap.recipe.globalScopeNote":
    "全局模板读取项目私有资源时，运行前必须显式选择项目；未选择项目时后端将阻断跨项目读取。",
  "cap.recipe.blockedTitle": "存在阻断项，不能运行",
  "cap.recipe.blockReason": "{index}. {reason}",
  "cap.recipe.warningsTitle": "风险提示",
  "cap.recipe.requiresConfirmation": "需确认",
  "cap.recipe.riskLevel": "风险：{level}",
  "cap.recipe.prepareError": "运行检查失败：{error}",
  "cap.recipe.confirmStepTitle": "确认执行第 {index} 步",
  "cap.recipe.confirmStepTool": "工具：{server} / {tool}",
  "cap.recipe.confirmStepArgs": "参数：{args}",
  "cap.recipe.confirmStepApprove": "确认并继续",
  "cap.recipe.cancelRun": "取消运行",
  "cap.recipe.runCanceled": "运行已取消，后续步骤未启动",

  // ── 步骤/运行状态 ──────────────────────────────────────────────
  "cap.recipe.stepStatus.pending": "待执行",
  "cap.recipe.stepStatus.running": "执行中",
  "cap.recipe.stepStatus.succeeded": "成功",
  "cap.recipe.stepStatus.failed": "失败",
  "cap.recipe.stepStatus.indeterminate": "结果未知",
  "cap.recipe.stepStatus.skipped": "跳过",
  "cap.recipe.stepStatus.cancelled": "已取消",
  "cap.recipe.stepDuration": "耗时 {ms} ms",
  "cap.recipe.stepError": "错误：{error}",
  "cap.recipe.stepUnknownResult": "可能已产生外部副作用，结果未知；请勿自动重试。",
  "cap.recipe.stepOutput": "步骤输出",
  "cap.recipe.runsEmpty": "还没有运行记录。",
  "cap.recipe.runStatus.blocked": "已阻断",
  "cap.recipe.runStatus.cancelled": "已取消",
  "cap.recipe.runStatus.indeterminate": "结果未知",
} as const;
