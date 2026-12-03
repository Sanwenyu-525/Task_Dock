# 跨 Profile 兼容矩阵

- 核对日期：2026-12-03
- 依据：`src/workspace/workspaceProfiles.ts`（模块注册）、`src/workbench/ProjectWorkspacePanel.tsx`（公共页装配）。
- 结论口径：**静态核对**与**运行时验证**分开记录；本轮只做文档治理，未在开发 / 游戏 / 漫剧 / 通用 Profile 下启动应用或跑测试，运行时列一律标「未执行」。

## 一、Profile × 页面适用矩阵

图例：`●` 本 Profile 注册并渲染；`○` 本 Profile 不注册；`*` 共享页（需跨 Profile 回归）。

| 页面 / module ID | 开发 | 游戏 | AI 漫剧 | 通用 | 小说 | 类型 |
|---|---|---|---|---|---|---|
| 01 项目管理 `projectManagement` | ● * | ● * | ● * | ● * | ● * | 公共页 |
| 02 场景规划 `scenePlanning` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 03 版本管理 `revisions` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 04 修订与审校 `review` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 05 连续性检查 `continuity` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 06 故事规划 `storyPlanning` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 07 故事时间线 `timeline` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 08 人物档案 `characters` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 09 人物弧光 `characterArcs` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 10 世界观资料 `worldview` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 11 设定关系图谱 `settingsGraph` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 12 伏笔与线索 `threads` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 13 写作事项 `items` | ● * | ● * | ○ | ● * | ● * | 公共页 |
| 14 任务关联 `links` | ● * | ● * | ● * | ● * | ● * | 公共页 |
| 15 出版与交付 `publish` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 16 项目推进 `projectProgress` | ○ | ○ | ○ | ○ | ● | 小说专属 |
| 17 项目设置 `settings` | ● * | ● * | ● * | ● * | ● * | 公共页 |

说明：漫剧 Profile 的模块为 `episodes / shots / characters / assets / prompts / links / settings`，不含 `items`，因此 13 号页按「4 Profile」处理（任务书已按源码写明）。

## 二、共享页面注册行与装配行

| 页面 | 注册行（`workspaceProfiles.ts`） | 装配位置（`ProjectWorkspacePanel.tsx`） |
|---|---|---|
| 01 项目管理 | 643 / 656 / 668 / 683 / 696 | `:1168` |
| 13 写作事项 | 645 / 658 / 688 / 712（漫剧无） | `:1191` |
| 14 任务关联 | 650 / 662 / 677 / 689 / 713 | `:1252` |
| 17 项目设置 | 651 / 663 / 678 / 690 / 716 | `:1271` |

## 三、共享页改造红线（已写入各任务书「跨 Profile 兼容」章节）

1. **文案**：事项名词（`itemsNoun`）、阶段提示、空态提示由父级按 Profile 注入，禁止在面板内写死「开发事项」或小说专属措辞。
2. **导航注册与模块分发**：禁止修改 `workspaceProfiles.ts` 的模块数组、顺序、`defaultModule`、`navGroups`；禁止修改 `ProjectWorkspacePanel.tsx` 的分支装配。
3. **公共数据契约**：禁止改 `workspace_project_save`、`planningUpdateProjectRoot`、`workspace_items`、`workspace_task_links`、`list_tasks` 的字段或入参语义。
4. **共享 CSS**：13 号页无独立 CSS，样式位于 `ProjectWorkspacePanel.css` 的 `.ws-items-*` 段（其中 `.ws-items-card, .ws-links-card` 同时服务两页）；共享规则修改必须证明不泄漏到无关页面，否则改为本页作用域选择器。
5. **组件属性**：14 号页的 `subjectLabel`、`linkOrigins` 等由父级注入，开发专属三来源区块（`:205-319`）必须保持条件渲染。
6. **小说专属模块**（15 / 16）只允许消费公共 `projectManagement` 的只读数据，不得为便利修改公共计划数据通道。

## 四、逐页跨 Profile 回归证据

| 页面 | 静态核对（本轮实际执行） | 运行时 / 测试 | 截图 | 结论 |
|---|---|---|---|---|
| 01 项目管理 | 已核对 5 Profile 注册行 + 壳层装配 + 无小说专属分支 | 未执行 | 未执行 | 静态通过；运行时未验证 |
| 13 写作事项 | 已核对 4 Profile 注册行（漫剧无）+ 父级文案注入 + 共享 CSS 归属 | 未执行 | 未执行 | 静态通过；运行时未验证 |
| 14 任务关联 | 已核对 5 Profile 注册行 + 父级属性注入 + 条件区块 | 未执行 | 未执行 | 静态通过；运行时未验证 |
| 17 项目设置 | 已核对 5 Profile 注册行 + 双聚合保存不依赖 Profile | 未执行 | 未执行 | 静态通过；运行时未验证 |

## 五、风险与后续动作

- 共享页的真实回归需要至少在开发与通用 Profile 下各跑一遍页面级测试或启动应用核对文案；本轮任务边界禁止改业务代码，因此未执行。
- 若后续页面改造需要调整共享 CSS，建议先在本目录记录影响面，再在 `styles:guard` 与视觉回归中增加对应 Profile 的截图证据。
- 本矩阵与各任务书内「跨 Profile 兼容」章节互为索引：任务书给执行约束，本矩阵给适用范围与证据状态。
