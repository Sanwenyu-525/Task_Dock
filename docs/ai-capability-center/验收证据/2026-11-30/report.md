# 2026-11-30 能力中心验收证据报告

> 文档状态：Active（子任务证据汇总，不等于能力中心整体验收通过）\
> 汇总时间：2026-11-30（Asia/Shanghai）；最终复验追加：2026-12-01\
> 汇总范围：2026-11-30 子任务日志、第三轮文档治理、第四/五轮能力中心整改；以及 2026-12-01 最终复验\
> 核对基准：历史复验 `main@17f3fd5`（第 11 节）；文档治理第三轮最终收敛实际 HEAD `main@44c6cc4`（第 12 节；并行 Agent 仍可能继续前进）\
> 当前结论：以第 12 节（2026-12-01 最终收敛）为准；第 11 节保留 `17f3fd5` 时点的历史复验结果，不当作当前 HEAD 的结论。第 10 节 116/116 仍是隔离副本库级结果，不等于原生验收。

## 1. 本报告的性质

本报告只汇总 `验收证据/2026-11-30/logs/` 下已经落盘的子任务日志，并核对 README 指向的 09 台账。它不是对能力中心五个工作台的整体 PASS 判决，也不把历史日志改写成“本轮全通过”。

- 日志中的命令、退出码、通过/失败数是子任务执行时点的快照。
- 第 1–8 节是 2026-11-30 与第三轮时点的历史正文，没有重新运行其中的 Vitest/Cargo 用例；第 10 节另记 2026-12-01 隔离副本的 116/116，第 11 节记最终复验，二者不合并。
- 第 1–8 节所述“无截图”是当时事实；第 9 节已新增 10 张通道 B（React 组件 + IPC 夹具）截图，仍不等于原生 Tauri/WebView2 验收。
- 第 1–8 节所述“v118 未提交”是当时事实；v118/v119 已随 `d3374df` 进入 HEAD；此后 HEAD 继续前进，本报告第 12 节记录文档治理收敛时实际读取的 HEAD；这不等于已集成或已发布。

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

- 执行窗口：2026-11-30 23:10–23:37（UTC+8；strict 日志结束于 23:37:42）。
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
| 2 | `npm run docs:check:strict` | 2026-11-30 23:37:37–23:37:42 | 1 | Errors 1；外部坏链 1；Warnings 63 | `docs/ai-capability-center/验收证据/2026-11-30/logs/R3-docs-strict.log` |
| 3 | `npm run test:scripts` | 2026-11-30 23:24:41–23:32:25 | 0 | 179/179，0 失败（`duration_ms 463591.4989`） | `docs/ai-capability-center/验收证据/2026-11-30/logs/R3-test-scripts.log` |
| 4 | `git diff --check` | 2026-11-30 23:24:58–23:24:59 | 2 | 8 个外部文件 EOF 空行，见 8.5 | `docs/ai-capability-center/验收证据/2026-11-30/logs/R3-git-diff-check-global.log` |
| 5 | `git diff --check -- scripts/docs-check.mjs scripts/docs-check.test.mjs docs/architecture/DATABASE_ARCHITECTURE.md docs/engineering/DOCUMENTATION_GOVERNANCE.md docs/ai-capability-center/README.md` | 2026-11-30 23:25:06 | 0 | 0 个空白错误 | `docs/ai-capability-center/验收证据/2026-11-30/logs/R3-git-diff-check-scoped.log` |

第三轮 strict 详细统计：Markdown 529、本地链接 1517（锚点未校验 112）、坏链 1、历史坏链 34、npm 命令 833（verified 833）、pending 0、Errors 1、Warnings 63；治理项：Core entries 10/10、Metadata docs 4/4、ADR 25/26 + 1 例外（26 行）、Database facts HEAD v117（115 条，缺口 87/110）、worktree v119（117 条）、mobile v12、backup 210、Prompt authorization 10/10。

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


## 10. 能力中心整改第五轮：测试入口根因修复与 116/116（2026-12-01，追加，不覆盖前文）

### 10.1 根因不是环境缺 DLL，而是测试目标缺 manifest

`cargo test --lib` 生成的测试 exe 静态引用 `comctl32!TaskDialogIndirect`，系统 `comctl32.dll` v5 不含该导出，启动即报 `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`，0 用例执行。错误对话框原文为：

`无法定位程序输入点 TaskDialogIndirect 于动态链接库 ...task_dock_lib-bfcab5485cff9e31.exe 上。`

仓库已有 `132cd58 test(build): 支持 lib test 嵌入 Tauri manifest`：`build.rs` 在 `TASK_DOCK_TEST_MANIFEST=1` 时把 `tests.manifest` 链入测试目标。此前未设置该变量，才把“测试入口不存在”误记为环境阻塞。第一次重新链接遇到 `LNK1104`，是上一轮错误对话框进程仍锁住测试 exe；终止该进程后链接成功。**本任务未改 `build.rs`，只按既有开关重跑。**

### 10.2 最终命令与真实结果

| # | 命令（隔离副本） | 时间（UTC+8） | 退出码 | 结果 | 日志 |
|---|---|---|---|---|---|
| 1 | `TASK_DOCK_TEST_MANIFEST=1 cargo test --lib --no-run` | 12-01 | 0 | `Finished test profile` 1m41s；测试 exe 正常生成 | [`rust-test-build-round5.log`](logs/rust-test-build-round5.log) |
| 2 | `task_dock_lib-....exe --list` | 12-01 | 0 | 列出 3626 个测试，其中 **116 个** `capability::` 用例；入口可加载 | [`rust-test-list-round5.log`](logs/rust-test-list-round5.log) |
| 3 | 首次 `...exe capability --test-threads=1` | 12-01 | 101 | **79 通过 / 37 失败**；隔离副本 `db/mod.rs` 未注册 v118/v119，测试库缺列/缺表 | [`rust-test-capability-79-37.log`](logs/rust-test-capability-79-37.log) |
| 4 | 隔离副本补 `MIGRATION_118`、`MIGRATION_119` 后重编译并重跑 | 12-01 | 101 | **107 通过 / 9 失败**；证明迁移注册是主因，P0/Policy/Schema 大部分用例已真实执行 | [`rust-test-capability-107-9.log`](logs/rust-test-capability-107-9.log) |
| 5 | 修复剩余 9 个失败后重编译并重跑 | 12-01 | **0** | **116 通过 / 0 失败 / 0 ignored / 3510 filtered；71.36s** | [`rust-test-capability-116.log`](logs/rust-test-capability-116.log) |
| 6 | `node scripts/docs-check.mjs --strict` | 12-01 | 1 | **4 个错误**：2 个在 `docs/architecture/DATABASE_ARCHITECTURE.md`（HEAD 迁移事实仍写 v117/115，而 `d3374df` 已到 v119/117）；2 个在未跟踪的 `docs/component-library/13-V3.1纠偏与验收报告.md`（`evidence-v31/` 目录缺失）。**本任务文档 0 错误** | [`docs-check-round5.log`](logs/docs-check-round5.log) |

### 10.3 剩余 9 个失败：5 个真实代码缺陷 + 测试夹具/口径修正

**真实代码缺陷（已修）**

1. `skill_files::walk_dir` 用“当前递归目录”算相对路径，导致 `references/ref.md` 退化成 `ref.md`，分类变成 `other`；package hash 也丢失父目录，存在同名路径碰撞风险。改为以安装根计算相对路径。
2. `list_files` 的 `has_more = offset + matched.len()` 把匹配总数当本页条数，65 个文件第一页就误判为最后一页，实际只返回 20 个。改为用本页实际 `page.len()`。
3. `skill_scan` 只在读取 `SKILL.md` 失败时累加 `parse_failed`；`parse_document` 返回 `parse_error`（未闭合 frontmatter）时统计为 0，且 `access_status` 只看 `has_frontmatter` 仍记 `ok`。改为 parse_error 计数，且 `format_ok/access_status` 同时要求 parse_error 为空。
4. 扫描整体状态把可选根目录的 `missing_root` 也算 `partial`。改为只有真正的读取/权限/解析失败才降级；`missing_root` 保留在根诊断和统计中。
5. 删除“非默认但已是最后一个 Profile”时没有回退提示。改为剩余为 0 时返回 `kind:"none"`，与默认 Profile 删除语义一致。

**测试夹具/口径修正（不改实现）**

6. 项目选择器测试创建了未关联任何项目的全局库，却期望项目选择器包含它；按安全口径改为“导入文档并显式关联到 p1 后才可见”。
7. 全局模板测试用 `kind:"personal"` + `project_id:"p1"` 创建“项目库”，域模型会规范化成全局库；改为 `kind:"project"` 并 seed `p1` 项目。
8. 项目配方跨项目测试未 seed `p1` 项目，`save_impl` 的“项目不存在”校验先失败；补真实项目行后再验证运行归属。
9. 运行时失败测试在保存阶段就引用不存在的 KB，`save_impl` 正确拒绝；改为“保存时 KB 存在、运行前删除”，验证运行落 `failed` 记录且执行 0 步。
10. 同名 Skill 测试用不同 `name`/正文，package hash 必然不同；改为两处安装使用完全相同的 `SKILL.md` 字节。文件分类计数同时改为只统计文件（`is_dir=0`）。

### 10.4 提交与迁移注册

- 代码提交 `d3374df fix(capability): 修复 Skill 索引分页与扫描统计并补 116 用例验证`，5 文件，99 insertions / 22 deletions。
- 该提交在 `src-tauri/src/db/mod.rs` 的内联 `MIGRATIONS` 末尾补入 `MIGRATION_118`、`MIGRATION_119` 两行，使提交后的 HEAD 不再是“有表定义但运行时不建表”的残缺态。
- 并行的 DB 拆分任务工作树仍是 `mod migrations` 结构，`src-tauri/src/db/migrations.rs`（未跟踪）第 2395/2398 行已有同样两条注册；本任务不整文件提交他人重构，合并时必须保留这两行。

### 10.5 仍未验证与不得宣称

- **原生 Tauri/WebView2 未验**：10 张截图仍是通道 B（真实 React 组件 + IPC 夹具），不是原生窗口。
- **真实 MCP 子进程未验**：116 个库用例覆盖策略分支、令牌、环境白名单与禁用拒绝，但没有启动真实 Server 做 Medium/Unknown/High 端到端确认。
- **真实文件系统未验**：Skill 文件索引与知识路径用例使用临时目录；权限不足、超大目录、取消中断未做真机探针。
- **集成链路未验**：Agent × Knowledge/Skill/Context、Recipe × MCP/Notes、项目切换、重启恢复均无执行记录。
- **窄窗未全覆盖**：1024 仅 Skill；820 未截图。
- **外部阻塞仍在（第五轮时点）**：全量 `tsc` 的 2 个错误在文件工作区 `WorkspaceFoldersDialog.tsx`；strict 文档检查 4 个错误，2 个是数据库架构文档的 HEAD 迁移事实未随 `d3374df` 更新（该文件属并行 DB 治理任务，工作区已被他人改写），2 个是未跟踪的组件库 `13-V3.1纠偏与验收报告.md` 指向缺失的 `evidence-v31/`；均非本任务文档。第 11 节记录 2026-12-01 最终复验的当前状态，不沿用本时点结论。

### 10.6 本轮判定

- **后端领域逻辑（库级）**：**116/116 通过**，可判 `CONDITIONAL PASS`，范围限于进程内库测试。
- **P0 安全**：策略/令牌/路径等分支已由库测试真实执行，但**没有真实子进程/真实文件系统端到端证据**，不得写“P0 端到端通过”。
- **五工作台 UI**：仍为 `CONDITIONAL PASS`（jsdom 43/43 + 10 张通道 B 截图）。
- **能力中心整体**：仍为 `CONDITIONAL / INCOMPLETE`，不得写成 PASS、已集成或已发布。

## 11. 2026-12-01 最终复验（当前基线）

### 11.1 基线与工作树

> 历史时点说明：以下第 11 节是 `main@17f3fd5` 时点的复验记录，保留原文；收敛后的实际 HEAD、四项硬门禁与外部阻塞见第 12 节。第 11 节的“当前 HEAD”只在该时点成立。

- 当前 HEAD：`17f3fd5af5366b33c69f3c9c5064a78bda6aa910`（短哈希 `17f3fd5`）；分支 `main`，上游 `origin/main`，`git rev-list --left-right --count '@{u}...HEAD'` = `0 42`，即本地领先 42、落后 0。
- 任务单参考 HEAD `f3d9cc2` 存在，距当前 HEAD 2 个提交；本次以实际 HEAD `17f3fd5` 为准，不把参考基线与当前 HEAD 混写。
- 前置复核：`git diff --cached` 为空，`git diff --name-only --diff-filter=U` 为空，未发现未合并冲突。
- 本次复验开始时 `docs/` 曾被外部操作整体清空：1594 个受跟踪文件显示为 `D`，目录内 0 个文件；本任务遵守约束，未执行 `reset`、`clean`、`restore`、`stash`，未删除其他 Agent 的未跟踪文件。12:10–12:35 期间外部进程恢复文档树；最终 `docs/` 的受跟踪删除为 0，1594 个受跟踪文件回到工作树。
- 外部恢复期间曾出现未跟踪的组件库 `13-V3.1纠偏与验收报告.md`、`14-V3.1.1 修复验收报告.md` 及部分乱码文件名副本；这些文件随后被外部清理移走。本任务没有创建、改写或删除它们，因此不把 `13` 的内容写成已验证。
- 本任务实际修改：`docs/ai-capability-center/验收证据/2026-11-30/report.md`（本报告第 8 节校正与本节追加）、`docs/ai-capability-center/TaskDock_AI能力中心工程文档体系/09-功能实现矩阵（四态台账）.md`（证据链校正）、`docs/architecture/DATABASE_ARCHITECTURE.md`（v119/117 事实同步）、`scripts/docs-check.mjs` 与其回归测试既有修复保持不变；未改其他业务代码和文档，未提交 Git。

### 11.2 检查器回归

- `scripts/docs-check.mjs` 的 ADR 检查仍按真实表头定位“状态”/`Status` 列，只读取该列；无状态列时 `indexStatus = null`；`0001` 例外单独计数，普通 ADR 不继承例外。
- 桌面迁移检查仍分别对 HEAD 和工作区计算 `entries === unique`，重复版本分别报“桌面迁移 HEAD 版本唯一性”/“桌面迁移工作区版本唯一性”；v87、v110 历史缺口保留。
- `node --test scripts/docs-check.test.mjs`：2026-12-01 12:10:13–12:10:24，exit 0，40/40 通过，0 失败；ADR A–E、迁移重复 A–F、备份数量/名称、移动端连续性、no-git 降级、`migrations.rs`/`backup/schema.rs` 拆分识别均通过。日志：`docs/ai-capability-center/验收证据/2026-11-30/logs/F1-docs-check-tests.log`。
- `npm run test:scripts`：见 11.3 的完整重跑记录；第一次尝试在 `taskdock-integration` 的 Git 子进程处挂起，只完成 150/179，已停止并按环境阻塞处理，不计为通过。

### 11.3 全仓脚本测试

| 项 | 结果 |
|---|---|
| 完整命令 | `npm run test:scripts` |
| 重跑日志 | `docs/ai-capability-center/验收证据/2026-11-30/logs/F2c-test-scripts-clean-gitconfig.log` |
| 执行时间 | 2026-12-01 12:33:55 启动；日志最后写入 12:34:26，测试进程未正常收尾 |
| 退出码 | **无最终退出码**（环境阻塞；后台进程已停止） |
| 通过/失败 | 已记录 119/179、0 失败；随后停在 `task verify` 的 Git 子进程，未完成全量，不得算通过 |

第一次尝试日志 `F2-test-scripts-partial-150.log` 保留为失败/环境阻塞证据：它在第 150 项后停在 `taskdock-integration` 的 Git 子进程，未产生最终退出码。第二次尝试也停在该项；第三次用空的 `GIT_CONFIG_GLOBAL` 重跑，`F2c-test-scripts-clean-gitconfig.log` 记录 119/179、0 失败后再次停在 `task verify` 的 Git 子进程（`node taskdock-integration.mjs task verify` 拉起的 `git` 不返回）。这是测试临时仓库的嵌套 Git 进程/本机 Git 环境阻塞，不是文档治理代码的断言失败。

### 11.4 全仓 strict 文档检查

`npm run docs:check:strict` 最终在工作树执行：2026-12-01 12:39:02–12:39:06，exit 0；日志：`docs/ai-capability-center/验收证据/2026-11-30/logs/F15-docs-strict-final2.log`。

- Markdown 529，本地链接 1522（锚点未校验 112），坏链 0，历史坏链 34，npm 命令 828（verified 828），pending 0，invalid 0，Errors 0，Warnings 63。
- 治理项：Core entries 10/10；Metadata docs 4/4；ADR 25/26 status matched，1 个 0001 例外（26 行）；Database facts HEAD v119（117 条，缺口 87/110）、worktree v119（117 条）、mobile v12、backup 210；Prompt authorization 10/10。
- 修正前 `docs/architecture/DATABASE_ARCHITECTURE.md` 仍写 HEAD v117/115，而实际 HEAD 与工作区均为 v119/117；strict 在 12:20 的恢复后快照报 4 个 `database_fact_mismatch`（见 `F6-docs-strict-after-restore-pre-fix.log`）。本任务把该治理文档的事实表与叙述同步到 v119/117，最终 0 个 database fact 错误。
- `docs/component-library/13-V3.1纠偏与验收报告.md` 最终不在工作树，README 也没有它的链接；`F6` 时该外部未跟踪文件曾造成 52 个坏链（`evidence-v31/` 等），随后被外部清理移走，最终 strict 为 0 坏链。不能把这次外部移除解释成“13 报告已通过”；13 的内容未验证，若组件库负责人要求保留该报告，应由其在正确路径创建并补齐 `evidence-v31/` 后再验收。
- `docs/component-library/README.md` 当前 20 个本地链接均由 strict 解析，无 broken_link；旧版 `12:24` 指向 `13-V3.1...` 的坏链已不再是当前工作树状态。README 链接通过不等于 13 报告本身通过。
- 中间快照 `F5-docs-strict-actual-worktree.log`（恢复前，84 errors）、`F6`（恢复后、修正前，56 errors）和 `F7-docs-strict-fatal-transient.log`（外部并发改名造成的 ENOENT，exit 2）均保留，不用它们冒充最终结果；最终以 F15 为准（F12 是路径修订前的同计数预跑，仅作历史）。

### 11.5 全仓空白检查

- `git diff --check` 在 2026-12-01 12:12:37–12:12:55 曾 exit 0（`F4-git-diff-check-global.log`）；但该结果早于外部 collection 文档的最新修改，不能作为最终全仓结论。
- 最终全仓 `git diff --check`：2026-12-01 12:38:18–12:38:19，exit 2；唯一错误为 `docs/collection/ACCEPTANCE_MATRIX.md:175` 的 `new blank line at EOF`（见 `F14-git-diff-check-global-final.log`）。该文件是 collection Agent 的受跟踪修改，最近提交 `851fa01`，本任务未修改；其他行均是 LF/CRLF 转换 warning。
- 任务范围 `git diff --check` 复跑：2026-12-01 12:39:02 后，exit 0，0 个空白错误；覆盖 `scripts/docs-check.mjs`、`scripts/docs-check.test.mjs`、`docs/architecture/DATABASE_ARCHITECTURE.md`、`docs/engineering/DOCUMENTATION_GOVERNANCE.md`、`docs/ai-capability-center/README.md`、本报告与 09 台账。日志：`F16-git-diff-check-scoped-final2.log`。
- 对未跟踪 Markdown 单独做只读扫描（`F20-untracked-md-whitespace-final.log`）：根 `SKILL.md` 与 `docs/acceptance/collection-notes-remediation-2026-11-30/report.md`、`...2026-12-01/plan.md`、`...2026-12-01/report.md` 共 4 个文件，行尾空白 0、EOF 空行 0；均为外部/既有未跟踪文件，本任务未创建、修改或删除。`docs/` 下没有本任务新增的未跟踪 Markdown；外部恢复期间的 74 个未跟踪 Markdown（含 13 的 4 个行尾空格、2 个 EOF 空行）已随外部清理移走，未由本任务修改或删除。

### 11.6 09 能力台账同步

- `09-功能实现矩阵（四态台账）.md` 的核对基准更新为 `main@17f3fd5`；K-01 证据路径从仅 `cargo check` 改为 `[116 日志]`，M-01、R-03、X-01 的“后端库级 116/116”补上同一份 116 日志链接。
- 116/116 仍是**隔离副本的进程内库测试**，不等于原生 Tauri、真实 MCP 子进程、真实文件系统或集成链路通过；没有把仅有编译证据的后端功能写成“已验证”。
- 能力中心整体仍保持第四轮/第五轮的 `CONDITIONAL / INCOMPLETE`，不因本次文档治理检查或 116/116 改成 PASS、已集成或已发布。

### 11.7 最终判定

- 本任务文档治理第三轮：**CONDITIONAL PASS**。专项测试 40/40、strict exit 0、任务范围空白检查 exit 0；但全仓脚本测试未完成 179/179（三次运行均在 `taskdock-integration` 的嵌套 Git 子进程中挂起，仅有 150/179、119/179 的中间记录，0 个 `not ok`，无最终退出码），全仓 `git diff --check` 仍因 collection Agent 的 `docs/collection/ACCEPTANCE_MATRIX.md:175` EOF 空行 exit 2。四项硬门禁未全部 exit 0，不能宣布全仓 PASS。
- 剩余外部责任：`taskdock-integration` 测试临时仓库/本机 Git 子进程（测试环境阻塞）；collection 文档 `docs/collection/ACCEPTANCE_MATRIX.md`（collection Agent 修改，最近提交 `851fa01`，本任务不修改）。
- 能力中心整体：**CONDITIONAL / INCOMPLETE**，保留第四轮独立验收结论；组件库 13 报告内容未验证，不能作为能力中心或文档治理的通过证据。
- 未提交 Git；未执行 `reset`、`clean`、`restore`、`stash`；未改其他 Agent 业务代码/文档；未删其他 Agent 未跟踪文件。

## 12. 文档治理第三轮最终收敛（2026-12-01 追加，当前结论）

> 本节是文档治理第三轮的最终收敛记录；第 11 节保留 `main@17f3fd5` 时点原文，两者不混写。

### 12.1 基线与并发工作区

- 开工参考基线 `d551288`（任务书参考值）；收敛期间实际 HEAD 已被并行 Agent 推进：`fe1fbba` → `44c6cc4`。本节写入前实际读取 HEAD：`44c6cc4bfa08601bc772f75e4a938a9195fe9799`（短哈希 `44c6cc4`），分支 `main`。
- 开工时工作区约 170 个修改、145 个未跟踪；收敛期间其他 Agent 继续写入（20:15 复核为 178 个修改、138 个未跟踪），暂存区为空，未发现未合并冲突。并发提交仍可能继续前进，HEAD 事实以本节记录的实际读取值为准。
- 本任务未执行 `git reset`、`git clean`、`git restore`、`git stash`；未提交 Git；未删除或覆盖其他 Agent 的修改与未跟踪文件。

### 12.2 `task verify` 测试挂起：根因与修复

**根因链**

1. `scripts/taskdock-integration.mjs` 的 `task verify` 默认 `--timeout 0`，此时 `runToLog` 的 `spawnSync` 没有超时，命令不返回就无限等待。
2. `scripts/taskdock-integration.test.mjs` 中 14 处 `task verify` 调用均未显式传 `--timeout`；`run`、`runJson`、`runAsync` 三个测试辅助函数也没有超时。历史运行 `F2`（150/179）与 `F2c`（119/179）都停在集成测试的嵌套 Git 子进程，未产生最终退出码。
3. Windows 上 `spawnSync` 的 `timeout` 只终止直接子进程 `cmd.exe`，它拉起的 `node`/`git` 孙进程仍会存活并可能继续持有仓库锁；即使将来给 verify 设超时，也不足以保证不留 Git 子进程。
4. 挂起是间歇性的：修复前单独运行 `node --test scripts/taskdock-integration.test.mjs` 一次为 51/51 通过（312.3s），说明不是固定断言失败，而是子进程等待条件偶发成立。

**修复（测试专用超时，不改变生产默认行为）**

- 生产侧：新增 `runToLogWithTreeKill`（异步 `spawn` + 超时后 `taskkill /T /F`，POSIX 用进程组 `SIGKILL`），仅 `task verify` 在显式传入 `--timeout` 时使用；默认仍为 0（不设限）。超时会写入 `timedOut: true`、真实退出码，并在日志追加 `[timeout] 执行超时（Ns），已终止进程树 pid=…`。CLI 入口改为 Promise 包装后设置 `process.exitCode`，同步命令行为不变。
- 测试侧：`task verify` 的 14 处调用全部补 `--timeout 120`；`run`/`runJson` 增加 300s 的 `spawnSync` 超时并在输出中标注 `[spawn …]`；`runAsync` 增加 300s 超时，超时用 `taskkill /T /F` 终止整棵进程树。
- Worktree 身份与清理：`task verify` 的工作区仍由 `tmp/integration/worktrees/verify.json` 身份记录保护，超时后不自动删除或重建工作区，也不触碰其他 Agent 的 Worktree；下一次执行仍按“身份校验 → 清洁检查 → 切换提交”的顺序拒绝异常现场。
- 未跳过任何 `task verify` 用例，未降低真实集成流程的检查强度；`docs/INTEGRATION_BUILD.md` 已同步 `--timeout` 的进程树终止与 `timedOut` 语义。

**超时路径实测（一次性临时仓库）**

- 命令：`node scripts/taskdock-integration.mjs task verify --id alpha --commit <c> --cmd "node slow.js" --timeout 3`（`slow.js` 为不退出进程）。
- 结果：总耗时 4.0s 返回；exit 2；台账 `timedOut=true`、`exitCode=1`、`durationMs=3467`；日志含 `[timeout]` 标记；1s 后复查无残留 `slow.js` 的 node 进程（`orphanSlow=0`）。
- 修复后单文件：`node --test scripts/taskdock-integration.test.mjs`，51/51 通过、0 失败、274.4s。

### 12.3 四项硬门禁真实结果

| 检查 | 命令 | 执行时间（UTC+8） | 退出码 | 结果 | 证据 |
|---|---|---|---|---|---|
| 文档治理专项测试 | `node --test scripts/docs-check.test.mjs` | 2026-12-01 20:15 | **0** | **40/40，0 失败，6.84s** | `logs/F28-docs-check-tests-final.log` |
| 全仓脚本测试 | `npm run test:scripts` | 2026-12-01 20:09–20:14 | **0** | **179/179，0 失败，325.5s** | `logs/F24-test-scripts-final.log` |
| Strict 文档检查 | `node scripts/docs-check.mjs --strict` | 2026-12-01 20:17 | **1** | **FAIL：17 个错误，全部位于外部未跟踪文档 `docs/component-library/13-V3.1纠偏与验收报告.md`**（`evidence-v31/` 目录无入口文件及 16 个缺失目标） | `logs/F30-docs-strict-final-attempt.log` |
| 全仓空白检查 | `git diff --check` | 2026-12-01 20:18 | **2** | **FAIL：4 个外部文件、5 处**——`docs/collection/ACCEPTANCE_MATRIX.md:230`、`docs/collection/CAPTURE_INTERACTIONS.md:173`（EOF 空行）、`docs/novel-workspace/ui-governance/01-目标架构与布局契约.md:3`、`docs/novel-workspace/ui-governance/README.md:3,5`（行尾空白）；输出其余为 LF→CRLF 转换 warning | `logs/F31-git-diff-check-global-final-attempt.log` |

- 两项通过、两项被外部 Agent 文档阻塞，未达到“四项全部 exit 0”，因此不能宣布全仓 PASS。
- Strict 统计：Markdown 542，本地链接 1620（锚点未校验 **116**），坏链 17（均为上述外部报告），历史坏链 34，npm 命令 844（verified 844），pending 0，Warnings 63；Core entries 10/10、Metadata 4/4、ADR 25/26 + 1 个 0001 例外、Database facts HEAD v119（117 条，缺口 87/110）、worktree v120（118 条）、mobile v12、backup 210。最终尝试耗时约 1–2s。
- 外部责任：`docs/collection/*` 由 Collection Agent 负责（最近写入 20:02）；`13-V3.1纠偏与验收报告.md` 与 `evidence-v31/` 由组件库负责人负责；`01-目标架构与布局契约.md` 由小说工作区负责人负责（最近写入 20:08）。本任务未修改、删除或改写这些文件。

### 12.4 验收基线漂移与数据库事实重读

- 历史复验基线 `main@17f3fd5` 的 116/116 保留为**隔离副本的进程内库测试**，不是当前 HEAD `main@44c6cc4` 的原生验证；本轮未重跑 116/116、迁移回放或备份/恢复测试。
- 当前 HEAD 重新读取：桌面 `MIGRATIONS` 117 条、最新 **v119**；v118/v119 注册位置为 HEAD `src-tauri/src/db/mod.rs` 的 `crate::capability::schema::MIGRATION_118/119`。
- 当前工作区（并行 DB 拆分）：`src-tauri/src/db/migrations.rs` 118 条、最新 **v120**（`crate::navigation::MIGRATION_120`，`navigation_targets.browser_target_id`，纯追加列）；v118/v119 在第 2395/2398 行，v120 在第 2401 行。
- `BACKUP_TABLES` 210 条（HEAD 与工作区一致）；移动端 `apps/mobile/src/db/schema.ts` 的 `MIGRATIONS` 为 v1–v12 共 12 条。`44c6cc4` 之前的并行提交未触及数据库迁移。
- `docs/architecture/DATABASE_ARCHITECTURE.md` 已同步为“实际 HEAD `44c6cc4` + 历史复验 `17f3fd5`”双基线表述；09 台账同步更新。

### 12.5 证据收敛规则

- 历史失败与中间日志保留原文：`F1`、`F2`、`F2c`、`F14`、`F19`、`F23` 等，不用它们冒充新结果。
- 本轮新增实际执行日志：`F24`（179/179）、`F28`（40/40）；`F25`/`F30`（strict 两次实际尝试，均失败）、`F26`/`F31`（全仓空白两次实际尝试，均失败）；`F27`（未跟踪 Markdown 只读空白扫描，15 个文件，问题 1 个、行尾空白 4 处，均为外部组件库 13 报告）、`F29`（任务范围空白检查 exit 0）。
- 未把 150/179、119/179 等中间记录写成最终结果；未把旧 `F15/F21` 写成当前 HEAD 的 strict 结果。

### 12.6 剩余 Warning 与未验证项

- 锚点未校验 **116** 个（上一轮记录为 112，新增来自并行新增文档）；历史坏链 34 个不阻断严格门禁；Warnings 63 项主要是历史归档文档失效链接与注释中的 npm 命令未执行验证。
- 外部阻塞随并行写入变化：Collection 两份文档 EOF 空行；组件库 13 报告 17 个坏链（`evidence-v31/` 目录缺入口文件、多个缺失目标）；小说工作区 `ui-governance/01-目标架构与布局契约.md:3` 与 `ui-governance/README.md:3,5` 行尾空白（最终检查时点）。
- 能力中心整体仍为 **CONDITIONAL / INCOMPLETE**；116/116、40/40、179/179 均不等于原生 Tauri、真实 MCP 子进程、真实文件系统或集成链路通过。

### 12.7 最终判定

- 本任务（文档治理第三轮最终收敛）：**CONDITIONAL PASS**。`task verify` 挂起根因已修复并取证；专项 40/40 与全仓脚本 179/179 均 exit 0；Strict 与全仓空白检查未通过，阻塞全部来自其他 Agent 的未跟踪/未提交文档，本任务无权限也不应在未协调的情况下修改。
- 若外部责任方修复上述 4 个文档并重跑 `node scripts/docs-check.mjs --strict` 与 `git diff --check` 均为 0，可将本任务升级为 PASS；在此之前保留 CONDITIONAL PASS，不用任务范围通过替代全仓结论。
- 未提交 Git；未执行 `reset`、`clean`、`restore`、`stash`；未覆盖其他 Agent 修改。文档治理第三轮就此冻结，不再进行无必要的架构重构。
