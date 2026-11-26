# Task Dock 开发工作空间（D1）文档包

> 文档状态：Current（D1 第二轮实现与运行证据已回填；文档治理评审仍归文档治理流程） 文档类型：Workspace Domain Documentation 责任模块：Development Workspace（D1） 最后更新：2026-11-25 最后源码核对：2026-11-25 核对基准：`main@17005ef` + 当前未提交工作区（dirty）

## 1. 文档目的

本目录描述 Task Dock 的开发工作空间（Development Workspace / D1）：它是五类专业项目工作空间之一，负责组织开发事项、仓库风险、Agent 接续、构建验收追溯和任务关联。

本目录不替代统一项目工作空间、沉浸模式，也不替代旧的开发工作台（DevWorkbench）。

## 2. 必须区分的三个概念

  -------------------------------------------------------------------------------------------------------------------
  概念                         主要职责                                                权威文档
  ---------------------------- ------------------------------------------------------- ------------------------------
  开发工作空间（D1）           一个开发项目的七个专业模块和项目级数据组织              本目录

  开发工作台（DevWorkbench）   开发现场、交接包、人工验收等可跨项目复用的效率能力      `docs/developer-efficiency/`

  统一项目工作空间             五种 Profile 共用的项目身份、事项、任务关联和生命周期   `docs/WORKSPACE_PROJECTS.md`
  -------------------------------------------------------------------------------------------------------------------

不要把 `dev_projects`、`workspace_projects` 和 DevWorkbench 混成同一个实体。

## 3. 文档地图

  -----------------------------------------------------------------------------------
  文件                         用途
  ---------------------------- ------------------------------------------------------
  `DOMAIN.md`                  领域定位、七个模块职责、实体与能力边界

  `ARCHITECTURE.md`            当前调用链、双导航呈现、状态所有权、数据流和架构红线

  `ACCEPTANCE.md`              当前缺陷、测试覆盖、双模式验收矩阵和证据要求

  `IMPLEMENTATION_PROMPT.md`   第二轮修复任务，可直接交给开发 Agent
  -----------------------------------------------------------------------------------

## 4. 权威来源与边界

-   五类工作空间共用模型、Profile、事项、任务关联：`docs/WORKSPACE_PROJECTS.md`，重点 §12。
-   沉浸式工作空间模式：`docs/immersive-workspace/00-总览与索引.md`。
-   沉浸模式架构决策：`docs/adr/0013-immersive-workspace-p0.md`。
-   五类 Profile 导航清单：`docs/immersive-workspace/06-五类工作空间导航规范.md`。
-   文档治理规范：`docs/engineering/DOCUMENTATION_GOVERNANCE.md`（当前 Proposed）。
-   工作空间领域模板：`docs/templates/WORKSPACE_DOMAIN_TEMPLATE.md`（模板目录当前 Proposed）。

本目录只描述 D1 特有职责。全局导航、工作台布局协议、公共键盘导航契约、项目切换守卫和文档治理规则均引用权威来源，不在这里重新定义。

## 5. 当前源码核对范围

已核对关键源码： - `src/workspace/workspaceProfiles.ts` - `src/workbench/ProjectWorkspacePanel.tsx` - `src/workbench/WorkspaceNavigation.tsx` - `src/workbench/creative/development/` - `src/workbench/WorkbenchShell.tsx` - `src/lib/workbenchLayout.ts` - `src/components/ui/SectionNavigation.tsx` - `src-tauri/src/commands/development_workspace.rs` - `src-tauri/src/commands/backup.rs`

## 6. 当前验证声明

2026-11-26 归档只读、Rust 复核与桌面窗口矩阵已追加，状态区分如下：

- **implemented**：构建状态别名冲突、验收读取错误/覆盖/截断、Git `info/warn` 文案与 `persisted` 反馈、D1 业务文案映射、概览加载态、设置页 DOM/CSS 顺序、顶栏模式开关遮挡、归档项目事项/关联/项目信息只读均已落源码。
- **test_executed**：D1 前端 6 个文件 / 170 项通过（新增归档只读 3 项）；Rust `commands::development_workspace::tests::` 16 项通过；`npm run typecheck` 通过；`cargo check --lib` 与 `cargo check --bins --tests` 均 exit 0；`arch:guard` / `arch:boundary` / `arch:dupes` 均退出 0（守卫为报告模式，既有仓库级有效违规未由本轮引入）。
- **runtime_verified**：真实 Tauri 窗口完成 7 个模块 × Global/Immersive 共 14 张正式截图；另验证 960×640、Dark、归档项目写入口只读（12–14 号截图）、声明最小窗口 1200×750 与最大化/还原（15–18）、最小窗口七模块溢出扫描、工作篮双模式（19–20）、无项目空态（21）、顶栏搜索/模式开关几何和纵向导航键盘。
- **交付提交**：D1 第二轮 `8b72a21`；归档项目前端只读 `0ca22ca`（两者均在 `main`）。
- **未覆盖**：100% / 150% 系统 DPI（当前设备 DPI 120，即 125%）；最小窗口、最大化/还原、工作篮已补齐，不再列为缺口。
- **仓库级既存问题**：`cargo check --all-targets` 仍因 `examples/windows_hello_poc.rs` 的 windows API 不兼容退出 101，不属于 D1 或应用运行目标，本轮未扩大范围修改。
- **release_accepted**：未执行，本轮为 Dev 功能验收。

证据与命令日志位于 `tmp/acceptance/development-workspace-round2/evidence/`，正式截图位于其 `screenshots/` 子目录。逐项结果见 [ACCEPTANCE](ACCEPTANCE.md)。

## 7. 文档安装与入口

本目录已安装到 `docs/workspaces/development/`，并在 `docs/README.md` 的模块入口登记。公共项目模型仍以 [WORKSPACE_PROJECTS](../WORKSPACE_PROJECTS.md) 为准；本轮只更新 D1 文档，不改动该文件中其他任务在途修改。

## 8. 文档漂移提醒

沉浸模式文档将 P1/P2 主要标记为 Proposed，但源码已经出现部分 P1 实现（Profile 专属快速创建、最近访问菜单、WorkbenchPageDetail 右侧上下文宿主）。需要注意：当前右侧宿主对 D1 展示的是项目类型、当前模块、布局等通用事实，并非完整的 D1 专业上下文；收藏、工作空间范围搜索和快捷键等也不能据此认定已完成。这些代码存在不等于 P1 整体完成。应按实现、测试执行和运行验证三个维度分别核对，再更新沉浸模式文档。
