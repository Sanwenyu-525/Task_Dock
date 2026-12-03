# 小说工作空间页面任务书索引（17 份）

本目录是小说工作空间 17 个页面 UI 改造任务书的**唯一正式归档**。每份任务书可独立交给一个 Subagent 执行，执行者无需依赖其他页面任务书。

## 使用方式

1. 按页面编号取对应任务书，先读其中 §0「任务身份与执行边界」列出的必读规范。
2. 任务书中的源码事实以编写时（2026-12-03）工作区实测为准；执行前必须重新读取当前源码，若与任务书不一致，以源码为准并在交付报告中列出差异。
3. 共享页任务书（01 / 13 / 14 / 17）必须同时阅读其「跨 Profile 兼容」章节，改造不得影响其他工作空间。
4. 修订任务书时同步更新本 README 的索引表与 [修订记录.md](修订记录.md)。

## 主索引

| 编号 | 名称 | module ID | React 组件 | CSS | 测试 | 共享模块 | 适用范围 |
|---|---|---|---|---|---|---|---|
| 01 | 项目管理 | `projectManagement` | `src/workbench/ProjectManagementPanel.tsx` | `src/workbench/ProjectManagementPanel.css` | `ProjectManagementPanel.test.tsx` | 是（5 Profile） | 开发 / 游戏 / AI 漫剧 / 通用 / 小说 |
| 02 | 场景规划 | `scenePlanning` | `src/workbench/creative/novel/ScenePlanningPanel.tsx` | `src/workbench/creative/novel/sceneBoard.css` | `ScenePlanningPanel.test.tsx` | 否 | 小说 |
| 03 | 版本管理 | `revisions` | `src/workbench/creative/novel/RevisionPanel.tsx` | `src/workbench/creative/novel/revisionOverview.css` | `RevisionPanel.test.tsx`、`RevisionPanel.cli.test.tsx` | 否 | 小说 |
| 04 | 修订与审校 | `review` | `src/workbench/creative/novel/ReviewPanel.tsx` | `src/workbench/creative/novel/reviewPanel.css` | `ReviewPanel.test.tsx`、`ReviewPanel.cli.test.tsx` | 否 | 小说 |
| 05 | 连续性检查 | `continuity` | `src/workbench/creative/novel/ContinuityPanel.tsx` | `src/workbench/creative/novel/continuityDetail.css` | `ContinuityPanel.test.tsx`、`ContinuityPanel.cli.test.tsx` | 否 | 小说 |
| 06 | 故事规划 | `storyPlanning` | `src/workbench/creative/novel/StoryPlanningPanel.tsx` | `src/workbench/creative/novel/storyPlanning.css`（含 `storyPlanningBrief.css`、`storyPlanningOutline.css`） | `StoryPlanningPanel.test.tsx`、`StoryPlanningPanel.brief.test.tsx` | 否 | 小说 |
| 07 | 故事时间线 | `timeline` | `src/workbench/creative/novel/TimelinePanel.tsx` | `src/workbench/creative/novel/timeline.css`（含 `timelineAxis.css`、`timelineCards.css`） | `TimelinePanel.test.tsx`、`TimelinePanel.cli.test.tsx`、`TimelinePanel.state.test.tsx` | 否 | 小说 |
| 08 | 人物档案 | `characters` | `src/workbench/creative/novel/CharactersPanel.tsx` | `src/workbench/creative/novel/charactersProfile.css` | `CharactersPanel.test.tsx` | 否 | 小说 |
| 09 | 人物弧光 | `characterArcs` | `src/workbench/creative/novel/CharacterArcPanel.tsx` | `src/workbench/creative/novel/arcThreads.css` | `CharacterArcPanel.test.tsx`、`CharacterArcPanel.cli.test.tsx` | 否 | 小说 |
| 10 | 世界观资料 | `worldview` | `src/workbench/creative/novel/WorldviewPanel.tsx` | `src/workbench/creative/novel/worldviewOverview.css` | `WorldviewPanel.test.tsx` | 否 | 小说 |
| 11 | 设定关系图谱 | `settingsGraph` | `src/workbench/creative/novel/SettingsGraphPanel.tsx` | `src/workbench/creative/novel/settingsGraph.css` | `SettingsGraphPanel.test.tsx` | 否 | 小说 |
| 12 | 伏笔与线索 | `threads` | `src/workbench/creative/novel/StoryThreadPanel.tsx` | `src/workbench/creative/novel/storyThread.css` | `StoryThreadPanel.test.tsx`、`StoryThreadPanel.cli.test.tsx` | 否 | 小说 |
| 13 | 写作事项 | `items` | `src/workbench/GenericItemsPanel.tsx` | `src/workbench/ProjectWorkspacePanel.css`（`.ws-items-*` 段） | `GenericItemsPanel.test.tsx` | 是（4 Profile，无漫剧） | 开发 / 游戏 / 通用 / 小说 |
| 14 | 任务关联 | `links` | `src/workbench/ProjectTaskLinksPanel.tsx` | `src/workbench/ProjectTaskLinksPanel.css` | `ProjectTaskLinksPanel.test.tsx` | 是（5 Profile） | 开发 / 游戏 / AI 漫剧 / 通用 / 小说 |
| 15 | 出版与交付 | `publish` | `src/workbench/creative/novel/PublishOverviewPanel.tsx` | `src/workbench/creative/novel/publishOverview.css` | `PublishOverviewPanel.test.tsx` | 否 | 小说 |
| 16 | 项目推进 | `projectProgress` | `src/workbench/creative/novel/ProjectProgressPanel.tsx` | `src/workbench/creative/novel/projectProgress.css` | `ProjectProgressPanel.test.tsx` | 否 | 小说 |
| 17 | 项目设置 | `settings` | `src/workbench/ProjectSettingsPanel.tsx` | `src/workbench/ProjectSettingsPanel.css` | `ProjectSettingsPanel.test.tsx` | 是（5 Profile） | 开发 / 游戏 / AI 漫剧 / 通用 / 小说 |

> 测试文件列省略目录前缀：`src/workbench/` 根目录的为公共页测试，其余均在 `src/workbench/creative/novel/` 下。

## 逐份任务书

- [01_项目管理页面.md](01_项目管理页面.md)
- [02_场景规划页面.md](02_场景规划页面.md)
- [03_版本管理页面.md](03_版本管理页面.md)
- [04_修订与审校页面.md](04_修订与审校页面.md)
- [05_连续性检查页面.md](05_连续性检查页面.md)
- [06_故事规划页面.md](06_故事规划页面.md)
- [07_故事时间线页面.md](07_故事时间线页面.md)
- [08_人物档案页面.md](08_人物档案页面.md)
- [09_人物弧光页面.md](09_人物弧光页面.md)
- [10_世界观资料页面.md](10_世界观资料页面.md)
- [11_设定关系图谱页面.md](11_设定关系图谱页面.md)
- [12_伏笔与线索页面.md](12_伏笔与线索页面.md)
- [13_写作事项页面.md](13_写作事项页面.md)
- [14_任务关联页面.md](14_任务关联页面.md)
- [15_出版与交付页面.md](15_出版与交付页面.md)
- [16_项目推进页面.md](16_项目推进页面.md)
- [17_项目设置页面.md](17_项目设置页面.md)

## 共享模块事实（源码核对，2026-12-03）

注册表：`src/workspace/workspaceProfiles.ts`。以下行号为模块条目行，非数组声明行。

| module ID | 开发 | 游戏 | AI 漫剧 | 通用 | 小说 | 数量 |
|---|---|---|---|---|---|---|
| `projectManagement` | 643 | 656 | 668 | 683 | 696 | 5 |
| `visuals` | 644 | 657 | 669 | 684 | 697 | 5 |
| `items` | 645 | 658 | — | 688 | 712 | 4 |
| `links` | 650 | 662 | 677 | 689 | 713 | 5 |
| `settings` | 651 | 663 | 678 | 690 | 716 | 5 |
| `publish` | — | — | — | — | 714 | 1 |
| `projectProgress` | — | — | — | — | 715 | 1 |

- 四个公共页由 `src/workbench/ProjectWorkspacePanel.tsx` 在模块分支内装配：`ProjectManagementPanel`（1168）、`GenericItemsPanel`（1191）、`ProjectTaskLinksPanel`（1252）、`ProjectSettingsPanel`（1271）。
- `projectManagement` 由工作空间壳直接渲染，不进 `CreativeModuleHost`，也不进任何专业领域注册表（`workspaceProfiles.ts:31-34` 注释）。
- 漫剧 Profile 不使用 `items` 模块，13 号任务书的"4 Profile"结论据此而来。

## 维护责任与修订规则

- **维护责任**：小说工作空间 UI 治理维护者负责本目录全部任务书；共享页（01 / 13 / 14 / 17）的改动还需对应公共组件所有者复核。
- **修订触发条件**：页面结构或数据契约变化、共享模块注册范围变化、公共组件 API 变化、源码事实与任务书不符。
- **修订流程**：
  1. 先读当前源码与对应任务书，确认差异点；
  2. 只改受影响的章节，保留原有章节编号与 §0 公共契约；
  3. 在 [修订记录.md](修订记录.md) 追加一条（日期 / 页码范围 / 变更摘要 / 核对人）；
  4. 同步更新本 README 的索引表；
  5. 重跑格式检查脚本，确保无 TeX 转换残留标记、无字面转义换行、标题连续、列表与表格完好。
- **禁止**：删除原有业务约束、把"已实现能力"改写成"待开发需求"、把未核实内容写成已验证。

## 格式契约（P0）

每份任务书必须满足：

1. 首行为唯一一级标题：`# Subagent NN｜<页面名>页面 UI 改造`，其后空行；
2. 第三行为 blockquote 引言；
3. 正文从 `## 0. 任务身份与执行边界` 开始，依次 `## 1.` 到 `## 10. 测试与验收`，编号连续，可追加后续章节；
4. 代码块围栏与行内反引号成对；列表为独立行项目符号；表格含表头与分隔行；
5. 不得出现 TeX 转换残留标记（花括号 + 等号 + tex 形式）、字面转义换行串、反斜杠转义的中文标点。

检查命令：`node tmp/novel-docs-governance/check-taskdocs.mjs docs/novel-workspace/ui-governance/page-prompts`。

## 相关治理文档

- 上级入口：[../README.md](../README.md)
- 目标架构：[../01-目标架构与布局契约.md](../01-目标架构与布局契约.md)
- 公共组件与空态：[../02-公共组件与空态规范.md](../02-公共组件与空态规范.md)
- 改造与验收标准：[../03-小说工作空间改造与验收标准.md](../03-小说工作空间改造与验收标准.md)
- 四模块统一页面契约：[../05-四模块样板设计规范与统一页面契约.md](../05-四模块样板设计规范与统一页面契约.md)

## 配套核对文档

- [修订记录.md](修订记录.md)：P0 格式修复与事实修正的逐项记录。
- [页面文件清单.md](页面文件清单.md)：17 页任务书与组件 / CSS / 测试路径的对应清单。
- [源码事实核对矩阵.md](源码事实核对矩阵.md)：17 页断言与源码行号的对照。
- [跨Profile兼容矩阵.md](跨Profile兼容矩阵.md)：四个共享页的适用范围与回归证据状态。
- [格式检查报告.md](格式检查报告.md)：17 份任务书的机器检查结果。
- [ZIP完整性检查报告.md](ZIP完整性检查报告.md)：交付压缩包的成员与校验和。
- [交付清单.md](交付清单.md)：验收要求与证据路径的逐项对照。
