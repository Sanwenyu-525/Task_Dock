# Task Dock 开发工作空间（D1）文档包

| 字段 | 值 |
|---|---|
| 文档状态 | Active（D1 第三轮范围） |
| 文档类型 | Workspace Domain Documentation |
| 责任模块 | Development Workspace（D1） |
| 最后更新 | 2026-11-26 |
| 最后源码核对 | 2026-11-26（D1 第三轮范围） |
| 核对基准 | `main@aee6171`（D1 第三轮代码提交；当前 HEAD 已因其他并行任务推进，未重新验收） |
| 关联决策 | ADR-0013（沉浸式专业工作空间模式） |

## 1. 文档目的

本目录描述 Task Dock 的开发工作空间（Development Workspace / D1）：它是五类专业项目工作空间之一，负责组织开发事项、仓库风险、Agent 接续、构建验收追溯和任务关联。

本目录不替代统一项目工作空间、沉浸模式，也不替代旧的开发工作台（DevWorkbench）。

## 2. 必须区分的三个概念

| 概念 | 主要职责 | 权威文档 |
|---|---|---|
| 开发工作空间（D1） | 一个开发项目的七个专业模块和项目级数据组织 | 本目录 |
| 开发工作台（DevWorkbench） | 开发现场、交接包、人工验收等可跨项目复用的效率能力 | [`docs/developer-efficiency/`](../../developer-efficiency/) |
| 统一项目工作空间 | 五种 Profile 共用的项目身份、事项、任务关联和生命周期 | [`docs/WORKSPACE_PROJECTS.md`](../../WORKSPACE_PROJECTS.md) |

不要把 `dev_projects`、`workspace_projects` 和 DevWorkbench 混成同一个实体。

## 3. 文档地图

| 文件 | 用途 | 当前状态 |
|---|---|---|
| [`DOMAIN.md`](DOMAIN.md) | 领域定位、七个模块职责、实体与能力边界 | Current |
| [`ARCHITECTURE.md`](ARCHITECTURE.md) | 当前调用链、双导航呈现、状态所有权、数据流和架构红线 | Current |
| [`ACCEPTANCE.md`](ACCEPTANCE.md) | 第三轮缺陷、测试覆盖、双模式验收矩阵和证据要求 | Current |
| [`IMPLEMENTATION_PROMPT.md`](IMPLEMENTATION_PROMPT.md) | 第二轮修复任务原文 | **Completed / Historical / Do Not Re-run** |

`IMPLEMENTATION_PROMPT.md` 是第二轮历史任务书，保留用于追溯当时的范围、约束和验收要求；它不再是当前待执行任务，不得按其中的旧状态重新开工。

## 4. 权威来源与边界

- 五类工作空间共用模型、Profile、事项、任务关联：`docs/WORKSPACE_PROJECTS.md`，重点 §12。
- 沉浸式工作空间模式：`docs/immersive-workspace/00-总览与索引.md`。
- 沉浸模式架构决策：`docs/adr/0013-immersive-workspace-p0.md`。
- 五类 Profile 导航清单：`docs/immersive-workspace/06-五类工作空间导航规范.md`。
- 文档治理规范：`docs/engineering/DOCUMENTATION_GOVERNANCE.md`（当前 Proposed）。
- 工作空间领域模板：`docs/templates/WORKSPACE_DOMAIN_TEMPLATE.md`（模板目录当前 Proposed）。

本目录只描述 D1 特有职责。全局导航、工作台布局协议、公共键盘导航契约、项目切换守卫和文档治理规则均引用权威来源，不在这里重新定义。

## 5. 当前源码核对范围

已核对以下入口及其相关源码/测试：

- `src/workspace/workspaceProfiles.ts`
- `src/workbench/WorkbenchShell.tsx`
- `src/workbench/ProjectWorkspacePanel.tsx`
- `src/workbench/WorkspaceNavigation.tsx`
- `src/lib/workbenchLayout.ts`
- `src/workbench/creative/development/`
- `src-tauri/src/commands/development_workspace.rs`
- `src-tauri/src/commands/dev_workbench.rs`
- `src-tauri/src/commands/backup.rs`

## 6. 当前验证声明

> 状态口径：本节沿用历史分区标题（`implemented` / `test_executed` / `runtime_verified`），分别对应公共五维模型中的 C 实现状态与 D 验证证据；完整定义见 [DOCUMENTATION_GOVERNANCE §4](../../engineering/DOCUMENTATION_GOVERNANCE.md#4-五维状态模型)。旧值 `release_accepted` 是“正式构建验证 + 验收结论”的混列写法，不再新增：新登记应拆为 D `release_verified`（关联真实 buildId）加 E 验收结论；本文保留旧记录作为历史证据，不代表当前 Release 已验收。

2026-11-26 第三轮收口状态如下。

### implemented

- 人工验收记录按单任务 101 条哨兵读取；单任务溢出和全局超过 100 条任一发生都置 `acceptanceRecordsTruncated=true`。
- 公共验收查询按 `created_at DESC, id ASC` 稳定排序，解决同时间戳下 LIMIT 边界漂移。
- 开发概览区分 loading、ready 空、ready 有数据、error 无历史数据、error 保留旧数据；错误态提供原因和 `context.reload()` 重试，陈旧数据明确标记。
- 第二轮已完成的构建状态、Git 风险、文案、加载态、设置顺序、归档只读保持有效。

### test_executed

- D1 定向前端：`development.test.tsx` + `ProjectWorkspacePanel.nav.test.tsx`，2 文件 / 83 项通过。
- D1 Rust：`development_workspace` 19 项通过。
- 公共 DevWorkbench Rust：19 项通过，包含同时间戳排序测试。
- `npm run typecheck`：exit 0。
- `cargo check --lib` 与 `cargo check --bins --tests`：exit 0。
- `arch:guard` / `arch:boundary` / `arch:dupes`：均 exit 0；guard 为报告模式，仍报告仓库级既有 10 条有效违规，本轮未引入新违规。

### runtime_verified

- 第二轮真实 Tauri 窗口证据继续有效：7 个模块 × Global / Immersive、归档只读、960×640、Dark、最小窗口 1200×750、最大化/还原、工作篮、无项目空态、最小窗口七模块溢出扫描。
- 第三轮改变了错误态 UI，但本轮未重新采集该状态的真实运行截图；自动化已覆盖，视觉状态标记为 **NOT VERIFIED**。

### 未覆盖

- 100% / 150% 系统 DPI：当前设备 DPI 120（125%），保持 **NOT VERIFIED**，不得用 WebView 视口仿真替代。
- 第三轮错误态真实运行截图：**NOT VERIFIED**。
- `release_accepted`：旧版混列值，未执行；本轮仍是 Dev 功能验收。新登记按 D `release_verified` + E 验收结论拆分，不得把本条当作当前 `release_verified` 或 `PASS`。

### 证据位置

- 第二轮正式截图与窗口矩阵：`tmp/acceptance/development-workspace-round2/evidence/`。
- 第三轮测试日志与报告：`tmp/acceptance/development-workspace-round3/evidence/`、`REPORT.md`。

## 7. 文档安装与入口

本目录已安装到 `docs/workspaces/development/`，并在 `docs/README.md` 的模块入口登记。公共项目模型仍以 [WORKSPACE_PROJECTS](../../WORKSPACE_PROJECTS.md) 为准；本轮只更新 D1 文档，不改动该文件中其他任务的在途修改。

## 8. 当前文档口径

沉浸模式文档现已按真实状态修订：

- P0/P1 已完成，P2 部分完成。
- D1 右侧上下文目前只投送项目类型、当前模块、布局等通用事实，不能描述为完整的开发专业上下文。
- 收藏、工作空间范围搜索、对象级导航等能力仍按 P2 的实际完成范围表达，不因部分源码存在而整体标记完成。
