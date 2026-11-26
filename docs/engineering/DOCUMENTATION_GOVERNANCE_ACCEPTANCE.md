# Task Dock 文档体系治理验收报告

> 文档状态：Proposed（最终验收记录，待用户确认治理规范正式生效）
> 文档类型：Acceptance Report
> 责任模块：Architecture Governance
> 维护角色：Architecture Governance Maintainer
> 最后更新：2026-11-26
> 最后源码核对：2026-11-26（仅核对本报告列出的路径、版本与配置）
> 核对基准：`main@e06183d`（开工 HEAD）；整改提交 `6ca0d2b`
> 适用范围：Shared
> 事实依据：`DOC-GOV-2026-001`、仓库根 `AGENTS.md`、[文档治理规范](DOCUMENTATION_GOVERNANCE.md)、`docs-check` 实际输出、`npm run test:scripts` 实际输出
> 替代关系：无

## 1. 结论摘要

**最终结论：`CONDITIONAL_PASS`。**

本轮已完成文档治理的 P0 结构性问题：五维状态模型、治理规范与模板、全局索引、ADR 索引同步、四类专业工作空间入口、数据库与质量门禁事实修订，以及零依赖只读 `docs-check`。文档层的当前断链为 0，失效 npm 命令为 0，`docs-check` 自测 10/10 通过，严格模式退出码为 0。

不宣告 `PASS` 的原因：

1. `DOCUMENTATION_GOVERNANCE.md` 与模板库仍为 `Proposed`；按规范必须由用户确认后才能转为 `Active`，本轮未自行生效。
2. 全仓 `npm run test:scripts` 为 93/94 通过、1 项失败；失败点是既有架构守卫对已跟踪平行树的断言，与本次文档改动无关，但仍需单独处理，不能写成全绿。
3. 34 条历史归档链接仍是 warning（`docs/V05_ROUND2_ACCEPTANCE.md` 的 Archived 记录），不是当前文档断链；若要求 warning 清零，需另行处理历史报告。
4. 根 `README.md` 的 `v33`、`43 张` 等历史数字仍在架构守卫已知例外中；根入口维护任务不在本轮授权范围。
5. 数据库工作区中的 v102 迁移与 172 条备份规则尚未提交，属于其他任务的在途修改；本报告只将其标为未提交事实，未作为已集成基线。

## 2. 执行边界与 Git 基线

| 项目 | 事实 |
|---|---|
| 仓库 | `D:\Develop\task_dock` |
| 分支 | `main` |
| 开工 HEAD | `e06183d` |
| 整改提交 | `6ca0d2b`（`docs(governance): 统一文档状态体系并新增 docs-check（DOC-GOV-2026-001）`） |
| 整改提交规模 | 28 files changed，1209 insertions，195 deletions |
| 是否 push / tag / 改分支 | 否 |
| 是否修改业务源码 | 否 |
| 是否修改数据库迁移源码 | 否 |
| 是否修改根 `AGENTS.md` | 否 |

开工快照保存在 `tmp/acceptance/docs-governance-2026-001/`，包括 `git-status-start.txt`、`git-diff-stat-start.txt`、`git-diff-start.txt`、`git-diff-start-full.patch`、`untracked-start.txt`。当时工作区有 18 个已修改文件和 10 个未跟踪条目；该快照只代表开工时点，后续并行任务继续改变工作区，不能当作当前完整状态。

整改提交只包含本任务授权的 `docs/**/*.md`、`scripts/docs-check.mjs`、`scripts/docs-check.test.mjs` 和 `package.json` 最小改动。未提交的其他源码、文件工作区文档、游戏源码、截图与临时产物均未进入提交。

## 3. 实际修改文件

### 3.1 治理规范与模板（5）

- `docs/engineering/DOCUMENTATION_GOVERNANCE.md`
- `docs/templates/README.md`
- `docs/templates/ENGINEERING_TASK_TEMPLATE.md`
- `docs/templates/FEATURE_DOSSIER_TEMPLATE.md`
- `docs/templates/WORKSPACE_DOMAIN_TEMPLATE.md`

### 3.2 全局索引与 ADR（6）

- `docs/README.md`
- `docs/ai-capability-center/README.md`（新增）
- `docs/ui-themes/README.md`（新增）
- `docs/personal-hub/adr/README.md`（新增）
- `docs/adr/README.md`
- `docs/adr/0011-project-plan-dual-aggregate.md`

### 3.3 专业工作空间（5）

- `docs/game-workspace/README.md`
- `docs/comic-workspace/00-总览与索引.md`
- `docs/comic-workspace/09-开发路线与Agent执行提示词.md`
- `docs/immersive-workspace/00-总览与索引.md`
- `docs/workspaces/development/README.md`

### 3.4 架构、数据库与质量门禁（5）

- `docs/ARCHITECTURE.md`
- `docs/architecture/DATABASE_ARCHITECTURE.md`
- `docs/architecture/TaskDock-Global-Project-Data-Scope-Architecture.md`
- `docs/engineering/QUALITY_GATES.md`
- `docs/TESTING.md`

### 3.5 链接与历史元数据修正（4）

- `docs/ACCEPTANCE_ROUTING.md`
- `docs/V05_ROUND2_ACCEPTANCE.md`
- `docs/clipboard/security-governance/README.md`
- `docs/quick-capture/README.md`

### 3.6 工具与命令（3）

- `scripts/docs-check.mjs`（新增）
- `scripts/docs-check.test.mjs`（新增）
- `package.json`（新增 `docs:check`、`docs:check:strict`，并把测试加入 `test:scripts`）

### 3.7 未修改但登记问题的文件

- `docs/adr/0013-immersive-workspace-p0.md`、`docs/adr/0014-game-content-object-registry.md`：只核对正文并同步索引，未改决策正文。
- `docs/game-workspace/00-总览与文档索引.md`、`02-当前实现审计.md`、`04-领域模型与数据字典.md`、`09-分阶段实施路线图.md`：属于既有未提交/所有者保护范围，未修改。
- `docs/novel-workspace/00-总览与文档治理.md`、`14-路线图与架构决策记录.md`、`16-v1.1目标体系合并基线与执行记录.md`、`ADR-NOVEL-007-大纲节点模型与章节弱引用.md`：未由本任务写入；`16` 与 `ADR-NOVEL-007` 在提交后又被其他任务改为未提交状态，仍未触碰。
- `docs/acceptance/files-workspace.md`、`docs/architecture/files-workspace.md`、`docs/features/files-workspace.md`、`docs/testing/files-workspace.md`：文件工作区 R14 的并行修改，完全未触碰。
- `src-tauri/src/db/mod.rs`、`src-tauri/src/commands/backup.rs`、`src-tauri/src/commands/novel_story_planning.rs`、`apps/mobile/`、`src/`：业务源码未修改；只读核对后写入文档。
- 根 `README.md`：未修改；其过期数字见 §7。

## 4. 分阶段结果

### 4.1 Phase 0：工作区保护与任务登记

- 重新执行了分支、HEAD、`git status`、`git diff --stat`、完整 `git diff`，未沿用历史报告中的 commit。
- 识别出 4 份确实未提交的文件工作区文档；游戏、小说、ADR 等任务书列为“未提交”的部分文档，开工时实际已在 `922489e`、`493c8de`、`c0bd9d2` 等提交中，属于任务书基线与当前仓库的偏差。
- 本任务写入清单限定为 28 个授权文件；未提交的其他源码和文档不进入暂存区。

### 4.2 Phase 1：统一治理规范与模板

- `DOCUMENTATION_GOVERNANCE.md` 由三维状态改为五个相互独立维度：文档生命周期、ADR 决策状态、实现状态、验证证据、验收结论。
- 明确：A/B/C/E 互斥单值，D 可叠加；`implemented` 不推出 `PASS`；`verified` 不推出 `test_executed` 或 `release_verified`；子 Agent 自报不算验收结论。
- 增加状态转换条件、长期文档元数据、唯一事实源、更新触发器、跨 Agent 写入所有权、历史提示词与当前任务分离。
- 增加评审记录与迁移对照，明确规范保持 `Proposed`，未获用户确认不得改 `Active`。
- 三个模板统一 10 个核心元数据字段；模板库删除“建议加入 docs/README”的过期待办，改为陈述已登记入口；模板不得自行新增状态值。
- 模板 README 的统一示例中，原先 `NOT_RUN` 被误用作维度 D 状态；已改为维度 C 按冻结值填写、D 只登记实际证据、E 未开展写 `NOT_ASSESSED`。
- `WORKSPACE_DOMAIN_TEMPLATE.md` 的业务状态机不再复用 `Draft → Active → Archived` 等文档生命周期词，避免两套语义混用。

### 4.3 Phase 2：`docs-check`

工具实现为 Node.js 内置模块，零第三方依赖、只读，支持：

- `docs/**/*.md` 本地相对链接、目录入口、中文路径、URL 编码路径、图片链接；
- 忽略 HTTP(S)、`mailto:`、`tel:`、`data:`、`javascript:`、`file://` 和协议相对外链；
- 跳过 Markdown 代码围栏和行内代码中的伪链接；
- 从原文提取 `npm run <script>`，与根 `package.json` 和 `apps/mobile/package.json` 的 scripts 并集比对；
- `--json`、`--strict`、`--root`、`--docs`；
- 普通模式报告错误但退出 0；严格模式有当前错误退出 1，内部异常退出 2；
- 首 20 行含 `> 文档状态：Archived` 的历史文档，失效链接作为 `historicalBrokenLinks` warning，不阻断当前门禁；
- 不检查标题锚点、源码符号、数据库迁移事实推断，不自动修复或格式化文档。

`package.json` 只增加两个文档检查命令，并把 `scripts/docs-check.test.mjs` 加入既有 `test:scripts`；未新增依赖，未改动其他构建命令。

### 4.4 Phase 3：全局索引与 ADR

- `docs/README.md` 新增开发效率中枢、协作与可视化中心、知识与 AI 能力中心三个长期入口；新增数据库架构与质量门禁入口；UI 主题改为目录索引入口。
- 新建 `docs/ai-capability-center/README.md`、`docs/ui-themes/README.md`、`docs/personal-hub/adr/README.md`，只登记有长期维护价值的入口，不复制子目录全部清单。
- `docs/adr/README.md` 明确全局 ADR（`docs/adr/`）与 Personal Hub ADR（`docs/personal-hub/adr/`）是两套独立命名空间，禁止按编号跨目录混用。
- ADR-0013 索引摘要同步正文：P0、P1、工作空间范围搜索基础版、P2-2、P2-3 已实施，P2-4 Release 未进入。
- ADR-0014 索引保持正文的 `Accepted` 与 v101/M0 事实；未改动决策正文。
- ADR-A01–A12 保持 `Proposed`；索引维护规则明确“正文是决策状态唯一事实源”。
- `docs/adr/0011-project-plan-dual-aggregate.md` 的 ADR-0010 链接从不存在文件名 `0010-unified-project-context.md` 修正为实际存在的 `0010-unified-project-context-and-lifecycle-workbench.md`。这一处与任务书“ADR-0011 链接不得修改”的字面要求存在偏差，但若不修正，`docs-check` 会留下当前断链；最终以真实文件为准，记录在此供用户决定是否回退该行。
- `docs/clipboard/security-governance/README.md` 的 ADR-0012 相对路径、`docs/quick-capture/README.md` 的不可提交 `tmp` 链接、`docs/TESTING.md` 的历史 `tmp` 链接与 `TaskEditorView.test.tsx` 路径均已修正或改为代码文本。

### 4.5 Phase 4：专业工作空间

- `docs/game-workspace/README.md` 改为简短介绍、阅读顺序和跳转；`00-总览与文档索引.md` 是唯一正式入口，README 不再复制文件清单和状态表；13–19 的 M0 已落地范围与目标能力仍以 00 和 ADR-0014 为准。
- `docs/comic-workspace/09-开发路线与Agent执行提示词.md` 把 UI-R2 范围、完成记录和旧提示词标为 Historical；旧提示词保留全文并标 `Do Not Re-run`，不再把“禁止对象级导航”当作当前约束；P2-2 的实现记录保留；新增长期 Agent 执行规范，要求新任务使用工程任务模板并单独生成任务分配单。
- `docs/comic-workspace/00-总览与索引.md` 补充说明：`implemented` 是实现状态，`test_covered`/`test_executed`/`runtime_verified` 是可叠加证据；`runtime_verified（R2）` 只绑定 UI-R2 轮次，不等于整个漫剧 PASS。
- `docs/immersive-workspace/00-总览与索引.md` 将 `12-开发Agent执行提示词.md` 由“现行 R2 提示词”更正为 P0 历史任务书（EXPIRED / Do Not Re-run）。
- `docs/workspaces/development/README.md` 的状态由 `Current` 改为 `Active（D1 第三轮范围）`，注明核对基准 `main@aee6171`，并声明当前 HEAD 已因并行任务推进、未重新验收；`IMPLEMENTATION_PROMPT.md` 原有 Historical / Do Not Re-run 标记保留。
- 小说 `00/14/16` 与 `ADR-NOVEL-007` 未由本任务修改；`00` 保持唯一入口和目标/当前实现分离；`16` 与 `ADR-NOVEL-007` 在本任务提交后被其他任务改为未提交状态，仍需其所有者完成复核。

### 4.6 Phase 5：架构事实基线

- `docs/architecture/DATABASE_ARCHITECTURE.md` 区分已提交基线和工作区未提交事实：`main@e06183d` HEAD 最新迁移为 **v101**（游戏内容对象），工作区未提交修改追加 **v102**（小说故事企划，`novel_story_planning::MIGRATION_102`）；HEAD `BACKUP_TABLES` 为 **168 条规则**，工作区未提交版本为 **172 条**（新增 4 条小说故事企划表规则）。v102/172 未提交、未集成，不能当作已发布事实。
- 同一文档补充移动端 `apps/mobile/src/db/schema.ts` 的 v1–v12、`database.ts` 的连续性/拒绝降级/同事务 `user_version` 语义，以及桌面与移动端迁移边界。
- 同一文档补充项目删除级联：`project_hub::service::delete_project_tx` 删除计划容器、清理知识链接幽灵引用、知识库通过 `SET NULL` 保留为未归属、`capability_contexts` 转 orphaned、删除项目域与活动项目；任务、知识库、Skill、MCP、共享能力与外部文件不删除。
- `docs/ARCHITECTURE.md` 的工作空间入口从 `src/workspace/main.tsx` 修正为实际存在的 `src/workspace/workspaceEntry.tsx`，并注明 `workspace.html` 注释仍写旧文件名，源码注释清理另立任务；数据模型段增加专业工作空间表的指针，避免与数据库专题重复定义。
- `docs/engineering/QUALITY_GATES.md` 纠正“架构守卫等于文档质量检查”的夸大描述：`architecture-guard.mjs` 的 `DOC-001` 只读根 `README.md` 的 `v33` 和 `43 张` 两个历史数字，scope 仅 `README.md`，有已知漂移例外，默认 report、退出码 0；新增 `docs-check` 的真实能力与边界。
- `docs/ACCEPTANCE_ROUTING.md` 保留用户可读的“通过 / 部分通过 / 不通过 / 证据不足”四态展示，同时明确 `PASS / CONDITIONAL_PASS / FAIL / BLOCKED / NOT_ASSESSED` 五维标签的映射：`BLOCKED` 与 `NOT_ASSESSED` 都归入“证据不足”，但必须分别写明，不能互相替代。根 `AGENTS.md` 的四态口径未改，原因是根文件不在本轮授权范围。

## 5. 验证证据

| 检查 | 命令（工作目录 `D:\Develop\task_dock`） | 结果 | 退出码 |
|---|---|---|---|
| 普通文档检查（整改提交时） | `npm run docs:check` | 383 Markdown、1001 本地链接、断链 0、历史 warning 34、npm 命令 590、非法命令 0、错误 0、警告 34、`Result: OK` | 0 |
| 严格文档检查（整改提交时） | `npm run docs:check:strict` | 383 Markdown、1001 链接、断链 0、历史 warning 34、npm 命令 590、非法 0、错误 0，`Result: OK` | 0 |
| 普通文档检查（报告加入后） | `npm run docs:check` | 384 Markdown、1008 本地链接、断链 0、历史 warning 34、npm 命令 599、非法 0、错误 0、警告 34、`Result: OK` | 0 |
| 严格文档检查（报告加入后） | `npm run docs:check:strict` | 384 Markdown、1008 链接、断链 0、历史 warning 34、npm 命令 599、非法 0、错误 0，`Result: OK` | 0 |
| JSON 输出 | `node scripts/docs-check.mjs --json` | `broken=0 historical=34 invalid=0 errors=0 warnings=34 ok=true` | 0 |
| docs-check 自测 | `node --test scripts/docs-check.test.mjs` | 10 tests，10 pass，0 fail | 0 |
| 全仓脚本测试 | `npm run test:scripts` | 94 tests，93 pass，1 fail；失败项为 `重复源码检测识别未跟踪平行树`（既有 `src-tauri/components` 跟踪树断言，与 docs-check 无关） | 1 |
| 暂存区空白检查 | `git diff --cached --check` | 无错误 | 0 |
| 整改提交 | `git commit` | `6ca0d2b`，28 files changed | 0 |

`docs-check` 的 34 条 warning 全部位于 `docs/V05_ROUND2_ACCEPTANCE.md` 的 Archived 历史记录；这些是仓库根相对源码路径的历史引用，未批量改写，以免篡改历史证据。它们不是当前文档的生效断链，但也不能被描述为“全部链接通过”。

## 6. 未完成、未核实与需用户决策

### 6.1 未完成/未核实

1. `DOCUMENTATION_GOVERNANCE.md` 与 `docs/templates/README.md` 仍为 `Proposed`；未获用户确认，不能转 `Active`。
2. `npm run test:scripts` 的 1 项失败未修复。失败在既有架构守卫测试，不在本任务授权范围；需要单独任务决定是修正测试夹具、清理平行树，还是更新断言。
3. 34 条历史归档 warning 未清零；若严格要求 warning 也为 0，需要单独处理 `docs/V05_ROUND2_ACCEPTANCE.md`。
4. 根 `README.md` 的 `v33`、`43 张` 历史数字与当前源码不一致；根入口维护不在本轮授权范围，架构守卫已知例外仍在。
5. 数据库工作区的 v102 迁移、172 条备份规则和小说故事企划源码尚未提交；本报告只记录为工作区未提交事实，不确认最终版本号、表结构或备份基线。
6. Rust 迁移回放、备份/恢复、项目删除级联和移动端测试未执行；数据库文档只登记 `test_covered`，未写成 `test_executed` 或 `PASS`。
7. 384 个 Markdown 文件的全文事实未逐篇重新核对；`docs-check` 只覆盖相对链接和 npm 命令，不解析 TypeScript/Rust 符号、数据库迁移事实或标题锚点。
8. `docs/comic-workspace/02-当前实现审计.md` 仍写“对象级导航未做真机取证”，而 `08-测试与验收规范.md` 与 `09` 记录 P2-2 已完成真机验证；`02` 属于既有所有者保护文件，本轮未修改，需漫剧文档所有者核对。
9. `docs/game-workspace/00/02/04/09`、`docs/adr/0014`、`docs/novel 14/16`、`ADR-NOVEL-007` 与 4 份 `files-workspace` 文档未由本任务修改；其中 `novel 16` 与 `ADR-NOVEL-007` 在本任务提交后又被其他任务改为未提交状态。
10. 未建立任务书计划中的独立 B/C/D/E 子 Agent；主 Agent 亲自完成了工具、索引、工作空间和架构核对，A 子 Agent 只负责治理规范与模板。该执行方式与任务书的 A–E 拆分计划存在偏差，但文件所有权和最终复核仍由主 Agent 承担。

### 6.2 需要用户决策

1. 是否确认 `DOCUMENTATION_GOVERNANCE.md` 与模板库正式生效（`Proposed → Active`）。
2. 是否接受 `docs/adr/0011-project-plan-dual-aggregate.md` 的链接修正；任务书原文认为该链接“实际存在、不得修改”，但仓库中目标文件实际不存在，当前修正后 `docs-check` 才为 0 断链。
3. 是否要求 34 条历史归档 warning 清零；清零会改动历史验收记录，需明确“保留历史”与“当前门禁”的取舍。
4. 是否把全仓 `test:scripts` 的既有失败作为独立任务处理后再解除文档开发冻结。
5. 是否接受根 `README.md` 的过期数字继续由根入口维护任务处理，而不是本轮文档治理任务处理。

## 7. P0/P1 准入判定

| 级别 | 条件 | 本轮判定 |
|---|---|---|
| P0 | 文档状态体系存在歧义 | 已在治理规范、模板和五维验收标签中消除；`TaskDock-Global-Project-Data-Scope-Architecture.md` 的组合状态也已拆为单独 `Proposed` |
| P0 | 重大 ADR 与索引冲突 | ADR-0013、ADR-0014 摘要已按正文同步；ADR-0011 链接按真实文件修正；Personal Hub 命名空间已明确 |
| P0 | 核心架构文档与实际源码存在未解释冲突 | 数据库文档已区分 HEAD v101 与工作区未提交 v102；工作空间入口已修正；但未对全部架构文档逐符号重核，仍有未核实范围 |
| P0 | Agent 可能按过期提示词重复开发 | 漫剧 UI-R2、沉浸 12、开发 D1 历史提示词均已标 Historical / Do Not Re-run；新任务须用任务模板 |
| P1 | 核心文档存在失效链接 | 当前文档断链 0；历史归档 warning 34，已按 Archived 豁免并记录 |
| P1 | 核心命令与工程脚本不一致 | 文档 npm 命令 599 条（含本报告），非法 0；`docs:check` 已注册 |
| P1 | 文档检查工具无法稳定运行 | `docs-check` 10/10 自测通过；普通/严格/JSON 三种模式均按预期返回 |
| P1 | 全仓测试通过 | 未满足：`test:scripts` 有 1 项既有架构守卫失败，需独立处理 |

因此当前不具备“全部 P0/P1 清零”的严格条件，结论为 `CONDITIONAL_PASS`，而不是 `PASS`。

## 8. 文档开发冻结解除建议

**当前不建议解除文档开发冻结。** 建议按以下顺序处理：

1. 用户确认治理规范与模板转为 `Active`。
2. 对 `npm run test:scripts` 的既有失败建立独立任务并关闭，或在用户明确接受该失败与本轮文档治理无关后登记为已知基线。
3. 用户决定历史归档 warning 与根 `README.md` 数字的处理归属。
4. 重新执行 `docs:check:strict`、`docs-check` 自测和受影响的全仓测试，并把结果追加到本报告或新报告。
5. 完成上述条件后，再由主 Agent 独立复核并宣布解除冻结；本报告不代替用户确认。

## 9. 相关文档

- [文档治理规范](DOCUMENTATION_GOVERNANCE.md)
- [全局文档索引](../README.md)
- [ADR 索引](../adr/README.md)
- [数据库架构](../architecture/DATABASE_ARCHITECTURE.md)
- [质量门禁](QUALITY_GATES.md)
- [验收方法论与通道路由](../ACCEPTANCE_ROUTING.md)
