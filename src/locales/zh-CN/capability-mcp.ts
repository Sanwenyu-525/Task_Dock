export const messages = {
  // 能力中心 MCP 工作台文案（按域独立维护，避免并行冲突）

  // 通用状态
  "cap.mcp.loading": "加载中…",
  "cap.mcp.empty.action": "添加外部 MCP Server",
  "cap.mcp.transport": "传输方式",
  "cap.mcp.detailTabs": "Server 详情分区",

  // 概览
  "cap.mcp.tab.overview": "概览",
  "cap.mcp.outcome.indeterminate": "结果未知，调用可能已经生效",
  "cap.mcp.tab.history": "调试与调用历史",
  "cap.mcp.serverInfo": "Server 信息",
  "cap.mcp.counts": "能力数量",
  "cap.mcp.resourceCount": "{count} 个资源",
  "cap.mcp.promptCount": "{count} 个提示词",
  "cap.mcp.staleHint": "连接状态与工具列表可能已过期，请重新测试连接。",
  "cap.mcp.securityNote": "安全说明",
  "cap.mcp.securityNoteBody":
    "外部 Server 返回的工具、资源与提示词均按不可信数据展示；风险等级由后端静态分析给出，工具自报的 annotations 只是提示，不构成授权或安全边界。",

  // Tools / 调试器
  "cap.mcp.tool.trusted": "已信任",
  "cap.mcp.tool.annotations": "Annotations（不可信提示）",
  "cap.mcp.tool.annotationsHint": "ToolAnnotations 是 Server 自报的不可信提示，不是安全边界。",
  "cap.mcp.risk.mediumFirstConfirm": "中风险：首次成功调用前需要确认。",
  "cap.mcp.risk.unknownFirstConfirm": "未知风险：首次成功调用前需要确认。",
  "cap.mcp.risk.highEveryConfirm": "高风险：每次调用都需要后端确认令牌。",
  "cap.mcp.allowHighRiskIsPreference":
    "「允许高风险工具」只是偏好设置，不构成执行授权；每次高风险调用仍以后端签发的令牌为准。",
  "cap.mcp.schemaForm": "表单模式",
  "cap.mcp.jsonMode": "JSON 模式",
  "cap.mcp.argsMode": "参数编辑模式",
  "cap.mcp.noSchema": "该工具未声明输入参数 Schema。",
  "cap.mcp.fieldType.string": "文本",
  "cap.mcp.fieldType.number": "数字",
  "cap.mcp.fieldType.boolean": "布尔",
  "cap.mcp.fieldType.enum": "枚举",
  "cap.mcp.fieldType.array": "数组 JSON",
  "cap.mcp.fieldType.object": "对象 JSON",
  "cap.mcp.fieldType.unknown": "原始 JSON",
  "cap.mcp.validation.required": "「{field}」为必填项",
  "cap.mcp.validation.type": "「{field}」应为 {type} 类型",
  "cap.mcp.validation.enum": "「{field}」取值不在允许列表内",
  "cap.mcp.validation.number": "「{field}」不是有效数字",
  "cap.mcp.validation.invalidJson": "「{field}」不是合法 JSON",
  "cap.mcp.request": "请求",
  "cap.mcp.response": "响应",
  "cap.mcp.response.formatted": "格式化 JSON",
  "cap.mcp.response.raw": "原始文本",
  "cap.mcp.response.copy": "复制",
  "cap.mcp.response.duration": "耗时 {duration} ms",
  "cap.mcp.response.empty": "尚未调用；选择工具并提交参数后在此查看响应。",
  "cap.mcp.response.isError": "工具返回错误",
  "cap.mcp.confirmPanel.title": "需要确认后执行",
  "cap.mcp.confirmPanel.detail": "工具「{tool}」风险等级 {risk}，参数摘要：{args}",
  "cap.mcp.confirmPanel.confirm": "确认并执行",
  "cap.mcp.outcome.disabled": "已禁用：所有执行入口将被后端拒绝",
  "cap.mcp.outcome.denied": "后端拒绝了本次调用",
  "cap.mcp.outcome.error": "调用出错",
  "cap.mcp.disabledHint": "启用该 Server 后才能测试连接或调用工具；后端也会统一拒绝已禁用 Server 的执行入口。",

  // Resources / Prompts（当前版本未实现读取/获取）
  "cap.mcp.resources.unsupported": "当前版本不支持读取 Resource",
  "cap.mcp.resources.unsupportedHint":
    "以下为 Server 声明的资源清单；读取内容能力尚未实现，界面不会伪造资源内容。",
  "cap.mcp.copyUri": "复制 URI",
  "cap.mcp.prompts.unsupported": "当前版本不支持获取 Prompt 详情",
  "cap.mcp.prompts.unsupportedHint":
    "以下为 Server 声明的提示词清单；参数详情与正文预览尚未实现，界面不会伪造提示词内容。",
  "cap.mcp.copyName": "复制名称",

  // 调用历史
  "cap.mcp.history.argsNote": "出于安全与隐私，调用正文与参数不会保存在历史记录中；这里只展示已记录的元数据。",
  "cap.mcp.history.id": "记录 ID",
  "cap.mcp.history.tool": "工具",
  "cap.mcp.history.time": "时间",
  "cap.mcp.history.result": "结果",
  "cap.mcp.history.error": "错误",
  "cap.mcp.history.loadMore": "加载更多",
};
