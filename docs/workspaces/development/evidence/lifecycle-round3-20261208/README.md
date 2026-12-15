# 开发空间第三轮：重复任务、统一详情与项目隔离

基准：Windows 本地 `main@66c44f2b1ae8f6af54674416308ad1698c6ae605` 的共享工作树。`46c578a` 是此前基线。保留其他在途改动，未暂存、提交、升级数据库或扩大到 L2–L5。

## 已落源码

- `development_lifecycle/{sql.rs,projection.rs,item_write.rs}`：区分正式可写归属与重复规则。待办重复任务只投影 `completeOccurrence`，不诱导看板乐观移到已完成。确认后 `LifecyclePlanningTask → writeLifecycleItem → development_lifecycle_write_item → item_write::write → toggle_task_in_conn`。沿用现有提醒与完成事件事务；不等同于人工验收。没有推进的重复规则不报假成功。
- `LifecyclePlanningTask.tsx` / `.test.tsx`：确认提交守卫、无成功前移卡、冲突重读避免给下一期重放旧确认；编辑草稿、日期和不同计划隔离。`item_operations.rs` 补真实 SQLite 集成用例：期次、事件、提醒、回滚、重开、共享 Task 编辑、弱关联和归档拒绝。
- `commands/context.rs`、`development_lifecycle/mod.rs`、`developmentLifecycle.ts`、`LifecycleArchivedTaskSource.tsx`：旧调用不附参数时仍保持全局 Task 上下文；归档入口附带 `lifecycleRef`，同一读事务复核项目、计划和任务作用域。只返回 Task、作用域回执和本项目明确关联的真实 Agent 会话；跨项目共享 Task 不共享其 Agent 会话，弱关联没有会话投影，失去正式关联后立即撤除会话范围。旧运行时返回无作用域响应时前端拒绝展示；切换和关闭后不采用迟到结果。`actions.rs` 补共享 Task、归档、撤销、跨项目和最小字段的 SQLite 集成用例。
- 构建等待期间，补上 `detail.rs`、`types.rs` 和统一详情里的项目会话计数：只读来源和统一详情均不会传出 Task 的全局会话计数；计数与列表复用同一筛选条件，缺少项目作用域计数时显示「未读取」，超过会话列表上限时如实显示已列出/总计。原全局 Task 上下文保留原语义。补两个前端断言场景并扩展 Rust 跨项目回归，尚未运行这些用例。

## 证据边界

- 已执行 `node docs/workspaces/development/evidence/lifecycle-round3-20261208/scoped-source-sql.cjs`，最新退出 0，17 条 SQLite 断言通过，包含项目会话计数和 50 条展示边界；见 `scoped-source-count.log`。使用当前生产查询文本和内存最小数据，不是 Rust IPC 集成测试。
- 已跟踪目标路径 `git diff --check` 退出 0，只有换行提示。
- `npm run arch:boundary` 退出 0（报告模式；该检查范围内 0 违规）；`npm run arch:guard` 退出 0（报告模式；全仓共 209 条，其中 193 条有效，不能算全规则通过）。原始输出见 `arch-boundary.log`、`arch-guard.log`。
- `npm run styles:guard` 退出 0，默认调用没有待检查样式；本轮开发空间未修改 CSS。`npm run docs:check` 退出 0，但报告为 `ERRORS`，仍有 3 条移动端数据库事实不一致、当前链接 0 断链。见 `styles-guard.log`、`docs-check.log`；未为消除全局报告而改移动端。
- 已新增 Rust 集成用例 8 个、组件用例 11 个；Rust、Vitest、全仓 typecheck 尚未执行，新增用例不计为已通过。直接发起的 Rust 单路排队及实际退出码见 `development-lifecycle-cargo-manual.log`；未见 `CARGO_EXIT` 前不判为测试已完成。
- Windows 原生 **NOT_VERIFIED**：检测到其他 Cargo/rustc 与未核实归属的 Task Dock 进程，可用内存约 567 MiB。未排第二路构建、未连接用户运行实例。1920×1080 / 1440×900 / 1280×720 / 1000×900 / 最小窗口、125% DPI、浅暗主题、全部真实入口与焦点回归均待验证；无本轮截图。

**结论：BLOCKED（源码增量已落，实跑与原生验收未完成）。**

## 09:16 接续功能回归（main@c2c4d77）

- 状态确认冲突后原先仅检查刷新后的重复规则：任务被另一处取消重复时，旧「完成当前期次」可继续点击，实际写入却变成普通完成。现在核对原规则与刷新后的规则；任一方向的切换均关闭旧确认的提交能力，必须重新打开详情再决定。仍使用原 IPC 与 revision 检查，不绕过后端。
- 保留两条新测试：开启/取消重复规则均不得发送第二次写入。首次全量前端运行与编辑时段重叠，复现取消重复方向旧确认未失效：125 通过 / 1 失败，退出 1，见 `frontend-continuation.log`。修复后独立运行见 `frontend-continuation-fixed.log`。
- 图谱内部对象分类补齐 `trace_artifact` 返回类型，不把它暴露为可选的工作项筛选或可拖拽状态。版本来源精确匹配从 role 查询不支持的 `exact` 属性改为锚定正则，不放宽断言。
- 前一轮 `npm run typecheck` 实际退出 2：上述开发空间三条类型诊断及组件库 `FilePaneMenuAdapter.tsx` 缺少 `undoDelete`；未改组件库并行文件。以修复后实跑结果为准。
- 两次此前 Cargo 等待没有进入测试断言。本次单路真实状态见 `development-lifecycle-cargo-continuation.log`，前端完成且无其他编译才准入；不得把排队或编译中记为通过。Windows WebView2 仍未验。
- 修复后单 worker 完整回归：14 个文件、126/126 通过，退出 0，含重复规则两个方向（19 项统一详情测试全过）。

## 09:58 核对构建中断并重试

- `development-lifecycle-cargo-continuation.log`：Rust 成功进入编译，但 Tauri 主程序链接阶段报 `CVT1100` / `LNK1123`（重复 MANIFEST 资源），Cargo 退出 101，专项未到测试断言。
- 根因：`src-tauri/build.rs` 已对集成测试单独嵌入测试清单；`TASK_DOCK_TEST_MANIFEST=1` 是为 `cargo test --lib` 的兼容方式，会把同一清单作为全局链接参数，也传给已自带清单的主程序。只对本次集成测试命令取消全局参数，继续用项目单路构建守卫，不改 `build.rs` 或发布配置。真正重试见 `development-lifecycle-integration-manifest-retry.log`；另一个同前缀的 fix 日志仅有预检信息，脚本参数不兼容未调 Cargo，不是结果。
- `typecheck-continuation.log`：退出 2；开发空间已无诊断。现在只剩组件库的 `FilePaneMenuAdapter.tsx` 未注入 `undoDelete`，保留该并行文件未修改。

## 10:08 Windows Rust 专项实跑结果

- 移除额外全局 manifest 后，`npm run cargo -- test --test development_lifecycle --jobs 1` 成功编译并运行。退出 **101**，**75 通过 / 4 失败 / 2 忽略**，用例执行 289.86 秒。原始日志：`development-lifecycle-integration-manifest-retry.log`。本次已排除之前的链接阻塞；剩余不是链接失败。
- 归档来源读取、归档/弱归属保护和任务完成三项在测试断言前收到 `Forbidden("任务没有该项目的有效归属")`。关系投影用例预期 2，实际 4。此步只复查，未判断是当前测试夹具还是生产逻辑原因，也未放松归属限制。
- 前端仍为已确认 126/126；全仓 typecheck 仍因组件库 `undoDelete` 出错（退出 2）。隔离 Windows WebView2 手工验收和 Release 均未执行。

**第三轮仍未通过验收。**

## 10:40 定位并修复 4 条失败的两类根因

- `detail.rs`：生命周期允许读取本项目的手工证据弱引用，但详情在加载关联时还调用了只接受正式归属的关系服务，导致整个详情被拒。现在使用现有项目内正式归属判断，只为正式归属任务加载这一类关系，弱引用仍可读、不可写、无 Agent 会话，不修改权限校验本身。
- 同一条 Bug→Task 关系原本在详情 SQL 与专用关系服务各读取一遍。删除重复入口，保留专用查询的项目过滤，正向和反向各映射一次。测试改为精确断言两个任务 ID 和每个任务的一条反向关系，不是调大预期计数。
- `git diff --check`（两份修改文件）退出 0。实际单路完整复跑见 `development-lifecycle-relation-projection-fix.log`，尚无本轮最终结果。未改 schema、未启动 UI 验收或移动端。

## 10:49 复查修复后的 Windows 复跑

- `development-lifecycle-relation-projection-fix.log` 最后更新 10:41:26，仅有编译输出，没有 `CARGO_EXIT`、`Running` 或 `test result`。复查时未发现 Cargo、rustc、链接器或专项测试进程，也没有这轮新生成的专项测试可执行文件。
- 本轮确认进入过编译，之后中断，原因未核实；**未得到测试结果，不计通过或失败用例**。上一轮 75 通过 / 4 失败 / 2 忽略仅是修复前数据。本次复查未另开构建。

## 10:52 修复剩余的 TypeScript 构建阻塞

- `FilePaneMenuAdapter.tsx` 补上生产菜单所需的 `canUndoDelete` 与回调。预览没有回收站回执，撤销项禁用，回调不操作正式文件系统；不改正式文件菜单的撤销行为。
- `assetHosts.test.tsx` 新增预览隔离断言：禁用撤销，点击不写日志、不改变正式工作区状态。定向 Vitest **3/3**、全仓 `npm run typecheck` **退出 0**；限定至本轮四份文件的 `git diff --check` 退出 0。未处理其他在途 CSS 或演示文件的差异。
- Rust 原 4 项失败的定向验证改为先单路编译，再从 Cargo 输出确定当前测试 exe，逐个通过完整用例名重跑；见 `development-lifecycle-four-regressions.log`。尚未据此宣称 Windows UI 或发布验收通过。

### 10:55 原失败 4 项现在全部通过

- Cargo 正常编译退出 0；当轮测试 exe SHA-256 `D74ACFAF419F583732F65E1D81F7B3C3E49631EEDC910AB91DF77E920F450C44`。从 Cargo 输出定位该产物，逐个真实执行原失败用例，**4/4 通过**。日志 `development-lifecycle-four-regressions.log`。
- 已复用同一产物补跑整个专项（两测试线程，无 Cargo 重编译），见 `development-lifecycle-reuse-full.log`。结果以该日志最终退出码为准；桌面交互与 Release 仍未验。

### 11:03 核对全量 Rust 回归结果

- 使用与 4/4 定向复验相同 SHA-256 的 Windows 测试程序，以两条测试线程复跑完整专项，无额外编译。日志 `development-lifecycle-reuse-full.log`：**79 通过 / 0 失败 / 2 忽略**，耗时 57.80 秒，退出 0。两项忽略为原有可选性能基准。
- 前端 126/126、预览定向 3/3、全仓类型检查退出 0。原 4 项失败已闭环。隔离 Windows 桌面交互、性能基准及 Release 不在已验范围内。

## 11:17 Windows 隔离 Dev 冒烟验收

- 原生 Win32 独立桌面启动真实 Debug WebView2，单独 SQLite 和 WebView2 缓存、全新合成项目，确认剪贴板不采集；复用 Rust 专项编译同批产出的 `task-dock.exe`（SHA-256 `fb342528646152abd29fd7dc87630ff299f014e824c891f8453776b0f935abd9`），只启动本轮 Vite，未开启第二路 Rust 构建。运行命令：`python scripts/acceptance/isolated_desktop.py -- node tmp/acceptance/development-round3-native-final-20261208/smoke.mjs`，退出 0。
- **3/3：**真实桌面点击「完成当前期次」后，Rust 读回截止时间推进一天且任务仍待办；桌面修改标题后实际读回新标题，截止时间与重复规则不变；从同一 WebView2 调用真实 IPC 读取 Bug 和任务详情，正反向关联各一条。
- 验收结果 [JSON](native-webview2-smoke-result.json) 与 [截图](native-webview2-recurring-task.png)。原始运行日志为同一验收脚本旁的 `native-run.log`。较早尝试的时间文本比较把 UTC 的 `Z` 与 `+00:00` 误判为不同，保留原始失败证据；最终比较实际时间戳，未改产品代码。
- 仅覆盖上述三项，未穷举不同视口、浅暗主题、DPI、归档 Agent、冲突和其他视图的原生互动；Release 未验。

## 11:48 路线图当前排期的日期修正

- `LifecycleRoadmapView.tsx` 区分规划的日历日与任务的绝对时刻：规划日期不随时区前后偏一天，任务先转当地日历日；同日同点，时间轴按等距日历日绘制。非法日期归入待排程，不改存储、接口或迁移。
- `LifecycleVisualViews.test.tsx` 新增时区和日期渲染回归。Windows 执行 `TZ=America/Los_Angeles` 下定向 Vitest，5/5、退出 0，`git diff --check` 针对两份改动通过。结果 `roadmap-calendar-debug-build.log`。
- 按用户授权准备单路 Debug 构建，不打 Release。首个准入检查因可用内存仅 1133812 KiB 未进入 Cargo；后续单路准入日志为 `roadmap-calendar-debug-serial.log`，以 `BUILD_EXIT` 和实际产物为准。本次验证不涵盖 Windows WebView2 新日期页面。

### 11:53 Debug 构建复查

串行日志仍只有命令头，没有 Cargo 启动或退出记录；复查无活动编译器，可用物理内存 `1365276 KiB`，低于本次 `2400000 KiB` 单路准入值，故未再提交构建。Debug EXE 仍是 10:54:53 的前次产物，不能当作本轮构建。路线图 5 项定向测试仍有效，不代表新 Debug 或 Release 已产出。
