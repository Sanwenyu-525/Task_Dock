# 全局页面产品化普查（第一轮）

> 范围：Task Dock 桌面端全部导航页面与专业工作空间页面。
> 目的：找出「功能有了、数据有了，但页面仍像内部调试工具」的页面，给出可执行的分级与整改顺序，并为本轮质量页样板提供基线。
> 方法：以当前工作树源码为唯一事实来源（`git status` 中的未提交改动一并计入实际页面），不引用历史设计文档作为结论依据。

## 0. 结论摘要

1. 页面问题不是「缺 CSS」，而是**缺页面级信息架构**：多数页面已有 React 组件与业务逻辑，但标题、操作区、状态反馈、数据组织仍停留在「把接口返回值渲染出来」。
2. **统一状态组件使用极不均衡**：`WorkspaceState` / `EmptyState` 已被生命周期、任务、开发事项等模块采用，但文件工作区（158 KB 单文件）、安全保险箱（69 KB）、手机互传、微件等页面几乎没有统一加载/空/错误/只读表达。
3. **同一业务概念存在多套筛选与多套布局语言**：范围筛选在 `LifecycleToolbar` 与质量视图内各有一套；开发空间九模块的页头、面包屑、返回路径并未共享同一套结构。
4. 页面体量高度集中：`WorkbenchShell.tsx` 174 KB、`FilesWorkspacePanel.tsx` 158 KB、`AgentPanel.tsx` 112 KB、`NovelManuscriptPanel.tsx` 110 KB。体量本身不是罪证，但它使页面结构无法被整体审阅，是 UI 反复失真的结构性原因。
5. 本轮只落实**质量与验收**一个样板页面（分级 C → A），其余页面按第 6 节顺序分轮推进；本报告是调查结论，不构成对其他页面的批量改动授权。

## 1. 调查方法与证据等级

| 等级 | 含义 | 本轮使用 |
| --- | --- | --- |
| E1 | 真机运行 + 截图 + 交互复核 | 质量与验收（改造前后）、研发管理 → 工作项 → 路线图 |
| E2 | 源码结构核查（组件、Props、状态分支、样式作用域） | 开发空间九模块、研发管理四视图、工作项六模式 |
| E3 | 静态信号统计（文件规模、统一组件出现次数、原始数据渲染痕迹） | 全局导航 20 个入口与各专业工作空间 |
| E4 | 仅入口存在，未核查内容 | 行动、剪贴板、历史、诊断中心、资源管理（本轮不结论） |

分级判定只使用 E1/E2 证据；E3 只用于排优先级，标注「暂定」。未做视觉复核的页面**不因存在 React 组件就判定为 A**。

统计口径：`WorkspaceState`、`EmptyState`、`PageHeader`、`DataCard`、`StatusBadge` 的出现次数按源码字面引用计数；`<dl>`、`<pre>`、`JSON.stringify` 视为「原始数据直出」信号，需人工复核后才能定性。

## 2. 页面清单与层级

### 2.1 全局导航（20 个入口）

来源：`src/lib/navigationRegistry.ts`；壳层 `src/workbench/WorkbenchShell.tsx`（174 KB）。

| 入口 | 主组件 | 统一组件信号 | 暂定分级 |
| --- | --- | --- | --- |
| 工作台首页 | `workbench/WorkbenchHome.tsx` | 未见 WorkspaceState / EmptyState / PageHeader / DataCard | B† |
| 工作台（任务看板） | `workbench/WorkbenchHome.tsx` 同壳 | 同上 | B† |
| 工作空间 | `workbench/ProjectWorkspacePanel.tsx`（69 KB）+ `ProjectWorkspacePanel.css`（27 KB） | 有模块导航与卡片，页头结构自成一派 | B |
| 文件工作区 | `components/files/FilesWorkspacePanel.tsx`（158 KB） | WorkspaceState 2、EmptyState 0 | C† |
| 任务 | `components/tasks/TasksPanel.tsx`（37 KB） | EmptyState 4、PageHeader 3 | B |
| 收集与暂存 | `components/collection/CollectionPanel.tsx`（4 KB 壳）+ `CollectionRail.tsx`（12 KB）+ inbox / shelf | 结构薄，主要靠侧栏承载 | B† |
| 手机互传 | `components/transfer/TransferPanel.tsx`（43 KB）+ `mobile/VirtualDisplaySection.tsx`（37 KB） | 无统一状态组件；`virtual-display.css` 38 KB | C† |
| 生活 | `components/life/LifePanel.tsx`（53 KB） | EmptyState 2、WorkspaceState 0 | C† |
| 安全保险箱 | `components/vault/VaultPanel.tsx`（69 KB） | WorkspaceState 0；`<dl>/<table>/<pre>/<details>` 各 1 | C† |
| Agent | `components/agents/AgentPanel.tsx`（112 KB） | EmptyState 2、PageHeader 3 | B† |
| 应用 | `components/apps/AppsPanel.tsx`（58 KB）+ `apps-page.css`（14 KB） | 共享状态组件 0 | C† |
| 微件 | `components/widgets/WidgetsPanel.tsx`（29 KB） | PageHeader 3、EmptyState 0 | B† |
| 工作流 | `components/workflows/WorkflowsPanel.tsx`（38 KB）+ `ScenarioWorkspaceView.tsx`（43 KB）+ `workflows-page.css`（22 KB） | 页面自有布局语言 | B† |
| 路线图与协作 | `components/roadmap/PlanningCenterPanel.tsx` + `PlanningWorkspace.tsx`（34 KB） | 与生命周期共用计划数据，页头独立 | B |
| 能力中心 | `components/capability/CapabilityCenterPanel.tsx`（4 KB 壳）+ `KnowledgeSection`（45 KB）+ `AgentAccessSection`（47 KB） | 分区各自成页 | B† |
| 组件库 | `components/component-library/*`（27 KB） | EmptyState 5、`<dl>` 2、`<details>` 2 | B† |
| 设置 | `components/settings/SettingsPanel.tsx`（15 KB 壳）+ `settings-page.css`（32 KB） | 分区密集，靠样式表组织 | B† |
| 帮助 | `components/help/HelpCenterPanel.tsx`（13 KB）+ `help-center.css`（13 KB） | 结构完整，内容型页面 | B† |
| 行动 / 剪贴板 / 历史 / 诊断中心 / 资源管理 | 各自面板 | 本轮仅登记入口，未核查 | E4 |
| 可视化工作台（跨端） | `components/visual-workbench/VisualWorkbenchPanel.tsx`（28 KB） | `JSON.stringify` 2、EmptyState 3 | C† |

### 2.2 开发空间（九模块）

来源：`src/workspace/workspaceProfiles.ts`（约 654–663 行）+ `ProjectWorkspacePanel` 的 `section-nav-item` 导航。

| 模块 | 主组件 | 页面目标 | 当前问题 | 分级 |
| --- | --- | --- | --- | --- |
| 概览 | `WorkspaceOverview*` | 项目状态总览 | 与工作项、构建数据重复表达，缺少「下一步做什么」 | B |
| 研发管理 | `workbench/ProjectManagementPanel.tsx`（33 KB）+ `.css`（23 KB） | 计划、能力、交付、工作项四视图 | 页头与工具栏在四视图间不一致；工作项内部再分六模式 | B |
| 设计画布 | `creative/design/*` | 视觉资产 | 未复核 | B† |
| 开发事项 | `creative/development/GenericItemsPanel.tsx`（29 KB） | 事项台账 | WorkspaceState 10 / EmptyState 3，状态齐全，密度偏高 | B |
| 仓库与风险 | `creative/development/*` | Git 探测与风险 | 依赖探测快照，失败态文案偏技术 | B† |
| Agent 接续 | `creative/development/*` | 交接会话 | 与 Agent 面板概念重叠 | B† |
| 构建与验收 | `creative/development/*` | 构建台账、版本验收 | 与质量页职责边界需在 UI 上说清 | B |
| 任务关联 | `ProjectTaskLinksPanel.tsx`（34 KB） | 关联任务/构建 | WorkspaceState 15 / DataCard 4，交互完整 | B |
| 设置 | `ProjectSettingsPanel.tsx`（44 KB） | 项目配置 | WorkspaceState 4、`<dl>` 1、`<details>` 1，原始数据直出风险 | C |

### 2.3 研发管理四视图 × 工作项六模式

`ProjectManagementPanel.tsx`（第 65–74 行）四视图：目标与计划 / 能力与资源 / 交付与验收 / 工作项。
`LifecycleWorkspace.tsx` 六模式：列表 / 看板 / 关系图 / 路线图 / 质量 / 版本。

| 模式 | 组件 | 共享工具栏 | 页面级状态 | 备注 |
| --- | --- | --- | --- | --- |
| 列表 | `LifecycleWorkspace` + `LifecycleViews` | 是（范围 / 对象 / 状态 / 优先级 / 搜索） | 有 | 密度合适，空态可用 |
| 看板 | 同上 | 是 | 有 | 列宽在 960 px 下偏挤 |
| 关系图 | `LifecycleGraph*` | 是 | 有 | 图例与筛选的联动需在第二轮统一 |
| 路线图 | `LifecycleRoadmapView.tsx` | 是 | 有（本轮已修：待排程三列、时间轴空框、说明行） | 改造前四层标题栈、搜索框被拉宽 |
| 质量 | `LifecycleQualityView/Panel` | 改造前两套筛选 | 改造前仅 `<p>` 文案 | 本轮样板，验收见 [质量页报告](../acceptance/ui-productization-quality-2026-12-09/report.md) |
| 版本 | `LifecycleRelease*` | 是 | 有 | 与「构建与验收」职责需在文案上区分 |

### 2.4 真机复核补充（E1）

- 1440×900：工作项进入质量模式时，模式行、工具栏、页标题形成三层；改造后合并为「模式行 → 搜索 + 范围 → 标题 + 统计」四段，且详情页隐藏列表工具栏。
- 960×640：项目工作空间模块导航（概览 … 设置）折成两行，「设置」和「布局」落到第二行右端。这是壳层（`ProjectWorkspacePanel`）的响应式问题，不在质量页范围内，列入第二轮。
- 最小窗口 900×620：质量列表折为「标题 / 状态徽标 + 查看验收 / 时间」三行，卡片三列偏紧但可读；壳层导航同样折行。

## 3. 分级结果

- **A（达到产品化标准）**：质量与验收（本轮改造后，E1 验证见验收报告）、小说正文阅读与编辑（`NovelManuscriptPanel.tsx` 110 KB，EmptyState 18 + WorkspaceState 7，并有多套布局/目标/续写测试支撑）。
- **B（基本可用，需精修）**：工作空间壳、研发管理四视图、开发事项、任务关联、任务、工作台首页、能力中心、Agent、工作流、设置、组件库、帮助、收集与暂存、微件、概览。
- **C（功能存在，UI 不合格）**：文件工作区、安全保险箱、手机互传、生活、应用、可视化工作台、项目设置、质量页（改造前）。
- **D（只有部分 UI 或展示缺失）**：本轮未发现确证案例；`E4` 五个入口待第二轮核查后再判定。
- **E（信息架构需重做）**：本轮不点名。质量页改造前的问题属于「结构与层级缺失」，但因调用链与数据契约稳定，按 C 处理并以样板方式重排，而非推倒重来。

严重度：`S1` 阻断主流程（本轮未见）；`S2` 影响理解或误判（质量页把 Agent 完成当验收、文件工作区无空态）；`S3` 观感与一致性问题（页头重复、控件宽度失控）。

## 4. 重复组件与重复交互

1. **两套筛选**：`LifecycleToolbar`（范围/对象/状态/优先级）与质量视图内部「验收待办筛选」表达重叠概念；质量模式已收敛为「范围 + 搜索 + 原生状态 + 人工验收」，其余视图筛选不变。
2. **页头三套写法**：`PageHeader`、`ProjectWorkspacePanel` 自带页头、各专业面板自绘 `<h3>+说明`。开发空间内已通过 `showPanelHead` 抑制重复页头，但全局尚未统一。
3. **返回路径两种语义**：「返回列表」与「返回工作项」在不同面板指代不同层级；质量详情已固定为「返回验收待办 + 面包屑」。
4. **统计表达三种**：`DataCard`、裸 `<dl>`、行内 `「x / y」` 文本。质量页统一为 `DataCard` + 样本说明 + 范围脚注。
5. **原始数据直出**：`<dl>`、`<table>`、`<pre>`、`JSON.stringify` 出现在安全保险箱、项目设置、组件库、可视化工作台；需逐页判断是「证据正文」（合理）还是「接口返回值」（不合格）。

## 5. 缺少专业 UI 的页面清单（按严重度）

1. 质量与验收（改造前）：统计用裸 `<dl>` 堆文字，加载/错误/空态是 `<p>`，Agent 状态与人工验收混在一个下拉里 —— **本轮已修**。
2. 文件工作区：158 KB 单文件、0 空态组件，加载与错误无统一表达。
3. 安全保险箱：0 状态组件，`<table>/<pre>` 直出，敏感数据的只读/解锁态缺少页面级说明。
4. 手机互传：连接中断、驱动不可用等异常态靠文字提示，无统一 unavailable 表达。
5. 项目设置：`<dl>` 与 `<details>` 混排，缺少分区标题层级与保存反馈。
6. 应用 / 生活 / 可视化工作台：卡片与列表混用，空态与筛选态未区分。

## 6. 优先整改顺序

1. **第一轮（本轮）**：质量与验收 —— 建立「标题与操作区 / 统计卡 / 业务列表 / 分层详情 / 六类状态」样板。
2. **第二轮**：研发管理其余视图（列表、看板、关系图、路线图、版本）与四视图页头统一；把本轮样板中的页头、工具栏、状态表达抽为可复用结构（不新建第二套基础组件）。
3. **第三轮**：开发空间剩余模块（概览、设计画布、开发事项、仓库与风险、Agent 接续、构建与验收、任务关联、设置）。
4. **第四轮**：小说、游戏、漫剧专业工作空间（沿用各自已有的布局与测试，不做统一后台模板）。
5. **第五轮**：文件工作区、能力中心、Agent、任务、应用、生活、安全保险箱、手机互传、微件、工作流、可视化工作台等全局模块。

每轮独立修改、独立验收（1440×900 / 1280×720 / 960×640 / 最小窗口 + 明暗主题 + 两套视觉预设），确认后再进入下一轮。

## 7. 需要统一的组件与基础设施

现有可直接复用（本轮已核实 Props）：`SectionTabs`、`WorkspaceState`、`EmptyState`、`StatusBadge`、`SearchField`、`Select`、`DataCard`、`PageHeader`、`Dialog`、`ConfirmDialog`。

建议补强（不新建同类组件，只扩展既有组件）：

1. `DataCard` 增加可选的 `meta`（样本数/范围）与 `note`（截断、口径）插槽，避免每个页面自拼脚注。
2. `WorkspaceState` 增加 `hint` 之外的 `detail`（真实错误信息）与 `meta`（统计范围）字段，供错误态与只读态复用。
3. 工具栏统一为「范围 + 搜索 + 业务维度」三段式，业务维度由各视图声明，避免再出现两套筛选。
4. 详情页统一「返回路径 + 面包屑 + 标题徽标 + 操作区 + 分区」骨架，证据类内容一律折叠分组。

## 8. 暂时不应该重构的模块

- 小说正文编辑（`NovelManuscriptPanel` 及相关 layout/goal/resume 测试）：体量大、测试密、交互专业，重排风险高于收益。
- 组件库、帮助中心：内容型页面，现有结构可用，只需跟随设计语言微调。
- 集成工具自有工作区的界面：按 `docs/INTEGRATION_BUILD.md` 处理，不纳入本轮 UI 治理。
- 已冻结视觉契约：资源管理左侧「概览」选中态，除用户明确授权外不得改动（`docs/ui-themes/21-style-component-governance.md`）。

## 9. 质量与验收页基线（本轮改造依据）

改造前（E1/E2 核实）：

- `LifecycleQualityView.tsx` 65 行：`<h3>质量与验收待办</h3>`；一个把「原生状态待评审」与「人工验收三态」混在一起的 `Select`；统计为裸 `<dl>`（平均交付周期、返工次数），其余指标写「未统计」；提示是一段长 hint；加载/错误/空态是 `<p>`。
- `LifecycleQualityPanel.tsx` 157 行：标题 + 返回、`<dl>` 三行事实、一排 5 个按钮，然后标准/证据/表单/历史无差别纵向堆叠。
- 与 `LifecycleToolbar` 的对象/状态/优先级形成两层筛选；空项目与筛选无结果共用一句「当前范围没有符合筛选的功能」。

本轮改造后结构与状态见验收报告；业务规则（快照必填、通过必须绑定可读证据、失败/阻塞/豁免说明、`expectedRevision`/`criteriaVersion`/`scopeVersion`、`operationId` 幂等、范围变化保留草稿）保持不变。

## 10. 页面 UI 验收清单（后续页面准入）

每个新页面或改版页面至少满足：

1. 页面标题与清晰的操作区（标题、范围说明、主操作、刷新）。
2. 信息组织对应业务问题：当前结论 → 待办 → 证据 → 历史，而非接口字段顺序。
3. 页面宽度与内容密度：1440 下不空洞，960 下不溢出、不折成单列堆叠。
4. 空状态区分「确实没有数据」与「筛选无结果」，前者给创建入口，后者给清除筛选。
5. 加载、错误（含真实错误信息与重试）、只读（归档/权限）、截断（范围不完整）四类状态不可缺失。
6. 表单、按钮、筛选使用统一组件；同一概念只允许一个筛选器。
7. 明暗主题与两套视觉预设下对比度合格。
8. 响应式按实际容器宽度验证，而非只看窗口外框。
9. 键盘可达、`aria-label` 完整，状态变化有 `role="status"` / `role="alert"`。
10. 页面级功能测试 + 真机截图证据；纯文本快照不算视觉验收。

## 11. 静态规则评估（styles:guard）

`scripts/styles-guard.mjs` 已有能力：按 HEAD 基线检查新增字面颜色、`!important`、新增 Layer 等，支持 `--files` 定向检查工作树文件。

建议增量（低成本、不新建检测平台）：

1. 页面级 CSS 必须带作用域前缀（如 `.lq-`），新增无前缀的通用类需在评审中说明。
2. 新增 `--color-*` 字面值仍由现有规则拦截；补充「页面 CSS 出现 `#` 颜色即失败」的既有规则说明到治理文档。
3. 新增页面必须在同一 PR/提交内提供 `*.test.tsx` 页面级用例（可从质量页样板复制结构断言写法）。
4. 暂不引入截图比对或 DOM 快照平台：维护成本高于当前收益，视觉验收仍以真机截图 + 人工复核为准。

## 12. 未覆盖与风险

1. `E4` 五个入口（行动、剪贴板、历史、诊断中心、资源管理）本轮未核查，分级为空。
2. 文件工作区、安全保险箱等大文件的「原始数据直出」仅按字面信号登记，未逐页确认是否属于合理的证据展示。
3. 真机截图只覆盖质量页与路线图；其余页面结论来自源码结构，可能与实际观感有偏差。
4. 工作树包含大量他方未提交改动，本报告描述的是当前工作树的页面状态，不是 `HEAD` 状态。
