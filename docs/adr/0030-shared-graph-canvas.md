# ADR-0030｜抽取跨业务共享的交互图谱画布基础设施

-   状态：Accepted（2026-12-04，用户授权开始实施）
-   决策范围：Task Dock 前端公共组件层
-   责任模块：Shared UI Infrastructure
-   相关专题：Visual Workbench、Novel Workspace
-   替代关系：不替代 ADR-0029；ADR-0029 继续按原状态治理
-   依据：`docs/graph-canvas/00-source-baseline.md`

## 1. 背景

Task Dock 已有 Visual Workbench
图表编辑器，具备节点拖拽、边编辑、平移、缩放、网格、撤销重做、保存和 SVG
预览；小说工作空间也已有设定关系图谱，但其关系图是固定 640×440
的局部环形 SVG。

两个业务都需要图形画布，但业务语义和持久化完全不同。

## 2. 问题

如果继续各自实现，将出现两套平移、缩放、网格、坐标变换和响应式行为；如果直接复用
GraphEditor，又会把 VisualDocument、编辑态和保存逻辑带入只读小说业务。

## 3. 决策

采用"公共视口基础设施 + 业务专属数据/渲染/状态"的分层：

1.  新建 `src/components/graph-canvas/`。
2.  首期抽取视口、坐标变换、网格、平移、缩放、适应画布和指针生命周期。
3.  GraphEditor 保留编辑状态机、节点拖拽、边编辑、undo/redo、保存、AI
    proposal 和 VisualDocument。
4.  Novel Graph
    保留领域投影、节点语义、关系语义、证据、过滤、路径和只读状态。
5.  公共画布不调用
    IPC、不访问数据库、不持有业务实体、不保存任何领域数据。
6.  不将 GraphPreview / Rust SVG Renderer 当作交互画布。
7.  首期不新增数据库 migration。

## 4. 被拒绝方案

### 方案 A：复制 GraphEditor 为 NovelGraphEditor

拒绝原因：重复实现、后续交互和样式容易分叉，并把编辑器概念带入只读业务。

### 方案 B：让 Novel 直接使用 GraphEditor

拒绝原因：GraphEditor 与 VisualDocument、dirty、版本、保存、AI proposal
耦合，业务边界错误。

### 方案 C：用 GraphPreview SVG 图片承载关系图

拒绝原因：`<img>` 内部节点不可作为 React
交互节点，无法满足选择、hover、键盘和详情检查器。

### 方案 D：一次性建设大型通用图形引擎

拒绝原因：当前只需要稳定视口基础设施；过度抽象会引入插件注册、渲染生命周期和状态同步复杂度。

## 5. 影响

正向： - 共享平移、缩放、适应画布和坐标系统。 - 两个业务视觉行为一致。 -
Novel 保持领域隔离。 - 未来漫剧、游戏、架构关系等模块可以评估复用。

成本： - GraphEditor 需要渐进迁移并增加回归测试。 - 公共组件 API
必须控制范围，避免过早抽象。 - 两种业务节点视觉仍需独立实现。

## 6. 迁移计划

P1：公共视口抽取与 GraphEditor 迁移。 P2：Novel 全局子图 MVP。
P3：桌面关系分页。 P4：场景、时间线、剧情线、大纲关联。
P5：对象级导航与高级分析。 P6：原生 UI、性能和完整验收。

详细计划见 `docs/graph-canvas/04-roadmap-testing-and-acceptance.md`。

## 7. 数据与安全边界

-   Novel Graph 只读。
-   不写 VisualDocument。
-   不新增第二套关系事实源。
-   只绘制可从当前项目真实数据核对的关系。
-   关系来源、方向、弱引用和证据必须保留。
-   不在公共组件中执行外部 SVG / HTML / CSS。
-   归档项目只读。

## 8. 验收与回滚

验收要求： - GraphEditor 行为回归通过。 - Novel 使用公共视口但不依赖
GraphEditor。 - 公共层不 import Novel / collab。 -
关系分页、项目隔离、方向和证据测试通过。 - 320 / 520 / 690 / 1040 / 1440
容器宽度原生 UI 通过。

回滚： - GraphEditor 可暂时回退旧视口实现。 - Novel 可暂时回退旧
GraphStage，但保留列表/层级视图。 - 不回滚或覆盖其他 Agent 的文件修改。
