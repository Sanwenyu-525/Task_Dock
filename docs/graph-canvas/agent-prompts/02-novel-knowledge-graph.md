# Agent 执行提示词 02｜小说知识图谱升级与 UI 精修

你现在负责 Task Dock
小说工作空间「设定关系图谱」升级。目标是把现有局部静态环形图改造成专业、可交互、可追溯的知识关系子图。不能凭空补数据，也不能另造一套小说关系数据库。

## 一、任务目标

1.  使用 `src/components/graph-canvas/` 的公共画布视口。
2.  把当前"选中节点为中心的 640×440 环形
    SVG"升级为"当前加载范围内的全局网络子图"。
3.  保留人物、世界观、人物关系、势力成员关系的既有语义。
4.  增加关系分页，避免桌面端全量加载关系。
5.  让节点和连线详情显示真实来源、方向、描述和证据。
6.  分阶段接入已有场景、时间线、剧情线、大纲关系。
7.  精修 UI，确保画布是视觉主角，筛选和检查器不挤压画布。
8.  保留层级/列表等价视图、空态、错误态、归档只读和键盘支持。

## 二、开发前真实调查

先运行：

``` bash
git status --short
git diff -- src/workbench/creative/novel/SettingsGraphPanel.tsx
git diff -- src/workbench/creative/novel/settingsGraph.css
git diff -- src/workbench/creative/novel/relationIpc.ts
git diff -- src-tauri/src/commands/novel_workspace.rs
git diff -- src-tauri/src/commands/novel_workspace/relations.rs
```

阅读： - `SettingsGraphPanel.tsx` - `SettingsGraphPanel.test.tsx` -
`settingsGraph.css` - `types.ts` - `relationIpc.ts` -
`src-tauri/src/commands/novel_workspace/relations.rs` -
`src-tauri/src/agent_access/domains/novel/relations.rs` -
`timelineScene.ts` - `sceneIpc.ts` - `timelineIpc.ts` -
`storyPlanning.ts` - `storyPlanningSnapshot.ts` - `arcsThreads.ts` -
`docs/novel-workspace/05-人物档案与关系模型.md` -
`docs/novel-workspace/14-路线图与架构决策记录.md` - 本包
`02-novel-knowledge-graph-domain.md` - 本包
`03-knowledge-graph-ui-ux-contract.md`

注意：`SettingsGraphPanel.tsx`
的现有数据代次、分页、刷新和错误态已经较完整，不要把它们删掉后重新写一个简单
useEffect。

## 三、先完成 MVP，不要一次做完所有领域

### P1：全局网络 MVP

节点： - 人物。 - 世界观六类条目。

边： - 人物关系（有向）。 - 人物所属势力（唯一精确匹配派生关系）。

实现： - `novelGraph.project.ts` 纯投影。 - `novelGraph.layout.ts`
确定性布局。 - 全局网络显示当前可见子图中的所有节点和边。 -
节点卡片显示类型、名称、真实状态/副标题。 - 选中节点高亮邻接边。 -
选中连线显示关系详情。 -
不再自动选中第一节点；初始状态显示全图与概览。 - 保留列表和层级视图。

不得把流程图 `autoLayoutGraph()` 当作知识图谱布局算法。当前 package
未发现 d3-force / Cytoscape / React Flow /
ELK，先评估轻量纯函数布局；不要直接新增依赖。

### P2：桌面关系分页

当前 `relation_list_page_in_conn()` 已存在，Agent Access 已经使用；桌面
Tauri 命令仍是全量列表。

-   给 `novel_character_relation_list` 增加可选 limit / offset。
-   使用既有 `relation_list_page_in_conn()`。
-   新增 total / page 元数据时保持旧调用兼容。
-   `relationIpc.ts` 增加 options。
-   `SettingsGraphPanel` 关系分页独立管理。
-   offset 使用已加载条数。
-   分页失败保留已加载数据。
-   项目切换和重载使旧分页响应失效。
-   旧调用不传分页参数时不得破坏 CharactersPanel / CharacterArcPanel。

不新增 migration。

### P3：接入已有场景 / 时间线 / 剧情线 / 大纲

使用现有 IPC： - `novelScenePlanningSnapshot` -
`novelTimelineSnapshot` - `novelStoryPlanningSnapshot`

真实关系： - 场景 POV 人物、地点和 scene links。 - 时间线事件地点、event
links、事件关系、事件呈现关联。 - 大纲 parent-child。 - 大纲与剧情线
nodePlotlines。

每个 Provider 独立加载和报错，使用 `Promise.allSettled`
或等价状态隔离。任何一个来源失败不能清空其他来源的成功数据。

悬空弱引用不创建伪节点。只在目标真实存在且项目一致时生成边。对无效引用显示诊断。

### P4：对象级跳转

当前只有模块切换，不会定位对象。先检查是否已有统一
`CreativeNavigationTarget` 或对象级导航契约。

-   如果已有：复用。
-   如果没有：提交独立导航方案，禁止在本组件中私自改其他面板内部 state。
-   未完成前继续明确提示"仅切换模块，不会自动定位到该条目"。

## 四、领域数据硬规则

1.  节点 key 使用命名空间，例如 `character:<id>`、`worldview:<id>`。
2.  业务跳转使用真实 entityId，不使用合成 key。
3.  人物关系保留 from → to。
4.  势力派生边只在 trim 后精确匹配且目标唯一时生成。
5.  同名势力有歧义时跳过，不能取第一条。
6.  不根据名字相似度生成关系。
7.  不推断 confidence 分数。
8.  同一端点多条不同关系不能合并。
9.  派生边必须标记"由人物档案所属组织精确匹配派生"。
10. 路径分析必须说明是当前已加载子图。
11. 默认路径遵守方向；若提供无向探索，反向经过必须有明确标识。
12. 过滤后的路径只能使用过滤后的 adjacency。
13. 图谱是只读的，拖动画布不修改节点位置和业务字段。
14. 归档项目不能出现写入口。

## 五、UI 必须按规范实现

页面三栏： - 左侧 220--248px：实体、关系、来源筛选。 -
中央：占据主要宽度的交互网络画布。 - 右侧 280--340px：节点/关系检查器。

中央工具栏： - 搜索 - 布局 - 深度 - 方向模式 - 图例 - 适应画布 - 缩放 -
聚焦 - 刷新

节点： - 小型信息卡，不是圆形首字母。 - 类型图标 + 名称 + 真实副标题。 -
选中态明显但克制。 - hover 高亮直接关联。 - 超长标题不撑破节点。

连线： - 显式实线、派生虚线、结构关系轻量线。 - 方向箭头。 -
多边弧线避免重叠。 - 标签仅在 hover / selected / 高缩放时显示。 - hit
area 至少 10--12px。

右侧： - 节点详情与边详情分开。 - 显示来源、方向、description /
note、证据。 - 显示章节 / 场景 / 时间线记录。 -
不能把无证据显示成关系不存在。

响应式： - 使用 `.ui-page-frame` 容器查询。 - 320 / 520 / 690 / 1040 /
1440 CSS px 实测。 - 窄屏画布优先，筛选和详情折叠/抽屉。 -
不允许横向溢出或多个滚动容器抢滚动。

## 六、测试

至少覆盖： - 纯投影函数。 - 节点命名空间。 - 有向关系。 - 多条边。 -
唯一势力匹配和歧义。 - 关系分页和 total。 - 局部来源失败。 -
项目切换和请求竞态。 - 路径方向。 - 筛选后 adjacency。 -
大图布局性能。 - 归档只读。 - 节点/边键盘选择。 - 搜索定位。 -
视口平移、缩放和 fit。 - 列表/层级等价视图。

运行：

``` bash
npm run typecheck
npx vitest run src/workbench/creative/novel/SettingsGraphPanel.test.tsx src/workbench/creative/novel/novelGraph
```

如修改 Rust Tauri 命令，必须实际运行对应 Rust 测试，不得只跑前端 mock。

再运行：

``` bash
npm run styles:guard -- src/workbench/creative/novel/settingsGraph.css src/components/graph-canvas/graph-canvas.css
npm run docs:check
```

最后在 Windows Tauri Dev 实测 320 / 520 / 690 / 1040 / 1440
内容容器、明暗主题、DPI、键盘和滚轮。

## 七、交付报告

必须包含： 1. 当前数据源映射表。 2. 新增节点与边类型。 3.
分页接口兼容说明。 4. 真实修改文件列表。 5.
每条测试命令、退出码、通过数。 6. 原生 UI 截图和视口测量。 7.
失败和未验证事项。 8. 其他 Agent 在途改动保护说明。 9.
不允许将未实现的关系类型显示为可用功能。
