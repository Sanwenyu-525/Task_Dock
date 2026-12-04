# 00｜源码事实基线与现状审计

> 核对日期：2026-12-04 Git 基线：`main@02746a2`（完整
> commit：`02746a29171abef08c15fdfe4ff0184316e2537a`）
> 工作树：dirty；存在其他 Agent 的暂存、未暂存和未跟踪文件
> 本文只记录源码可证实事实；没有在本轮执行测试或构建。

## 1. Visual Workbench 现有图表能力

### 1.1 前端入口和职责

  ------------------------------------------------------------------------------------------------------------------------------------------------------
  路径                                                         当前职责                                       可复用判断
  ------------------------------------------------------------ ---------------------------------------------- ------------------------------------------
  `src/components/visual-workbench/VisualWorkbenchPanel.tsx`   可视化工作台入口、列表、资源/模板、关联等      不抽入小说业务

  `src/components/collab/VisualViewer.tsx`                     按文档类型装配可视化查看/编辑器                保持现有宿主

  `src/components/collab/editors/GraphEditor.tsx`              flowchart / architecture / dataflow 编辑器     复用视口行为；保留编辑状态机

  `src/components/collab/editors/graph-types.ts`               GraphContent / GraphNode /                     仅复用稳定的几何概念；不作为小说领域模型
                                                               GraphEdge、解析、边界、自动布局                

  `src/components/collab/editors/graph-editor-theme.tsx`       获取 GraphEditorTheme、缓存主题、边几何、节点  提取通用
                                                               SVG 形状                                       token/几何时保持编辑器专属节点形状边界

  `src/components/collab/editors/GraphPreview.tsx`             调用 Rust Renderer，将 SVG 作为 data image     静态预览，不是可交互画布
                                                               显示                                           

  `src/lib/collabGraphRender.ts`                               `collab_graph_render_preview` 与               可复用主题数据读取，但不让小说依赖
                                                               `collab_graph_editor_theme` bridge / 类型      VisualDocument

  `src/components/collab/editors/graph-editor.css`             编辑器工具栏、三栏编辑区、画布网格和节点样式   作为视觉基线，不直接整体复制

  `src-tauri/src/collab/visual_render.rs`                      受控 DSL →                                     复用静态导出能力，不替代实时交互渲染
                                                               SVG；统一节点形状、Token、连线、文本转义       

  `src-tauri/src/collab/visual_resources/style_tokens.rs`      从固定版本样式资源解析受控 Token               复用 Token 解析边界，不让业务资源直接拼入
                                                                                                              CSS
  ------------------------------------------------------------------------------------------------------------------------------------------------------

### 1.2 GraphEditor 已实现能力

从 `GraphEditor.tsx` 可确认：

-   GraphContent 在 React 内存中编辑，点击保存才调用
    `collabVisualUpdate`。
-   节点选择、边选择、节点拖动、背景平移。
-   缩放状态与平移状态（`zoom` / `pan`）。
-   节点/边属性编辑、节点颜色、方向、画布宽高。
-   撤销/重做历史栈。
-   删除节点/边、创建连接、自动布局。
-   草稿 dirty 状态、保存状态、AI proposal 确认后写入。
-   预览走 `GraphPreview`，保存/导出走现有协作服务。
-   GraphEditor 的节点 DOM 与边 SVG 是两层结构；节点形状来自 GraphEditor
    专属 theme。

这些能力不能整体搬入
Novel。公共层应只抽取视口、坐标变换、网格、平移/缩放/fit
等无业务含义的能力。

### 1.3 GraphPreview / Rust Renderer 的限制

`GraphPreview.tsx` 将 Rust 返回的 SVG 编码为 data URL 放进
`<img>`。因此：

-   SVG 内部节点不能作为 React 可访问、可点击的业务节点。
-   不支持节点选择、悬停高亮、关系详情、键盘遍历。
-   不应把它直接作为小说图谱的交互实现。
-   它仍适合图表预览、导出和未来的图谱静态导出。

`visual_render.rs` 当前输入为受控 Graph DSL，限制 512 KiB、最多 200
nodes / 400
edges，并且渲染器不负责自动布局。知识图谱规模、数据模型和布局算法不能照搬这套
DSL 限制作为领域规则。

## 2. 小说关系图谱当前实现

### 2.1 主入口

`src/workbench/creative/novel/SettingsGraphPanel.tsx`

当前职责集中在一个组件内：

-   并行读取人物、世界观条目、人物关系。
-   人物与世界观节点投影。
-   派生势力成员边和人物关系边。
-   名称、别名、标签、类型检索。
-   节点类型与关系来源筛选。
-   图谱、层级、列表三种视图。
-   选中节点的章节引用、详情、邻接统计。
-   最多两跳 BFS 路径分析。
-   项目切换请求代次保护、分页、刷新、局部错误态。
-   归档项目只读说明。

### 2.2 当前节点和关系来源

当前节点：

-   `NovelCharacter`
-   `NovelWorldviewEntry`：`location / faction / event / item / ability / custom`

当前边仅两类：

1.  `faction`：人物 `character.faction.trim()` 与唯一同名 `kind=faction`
    世界观条目精确匹配后派生；同名势力不唯一时跳过，不猜测目标。
2.  `relation`：`NovelCharacterRelation.fromCharacterId → toCharacterId`。

现有图谱明确没有把场景、时间线事件、剧情线、大纲节点纳入节点集。

### 2.3 当前图形视图的关键限制

`GraphStage` 当前采用固定 `640×440`
SVG，以选中节点为中心，将其直接邻接节点均匀排列在椭圆环上：

-   不是全局网络布局。
-   不展示所有可见节点之间的全部边。
-   没有平移、缩放、适应画布和视口裁剪。
-   节点为圆形首字母，标签有固定截断。
-   当前 `neighborEdges` 来自选中节点邻接边。
-   选中节点变化会改变环形图中心。

层级图和列表图是现有的可访问替代视图，必须保留并升级，而不是删除。

当前 BFS 的邻接表会把每条人物关系边加入 from 和 to
两端，路径搜索按无向邻接遍历；但人物关系在数据库中是有向记录。升级时必须保留原始方向信息，不能继续让箭头和路径语义含混。

### 2.4 当前分页缺口

人物和世界观条目在 `SettingsGraphPanel` 中分别按 200
条分页，页面明确展示已加载数 / 后端 total。

人物关系仍通过：

-   `src/workbench/creative/novel/relationIpc.ts`
-   `novelCharacterRelationList(projectId, characterId?)`

调用旧桌面命令，返回 `{ relations }` 全量快照。

但 Rust 已存在 `relation_list_page_in_conn()`，返回
`(rows, count)`；外部 Agent 的
`src-tauri/src/agent_access/domains/novel/relations.rs::list_relations`
已经调用它并使用 `Page` 元数据。

因此桌面分页可复用已有查询 helper，不需要新表，也不需要重新实现 SQL
分页。应为 Tauri 命令增加兼容的可选
`limit / offset`，旧调用不传分页参数时保持原有响应兼容。

## 3. 已存在、但当前图谱未消费的真实关系数据

本节是重要的源码发现：旧图谱注释写明"事件参与方、物品持有流转、地点归属、规则适用、因果影响等边本地无字段"。当前代码中已有一部分跨域关联结构，因此升级前必须逐项核对，而不能沿用旧注释判断。

### 3.1 场景规划

-   `src/workbench/creative/novel/sceneIpc.ts::novelScenePlanningSnapshot(projectId)`
-   `NovelScenePlanningSnapshot` 包含 `scenes` 和 `links`。
-   `NovelScenePlan` 已有 `povCharacterId`、`locationId`、`chapterId`
    等字段。
-   `NovelSceneLink` 包含
    `sceneId`、`entityType`、`entityId`、`role`、`note`。
-   `SCENE_LINK_ENTITY_TYPES`：`character / plotline / outline_node / timeline_event`。

### 3.2 时间线

-   `src/workbench/creative/novel/timelineIpc.ts` 提供
    `novelTimelineSnapshot(projectId)`。
-   `NovelTimelineSnapshot` 包含
    `events`、`relations`、`presentations`、`eventLinks`。
-   `NovelTimelineEvent` 有
    `locationId`、`timeKind`、时间精度和状态等字段。
-   `NovelTimelineRelation` 有
    `fromEventId`、`toEventId`、`relationType`、`hardConstraint`、`note`。
-   `NovelEventLink` 包含
    `eventId`、`entityType`、`entityId`、`role`、`note`。
-   `EVENT_LINK_ENTITY_TYPES`：`character / worldview / plotline / outline_node`。
-   事件关系类型包含
    `before / after / overlaps / starts_with / ends_with / causes / caused_by / depends_on / same_period`。
-   `NovelEventPresentation` 有
    `eventId`、`chapterId`、`sceneId`、`presentationMode`、`disclosureLevel`、`note`。

### 3.3 故事企划与大纲

`NovelStoryPlanningSnapshot` 包含：

-   `brief`
-   `nodes: NovelOutlineNode[]`
-   `plotlines: NovelPlotline[]`
-   `nodePlotlines: NovelNodePlotlineLink[]`

可用于展示大纲父子层级、剧情线关联，但必须按真实 ID
建立连接，不允许仅凭名称相同关联。

### 3.4 人物弧光 / 关系阶段 / Story Thread

`arcsThreads.ts` 已有角色弧光、弧光节点、关系阶段和 Story Thread
领域类型；关系阶段可关联章节、场景、起止事件，弧光节点可关联章节、场景、时间线事件和大纲节点。Story
Thread 使用弱引用目标类型。

这些属于后续数据源。接入前必须读取对应 Snapshot / IPC / Rust
实现和弱引用生命周期规则，不能仅凭 TypeScript 类型就宣称完整可用。

## 4. 当前 UI / 工程规范

-   `settingsGraph.css` 使用
    `--surface-*`、`--text-*`、`--border-*`、`--accent` 等语义 Token。
-   小说图谱页面使用 `.ui-page-frame` 容器查询，而不是视口断点。
-   当前断点：`@container ui-page (max-width: 1100px)`、`760px`。
-   当前宽屏三栏：筛选 212--240px、主画布 minmax(0,1fr)、详情
    264--312px。
-   当前窄屏顺序：header → main → side → detail。
-   `prefers-reduced-motion` 已有处理。
-   详情跳转当前仅
    `switchModule("characters" | "worldview")`，不定位具体对象。

## 5. 依赖与布局算法事实

本轮在 `package.json` / `src` 搜索以下关键词未发现现有使用：

-   `d3-force`
-   `cytoscape`
-   `reactflow`
-   `elkjs`
-   `forceSimulation`

不得假设项目已经安装图布局库。首期优先评估轻量、确定性、可测量的本地布局算法；若新增依赖，需说明体积、许可、维护和性能收益。

## 6. 本轮未做事项

-   未修改任何项目文件。
-   未运行 Vitest、TypeScript、Rust、样式守卫、文档守卫或原生 UI。
-   未验证当前分支在最新共享工作树下可构建。
-   未修改 ADR-0029，也未将其 Proposed 改为 Accepted。
-   未将本文档写入项目仓库。
