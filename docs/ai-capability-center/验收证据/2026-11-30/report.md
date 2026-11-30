# 2026-11-30 能力中心验收证据报告

> 文档状态：Active（子任务证据汇总，不等于能力中心整体验收通过）\
> 汇总时间：2026-11-30（Asia/Shanghai）\
> 汇总范围：任务开始时已有的四份子任务日志，以及执行中新增的 E1 后端日志\
> 核对基准：`main@8a725dd`（任务单基线 `b9c878d` 后前进）；v118 仍是工作区未提交修改

## 1. 本报告的性质

本报告只汇总 `验收证据/2026-11-30/logs/` 下已经落盘的子任务日志，并核对 README 指向的 09 台账。它不是对能力中心五个工作台的整体 PASS 判决，也不把历史日志改写成“本轮全通过”。

- 日志中的命令、退出码、通过/失败数是子任务执行时点的快照。
- 本报告没有重新运行这些 Vitest 或 Cargo 用例；`docs-check` 的专项测试与门禁结果是另一项本轮任务，单独记录。
- 本报告没有截图：`验收证据/2026-11-30/screenshots/` 不存在；任何“已提供截图”的表述都不成立。
- v118 迁移与能力中心源码/文档仍在工作区，不能写成已提交、已集成或已发布。

## 2. 日志与真实结果

| 落盘时间 | 日志 | 命令 | 退出码 | 结果快照 | 保留的问题 |
|---|---|---|---|---|---|
| 19:45 | [`D2-mcp-ui.md`](logs/D2-mcp-ui.md) | `npx vitest run src/components/capability` | 0 | 6 files / 49 tests passed；MCP 单套件 11/11；`tsc --noEmit` 全量 2 | MCP UI 仅 jsdom；后端/真实 Server 未验 |
| 19:48 | [`D1-knowledge-ui.md`](logs/D1-knowledge-ui.md) | 同全量命令 | 0 | 6 files / 49 tests passed；Knowledge 单套件 10/10；`tsc` 全量 2 | 仅 jsdom；后端导入/索引/真实文件系统未验 |
| 20:20 | [`C-skill-ui.md`](logs/C-skill-ui.md) | 同全量命令 / Skill 单套件 | 1 / 0 | **全量 13 failed / 36 passed**；Skills 单套件 6/6；`tsc` 全量 2 | 全量失败 13 项；C 归因为 Context/Recipe 并行任务 mock 问题，但不能据此宣称修复 |
| 20:41 | [`E2-context-recipe-ui.md`](logs/E2-context-recipe-ui.md) | 同全量命令 / `tsc --noEmit` | 0 / 0 | 6 files / 43 tests passed；Context 3、Recipe 4（按 E2 自述）；`tsc` 全量 0 | 43 与 D1/D2 的 49 是不同时间点；无截图/原生 |
| 22:25:49 | [`E1-context-recipe-backend.md`](logs/E1-context-recipe-backend.md) | `cargo check --lib`；`cargo test --lib capability::context`；`cargo test --lib capability::recipes` | 0 / **101** / **101** | 非测试 lib 编译通过；两条定向测试**未编译、0 执行**；10 条测试二进制编译错误归属并行任务 | Context/Recipe 后端没有通过证据；`cancelled/indeterminate` 受 schema CHECK 阻断 |

### 2.1 不同时间的数字不能合并

- C 的全量 13 failed 发生在 20:20 之前；D1/D2 的 49/49 分别发生在 19:48、19:45，E2 的 43/43 发生在 20:41。它们不是同一次运行，也不是同一份测试集合。
- D1/D2 的 49/49 不能证明 C 的 13 个失败已经修复；E2 的 43/43 也不能反推全量 49 项全通过。
- 本报告保留“C 全量 exit 1 / 13 failed”作为历史失败记录，不把它降级为警告或忽略项。
- E1 的 exit 101 是**测试二进制编译失败**，不是断言失败，也不是通过；通过数为 0 / 失败数为 0（未运行），不能记为“已测试通过”。

## 3. 四态台账入口

功能级四态、证据路径与未完成项见 [`09-功能实现矩阵（四态台账）.md`](../../TaskDock_AI能力中心工程文档体系/09-功能实现矩阵（四态台账）.md)。README 的两条入口已指向：

- `../../TaskDock_AI能力中心工程文档体系/09-功能实现矩阵（四态台账）.md`
- `report.md`（本文件）

README 原先把本目录描述为“命令日志、截图与逐项验收结论”，与实际没有截图不符，已改为“命令日志与逐项验收结论；当前无截图，后端/原生化未验证”。

## 4. 逐项结论（只覆盖有证据的范围）

| 模块 | 已实现 | 已测试 | 已验证 | 当前结论 |
|---|---|---|---|---|
| Knowledge UI | 是 | 是（10 个 Knowledge 用例） | 是（D1 10/10，jsdom） | UI 行为有条件通过；后端/原生未验 |
| Skill UI | 是 | 是（6 个 Skills 用例） | 是（C 单套件 6/6，jsdom） | UI 单套件通过；C 全量 13 failed 未消失，不能整体通过 |
| MCP UI | 是 | 是（11 个 MCP 用例） | 是（D2 11/11，jsdom） | UI 行为有条件通过；后端/真实 Server 未验 |
| Context UI | 是 | 是（E2 Context 用例） | 是（E2 全量 43/43，jsdom） | UI 行为有条件通过；后端测试未执行 |
| Recipe UI | 是 | 是（E2 Recipe 用例） | 是（E2 全量 43/43，jsdom） | UI 行为有条件通过；取消/未知状态后端未验 |
| Context/Recipe 后端 | 是 | 测试代码存在 | **否**（E1 exit 101，0 执行） | 不能判为已测试通过；必须重跑 |
| 安全 P0-01～P0-07 | 是（源码/测试代码） | 是（测试代码存在） | **否**（无后端执行日志） | 不能判为 P0 全部通过；需真实执行证据 |
| 五 Tab 原生/截图/响应式/主题 | 部分实现 | 否（无专项） | **否**（无截图/原生记录） | 未验收 |
| 跨模块集成 | 部分实现 | 否 | **否** | 未验收 |

## 5. 关键阻塞与未完成项

1. **E1 后端测试编译阻断**：10 条错误分布在 `adapters.rs`、`mcp_auth.rs`、`skill_files.rs`、`skill_scan.rs` 及 `agent_access` 并行任务文件；E1 的 Context/Recipe 用例未执行。
2. **Recipe 状态约束**：`capability_recipe_runs.status` 的 CHECK 仍只允许 `running/succeeded/failed`；`cancelled` 与 `indeterminate` 无法落库，取消/结果未知路径不能宣称已验证。
3. **无截图**：五个 Tab 的宽屏/窄窗、深浅主题、文件树、MCP 调试器、Context 预览、Recipe 运行记录均无截图或原生运行证据。
4. **无真实 Tauri/文件系统/MCP 子进程验收**：前端日志均为 jsdom + mock；后端日志只有 `cargo check`，没有真实链路。
5. **v118 未提交**：能力中心迁移和本次文档仍是工作区修改，不属于已提交基线；不能写成已集成或已发布。
6. **UI 缺口**：Skill 项目多选未落地、键盘路径无独立测试；MCP Resources/Prompts 读取未实现；Knowledge 分块明细/增量进度/会话文件选择器未实现；Context 排序未实现；Recipe 切换草稿保护未实现。

## 6. 本轮文档门禁（独立执行，不混入子任务日志）

以下结果是本轮文档治理任务单独执行的，不是对上面五份子任务日志的复跑，也不改变它们的失败/阻断结论。

| 检查 | 命令 | 结果 |
|---|---|---|
| 严格文档检查 | `node scripts/docs-check.mjs --strict` / `npm run docs:check:strict` | 退出码 0；Markdown 527、本地链接 1508、**坏链 0**、历史坏链 34、npm 824/824、pending 0、**errors 0**、warnings 63 |
| 治理子项 | 同上 | 核心入口 10/10、元数据 4/4、ADR 25/26 matched + **1 个已登记历史例外**（0001）、数据库 HEAD v117/115 + worktree v118/116、mobile v12、backup 210 |
| docs-check 专项测试 | `node --test scripts/docs-check.test.mjs` | 36/36 通过（退出码 0） |
| 全仓脚本测试 | `npm run test:scripts` | 175/175 通过（退出码 0，`duration_ms 602695.3915`）；日志 `tmp-test-scripts-final.log` |
| 空白检查 | `git diff --check` | **全仓退出码 2**：5 个并发 Agent 文档存在 EOF 空行（`docs/acceptance/files-workspace.md`、`docs/files-workspace/experience-remediation/02`、`03`、`04`、`docs/testing/files-workspace.md`）；本任务目标文件 scoped 退出码 **0**，两个未跟踪文档无行尾空白。该全局失败未被降级，也未修改他人文件 |

63 条 warning 均保留原有原因（历史归档链接/命令、非执行性命令引用等），没有通过删除规则或降级错误来换取 strict 通过。ADR 的 0001 例外单独计数，不混入 matched。

## 7. 验收判定

- **能力中心功能整体：CONDITIONAL PASS，未达到 DoD 的 PASS。** 依据：E1 后端测试未执行；P0 安全没有真实执行证据；Recipe 状态约束未闭环；无截图/原生/跨模块集成。
- **文档入口与四态台账：本轮已补齐。** 09 与 report 实际存在，README 两条链接可解析；README 描述不再声称有截图。
- **不得宣布**：五个 Tab 全部通过、P0 全部通过、v118 已集成、能力中心已发布。

### 7.1 文档治理任务判定

- **本任务范围：PASS。** 依据：strict 退出 0、坏链 0、数据库 HEAD/工作区双读正确、ADR 无未登记状态且 0001 例外单独计数、专项 36/36、全仓脚本 175/175、本任务文件 `git diff --check` 为 0、未覆盖其他 Agent 修改。
- **外部残留：** 全仓 `git diff --check` 退出 2，原因是 5 个并发 Agent 文档的 EOF 空行；本任务未修改这些文件。若把“全仓空白零”作为硬验收条件，则整体只能记 CONDITIONAL PASS；本报告不把它改写成通过。
- 该外部残留不影响文档链接、strict 门禁、数据库事实、ADR 状态和本任务专项测试结论，但必须作为未关闭项保留。

> 本报告不隐藏失败，不用不同时间的测试拼成“全通过”。下一轮必须重跑 E1 的定向测试、补齐后端执行日志，并在真实 Tauri/文件系统中验收后再评估整体 PASS。


## 8. 第三轮执行记录：检查器缺陷修复与最终验收（追加，不覆盖前文）

### 8.1 现场与 Git 前置检查

- 执行窗口：2026-11-30 23:10–23:33（UTC+8）。
- 第三轮开始时 HEAD：`8a725dd`；执行过程中其他 Agent 继续提交，最终复核 HEAD：`8559ddc`。本任务未提交 Git。
- 开始时本任务工作树：`M scripts/docs-check.mjs`、`M scripts/docs-check.test.mjs`、`M docs/architecture/DATABASE_ARCHITECTURE.md`、`M docs/engineering/DOCUMENTATION_GOVERNANCE.md`、`M docs/ai-capability-center/README.md`；未跟踪 `09-功能实现矩阵（四态台账）.md` 与 `2026-11-30/report.md`。`git diff --cached` 为空，无 `UU/AA/DD/AU/UA/DU/UD` 冲突条目。
- 未执行 `reset`、`clean`、`restore`、`stash`；未修改任何 Rust 迁移或业务源码；未提交 Git。执行期间其他并行 Agent 对工作区有大量未提交改动，本报告只声明本任务文件的改动，不对其他 Agent 的文件作归属或清理。

### 8.2 P1：ADR 状态列解析

修改 `scripts/docs-check.mjs` 的 `checkAdrIndex()`：

- 先解析 Markdown 表头及分隔行，按表头定位真实的「状态」/`Status` 列索引；表头不含该列时 `indexStatus = null`。
- 状态只从该列单元格读取，不再扫描标题、路径、描述等其他单元格，也不从这些单元格推断。
- `0001` 历史例外仍只在同时满足“编号 0001、正文无状态、索引无状态列或状态为空、索引明确标注‘正文未标注决策状态’”时成立；`exceptions` 单独计数，不进入 `matched`。普通 ADR 不继承该例外。
- 未改变正文状态识别规则 `extractAdrStatus()`。

新增/保留测试覆盖：

| 用例 | 断言 | 结果 |
|---|---|---|
| A 标题含 Accepted、状态列为空、正文 Accepted | 失败，`adr_index_status_missing` | 通过 |
| B 标题含 Proposed、状态列 Accepted、正文 Accepted | 通过，只读状态列 | 通过 |
| C 标题含 Rejected、状态列 Accepted、正文 Proposed | 报告正文与状态列不一致 | 通过 |
| D 0001 历史例外 | 通过，`exceptions=1`，`matched` 不含该例外 | 通过 |
| E 普通 ADR 无状态列 | 失败，普通 ADR 不继承例外 | 通过 |

实际仓库 ADR 索引核对：`ADR index: 25/26 status matched, 1 registered exception(s) (rows 26)`。该 1 个例外即 0001。

### 8.3 P1：桌面数据库迁移版本唯一性

修改 `scripts/docs-check.mjs`：

- `readDesktopMigrationFacts()` 在已有 `entries`、`unique`、`latest`、`missing`、`orderViolations` 基础上增加 `duplicateVersions`，重复版本取去重后升序列表。
- `checkDatabaseFacts()` 分别对 HEAD 与工作区检查 `entries === unique`：
  - HEAD 重复：错误字段 `桌面迁移 HEAD 版本唯一性`，`source=HEAD`；
  - 工作区重复：错误字段 `桌面迁移工作区版本唯一性`，`source=worktree`；
  - 两类错误分别报告，不合并为一项。
- 保留已有缺口、顺序、最新版本、登记条目、移动端序列、备份数量/名称集合与 no-git 降级检查；未修改 v87、v110 历史缺口记录；未修改 Rust 迁移源码。

新增测试覆盖：

| 用例 | 断言 | 结果 |
|---|---|---|
| A 正常序列 v1/v2/v3 | 通过 | 通过 |
| B 重复序列 v1/v1/v2 | 严格检查失败，指向工作区唯一性 | 通过 |
| C 重复序列 v1/v2/v2/v3 | 严格检查失败，指向工作区唯一性 | 通过 |
| D HEAD 正常、工作区重复 | 失败，且仅指向工作区 | 通过 |
| E HEAD 重复、工作区正常 | 失败，且仅指向 HEAD | 通过 |
| F 原有 v117/v118 在途测试 | 继续通过 | 通过 |

其他核验：备份规则 HEAD/工作区均为 210 条且名称集合一致；移动端 HEAD/工作区均为 v12/12 条且连续；无 Git 降级路径有 warning 用例；`db/migrations.rs` 与 `commands/backup/schema.rs` 的拆分识别用例继续通过。

> 并发事实：复核时其他 Agent 的工作区已从 v118/116 前进到 **v119/117**（新增 Recipe 运行状态迁移），因此同步更新了 `docs/architecture/DATABASE_ARCHITECTURE.md` 的“工作区在途”两行与叙述，仅登记源码现状；未修改迁移源码，v87/v110 缺口仍保留。严格检查随后显示 `worktree v119 (117 entries)` 且无数据库事实错误。

### 8.4 第三轮命令与真实结果

| # | 完整命令 | 执行时间（UTC+8） | 退出码 | 通过/失败 | 日志路径 |
|---|---|---|---|---|---|
| 1 | `node --test scripts/docs-check.test.mjs` | 2026-11-30 23:22:46–23:22:56 | 0 | 40/40，0 失败 | `docs/ai-capability-center/验收证据/2026-11-30/logs/R3-docs-check-tests.log` |
| 2 | `npm run docs:check:strict` | 2026-11-30 23:24:28–23:24:30 | 1 | Errors 1；外部坏链 1；Warnings 63 | `docs/ai-capability-center/验收证据/2026-11-30/logs/R3-docs-strict.log` |
| 3 | `npm run test:scripts` | 2026-11-30 23:24:41–23:32:25 | 0 | 179/179，0 失败（`duration_ms 463591.4989`） | `docs/ai-capability-center/验收证据/2026-11-30/logs/R3-test-scripts.log` |
| 4 | `git diff --check` | 2026-11-30 23:24:58–23:24:59 | 2 | 8 个外部文件 EOF 空行，见 8.5 | `docs/ai-capability-center/验收证据/2026-11-30/logs/R3-git-diff-check-global.log` |
| 5 | `git diff --check -- scripts/docs-check.mjs scripts/docs-check.test.mjs docs/architecture/DATABASE_ARCHITECTURE.md docs/engineering/DOCUMENTATION_GOVERNANCE.md docs/ai-capability-center/README.md` | 2026-11-30 23:25:06 | 0 | 0 个空白错误 | `docs/ai-capability-center/验收证据/2026-11-30/logs/R3-git-diff-check-scoped.log` |

第三轮 strict 详细统计：Markdown 529、本地链接 1517（锚点未校验 112）、坏链 1、历史坏链 34、npm 命令 831（verified 831）、pending 0、Errors 1、Warnings 63；治理项：Core entries 10/10、Metadata docs 4/4、ADR 25/26 + 1 例外（26 行）、Database facts HEAD v117（115 条，缺口 87/110）、worktree v119（117 条）、mobile v12、backup 210、Prompt authorization 10/10。

第三轮专项测试 40 个，全仓脚本测试 179 个；上一轮报告中的 36/175 保留为历史结果，不替代本轮计数。

### 8.5 外部未修复项与责任归属

以下文件在第三轮执行时仍为其他 Agent 未提交或未收敛的现场，**本任务未修改**：

| 责任文件 | 位置 | 责任归属（现场证据） |
|---|---|---|
| `docs/acceptance/files-workspace.md` | `1500` EOF 空行 | 文件工作区 Agent；最近提交 `b9c878d`（swy，2026-11-30） |
| `docs/files-workspace/experience-remediation/02-UI与交互整改规范.md` | `346` EOF 空行 | 文件工作区 Agent；最近提交 `a456948`（swy，2026-11-30） |
| `docs/files-workspace/experience-remediation/03-分阶段实施计划与接口边界.md` | `257` EOF 空行 | 文件工作区 Agent；最近提交 `2f0edfb`（swy，2026-11-30） |
| `docs/files-workspace/experience-remediation/04-测试与验收矩阵.md` | `270` EOF 空行 | 文件工作区 Agent；最近提交 `b9c878d`（swy，2026-11-30） |
| `docs/testing/files-workspace.md` | `1511` EOF 空行 | 文件工作区 Agent；最近提交 `b9c878d`（swy，2026-11-30） |
| `docs/component-library/README.md` | `115` EOF 空行；`12:24` 链接 `13-V3.1纠偏与验收报告.md` 目标未创建 | 组件库 Agent；最近提交 `8a725dd`（swy，2026-11-30），当前工作区仍被修改 |
| `src/components/Toast.tsx` | `109` EOF 空行 | 工作台/UI Agent；最近历史提交 `b8b17d9`（swy），当前工作区有未提交改动 |
| `src/workbench/WorkbenchThemeMenu.tsx` | `61` EOF 空行 | 工作台/UI Agent；最近历史提交 `65e6d6f`（swy），当前工作区有未提交改动 |

上述 8 个文件使全仓 `git diff --check` 退出 2；`docs/component-library/README.md` 的坏链使 strict 退出 1。两项均不是本任务文件的错误，但也不能由本任务替其他 Agent 修改或删除。

### 8.6 第三轮结论

- **本任务范围（文档治理第三轮）：PASS。** 两个 P1 缺陷已修复，ADR A–E 与桌面迁移 A–F 测试全部通过，备份/移动端/no-git/拆分识别继续通过，专项 40/40、全仓脚本 179/179、本任务文件空白检查 0。
- **全仓整体：CONDITIONAL PASS。** 依据：strict 因组件库外部坏链 exit 1，全仓 `git diff --check` 因 8 个其他 Agent 文件 exit 2；本任务范围无失败，但全仓硬门禁未达到 exit 0。若其他 Agent 补齐 `13-V3.1纠偏与验收报告.md` 并清理 8 个 EOF 空行，才可重新评估全仓 PASS。
- **不得宣布**：全仓 strict 已通过、全仓空白检查已通过、所有其他 Agent 文件已修复。本报告不把外部失败改写为通过，也不使用上一轮日志冒充第三轮结果。

## 9. 能力中心整改第四轮：隔离验证、截图与精确提交（追加，不覆盖前文）

### 9.1 基线

- 本轮 HEAD：`8559ddc`；`git diff --cached` 在开工时为 0，结束后仅暂存本任务文件。
- D 盘曾精确 0 字节。为避免覆盖其他任务，本轮在 `C:\Users\ASUS\AppData\Local\Temp\taskdock_cap_eval` 建 HEAD 源码隔离副本，同步本任务改动后验证；Rust target 在 C 盘临时目录。原工作树 `src-tauri/src/component_library/mod.rs` 仍有其他任务未闭合分隔符，不能作为本轮编译现场。
- **迁移 118/119 注册文件归属**：`src-tauri/src/db/migrations.rs` 是并行 DB 拆分任务的未跟踪文件（同批还有 `bootstrap.rs`、`settings.rs`、`repair.rs` 等）。本任务只在其迁移数组追加 118/119 两条，不能整文件纳入本任务提交；提交后必须由 DB 负责人合并注册。

### 9.2 最终命令与真实结果

| # | 命令 | 时间（UTC+8） | 退出码 | 结果 | 日志/证据 |
|---|---|---|---|---|---|
| 1 | `cargo check --lib`（隔离副本） | 00:25 | 0 | `Finished dev profile ... 1m08s`；59 条既有 warning | [`rust-check-final.log`](logs/rust-check-final.log) |
| 2 | `cargo test --lib capability --no-fail-fast`（隔离副本） | 00:35 | 101 | 测试二进制编译完成（8m33s）；启动即 `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`，**0 用例执行** | [`rust-test-final.log`](logs/rust-test-final.log)、[`rust-test-entrypoint.log`](logs/rust-test-entrypoint.log) |
| 3 | `npx vitest run src/components/capability` | 00:41 | 0 | **6 文件 / 43 用例全部通过**，Duration 43.12s | [`vitest-final.log`](logs/vitest-final.log) |
| 4 | `npx tsc --noEmit` | 00:42 | 2 | 2 个错误均在 `src/components/files/WorkspaceFoldersDialog.tsx`；**能力中心 0 错误** | [`tsc-final-2.log`](logs/tsc-final-2.log) |
| 5 | `vite build`（预览 harness） | 00:45 | 0 | 构建成功；CapabilityCenter chunk 约 135KB | [`vite-build-final.log`](logs/vite-build-final.log) |
| 6 | 通道 B 截图 | 00:10–00:45 | — | 10 张，1584×926 / 1280×800 / 1024×768，暗/亮 | [`01-knowledge-dark-1584x926.jpg`](screenshots/01-knowledge-dark-1584x926.jpg) 等 |
| 7 | `node scripts/docs-check.mjs --strict` | 00:50 | 1 | **4 个错误**全部在 `docs/component-library/README.md`；本任务文档 0 错误 | [`docs-check-final.log`](logs/docs-check-final.log) |

### 9.3 截图清单与通道边界

| 文件 | 工作台 | 主题/尺寸 | 说明 |
|---|---|---|---|
| `01-knowledge-dark-1584x926.jpg` | 知识库 | 暗 / 1584×926 | 三栏、选中文档、索引诊断、更新时间格式化 |
| `02-knowledge-light-1280x800.jpg` | 知识库 | 亮 / 1280×800 | 浅色、工具栏换行 |
| `03-skill-dark-1584x926.jpg` | Skill | 暗 / 1584×926 | Agent/来源、实例列表、详情与文件树 |
| `04-skill-dark-1024x768.jpg` | Skill | 暗 / 1024×768 | 侧栏 + 右侧列表/详情上下分区 |
| `05-mcp-dark-1584x926.jpg` | MCP | 暗 / 1584×926 | Server 总览、Tools、风险提示、请求表单 |
| `06-mcp-light-1280x800.jpg` | MCP | 亮 / 1280×800 | 浅色调试器 |
| `07-context-dark-1584x926.jpg` | 项目上下文 | 暗 / 1584×926 | 任务绑定、预算 4000/4000、来源分类 |
| `08-context-light-1280x800.jpg` | 项目上下文 | 亮 / 1280×800 | 浅色装配预览、空任务绑定 |
| `09-recipe-dark-1584x926.jpg` | 能力配方 | 暗 / 1584×926 | 步骤编辑器、运行检查器、历史 |
| `10-recipe-light-1280x800.jpg` | 能力配方 | 亮 / 1280×800 | 4 步配方、项目作用域 |

**通道 B 边界**：截图使用真实 React 组件 + `window.__TAURI_INTERNALS__.invoke` 夹具，不是原生 Tauri/WebView2。它证明布局、信息架构、选中态、空态与格式化行为；不证明 Rust IPC、数据库、真实文件系统或 MCP 子进程。不得写成“原生验收通过”。

### 9.4 本轮修复与可复现缺陷

1. 知识库三栏被通用 `.cap-section` 的 flex 规则覆盖，退化为纵向堆叠；已在 `knowledge.css` 增加 `.cap-section.knowledge-section` 高优先级 grid 规则，截图 01 验证。
2. Skill 在 ≤1020px 时详情跨列落到视口外且无有效滚动；改为“侧栏固定 + 右侧列表/详情上下分区”，1024 截图 04 验证。
3. 任务级绑定行占满整宽且重复显示“当前绑定”；改为三列紧凑网格，新增“绑定 Profile”标签，截图 07 验证。
4. 配方确认弹窗块级 `<div>` 嵌套 `<p>` 触发 React 警告；改为 `<span>` + `<br />`，43/43 复跑无该警告。
5. `mcp_auth.rs` 两处测试使用未闭合原始字符串 `r#"{"q":"x"}"`，编译器把后续 `"unknown"` 解析为多余参数，导致 E0061；改为转义字符串后测试二进制编译通过。
6. 迁移 119 重建 `capability_recipe_runs` CHECK，允许 `cancelled`、`indeterminate`；解决 Recipe 运行状态无法落库的阻断（但仍未执行测试）。
7. 能力中心时间统一格式化为 `YYYY/MM/DD HH:mm`，不再直接显示 ISO；Vitest 断言同步更新。

### 9.5 未通过与未执行

- **后端定向测试 0 执行**：`0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND` 属运行环境阻塞；不能把“编译完成”写成“测试通过”，P0 安全与 Recipe 取消/未知状态仍未验证。
- **全量 tsc 未通过**：2 个错误在文件工作区 `WorkspaceFoldersDialog.tsx`，不是能力中心文件；本任务不修改他人代码。
- **全量 strict 文档检查未通过**：4 个坏链全部在组件库 README 的 `13-V3.1纠偏与验收报告.md`，本任务文档 0 错误；不替其他任务创建/修复。
- **迁移注册未纳提交**：`db/migrations.rs` 属并行任务，提交只含能力中心源码/文档；集成时必须合并 `MIGRATION_118`、`MIGRATION_119` 两行，否则新库不会建表。
- **无原生验收**：无 Tauri 启动、WebView2、真实 MCP 子进程、真实文件系统与重启恢复记录。
- **窄窗未全覆盖**：1024 仅 Skill；820 未截图。

### 9.6 本轮判定

- **五工作台 UI：CONDITIONAL PASS（jsdom + 通道 B）**。
- **后端/P0/Recipe 状态：NOT VERIFIED（0 用例执行）**。
- **能力中心整体：INCOMPLETE，不得判 PASS、已集成或已发布**。
- 精确提交哈希与文件清单见本轮交付说明；迁移注册合并是提交后的明确动作。
