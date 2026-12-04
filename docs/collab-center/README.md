# 协作与可视化规划中心（Collab Center）

> 模块代号：`collab` · 导航归属：规划中心（`roadmap`）下的「协作」数据源
> 文档基线：2026-11-20 · 状态口径见下表，**未实现的功能不得标记为完成**

## 0. 与可视化工作台的当前分工

需求、Bug、方案、审批和证据仍归协作中心。跨五种 Profile 的画布编辑、图片标注、图表渲染和资源库走[可视化工作台](../visual-workbench/README.md)。协作中心的定位入口继续复用现有画布，二者共用 `collab` Core 与旧文档数据；不复制表或渲染器。下文保留原协作中心基线；2026-12-04 结果看[第二轮整改验收报告](../visual-workbench/12-第二轮整改验收报告.md)。

## 1. 一句话

把「外部 Agent 提交需求/Bug → AI 生成方案与可视化 → 人工审批 → 拆解开发任务 → 上传证据 → 验收」
固化为 TaskDock 内一条**可追溯、可版本化、可审计**的长期业务链路，而不是一次性画图工具。

## 2. 与既有模块的分工（禁止重复建设）

| 既有模块 / 并行任务 | 职责 | 本模块如何复用 |
|---|---|---|
| 规划中心 `planning_*`（已提交） | 项目/功能/步骤/里程碑/进度历史 | 作为项目容器与任务拆解落点；**不重建项目/功能表** |
| 任务中心 `tasks`（已提交） | 待办、提醒、完成状态 | 方案拆解的任务写入同一 `tasks` 表 |
| Agent 共享工作空间 `agent_access`（**未跟踪，他人任务在途**） | CLI/MCP/REST/文件四入口、身份、授权、审计、版本、交接 | 本模块**只读参考**，不修改其文件；接入层复用其权限与审计语义 |
| AI 能力中心 `capability`（v72/v74） | 知识库、Skill、外部 MCP、上下文、配方 | 项目上下文的知识检索走既有能力；不新建知识库 |
| 项目中枢 `project-hub`（文档 + 领域逻辑，未落库） | 目标驱动的项目执行体系 | 本模块的 `project_id` 当前绑定 `planning_projects`；项目中枢落库后按 `workspace_project_id` 映射迁移 |
| 统一可视化引擎（**本模块新增**） | 图/原型/标注/版本/差异/导出 | 规划中心、能力中心、工作空间共用同一套 Renderer 与文档格式 |

## 3. 文档索引

| 文档 | 内容 |
|---|---|
| [01-现状调研.md](01-现状调研.md) | 代码级审计：A 规划中心 / B 能力中心 / C 工作空间 / D 外部 Agent 接入 / E 数据与 AI 基础设施；可复用、需扩展、必须新增、技术债、冲突与风险 |
| [02-产品方案.md](02-产品方案.md) | 定位、角色、场景、完整业务流程、页面职责、边界、扩展方向 |
| [03-功能矩阵.md](03-功能矩阵.md) | `AC-xx` 唯一功能 ID、输入输出、依赖、优先级、状态、验收标准 |
| [04-技术架构.md](04-技术架构.md) | 分层、模块边界、数据流、统一服务层、可视化引擎、AI Provider、沙箱、版本与权限 |
| [05-数据模型与接口.md](05-数据模型与接口.md) | v77 表结构、索引、迁移、IPC、MCP、CLI、REST（规划）、错误码、权限矩阵 |
| [06-开发与验收清单.md](06-开发与验收清单.md) | 任务级拆分：功能 ID、文件、类/方法、输入输出、依赖、单测/集成/验收 |
| [07-安全与性能.md](07-安全与性能.md) | 身份认证、项目权限、原型沙箱、AI 输出校验、上传限制、审计、并发、成本 |

## 4. 当前状态（每次开发完成后必须更新）

| 阶段 | 状态 | 证据 |
|---|---|---|
| 现状调研 | 完成 | `01-现状调研.md`（代码路径/行号） |
| 产品方案 / 功能矩阵 / 架构 / 数据模型 / 接口 / 清单 / 安全 | 完成（设计基线） | 本目录 |
| v77 迁移 + Rust 服务层 | 完成（代码+测试） | `src-tauri/src/collab/schema.rs` 等 14 个模块；`collab::tests` 11/11 通过 |
| IPC / MCP 接入 | 完成（代码+测试） | 实际 52 个 IPC（`src-tauri/src/collab/commands.rs`）、27 个 MCP（`src-tauri/src/collab/mcp_tools.rs`）；MCP 测试通过 |
| 前端协作视图 / 可视化渲染 | 部分完成（主链路与第二轮 UI 已真实验收） | `src/components/collab/`、`src/lib/collab.ts`；首轮 `npm run typecheck`/`npm run build` exit 0；第二轮改动已 `vite build` exit 0，但正式 typecheck/build 因验证机内存不足 OOM（`ENVIRONMENT BLOCKED`）；真实 WebView2 已跑通需求/方案/审批/任务、Bug 复现字段/文件证据、两页交互原型、可视化编辑 v2/diff/恢复、320·600 宽度、深色主题；窄容器布局已修复 |
| 统一创作工作台（v85） | 代码+自动化测试完成；真实 UI 走查未执行 | 图表/原型/图片编辑器、`authoring_mode`、资产服务、AI 修改提案、MCP 通用创建；`cargo test --test collab_workbench` 7/7、`cargo test --lib collab::` 15/15、前端编辑器测试 8/8、`npm run typecheck` / `npm run build` exit 0；真实 WebView2 因共享 Dev 实例归属未由本会话操作 |
| CLI / REST 对等接入 | 受阻 | 入口文件属并行任务（`src-tauri/src/bin/taskdock.rs`、`agent_access/rest.rs`），未修改 |
| 自动化测试 / 真机验收 | 单元/集成测试完成；真实 UI 主路径与第二轮场景通过，剩余边界/错误态未走查 | `tmp/acceptance/collab-center/report.md`；11 tests exit 0（7.40s）；UI 截图 `ui-issue-detail-fixed.png`、`ui-plan2-tasks.png`、`ui-bug-fields-detail.png`、`ui-prototype-320-fixed.png`、`ui-prototype-page2-320.png`、`ui-prototype-modal.png`、`ui-dark-theme.png`；文件证据边界、编辑器错误态、静态灯箱、400px 未走查 |

## 5. 不可违反的边界（摘要）

1. 外部 Agent 不能直接把方案标记为「已批准」；审批必须由具备 `plans.review` 的本机用户完成。
2. AI 生成内容一律先校验 Schema 再落库；失败必须记录失败原因，**不得显示成功**。
3. 原型/图表内容是不可信数据，只按白名单组件渲染，**不执行任何模型或 Agent 提供的 JS/HTML**。
4. 版本只增不减；恢复历史版本会生成一个新版本，不删除中间版本。
5. 删除默认改为归档；跨模块共享资源只解绑，不级联删除。
