# 文档索引与按需读取

本页用于找归属，不是开工必读清单。先读根 [AGENTS.md](../AGENTS.md)，已知任务路径时直接进入对应文档。

## 读取方式

1. 明确要回答的问题、涉及模块与写入范围；先看相关源码/测试，避免凭旧报告判断当前实现。
2. 用下表找一个主文档，先检索标题/关键词，再读取命中章节；只有缺少安全边界、兼容条件或依赖信息才扩展。
3. 读取到足以实施/验证就停止；不把所有链接递归展开，不默认全读 README、战略、规划或历史测试。
4. 大任务需核对相关需求、架构、ADR、已知问题；这不等于通读所有目录。上下文已加载且文件未变时不重复读取。

PowerShell 示例（仓库根；标题命中后按实际行号读取，行号不作为长期引用）：

```powershell
rg -n '^#{1,3} ' docs/ARCHITECTURE.md
rg -n '备份|迁移|BACKUP_TABLES' docs/ARCHITECTURE.md
Get-Content docs/ARCHITECTURE.md | Select-Object -Skip <起始行减一> -First <所需行数>
```

单次输出过大或截断时缩小文件/章节范围，不继续整篇输出。Windows 中文内容读取按 UTF-8；
搜索先限目录与文件类型，不把截图、构建目录、证据日志全扫进上下文。

## 工程规则归属

| 问题 | 主文档与读取范围 |
|---|---|
| 通用规则、Git 安全、任务必读入口 | [AGENTS](../AGENTS.md)；根入口不维护模块细则、操作步骤或历史结果 |
| 如何启动、运行命令、确认 Dev 实例 | [DEVELOPMENT](DEVELOPMENT.md) §2；命令实现以 `package.json` 和对应脚本为准 |
| 错误处理、编码规范 | [DEVELOPMENT](DEVELOPMENT.md) §4 |
| 文件规模、模块拆分 | [编码规范](engineering/CODING_STANDARDS.md) §11 + [质量门禁](engineering/QUALITY_GATES.md) §7 |
| 缓存/磁盘、并行写入与 Worktree | [DEVELOPMENT](DEVELOPMENT.md) §7/§8 的目标小节 |
| Release 任务交付/快照/构建/验收 | [INTEGRATION_BUILD](INTEGRATION_BUILD.md) §2–3/§4/§5/§6–8；仅执行对应阶段时加载 |
| 验收通道、原生边界、证据/报告格式 | [ACCEPTANCE_ROUTING](ACCEPTANCE_ROUTING.md) §2/§4/§6–9 |
| 过去测过什么、缺口与失败 | [TESTING](TESTING.md) 按模块/日期检索；历史结果不代表当前通过 |
| 模块职责、数据与安全 | [ARCHITECTURE 开发边界](ARCHITECTURE.md#开发边界) + 对应模块；有专题文档则优先读专题、再补总览交叉约束 |
| 已知桌面命令名，找调用点、注册与实现 | 在仓库根运行 `node scripts/architecture/ipc-context.mjs global_search`，换成目标命令名。命中范围见 [IPC 架构 §1](architecture/IPC_ARCHITECTURE.md#1-现状事实) |
| 数据库迁移、备份恢复、桌面/移动端 schema | [DATABASE_ARCHITECTURE](architecture/DATABASE_ARCHITECTURE.md)；版本与备份数量以正文核对基准为准 |
| 为什么这样设计 | [ADR 索引](adr/README.md)；只读相关决策，Proposed 不等于 Accepted |
| 选择开发/验收 Skill | [AGENT_SKILL_ROUTING](AGENT_SKILL_ROUTING.md) 对应任务；前端指南查询见 §6 |
| 文档治理与模板 | [文档治理规范](engineering/DOCUMENTATION_GOVERNANCE.md)、[模板索引](templates/README.md) |
| 工程门禁 | [QUALITY_GATES](engineering/QUALITY_GATES.md)；文档检查命令 `npm run docs:check` / `docs:check:strict` |
| 开发工作流（通用习惯 + 本仓落地） | [通用开发工作流](engineering/GENERAL_DEV_WORKFLOW.md) · [TaskDock 项目专属开发工作流](engineering/TASKDOCK_DEV_WORKFLOW.md) |
| 2026-12 全模块专项 | [工程审计、修复与回归](acceptance/full-project-audit-2026-12.md) · [产品能力评估与路线图](acceptance/product-capability-assessment-2026-12.md) |
| 还有什么没做完、先排哪个 | [长期待办清单](BACKLOG.md)：官方目录 29 项未完成、模块级零实现、已核实的过期描述 |
| 哪些改动已落盘但还没验收 | [待验收队列](acceptance/待验收队列.md)；逐轮过程日志在 commit message 与 `tmp/acceptance/` |
| 历史版本交付与验收记录（v0.2–v0.4、R12） | [归档目录](archive/README.md)；已停止维护，结论不代表当前状态 |

## 模块入口

| 模块/任务 | 文档入口 |
|---|---|
| 全局搜索、命令与结果定位 | [搜索架构与作用域](global-search/README.md) §1、3、7、10。目录检索归文件工作区，小说正文检索归小说工作空间 |
| 前端加载、UI 与样式约束 | [前端架构](architecture/FRONTEND_ARCHITECTURE.md) 对应章节，UI 规则见 §5；响应式验收口径见 [布局规范 §7](ui-responsive-layout.md#7-验证方式) |
| 桌面视觉、Token、交互 | [UI 主题目录索引](ui-themes/README.md)：先读 [16 总览](ui-themes/16-style-and-component-inventory.md)，当前工程实现规范为 17–22；01/08/09/14/15 为设计意图、历史 API 与辅助规范，历史版本见目录索引的归档段 |
| 组件库可视化与管理 | [专题索引](component-library/README.md)涵盖桌面资产检索、React Web 项目接入、真实预览和逐条 AI 提示词。[自动发现规范](component-library/10-组件资产自动发现与索引规范.md)说明索引与快照维护方式，[工作台交互规范](component-library/11-组件库工作台交互与体验规范.md)说明预览、筛选与键盘交互。公共组件 Props 见 [ui-themes/19](ui-themes/19-ui-component-library.md)。 |
| 页面产品化治理 | [全局页面普查与整改顺序](ui-governance/GLOBAL_PAGE_AUDIT.md)、[页面 UI 验收清单](ui-governance/PAGE_UI_CHECKLIST.md)；首个样板为开发空间「工作项 → 质量与验收」 |
| 页面弹层定位 | [定位规范](architecture/ui/global-popup-positioning-standard.md)；[审计](architecture/ui/global-popup-positioning-audit.md) 记录实施分类 |
| 页面按需加载、后台服务生命周期 | [ON_DEMAND_LOADING](ON_DEMAND_LOADING.md) |
| 文件工作区 | [路线图与工程基线](files-workspace/00-总览与开发路线图.md)、[需求](features/files-workspace.md)、[架构](architecture/files-workspace.md)、[验收](acceptance/files-workspace.md)、[测试](testing/files-workspace.md)、[Windows 系统能力集成规范](files-workspace/windows-integration/README.md)、[Windows 原生操作体验专项](files-workspace/windows-native-operations/README.md)、[2026-12-01 专项修复记录](files-workspace/remediation-2026-12-01/README.md)；按任务选读，Feature 状态以需求台账为唯一事实源 |
| 候选包构建、安装包载荷一致性 | [说明](architecture/candidate-build-payload-consistency.md)；命令 `npm run build:candidate` / `verify:candidate` |
| 剪贴板 | [剪贴板文档总入口](clipboard/README.md)（产品定位、架构、数据模型、安全/授权、UI、IPC、测试、已知问题、文档索引）；安全专项见 `clipboard/security-governance/` |
| 应用与浏览器 | 应用库沿用 `src/components/apps/AppsPanel.tsx` 与既有导航文档；浏览器（常用网址管理、外部浏览器启动、Favicon、自定义分区）见 [浏览器应用文档](apps/browser/README.md)，含架构、数据模型、[分区规范](apps/browser/GROUP_SPECIFICATION.md)、UI、图标、安全与验收；跨模块分区抽象见 [公共分区架构](architecture/grouping-system.md) |
| 收集与暂存（快速捕获、收集箱、图片附件、拖入收集） | [收集领域索引](collection/README.md)；窗口细节见 [quick-capture](quick-capture/README.md)，原生 OLE 见 [DRAG_INPUT](DRAG_INPUT.md)，暂存架见 [shelf](shelf/README.md) |
| 收集与暂存 V2 实施进展（implemented，运行态未验证） | [总体架构](collection/CONTENT_FLOW_V2.md)、[Shelf 分区与拖拽](shelf/GROUPS_AND_DRAG.md)、[分区落点与折叠交互](shelf/DROP_TARGET_INTERACTION.md)、[分区投递](shelf/GROUP_DELIVERY.md)、[专注处理](collection/FOCUS_MODE.md)、[批量处理](collection/BATCH_OPERATIONS.md)、[捕获追加笔记](collection/CAPTURE_TO_NOTE_APPEND.md)、[笔记分类标签](notes/CATEGORIES_AND_TAGS.md)、[笔记引用暂存](notes/SHELF_REFERENCES.md)；P1–P6 已实现并有定向自动化，P7 运行态未验收；最新证据见 [分区落点与折叠修复报告](acceptance/shelf-group-drop-2026-12-05/report.md)（旧的 [12-03 报告](acceptance/collection-notes-v2-2026-12-03/report.md) 保留历史结论） |
| 笔记（长期知识载体、编辑器、自动保存、搜索分页） | [笔记领域索引](notes/README.md)；架构/数据模型/自动保存/搜索/编辑器/来源转换/测试与验收见目录内专题 |
| Agent 接入与导航 | [适配器](AGENT_ADAPTERS.md)、[覆盖矩阵](../AGENT_COVERAGE_MATRIX.md)、[导航矩阵](../APP_NAVIGATION_MATRIX.md) |
| Agent 工作空间 | [模块索引](agent-workspace/README.md)；设计与已实现状态分别核对 |
| 开发效率中枢 | [模块索引](developer-efficiency/README.md)；八项开发效率能力、迭代状态与验收档案 |
| 协作中心 | [模块索引](collab-center/README.md)；需求、Bug、方案、审批、任务拆解与证据闭环；可视化编辑迁入 Visual Workbench（数据模型与安全章节仍作为现有实现基线） |
| 可视化工作台 | [Visual Workbench 文档索引](visual-workbench/README.md)（Proposed）；README + 00–09 与 11、ADR-0029、4 份分阶段 Agent 提示词；公共工作空间入口、Visual DSL、Renderer、样式/模板/提示词资源、MCP 与安全规范 |
| 公共图谱画布与小说知识图谱 | [专题索引](graph-canvas/README.md)、[ADR-0030](adr/0030-shared-graph-canvas.md)；共享视口不持有业务数据 |
| 知识与 AI 能力中心 | [模块索引](ai-capability-center/README.md)（含 [v1.0 工程文档体系](ai-capability-center/TaskDock_AI能力中心工程文档体系/README.md)，2026-11-29 长期工程设计基线）；知识库、Skill、MCP、项目上下文与能力配方 |
| 项目工作空间沉浸模式 | [设计文档包索引](immersive-workspace/00-总览与索引.md)；决策 [ADR-0013](adr/0013-immersive-workspace-p0.md)（P0、P1、工作空间范围搜索基础版、P2-2、P2-3 已实施；P2-4 Release 未进入，以正文为准） |
| 项目生命周期与项目管理 | [ADR-0027](adr/0027-project-workspace-single-lifecycle-entry.md)（唯一入口=项目工作空间「项目管理」模块；项目中枢 UI 退役，`project_hub` 领域服务保留）；公共项目模型见 [WORKSPACE_PROJECTS](WORKSPACE_PROJECTS.md)，历史设计见 [project-hub](project-hub/README.md) 与 [规划中心](roadmap/planning-center.md) |
| 开发工作空间（D1） | [领域文档索引](workspaces/development/README.md)；公共项目模型见 [WORKSPACE_PROJECTS](WORKSPACE_PROJECTS.md)，双模式见 [ADR-0013](adr/0013-immersive-workspace-p0.md) |
| 长期研发需求管理与交付闭环 | [原始方案与范围](workspaces/development/long-term-delivery/README.md)、[当前实现与数据归属](workspaces/development/ARCHITECTURE.md)、[实际验收记录](workspaces/development/ACCEPTANCE.md)。开发项目从「研发管理 → 工作项」进入需求、功能、任务、质量与版本交付。 |
| AI 漫剧工作空间 | [长期文档索引](comic-workspace/00-总览与索引.md)；00–20：领域模型、模块交互、接口契约、文件安全、Agent 能力、备份恢复与实施路线 |
| 小说工作空间 | [工程文档索引](novel-workspace/00-总览与文档治理.md)、[创作生命周期验收](novel-workspace/acceptance/00-整体验收报告.md)、[UI 治理](novel-workspace/ui-governance/README.md)、[本地文本引擎设计](novel-workspace/text-engine/README.md)、[外部资料接入](novel-workspace/source-ingestion/README.md) |
| 游戏工作空间 | [工程文档索引](game-workspace/00-总览与文档索引.md)；内容对象、设计版本、试玩、用例/验收、W6 Agent 交接与 W7 准入边界（未实施） |
| Personal Hub | [模块索引](personal-hub/README.md)与[架构基线](personal-hub/ARCHITECTURE_BASELINE_v1.0.md) |
| Android 配对/同步/文件互传 | [移动端索引](mobile/README.md) + [移动端规范](../apps/mobile/AGENTS.md) |
| 安全保险箱 | [专题索引](features/secure-vault/README.md) |
| 桌面壳层（替换 Windows 任务栏） | [需求、架构、边界与原生验收清单](features/desktop-shell/README.md)；[ADR-0047](adr/0047-desktop-shell-taskbar-replacement.md)；首版覆盖应用启动与搜索，原生真机验收待执行 |
| 桌面层（壁纸层上的常驻胶囊与桌面舱） | [落地方案、分期与验收清单](features/desktop-layer/README.md)（P0 骨架与 P1 桌面舱已实现，P2 接管图标未开始；验收状态见文内）；[ADR-0048](adr/0048-desktop-layer-workerw-attachment.md) |
| 诊断与资源清理 | [DIAGNOSTICS](DIAGNOSTICS.md)、[RESOURCE_CLEANUP](RESOURCE_CLEANUP.md) 对应章节 |
| 产品状态与未来规划 | [产品介绍](../README.md)、[ROADMAP](ROADMAP.md)；功能目录事实源 `src/lib/featureCatalog.ts` |
| 战略规划 | [战略](AGENT_ERA_STRATEGY.md) + [事实核对](AGENT_ERA_STRATEGY_FACTCHECK.md)，不把草案当实现 |

未列出的模块用 `rg --files docs/<目录>` 或 `rg --files docs -g '*关键词*'` 定位，不在本索引复制每篇文档。

## 当前规范、方案与历史

- **当前规范**：维护约束、接口、行为和兼容边界；改实现时更新原归属章节，不追加一串任务日记。
- **方案/规划**：标明 Proposed、待确认、planned 等状态；是否实施要看代码、迁移与真实验证。
- **历史证据**：TESTING、带日期验收报告、旧版本整改记录只证明当时的范围；撤回/更正保留。
- 构建调度器已退役，决策见 [ADR-0007](adr/0007-remove-build-scheduler.md)。旧手册和其中的验收记录可用
  `git show 58d2d1e:docs/BUILD_SCHEDULER.md` 追溯。当前操作见 [DEVELOPMENT §7.8](DEVELOPMENT.md)。
- 当前状态不靠全仓搜索某个旧的「PASS」推断；未确认的偏差记录待确认，不伪造历史。

## 维护与文档影响检查

同一规则只在归属文档展开，其他入口写摘要 + 链接。新增文档仅在已有文档无合适归属时创建；
需求、架构、ADR、API、数据库、开发记录、测试、README、ROADMAP、CHANGELOG、已知问题逐项判断影响，
只更新实际受影响且存在的载体，不为了清单齐全创建空目录/空文档。本仓库决策目录为 `docs/adr/`。
