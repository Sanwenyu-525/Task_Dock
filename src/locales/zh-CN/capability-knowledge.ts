// 能力中心 knowledge 工作台文案（按域独立维护，避免并行冲突）。
// 仅承载 D1 知识库工作台新增键；历史键仍在 capture.ts，本文件不重复定义。

export const messages = {
  // ── 左栏：作用域导航与统计 ──
  "cap.kb.nav.title": "知识库导航",
  "cap.kb.nav.globalStats": "全局统计",
  "cap.kb.nav.viewStats": "当前视图",
  "cap.kb.nav.group.global": "全局库",
  "cap.kb.nav.group.project": "项目库",
  "cap.kb.nav.group.workspace": "工作区库",
  "cap.kb.nav.group.unowned": "未归属",
  "cap.kb.nav.counts": "{docs} 文档 · {indexed} 已索引 · {failed} 失败",

  // ── 中栏：筛选与检索结果 ──
  "cap.kb.filter.source": "来源类型",
  "cap.kb.filter.source.all": "全部来源",
  "cap.kb.search.rank": "第 {rank} 位",
  "cap.kb.search.hitStatus": "状态 {status}",
  "cap.kb.search.noResultHint": "未在当前作用域找到「{query}」，请调整关键词或作用域。",
  "cap.kb.docs.emptyAction": "从下方入口导入资料",
  "cap.kb.more": "加载更多",

  // ── 导入结果 ──
  "cap.kb.import.reportTitle": "本次导入结果",
  "cap.kb.import.item.imported": "已导入",
  "cap.kb.import.item.skipped": "已跳过",
  "cap.kb.import.item.duplicate": "重复",
  "cap.kb.import.item.failed": "失败",
  "cap.kb.import.failedReason": "{path}：{reason}",
  "cap.kb.import.retry": "重试",
  "cap.kb.import.notePlaceholder": "搜索并选择笔记",
  "cap.kb.import.capturePlaceholder": "搜索并选择收集箱条目",

  // ── 关联实体选择器 ──
  "cap.kb.link.kind.task": "任务",
  "cap.kb.link.kind.project": "项目",
  "cap.kb.link.kind.note": "笔记",
  "cap.kb.link.kind.agent_session": "Agent 会话",
  "cap.kb.link.kind.workflow": "工作流",
  "cap.kb.link.kind.file": "文件",
  "cap.kb.link.pickerPlaceholder": "搜索并选择关联目标",
  "cap.kb.link.optionsLoading": "正在加载可选目标…",
  "cap.kb.link.unsupported.session":
    "当前没有 Agent 会话选择接口；请从 Agent 会话页选择后再关联，本版本不支持输入内部 ID。",
  "cap.kb.link.unsupported.file":
    "当前没有文件选择接口；请先在文件工作区确认来源，本版本不支持输入内部 ID。",

  // ── 右栏：元信息与索引诊断 ──
  "cap.kb.detail.mime": "类型",
  "cap.kb.detail.hash": "内容哈希",
  "cap.kb.detail.updatedAt": "更新时间",
  "cap.kb.detail.diagnostics": "索引诊断",
  "cap.kb.detail.chunkLocate": "检索分块偏移 {offset}",
  "cap.kb.detail.noChunkLocate": "尚未从检索定位分块",

  // ── 通用状态与布局 ──
  "cap.kb.collapse": "折叠侧栏",
  "cap.kb.expand": "展开侧栏",
  "cap.kb.loading": "加载中…",
  "cap.kb.loadError": "加载失败，请重试",
  "cap.kb.scope.projectNone": "当前无项目上下文",
};
