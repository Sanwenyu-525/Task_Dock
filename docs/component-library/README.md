# Task Dock 组件库可视化与管理系统

> 文档状态：Active（产品边界已确认；本轮补齐交互式预览）
> 文档类型：Feature Dossier
> 责任模块：Component Library
> 维护角色：UI Platform / Component Library Maintainer
> 最后更新：2026-12-06
> 最后源码核对：2026-12-06
> 核对基准：`main` 当前工作树（存在其他 Agent 未提交改动）
> 适用范围：Desktop / Shared / Agent（Agent 接入属于后续阶段）
> 实现状态：桌面全部资产目录、React Web 外部扫描、真实场景与逐条 AI 提示词已接入；外部 Agent API 属于后续阶段。
> 验收结论：V3.1.2 的 Shelf 全入口隔离、扫描任务生命周期、项目切换与稳定 ID 注册按 [15](15-V3.1.2安全隔离与生命周期治理.md) 记录；V3.1.1 历史结论见 [14 V3.1.1 修复验收报告](14-V3.1.1 修复验收报告.md)

## 1. 文档定位

本专题定义 Task Dock 的**组件库可视化与管理产品模块**，目标是让开发者浏览 Task Dock 自身的组件，也能接入自己的本地项目，扫描并可视化项目组件。

它不是重新建设一套 React 组件库，也不是替代 Storybook，更不是把组件库放进 AI 能力中心。

本专题与现有 UI 工程文档的边界：

| 文档体系 | 负责内容 |
|---|---|
| 本专题 `docs/component-library/` | 用户可见的组件库工作台、项目接入、扫描索引、预览、设计系统浏览、Agent 检索 |
| `docs/ui-themes/19-ui-component-library.md` | Task Dock 当前公共 React 基元的 Props、导出契约、使用规范 |
| `docs/ui-themes/17–18` | CSS Layer、Token、主题与 WebView 样式契约 |
| `docs/ui-themes/20` | Popover、Dialog、Escape、焦点与浮层基础设施 |
| `docs/ui-themes/21` | 新增/修改组件、样式和 Token 的工程治理流程 |

**本专题不复制 19 的 Props 清单和 18 的 Token 事实表。** 产品模块通过源码与现有文档读取这些信息，并将其转成可视化目录。

## 2. 当前入口与历史调查

进入工作台的「组件库」，在「全部资产」搜索组件名、别名、Hook、CSS 选择器或 Token。详情提供真实预览或源码、所在宿主和两种 AI 提示词。桌面生产源码的范围和索引更新方式见 [自动发现规范](10-组件资产自动发现与索引规范.md)，交互与预览边界见 [工作台规范](11-组件库工作台交互与体验规范.md)。

### 早期调查（历史基线）

以下记录保留 2026-11-30 调查时的代码和数量。当前公共组件数以公共出口及工作台的覆盖统计为准。

1. 项目使用 Tauri 2、React 19、TypeScript、Vite、Zustand 和 SQLite（Rust `rusqlite`）。
2. 公共 UI 组件统一出口为 `src/components/ui/index.ts`。
3. 当时 `ui/index.ts` 有 **25 个公开 React 组件、5 个 Hook、1 个纯函数**。该统计仅涵盖统一出口。
4. V3 全项目发现基线（2026-11-30，扫描 `src/components` + `src/workbench`）：**602 个生产 TSX/JSX 文件、670 个 React 资产、70 个 Hook、9 个样式资产、361 个 Token**；其中公开 25、模块内部 478、私有 167。按资产类型统计会与“文件数”不同，670 是待人工审计的发现数，不是最终真实组件总数承诺。
5. `docs/ui-themes/16` 与 `docs/ui-themes/19` 仍记录 22 个公开组件；与当前 `ui/index.ts` 相比存在统计漂移，正式开发前应校正这两份文档。
6. 当前已存在完整 UI 主题与工程治理文档 `docs/ui-themes/17–21`，包含 Token、组件出口、弹层基础设施和治理流程。
7. 能力中心 `src/components/capability/CapabilityCenterPanel.tsx` 当前只有知识库、Skill、MCP、上下文、配方五个领域，不应继续混入 UI 组件资源。
8. 全局导航由 `src/lib/navigationRegistry.ts` 统一定义；工作台路由由 `src/lib/workbenchLayout.ts` 定义；页面动态加载由 `src/lib/featureRegistry.ts` 管理。
9. 目录选择已有 `src/lib/filesWorkspace/folderPicker.ts`，可复用其 `ok / cancelled / invalid` 语义。
10. Skill 扫描已有 `src-tauri/src/capability/skills.rs` 和 `src-tauri/src/capability/commands.rs`，可借鉴其只读扫描、跳过符号链接、限制遍历规模和 `spawn_blocking` 模式。
11. 当前 `package.json` 未发现 Storybook、React Docgen、ts-morph 等直接依赖；Task Dock 不依赖 Storybook 运行时，只读取用户已启动的 Storybook `index.json` 并在隔离窗口展示。

以上是源码调查结论。V2 验收证据见 [09 验收报告](09-本轮验收报告.md)；V3 整改的现行规范见 10/11，最终验收记录单独成篇，不复用 09 的历史结果。

## 3. 文档索引

| 文档 | 说明 |
|---|---|
| [01 产品需求与功能矩阵](01-产品需求与功能矩阵.md) | 产品定位、用户、功能边界、独立导航决策和需求矩阵 |
| [02 现状审计与目标架构](02-现状审计与目标架构.md) | 真实架构、模块职责、扫描适配器、路由接入与关键设计取舍 |
| [03 数据模型与接口契约](03-数据模型与接口契约.md) | 组件源、组件条目、依赖/使用关系、扫描事务和 IPC DTO |
| [04 UI 信息架构与交互规范](04-UI信息架构与交互规范.md) | 页面布局、组件详情、Props Playground、设计 Token 浏览和状态设计 |
| [05 安全与预览隔离](05-安全与预览隔离.md) | 本地目录授权、只读扫描、路径边界、预览执行风险和隐私 |
| [06 实施路线图与验收标准](06-实施路线图与验收标准.md) | 阶段、测试矩阵、验收证据、风险和回滚 |
| [07 Agent 接入与检索规范](07-Agent接入与检索规范.md) | Agent 如何查询组件、权限边界和后续工具契约 |
| [08 交互式预览规范](08-交互式预览规范.md) | 预览分级、Scenario 契约、Preview Host、Playground、Storybook 隔离与权限 |
| [09 本轮验收报告](09-本轮验收报告.md) | 历史验收：25 组件覆盖矩阵、测试与截图证据、剩余问题、状态结论 |
| [10 组件资产自动发现与索引规范](10-组件资产自动发现与索引规范.md) | 全项目发现范围、AST/TypeChecker、稳定 ID、分类维度、样式资产、覆盖率与生命周期 |
| [11 组件库工作台交互与体验规范](11-组件库工作台交互与体验规范.md) | 网格/列表/树形/分组、专注模式、检查器、完整预览、主题隔离、响应式和性能 |
| [12 V3 验收报告](12-V3验收报告.md) | 本轮资产覆盖、UI 证据、测试/性能结果、未验证项与验收结论；不覆盖 09 历史记录 |
| [13 V3.1 纠偏与验收报告](13-V3.1纠偏与验收报告.md) | V3.1 产品边界、真实业务预览、专注工作台与声明级扫描的历史结论；保留原口径，不回写 |
| [14 V3.1.1 修复验收报告](14-V3.1.1 修复验收报告.md) | 独立验收缺陷清单、P0/P1/P2 修复、专项测试、已验证/未验证边界与证据 |
| [15 V3.1.2 安全隔离与生命周期治理](15-V3.1.2安全隔离与生命周期治理.md) | ShelfDependencies 依赖契约、Worker 可取消解析、原生扫描任务生命周期、项目切换与稳定 ID 注册结构 |
| [27 组件库风格库](../ui-themes/27-style-library.md) | 组件库内三套视觉风格（铅印纸感 / 极光玻璃 / 终端蓝图）的对比预览、规则与 Token 依据；入口为组件库「风格库」页签 |

> V3.1.2 新增：Shelf 预览全入口依赖注入隔离、扫描 Worker 取消与技术决策记录、Rust ScanTask 强校验/有界清理、项目切换 loading 生命周期、稳定 ID 构建函数。历史 14 报告保留 V3.1.1 结论，不被本轮覆盖。

## 4. 已确定的产品方向

- 组件库是**独立工作台页面**，不作为能力中心的第六个子 Tab。
- 页面同时支持 Task Dock 内置组件和用户接入的本地项目。
- 组件扫描与组件预览严格分离；静态扫描不执行用户代码。
- 首个外部扫描适配器以 React + TypeScript / TSX 为目标。
- 先建立统一元数据模型，再逐步增加 Vue、Svelte 等适配器。
- 源码仍是唯一事实来源；SQLite 只保存索引、扫描状态和展示元数据。
- Agent 接入先做只读检索，不允许 Agent 直接修改组件源码。
- 不在第一版引入 npm 自动安装、组件发布市场、团队云端组件同步或自动重构。

## 5. 文档状态说明

本专题已进入实现阶段，状态为 `Active`。实现状态、测试覆盖、实际执行和验收结论分别记录（见 §6 与 [08](08-交互式预览规范.md) §12）。仅有源码或文档不等于测试通过。

## 6. 实施进展（2026-11-30）

| 阶段 | 状态 | 已落地内容 | 证据 |
|---|---|---|---|
| P0 技术验证 | 完成 | 解析器选型：TypeScript Compiler API（仅扫描时动态加载），Rust 不引入 swc/oxc；Manifest 构建期生成 | `scripts/component-manifest.mjs`、`src/lib/componentLibrary/componentManifest.test.ts` |
| P1 内置目录 | 完成 | 独立工作台页、25 个组件真实预览白名单、Props/源码/分类/搜索、设计规范 Token 浏览 | `src/components/component-library/`、`src/lib/componentLibrary/builtinManifest.generated.ts` |
| P2 项目接入 | 部分 | 目录选择、受限只读扫描、React/TS AST 解析 Props、SQLite 索引与事务提交；`projectId` 已贯通 IPC 与 Rust 作用域校验；外部项目 UI 扫描证据仍待补 | `src-tauri/src/component_library/`、`src/lib/componentLibrary/scanner.ts`、`ipc.test.ts` |
| P3 交互预览 | 完成（已测试/已验证） | 多场景 Preview Scenario、交互式详情、Preview Host、Props Playground、完整预览、交互日志、尺寸/主题 | `src/components/component-library/preview/`、09 验收报告 |
| P3.5 Storybook | 协议/UI 已测试 | loopback 校验、index.json 读取、Story 关联、隔离窗口、断开 | `src-tauri/src/component_library/storybook.rs`、`src/lib/componentLibrary/storybook.ts`；未接真实第三方实例 |
| P4 使用/依赖分析 | 未开始 | 表结构已建，未写入扫描结果 | 迁移 v117 |
| P5 Agent 检索 | 未开始 | 无 CLI/MCP 命令 | — |

**未验证项**：Release 构建、全量 `cargo test`、真实第三方 Storybook 实例、Tauri 原生窗口多宽度截图（本轮以同源浏览器渲染 + 自动化测试执行，见 [09 验收报告](09-本轮验收报告.md)）。
P2 的扫描上限（1200 文件 / 256 KiB 单文件 / 8 MiB 总量 / 深度 12）是先验保护值，尚未用真实项目冻结。

## 7. V3 整改范围（2026-11-30）

V3 将组件库从「25 个公共组件展示页」升级为「全项目组件资产工作台」：

1. 扫描 `src/components` / `src/workbench` 的生产源码，识别业务、页面、内部组件与样式资产；
2. Manifest 全量索引与 PreviewRegistry 预览白名单解耦；
3. 增加网格/列表/树形/分组浏览、专注模式、可调整检查器和虚拟化；
4. 修复 PreviewHost 全局主题污染、FullPreview Playground/焦点陷阱、容器 vs 视口；
5. 修复外部扫描器的组件识别、跨文件类型、增量、取消、预算和 project scope；
6. 新增 V3 验收报告，不修改 09 历史结果。

状态与证据见 [10](10-组件资产自动发现与索引规范.md)、[11](11-组件库工作台交互与体验规范.md) 和 [12 V3 验收报告](12-V3验收报告.md)。

## 8. 文档索引登记

本专题已在仓库 `docs/README.md` 的「模块入口」登记，入口指向本 README。

不要把本专题的产品模块索引加入 `docs/ui-themes/19` 的组件 Props 清单；两者属于不同层次。`docs/ui-themes/README.md` 可在需要时添加一个指向本专题的交叉链接，但不得合并两个目录的职责。

## 9. V3.1.1 定向修复（2026-12-01）

V3.1.1 不是组件库重构，而是基于独立验收缺陷清单的修复，保留 Manifest、稳定组件 ID、PreviewRegistry、PreviewSession、主题隔离、四视图/虚拟化、既有 123 个预览场景与 V2/V3 历史证据。

| 优先级 | 缺陷 | 修复结果 | 规范/证据 |
|---|---|---|---|
| P0 | ShelfPanel 预览用全局 Store 快照/替换/卸载恢复，仍可触发文件选择、系统剪贴板、删除、移动等生产操作 | 适配器为每个预览实例创建内存 Store；ShelfWorkspace 支持注入 Store/业务接口；预览操作全部本地实现并产生预览事件；不触碰全局 Store、文件桥、Tauri 对话框、系统剪贴板和生产 IPC | [05 §11](05-安全与预览隔离.md)、`ShelfPanelAdapter.isolation.test.tsx`、[14](14-V3.1.1 修复验收报告.md) |
| P0 | 技术栈静态文本；Rust 未完整拒绝不支持框架；commit 无条件写 `react` | `package.json` 真实依赖 + 配置/入口文件探测 `FrameworkProbe`；接入、prepare、commit 三侧校验；unknown/mixed/非 React 明确拒绝；数据库保存真实 framework | [03 §11](03-数据模型与接口契约.md)、Rust `framework_probe_*` 测试、`ComponentSourceDialog.test.tsx` |
| P1 | FocusWorkbench 对非内置资产直接空画布 | React / 样式 / 外部 Storybook / 元数据四类资产分别进入真实预览或完整元数据检查器 | [08 §15](08-交互式预览规范.md)、[11 §13](11-组件库工作台交互与体验规范.md)、`FocusWorkbench.assets.test.tsx` |
| P1 | 项目切换后旧 sourceId、external 数据与慢请求残留 | sourceId 归属校验与回退 builtin；切换清空 external/tokens/错误；中止旧扫描并丢弃过期结果 | [03 §11](03-数据模型与接口契约.md)、`ComponentLibraryPanel.projectSwitch.test.tsx` |
| P1 | 取消仅能在原生 prepare 返回后生效 | 原生稳定任务 ID、协作式目录遍历/读取取消、commit 原子状态；前端区分 prepare/parse/commit，commit 阶段明确不可取消 | [03 §11](03-数据模型与接口契约.md)、Rust `scan_cancel_protocol_and_commit_race_are_explicit`、`scanner.test.ts` |
| P2 | Focus 只在初始化读宽度；预览身份以名称为键 | 动态 resize（1440 三栏、1280 可折叠、1024 独立切换、760 单列）；PreviewRegistry 稳定 ID 唯一键且取消名称回退 | [08 §15](08-交互式预览规范.md)、[11 §13](11-组件库工作台交互与体验规范.md)、`previewIdentity.test.ts` |

V3.1.1 的完整缺陷表、测试矩阵、已验证/未验证边界与证据路径见 [14 V3.1.1 修复验收报告](14-V3.1.1 修复验收报告.md)。13 为 V3.1 历史报告，保留原有 674 口径与当时证据，不由本报告改写。

## 10. V3.1.2 安全隔离与生命周期治理（2026-12-01）

V3.1.2 只处理 V3.1.1 独立验收未通过项：Shelf 业务子组件统一依赖 `ShelfDependencies`，批量 Dialog、图片、拖出、目标投递与全局状态全部改为依赖注入；TypeScript 解析移入可终止 Worker；Rust `ScanTask` 增加归属、终态、强校验与有界清理；项目切换按 `externalSourceId + projectId` 派生数据；PreviewRegistry 改为稳定 ID 构建函数。

- 规范：[03 §12](03-数据模型与接口契约.md)、[05 §12](05-安全与预览隔离.md)、[06 §13](06-实施路线图与验收标准.md)、[08 §16](08-交互式预览规范.md)、[11 §14](11-组件库工作台交互与体验规范.md)
- 治理与证据：[15 V3.1.2 安全隔离与生命周期治理](15-V3.1.2安全隔离与生命周期治理.md)、`evidence-v312/`
- 既有 32 组件 / 123 场景全部保留；并发新增的 6 个公开导航图标补齐 12 个展示场景，当前 38 组件 / 135 场景。


## 11. V3.1.3 浏览体验与画布布局精修

本轮保留三大 Tab 和现有预览隔离，收敛画布高度、静态缩略预览、四视图浏览、样式入口和搜索口径。长期规则见 [11 号交互规范](11-组件库工作台交互与体验规范.md)，验收见 [16 V3.1.3](16-V3.1.3浏览体验与画布布局精修.md)。证据单独归档到 evidence-v313/，不沿用 V3.1.2 结果。


V3.2 浏览工作台按 [三栏式组件开发工作台改造](17-V3.2三栏式组件开发工作台改造.md) 演进：目录内选中和调试、专注模式独立触发，共用安全预览会话；此条为当前实施规范，不代表已经完成验收。
