# 23 · Task Dock 全局导航审计清单

> 2026-12-12 · 源码盘点（`main@4f754f4`，含工作区在途改动）。治理规则见 [15 · 全局页面级导航规范](15-section-navigation.md#11-全局导航层级治理2026-12-12)。本表是整改基线，不是功能或桌面验收报告。

| 页面／一级归属 | 二级业务／内容导航 | 三级视图、筛选及工具 | 判断与处理 | 真实入口／状态影响 |
|---|---|---|---|---|
| 全局侧栏及胶囊 | 工作空间、文件、能力中心、组件库、Agent、工作台等 | 搜索、徽标、快捷键不是业务导航 | **保留**一份注册元数据；不因治理重排 ID | `src/lib/navigationRegistry.ts`、`navVisibility.ts`、`FullView.tsx`；显隐顺序为 `navigation_layout`，快捷键另有 `useUiStore.TAB_ORDER` 契约 |
| 工作空间外壳 | 平铺模块；小说另有分组 → 叶子模块 | 布局是操作；沉浸态纵栏替换普通态横栏 | **保留**两种宿主和唯一叶子选中；分组是呈现，不另做持久路由 | `ProjectWorkspacePanel.tsx`、`WorkspaceNavigation.tsx`、`workspaceProfiles.ts`；`useWorkspaceProjectContext.ts` 按项目写回实例布局，切换经过正文落盘、脏稿保护及异步序列 |
| 开发空间 | 事项、仓库与风险、Agent 接续、构建与验收、任务关联、设置、研发管理 | 开发事项看板／列表是局部视图；仓库内变更、分支与 Worktree 保留业务能力 | **保留**项目入口；研发管理单独整改。构建证据与交付验收不是重复业务 | `ProjectWorkspacePanel.tsx`、`workspaceProfiles.ts`、`creative/development/ItemsPanel.tsx`、`GitRiskPanel.tsx`、`BuildTracePanel.tsx`；不变更分支、构建和任务关联入口语义 |
| 研发管理 | 工作项、目标与计划、能力与资源、交付与验收：四个业务分组 | 列表／看板共用列表数据；关系图／路线图同域但不同投影；质量、版本不是同权数据呈现方式 | **整改中，未验收**：工作项视图轻量化；质量是 `planning_features` 当前快照的验收，版本是独立发布记录，保留明确可达入口。构建侧提供证据，交付侧记录验收决策，不合并 | `ProjectManagementPanel.tsx`、`creative/development/lifecycle/LifecycleWorkspace.tsx` 及该目录各投影；核对对象/计划定位、返回会话、草稿、回读同步及验收权限 |
| 普通项目管理 | 目标与计划、能力与资源、交付与验收 | 计划摘要／编辑／精确定位是模式；操作不是路由 | **保留**：根和结构化目标、能力需求关系、交付物属于不同职责 | `ProjectManagementPanel.tsx`、`projectManagement/`、[业务闭环规范](../project-hub/13-项目管理业务闭环规范.md)；内部 view 默认计划，保留 `viewRequest` token、`roadmapFocusRequest` 和归档只读 |
| 小说工作空间 | 写作／审校／规划／设定等业务分组 → 正文、场景、时间线等模块 | 时间轴／日历／泳道／列表是投影；年／月／日是日历密度；场景信息／关联与事件字段／关联为对象详情 | **候选**：时间线视图轨道与日历粒度合入局部工具区；保留真实模块及详情导航 | `workspaceProfiles.ts`、`creative/novel/{StoryPlanningPanel,TimelineBoard,TimelineCalendarView,TimelinePanel,ScenePlanningPanel}.tsx`；定位、筛选、选中、正文回跳和编辑门禁不可丢 |
| 游戏工作空间 | 概览、研发生命周期、项目管理、可视化、制作事项、资源、构建测试、任务关联、设置 | 对象详情里的内容设计、制作、试玩、验收、交接是不同工作流；阶段证据／决策历史是档案内导航 | **保留**对象范围和挂载策略，不把多个业务流塞进视图选择器 | `src/workspace/gameWorkspaceProfile.ts`、`creative/game/GameObjectWorkbench.tsx`、`lifecycle/GameLifecyclePanel.tsx`；已经打开的对象面板保持挂载以保留草稿 |
| 文件工作区 | 文件／回收站分别浏览和恢复 | 当前项目／全局只是范围；目录标签是多实例，预览/属性为详情 | **保留**，不把目录标签或范围混作同级产品导航 | `src/components/files/{FilesWorkspaceToolbar,FilePane,FilePreviewPane}.tsx`；保留路径、范围、目录标签与文件实际操作 |
| 能力中心／知识库 | 能力中心的五个既有领域内容面板；知识文档有详情面板 | 文档搜索、范围是筛选 | **保留**既有领域和详情；搜索不升级为路由 | `src/components/capability/{CapabilityCenterPanel,KnowledgeSection}.tsx`、`knowledge/DocDetailColumn.tsx`；保留知识定位与返回 |
| 组件库 | 组件、工程索引、设计系统等平级内容面板；方案预览属同一模块 | 内置／项目／全局来源是数据范围；专注检查器内部为详情 | **保留**，不为来源或详情新增顶级入口 | `src/components/component-library/{ComponentLibraryPanel,CatalogWorkbench,FocusWorkbench}.tsx`；保留来源、资产选择及详情定位 |
| Agent | 纵向业务入口及接入内容面板 | 时间范围、来源是统计筛选 | **保留**，筛选继续独立于业务页签 | `src/components/agents/{AgentPanel,stats/AgentStatsView}.tsx`、`src/components/capability/AgentAccessSection.tsx`；勿混淆业务入口和查询条件 |
| 设置 | 宽窗分类侧栏，窄窗分类横栏 | 设置搜索直达和命中项定位 | **保留**分类及响应式宿主；不绕过搜索直达 | `src/components/settings/SettingsNavigation.tsx`；保留分类、目标项及搜索返回 |
| 工作台首页 | 既有模块和项目入口摘要，点击直达实际页面 | 卡片与统计不是二次导航路由 | **保留**首页摘要及现有落点 | `src/workbench/WorkbenchHome.tsx`；验证项目与业务入口回跳 |
| 互传及暂存盘 | 两个内容面板 | 文件操作、清理和筛选为工具 | **保留**两个面板；窄窗键盘访问待核，不把历史外观验证当本轮通过 | `src/components/{transfer/TransferPanel,mobile/MobileTransferPanel}.tsx` |
| 收集与暂存／剪贴板／协作等 | 收集箱、暂存、便笺；剪贴板历史与分组；协作面板 | 分组、文本阅读模式、搜索只影响当前内容 | **保留**。其他现有轨道及原型、诊断、资源、微件等补充见[历史横向控件盘点](15-section-navigation.md#94-第二轮源码盘点2026-12-07main6d1e2a6) | `src/components/{collection/CollectionPanel,clipboard/ClipboardWorkspace.Sidebar,collab/CollabPanel}.tsx`；不改变暂存或外部写入业务 |

## 状态边界与验收安排

- **已调查**：上表入口及业务／视图边界基于源码和既有业务规范；登记的目标布局不代表已实现。**实施中**：研发管理独立改造。**候选**：小说时间线工具区，须等待独立增量验收。**未核实**：桌面、全部入口功能回归、互传键盘及跨尺寸视觉。
- 自动化按作用域验证：公共导航键盘/ARIA；工作空间脏稿和正文 flush、项目切换与恢复；研发管理计划/对象深链、关系图/路线图及列表/看板同步、筛选、新增需求和 Bug、归档/权限。检查保持旧入口，不把同域不同投影误作共享接口。
- 运行态从用户实际入口检查 1280×800、1440×900、1920×1080、窄窗与侧栏折叠。保留同一数据场景的前后截图；测量主工作区内容高度，验证长标签、键盘导航、溢出和当前位置。记录实际运行命令、退出码和未测原因；本次清单编写不执行这些验收，也不复用历史截图作为本轮证据。
