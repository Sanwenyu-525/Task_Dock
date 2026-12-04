# 02｜小说知识关系图谱领域模型与数据契约

## 1. 产品定义

小说知识图谱是小说项目内的只读关系探索和证据追溯视图。

它不是第二套人物管理、世界观编辑、场景编辑或时间线编辑器。数据的唯一事实来源仍是原有小说领域模块。

图谱职责：

-   把已有领域对象投影为节点。
-   把已有显式关系、可验证派生关系投影为边。
-   支持全局子图浏览、筛选、聚焦和路径分析。
-   展示关系来源、原始说明和证据位置。
-   从节点/边详情跳转回真实业务模块。
-   明确说明当前加载范围、数据不完整和歧义。

不负责：

-   创建/编辑/删除人物、设定、场景、事件和剧情线。
-   通过 AI 猜测关系并直接写回。
-   将名字相似视为实体关系。
-   将图谱布局坐标持久化到领域表。
-   把静态 SVG 当作唯一数据。

## 2. 节点身份

使用命名空间键，避免不同表的原始 ID 偶然冲突：

``` ts
type GraphEntityKind =
  | "character"
  | "worldview"
  | "scene"
  | "timeline_event"
  | "plotline"
  | "outline_node"
  | "chapter";

type GraphNodeKey = `${GraphEntityKind}:${string}`;

interface NovelGraphNode {
  key: GraphNodeKey;
  kind: GraphEntityKind;
  entityId: string;
  label: string;
  subtitle?: string;
  status?: string;
  tags?: string[];
  summary?: string;
  sourceModule: string;
  sourceProjectId: string;
  // 不允许在通用 UI 模型中丢弃原始业务对象定位信息。
}
```

`key` 只用于图谱投影和渲染；业务跳转始终使用
`kind + entityId + projectId`。

## 3. 边身份与证据

``` ts
type GraphEdgeProvenance = "explicit" | "derived" | "structural";

interface NovelGraphEvidence {
  sourceKind:
    | "character_relation"
    | "faction_membership"
    | "scene_link"
    | "scene_field"
    | "timeline_event_link"
    | "timeline_relation"
    | "event_presentation"
    | "outline_parent"
    | "node_plotline_link";
  sourceRecordId?: string;
  sourceModule: string;
  label: string;
  note?: string;
  chapterId?: string;
  sceneId?: string;
  timelineEventId?: string;
}

interface NovelGraphEdge {
  key: string;
  from: GraphNodeKey;
  to: GraphNodeKey;
  relationType: string;
  label: string;
  direction: "directed" | "undirected";
  provenance: GraphEdgeProvenance;
  description?: string;
  sourceRecordId?: string;
  evidence: NovelGraphEvidence[];
}
```

约束：

-   显式关系必须保留真实 sourceRecordId 和原始方向。
-   派生关系必须标记 derived，并说明派生规则。
-   结构关系必须标记 structural。
-   不能推导数据库不存在的 confidence / certainty 分数。
-   边 key 至少包含来源记录身份、源节点、目标节点和关系类型；不得只用
    label 去重。
-   多条不同关系即使端点相同也必须并存。
-   多条证据可聚合到同一业务关系，但不能丢掉证据列表。
-   悬空弱引用不生成虚构目标节点；应在诊断区记录缺失目标。

## 4. 第一阶段真实数据源

### 4.1 人物节点

来源：`novelCharacterList(projectId, query?, options?)`

映射：

-   `id` → `character:<id>`
-   `name` → label
-   `status` → status / subtitle
-   `aliases` → 搜索字段
-   `tags` → tags
-   `intro` → summary
-   `faction` → 仅用于已有精确匹配派生关系

### 4.2 世界观节点

来源：`novelWorldviewList(projectId, kind?, query?, options?)`

映射：

-   `id` → `worldview:<id>`
-   `kind` → 节点子类型
-   `name` → label
-   `description` → summary
-   `tags` → tags

世界观六类必须全部保留：`location / faction / event / item / ability / custom`。

### 4.3 人物关系边

来源：`NovelCharacterRelation`：

-   `fromCharacterId`
-   `toCharacterId`
-   `relationType`
-   `description`
-   `revision`
-   `createdAt / updatedAt`

方向必须保持 `from → to`。旧 GraphStage 将邻接关系双向加入 BFS；新 UI
可提供"按方向探索"或"无向连通探索"，但必须在路径步骤中标记逆向经过，不能把原始有向记录伪装成无向边。

### 4.4 势力成员派生边

当前已实现规则：

`character.faction.trim() === factionEntry.name.trim()`

并且目标 `kind=faction` 必须唯一。

-   方向：人物 → 势力。
-   provenance：`derived`。
-   详情必须写明"由人物档案的所属组织字段精确匹配派生"。
-   多个同名势力：跳过关系并显示歧义提示。
-   不使用模糊搜索、包含匹配或 AI 猜测。

## 5. 第二阶段可接入的现有数据源

下列结构已在当前源码中存在，但接入图谱前仍需核对其 IPC
返回范围、项目作用域、弱引用和性能。不得把"类型存在"直接等同于"运行时数据已完整验证"。

### 5.1 场景节点与关联

来源：`novelScenePlanningSnapshot(projectId)`，返回 `scenes` 和
`links`。

可核对关系：

-   Scene → Chapter：场景所属章节（`chapterId`）。
-   Scene → Character：`povCharacterId`。
-   Scene → Location：`locationId`。
-   Scene ↔ Character / Plotline / Outline Node / Timeline
    Event：`NovelSceneLink` 的真实 link 记录。

`NovelSceneLink` 包含
`sceneId / entityType / entityId / role / note`。必须保留 role 和 note。

### 5.2 时间线事件节点与关联

来源：`novelTimelineSnapshot(projectId)`，返回
`events / relations / presentations / eventLinks`。

可核对关系：

-   Timeline Event → Location：`locationId`。
-   Timeline Event → Character / Worldview / Plotline / Outline
    Node：`NovelEventLink`。
-   Timeline Event → Timeline Event：`NovelTimelineRelation`。
-   Timeline Event → Scene /
    Chapter：`NovelEventPresentation.sceneId / chapterId`。

事件关系类型必须保留原始语义：

`before / after / overlaps / starts_with / ends_with / causes / caused_by / depends_on / same_period`

不得将时间先后关系自动改写为因果关系。

事件展示模式
`present / flashback / foreshadow / report / dream / retelling`
与披露等级 `hint / partial / full`
属于"事件如何在章节呈现"，不是事件实际发生时间；详情中应区分。

### 5.3 大纲与剧情线

来源：`novelStoryPlanningSnapshot(projectId)`，包含：

-   `nodes`
-   `plotlines`
-   `nodePlotlines`

可核对关系：

-   Outline Node → Parent Outline Node：由真实 `parentId` 构建。
-   Outline Node ↔ Plotline：由真实 `NovelNodePlotlineLink` 构建。
-   Outline Node → Chapter：仅当 `targetChapterId`
    存在且目标有效时构建。

不得仅凭名称相同关联大纲节点与剧情线。

## 6. 第三阶段候选数据源

-   Character Arc：`NovelCharacterArcSnapshot` 的
    `arcs / nodes / relationStages`。
-   Story Thread：目标类型包括
    `chapter / scene / character / plotline / timeline_event`，角色包括
    setup、expected payoff、actual payoff、related、evidence。

接入前必须检查 `arcsThreads.ts`、对应 IPC、Rust Snapshot
和删除生命周期。Story Thread
存在有意弱引用；无效目标必须显示为"目标已缺失"诊断，不得创建伪节点。

## 7. 分页与数据一致性

### 7.1 人物 / 世界观

当前图谱首屏分别加载 200 条，并有后端 total /
truncated。保留此契约，确保"已加载 N / 共 M"准确。

### 7.2 人物关系

桌面端当前全量读取，但 Rust 已有 `relation_list_page_in_conn()`，Agent
Access 已使用该 helper。

推荐新增兼容参数：

``` ts
novelCharacterRelationList(projectId, characterId?, {
  limit: 200,
  offset: 0,
})
```

Rust Tauri 命令增加可选 `limit / offset`，使用既有 helper
返回分页元数据。旧调用不传分页参数时保持旧响应行为，避免影响
CharactersPanel / CharacterArcPanel 等调用方。

SettingsGraphPanel
独立维护关系分页游标、total、truncated、loadingMore、moreError
和请求代次。

### 7.3 场景 / 时间线 / 大纲

现有 Snapshot 可能是整组快照。接入前先测真实数量和耗时：

-   小数据：可用 Promise.allSettled 并行读取。
-   大数据：新增分页之前先确认后端已有稳定排序、total 和项目作用域。
-   不得把首屏数据长度当全量 total。
-   不得让某个辅助 Snapshot 失败导致其他成功数据全部消失。
-   每个来源单独维护 `loading / ready / error / staleError`。
-   切项目立即清空旧项目数据并递增请求代次。
-   迟到响应不得写入新项目。
-   刷新失败保留上次成功数据并明确 stale 状态。

## 8. 投影与算法

### 8.1 纯投影函数

建议将数据映射拆出组件：

``` text
novelGraph/
├── novelGraph.types.ts
├── novelGraph.project.ts
├── novelGraph.layout.ts
├── novelGraph.search.ts
└── novelGraph.project.test.ts
```

`project.ts` 只接受已加载的 Snapshot，不调用 IPC、不读 React
状态、不修改输入对象。

### 8.2 布局策略

当前项目没有发现 d3-force / Cytoscape / React Flow / ELK 依赖。

第一期建议：

-   确定性、可重复的 force-directed 或连通分量分组布局。
-   输入图结构未变化时复用布局结果。
-   不因选中节点变化而重新布局。
-   布局位置属于 UI 状态，不写入 Novel DB。
-   布局必须处理孤立节点、环、平行边、自环异常、同一端点多条关系。
-   复杂度和执行时间必须有测试或基准；超出阈值时再评估 Web Worker /
    第三方库。

流程图的 `autoLayoutGraph()` 依赖流程图的节点尺寸和 TB/LR
语义，不可直接用于知识图谱。

### 8.3 路径分析

-   节点与边只从当前加载子图中选取。
-   路径结果必须显示当前范围，例如"基于已加载子图"。
-   默认可沿用最多两跳的轻量分析，但应提供明确的方向模式。
-   有向模式遵守边方向。
-   无向探索模式允许逆向遍历，但路径步骤要标出"反向经过"。
-   不允许在边过滤后继续使用过滤前的 adjacency。
-   大图搜索不得在每次 pointermove / hover 时执行 BFS。

## 9. 关系证据展示

选中边时至少展示：

-   关系名称与方向。
-   起点、终点。
-   显式 / 派生 / 结构来源。
-   原始说明 note / description。
-   来源模块。
-   来源记录身份（仅在诊断或复制信息中显示，不作为主文案）。
-   关联章节 / 场景 / 时间线事件证据。
-   关系更新时间（真实存在时）。

不能把"没有证据"写成"关系不存在"；应显示"当前没有可展示的证据记录"。

## 10. 对象级跳转

当前图谱仅切换 `characters` / `worldview` 模块，不会定位具体对象。

目标能力应通过统一的 `CreativeNavigationTarget`
契约实现，而不是在图谱组件中直接操作其他面板内部状态。

推荐目标：

``` ts
type CreativeNavigationTarget =
  | { kind: "character"; id: string }
  | { kind: "worldview"; id: string }
  | { kind: "scene"; id: string }
  | { kind: "timeline_event"; id: string }
  | { kind: "plotline"; id: string }
  | { kind: "outline_node"; id: string }
  | { kind: "chapter"; id: string };
```

如果现有导航架构尚无此契约，先拆为独立子任务；本次图谱 UI
不得伪装已精确定位。过渡期继续提供明确的模块跳转文案。
