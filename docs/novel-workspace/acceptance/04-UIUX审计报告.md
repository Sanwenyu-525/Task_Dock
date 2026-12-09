# 小说工作空间 UI/UX 审计报告

依据 [响应式规范](../09-UIUX与响应式规范.md)、[UI 治理](../ui-governance/README.md)与项目公共组件和 Token。浏览器内容视口与真实 Win32 DPI 分开取证，正文当前的 960/1100 CSS 像素检查覆盖 WebView2 内目录。其他页面不得用历史截图代替。当前重点用户路径采用 Task Dock UX 审查规则检查入口、操作后的反馈、重开后可辨认的结果。

## 正常入口与状态台账

`workspaceProfiles.ts` 的小说注册有 20 个模块。13 个专业组件来自 `creative/novel/modules.tsx`。下列各页先执行业务矩阵再做视觉复核。除说明列实际测得的状态，其他格为未执行。加载、错误或跨项目隔离可以用组件用例作为补充，不能记作截图通过。

| 模块 | 实际页面或上下文 | 可复跑资产与本轮状态 |
| --- | --- | --- |
| 概览 | `NovelOverviewSummary` | `NovelOverviewSummary.test.tsx`、`novel-overview-layout.mjs`。未执行 |
| 项目管理 | 共享 `ProjectManagementPanel` | `ProjectManagementPanel.test.tsx`。未执行 |
| 可视化 | 公共 `VisualWorkbenchPanel` | `VisualWorkbenchPanel.test.tsx`。未执行 |
| 正文 | `NovelManuscriptPanel`，目录/专注模式/本章资料/大纲/本书资料/外部资料 | 布局断点、搜索、停笔位置与大纲测试。已取含数据、长章、1100px 目录、编辑、退出重开证据 |
| 场景 | `ScenePlanningPanel` | 已验证两卷同名场景、后页选章、正文和版本往返、未保存场景保护，以及明暗主题下的卷章选择。[同一项目从企划到再次交付](05-实施路线与验收标准.md#同一项目从企划到再次交付)。 |
| 版本 | `RevisionPanel` | 布局/导航和 `RevisionPanel.workflow.test.tsx`。本轮验证有数据、差异、恢复确认和重开 |
| 审校 | `ReviewPanel` | 同名章、后页章、未分卷章与归档查阅均有专项验证。960 像素深色与 1440 像素浅色验证卷章全名、键盘焦点和可视区域。[长篇审校选章与差异定位](05-实施路线与验收标准.md#长篇审校选章与差异定位)。 |
| 连续性 | `ContinuityPanel` | `ContinuityPanel.test.tsx`、`novel-continuity-flow.mjs`。未执行 |
| 故事规划 | `StoryPlanningPanel` 的企划、大纲、主支线三个子视图 | `StoryPlanningPanel.test.tsx`、brief 和 daily 分项。未执行 |
| 时间线 | 事件列表、泳道、时间轴 | Windows Dev 已复验按关联找事件、在零结果直接改词、区分同名呈现章及翻回原事件。[长篇时间线检索与交付复验](05-实施路线与验收标准.md#长篇时间线检索与交付复验)。 |
| 人物 | `CharactersPanel` | 已核对同名人物、正文引用、键盘焦点及返回来源章节。见[图谱与写作位置](05-实施路线与验收标准.md#图谱与写作位置)。 |
| 人物弧光 | `CharacterArcPanel` | `CharacterArcPanel.test.tsx`。未执行 |
| 世界观 | `WorldviewPanel` 六类详情 | 已从图谱进入六类设定并经各自引用回到正文。见[图谱与写作位置](05-实施路线与验收标准.md#图谱与写作位置)。 |
| 图谱 | `SettingsGraphPanel` 三种视图 | 组件验证三视图的同名识别。桌面经全局关系网络打开人物、世界观和叙事对象，见[图谱与写作位置](05-实施路线与验收标准.md#图谱与写作位置)。 |
| 伏笔 | `StoryThreadPanel` | `StoryThreadPanel.test.tsx`。未执行 |
| 写作事项 | `GenericItemsPanel` | `GenericItemsPanel.test.tsx`。未执行 |
| 任务关联 | `ProjectTaskLinksPanel` | `ProjectTaskLinksPanel.test.tsx`。未执行 |
| 出版与交付 | `PublishOverviewPanel`，从导出历史进入 `NovelTextExportPanel`、Beta | 本轮验证目录多选、反序勾选、导出历史详情、两份文件重开回读。试读反馈已实测浅色与深色、620px 内容视口的键盘聚焦与无横向溢出、交付原稿读取失败后重试，以及整书第 101 项的分页与搜索。[桌面记录与截图](05-实施路线与验收标准.md#试读原稿与审校闭环) |
| 项目推进 | `ProjectProgressPanel` 和写作活动日历 | `ProjectProgressPanel.test.tsx`、`novel-writing-activity.mjs`。未执行 |
| 项目设置 | `ProjectSettingsPanel`，包含项目资源 | `ProjectSettingsPanel.test.tsx`、`novel-project-resources.mjs`。未执行 |

候选从笔记编辑器保存后进入。扫描来源用于将稿件导入卷章，「本书资料」用于查阅已关联笔记和原件。「本章资料」随当前章节加载。进入这些条件子视图与进入独立模块一样记录对象和状态。项目布局隐藏项先恢复默认，避免把入口的隐藏误判为未注册。

## 状态验收与截图

每页分别核对初次进入、有数据、无数据、加载、错误、只读、编辑、删除确认、窄容器、长内容、主题切换和切页一致性。纯读页没有的写入动作须记录为不适用并注明原因。实测留存同状态浅/深色、默认宽度和最小 960 DIP，按业务补加载、错误、删除或冲突。壳层还核对 1200、1440、1920 DIP，窗口取证记录 HWND 矩形及实际 DPI，历史 DPI 样本不得算作当前运行。

本轮长篇用真实 WebView2 和隔离数据。95 章列表以「第60章」和 `60` 找到中文章号。单输 `1`，结果为两卷的第一章。在 960px 和 1100px 内容视口核对目录没有横向溢出，可见长章的全部正文。续写后再开仍有同一章、非零选区和滚动。选章搜索更改筛选后保留前次勾选。其他页面、主题和规格各自需要证据。证据 `tmp/acceptance/novel-long-manuscript/full-DKLbLZ/evidence.json` 与同目录图片。

窄档工具区的单按钮宽度曾把「收起卷章目录」挤出侧栏。目录按两个按钮实际尺寸布局后，在 960px 和 1100px 两档均测得零横向溢出，按钮在边界内。在 960px 下录有独立的修复前后截图和坐标。这两档是 WebView2 内容视口，Win32 DPI 尚无本轮数据。证据 `tmp/acceptance/novel-long-manuscript/directory-viewport-full-zHzWzB/evidence.json`。

已看到的流程风险包括图谱点详情丢失实体 ID、时间线主地点过滤、世界观详情显示占位而缺少实际关系，以及出版页对历史快照的当前标记。修复与验证条件见[缺陷清单](03-缺陷与根因清单.md)。

v152 的实际桌面截图覆盖连续性转换前预览、审校来源凭证、试读版本删除被阻止，以及作者处理反馈后重新获得删除确认。首次截图发现证据与反馈的项目符号贴边被裁。改用现有间距 Token 后，脚本断言两个列表的内边距都足以显示项目符号。浅色默认宽度已复验。该规则历史标题仍可显示 `planned` 等内部状态词，窄窗和深色另行核验。截图与脚本入口见[跨模块修复记录](05-实施路线与验收标准.md#跨模块修复与连续性转审校)。

v153–v154 实际发现从审校跳到版本面板时，正确差异已经加载，但位于折叠线下。现目标区完成定位后取得焦点，返回原问题的按钮移到差异工具栏。桌面脚本断言差异区进入视口且取得焦点。复查页实测可在「再次检出」筛选定位已修复的问题并逐次展开展示旧证据。浅色默认宽度已复验，完整多主题和系统 DPI 另验。证据见[修订复核与连续性观察](05-实施路线与验收标准.md#修订复核与连续性观察)。
