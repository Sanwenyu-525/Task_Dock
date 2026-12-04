# Task Dock｜公共图谱画布与小说知识图谱工程包

> 文档状态：Implementation Pack（已获用户"开始"授权，已并入工程仓库）
> 源码核对基线：2026-12-04，`main@02746a2`，共享工作树存在大量其他模块在途修改
> 重要说明：本文件包依据当前可读取源码形成；原包形成时为只读；当前实施与实际验证见 [执行与验收记录](05-implementation-and-acceptance.md)。

## 1. 本次目标

建立一套可跨业务复用的交互画布基础设施，并将小说「设定关系图谱」从局部静态
SVG 升级为可浏览、可筛选、可追溯证据的完整交互子图。

两个业务保持独立：

-   Visual
    Workbench：可编辑图表，拥有节点/边编辑、撤销重做、草稿、版本和导出。
-   Novel Knowledge
    Graph：只读业务关系视图，拥有实体语义、关系来源、证据追溯、路径分析和跨模块定位。

共享画布只负责视口、坐标系、网格、平移、缩放、适应画布及通用指针行为；不负责领域数据、数据库、版本或持久化。

## 2. 文档目录

  --------------------------------------------------------------------------------------------------------
  文档                                             唯一职责
  ------------------------------------------------ -------------------------------------------------------
  `00-source-baseline.md`                          本轮真实源码基线、已实现能力、缺口和风险

  `01-shared-graph-canvas-architecture.md`         公共画布边界、组件 API、事件模型、主题和目录

  `02-novel-knowledge-graph-domain.md`             小说节点/边领域模型、数据源映射、分页、证据和方向语义

  `03-knowledge-graph-ui-ux-contract.md`           页面布局、视觉、交互、响应式、空态和无障碍契约

  `04-roadmap-testing-and-acceptance.md`           分阶段实施、文件边界、测试、验收和回滚

  `ADR-0030-shared-graph-canvas.md`                跨业务共享画布架构决策

  `agent-prompts/01-shared-canvas-extraction.md`   公共画布抽取与 Visual Workbench 回归提示词

  `agent-prompts/02-novel-knowledge-graph.md`      小说知识图谱升级与 UI 实施提示词
  --------------------------------------------------------------------------------------------------------

## 3. 推荐仓库落位

``` text
docs/
├── graph-canvas/
│   ├── README.md
│   ├── 00-source-baseline.md
│   ├── 01-shared-graph-canvas-architecture.md
│   ├── 02-novel-knowledge-graph-domain.md
│   ├── 03-knowledge-graph-ui-ux-contract.md
│   ├── 04-roadmap-testing-and-acceptance.md
│   └── agent-prompts/
│       ├── 01-shared-canvas-extraction.md
│       └── 02-novel-knowledge-graph.md
└── adr/
    └── 0030-shared-graph-canvas.md
```

并入仓库时同步更新：

1.  `docs/README.md` 或当前文档总索引。
2.  `docs/visual-workbench/README.md`：增加公共画布依赖关系和
    GraphEditor 适配说明。
3.  `docs/novel-workspace/README.md`（如无 README，则更新
    `00-总览与文档治理.md`）：增加知识图谱专题链接。
4.  `docs/adr/README.md`：登记 ADR-0030；不得擅自改变 ADR-0029 状态。

## 4. 阅读顺序

-   架构负责人：`00 → 01 → ADR-0030 → 04`
-   小说业务负责人：`00 → 02 → 03 → 04`
-   开发 Agent：先读 `04`，再读对应执行提示词；开发前必须重新读取 Git
    状态和相关文件 diff。

## 5. 治理约束

-   不新增第二套 VisualDocument，不将小说图谱写入
    `collab_visual_documents`。
-   不将小说领域模型导入公共画布组件。
-   不把 SVG 静态预览当成交互画布。
-   不将现有流程图自动布局算法直接当作知识图谱布局算法。
-   不因视觉需要推导或伪造业务关系。
-   先复用现有 IPC / Snapshot / Rust
    Core；没有真实数据字段的关系不得绘制。
-   首期不新增数据库表。若后续确实需要新领域关系表，必须另立 ADR 和
    migration 方案。
-   归档项目只读；图谱画布拖动、缩放和布局不得修改业务数据。
-   所有新增 UI 使用 Design System 语义 Token 和 `.ui-page-frame`
    容器查询规范。
-   共享工作树中已有修改必须保留。任何 Agent 不得
    reset、checkout、clean、覆盖或批量格式化无关文件。
