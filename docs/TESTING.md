# 测试结果与未解决问题

## 阅读导航与结论边界

本文是按模块/日期积累的**历史结果与缺口**，不是每次任务必读的测试执行手册，也不代表当前整体通过。
先 `rg -n '^#{1,3} |<模块关键词>' docs/TESTING.md`，只读取与任务相关的记录及更正。
当前执行命令见 [DEVELOPMENT §2](DEVELOPMENT.md)，通道/证据与报告格式见
[ACCEPTANCE_ROUTING](ACCEPTANCE_ROUTING.md)，Release 版本结论见 [INTEGRATION_BUILD](INTEGRATION_BUILD.md)。
新增任务证据先放 `tmp/acceptance/<task-name>/`；需长期归档时写模块验收文档并链接，避免总览继续堆积流水。
已有历史段落保留供旧链接与结论追溯；本次验证必须重新执行受影响检查。

> 测试日期：2026-10-29（基线）· 2026-10-30（最终复核）· 2026-10-31（v0.7 圆角整改复测）· 环境：Windows 11 · Node 24.18.0 · Rust 1.95.0 (MSVC)
> 原则：**不以模拟测试冒充真实接入**；所有未验证项明确列出。
> **2026-10-31 更正**：v0.6 节中「四角黑色直角已消除（diff = 0.0）」的原生验收结论
> **已被真机截图证伪并撤回**。`GetWindowRgn` 成功不能证明像素正确，旧判定缺少独立背景基线，
> 且未发现 Win11 Mica/Acrylic 系统背景忽略窗口区域。现行方法与证据见
> [ui-themes/12-v06-window-corners.md](ui-themes/12-v06-window-corners.md)。
> v0.5 智能剪贴板的最终门禁、性能与阻塞项见
> [clipboard/08-testing-performance.md](clipboard/08-testing-performance.md)、
> [clipboard/09-implementation-report.md](clipboard/09-implementation-report.md)、
> [clipboard/10-remediation-acceptance.md](clipboard/10-remediation-acceptance.md) 与
> [clipboard/11-final-release-acceptance.md](clipboard/11-final-release-acceptance.md)。
>
> 每条结论应选哪条验收通道（自动化测试 / 隔离预览 / CDP + 真实 WebView2 / UIAutomation /
> Win32-DWM 原生 / 物理操作）见 [ACCEPTANCE_ROUTING.md](ACCEPTANCE_ROUTING.md)；本文只记录结果。

## 一、自动化测试结果

### 回收站 P1 修复与架构收敛（2026-11-20）

报告：`tmp/acceptance/recycle-p1/report.md`。改动集中在 `recycle::`、`fsops::`、
`file_workspace::delete_paths`、`resource_cleanup::user_junk` 与回收站前端测试。

| 命令（工作目录） | 结果 |
|---|---|
| `cargo check --lib`（`src-tauri`，HEAD a3309ae + 本轮改动） | **PASS**，exit 0 |
| `cargo test --lib recycle:: -- --test-threads=4`（隔离工作树） | **PASS 56 / 0 failed / 3 ignored**（3.08s） |
| `cargo test --lib fsops::`（隔离工作树） | **PASS 38 / 0 failed**（1.93s） |
| `cargo test --lib resource_cleanup::user_junk`（隔离工作树） | **PASS 23 / 0 failed**（0.39s） |
| `file_workspace::tests::recycle*` | **PASS 2 / 0 failed / 1 ignored** |
| `native_restore_and_purge_roundtrip --ignored --nocapture`（`TD_RECYCLE_NATIVE_TESTS=1`） | **PASS 1/1**（0.65s，真实回收站，文件/文件夹/中文/冲突 skip·rename/父目录缺失/purge） |
| `recycle_batch_native_bench --ignored --nocapture`（`TD_RECYCLE_BATCH_BENCH=1`） | **PASS 1/1**，60 项一次 Shell 调用 534ms |
| `synthetic_scale_measurement --ignored --nocapture`（`TD_RECYCLE_SCALE_MEASURE=1`） | **PASS 1/1**（168.76s，10k/40k 真实文件 + 100k 索引模拟） |
| `npx vitest run RecycleWorkspaceView.test.tsx UserJunkSection.test.tsx` | **PASS 27/27** |
| `npm run typecheck` | **PASS**，exit 0 |
| 全量 `cargo test --lib`（隔离工作树） | 2571 passed / **55 failed** / 14 ignored；55 项全部在本轮未修改的 backup/restore 等模块，代表错误为备份夹具缺少 `transfer_contents` 表（基线问题），本轮模块 0 失败 |

关键修复证据：普通删除 25 项对照测试中，逐项策略 25 次 `SHFileOperationW`，`delete_paths`
整批 **1 次**；旧 `resolve` 逐 ID 查询在 10 万索引/2 万 ID 时实测 617s，按卷 `IN` 批查后 9.19s；
墓碑逐条事务约 20ms/条，40 项/事务后 5 千项约 2s。

**环境注意**：本机 cargo 生成的 `task_dock_lib-*.exe` 测试二进制静态引用了
`comctl32.dll!TaskDialogIndirect`，但没有 Common Controls v6 清单，直接运行报
`0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`。用 Windows SDK `mt.exe` 将 v6 manifest 嵌入测试
exe 后可正常运行；主程序 exe 自带清单不受影响。该问题与业务代码无关。

### 启动器型应用运行态识别修复（2026-11-11）

现象：胶囊「应用」面板中 Qoder CN 已运行却无绿点。目标配置的是
`...\Qoder CN Launcher\Qoder CN Launcher.exe`，而窗口与常驻进程属于启动器拉起的
版本化主程序（`...\.qoder-versions\0.5.7\Qoder CN.exe`），启动器自身已退出；
**根因是身份不匹配，不是轮询时机**。

修复：`window_manager::launcher_family_stem` 从 `... Launcher.exe` / `... ScLauncher.exe`
推导主程序家族名（`Qoder CN Launcher.exe` → `qoder cn`），运行态（`has_window` /
`process_only`）、窗口定位、退出/结束动作共用同一套判定；家族名只做完整文件名干比较，
不做子串匹配。

| 检查 | 结果 | 证据 |
|---|---|---|
| `cargo test --lib navigation:: -- --test-threads=4`（`D:\Develop\task_dock\src-tauri`） | **PASS 110 passed / 0 failed / 5 ignored**（7.51s，exit 0，2026-11-11 17:19） | 新增 `launcher_family_stem_derives_main_app_name`、`identity_pids_follows_launcher_family_to_main_process`、`launcher_key_matches_running_main_process_family`；`identity_has_window_sees_own_process_window` 扩展为真实窗口 + 伪造启动器身份，验证家族名命中且不误伤不存在的身份 |
| 真机探针（临时测试已执行并移除） | `Qoder CN Launcher` → `Some(HasWindow)`；英文 `Qoder Launcher`（无同名主程序）→ `Some(NotRunning)`；`windows_for_identity` 命中标题「Qoder CN」、exe 为版本化主程序 | 2026-11-11 同日会话内实测；探针未保留在仓库 |

**同日扩大排查（2026-11-11，其他「已启动但无绿点」形态）**：

| 检查 | 结果 | 证据 |
|---|---|---|
| UWP 打包应用窗口识别：WindowsApps 目录名含版本/架构，旧逻辑用族名做路径子串永远不命中 | **修复并真机验证**：Windows Terminal 运行中，`Microsoft.WindowsTerminal_8wekyb3d8bbwe!App` → `Some(HasWindow)`；`windows_for_family` 返回真实窗口（exe 位于 `...WindowsApps\Microsoft.WindowsTerminal_1.24.12741.0_x64__8wekyb3d8bbwe`）。新增按标准包目录解析族名 + 进程 AUMID（`GetApplicationUserModelId`）补权威身份 | 新增 `versioned_windowsapps_path_resolves_package_family`、`aumid_family_uses_package_prefix`；探针在 2026-11-11 会话内执行后移除 |
| 保存的 exe 路径已随版本升级失效、但同类进程仍在运行：旧逻辑强制 `unavailable`（无绿点） | **修复**：运行态优先；确实未运行才报 `unavailable` | `missing_saved_exe_but_running_process_reports_process_only` |
| 其他启动器命名：开始菜单实测发现 QQ 的 `QQScLauncher.exe`（主程序 `QQ.exe`）、Blender 的 `blender-launcher.exe` | **修复/覆盖**：`launcher_family_stem` 支持 `ScLauncher` 词尾；Blender 由既有 `launcher` 词尾覆盖 | `tmp/debug/launcher-runstate/shortcut-launchers.txt`；`launcher_family_stem_derives_main_app_name` 已补断言 |
| `tasklist /FO CSV` 进程名截断/非 ASCII 导致漏判的怀疑 | **本机未发现**：最长进程名 36 字符、无非 ASCII 名称，不构成不足来源 | `tmp/debug/launcher-runstate/tasklist-names.txt` |
| `cargo test --lib navigation:: -- --test-threads=4` 全量复跑（`D:\Develop\task_dock\src-tauri`） | **PASS 113 passed / 0 failed / 5 ignored**（7.00s，exit 0，2026-11-11 17:38） | 覆盖上述新增用例；另一次高负载并行运行时 `tasklist` 快照 5s 超时被缓存为空，致 2 个依赖进程快照的用例短暂失败，隔离与整组复跑均通过——属既有 TTL 缓存的环境抖动，记录待优化，非本次改动回归 |

**本次未覆盖**：Squirrel 型 `Update.exe --processStart ...` 启动器（本机无样本）；UWP 应用无顶层窗口或窗口被 cloak 时仍按未运行处理；`ApplicationFrameHost` 托管且拿不到 AUMID 的旧式 UWP 窗口。

### 多 Agent Worktree 隔离机制（2026-11-07）

> 适用范围说明：本节只记录 Worktree 工具能力与安全边界的测试证据（2026-11-07）。是否创建
> Worktree 的当前判定以 [DEVELOPMENT 第八章](DEVELOPMENT.md#八多-agent-并行协作与-worktree-隔离) 为准——共享工作区优先、Worktree 按需使用；本节
> 不构成「多 Agent 必须创建 Worktree」的要求。正式测试安装包改由集成快照构建，见
> [INTEGRATION_BUILD.md](INTEGRATION_BUILD.md)。

| 检查 | 结果 | 证据 |
|---|---|---|
| `node --test scripts/worktree-guard.test.mjs` | **PASS 9/9**（10.4s，exit 0） | 一次性临时 Git 仓库覆盖：Git 登记识别、指定基准创建、重复任务/已存在目录/分支冲突/非法参数拒绝、双 Worktree 未提交隔离、node_modules 同清单 junction 与清单不一致拒绝、merge-tree 冲突/目标未提交重叠/源未提交风险、cleanup 脏/未合入/锁定/缺失/主工作区/当前 cwd 位于待清理目录内拒绝及合入后清理、linked Worktree 内继续创建、分支删除失败返回 5 |
| `npm run test:scripts` | **PASS 10/10**（10.1s，exit 0） | 含既有 `build-guard.test.mjs` 1 项，确认新增脚本未影响构建守卫测试 |
| 真实仓库双 Worktree 验收 | **PASS** | 从 `main @ 07606f6` 创建 `isolation-selftest-a` / `-b` 两个分支；A 的未跟踪文件对 B 与主工作区不可见；重复创建 exit 1 且不覆盖；脏 Worktree 清理 exit 3 且文件保留；干净后 `cleanup --delete-branch --execute` 双双 exit 0，分支与目录移除，主工作区 `git status` 前后完全一致。证据：`tmp/acceptance/agent-worktree-isolation/evidence/` |
| `npm run build` | **PASS**（exit 0，Vite 8.35s，2026-11-07） | `tsc --noEmit` + Vite 构建通过；主 bundle >500 kB 为既有提示。构建时共享工作区另有未提交改动，见验收报告的并发说明 |
| `node scripts/build-guard.mjs precheck` | **PASS**（exit 0） | 现有构建前置检查保持兼容；未创建任何 Rust 隔离缓存目录 |

### 规划整改二次验收：Rust 定向测试修复（2026-11-06）

| 检查 | 结果 | 证据 |
|---|---|---|
| `workflows::store::tests::scene_workflow_*`（5 用例） | **PASS** 5/5 | 原 `scene_workflow_nesting_is_bounded` 构造自相矛盾（同时要求 `depth(Scene0)≤3` 与 `depth(WF0)=depth(Scene0)>3`），已按「场景→关联工作流计层」口径重写；新增四层拒绝、工作流侧闭合、运行前校验、删除恢复、多入口共享子图 |
| `mcp::tests::feature_completed_is_user_only_and_submit_for_review_flow` | **PASS** | 原测试用 `planned` 状态提交超长说明，先命中状态冲突；现拆为 A–F（planned 冲突 / 超长回滚 / 合法提交 / completed 拒绝 / 过期 revision / 无残留），生产代码未改 |
| `commands::planning::tests::feature_agent_links_use_real_session_state_and_unlink_in_place` | **PASS** | 原测试重复插入迁移预置的 `agent_sources('codex')`；改为复用预置来源，断言目标不变 |
| shelf junction 相关 3 项 | **PASS** | 2026-11-06 19:26 全量 `cargo test --lib` 中 `orphan_cleanup_rejects_reparse_point_as_shelf_root` / `orphan_cleanup_skips_reparse_point_subdirectory` / `startup_part_cleanup_does_not_follow_junctions` 全部通过；此前 ENVIRONMENT BLOCKED 结论已不成立（当时 `cmd mklink /J` 创建失败） |
| `fs_safety::tests`（5 用例，含 `open_file_handle_prevents_delete_until_released`） | **PASS** 5/5 | 2026-11-06 19:45 定向 `cargo test --lib fs_safety::tests` 全部通过。根因是夹具文件位于共享临时目录根：`lock_category_directory` 以 DELETE 打开该目录时返回 Win32 错误 32（ERROR_SHARING_VIOLATION），函数按 fail-closed 返回 false（生产只锁定应用自管分类子目录）。夹具改为独立分类子目录，并新增正向对照、时间戳变化、文件缺失 3 个边界；生产实现未改。|
| `cargo test --lib`（全量） | **PASS** | 2026-11-06 20:11，**1386 passed / 0 failed / 6 ignored**，exit 0。前两次尝试因并行会话 `diagnostics/` 与 `resource_cleanup/storage.rs` 编译错误未进入测试阶段，非本任务改动 |

### Round 5 Agent 实时监控边界与事件生命周期（2026-11-06）

| 检查 | 结果 |
|---|---|
| Agent 定向 Vitest | **63 passed / 0 failed**（3 files：历史 Hook 生命周期、AgentPanel、agentTree；13:58，日志见 Round 5 验收目录） |
| 胶囊全量统计回归 | 新增用例 **1 passed / 62 skipped**（按测试名隔离执行，断言快照截断时显示真实状态/会话/轮次总数与分页提示） |
| `npm run build` | 最终复跑通过（14:22，`tsc --noEmit` + Vite，1874 modules，6.35s；主 bundle >500 kB 提示）。14:15 的中间复跑曾因并行编辑尚未补 `help` 字段而失败，随后字段补齐、最终构建通过 |
| `cargo test --lib agents:: -- --nocapture`（`src-tauri`） | **未执行到测试**：编译被共享工作区 `src/mcp/tools.rs:478`（`String` / `&str`）与 `:1052`（`AppError` / `ToolError`）两处错误阻断；日志见 `tmp/acceptance/historical-task-closure-round5/logs/agent-rust-tests-20261106.log` |
| `npx vitest run --maxWorkers=4` | 最终状态 **2552 passed / 19 failed，178 files passed / 5 failed**；失败集中在导航入口数量/可见性契约（18 项）和 `useScenarioStore.test.ts`（1 项），均为当前共享工作区导航/场景模块的并行改动，不触及 Agent。本轮定向 Agent 测试 63/63、胶囊统计用例 1/1 通过；子集复跑 `CapsulePanels` + `useNavigationStore` 为 82/82 通过 |
| Windows 桌面原生验收 | 本轮未执行：现有 Task Dock 实例与用户应用正在使用；不操作用户剪贴板、前台焦点或真实目标窗口。Round 4 证据只保留为历史，不并入本轮结论 |

本轮增加了有界实时快照统计、快照外 keyset 续页及共享历史事件监听的定向覆盖。Rust 高活动量新增用例源码尚未通过编译执行，真实 Windows Agent / 剪贴板 / 吸附 / 通知 / 音频验收仍待单独完成；完整范围与 O-1～O-8 现状见
`historical-task-closure-round5/report.md`（未提交历史归档，当前不可访问）。

### Round 5 二次验收整改（2026-11-06 同日，followup）

| 检查 | 结果 |
|---|---|
| `cargo check --lib`（`src-tauri`） | **通过，退出码 0**（4 warnings，与本轮无关的资源清理/Workflows/Shelf/全局搜索未用变量）；历史 MCP 两处类型错误已消除 |
| `cargo test --lib agents::`（`src-tauri`） | **201 passed / 0 failed / 1 ignored**（含新增 stale 载荷 3 项）；覆盖 0/10/200/201 会话、300/301 轮次、1000 实时会话、10k 完成会话、跨来源、并发一致性 |
| Agent 前端契约专项 | **64 passed / 0 failed**（4 files：useAgentHistory 26、bridge.normalize 14、HistoryPanel 9、App 15）；覆盖单/多来源 stale、旧全局载荷、缺可选字段、非法载荷、changed=false、顺序/卸载/全局刷新 |
| 导航/场景复验（5 files） | **51 passed / 0 failed**；默认 11 可见 + 帮助隐藏、12 注册、设置底部锁定、场景单飞均与当前产品规则一致；历史 19 项失败已消除 |
| `npx tsc --noEmit` / `npm run build` | **均通过（退出码 0）**；Vite 5.53s，主 bundle >500 kB 提示（既有） |
| `npx vitest run --maxWorkers=4` | **2612 passed / 1 failed，183 files passed / 1 failed**（184 files）；唯一失败为 ClipboardPanel 离场卡片键盘用例在并行负载下 `removingCard() null`，单独复跑 **34/34 通过**（负载抖动，非本轮改动）；本轮 Agent 定向与导航/场景 5 文件均通过 |
| `cargo test --lib` 全量 | **1296 passed / 8 failed / 4 ignored**；8 项失败均在未触及的并行模块（fs_safety 2、shelf 3、resource_cleanup 1、workflows 1、mcp 1，均为断言/文件锁/符号链接语义），与 Agent 改动无关，单独复跑仍失败，列入遗留风险不冒充通过 |
| Windows 原生验收 | 未执行（用户实例占用，不扰动剪贴板/前台/窗口），`ENVIRONMENT BLOCKED` 单列 |

证据目录：`tmp/acceptance/historical-task-closure-round5-followup/logs/`；完整报告 `tmp/acceptance/historical-task-closure-round5-followup/report.md`。

#### 续验补充（同日 15:40–15:50）

- 场景单飞新增 5 项边界用例（get 失败释放、enter 失败释放、快速/异场景并发拒绝、成功不覆盖结果、删除清理）后 `useScenarioStore.test.ts` **8 passed / 0 failed**；并行 `workflows`/`mcp`/`shelf`  mid-edit 短暂不可编译期间 Agent 专项复跑中 `file_drop` 1 项负载抖动失败，隔离与随后的全量 `agents::` 复跑均通过（201/201）。
- `cargo test --lib` 续验更新为 **1305 passed / 6 failed / 4 ignored**：fs_safety 2 项 + resource_cleanup 1 项已由并行所有者修复；剩余 6 项为 `commands::planning` 唯一约束、`mcp` 断言含 "2000"、`workflows::store` 嵌套深度语义、`shelf` 3 项 junction 创建失败（`ENVIRONMENT BLOCKED`，fixture 路径），均未触及 Agent。
  > **2026-11-06 晚更正**：以上 6 项已全部处理——workflow 深度为测试构造矛盾（已重写 5 用例）、MCP 断言与 planning 唯一约束为测试前置条件错误、shelf junction 3 项已能创建并通过。见本文件顶部「规划整改二次验收」与最后一轮收尾记录。
- 前端复验 7 文件 **97 passed / 0 failed**（Agent 契约 26+14、场景 8、导航 51 一类合并）。

#### 复验收尾（15:53–16:16）

- 类型修复后 `npx tsc --noEmit` 0、`npm run build` 0（6.43s）、定向 48 passed；`cargo check --lib` 0。
- 性能 harness `snapshot_perf_measurement_10k_history_1k_live`（debug 内存库，10k 完成 + 1k 实时，n=20 两次复测）：snapshot p50 380–396ms、历史首屏 p50 60–65ms、liveOnly p50 308–371ms、groups p50 22–33ms；EXPLAIN 均为索引 SEARCH（`idx_sessions_origin_last`、`idx_sessions_origin_source_last_id`），无全表 SCAN。结论为 P2 后续优化项，debug 数字不代表生产延迟。
- 全量 Vitest 低负载（`--maxWorkers=2`）：**187 files passed，2647 passed / 0 failed，退出码 0**（305.5s，`logs/full-vitest-rerun2-20261106.log`），P2-03 以续跑全量通过收闭；此前 `--maxWorkers=4` 1 项抖动仍保留记录。

### 0.0.12 规划中心（多项目功能规划，v0.7，2026-11-03）

| 检查 | 结果 |
|---|---|
| `cargo check`（`D:/Develop/task_dock/src-tauri`） | 0（2026-11-03 15:0x，新增 `commands/planning.rs` 与迁移 v18 后） |
| `cargo test --lib`（同工作树） | **596 passed / 0 failed / 3 ignored**（2026-11-03 15:1x；ignored 为性能/真机套件，不计入通过）。含新增 `commands::planning` 7 项（项目 CRUD+级联、状态历史同事务与 completed_at 语义、步骤进度与统计、里程碑与跨项目守卫、历史分页、输入校验、日期三态）与 `commands::backup` 2 项（规划数据 full/quick 备份往返恢复、旧备份无 planning 表仍可恢复） |
| `cargo test --tests`（集成套件） | **ENVIRONMENT BLOCKED**：共享 target 链接受阻于运行中的 `task-dock.exe`（os error 5）；未执行，不冒充通过 |
| `npx tsc --noEmit` | 0（2026-11-03 16:3x） |
| `npx vitest run`（全量前端） | 931+ 通过；仅 `styles-themes.test.ts` 层叠上下文 1 项失败——`--z-toast(890) < --z-dialog(940)`，定义在 `styles-ui.css`（并行会话未完成工作，本轮 diff 无任何 `z-index`/`--z-*`，见范围外记录）；ClipboardDrawer/ClipboardPanel 3 项在全量并行下超时失败，单独重跑全部通过（负载性抖动） |
| 新增前端测试 | `usePlanningStore.test` 10 项（乱序防护/删除切换/就地更新/分页追加）、`PlanningCenterPanel.test` 13 项（双数据源切换/空态/概览/筛选/搜索/项目切换/新建/编辑失败保留输入/删除确认影响面/重试/步骤勾选反馈）、`FeatureRoadmapPanel.test` 16 项原样保留通过、`FullView.test` + `FullView.navigationContract.test` 随「规划中心」改名同步 |
| 生产构建 | 见验收报告（`tmp/acceptance/planning-center/report.md`） |

本轮发现并修复一处真机级缺陷：`ProjectsView` 空项目自动加载 effect 无限重发
`planning_list_projects`（空列表 + loading 归零使依赖反复成立），以挂载期请求标记修复，
测试中表现为进程不退出、真机为持续空转。

### 0.0.11 窗口圆角二轮整改（矩形区域 → CSS 像素支撑区域，2026-11-01 深夜）

| 检查 | 结果 |
|---|---|
| `cargo check`（`D:/Develop/task_dock/src-tauri`） | 0（2026-11-01 22:2x） |
| `cargo build`（隔离 `target-cornerfix`，绝对路径 `CARGO_TARGET_DIR`） | 0；当前工作树源码 debug 二进制 |
| `cargo test --lib window_shape`（HEAD 快照 + 最终 `window_shape.rs`） | **15 passed / 0 failed**（含真实 Win32 胶囊区域回读、`css_support_left` 实测对齐 15/13/11/9/7/3） |
| 共享工作树 `cargo test --lib window_shape` | **阻塞**：并行未完成的 `wing_outline_golden_points_match_frontend`（`window_shape.rs:1386-1387`，f64/i32）编译失败；非本轮改动 |
| 真机矩阵（125% DPI、隔离数据、置顶纯色背景 + 隐藏基线） | round5 13 场景全部 `baseline valid=True`、`region=00001`、四角精确点与 ±2px `delta=[0,0,0,0]`；覆盖灰 64/128/200、白/黑/洋红、dream/liquid × light/dark × solid/glass、active/inactive、600×800、最小化恢复 |
| 最终共享构建复采 | `final-*` 四场景（灰 64/200、洋红、liquid 灰 128）四角 delta 全部 0；四角外白色来自并行 UI 新增 1px 白色 `--window-edge`，非底层矩形 |
| 透明角命中（真实鼠标点击） | 四角精确点 `app_hit=False`；透明条 (5,5) False；可见弧 (10,10) 与中心 True |
| 未覆盖 | 100%/150% DPI 原生、Windows 10、多显示器、安装版；液态玻璃失焦短暂白边（8s 后平滑）；胶囊真机停靠由并行任务复验 |

证据：`tmp/acceptance/window-corner-unification/report-round2-20261101.md`、
`grey-20261101/`（round5/final 截图、json、crops、日志）、
`summary-round5-20261101.py`、`hit-test-round2-20261101.ps1`。

### 0.0.9 胶囊可见性与窗口状态修复（2026-11-01 晚）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 0 错误（`D:/Develop/task_dock`，2026-11-01 19:02，随 `npm run build` 执行） |
| `npx vitest run`（全量） | 49 文件 / **496 用例通过**（26.53s，2026-11-01 19:02） |
| `npm run build` | 通过（tsc + vite；1684 modules，7.33s，CSS 147.98 kB / gzip 23.89 kB） |
| `cargo build`（`src-tauri`） | 通过（2026-11-01 19:05，debug 二进制重新编译；当前 `window_shape.rs` 可编译） |
| `cargo test --lib window_shape` | **16 通过 / 0 失败**（0.03s，2026-11-01 19:05） |
| 真机（125% DPI、隔离数据、局部黑底 + CopyFromScreen + GetWindowRgn 回读） | 折叠单态区域：左 `0,75,70,450`、右 `430,75,500,450`、上 `62,0,437,70`、下 `62,535,437,605`；左展开 `0,0,500,525`；浅色/深色/液态玻璃胶囊均真实可见；解除吸附 **4/4** 恢复 500×700 整窗；`TASK_DOCK_WINDOW_REGION=0` 时保持完整主窗口（`no-region`），不进入透明胶囊态 |
| 修复前后像素（黑底采样，轨道中心） | 浅色修复前 `205,205,205`（根透明 + 86% alpha 卡片面），修复后 `253,254,255`；深色修复后 `38,40,56` 不透明（修复前仅 7.5% 白，等于消失） |
| 未覆盖 | 100%/150% DPI、Windows 10、多显示器/断连、右/上/下展开态、原生 mica/blur 后端矩阵 |

证据：`tmp/acceptance/capsule-visibility-fix/`（`report.md`、`raw/`、`final-*.log`）。
说明：0.0.8 的窗口轮廓结论保持有效；本节只追加胶囊表面不透明底、渲染门控、
重启恢复重试与解除后模式尺寸验证。

### 0.0.8 窗口圆角真机复核与主窗轮廓改造（2026-11-01 晚）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 0 错误（`D:/Develop/task_dock`，2026-11-01 18:09） |
| `npx vitest run`（全量） | 49 文件 / **494 用例通过**（31.82s） |
| `npm run build` | 通过（tsc + vite；1684 modules，9.80s，CSS 147.98 kB / gzip 23.89 kB） |
| `cargo fmt --check` / `cargo clippy --all-targets -- -D warnings` | 通过（0 warning） |
| `cargo test` | **490 通过 / 1 失败 / 3 ignored**；唯一失败是既有日期敏感测试 `actions::tests::ack_never_changes_agent_state_and_new_event_resurfaces`（新事件硬编码 2026-10-31，ack 用当前时间），`src/actions/` 本轮未改动；`navigation::router` 3 项本轮通过 |
| `window_shape` 单测 | 16 项通过（含矩形区域失效、CSS 圆角命中 100/125/150%、命中状态按 hwnd 隔离） |
| 真机（125% DPI、隔离数据、纯白/纯黑置顶背景 + CopyFromScreen） | dream/liquid × light/dark × solid/glass 四角均为**单条 CSS 抗锯齿弧**（50% 边界为小数像素），无透明月牙、无第二圈；region 探针为 `111111111 bounds=0,0,w+1,h+1`、DWM corner=1（DONOTROUND） |
| 状态切换 | 5 次尺寸抖动 → 600×800 后区域仍为整窗矩形、圆角平滑；最小化/恢复后同样；左缘停靠折叠/展开/收起三态区域与截图复测通过 |
| 未覆盖 | 100%/150% 原生渲染、Windows 10、多显示器（本机仅 125% 单屏）；透明角点击穿透（平台限制，见报告） |

证据：`tmp/acceptance/window-corner-unification/after/`（截图 + meta + 8x 四角放大）、
`tmp/acceptance/window-corner-unification/after/capsule/`（停靠三态）、
`tmp/acceptance/window-corner-unification/report.md`。
> 说明：0.0.7 记录的「区域半径内收 2px 已消除第二圈」在 0.0.8 真机复测中被推翻，
> 旧记录保留，以 0.0.8 为准。

### 0.0.7 综合修复与最终验收（圆角第二圈 / 区域提交 / 几何回滚 / Aero Snap，2026-11-01）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 0 错误（工作目录 `D:/Develop/task_dock`，2026-11-01 15:53） |
| `npx vitest run`（全量） | 49 文件 / **488 用例通过**（28.23s） |
| `npm run build` | 通过（tsc + vite；1684 modules，9.89s，CSS 147.85 kB / gzip 23.86 kB） |
| `cargo fmt --check`（`src-tauri`） | 通过（仅格式化 `window_shape.rs`，无逻辑改动） |
| `cargo clippy --all-targets -- -D warnings` | 通过（0 warning） |
| `cargo test` | **485 通过 / 4 失败 / 3 ignored**；4 项失败均与本次改动无关：3 项 `navigation::router` 为 `ENVIRONMENT-BLOCKED`（Windows 前台锁定拒绝置前），1 项 `actions::tests::ack_never_changes_agent_state_and_new_event_resurfaces` 为**既有日期敏感测试**（新事件硬编码 2026-10-31，ack 使用当前时间 2026-11-01，导致新事件被视为已确认）；`src/actions/` 本轮未改动 |
| 真机（125% DPI、隔离数据、纯黑置顶背景 + CopyFromScreen） | 主窗 dream/liquid、solid/glass(css) 四角均无白色/黑色第二圈；修复后角点出现 CSS 抗锯齿过渡像素 `(185,193,208)`；胶囊轨道/面板边缘平滑；重启恢复、点击展开、再次点击收起三态截图均真实 |
| 区域探针 | `GetWindowRgn` 包围盒 `0,0,500,700`，角点 `(3,3)` 不在区域、`(8,8)` 在区域；回读校验通过 |

证据：`tmp/acceptance/20261101-comprehensive-fix/report.md`、`raw/black-default.png`（修复前硬边）、
`raw/black-inset-final.png`、`raw/black-dwmonly.png`、`raw/capsule-collapsed-final.png`、
`raw/capsule-expanded-final.png`、`raw/capsule-collapse-after-expand.png`。

### 0.0.6 分类胶囊收尾（分类单一事实来源 / 停靠失败回滚，2026-11-01）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 0 错误（工作目录 `D:/Develop/task_dock`，2026-11-01 13:19） |
| `npx vitest run`（定向） | 5 文件 / **143 用例通过**（CapsuleDock / useEdgeSnap.integration / capsuleLayout / capsuleModel / edgeSnap，24.58s） |
| `npx vitest run`（全量） | 49 文件 / **478 用例通过**（20.43s） |
| `npm run build` | 通过（tsc + vite；1684 modules，7.71s，CSS 147.85 kB / gzip 23.86 kB） |
| 真机停靠三态（Win32 区域探针 + CopyFromScreen 截图） | 重启恢复 `bounds=0,162,70,537`（轨道 56×300 逻辑 / 70×375 物理）→ 点击轨道球展开 `bounds=0,87,500,612`（轨道 ∪ 面板，500×525 物理）→ 再次点击收起 `bounds=0,162,70,537`；三态截图均有真实面板内容，区域外为桌面，无整块底色 |
| Rust | 本轮未改 `src-tauri/`，未重跑 cargo（复用的调试二进制于 2026-11-01 10:44 构建） |

**测试用例语义变更**：`useCapsuleStore` 删除 `lastActive` / `ensureActive`，`active` 改为恒有值（收起不清空）。
`CapsuleDock.test.tsx` 相应用例由「兜底回填最近分类」改写为「收起后再展开保留同一分类」。
证据：`tmp/acceptance/capsule-docking-fix/`（report.md / lab.log / probe.log / 四张截图）。

### 0.0.5 停靠态极简（圆角细线/删除磁铁/拖拽解除）与白角滚动条诊断（2026-10-31）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 0 错误 |
| `npx vitest run` | **46 文件 / 441 测试通过**（新增：停靠中拖离 >24px 自动解除且不被拉回、≤24px 仍拉回齐平、程序移动不解除；细线四个方位与 hot/停靠/隐藏态渲染；主题令牌结构守卫补齐 `--radius-window`） |
| `npm run build` | 通过（tsc + vite；1674 modules，CSS 137.40 kB / gzip 22.25 kB） |
| `cargo fmt --check` / `cargo clippy --all-targets -- -D warnings`（src-tauri） | 通过（0 warning） |
| `cargo test`（src-tauri） | **487 passed / 1 failed / 3 ignored**（`commands::system::tests` 4/4 通过，含 `win11_auto_backend_uses_css_when_region_clipping`）。唯一失败 `actions::tests::ack_never_changes_agent_state_and_new_event_resurfaces` 为**既有时间依赖用例**：硬编码新事件时间 `2026-10-31T10:00Z` 早于当前 `now`（11:30Z），与本次材质改动无关；单跑稳定复现，未改动该模块 |
| Dev WebView2（CDP 9223，隔离数据目录）滚动条诊断 | 全屏 400×560：任务/Agent/行动/剪贴板/历史 0 溢出；设置页 1 个真实滚动容器（2476/521）。紧凑 400×380、极简 280×140：0 个原生滚动条。340×340 窄窗：`rail-items` 231/229（只滚 2px 的幽灵滚动条）→ 收紧断点间距后消除；设置页滚动条改为透明轨道 + 6px thumb |
| 真机四角像素（受控背景 + CopyFromScreen + 隐藏窗口基线） | 修复前 liquid 深色 solid：角外 0 个暗像素（46–48 个仅因窗口阴影带偏离背景）；glass（blur）：角/弧带 102–104 个暗像素。修复后（默认后端 `css`，无原生材质）浅/深主题对角 0/2/4/6px 像素与背景逐值一致（如 `(0,0,0)`），内容从 8px 开始，暗楔消失；半径缝隙带已由 20px 对齐修复 |
| 前端材质状态 | `data-material=glass`、`data-native-glass=true`、`materialInfo.effect=css`、`osVersion=10.0.22631`（CSS 玻璃，原生模糊停用） |
| 真实鼠标拖拽解除手感 | ⬜ **ENVIRONMENT BLOCKED**：合成 `mouse_event` 注入未触发原生窗口移动（窗口位置不变），无法在本会话完成真机拖拽；引擎行为由集成测试覆盖 |

### 0.0.4 吸附胶囊真实显示异常修复（区域提交协议/顶底几何/自愈宽限窗，2026-10-31）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 0 错误（并行任务的 cdpMainWindow.test.ts 曾短暂阻塞 build，其会话已自行修复） |
| `npx vitest run` | **45 文件 / 431 测试通过**（集成测试新增：裁剪返回 false / IPC 抛异常 → 拒绝隐藏并回滚、坐标滞后下的提交顺序断言、迟到响应按最新期望重同步） |
| `npm run build` | 通过 |
| `cargo test`（src-tauri） | **489 passed / 0 failed**（新增：四边最终矩形断言、DPI 契约、窗口钳制、自愈宽限窗、**真实 HWND SetWindowRgn→GetWindowRgn 回读**） |
| `cargo clippy --all-targets` | 0 warning |
| 真机截图复摄 / 50 次循环 / 点击穿透 | ⬜ **未执行**：`tmp/acceptance/edge-snap-real-capsule-fix/manual-checklist.md` |

### 0.0.3 贴边吸附系统性修复（胶囊区域/接缝降级/唤回/持久化串行，2026-10-31）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 通过（0 错误） |
| `npx vitest run` | **44 文件 / 406 测试通过**（新增：引擎集成测试 9 例——Mock Tauri Window API + 可控时钟驱动完整状态序列：吸附→隐藏→展开→再隐藏、重启恢复、snap-recall 唤回、关闭吸附安全展开、隐藏中 resize、setPosition 失败重试、接缝降级与邻屏断连恢复；纯函数新增多屏接缝判定与胶囊区段唤出） |
| `npm run build` | 通过 |
| `cargo test`（src-tauri） | **486 passed / 0 failed**（新增：胶囊区域几何 DPI 契约 4 组、snap_state/edge 校验沿用） |
| `cargo clippy --all-targets` | 0 warning |
| 真机（50 次循环/四边/多屏/DPI 矩阵） | ⬜ **未执行**：清单见 `tmp/acceptance/edge-snap-system-remediation/manual-checklist.md` |

### 0.0.2 Smart Dock Capsule（贴边吸附磁吸与状态胶囊专项，2026-10-31）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 通过（0 错误） |
| `npx vitest run` | **43 文件 / 384 测试通过**（含新增：磁吸滞回/驻留/保护期/离开确认/坐标静默期、胶囊几何 DPI 换算、胶囊信息聚合与异常优先级、胶囊组件渲染与可访问性） |
| `npm run build` | 通过 |
| `cargo test`（src-tauri） | **481 passed / 0 failed**（本专项未改 Rust；运行确认无回归） |
| 悬停防抖 | 自动化覆盖纯判定函数（驻留/保护期/离开确认/静默期/滞回）；**真实窗口悬停 10s 无往复循环为真机验证项**，见 `tmp/acceptance/edge-snap-smart-capsule/manual-checklist.md` |
| 真机 50 次吸附-隐藏-展开循环 | ⬜ **未执行**（需真实桌面交互），清单与记录表见 `tmp/acceptance/edge-snap-smart-capsule/manual-checklist.md` |

### 0.0.1 v0.6 全局 UI/UX 交互精修与剪贴板侧边栏整合（2026-10-30；测试计数于 2026-10-31 复测）

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 通过（0 错误） |
| `npx vitest run` | **40 文件 / 290 测试通过**（2026-10-31 复测；v0.6 时为 37 文件 / 264 项） |
| `cargo test --release` | **472 passed / 3 failed / 3 ignored**（2026-10-31 复测；3 例失败为锁屏会话下 `navigation::router` 前台置前用例，`ENVIRONMENT-BLOCKED`，见 [ui-themes/11-test-results.md](ui-themes/11-test-results.md) 1.2） |
| `npm run build` | 通过（JS 535.40 kB / gzip 163.28 kB；CSS 114.91 kB / gzip 19.52 kB） |
| `npm run tauri build -- --no-bundle` | 通过（Release 可执行文件产出；注意必须用该命令，裸 `cargo build --release` 会漏 `custom-protocol` 特性导致启动即退出） |
| `node scripts/visual-v06.mjs` | **26 场景全部通过**：0 横向溢出、0 元素越界、0 导航项裁剪、0 运行期错误 |
| `node scripts/visual-themes.mjs` | 18 场景全部通过：0 横向溢出、关键元素无越界、0 运行期错误 |
| `node scripts/layout-regression.mjs` | **38 组合全部达标**（2026-11-06）：导航清单按 `.rail-items` + `.rail-foot`（剔除动态「更多」）合并校验；新增**高度填充**断言（内容区 = 视口 − 标题栏，`.full-view` / `.rail` / `.tab-content` 与内容区同高，「设置」固定区贴底）与**导航显隐后高度稳定性**用例；无横向溢出、0 运行期错误 |
| 原生窗口取证（旧：`native-verify.ps1` + `check-corners.py`） | ❌ **结论已撤回**：旧方法只用 `region_probe` + 同帧自比，无法发现黑角；真机受控背景复测为 FAIL（glass 每角 44–45 暗像素、solid 半径 31.75 ≠ 22）。现行方法：`corner-lab.ps1` + `check-corners.py`（独立背景基线 + 四角像素 + `GetWindowRgn` 联合判定，缺基线返回 UNVERIFIED） |
| 修复后原生窗口验收 | ⬜ **UNVERIFIED**：本机会话锁定（LogonUI 运行），无法进行真实窗口取证；见 [ui-themes/12-v06-window-corners.md](ui-themes/12-v06-window-corners.md) |
| 未验证 | Windows 10 真机、100%/150% DPI、Dev 模式、拖动/贴边/托盘交互回归、长时间常驻资源曲线 |

关键回归点（详见 [ui-themes/11-test-results.md](ui-themes/11-test-results.md)）：

- **Escape 优先级**：确认框 > 子弹层 > 菜单 > 抽屉 > 主窗口，一次按键只关一层。
- **剪贴板侧边栏化**：完整模式八个导航入口（v0.7 起）；页面与关联抽屉共用 `ClipboardWorkspace`，
  底层只有一条 `onClipboardChanged` 监听（引用计数断言通过）。
- **日期时间数据完整性**：仅打开浮层不改值、不截断秒、截止与提醒互相独立。
- **快捷键**：Ctrl+1…8 顺序取自 `TAB_ORDER` 单一事实源；完整模式 Ctrl+Shift+C 切页，
  紧凑/极简模式开关临时抽屉。

### 0.0.2 剪贴板第四轮专项整改（2026-10-30 22:00→，隐私事务安全 / 图文粘贴 / 内存稳定性）

> 完整报告见 [clipboard/12-fourth-round-acceptance.md](clipboard/12-fourth-round-acceptance.md)。
> 本节只列可复现的结论与原始证据路径；**未执行的验收不写成通过**。

| 检查 | 结果 |
|---|---|
| `cargo fmt --all -- --check` | 通过（无差异，22:21:18→22:21:20，exit 0） |
| `cargo clippy --all-targets --all-features` | 通过，0 警告（22:21:20→22:22:48，exit 0） |
| `cargo test --all-targets --no-fail-fast` | lib **449 passed / 0 failed / 3 ignored**；全部测试二进制合计 450 passed / 0 failed / 19 ignored（22:22:48→22:25:39，exit 0） |
| `cargo test --lib clipboard::` | **89 passed / 0 failed / 0 ignored**（22:25:39→22:25:42，exit 0） |
| `npx tsc --noEmit` | 通过（22:25:42→22:25:48，exit 0） |
| `npx vitest run` | **36 文件 / 260 测试通过**（22:25:48→22:26:35，exit 0） |
| `npm run build` | 通过（22:26:35→22:26:46，exit 0） |
| `cargo test --release --test clipboard_perf -- --ignored --nocapture` | **2 passed / 0 failed**（22:26:46→22:32:18，exit 0） |
| Release 构建（`npx tauri build --no-bundle`，`CARGO_TARGET_DIR=src-tauri/target-accept`） | 退出码 0，`task-dock.exe` 15,603,200 B，时间 23:42:45 |
| P2-06 前台焦点测试（`cargo test --lib navigation::router`） | **10 passed / 0 failed / 0 ignored**（真实交互桌面，断言未改、未跳过） |
| P1-03 真实图文混合粘贴（像素级） | **52 PASS / 0 FAIL / 0 BLOCKED**，overall = PASS；目标端三图 `alphaMin=alphaMax=255`、`transparentPixels=0`、RGB 精确匹配 |
| 采集事件计数器对账 | `observed 10 = captured 5 + self_write 5`，`superseded 0` / `empty 0` / `dropped 0` / `merged 0` / `skipped 0` / `duplicates 0` / `failed 0` |

第四轮新增回归测试：

| 位置 | 用例 | 验证点 |
|---|---|---|
| `src-tauri/src/clipboard/platform.rs` | `event_disposition_separates_read_superseded_and_self_write` | 事件三态归因（读取/覆盖/自写）、读取水位去重、`u32` 序列号回绕 |
| `src-tauri/src/db/mod.rs` | `clipboard_repair_fault_after_writes_rolls_back` / `clipboard_repair_database_write_failure_rolls_back_backup` / `clipboard_repair_process_death_rolls_back_on_reopen` / `clipboard_repair_blocks_monitor_until_commit_with_resume` | 修复事务性：故障注入后不留半修复状态、备份回滚、进程中途死亡后重开仍回滚、提交前监控被门控 |
| `src-tauri/src/db/mod.rs` | `clipboard_fresh_install_seeds_defaults_and_marks_origin` / `clipboard_missing_config_never_reenables_across_restarts` / `clipboard_partial_missing_is_not_filled_on_restart` / `clipboard_user_disabled_survives_key_loss_and_repair_only` / `clipboard_repair_missing_switch_is_conservative` | 缺失键策略：全新安装标记来源、缺键跨重启不自动开启、缺键不被静默补齐、用户关闭在键丢失与「仅修复」后仍保持关闭、缺失开关按保守值处理 |

原始输出：`docs/clipboard/evidence/gate-*-20261030-2221.log`、
`gates-fourth-round-20261030-2221.md`、`p2-06-focus-tests-fourth-round-20261030.log`、
`p1-03-mixed-paste-20261030-235050-76869ab9.json`、
`release-build-fourth-round-20261030-2305.log`。

### 0.0 v0.6 双视觉主题汇总（2026-10-30）

> 本节记录的是 v0.6 **双视觉主题**子版本当时的验收数据（已被后续的 UI 交互精修取代）；
> 当前最新数据见上方 [0.0.1](#001-v06-全局-uiux-交互精修与剪贴板侧边栏整合2026-10-30) 一节。

| 检查 | 结果 |
|---|---|
| `npx tsc --noEmit` | 通过（0 错误） |
| `npx vitest run` | **23 文件 / 166 测试通过**（v0.5 的 21 文件 / 133 项 + 新增 theme / useSettingsStore / FullView 三个文件共 13 项） |
| `cargo test --release` | 通过（lib + 集成；真机验收工具按惯例 ignored） |
| `npm run build` | 通过（478.09 kB JS / 94.72 kB CSS） |
| `npm run tauri build -- --no-bundle` | 通过（Release 可执行文件产出；注意必须用该命令，裸 `cargo build --release` 会漏 `custom-protocol` 特性导致启动即退出） |
| `node scripts/visual-themes.mjs` | 18 场景全部通过：0 横向溢出、关键元素无越界、0 运行期错误 |
| `node scripts/theme-perf.mjs` | 空闲 3 s 主线程 6.4–8.9 ms、布局 0 次、`backdrop-filter` 0 个、常驻动画 1 个、主题切换 20 次 29–63 ms |
| 原生窗口取证（`scripts/native-verify.ps1` + `scripts/check-corners.py`） | ❌ **原结论已撤回**：旧采集的 `region_probe=00001` / `diff = 0.0` 不能证明圆角正确；受控背景复测为 FAIL，修复后验收因会话锁定 UNVERIFIED。见 [12 文档](ui-themes/12-v06-window-corners.md) |
| 未验证 | Windows 10 真机、100%/150% DPI、Dev 模式、拖动/贴边/托盘交互回归、长时间常驻资源曲线 |

详见 [视觉主题专项文档](ui-themes/05-test-plan.md) 与
[视觉验收](ui-themes/07-visual-acceptance.md)。

### 0.0.3 复验轮：真实 Agent 自动接入 / 异常退出与故障注入 / 内存归因（2026-10-30 23:00→）

> 完整结论见 [PERFORMANCE_FINAL_ACCEPTANCE.md](PERFORMANCE_FINAL_ACCEPTANCE.md) §14；
> 方法学见 [PERFORMANCE_TESTING.md](PERFORMANCE_TESTING.md) §10。
> **每条结论绑定被测二进制 sha256，不与历史数据混用。**

| 验收项 | 结果 | 证据 |
|---|---|---|
| 真实 Agent 自动接入（≥3） | **PASS** — codex 0→3 事件、DeepSeek Harness 0→2、OpenCode 0→3，均为 Agent **自身会话**自动产生，状态 running→completed；三者 `verified=1` / `transport_verified=1` | `performance/results/AGENT-agent-integration-20261030-233909.json` |
| Hook 非阻塞 | 40 次调用 p50 38ms / p95 74ms / p99 91ms / max 91ms，0 错误；残留 Hook 进程 0 | 同上 |
| 状态更新延迟 | codex p50 159.0ms、DSH p50 267.9ms、OpenCode p50 318.7ms | 同上 |
| 多 Agent 隔离 | 三个 Agent 会话 ID / 来源 / 通道互相独立，事件互不串台 | 同上 |
| 用户配置不被破坏 | 卸载后第三方 dependency/bundle 全部保留（`third_party_kept=true`）；全程未写入真实用户 Agent 配置目录 | 同上 |
| DSH 适配器修复 | 此前是「功能空操作」（插件写在 `~/.dsh/plugins/`，宿主不加载）→ 改为真正的 **profile bundle** 安装；新增 6 个单元测试；迁移 v14 修正来源说明 | `src-tauri/src/agents/dsh.rs`、`src-tauri/src/db/mod.rs` |
| 异常退出（真实 `taskkill /F`） | **PASS** — 投递 175 条/接受 174；强杀前已提交 168 条，重启后仍 168 条；0 重复 `event_id`；`integrity_check=ok` | `performance/results/FAULT-fault-injection-20261030-235312.json` |
| 写库失败落盘暂存 + 损坏暂存隔离 + 幂等重放 | **PASS** — 6 次写入全部 HTTP 500 且 `retryable=true`；生成 6 个 spool；重启后损坏文件隔离到 `corrupt/`，5 个完整文件重放 5/5、0 重复 | 同上 |
| 恢复中断强杀 | **PASS** — `journal_state=committing` 时强杀，重启后 journal 正确判定并清理；60,000 行前后一致 | 同上 |
| 恢复期间文件被独占锁 | **PASS** — 恢复整体失败（rc=1，`disk I/O error`），事件数不变，未留 journal，`integrity_check=ok` | 同上 |
| HTTP + 文件同事件幂等 | **PASS** — 同一 `event_id` DB 中恰好 1 行 | 同上 |
| 卷级磁盘写满 | **NOT TESTED** — `fltmc` 探测 `0x80070005`（会话未提升）；按隔离要求不对真实卷写满；等价场景 E1/E2 与 2 个 Rust 回滚测试已覆盖 | 同上 |
| 内存 A–F 归因 | **进行中** — 插桩（Rust 堆 live/peak、Tokio 存活任务、SQLite WAL/页数、线程/句柄、系统 Committed）已就位 | `performance/results/DIAG-[A-F]-*.jsonl` |

**如实披露的数据可靠性边界**：F1/F2 中 174 条被接受、168 条已提交，**差额 6 条随强杀丢失**
（尚未落库、只在内存里的事件）。任务书明确不允许为未持久化的内存事件承诺断电零丢失，
此处如实记录，不粉饰。

**过程中修正的两处验收脚本自身缺陷**（不影响产品结论，但会让结论不可信，必须保留修复）：
`db_query()` 缺参数位导致 F3 抛 `TypeError`；场景异常导致隔离实例残留、其**免鉴权**的
`/api/v1/health` 替后续场景应答造成静默串台（曾让 F3/F6 在不同轮次给出相反结论）。
修复：实例启动后额外用带 token 的 `/api/v1/stats` 确认应答者身份；场景之间与 `finally`
强制回收实例；运行前检查端口占用。

### 0.0.4 第五轮：五臂长跑与门禁复跑（2026-10-30 23:53 → 10-31 09:44）

> 被测 release 二进制：15,603,200 B，`sha256=fb5e0eef708ff3e7193e5094f703d81f35ebbf422e6445fed61efdb718e27378`
> （2026-10-30 23:50 由 `cargo build --bins --features tauri/custom-protocol --release` 构建，
> **MSVC 工具链**，产物含 `task_dock.pdb`）。每条结论绑定该二进制，不与历史采样混用。
> 方法学见 [PERFORMANCE_TESTING.md](PERFORMANCE_TESTING.md) §10.5，完整结论见
> [V05_FINAL_ACCEPTANCE.md](V05_FINAL_ACCEPTANCE.md) §5.5。

**五臂内存链**（20 事件/秒，隔离数据目录，`task-dock-acc9.exe` 改名副本）：

| 臂 | 样本 | Private 首→末 | 关键结果 | 自退 |
|---|---|---|---|---|
| N1 负载 + 通知开（480 s + 90 s） | 97 | 41.3→49.1 MB | 9,616 事件 / 0 丢弃；通知 45/45 | 无 |
| N2 负载 + 通知关（480 s + 90 s） | 59 | 9.0→13.6 MB | 9,604 事件 / 0 丢弃 | 无 |
| N3 空闲（480 s + 90 s） | 51 | 8.3→8.2 MB | 基线平 | 无 |
| C UI+HTTP 30 min（+120 s） | 188 | 9.1→17.8 MB | 36,070 收 / 15,665 提交 / 20,405 合并 / **0 丢弃**；分段斜率 +0.218 → +0.066 → **0.000 MB/min**（末 116 s 恒定） | 无 |
| E 10 min 负载 + 30 min 空闲 | 255 | 11.9→18.9→19.3 MB | 11,914 事件；通知 55/55；负载 +0.542、空闲 +0.0028 → −0.0275 MB/min | 无 |

**归因**：通知路径 N1−N2 = **+3.2 MB / 10 min（45 条 → ≈72.8 KB/条）**；接入路径 N2−N3 =
**+4.7 MB / 10 min（≈9,600 事件 → ≈0.49 KB/事件）**；基线 −0.1 MB。N1 的 `live_bytes` 仅 +0.038 MB
（`private_minus_live = 7.76 MB`）⇒ **不是 Rust 堆泄漏**，是分配器保留 / 原生内存（SQLite 页缓存与 WAL、
COM/GDI、线程栈）。通知开启本身带 ≈30 MB / 9 线程 / ≈300 句柄的 WinRT toast + COM 固定开销。
结论只能表述为「**未观察到泄漏型增长**、负载段出现平台期、空闲段不增长」，不能表述为「已证明无泄漏」。

证据：`docs/performance/results/` 下 `DIAG-{N1,N2,N3,C,E}-*.jsonl`、`MEM-CHAIN-v05r5-20261030-2353.log`、
`MEM-ATTRIBUTION-v05r5.json`（单文档 UTF-8）、`WINDOWS-{C,E}-*.json`（分段窗口与斜率）。

**门禁复跑**（前两次失败原样保留）：

| 轮次 | 时间 | 检查 | 结果 | Exit | 日志（`clipboard/evidence/`） |
|---|---|---|---|---|---|
| 1 | 09:07→09:15 | test-all / perf-clipboard | **失败**：`--manifest-path` 从仓库根调用绕过 `src-tauri/rust-toolchain.toml` → GNU ld `export ordinal too large`（装置缺陷 #16） | 101 | `gate-test-all-20261031-0907.log`、`gate-perf-clipboard-20261031-0907.log` |
| 2 | 09:21→09:28 | test-all / perf-clipboard | **失败**：D: 盘写满（0.03 GB），`LNK1201` / `os error 112`（装置缺陷 #18） | 101 | `gate-test-all-20261031-0921.log`、`gate-perf-clipboard-20261031-0921.log` |
| 3 | 09:29→09:33 | `cargo test --all --no-fail-fast` | lib **472 passed / 3 failed / 3 ignored**；其余目标通过（`inbox_processes` 1 passed） | 101 | `gate-test-all-20261031-0929.log` |
| 3 | 09:43→09:44 | `cargo test --lib -- --skip <3 个前台聚焦用例>` | **474 passed / 0 failed / 3 ignored / 3 filtered out** | 0 | `gate-test-all-filtered-20261031-0943.log` |
| 3 | 09:33→09:41 | `cargo test --release --test clipboard_perf -- --ignored --nocapture` | **2 passed / 0 failed**（34.82 s） | 0 | `gate-perf-clipboard-20261031-0929.log` |

3 个失败用例全部是 `navigation::router` 前台聚焦测试，报错 `foreground-denied`（当时桌面前台是
Geek Uninstaller 窗口，Windows 前台锁不允许后台进程抢占）→ **ENVIRONMENT-BLOCKED**。
同一组用例在第四轮安静桌面上逐条通过（`p2-06-focus-tests-fourth-round-20261030.log`，23:34/23:35）；
本轮未改断言、未删用例、未加 `#[ignore]`。工具链与指纹见 `gate-rerun-fingerprint-20261031-0929.txt`
（MSVC 覆盖生效；开始 152 files/+6,088 → 结束 159 files/+6,479，并行会话仍在编辑，计数不作稳定值）。

**收口复跑（09:46 → 10:24，补齐前端与 release）**：

| 轮次 | 时间 | 检查 | 结果 | Exit | 日志 |
|---|---|---|---|---|---|
| 4 | 09:46→10:01 | fmt / clippy | **失败**：fmt 16 处差异；clippy `needless_borrow`（`src/lib.rs:275`）。均为本次整改新增代码引入，已修复 | 1 / 101 | `gate-final-fmt-20261031-0946.log`、`gate-final-clippy-20261031-0946.log` |
| 4 | 09:51→09:53 | tsc / vitest / `npm run build` | 全通过 | 0 | `gate-final-tsc/vitest/npm-build-20261031-0946.log` |
| 5 | 10:04→10:14 | fmt / clippy | **0 / 0**（修复后重跑） | 0 | `gate-final2-fmt/clippy-20261031-1004.log` |
| 5 | 10:05→10:08 | `cargo test --all --no-fail-fast` | lib **474 passed / 3 failed / 3 ignored**（2 前台锁 + 1 偶发并发，见下） | 101 | `gate-final2-test-all-20261031-1004.log` |
| 5 | 10:07→10:08 | `cargo test --lib -- --skip <3 个前台用例>` | **474 passed / 0 failed / 3 ignored / 3 filtered out** | 0 | `gate-final2-test-filtered-20261031-1004.log` |
| 5 | 10:08→10:14 | release 构建（cwd=`src-tauri`，MSVC） | **成功**：15,799,296 B，`sha256=4fddaa06…`，6m10s | 0 | `gate-final2-release-20261031-1004.log` |
| 6 | 10:19→10:20 | fmt / clippy / test-all / perf | fmt 0；其余 **101**：并行会话 v0.6 编辑使工作区不可编译（`window_shape.rs` 等 11 处错误）→ **无效快照** | — | `gate-final3-*-20261031-1019.log` |

`agents::inbox::tests::concurrent_writers_never_exceed_capacity` 在 10:05 失败一次（`实际 11 > 上限 10`）。
随后单测连跑 20 次、整 lib 套件连跑 5 次均 **477 passed / 0 failed / 3 ignored**（10:16–10:18 终端输出，
未落日志文件）；用独占打开 `hook-a.json` 的探针验证 `measure()` 未漏数 → 机制未复现。
未删除用例、未放宽断言，按「负载相关偶发」列入遗留风险（`V05_FINAL_ACCEPTANCE.md` §3.5/§八）。

**补充快照（10:28→10:33，并行会话 v0.6 编辑后、非 v0.5 验收依据）**：
`cargo test --all --no-fail-fast` → **exit 0，lib 480 passed / 0 failed / 3 ignored**（`inbox_processes` 1 passed），
10:05 失败的 3 例全部通过；同轮 `fmt`/`clippy` 的失败点只在并行会话的 `context_menu.rs`、`window_shape.rs`。
日志：`gate-final4-{fmt,clippy,test-all,summary}-20261031-1028.*`。

### 0. v0.5 汇总（2026-10-30 最终复核）

| 检查 | 结果 |
|---|---|
| `cargo fmt --check` | 通过（无差异） |
| `cargo clippy --all-targets --all-features` | 通过，0 警告（16.17 s） |
| `cargo test --all-targets` | **2026-10-30 09:44 交互复跑：382 passed / 0 failed / 13 ignored**（lib 381 + inbox 进程测试 1）；**控制台闪窗修复后 10:0x 复跑：lib 380 passed / 2 failed / 3 ignored，lib 失败后 cargo 中止，集成另行执行 1 passed / 10 ignored，合并 381 passed / 2 failed / 13 ignored**（2 例为 `navigation::router` 前台聚焦测试被 Windows 前台锁拒绝，环境性失败，断言未改）；更早 01:26 锁屏会话 302 passed / 2 failed / 11 ignored。三次结果都保留，见 §4 |
| `npx tsc --noEmit` | 通过 |
| `npx vitest run` | 21 文件 / 133 测试通过（55.44 s） |
| `npm run build` | 通过（467.06 kB JS / 68.51 kB CSS；gzip 139.65 / 10.96 kB） |
| `npm run tauri build`（release） | 通过，release 编译 5m19s（首次）/ 4m53s（控制台闪窗修复后重建，10:10）；NSIS 4.17 MiB / MSI 6.37 MiB |
| 100k 规模备份/恢复 | 通过：最终源码 backup 571ms / 61,877,483 B；restore 5,019ms；25 表逐行一致、500 资产/2 归档 SHA 一致；恢复峰值 WS 619.0MB（非流式，见 §4）**（2026-11-04 更正：注册表已扩到 43 表，恢复改为行落盘流式，峰值 54.9MB，见 §0.1）** |
| 恢复原子性故障矩阵 | 21 个恢复测试全部通过（含数据库已提交但归档失败回滚、崩溃续跑、权限/磁盘满/文件锁、旧备份保留扩展模块） |
| 退出超时事件恢复 | 17 个 pipeline 退出/暂存测试 + 6 个 spool 测试通过（3000 条跨队列与合并缓冲、500 条排空、HTTP 在途、暂存失败如实报告、重启幂等重放） |
| 控制台闪窗修复 | `winproc::hidden()` + `CREATE_NO_WINDOW`；新增单元测试通过；隔离实例 `--agentctl scan` 采样 201 次控制台工具进程，0 个可见窗口句柄 |
| 剪贴板真机/性能 | 2/2 通过：列表 p95 2.364 ms、200 张 1080p 入库 6.984 s（预算 8 s）、配额 30.21 MB（预算 32 MB） |
| 真机验收 | **46/46 PASS（2026-10-29 历史证据，本轮未重跑）**（`clipboard/evidence/acceptance-final13.log`） |
| 第三方应用矩阵 | **5/5 PASS（历史）**；微信 ENVIRONMENT BLOCKED、Agent NOT VERIFIED |

**2026-10-30 16:15→16:47 追加复跑（P0/P1 综合整改后，不改写上表任何历史数值）**：

| 检查 | 结果 | 退出码 | 日志 |
|---|---|---|---|
| `cargo test --all --no-fail-fast` | **lib 441 passed / 0 failed / 3 ignored**（17.99 s）；`inbox_processes` 1 passed；`actions_perf`/`clipboard_perf`/`ingest_perf`/`real_backup_restore`/`real_clipboard` 为真机/性能工具（ignored） | 0 | `clipboard/evidence/gate-rust-all-20261030-1615.log` |
| `cargo clippy --all-targets --all-features -- -D warnings` | 首两次失败（共 6 处：未用变量、恒等乘法、多余 `as`、两处嵌套 `format!`、`Default::default()` 后逐字段赋值）→ 逐条修根因后 **0 警告** | 101 → 0 | `gate-fmt-clippy-20261030-1620.log`、`gate-clippy-test-20261030-1625.log` |
| `cargo fmt --all -- --check` | 无差异 | 0 | `gate-fmt-20261030-1700.log` |
| `npm run build` | `✓ built in 10.73s`；js 478.09 kB / css 94.72 kB | 0 | `release-build-accept-20261030-161144.log` |
| `npx vitest run` | **23 文件 / 164 用例通过**（Duration 37.64s） | 0 | `gate-npmtest-20261030-1630.log` |
| Windows Release 构建 | `Finished release in 8m 08s` → `target-accept/release/task-dock.exe`（15,515,136 B，16:20） | 0 | `release-build-accept-20261030-161144.log` |
| 真实桌面图文混合粘贴验收 | **PASS 52 / FAIL 0 / BLOCKED 0**（含「剪贴板已恢复为粘贴前哨兵」15/15 采样、序列号全程一致、DOM 图/图/文/图、三图像素级 Alpha=255）；另有 1 轮 2 条 FAIL（断言写法问题）与 1 轮 EXIT=3（隔离实例被外部终止）完整保留 | 1 / 3 / 0 | `p1-03-mixed-paste-run-1635-console.log`、`…-1700-console.log`、`…-1710-console.log` + `p1-03-mixed-paste-20261030-164201-c07922a9.json` |
| `TD_REAL_CLIPBOARD=1 cargo test --test real_clipboard -- --ignored --nocapture` | **3 passed / 0 failed**（真实剪贴板 4 项分组顺序、逐条写入回读、全透明图、CF_HDROP、富文本、自写去重、用户原剪贴板恢复） | 0 | `gate-real-clipboard-20261030-1715.log` |
| `cargo test --lib navigation::router` | **10 passed / 0 failed**——上表 10:0x 会话里被前台锁拒绝的 2 例（`launch_disallowed_reports_failure_or_focus_only`、`notepad_launch_focuses_existing_window_of_owned_process`）本轮真实通过 | 0 | 同上 |
| `npm run tauri build`（安装包） | **本轮未执行**：`target-accept/release/bundle/` 的 NSIS/MSI 仍是 10-29 00:42/00:43 产物，不代表本轮源码；升级迁移与安装/卸载因此维持「未验证」 | — | — |

**如实披露**：16:05 前后两次 `npm test` 各出现 2 例 5000 ms 超时（`TasksPanel 筛选交互` 等 jsdom 用例），
当时同机正在编译 release；空闲复跑 23 文件 / 164 用例全绿。未删除用例、未放宽断言、未调大超时阈值。
完整判定见 `docs/V05_FINAL_ACCEPTANCE.md`，过程记录见 `docs/V05_COMPREHENSIVE_REMEDIATION.md`。

**2026-10-30 18:08→18:56 第二轮追加复跑（第二轮补漏修复之后，不改写上方任何历史数值）**：

第二轮补了五处（历史分页失同步、行动中心分页竞态、压测数据审计无前端入口、调度器提醒绕过限频、
性能夹具期望值算错），因此门禁全部重跑，并新增两个迁移相关的测试。

| 检查 | 结果 | 退出码 | 日志 |
|---|---|---|---|
| `cargo fmt --all -- --check` | **首次失败**（新增代码有 2 处格式差异）→ `cargo fmt --all` 后复验无差异 | 1 → 0 | `clipboard/evidence/gate-rust-final-20261030-1832.log`、`…-1836.log`、`…-1855.log` |
| `cargo clippy --all-targets --all-features -- -D warnings` | 0 警告 | 0 | 同上 |
| `cargo test --all --no-fail-fast` | **lib 445 passed / 0 failed / 3 ignored**（22.11 s；第一轮 441 → 第二轮补 3 个 notify 用例 → 445 再补 1 个 v11→v13 迁移升级用例）；`inbox_processes` 1 passed；新增真机工具 `real_upgrade`（默认 ignored） | 0 | `gate-rust-final-20261030-1855.log` |
| `npm test`（vitest） | **23 文件 / 166 用例通过**（Duration 37.44s；第一轮 164） | 0 | `gate-npm-final-20261030-1842.log` |
| `npm run build` + `npx tsc --noEmit` | `✓ built in 7.84s`（js 481.35 kB / css 94.72 kB）；tsc 无错误 | 0 | 同上 |
| `cargo test --release --test actions_perf -- --ignored --nocapture` | **首次失败**（全局筛选总数 42 ≠ 夹具期望 40，根因在夹具公式）→ 修正期望值后通过：p50 2.99 ms · **p95 3.22 ms** · max 3.23 ms（预算 p95 ≤ 60 ms） | 101 → 0 | `perf-actions-release-20261030-180830.log`（失败轮原样保留）、`…-1813.log` |
| `cargo test --release --test clipboard_perf -- --ignored --nocapture` | **2 passed / 0 failed**：`insert_avg 0.097 ms`、`list80 p95 3.416 ms`、`count p95 0.013 ms`、`search_miss p95 0.839 ms`、`thumb max 8.653 ms`、`png_encode 105.81 ms` / `png_decode 15.47 ms`、`rgba_to_dib 5.49 ms` / `dib_to_rgba 5.73 ms` | 0 | `perf-clipboard-release-20261030-1819.log` |
| `npm run tauri build`（**安装包，本轮首次用当前源码执行**） | **EXIT=0**：release exe 15,531,520 B；**NSIS `Task Dock_0.5.0_x64-setup.exe` 4,493,352 B**；**MSI `Task Dock_0.5.0_x64_en-US.msi` 6,840,320 B**（均 18:44）。**未执行实际安装→升级→卸载**（会改动用户机器） | 0 | `bundle-build-20261030-1841.log` |
| `TD_REAL_UPGRADE_DB=<真实用户库 v11 副本> cargo test --test real_upgrade -- --ignored --nocapture` | **ok**：version 11 → 13；8,734 事件 / 36 会话 / 248 轮次 / 310 通知行数无减少；外键零违规；`integrity_check=ok`；回填把 6 个 `taskdock-selftest-` 会话及其 12 事件/12 轮次/12 通知标为 `selftest`，其余保持 `real`；重复打开不重复推进版本 | 0 | `gate-real-upgrade-20261030-1855.log` |

**本轮新增的测试入口**：

- `src-tauri/src/db/mod.rs` → `v11_to_v13_upgrade_keeps_rows_and_isolates_provable_test_data`：
  建 v11 库并放入旧结构数据 → 用 `Db::open` 升级 → 断言版本推进、四张表行数不变、
  旧行默认 `real`、可证明的自测/压测数据被隔离、`bench` 来源 `category=benchmark & hidden=1`、
  v13 四个分页索引齐备、`pragma_foreign_key_check` 零违规、**重复打开不重复回填也不改写归类**。
- `src-tauri/tests/real_upgrade.rs` → `real_user_database_upgrades_without_losing_rows`（`#[ignore]`）：
  真机工具，`TD_REAL_UPGRADE_DB` 指向**真实用户库副本**；迁移只发生在副本上，用户原库只读。

剪贴板模块内 Rust 测试覆盖：分类优先级、去重哈希、45s 分组与文本穿插、
300/组上限、HTML 清洗、高置信敏感模式、来源未知保守凭据模式、排除名单 basename、
恢复不覆盖用户新内容、富文本整组顺序、DIB/PNG/缩略图/全透明归一化、CF_HTML 偏移、
HDROP 解析、资产清理与引用安全、保留期/条数上限、任务删除级联保留内容、
图片落盘失败无半行、配置损坏 fail-closed 与修复备份、HTTP header timeout 回归、
粘贴状态机（写后不重发、取消保留未处理、目标关闭/焦点失败、内容竞态、恢复失败、
续跑不重发）、监听有界队列（100/1000 事件峰值与丢弃计数）、panic 隔离。
前端 133 例（21 文件）：`useAgentsStore` 刷新调度、`useClipboardStore` 4 例、
`clipboardUi` 预检 9 例、`PastePanel` 3 例、`ClipboardDrawer` 4 例、
`AgentExportPanel` 2 例及任务/导航既有测试。

### 1. Rust 单元测试（cargo test，v0.4 记录）

```
running 111 tests
test result: ok. 111 passed; 0 failed
```

覆盖（v0.3 的 80 例之上，v0.4 新增 31 例导航相关）：
- **统一导航安全校验（4 例）**：URL 协议白名单（file:/javascript:/ms-settings:/控制字符/超长拒绝）、
  exe 路径规则（相对路径/非 exe/不存在/cmd 黑名单拒绝，notepad 通过）、
  AUMID 字符集、启动参数长度与控制字符；
- **窗口管理（5 例，真机）**：顶层窗口枚举结构校验 + exe 关联、TTL 缓存命中、
  死句柄报 WindowVanished、测试进程自解析、空输入匹配拒绝；
- **软件发现（5 例）**：分类判定（浏览器/通讯/音乐/开发）、中文应用标题提示、
  app_key 去重与空 key 拒绝、**真机扫描只产出通过安全校验的目标**、
  运行状态分级（无 GUI 测试进程不得报 HasWindow）；
- **目标持久化（6 例）**：app_key 幂等去重（含覆盖改名）、危险目标拒绝
  （相对路径/cmd/ftp/javascript/不存在文件/未知类型）、任务关联 CRUD 与默认唯一、
  未知 target_id 拒绝、exe 失效标记 unavailable、导航日志读写与清理；
- **路由（4 例）**：exe 消失如实失败（不假装跳转）、URL 执行时重校验（防库内篡改）、
  **真机 notepad 启动/唤醒（验证级别如实）**、禁启设置下只允许唤醒；
- **Agent 导航（5 例）**：未知 Agent 能力全不支持（证据标注）、非法/不存在会话 ID 拒绝、
  非白名单来源拒绝、无效目录/无工作区接口拒绝、codex 能力证据化；
- **DB 迁移 v4（1 例）**：v3→v4 新表齐备 + task_agent_links 原样保留 +
  唯一约束/CHECK 生效 + 任务删除级联清理两种关联。

### 2. 前端测试（vitest，v0.4 记录）

```
Test Files  5 passed (5)
     Tests  44 passed (44)
```

覆盖：日期标签、截止格式化、相对时间、过期判断、时长格式化、优先级标签、
datetime-local 互转、Agent 树聚合（10 例）；
**导航纯函数（7 例，v0.4）**：头像色稳定、状态徽标分级（有窗口/仅进程/未运行/失效）、
验证级别文案（进程启动 ≠ 窗口确认）、结果消息（失败带原因 / 降级必标注 / 成功不含失败字样）、
目标类型标签齐全。

### 3. 类型检查与构建

| 命令 | 结果 |
|---|---|
| `npx tsc --noEmit`（strict + noUnusedLocals） | ✅ 0 错误（v0.5 复测） |
| `npm run build`（tsc + vite build） | ✅ 通过（v0.5 最终：464.88 kB JS + 68.51 kB CSS） |
| `cargo clippy --all-targets --all-features` | ✅ 0 警告（v0.5 复测） |

### 4. 已知测试缺口（诚实记录）

- 真机剪贴板/逐项粘贴验收已完成（46/46）；微信与 Agent 类应用因环境阻塞未验证，
  详见 §六与 `clipboard/10-remediation-acceptance.md`。
- `cargo test --all-targets` 的 2 例导航前台聚焦测试在锁屏/非交互会话会被 Windows 前台锁
  拒绝置前；生产代码如实返回失败原因（不伪装成功），未放宽断言、未跳过。
  **2026-10-30 01:26 锁屏会话**：302 passed / 2 failed / 11 ignored，整体退出码非 0；
  **2026-10-30 09:44 交互会话**：382 passed / 0 failed / 13 ignored，两例通过；
  **2026-10-30 10:0x 控制台修复后复跑**：lib 380 passed / 2 failed / 3 ignored，两例再次被
  前台锁拒绝（错误信息“Windows 前台锁定拒绝了切换”）；lib 失败后 cargo 中止，集成另行执行
  1 passed / 10 ignored，合并 381 passed / 2 failed / 13 ignored。该两例与剪贴板/备份改动无关，
  未修改断言、未跳过；不能把“09:44 曾通过”写成“最终始终全部通过”。
  **2026-10-30 16:45 追加**：同机交互会话复跑 `cargo test --lib navigation::router`
  → **10 passed / 0 failed**，两例真实通过（此前挡住它们的记事本「他人已存在的单实例多标签进程」已不在）。
  **2026-11-05 追加（导航测试门禁稳定性）**：为区分「产品窗口身份竞态」与「测试依赖外部桌面状态」，
  `src-tauri/src/navigation/router.rs` 做了两处最小抽取（不改产品行为）：
  1）窗口身份判定抽成纯函数 `same_window_identity` / `explicit_window_still_present`，
     并新增纯逻辑用例 `explicit_window_identity_ignores_title_and_checks_hwnd_pid_class`
     （标题变化不算身份变化；hwnd/pid/class 任一变化必须判为已变化），可在任意桌面运行；
  2）前台用例的前置条件改为「自建记事本窗口连续两次枚举身份一致」才进入导航
     （`wait_for_stable_owned_window`），不要求系统里只有一个记事本实例；
  失败分支会先断言「产品声称身份已变化时窗口是否仍可枚举」——窗口仍在才 panic（产品缺陷），
  窗口确实被系统重建则记 `env_blocked`（环境竞态，不伪装通过、也不放宽断言）。
  **执行前提**：交互式桌面登录（非锁屏/服务会话）、允许前台置前、无其他会话正在跑同类记事本用例
  （`NOTEPAD_TEST_LOCK` 已串行化同类用例）。
  **推荐命令**：单独跑 `cargo test --lib navigation::router::tests`（在 `src-tauri/` 内）；
  整仓回归再跑 `cargo test --lib`。锁屏或前台锁拒绝时按 `ENVIRONMENT BLOCKED` 记录，不标记通过。
- **2026-10-30 16:41 追加**：上条「真机剪贴板 46/46」之外，本轮另跑 `TD_REAL_CLIPBOARD=1`
  真机套件 **3 passed / 0 failed** 与图文混合粘贴 GUI 验收 **52/52 PASS**；
  微信/Office/Word 与 Agent 类应用接收在本轮**仍未复跑**（矩阵脚本从未入库，见
  `docs/V05_FINAL_ACCEPTANCE.md` 第六节 C.2）。
- **恢复侧内存**：100k 事件 + 10k 通知 + 5k 剪贴板条目的 61.9MB bundle，恢复进程观测
  峰值 WS **619.0MB**（备份侧约 27.4MB）。备份是流式写入，但恢复读取仍把表行
  materialize 为 JSON 与强类型行；不满足“恢复也常量内存”的理想目标，未虚报为 PASS。
  数据正确性、外键、资产/归档 SHA 与崩溃回滚均通过；详见
  `performance/results/V05-SCALE-100K-FINAL-20261030.json`。
- WebView2 真机帧率、多显示器/DPI 组合、真实监听 observed/captured/dropped 仍未测量；
  30 分钟空闲资源、95 秒 Agent 并发、1000+ 历史/大分组滚动已由 release 真机采样覆盖
  （`clipboard/evidence/perf-*-20261030.json`）。后端 30 分钟长稳见 §一.5。
  **2026-10-30 最终 Release 整桌面 30 分钟已完成**（36,000 事件 0 失败、队列峰值 20/1,024、
  HTTP p95 268.63ms）；但主进程 private 11.4→95.1MB 持续增长、停止负载后未回落，
  内存泄漏尚未定位，不能写成“30 分钟无泄漏”。
- 图片/文件粘贴到图形界面应用未验证（仅记事本拒绝图片时如实报告）；修复后的图文混合
  像素级复验仍为 ENVIRONMENT BLOCKED，不能算通过。
  → **2026-10-30 16:41 更新（原文保留作历史）**：工作站解锁后已用 16:20 release 二进制完成该复验，
  **52/52 PASS**（DOM 顺序图/图/文/图、三图 Alpha=255 与 RGB 逐点断言、恢复哨兵 15/15 命中），
  见 §0 追加表与 `clipboard/11-final-release-acceptance.md` §4.6；
  但「图形界面应用矩阵」仍只在 Edge contenteditable 一个目标上通过，记事本/Word/微信等未复跑。
- 安装/卸载/签名未验证。
- ESLint：仓库无配置文件，`npm run lint` 不存在，未伪造 lint 结果。
- 前端既有测试在 CPU 满载并行编译时出现过 3 例 5 s 超时；本次全量通过（未改阈值）。
- v0.3 记录的两项缺口（AgentHub::ingest 集成测试、前端组件 UI 测试）中，
  前端已引入 testing-library 并补充组件测试；AgentHub 集成测试仍缺。

### 5. v0.5 性能验收（实测摘要，详见 [最终验收](PERFORMANCE_FINAL_ACCEPTANCE.md) 与 PERFORMANCE_ACCEPTANCE_REPORT.md）

| 场景 | 实测 | 判定 |
|---|---|---|
| 持续吞吐（10 Agent × 50/s × 600s） | 300,000 条 = **499.72 事件/秒**，关键 30,000/30,000 | PASS |
| 高并发（40 Agent × 50/s × 60s） | **1,886.32 事件/秒**，队列 1024/1024，1,195 次可重试拒绝，零丢失 | PASS |
| 200 事件/秒突发（60s） | 12,000 条 = 198.1/s，关键 1,200/1,200 | PASS |
| 持续过载与恢复（队列 64） | 8,579 次显式拒绝，关键 1,600/1,600 落库，`recovery_ok` | PASS |
| 单批落库 p95 | 45.8ms（A1）/ 118.9ms（A2）/ 14.1ms（B）/ 57.9ms（C） | PASS |
| 基线对比（5,000 事件） | 新管线 1,065ms vs 旧 21,556ms → **20.24×** | PASS |
| 行动中心查询 p95（600 事件） | 3.6ms | PASS |
| 剪贴板 300 条历史列表 p95 | 0.96 / 1.11ms（80 / 200 行） | PASS |
| 200 张连续截图入库+分组+配额 | 4.22s，磁盘 30.2MB（配额 32MB） | PASS（不含 PNG 采集编码） |
| 前端 300 行重渲染 | 提交中位数 0.2ms，到绘制 30.5ms | PASS（preview harness） |
| 前端刷新调度 | 100 事件 → 2 次快照请求（最大并发 1） | PASS（真实模块单测） |
| 稳定性（30 分钟，4×5/s） | 36,000 条，关键 3,600/3,600；RSS +2.4MB（峰值 18.0MB）；队列 12/1024 | PASS |
| 故障注入 | 坏事件隔离/幂等/乱序保护/重连 全部成立 | PASS |

已补充（2026-10-30）：真机 HTTP 全链路压测 10 Agent × 50/s × 600s（300,000 条，
499.69/s，关键 30,000/30,000，p95 184.39ms）与 200/s × 60s（12,000 条，关键 1,200/1,200）；
30 分钟整桌面资源采样（主进程 + WebView2 进程树 + 其他 Agent，36,000 条、0 丢弃）；
100k 备份/恢复。该轮**应用层内存未通过**：主进程 private 11.4→95.1MB 持续增长、
停止负载后未回落，根因未定位，不记为“内存稳定”；真实 Agent 只验证安装发现与 Hook CLI
协议投递，实时会话未验证。仍未执行：WebView2 逐帧帧率、真实监听事件率、修复后图文混合
GUI 复验（锁屏阻塞）、磁盘写满真机注入与强杀/断电物理恢复。

## 二、端到端运行验证（真实运行，非模拟冒充）

以下在 Windows 11 上真实运行 `target/debug/task-dock.exe` 完成：

### 1. 应用启动（冒烟测试）

```
INFO task_dock_lib::db: 数据库迁移至 v1
INFO task_dock_lib::agents::mock: Mock Adapter 启动（模拟状态源）
INFO task_dock_lib::scheduler: 提醒调度引擎启动（1s 粒度）
INFO task_dock_lib::agents::file_drop: 文件投递 Adapter 启动，监听目录 ...\agent-inbox
INFO task_dock_lib::commands::data: 启动自动备份完成: ...\backups\backup-20261025-162633.json
INFO task_dock_lib: Task Dock 启动完成（数据目录: ...）
INFO task_dock_lib::agents::http_ingest: 本地 HTTP 接入监听 127.0.0.1:47821
INFO task_dock_lib::agents::mock: [模拟] 会话开始 mock-sess-... (重构登录模块)
INFO task_dock_lib::agents::mock: [模拟] 会话结束 mock-sess-... outcome=completed
```

窗口持续运行 170 秒无崩溃；Mock 会话按 30 秒周期完整走完 running → completed 生命周期。

### 2. HTTP 接入端点（curl 实测）

| 用例 | 请求 | 结果 |
|---|---|---|
| 健康检查 | `GET /api/v1/health` | ✅ 200 `{"ok":true}` |
| 错误令牌 | `POST /api/v1/events`（Bearer wrong-token） | ✅ 401 unauthorized |
| 合法事件 | 正确令牌 + codex running 事件 | ✅ 200 `{"accepted":1}` |
| 未注册来源 | 正确令牌 + source_id=unknown-source | ✅ 422 event rejected |
| 日志脱敏 | 日志仅含方法/路径/状态/对端/耗时 | ✅ 无请求体 |

### 3. 文件投递通道（实测）

| 用例 | 结果 |
|---|---|
| mock 源事件文件 | ✅ 已处理并删除 |
| 已禁用源（qoder）事件文件 | ✅ 正确拒绝（来源已禁用）并移入 failed/ |
| waiting + pending_items 事件 | ✅ 正常进入状态机 |

### 4. Release 安装包（已验证）

```
npm run tauri build   → EXIT=0（20m33s，含 WiX 下载）
Finished 2 bundles at:
  bundle/nsis/Task Dock_0.1.0_x64-setup.exe (2.42 MiB)
  bundle/msi/Task Dock_0.1.0_x64_en-US.msi  (3.30 MiB)
```
release exe 直接运行验证：进程稳定、全部适配器启动、`GET /api/v1/health` 返回 200。
安装包已归档至仓库 `release/` 目录（未签名，首次运行需「更多信息 → 仍要运行」）。

### 5. 单实例保护（实测）

首个实例运行中，再启动同一个 exe：

| 用例 | 操作 | 结果 |
|---|---|---|
| 重复启动 | 已有实例运行时再启动一次 | ✅ 第二进程立即退出（EXIT=0），进程数保持 1 |
| 窗口聚焦 | 已有实例窗口处于隐藏状态时再启动 | ✅ 已有实例窗口显示并获得焦点 |
| 端口独占 | 重复启动后 `GET /api/v1/health` | ✅ 仍 200，未出现双绑定/绑定失败 |
| 托盘图标 | 观察通知区域 | ✅ 始终 1 个图标 |

### 6. 修复记录（测试驱动发现的问题）

1. Tauri v2 事件回调为单参数（`on_window_event`）；
2. `tauri_plugin_autostart` 方法名为 `autolaunch()` 而非 `autostart()`；
3. 主线程直接 `tokio::spawn` 无 reactor → 改 `tauri::async_runtime::spawn`；
4. 前端 invoke 参数名需 snake_case（Tauri v2 不做驼峰转换）；
5. NLP：裸时刻 1-6 点按下午、今晚 +12、无日期默认今天、周一至周五的周前缀；
6. 重复规则：月度先查当月；SQL 占位符编号唯一化；
7. `formatRelative` 单位阈值错误（30 分钟显示为 1 小时）。
8. **缺少单实例保护**：重复启动会多开进程 → 抢占 47821 端口、通知区域出现多个托盘图标，
   非正常结束的实例还会留下「幽灵图标」。已接入 `tauri-plugin-single-instance`，
   并放在 `Builder` 的**第一个**插件位置（插件按注册顺序初始化，必须早于建库/绑端口/建托盘）。

## 三、明确未验证项（不冒充完成）

| 项 | 状态 | 说明 |
|---|---|---|
| **Codex 真实接入** | ⚠️ 未验证 | 钩子安装器已实现，但本机无 Codex CLI 安装，未经真实 Codex 环境联调 |
| **Qoder / WorkBuddy 官方接口** | ⚠️ 未验证 | 未找到公开官方状态接口；当前为 stub 来源（UI 标注「未验证」），可走通用接入 |
| **Codex App Server** | ⬜ 未实现 | 路线已评估并记录在 docs/AGENT_ADAPTERS.md，列入 v0.2 |
| **休眠/唤醒补偿** | ⚠️ 未经真实休眠 | 按挂钟每秒比对的设计；休眠恢复后到期提醒会补触发（逻辑已验证，未做真实休眠测试） |
| **Windows 通知** | ⚠️ 未经真实弹窗 | 通知插件调用路径已通（Mock 完成时会触发）；未截图验证 toast 样式 |
| **安装包** | ✅ 已构建 | `release/Task Dock_0.1.0_x64-setup.exe`（NSIS 2.42 MiB）与 `release/Task Dock_0.1.0_x64_en-US.msi`（3.30 MiB）；release exe 已验证可启动、HTTP 端点 200 |
| **UI 视觉细节** | ⚠️ 未走查 | 严格类型 + 构建通过 + 运行无报错；未经人工视觉走查 |

## 四、复现命令

```bash
npm test                              # 前端 133 例（21 文件）
cd src-tauri && cargo test            # lib 380 通过 + 2 前台锁环境失败 + 3 ignored；集成 1 通过 + 10 ignored
cargo test --lib commands::restore::tests -- --nocapture   # 恢复原子性 21 例
$env:TASK_DOCK_SCALE_TEST="1"
cargo test --release --lib \
  commands::backup::tests::full_backup_100k_events_10k_notifications_roundtrip \
  -- --nocapture            # 100k 规模备份/恢复（约 11s 测试体，构建另计；未设置开关时快速跳过）
cd ..                                 # 回到仓库根后再跑前端构建
npm run build                         # tsc + vite
npm run tauri build                   # 安装包
```

## 五、v0.4 统一导航真机验收（2026-10-26，Computer Use 驱动）

> 方法：正式版 exe（custom-protocol 构建）+ Windows UIA 自动化逐场景操作，所有结论有
> **数据库审计记录或进程实测**佐证；UI toast 瞬时不过记录的以 navigation_log 为准。
> 验收数据已清理，Agent 历史与设置未触碰。

### 场景结果

| 场景 | 操作 | 结果 | 证据 |
|---|---|---|---|
| 快速添加 | UIA 输入「验收演示：打开记事本」→ 创建 | ✅ Toast「已创建」+ 列表/计数更新 | UIA 树 |
| 应用选择器 | 编辑器「添加目标…」→ 搜索/空态/分类 | ✅ 打开正常；notepad 无 Win32 安装记录为真实结果（Win11 为商店应用） | UIA 树 |
| 窗口选择器 | 「从当前运行的窗口选择…」 | ✅ 列出 Chrome/ZCode/Task Dock 窗口，含标题+exe 身份 | UIA 树 |
| 手动登记 EXE | 「手动添加」C:\Windows
otepad.exe | ✅ 目标落库 → 任务关联落库 → 编辑器条目（上移/下移/默认/解除）→ 任务卡图标 | DB: navigation_targets + task_navigation_targets |
| L1 启动 | 点击任务卡「打开 记事本」 | ✅ Notepad.exe 进程真实启动（PID 102752）；**verification_level=process-spawned**（Win11 记事本 UWP 化，窗口在 ApplicationFrameHost 名下，不谎报 window-confirmed） | DB 日志 + tasklist |
| L2 唤醒 | 点击「打开 02_插件与工具生态」（Chrome 已运行） | ✅ **window-confirmed**：前台句柄核实成功；重复点击复用现有窗口 | DB 日志（focus_window/success=1） |
| 已运行复用 | 再次点击 Chrome 目标 | ✅ 不重复启动，唤醒现有窗口 | DB use_count 递增 |
| 工作区启动 | 任务卡「打开工作区」→ 启动全部（2 目标） | ✅ 顺序执行、逐项状态（等待→启动中→结果）、Chrome window-confirmed + notepad process-spawned | DB 日志 2 条 + use_count |
| Agent 树按钮 | 「全部」筛选展开 8 个来源 | ✅ 本机未装的 7 个 Agent「打开应用」按钮全部 **disabled**（证据化 not-installed） | UIA 树 |
| 会话跳转 | bridge 来源 v04-smoke-2 会话点跳转 | ✅ 诚实拒绝：success=0「该 Agent 无已知窗口身份」（纯数据通道不冒充可用） | DB 日志（resume_session/0） |
| 应用管理 | 设置页「应用与快捷方式」 | ✅ 导航偏好 6 项控件 / 已保存目标（收藏·隐藏·测试跳转·删除）/ 最近导航记录（含失败原因） | UIA 树 |
| 审计闭环 | — | ✅ use_count/last_used_at/navigation_log 全部正确落库 | DB |

### 验收发现并当场修复的缺陷（4 个，全部已修复并回归）

| # | 级别 | 缺陷 | 根因 | 修复 |
|---|---|---|---|---|
| 1 | P0 | 正式版扫描到开始菜单畸形 .lnk 时**整个应用退出** | `[profile.release] panic = "abort"` 使 catch_unwind 失效（单测是 debug 构建未暴露） | 移除 panic=abort（Cargo.toml 注释说明原因）；真机日志确认 5+ 个畸形 lnk 全部被隔离 |
| 2 | P0 | 打开应用选择器**前端崩溃白屏**（WebView UIA 树塌掉） | zustand v5 selector 每次渲染返回新 `Set` → 严格相等比较失败 → 无限重渲染 | AppPicker/WorkspaceLauncher 的 selector 只取稳定引用，派生集合移入 useMemo |
| 3 | P0 | 手动添加后「目标已保存但关联静默失败」 | **Tauri v2 invoke 参数只认 camelCase**：bridge 层全量 snake_case 键——required 参数报 invalid args（toast 实证 `invalid args 'taskId'`），Option 参数静默失效（v0.3 的 linkTaskAgent、快速添加时间参数等同样受累） | bridge.ts + navigation.ts 全部 invoke 键改 camelCase（约 20 处）；调用方同步 |
| 4 | P2 | 关联失败无任何 UI 提示（unhandled rejection） | ManualAddForm.onSaved 未 await async 回调 | afterPick 包 try-catch + 明确错误 toast（该提示直接定位了 #3） |

### 遗留观察

- WebView2 的 UIA 提供程序在长时间高频查询后会卡住（重启进程恢复；Chrome 无此现象）——
  影响自动化测试工具而非用户交互，记录备查。
- Win11 商店版记事本等 UWP 化应用的窗口不在自身 exe 名下 → 窗口级唤醒按设计如实降级为
  process-spawned；如需窗口级支持，后续可按 AUMID/ApplicationFrameHost 特判（列入待办）。

## 六、v0.5 智能剪贴板真机验收（2026-10-29 历史 + 2026-10-30 复核）

> 方法：隔离实例（identifier `com.taskdock.desktop.accept`、独立 appdata、CDP 9417、
> 内嵌前端 debug 构建）；真实系统剪贴板 + 真实外部窗口；每项读回来自目标应用/磁盘/
> 独立进程。原始证据：`clipboard/evidence/acceptance-final13.log`。
> **10-30 复核后最终判定为 CONDITIONAL PASS**，完整依据见
> [`clipboard/11-final-release-acceptance.md`](clipboard/11-final-release-acceptance.md)。

- 结果（2026-10-29）：**46/46 PASS**（A0、B1–B17 及 b 补充项、C1–C12、D1–D5、
  E1、F1、G1–G2、H1–H2）。覆盖 22 个必测场景；场景与检查项对应关系见
  `clipboard/08-testing-performance.md` §三。**10-30 未重跑这 46 项**（锁屏）。
- 关键真机证据：C3 记事本真实接收 3 项且顺序正确；C5 粘贴后恢复原剪贴板；
  C10 目标关闭停止；C11 用户中途复制的新内容不被覆盖；C12 目标拒绝图片时只报
  “动作已发送”；C6 自身粘贴不产生新历史。
- 第三方矩阵（10-29）：记事本、资源管理器（CF_HDROP）、Edge 文本与 contenteditable
  富文本、VS Code（保存后磁盘读回）均 **PASS**；微信因已登录真实用户会话
  **ENVIRONMENT BLOCKED / NOT VERIFIED**；Trae CN（Agent）停在登录/引导页
  **NOT VERIFIED**。
- 10-30 新增：P0 隐私配置损坏的隔离真实运行（暂停→修复→恢复，任务设置不受影响）、
  场景 C Agent 并发（74,653 次请求 0 失败）、场景 D（1,250 条历史/大分组/滚动/
  抽屉/清理）、场景 A 30 分钟空闲采样。
- 修复前的图文混合真机记录：顺序正确但三张图 Alpha 全 0；修复 Alpha 后
  **GUI 复验被锁屏阻塞**。不把单测折算为应用层通过。
- 真机发现并修复两处 UI 缺陷：任务关联模式抽屉 z-index 低于编辑弹窗导致不可点选；
  删除确认框继承 `pointer-events:none` 导致可见但不可点击。D1/D3 回归通过。
- 未执行/阻塞：修复后图文混合复验、场景 B 连续 30 分钟真实采集、>1000 截图、
  多显示器/DPI、图片/文件粘贴到图形界面应用；微信与 Agent 应用的接收行为未验证。
- 不把格式层单元测试折算为应用层兼容性证明，也不把未验证应用写成“支持”。

## 分类胶囊（v0.7，2026-10-31）

新增/改写的用例（全部随 `npx vitest run` 执行）：

| 文件 | 覆盖 |
|---|---|
| `src/lib/capsuleLayout.test.ts` | 胶囊常量契约（与 `window_shape.rs` 同步）、四边停靠位置与钳制、可见区域（物理像素）、DPI 换算、命中判定、容器补足 |
| `src/components/capsule/CapsuleDock.test.tsx` | 折叠只挂轨道、点击展开、再次点击收起、切换分类不重复展开、Esc 只收面板、徽标口径（0 不显示、waiting+failed 才计数）、四类空状态 |
| `src/components/capsule/format.test.ts` | 截止文案（逾期/今天/明天/月日）与待办排序 |
| `src/hooks/useEdgeSnap.integration.test.tsx` | 停靠贴边与撑容器、折叠/展开不改窗口几何、重启恢复、托盘唤回、拖离解除、关闭开关、候选超时、右缘停靠 |
| `src/components/SnapOverlay.test.tsx` | 仅拖拽相位渲染反馈；停靠相位不渲染覆盖层；反馈 1.2s 自动清除 |

Rust：`cargo test --lib` 覆盖 `capsule_regions`（四边 × 折叠/展开、DPI、退化钳制）与
真实（不可见）Win32 窗口上的 `SetWindowRgn`/`CombineRgn` 回读验证。

**真机验收未执行**：真实窗口的吸附手感、多显示器、DPI 125%/150%/200%、系统阴影与
透明区域未验证，不得以浏览器渲染或单测替代。详细口径见
[ui-themes/13-capsule-redesign.md](ui-themes/13-capsule-redesign.md) 与
`tmp/acceptance/capsule-redesign/report.md`。


## 停靠态可见性与启动显示门（v0.7，2026-11-02）

| 文件 | 新增覆盖 |
|---|---|
| `src/App.test.tsx` | 停靠外壳 DOM 契约：未停靠 / 折叠 / 展开 / 缺停靠边 四种状态下根节点 `is-capsule`、`.dock-app` 的 `inert`、`CapsuleDock` 挂载 |
| `src/styles-themes.test.ts` | `@layer` 顺序；`.dock-window.is-capsule` 最终规则必须落在 theme 层且清空 `background / background-image / border / box-shadow / border-radius`；`::before` 不绘制；`.dock-app` 隐藏；`.capsule-rail` 不得写矩形外观（背景/描边/阴影/圆角） |
| `src/hooks/useEdgeSnap.integration.test.tsx` | 启动显示门：无停靠记录立即放行；有记录必须**区域写入成功之后**放行且只放行一次；恢复连续失败仍放行；区域写入失败不得提前放行 |

真机口径（`tmp/acceptance/docked-window-hidden/`）：启动后用 250ms 采样
`GetWindowRgn`，任何一次都不得出现「包围盒 = 整窗」；停靠态以黑色背景截图做
区域外像素审计（`audit.py`，区域外每隔 2px 采样，要求与背景一致且无近白像素）。
2026-11-02 结果：12 张截图 0 越界；四边 × 明暗/玻璃、展开、解除、启动恢复均通过；
100%/150% DPI、Windows 10、多显示器、release 构建未验证。

## 快速捕获（v0.7，2026-11-03）

新增/改写的用例（前端随 `npx vitest run`，Rust 随 `cargo test`）：

| 文件 | 覆盖 |
|---|---|
| `src/capture/captureUtils.test.ts` | 五类型常量与未知值回落、单选组循环索引、链接识别与句末标点剥离、`suggestKind` 只建议（链接优先于时间词）、空/超长/首行标题校验、提交输入拆分（链接→url+note、`www.` 补协议）、备注截断、草稿状态机与文案、`formatClock`/`newClientId`/`formatError`；2026-11-11 增：`appendDictation`（中文直拼、ASCII 词界单空格、空片段 no-op、超限截断+overflow）、`voiceListeningMessage`（中文/回退语言/空语言） |
| `src/capture/CaptureApp.test.tsx` | 挂载同步 last_type 与空内容禁用保存、主题快照、切换类型立即保存草稿、方向键/Home/End 循环、建议不静默改类型、600ms 防抖且只展示后端确认时间、保存失败重试、失焦/`capture-flush-draft`/隐藏事件 flush、唤起恢复草稿提示、字数阈值、Ctrl+Enter 提交成功后约 500ms 隐藏、失败保留内容与同一 client_id、防重复提交、空内容拒绝、链接拆分提交、Esc 关闭、关闭按钮走 bridge、IME 组合中不提交；2026-11-11 增：语音启动/停止、临时结果只展示不写正文、定稿片段追加、错误状态回 idle、静音超时信息态、启动失败文案、关闭前停止语音、启动中取消补发停止、头部 drag-region DOM 契约（关闭按钮不参与）；2026-11-11 增：`PERMISSION_REQUIRED` 启动失败展示中文说明与「打开设置」入口、点击后调用 bridge 并提示重启 Task Dock、普通启动失败不显示该入口；录音态按钮图标由麦克风切换为暂停、idle 恢复麦克风；停止回包补发的定稿片段追加进正文、`stopping` 期间定稿事件不丢且状态事件不提前回 idle |
| `src/components/inbox/CaptureInboxPanel.test.tsx` | 加载未处理列表与类型/内容/时间渲染、筛选全部、复制（链接优先复制 URL）、转任务后移除并递减徽标、标记已处理、全部筛选下禁用处理操作、删除就地二次确认（取消/确认）、两种空态文案、加载失败重试、刷新当前筛选 |
| `src/lib/featureCatalog.test.ts` | 快速捕获登记为 implemented 且 verification 仍 unverified、能力/入口文本含独立捕获窗口/五类型/收集箱/幂等、partial 集合调整、全目录计数（2026-11-06 起为 31 = 13 implemented + 15 partial + 3 planned + 0 blocked；本行 v0.7 记录时点为 28 = 4 / 8 / 16 / 0，已被后续迭代覆盖） |
| `src/components/roadmap/FeatureRoadmapPanel.test.tsx` | partial 样例改为场景工作区、quick-capture 显示已实现横幅并给出现有入口 |

Rust：`cargo test --lib` 的 `quick_capture` 模块覆盖窗口定位（主屏居中、副屏 work_area 原点
偏移、DPI 缩放、工作区过小收缩、非法 scale 回退）、迁移 v17 建表/索引、五种类型落位、空/超长
内容拒绝且不落行、client_id 重复提交幂等（不重复建任务）、建任务失败回滚捕获行并保留草稿、
草稿保存/恢复/清空且不混入 items、标记已处理/删除/转任务、task/todo 建可查询任务、列表筛选与
limit 钳制、last_type 设置与 state。2026-11-11 增 `quick_capture::voice` 纯逻辑用例：会话结束
原因 → `idle/error` 与文案（自然结束不报错、麦克风/网络/语言失败可操作）、WinRT 结果状态分类、
状态事件载荷 camelCase 且不含正文；2026-11-11 增：隐私策略未接受（`0x80045509` /
`0x800455A0`）映射为 `PERMISSION_REQUIRED`（category permission、中文可操作文案且含重启指引），
其他引擎错误保留阶段上下文；`StartAsync` 异步失败通过 `GetResults()` 读取真实 HRESULT。

**真机验收未执行**：全局热键在真实 Windows 桌面的唤起、唤起前前台焦点恢复、DPI
125%/150%/200%、多显示器定位、置顶/任务栏层级与失焦隐藏未验证；jsdom 单测与浏览器渲染不能
替代。语音隐私恢复入口的真实 `ms-settings:privacy-speech` 打开、用户在设置中开启「在线语音
识别」以及开启后成功听写同样未验证（隔离预览只覆盖错误态与按钮调用）。停止补发的真实
时机（WinRT 是否在 `StopAsync` 中实际送出最后一句）必须真机录音验收；jsdom/预览只覆盖
前端收到补发片段后的追加与 stopping 状态机。全量 `cargo test` 本轮在 `src-tauri/target/debug/task-dock.exe` 被并行实例占用时失败
（os error 5），属环境阻塞，不作为通过证据。详细未验证项见
[quick-capture/README.md](quick-capture/README.md) 与
`tmp/acceptance/quick-capture/report.md`。

**2026-11-11 头部拖拽 / 语音输入（v0.7 增补）**：自动化只覆盖 DOM 契约、光标会话、语音状态机
与纯逻辑；**真实窗口拖动、WM_EXITSIZEMOVE 相位、麦克风录音与系统语音包必须真机验收**（通道
E/F）。隔离浏览器预览（通道 B）只验证布局与状态渲染，不代表原生窗口与系统音频。证据与未验证
项见 `tmp/acceptance/capture-drag-voice/report.md`。

## 智能日程提醒 2.0（2026-11-03）

新增/改写的用例（前端随 `npx vitest run`，Rust 随 `cargo test`）：

| 文件 | 覆盖 |
|---|---|
| `src/lib/sharedClock.test.tsx` | 页面级共享时钟：首个订阅只启动一条 1s interval、多订阅共用同一快照、最后一个退订后释放计时器 |
| `src/lib/format.test.ts` | `describeRecurrence` 旧规则语义不变 + 工作日 / 每月第 N 个 / 最后一个 / 每 N 月；`formatCountdown` >1h「时:分」、≤1h「分:秒」、到期与负值钳制 |
| `src/components/tasks/QuickReminder.test.tsx` | 预设 5/10/15/30/60 分钟、自定义时/分校验（1..1440）、创建成功 Toast 含真实提醒时间、失败弹真实错误、创建中防连点 |
| `src/components/tasks/ActiveReminders.test.tsx` | 无提醒不渲染、倒计时口径与已到期态、延后走 `snoozeReminder`、延后失败显示后端原因、重复任务不提供取消、已延后标记、卸载释放事件订阅 |
| `src/components/tasks/TaskEditorView.test.tsx` | 高级每月模式（第 N 个 / 最后一个星期X / 最后一个工作日）、规则预览、非法组合拒绝、只改标题不清空重复规则 |
| `src/components/tasks/TaskItem.test.tsx` | 任务卡下次提醒时间与延后菜单（真实命令） |
| `src/notifications/*` | 任务提醒通知操作（查看 / 稍后 / 完成）与 `ref_id` 路由 |

Rust：`cargo test` 覆盖新建 5/30 分钟提醒、到期只触发一次、延后后旧时间不再触发、撤销恢复
与旧撤销失效、重复任务延后后仍推进、每两个月真隔两月、每周多日推进、每月第二个星期一、
每月最后一个工作日、2 月 28/29 与每月 31 日、跨年边界、重启补偿、已完成/已删除不产生幽灵
通知、并发延后/取消/领取、旧库重复规则兼容（迁移 v20 升级测试）。

**真机验收未执行**：任务页快捷提醒与倒计时在真实窗口的布局/双主题/320·400 窄窗、系统通知
弹窗与通知窗口按钮、休眠唤醒后真实补触发未验证；jsdom 单测与预览截图不能替代。

## 资源管理与智能清理（2026-11-06）

- 前端定向：仓库根执行 `npx vitest run src/components/settings/ResourceCleanupSection.test.tsx src/components/settings/AudioSettings.test.tsx src/lib/settingsSections.test.ts src/components/settings/SettingsPanel.test.tsx`，4 个文件、38 个用例通过，退出码 0；最新日志 `tmp/acceptance/resource-cleaner/frontend-focused-final3.log`。
- 完整前端构建：`npm run build` 退出码 0（TypeScript 检查与 Vite 生产构建通过）；最新日志 `tmp/acceptance/resource-cleaner/frontend-build-final3.log`。
- Rust 定向测试：`resource_cleanup::tests` 15/15、Shelf maintenance gate 1/1、`fs_safety::tests` 3/3 通过，退出码均为 0；日志分别为 `rust-resource-cleanup-final3.log`、`rust-shelf-maintenance-final2.log`、`rust-fs-safety-final.log`。`audio::cache::tests` 14/14 的可复核旧日志仍为 `rust-audio--cache--tests.log`。
- junction 复测：`shelf/tests.rs` 的测试辅助函数已改用 Windows `cmd.exe /S /C` 原始命令行引号；同参数隔离临时目录 smoke 创建 junction 并保留目标哨兵通过，日志 `junction-helper-smoke.log`。Rust `cargo test --lib reparse_point -- --nocapture` 在执行用例前被共享源码编译错误阻断，退出码 101：范围外 `src-tauri/src/mcp/bridge.rs:534` 调用不支持的 `JoinHandle::is_finished`；日志 `rust-reparse-point-final.log`。旧 `orphan_` 过滤仍是 7/9（两个失败在 junction 建立），日志 `rust-orphan-.log`。
- Rust 当前集成构建受共享工作树编译错误阻断：最新测试 crate 无法越过上述范围外 MCP 错误；不修改该文件，也不把之前通过的定向过滤扩展成当前全量通过结论。
- **2026-11-06 晚更正（规划整改收尾）**：上述「编译阻断」与 junction 旧结论已被新的全量运行覆盖——19:26 `cargo test --lib` 实际执行（1367 passed / 1 failed / 4 ignored），junction 3 项通过；唯一失败 `fs_safety` 于 19:45 以独立分类目录夹具修复（`fs_safety::tests` 5/5，生产实现未改）。旧日志与结论保留，仅作历史记录。
- Windows 原生 Tauri 页面、双主题/窄窗/高 DPI 走查未执行；DOM 测试不替代原生证据。资源清理当前结论见 `tmp/acceptance/resource-cleaner/report.md`。


## 文件投递失败诊断与 v47 迁移（2026-11-12）

- 根因夹具：真实文件库先应用迁移至 v46，再重建为旧版 `shelf_file_ops`
  `CHECK (op IN ('move'))`；重新打开触发 v47 后，复制 PNG 成功、源文件保留、历史未完成
  move 日志逐字段保留（`shelf::tests::drop_copy_png_on_legacy_schema_database_is_repaired_by_v47`）。
- Rust 定向（`src-tauri`，测试二进制直接执行）：
  - `v47` 过滤 3/3 通过：旧约束修复、保行 + 重复启动、异常行整体回滚；
  - `drop_` 过滤 37/37 通过（含日志写入故障注入、托管副本移动拒绝、父/子批次、冲突策略）；
  - `privacy` 8/8、`diagnostics::` 43/43；
  - 全量 `--test-threads=1 --skip "audio::tests::"`：**1596 passed / 0 failed / 8 ignored**
    （162.61s）。`audio::tests::` 6 项在整模块运行时于
    `engine_metadata_is_truthful_and_unavailable_engine_is_structural` 处稳定 SIGSEGV
    （单独运行该用例与 `audio::tts`/`audio::voice_packs` 全部通过）；该模块属其他任务的
    未提交 WIP（`audio/tts.rs` 仅可见性改动、`quick_capture/voice.rs` 新增），本次未修改，
    记为环境/范围外阻塞，不计为通过。
- 前端：`npm run build` 退出 0（TypeScript + Vite，日志 `npm-build-final-20261112.log`）。
- 前端全量：默认 `npm test` 在低内存环境 OOM（`MarkCompactCollector ... JS heap out of memory`）；
  按低内存配方 `npx vitest run --pool=forks --poolOptions.forks.singleFork --maxWorkers=1`
  得到 **231/233 文件、3483/3487 用例通过**；2 个失败文件
  （`CapsuleDragCursor.test.tsx` 3 项、`Popover.edge.test.tsx` 1 项）单独复跑
  **2/2 文件通过**，判定为全量长跑下的环境性抖动，与本任务改动无调用关系。
- 诊断可见性：`diagnostics::tests::shelf_drop_business_failure_reaches_anomaly_list_and_operation_chain`
  断言默认异常列表（WARN+、24h）、`operation_id` 操作链、错误码筛选均命中，
  且落盘内容不含路径/文件名。
- 未验证：真实 WebView2 下「查看诊断」跳转与操作链展示、320/400 窄窗三链接排版、
  真实 Tauri 实例重启后的 v47 迁移（未对用户正式库执行迁移）。

## 暂存添加结果分级与拖放监听诊断（2026-11-12）

新增覆盖：

| 文件 | 覆盖 |
|---|---|
| `src/store/useShelfStore.test.ts` | 全成功；部分失败（validation→WARN、io/database→ERROR、integrity→CRITICAL）；全部失败复用一致真实错误码；混合错误码回退 `SHELF_ADD_FAILED`；0+0 → `SHELF_ADD_NO_INPUT`；收尾刷新失败只记 `SHELF_ADD_REFRESH_FAILED` 且不 reject；`validate→persist→finalize` 阶段推进；单批次 operation_id 一致；诊断事件不含路径/文件名 |
| `src/store/useShelfStore.addPaths.test.ts`（2026-11-13 新增，11） | 预检下沉 store 契约：全部有效成功；混合输入（预检失败+后端成功/部分失败/全失败）数量与诊断一致（total=原始数）；全部无效 → `SHELF_ADD_ALL_INVALID`（WARN/validate/不调后端/不改数据）；空数组 → `SHELF_ADD_NO_INPUT`（validate）；0/0 → `SHELF_ADD_NO_INPUT`（persist）；预检失败条目带 `category: validation`；返回 `failed` 顺序（预检在前）；单 operation_id 单终态；metadata 白名单无路径/文件名 |
| `src/lib/diagnostics.test.ts` | `OperationExtras.severity/stage` 覆盖失败终态；拖放订阅失败 WARN、同阶段 5s 去重、恢复 INFO 只写一次、只记录异常类型名、不可读异常对象也不抛 |
| `src-tauri/src/diagnostics/privacy.rs` | `added` / `failure_codes` 白名单与单事件 key 上限 |
| `src-tauri/src/diagnostics/tests.rs` | 暂存添加 WARN 汇总在默认异常列表（WARN+/24h/module=file）、operation_id 操作链、error_code 筛选中命中；metadata 经隐私过滤仍保留 `added` / `failure_codes` |
| `src-tauri/src/shelf/tests.rs` | `ShelfFailedEntry` 序列化含 `code/category`，缺失时不序列化；`path/reason` 契约保持 |

实跑记录（Windows 10.0.22631，2026-11-12）：

- 前端定向（仓库根）：
  `npx vitest run src/store/useShelfStore.test.ts src/lib/diagnostics.test.ts --pool=forks --poolOptions.forks.singleFork --maxWorkers=1`
  退出码 0，2 个文件 / 63 个用例通过（`useShelfStore` 34、`diagnostics` 29）；日志
  `tmp/acceptance/file-drop-drag-20261112/vitest-shelf-diagnostics-20261112.log`。
- 类型检查：`npx tsc --noEmit` 退出码 0（此前一度被范围外 `src/lib/fileDrop.ts` WIP 阻断，
  该 WIP 随后已由对应 Agent 修复）；日志
  `tmp/acceptance/file-drop-drag-20261112/tsc-20261112.log`。
- Rust 定向（`src-tauri`，`CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=1`）：
  `cargo test --lib -- diagnostics::` 退出码 0，46 passed / 0 failed（含新增
  `diagnostics::tests::shelf_add_business_result_is_visible_and_privacy_safe` 与
  `diagnostics::privacy::tests::shelf_add_summary_metadata_keys_are_whitelisted`）；
  日志 `tmp/acceptance/file-drop-drag-20261112/rust-diagnostics-20261112-retry2.log`。
- 后续回归直接执行已编译测试二进制
  `src-tauri/target/debug/deps/task_dock_lib-a1117155ef89aa39.exe`（逻辑改动完成后的构建）：
  `shelf::tests::add_` 2/2、`managed_` 13/13、
  `shelf_failed_entry_serializes_code_and_category` 1/1、`v47` 3/3、`drop_` 37/37、
  `shelf_drop_business_failure` 1/1，退出码均为 0；日志同目录
  `rust-shelf-tests-add-20261112.log`、`rust-shelf-tests-managed-20261112.log`、
  `rust-shelf-failed-entry-20261112.log`、`rust-v47-20261112.log`、
  `rust-drop-filter-20261112.log`、`rust-shelf-drop-business-20261112.log`。
- **环境阻塞**：完成上述测试后仅对两处断言做了换行格式化，重新执行
  `cargo test --lib --no-run` 连续两次在 `rustc` 阶段报
  `memory allocation of ... failed` / `STATUS_STACK_BUFFER_OVERRUN`；当时系统可用物理内存
  约 1.2–2.4 GB（16 GB 机器，其他会话并行构建）。这是低内存环境失败，不是编译错误；
  全量重建与最终复跑由主 Agent 在内存空闲时执行。未清理任何构建缓存。
- 未验证：真实 WebView2 下部分失败/全部失败的操作链展示与「查看诊断」深链、真实 OS 拖入
  触发订阅失败路径（需故障注入或真机）。

## 拖放接收与暂存诊断联合验收（2026-11-12，主智能体）

本轮新增/调整的自动化覆盖（全部为真实 `lib/fileDrop` + 假 Webview 事件源，
只 mock `@tauri-apps/api/webview` 与 `lib/bridge`）：

| 文件 | 覆盖 |
|---|---|
| `src/components/shelf/ShelfWorkspace.drop.test.tsx`（新，26） | enter→over→drop→`shelf_add_paths`→store→列表；PNG/PDF/多文件/文件夹/中文/空格路径；部分失败、全部失败（code 优先）、0/0、重复 drop、无坐标、leave 后 drop、卸载/切目标管理视图后的迟到 drop、引用/托管模式、拖拽中切换添加方式、StrictMode 双挂载、胶囊/`docked-full`/`active=false`、极简/紧凑模式隐藏不注册、空白/相对/混合路径 |
| `src/components/capsule/InboxDropPane.test.tsx`（+） | 单消费者路由：卡片投递 ↔ 最近暂存 ↔ 空白；松手瞬间重新命中；卡片/接收区互斥高亮；重复 drop 一次；缺坐标/空 paths；目标删除/隐藏/面板卸载；DPI 1.25/2 物理坐标换算；监听失败 WARN/恢复 |
| `src/components/capsule/InboxRecentShelf.test.tsx`（新，6） | 未接仲裁器不暴露 `data-drop-zone`；空列表/有条目均可接收；轻提示只在拖拽期间出现且不占布局；添加按钮保持可用；英文文案 |
| `src/lib/fileDrop.test.ts`（+） | 订阅失败 WARN（5s 同阶段去重）、恢复 recovered、退订失败、异常 message 中的路径不落盘 |
| `src/lib/diagnostics.test.ts`（+） | `OperationExtras.severity/stage` 覆盖；监听 helper 去重/恢复/不可读异常不抛 |
| `src/store/useShelfStore.test.ts`（+8） | 全成功/部分/全部/0+0/收尾刷新失败不 reject/operation_id 一致/不写路径 |

实跑记录（工作目录 `D:\Develop\task_dock`，2026-11-12）：

| 命令 | 退出码 | 结果 | 证据 |
|---|---|---|---|
| 上表 6 个文件 + 既有 `ShelfWorkspace.test`/`CollectionPanel`/`i18n`，共 9 个（single fork） | 0 | **9 文件 / 213 用例全部通过** | `tmp/acceptance/file-drop-drag-20261112/main-vitest-affected-final.log` |
| `npx tsc --noEmit` | 0 | 全仓类型检查通过 | `.../main-tsc.log` |
| `npm run build` | 0 | tsc + vite 生产构建通过（21.52s） | `.../main-npm-build.log` |
| `npm test`（默认并发） | 1 | 236 文件 / 3554 用例：**3553 passed / 1 failed**；唯一失败为 `ClipboardPanel.test.tsx > 离场卡片键盘不可达`，单文件复跑 **34/34 通过**（长跑抖动，与本轮改动无调用关系） | `.../main-npm-test-default.log`、`.../main-vitest-clipboard-isolation.log` |
| 全量 `npx vitest run --pool=forks --poolOptions.forks.singleFork --maxWorkers=1` | 1 | 235 文件 / 3542 用例：3532 passed / 10 failed。其中 6 个为并行任务的 `ActiveReminders.test.tsx` WIP（组件默认折叠、测试未同步）；其余 4 个 `CapsuleDragCursor`(3) + `Popover.edge`(1) 单文件复跑 **17/17 通过** | `.../main-vitest-full.log`、`.../main-vitest-flaky-rerun.log` |
| 同全量命令但排除并行 WIP 的 `ActiveReminders.test.tsx` | 1 | 233 passed / 2 failed（即上述 4 个抖动用例），无本轮相关失败 | `.../main-vitest-full-excluding-foreign.log` |
| `cargo check --lib`（`src-tauri`，`CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=1`） | 0 | 通过（仅既有 warning） | `.../main-cargo-check.log` |
| `cargo test --lib --no-run` | 0 | 测试二进制重建成功（1m32s） | `.../main-cargo-test-norun.log` |
| `cargo test --lib -- --test-threads=1 --skip "audio::tests::"` | 0 | **1599 passed / 0 failed / 8 ignored** | `.../main-cargo-test-lib-final.log` |
| 测试二进制 `--skip "audio::tests::"` 全量 | 0 | 1599 / 0 / 8（115.59s） | `.../main-rust-full-final.log` |
| 过滤 `v47` / `drop_` / `shelf_drop_business_failure` / `shelf_add_business_result` / `shelf_failed_entry` | 0 | 3 / 37 / 1 / 1 / 1，全部通过 | `.../main-rust-regression-filtered.log` |
| `audio::` 模块（范围外并行 WIP） | 139 | 在 `concurrent_first_use_creates_worker_once_and_reuses_it` 之后于 `engine_metadata_*` SIGSEGV；该用例单独运行通过（0.02s） | `.../main-rust-audio-only.log`、`.../main-rust-audio-engine-single.log` |

结论与边界：
- 完整暂存架与胶囊最近暂存的拖入链路在自动化层已端到端验证（含落点、模式、失败分级与诊断）；
- **未验证**：真实资源管理器 OLE 拖入、真实 WebView2 窗口下的 DPI/多显示器/窄窗视觉、
  诊断中心「查看诊断」真机跳转。当前用户实例正在运行且未开启 CDP，单实例锁会终止隔离实例，
  因此本轮标记 `ENVIRONMENT BLOCKED`，复验步骤见验收报告。

## 收集箱文件投递：拖入视觉状态与命中修复（2026-11-13）

任务：工具面板「收集箱 → 文件」的拖入视觉升级 + 修复「鼠标已在卡片上却识别不到目标」。
根因与实现见 [docs/shelf/README.md](shelf/README.md) §12.5 / §12.7；完整报告见
`tmp/acceptance/file-drop-ux/report.md`（`tmp/` 不入库）。

### 自动化覆盖（本轮新增/调整）

| 文件 | 新增/调整 |
|---|---|
| `src/lib/fileDrop.test.ts` | `enter` 把换算后的坐标交给认领者；缺位置时传 `null` |
| `src/components/capsule/InboxDropPane.test.tsx` | enter 立即命中（无 over）；目标列表晚到后按最后坐标补算；滚动时重算命中；拖拽开始两卡可投递 + 不可用目标 blocked；悬停 A/B 互斥与文案切换；不可用目标悬停不显示「松手即…」；正在投递的卡片不冒充可投递；读屏播报；拖拽期间不插入流内节点（节点同一性 + 子节点数 + SVG 之外的标签序列）；暂存行拖出前置信号 |
| `src/components/capsule/InboxRecentShelf.test.tsx` | 接收区标签在标题行（不进入列表、列表条目不变）；拖拽中/落点在上两种文案；英文文案 |
| `src/hooks/useShelfDragOut.test.tsx` | `onDragStart` 只在真正发起原生拖出前触发一次 |

拖入事件仍走**真实的** `lib/fileDrop` 分发（只 mock Webview 订阅），不 mock 命中链路。

### 测试结果（2026-11-13）

| 项 | 命令 | 退出码 | 结果 | 证据 |
|---|---|---|---|---|
| 定向套件 | `vitest run fileDrop.test.ts + 胶囊/暂存架/hook 三个套件` | 0 | 99 / 99 | 会话输出 |
| 全量（5 片 + 2 片分半） | `run-full-suite-final.sh` / `run-retry.sh` | 0 | **246 文件 / 3749 用例全部通过**（ac、ad 两片因 V8 OOM 崩溃后分半复跑全绿） | `tmp/acceptance/file-drop-ux/final-group-*.log`、`retry-*.log` |
| 早期失败归因 | 隔离复跑 / 单文件复跑 | 0 | `McpAccessSection`（`singleFork` 关闭隔离致 localStorage 残留）467/467、`NavigationVisibility.integration` 18/18、`AgentPanel` 36/36 | `group-ac-isolated.log` 等 |
| `tsc` | `npx tsc --noEmit` | 0 | 无输出 | 会话输出 |
| 生产构建 | `npx vite build --outDir tmp/acceptance/file-drop-ux/dist --emptyOutDir` | 0 | built in 11.36s | `tmp/acceptance/file-drop-ux/build.log` |

> 低内存说明：本机 16GB 且并行会话占用高，单进程跑 246 个文件会触发 V8
> `Zone Allocation failed`；单个 `vite build` 也出现过一次原生崩溃（exit 3，重试成功）。
> `singleFork` 会**关闭文件隔离**（跨文件共享 `localStorage`），因此做全量时优先用
> `--poolOptions.forks.maxForks=1`（保留隔离 + 单 worker），并接受个别文件因跨文件
> 模块状态需要单独复跑归因。

### 几何 / 命中实测（通道 B，浏览器 harness）

`tmp/acceptance/file-drop-ux/{harness.html,harness.tsx,tauri-stub.js,measure.mjs}`：
加载**真实组件 + 真实 CSS**，只替换 Tauri IPC/事件通道；在 Chromium 里测量
`getBoundingClientRect`、`document.elementFromPoint` 与 computed style。

| 分片 | 结果 |
|---|---|
| w280 / w320 / w340 / w400（浅色，中文） | 24 / 23 / 24 / 24，全部通过 |
| dark340（暗色）、en340（英文） | 24 / 24，全部通过 |
| DPI 1 / 1.25 / 1.5 / 2 | 各 1 项命中检查通过（含「未换算则不命中」负向对照） |

关键断言：拖拽开始/悬停/悬停接收区时卡片、接收区、标题行、列表的 `x/y/w/h` 位移 ≤1px；
悬停文案单行不省略；接收区标签切换文案不改变标题行/列表矩形；ready 态图标叠层真的生效
（防止把渐变 token 传给 `color-mix` 导致整条声明失效）；拖入层 `pointer-events: none`
且不抢 `elementFromPoint`。

### 未验证

- Windows 原生 OLE 拖入/拖出、真实鼠标命中、真实 DPI 与多显示器：验收时会话锁屏
  （`LockApp`），物理拖拽不可执行 → `ENVIRONMENT BLOCKED`；
- 原生实例冒烟：隔离实例可启动、真实 WebView2 `devicePixelRatio=1.25`、页面正常渲染，
  但未驱动到胶囊面板（需要持久化停靠相位）——不能替代拖拽验收。

## 通用跨应用拖入（2026-11-13）

任务：把「外部应用拖入」从只支持真实本地文件路径，升级为统一的跨应用拖入输入系统
（网页图片 / 链接 / 纯文本 / HTML / OLE 虚拟文件 / 截图位图），同时保留既有本地文件
拖入、文件拖出与目录复制/移动语义。架构与契约见 [DRAG_INPUT.md](DRAG_INPUT.md)，
任务级报告见 `tmp/acceptance/universal-drag/report.md`。

## 自动化覆盖（本轮新增/调整）

| 文件 | 覆盖 |
|---|---|
| `src-tauri/src/dragdrop/payload.rs` | 判别式视图的 `kind/count/can_*` 与「混合视图按真实条目重算」 |
| `src-tauri/src/dragdrop/classify.rs` | 9 级优先阶梯：真实路径 > 虚拟文件 > PNG > URL/HTML > 文本 > DIB 兜底 > unsupported；空路径不算本地文件；预览 DIB 不抢真实内容 |
| `src-tauri/src/dragdrop/names.rs` | 文件名清洗：路径穿越、保留名、非法字符、长度、`.`/`..` |
| `src-tauri/src/dragdrop/text.rs` | HTML→文本、图片地址识别、URL 归一化、文本预览与长度上限 |
| `src-tauri/src/dragdrop/virtual_files.rs` | `FileGroupDescriptorW` 解析（含超长/截断/超条数） |
| `src-tauri/src/dragdrop/stage.rs` | 暂存目录、`*.part` 原子改名、失败清理、孤儿 sweep |
| `src-tauri/src/dragdrop/windows_ole.rs` | `CF_HDROP` 宽/ANSI 解析、条数上限、截断与越界不 panic；`HTML Format` 偏移提取（含落在多字节字符中间时不 panic）；文本解码（BOM/UTF-16/非法 UTF-8 不丢内容） |
| `src/lib/dragPayload.test.ts` | 类型标签、可投递判定（url/text/html/unsupported 一律拒绝）、预览字段防御性收敛、`DIRECTORY_REJECT_MESSAGE` 文案 |
| `src/lib/fileDrop.test.ts` | 双通道：桥可用时 3 条监听 + 主通道 1 条；环境不支持时静默降级；`accepted` 无人认领即释放；`accepted→payload` 只投一次；迟到 payload 释放；consumer 未实现 `onPayload` 时 local-files 回落、其它类型释放；注销后释放挂起会话；空 `paths` 不判「不支持」 |
| `src/store/useShelfStore.test.ts` | `commitDragPayload`：只传 operationId、条目并入列表/最近并刷新统计；提交失败与拖入失败合并（带错误码）；0/0 记 `DRAG_NO_READABLE_CONTENT`；会话过期抛错且不写入 |
| `src/store/useDropTargetsStore.test.ts` | `commit(targetId, operationId)`：同目标单飞、700ms 内重复被吞、失败清在途并抛错、空 id 忽略 |
| `src/components/capsule/InboxDropPane.test.tsx` | 既有落点/几何/读屏用例全部保留（本轮的探测只影响提示，不改变命中） |
| `src/components/capsule/InboxRecentShelf.test.tsx` | 接收区提示文案（`dropHint` 不新增流内节点） |
| `src/components/shelf/DropTargetManager.test.tsx` | 落点提示条：可投递 / 被拒（「此内容不能直接投递到文件夹」） |

## 测试命令与结果

| 项 | 命令 | 退出码 | 结果 |
|---|---|---|---|
| 类型检查 | `npx tsc --noEmit` | 0 | 通过 |
| 前端构建 | `npx vite build` | 0 | `✓ built in 9.88s` |
| 前端定向 | `vitest run`（fileDrop / dragPayload / 胶囊 / 暂存架 / 两个 store） | 0 | 全部通过（新增 38 + 4 + 4 例） |
| 前端分块回归 | 19 批 × 6 文件（`src/{lib,store,components/capsule,components/shelf,hooks}`） | 0（19/19） | 114 文件 / 2028 用例通过 |
| Rust 编译检查 | `cargo check` | 0 | 通过 |
| Rust 新增单测（57 例） | `cargo test dragdrop` | 101 | **ENVIRONMENT BLOCKED**（见下） |

本机 15.6GB 内存、可用仅 ~2.2GB 且页面文件不足以支撑大峰值：
`cargo test` 在链接 `task-dock` lib 时出现 `rustc-LLVM ERROR: out of memory`，
最终报 `页面文件太小，无法完成操作 (os error 1455)`；
`vitest run`（247 文件并行）出现 `JavaScript heap out of memory`。
因此 Rust 套件按 `ENVIRONMENT BLOCKED` 记录，前端改为**分块串行**执行。
证据：`tmp/acceptance/universal-drag/cargo-test-dragdrop-{1..7}.log`、
`vitest-chunks/chunk-01..19.log`、`vitest-full-{1,2}.log`。

## 真机验收

`ENVIRONMENT BLOCKED / 未验证`：本轮未执行真实 Windows 桌面拖放（Chrome/ChatGPT 网页图片、
Outlook 附件、截图工具），也不得用受控 OLE 测试源的成功替代第三方应用兼容结论。
详见报告 §真机验收。

## 通用跨应用拖入 · 第二轮独立验收（2026-11-13 晚）

上一轮记录保留在上方；本节为本轮复跑与修复后的最终数字，命令均在
`D:\Develop\task_dock-worktrees\universal-drag` 执行。

### 新增测试手段

- **受控 OLE 测试源**：`src-tauri/src/dragdrop/ole_test_source.rs`（仅 `cfg(test)`）实现真实
  `IDataObject` / `IEnumFORMATETC` / `IStream`，生产代码经 `EnumFormatEtc → GetData →
  ReleaseStgMedium` 真实 COM 路径读取。覆盖纯文本、`HTML Format`、`PNG`、
  `FileGroupDescriptorW`+`FileContents(TYMED_ISTREAM)`、描述符尾部填充、两种违约 TYMED。
- **真实落库**：`src-tauri/src/dragdrop/commit.rs` 的 `commit_to_shelf_with` 用
  `Db::open_in_memory()` + 独立临时目录 + 真实 `shelf::add_*`，验证 URL/文本/图片确实进入
  SQLite 与托管目录，而不是只返回一个「看起来成功」的结构。
- **前端原生桥事件链**：`InboxDropPane.test.tsx` 新增 5 例、`ShelfWorkspace.drop.test.tsx`
  新增 2 例，走 `probe(enter) → accepted → payload`，断言「链接只传 operationId」「文本投目录被拒」
  「图片投目录」「本地路径降级」「不支持内容提示并释放」。

### 本轮修出的真实缺陷（均先失败后修复）

1. **P0 GIT CLSID 写错**（`0000033C` → `00000323`）：`git()` 恒 `None`，所有虚拟文件流读取失败；
2. P1 谎报 TYMED 时 `ReleaseStgMedium` 触发访问违例；
3. P1 `FileGroupDescriptorW` 缓冲区大于 `4+620×N` 时附件被旁路格式顶替
   （**2026-11-14 更正**：当时的 `620` 是错误假设，SDK 单条实际为 **592**，见第四轮）；
4. P1 虚拟文件实际写入总量无上限（只看声明大小）；
5. P2 短 ASCII 文本被误判为 UTF-16；6. P2 `skipped` 未进入提交报告且重复计数；
7. P3 `drag_bridge_status` 缺窗口数；8. P3 不支持内容不展示具体原因；9. 测试自身期望修正。

### 测试结果

| 项 | 命令 | 退出码 | 结果 | 证据 |
|---|---|---|---|---|
| Rust dragdrop | `cargo test --lib dragdrop::`（`-j1`、`CARGO_PROFILE_TEST_DEBUG=0`） | 0 | **69 / 69**（含 9 受控 OLE + 3 落库） | `tmp/acceptance/universal-drag/cargo-test-dragdrop-12.log` |
| Rust 全量 lib | `cargo test --lib -j1` | 0 | **1734 passed / 0 failed / 8 ignored** | `cargo-test-lib-all-2.log` |
| Rust 编译检查 | `cargo check -j1` | 0 | `Finished dev profile in 35.93s` | `cargo-check-final.log` |
| 前端 UI 拖拽 | `vitest run InboxDropPane.test.tsx ShelfWorkspace.drop.test.tsx` | 0 | **113 / 113** | 会话输出 |
| 前端库/store | `vitest run fileDrop dragPayload useShelfStore useDropTargetsStore useShelfDragOut InboxRecentShelf DropTargetManager i18n` | 0 | **135 / 135** | 会话输出 |
| 类型检查 | `npx tsc --noEmit` | 0 | 无输出 | `tsc-4.log` |
| 生产构建 | `npx vite build` | 0 | `built in 18.98s` | `vite-build-3.log` |

本机仍为 16GB 内存、低可用内存环境：Rust 测试必须 `-j1` + 关闭 test profile debuginfo，
曾出现一次 rustc `STATUS_STACK_BUFFER_OVERRUN`，重试通过（环境问题，非代码）。
**真机**：会话锁屏（`LockApp`），Windows 原生 OLE 拖入/拖出、真实 DPI、多显示器仍为
`ENVIRONMENT BLOCKED / UNVERIFIED`；受控 OLE 测试不能替代第三方应用真机结论。
2026-11-13 晚补充：隔离实例（`TASK_DOCK_DATA_DIR` + `WEBVIEW2_USER_DATA_FOLDER`）可正常启动，
日志确认 `通用拖入原生接收桥已安装 … windows=7`（顶层 + 6 个 WebView 子窗口均接管）；
仍无物理鼠标拖拽，第三方应用/真实 DPI/多显示器结论不变。

### 合并进 main 后（2026-11-13 20:08）

`main` 从 `547cd30` fast-forward 到 `dc4b223`，并行 WIP 经三方合并保留（5 个重叠文件：
`src-tauri/src/{lib.rs,commands/mod.rs}`、`src/lib/bridge.ts`、两个 locales）。合并后：
`cargo check -j1` exit 0（56.10s）；`npx tsc --noEmit` 仅剩 1 个并行 WIP 错误
（`src/lib/capsuleLayout.test.ts` 未使用变量），拖入相关文件 0 错误。
备份 ref：`backup/main-pre-universal-drag-20261113-200834`。

## 通用跨应用拖入 · 第三轮专项（2026-11-13 夜）

范围：`FileContents` 多文件索引与 HGLOBAL 回退、前端 pending 会话并发、原生桥注册失败账目、
后台读取/清理竞争、诊断稳定码。基线 `dbf83ce`。

### 新增测试手段

- **受控 OLE 扩展**（`ole_test_source.rs`）：多文件 HGLOBAL（每个 `lindex` 不同内容）、
  流/内存混合、同一索引同时提供 ISTREAM+HGLOBAL（验证流优先）、描述符声明多于内容
  （部分成功）、空 HGLOBAL、打开前取消、**读取中途取消**、HGLOBAL 块大于声明大小（截断）。
- **安装账目**：`install_slots` 为纯函数，注入注册动作，覆盖全成功/顶层失败/子窗口失败/
  全部失败/首次失败重试成功/重复安装；真实 `RegisterDragDrop` 仍由隔离实例冒烟与真机覆盖。
- **取消与清理**：「已放弃会话的后台暂存不再写盘」「流读取可被取消且不残留分片」
  「流读取中途取消也清理分片」「放弃会话删除目录并标记释放」「上限淘汰优先选择失败会话」
  「淘汰选择最老读取中会话而不是等待提交的会话」「提交期间目录不会被孤儿清扫删除」。
- **前端会话表**：两轮交错（两种完成顺序）、注销其一、重复 payload、未知 operationId、
  超上限淘汰、TTL 过期、大小文件完成时间差、分属不同消费者、显式取消、已释放再 accepted。

### 测试结果（最终源码，隔离 worktree + 独立 target）

| 项 | 命令 | 退出码 | 结果 | 证据 |
|---|---|---|---|---|
| Rust dragdrop | `cargo test --lib dragdrop:: --no-run` + 运行测试 exe | 0 | **95 / 95** | `tmp/acceptance/universal-drag/cargo-test-dragdrop-r5.log` |
| Rust 全量 lib | 同上，全部测试 | 0 | **1760 passed / 0 failed / 8 ignored** | `cargo-test-lib-r5.log` |
| Rust 编译检查（主树） | `cargo check -j1` | 0 | `Finished dev profile in 25.91s` | `logs/cargo-check-main.log` |
| 前端拖入定向 | `vitest run fileDrop dragPayload InboxDropPane ShelfWorkspace.drop useShelfStore useDropTargetsStore` | 0 | **218 / 218** | `logs/vitest-drag-r6.log` |
| 前端拖入回归 | `vitest run dragCursorSession useShelfStore.addPaths DropTargetManager` | 0 | **33 / 33** | `logs/vitest-regression-r6.log` |
| 类型检查 | `npx tsc --noEmit` | 2 | 仅 1 个**并行 WIP** 错误（`src/lib/capsuleLayout.test.ts` 未使用变量）；本任务文件 0 错误 | `logs/tsc-r6.log` |
| 生产构建 | `npx vite build` | 0 | `built in 12.78s` | `logs/vite-build-r6.log` |

说明：

1. 全量套件有一次 `commands::restore::tests::corrupt_bundle_is_rejected_without_touching_db`
   失败（与拖入无关的备份测试）；单独复跑通过、整包复跑通过。日志：
   `cargo-test-lib-final3.log`（偶发失败）、`restore-single.log`（单跑）、
   `cargo-test-lib-final4.log` / `cargo-test-lib-r5.log`（复跑通过）。
2. **测试 exe 清单问题（构建工装限制，非产品缺陷）**：本机当前依赖组合会把 `rfd` 的
   `TaskDialogIndirect` 链进 `cargo test --lib` 的测试 exe，而测试 exe 没有内嵌清单，
   Windows 只能加载 System32 的 comctl32 v5（缺该入口点），进程以 `0xC0000139` 退出。
   解决办法是构建后用 `mt.exe` 给测试 exe 嵌入 comctl32 v6 清单
   （`tmp/acceptance/universal-drag/comctl6.manifest`）；产品 exe 由 tauri-build 内嵌清单，
   不受影响。该步骤不修改源码，只作用于测试产物。
3. 本轮 Rust 测试在隔离 worktree（`D:\Develop\task_dock-worktrees\universal-drag`）+
   `CARGO_TARGET_DIR=src-tauri/target-universal-drag` 运行：主树并行 WIP 把
   `comctl32` v6 的 `DefSubclassProc` 静态引入测试 exe，导致主树测试二进制无法启动；
   按规范不改他人 WIP。
4. 真机状态不变：`LockApp` 锁屏，物理拖拽/真实 DPI/多显示器/第三方应用
   （Chrome、Edge、ChatGPT、Outlook）全部 **UNVERIFIED**；ChatGPT 网页图片由用户按报告
   第十节步骤验证。

### 独立只读审查（2026-11-14）

只读子智能体审查了本轮 diff、源码与 `tauri-runtime-wry`/`tao` 上游实现（未运行构建/测试、
未写文件）。结论：未发现本轮新引入的 P0/P1；发现一个**既存 P1**——提交期间
`take_for_commit` 把会话移出注册表后，并发新拖入的孤儿清扫会把正在复制的暂存目录当孤儿
删除。已修复为 `committing` 集合 + RAII `CommitGuard`（所有返回路径都会解除），并有
「提交期间目录不会被孤儿清扫删除」回归用例。其余 P2/P3 的逐项处置与无法完全防御的
残余风险（谎报 ISTREAM 的违约来源、单工作线程同步读取）见
`tmp/acceptance/universal-drag/report.md` 第三轮「D. 剩余风险」「G. 独立审查」。

## 通用跨应用拖入 · 第四轮协议纠错与 UI 精修（2026-11-14）

范围：`FILEDESCRIPTORW` 592 字节 ABI、跳过无效描述符后的原始 `FileContents.lindex`、
格式优先级核查、最近暂存非空拖拽视觉、结构化错误反馈。基线 `dbf83ce` + 第三轮未提交改动。

### 新增测试手段

- **独立 ABI 断言**：直接使用 `windows` crate 0.62 的
  `Win32::UI::Shell::FILEDESCRIPTORW`/`FILEGROUPDESCRIPTORW` 绑定断言
  `size_of = 592/596`、字段偏移（36/64/68/72）与 `cFileName` 260 WCHAR。
- **独立固定字节样本**：`virtual_files.rs` 内按 592/596/1188 手工写字节，不复用生产
  `FILEDESCRIPTORW_LEN`；覆盖单/双/三文件、尾部填充、少一字节截断、4 字节头、
  数量 0/超限/`u32::MAX`、中文名、非法路径、未知大小、超大声明。
- **SDK 结构构造的受控 OLE 源**：`ole_test_source::descriptor` 不再复制 620/592 常量，
  直接零初始化 `FILEDESCRIPTORW` 后按字节读出；测试源与生产解析器不再共享错误假设。
- **原始索引受控用例**：目录/空名/超限项带诱饵 `FileContents`，验证生产代码只读
  有效项的原始 `lindex`；另覆盖首个有效项在最后、缺失索引按原始序号报告。
- **真实 Chromium 视觉 harness**：`tmp/acceptance/universal-drag-ui/` 用生产
  `styles*.css` + 与组件一致的 DOM 渲染 320/400 宽、浅/深、DPR 1/1.5/2、1/3/10 条、
  空态与 active/over；`geometry.json` 记录矩形、computedStyle 与 `elementFromPoint`
  命中，not jsdom 类名断言。

### 测试结果（最终源码）

| 项 | 命令 | 退出码 | 结果 | 证据 |
|---|---|---|---|---|
| Rust dragdrop | `cargo test --lib dragdrop:: --no-run`（worktree）+ 运行测试 exe | 0 | **122 / 122**（新增 27） | `tmp/acceptance/universal-drag-protocol/logs/cargo-test-dragdrop-postreview.log` |
| Rust 全量 lib | 同上，全部测试 | 0 | **1787 passed / 0 failed / 8 ignored** | `logs/cargo-test-lib-postreview.log` |
| Rust 编译（主树） | `cargo check -j1` | 0 | `Finished dev profile in 39.00s` | `logs/cargo-check-postreview.log` |
| 前端拖入定向（6 文件） | `npx vitest run fileDrop dragPayload InboxDropPane InboxRecentShelf ShelfWorkspace.drop useShelfStore` | 0 | **219 / 219** | `logs/vitest-drag-postreview-r2.log` |
| 类型检查 | `npx tsc --noEmit` | 2 | 仅并行 WIP 错误 `src/lib/capsuleLayout.test.ts`；本任务文件 0 错误 | `logs/tsc-final2.log` |
| 生产构建 | `npx vite build` | 0 | `built in 14.10s` | `logs/vite-build-final.log` |
| Chromium 视觉 | `node tmp/acceptance/universal-drag-ui/run-evidence.mjs` | 0 | **250/250 checks**，29 张截图 | `tmp/acceptance/universal-drag-ui/geometry.json`、`screenshots/` |

说明：

1. Rust 测试仍在隔离 worktree（`D:\Develop\task_dock-worktrees\universal-drag`）+
   `CARGO_TARGET_DIR=src-tauri/target-universal-drag` 运行，原因与第三轮相同：主树并行
   WIP 会把 comctl32 v6 入口点静态链入测试 exe，且共享 target 的 `task-dock.exe` 正被
   其他会话的进程占用。构建后用 `mt.exe` 给测试 exe 嵌入 comctl32 v6 清单。
2. 本轮 `cargo check` 主树 exit 0；`tsc` 仅剩 `src/lib/capsuleLayout.test.ts` 的并行 WIP
   错误，本轮未修改，不通过重置/覆盖他人改动来消除。
3. 独立验收 C 发现 3 个 P2 与若干 P3，已修复并复验：ANSI-only 描述符明确不支持、
   损坏载荷落目录卡片不再被 dirBlocked 覆盖、图片读取错误码按原因区分；另修正
   窄面板计数可访问性、active 态读屏文案、折叠态 `aria-controls`、迟到载荷不清新
   会话读取态、恶意数量提示收敛、整组截断 skipped 计数、新增 `DRAG_TOO_MANY_ITEMS`。
   上表为修复后的最终数字。
3. UI 证据性质：真实 Chromium 渲染的**静态 CSS harness**（生产样式 + 同构 DOM），
   不是完整应用截图，也不是 Windows 原生 OLE 拖放；before 截图用 `git HEAD` 旧规则
   独立还原。非空列表在 active/over 下 section 背景透明、无整圈边框，行矩形/底栏/
   scrollTop 不变；首末行按钮中心 `elementFromPoint` 命中自身。
4. 真实 Windows 窗口、系统级拖放、DPI/多显示器、第三方应用（ChatGPT/Chrome/Edge/
   Outlook）仍为 **UNVERIFIED / USER VERIFICATION PENDING**；受控 OLE、jsdom 与
   Chromium harness 都不能替代。

### 可运行构建与隔离冒烟（2026-11-14）

主树 `cargo build -j1` 的 lib 编译成功，但链接阶段因共享
`src-tauri/target/debug/task-dock.exe` 正被其他会话进程占用（`os error 5`）未能就地完成；
未结束他人进程。改用隔离 worktree 构建 debug exe：

- `D:\Develop\task_dock-worktrees\universal-drag`（基线 `dbf83ce` + 第三/四轮 dragdrop 修复）
  + 本轮最终 `dist`；`CARGO_TARGET_DIR=src-tauri/target-universal-drag cargo build -j1`
  exit 0，`Finished dev profile in 57.62s`（最终重建）；
- exe `src-tauri/target-universal-drag/debug/task-dock.exe`，51,668,992 字节，
  sha256 前缀 `34884fdd6cc08dd6`；
- 隔离实例（`TASK_DOCK_DATA_DIR` + `WEBVIEW2_USER_DATA_FOLDER`）启动后存活，日志
  `通用拖入原生接收桥已安装 … windows=7 failed=0 recovered=0 top_level_ok=true`，
  `logs/app-smoke-final.out.log`；随后停止。
- 限制：该 exe 不含主工作树其他会话的 Rust WIP，是 debug 验证包，不是正式发布安装包。

## 统一内容收集与效率工作流（2026-11-14）

范围：当前剪贴板主动粘贴、胶囊/完整暂存架入口、Ctrl+V 焦点规则、项目关联、
最近投递、图片 OCR、重复提示、全局收集热键、资源管理器右键发送。
验收产物：`tmp/acceptance/collect-paste/`。

### 命令与结果

```bash
cd src-tauri
cargo check -j1                         # exit 0，39.76s（5 条既有 warning）
cargo test --lib shelf:: -j1            # 125 passed / 0 failed
cargo test --lib backup:: -j1           # 26 passed / 0 failed
cargo test --lib hotkeys:: -j1          # 37 passed / 0 failed
cargo test --lib dragdrop:: -j1         # 122 passed / 0 failed
cargo test --lib clipboard:: -j1        # 211 passed / 0 failed / 1 ignored
cargo test --lib shelf::ingest::tests   # 10 passed
cargo test --lib shelf::sendto::tests   # 3 passed
cargo test --lib paste_report_tests     # 3 passed
```

测试 exe 仍需 `mt.exe` 嵌入 comctl32 v6 清单（与上轮相同）：
`mt.exe -manifest tmp/acceptance/universal-drag/comctl6.manifest -outputresource:<exe>;#1`。

`cargo test --lib -j1` 全量编译第一次在低内存窗口失败（rust-LLVM OOM /
`STATUS_STACK_BUFFER_OVERRUN`），待其他会话释放内存后重新构建并直接运行测试二进制：
**1855 passed / 1 failed / 8 ignored**。唯一失败是并行任务的
`commands::virtual_display::process::tests::build_args_include_mode_specific_flags`，
与本轮路径无关。日志：`tmp/collect-paste-cargo-lib.log`（失败构建）与
`tmp/collect-paste-cargo-lib-final2.log`（最终结果）。

```bash
npx tsc --noEmit                        # exit 0
npx vite build                          # exit 0，9.12s（最终构建；此前 6.05s 同配置）（仅 chunk 体积提示）
npx vitest run <8 个目标文件>            # 248 passed
npx vitest run                           # 4063 passed / 2 failed（269 文件，审查修复前快照；其他任务 VirtualDisplaySection）
node tmp/acceptance/collect-paste/run-evidence.mjs        # 326/326 checks
node tmp/acceptance/collect-paste/run-shelf-toolbar.mjs   # 228/228 checks
```

### 真实 Chromium 几何证据

- 胶囊：320/360/400 × 浅/深 × 空/1/3/10 条 × DPR 1/1.25/1.5/2；
  粘贴成功/部分失败/空/占用（延迟）各状态；测量标题行、粘贴/添加/查看全部按钮
  互不重叠且在行内，已有文件行 top/height 变化 ≤1px，反馈位于列表之后不覆盖文件。
  产出 `tmp/acceptance/collect-paste/geometry.json` 与 15 张胶囊截图 + 3 张工具条截图。
- 完整暂存架工具条：600/900/1200 × 浅/深 × 粘贴 idle/busy × 右键发送 off/on；
  添加/粘贴/搜索/筛选/更多不重叠、全部在工具条内、搜索框保有可用宽度、
  工具条高度稳定、读取中按钮禁用。产出 `shelf-toolbar-geometry.json`。

### 未验证 / 限制

- 真实 Windows 剪贴板写入/读取（资源管理器复制文件、浏览器复制图片/文本、Outlook
  附件）未在本轮真机执行；Rust 读取映射用受控 `ClipboardRead` 覆盖，
  真实剪贴板套件仍为 `#[ignore]`，需 `TD_REAL_CLIPBOARD=1` 手动运行。
- 主动粘贴不支持虚拟文件（明确返回 `CLIPBOARD_UNSUPPORTED`）；拖入通道仍支持。
- 资源管理器右键菜单真实显示、多选、长路径、卸载清理未真机验证。
- 全局热键 `Ctrl+Alt+G` 真实注册与冲突需在设置页/真机确认。
- 图片 OCR 需要本机 Windows OCR 语言包；自动化只覆盖前端交互与引擎复用，
  真实识别结果需真机验证。

## MCP 资源能力扩展测试记录（2026-11-16）

执行环境：Windows 本地工作区 `D:\Develop\task_dock`，共享工作树；以下均为当次真实输出。

| 检查 | 命令（工作目录） | 结果 | 时间 | 日志 |
|---|---|---|---|---|
| Rust 编译 | `npm run cargo -- check`（仓库根，`src-tauri/` 内执行） | **exit 0**（12 warnings，既有/无关）；最终树在低内存下用 `CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 CARGO_BUILD_JOBS=1` 重跑亦 **exit 0**（5m00s） | 2026-11-16 | `.git/taskdock-build-sched/logs/m-mwj5zlll-47bfab.log`、`m-mwj77h71-7e0b2f.log` |
| MCP 单测 | `npm run cargo -- test --lib mcp::` | **51 passed / 0 failed**（9.50s） | 2026-11-16 | `.git/taskdock-build-sched/logs/m-mwj6ah3k-d40fea.log` |
| MCP 设置页 | `npm run test -- src/components/settings/McpAccessSection.test.tsx` | **11 passed / 0 failed** | 2026-11-16 | `.git/taskdock-build-sched/logs/l-mwj6h8js-c2efdd.log` |
| 规划 store 回归 | `npm run test -- src/store/usePlanningStore.test.ts` | **16 passed / 0 failed** | 2026-11-16 | `.git/taskdock-build-sched/logs/l-mwj6hwub-71532f.log` |
| TypeScript | `npm run typecheck`（仓库根） | **失败：1 个错误，位于范围外文件** `src/components/clipboard/ClipboardPanel.test.tsx(140,16) TS6133`（其他任务在途改动，未修改）；本次 MCP 文件未被报告错误 | 2026-11-16 | 终端输出 |

本轮 MCP 单测覆盖：协议 `jsonrpc`/params 校验与通知不回包、配置严格 JSON/TOML 转义、能力默认拒绝与解锁、
任务写全局能力 + `expected_updated_at` 冲突、笔记归属与精确授权、工作区根越界（含 `..`）、审计 prune
三段边界、能力授权参数校验、原始工具名存在性与工具数 ≥18、原有 scope/项目隔离/幂等/并发/审计/Token 轮换。

未执行（不得记为通过）：
- `src-tauri/tests/mcp_e2e.rs` 全量子进程链路：本轮尝试运行，因其他会话实例占用 `target\debug\task-dock.exe`，无法替换文件（os error 5）而阻断；历史记录不等于当次通过。
- 真实客户端：Claude Code 2.1.186 已安装但未登录（`Not logged in`）；Codex CLI 0.169.0-alpha.11.1 已安装，仅执行只读 `mcp list`；Cursor/Trae 未安装；MCP Inspector 未确认。完整连接/读写/重连均未执行，记 `ENVIRONMENT BLOCKED` / 未执行。
- 桌面端真实窗口/窄窗/键盘/屏幕阅读器验收；jsdom 结果不能替代。
- 长时间运行、异常中断恢复、多 Agent 高并发、响应时间/内存/连接回收等性能数据：均未采集。
- `bridge.rs` 新增的 `header_tokens_reject_control_characters` 未取得执行结果：本机可用物理内存降至 0.6–1.7 GB 时，针对性测试与 `cargo check` 多次 `rustc-LLVM ERROR: out of memory`（`m-mwj6sxij-2a6254.log`、`m-mwj6we95-738b85.log`、`m-mwj72ady-e61801.log`）；降低 debug 信息、关闭增量、单 job 后 `cargo check` 最终 exit 0；测试二进制也能编译，但以同一低内存配置启动时 `STATUS_ENTRYPOINT_NOT_FOUND`（0xc0000139，`m-mwj7etf7-66fa0e.log`），未进入断言，不能记作通过。
- `npm run typecheck` 整体未通过（范围外文件错误），集成静态检查结论为“证据不足”，不冒充通过。
## Rust 测试二进制 0xC0000139 的根因与可用跑法（2026-11-17）

上文 2026-11-16 记录的 `STATUS_ENTRYPOINT_NOT_FOUND (0xc0000139)` 已定位到**加载期清单缺失**，
与内存无关，也不是代码缺陷：

- `rfd`（tauri-plugin-dialog 的 Windows 后端）静态导入 `comctl32!TaskDialogIndirect`，该导出只在
  Common-Controls **v6** 中存在；测试 exe 不会继承主程序的 manifest，默认解析到
  `System32\comctl32.dll`（v5.82，无此导出），进程在 `main` 之前即退出。
- `src-tauri/build.rs` 的 `emit_test_manifest()` 已尝试用 `embed_resource::compile_for_tests` 嵌入
  `tests-manifest.rc`，但在本机（VS 18 + Windows SDK 10.0.26100）未生效：清理重建后测试 exe 中
  仍搜不到 `Common-Controls`。Windows 10+ 也**不再读取 exe 旁的外部 manifest**。
- 可用跑法（只改构建产物，不改源码）：正常 `cargo test --lib --no-run` 编译后执行
  `mt.exe -nologo -manifest tests.manifest "-outputresource:<test exe>;#1"`，再直接运行该 exe
  （如 `<exe> recycle:: --test-threads=1`）。`mt.exe` 位于
  `C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\`。
- 建议后续把 rc.exe 纳入构建脚本查找路径或在 CI 固定 `mt.exe` 步骤；在此之前，`cargo test`
  直接跑仍会 0xc0000139，遇到时按上面的方式处理，不要记成测试失败。

## 四模块后端可靠性补齐（2026-11-17）

范围：剪贴板工作现场引用、项目布局与原子删除、文件任务取消及完整报告、回收站同步准入和空卷选择。
只修改后端及 `bridge.ts` 的只读 IPC 契约，未接前端页面，未构建正式安装包。

证据：`tmp/acceptance/backend-four-modules-20261117/`；调度任务/完整命令见该目录 report.md。
工作目录为仓库根；Rust 编译由调度器切到 `src-tauri/`。测试运行使用测试 exe 的独立副本，
仅为该副本嵌入已有 `tests.manifest`，保留原产物；全部测试仍经调度器准入。

| 检查（通道 A） | 2026-11-17 实际结果 |
|---|---|
| 修复前新增 6 项回归 | 0 passed / 6 failed，均到达预期断言（red-executed-rerun.log，exit 101） |
| 最终 Rust 测试编译 | `node scripts/build-sched.mjs cargo test --lib backend_continuation --no-run`，exit 0 |
| 最终新增回归 | 10 passed / 0 failed（regression.log），包括真实临时文件复制、预检失败及并发同步准入 |
| `clipboard::` | 253 passed / 0 failed / 1 ignored |
| `commands::project_workspace::` | 12 passed / 0 failed |
| `fsops::`（含 `shelf::fsops` 共享路径保护回归） | 27 passed / 0 failed |
| `recycle::`（含同名匹配的共享回收路径测试） | 37 passed / 0 failed / 1 ignored |
| `file_workspace::` | 51 passed / 0 failed |
| TypeScript | `build-sched run --class light --label backend-four-types -- npm run typecheck`，exit 0 |
| `git diff --check` | exit 0；暂存区未修改 |

以上套件含重复执行的新增用例，不能把各行相加当作唯一用例数。忽略项不计通过。
首轮普通 cargo test 因 0xc0000139 未进入断言；补 manifest 后的运行结果单独保留，
不能把首次环境失败写成通过。正式集成快照/安装包、原生回收站还原/清空、系统剪贴板、
4 万/10 万条压测和前端完整业务旅程均未执行；整体结论为**部分通过**。

### 同日第二轮：功能补齐及 v69 关联表验证

当前结果以 `tmp/acceptance/backend-four-modules-20261117/round2-report.md` 与
`backend-checklist.md` 为准。首轮“无迁移/批量重命名仍未纳入任务”等为历史状态。

新增：复制/移动逐项进度与条目间取消、重命名任务、项目资源关联 v69 与进度读模型、
多选粘贴失效项/跳过计数、扫描枚举取消与失败不删旧索引、递归复制完整性与零预算保护。

最终编译 `m-mwkrzohw-1fa617` exit 0；执行 `m-mwks2nzs-4f14b6` exit 0，日志
`round2-final-compile-with-budget.log` / `round2-final-regression.log`。
TypeScript `l-mwks2vty-f61526` exit 0（`round2-final-types.log`）。

| 过滤范围 | passed / failed / ignored |
|---|---|
| 第二轮新增回归（含完整/快速备份往返） | 12 / 0 / 0 |
| 首轮新增回归在新代码上重跑 | 10 / 0 / 0 |
| clipboard:: | 254 / 0 / 1 |
| commands::project_workspace:: | 13 / 0 / 0 |
| commands::workspace_resources:: | 3 / 0 / 0 |
| fsops::（包含 shelf::fsops） | 28 / 0 / 0 |
| recycle::（包含同名共享回收路径） | 38 / 0 / 1 |
| file_workspace:: | 55 / 0 / 0 |
| 每个历史 schema v1…v69 升级且保留旧行 | 1 / 0 / 0（循环逐版本，49.96s） |
| 备份登记覆盖每张 schema 表 | 1 / 0 / 0 |

套件有重复，不求和为唯一用例数。受控临时文件与真实 junction 测试通过；现有文件工作区
套件会对自建临时链接调用系统回收站删除原语，不能因此宣称回收站页面/用户资料原生完整
旅程通过。本轮未还原/清空用户既有回收站条目，未执行系统剪贴板真实目标应用粘贴。
前端入口、正式集成安装包、原生联合旅程及大数据压测仍未完成，整体仍为**部分通过**。

### 2026-11-18 前端接线复测与文件复制取消

证据目录为 `tmp/acceptance/four-modules-20261118/`，命令与边界见该目录 `report.md`。
当前前端接线在 Vitest 中 61 文件、710 项通过（调度任务 `m-mwlhtp7v-40fc80`），
TypeScript 类型检查退出 0（`l-mwlhzsow-0c1a6f`）。

Rust 回归使用本轮编译的测试副本（`m-mwlhzsn3-dc9e3a` 编译成功，`m-mwli4g8e-10bbbe` 执行退出 0）。
两项新增回归实测 Windows 复制回调取消，以及复制期间出现同名目标时原目标、源和暂存清理的结果。
文件工作区 57、文件任务相关 28、剪贴板 254、项目空间 13、项目资源 3、回收站相关 38 项
通过，各套件均无失败，两个忽略项不计通过。新增文件测试已包含在文件工作区套件。
本轮为受控文件系统和逻辑验证。真实 WebView2 联合交互、真实剪贴板粘贴、原生回收站
还原与清空、安装包和大数据压测未执行，整体**部分通过**。

### 2026-11-18 同日原生抽验与真实回收站规模测量

补充当日自动化记录。当前共享工作树 debug 免安装构建 `h-mwlica6e-032e6e` 在隔离
WebView2 实例复核四个入口。项目资源写入、读回、解除及文件复制、移动、重命名通过。
真实回收站两卷扫描、查询、前两页非重复及自建文件恢复通过。恢复前共索引
179,844 条，流程约 4 分 45 秒，含翻页和恢复。恢复后热查询每场景 10 个样本，
首页含统计 IPC p95 1.36 s、偏移 100,000 的深页 0.86 s、按大小排序 54 ms、
无命中子串查询 1.52 s。真机剪贴板实际粘贴、现有回收站数据的删除、安装升级未验，
整体验收仍为**部分通过**。构建指纹、计数、命令与查询计划见
`tmp/acceptance/four-modules-native-20261118/report.md`。

### 2026-11-18 四模块复验与回收站修复

共享工作树 debug 免安装构建 `h-mwljexpg-919f03` 联合复验通过。相关前端用例 942 项、定向
Rust 用例 396 项通过。另有 3 项 Windows 剪贴板实测通过，覆盖格式回读、写入失败恢复和目标窗口预检。
真实 WebView2 验证项目事项进度、状态读回和归档拒写，文件复制、移动、重命名及冲突跳过，
回收站搜索、翻页和清空确认保护。自建文件经 Shell 还原后同步未出现旧条目，再次入桶和单条永久删除通过。

同机复测索引 179,849 条，两卷，50 条每页，每场景 10 次热查询。首页含统计、偏移 100,000、
按大小排序、无命中子串的 IPC p95 分别为 116、51、37、214 ms。以上为查询延迟，完整磁盘扫描另计。
验收为**部分通过**，整卷实际清空、第三方应用原生粘贴、跨应用物理拖放和安装升级待验。
构建身份、原始日志与影响范围见 `tmp/acceptance/four-modules-full-20261118/report.md`。

### 2026-11-18 剩余原生场景复验

复用前一轮二进制，另开隔离数据目录。跨应用原生拖入通过：独立 WinForms 源以 OLE 拖入
自建文件夹打开空窗格，再将自建文件拖入已打开的目录，目标与源 SHA-256 相同，源文件保留。
另有 124 项受控 OLE 及相关回归通过。文件工作区向外部应用拖出未实现，上一轮待验项按实际范围更正。
第三方粘贴因剪贴板含无法保证完整复原的私有格式中止于写入前。整卷清空待独立测试卷，安装升级待
当前改动的集成安装包与隔离环境。历史 MSI/NSIS 校验只证明对应产物完整。证据见
`tmp/acceptance/four-modules-native-followup-20261118/report.md`。

### 2026-11-18 文件拖出、悬停和清空复验

文件工作区将普通文件用 Windows OLE 拖出到独立窗口通过，副本 SHA-256 一致且源文件保留。
真实 WebView2 浅色、深色下悬停与选中样式通过。窗口指针捕获延迟 `pointerleave` 的回归已覆盖，
34 个文件的 331 项定向用例全通过。最终免安装调试构建 `h-mwlkwhwg-fe6ec5` 再次验过拖出。
真实清空任务中 C 盘返回 Shell 失败，但独立系统查询项目和容量均为零，修复后同盘任务成功。
D 盘原生调用超过 15 分钟未返回，应用清空未通过该卷的真实规模验收。证据见
`tmp/acceptance/file-drag-hover-and-empty-20261118/report.md`。

### 2026-11-18 D 盘清空取消续验

独立 STA 进程直接调用 Windows 清空接口，488 秒未返回。D 盘逐项永久删除样本 40 项通过，
约 24.5 秒。最终免安装调试构建 `h-mwltqm0s-6edf0d` 在真实 D 盘启动清空后，约 130 毫秒内
返回已取消，确认原生子进程退出，保留索引。回收站及关联 Windows 辅助测试 9 项通过。
整卷清空仍未完成。第三方应用接收粘贴由用户确认正常。证据见
`tmp/acceptance/recycle-empty-resume-20261118/report.md`。

### 2026-11-18 大回收站批处理优化

在 D 盘对应的真实回收站上，对照三组各 4,000 条、负载接近的样本。每 1,000 条串行约 38.21 秒，
4,000 条单批串行约 36.79 秒，双 STA 线程各以 1,000 条为批约 22.54 秒。三组都回读确认删除完成。
最终双线程版本清理余量后，Windows 系统独立返回 D 盘回收站 0 项、0 字节，磁盘配对计数也为零。
重新同步仅保留 1 条原本就缺少元数据的不可恢复孤立载荷诊断。独立程序直接编译生产回收站模块，定向
测试 36 项通过、1 个默认忽略。共享工作树整应用构建受其他模块编译错误阻塞。证据见
`tmp/acceptance/recycle-batch-shell-20261118/report.md`。

## 2026-11-19 构建调度器移除回归范围

- `npm run test:scripts`：磁盘守卫、Dev 启动、Worktree、集成状态机/快照/构建锁/产物校验及架构守卫。
- `scripts/taskdock-integration.test.mjs` 的“集成验证、静态检查和构建直接执行”场景：主工作区放置会抛错的旧调度器，
  验证任务检查、快照静态检查和 Web 构建仍成功，且新台账的 `schedulerTaskId` 为 null。
- 命令入口检查：桌面 Vite/预览/Vitest、Tauri/Cargo、移动端 Expo；Tauri 非法参数应保留非零退出码。
- `scripts/perf/gate-run.sh`：Bash 语法检查及 dry-run 核对直接执行命令；不把 dry-run 计为实际性能测试通过。
- 历史测试中的调度命令与日志仅保留为证据。实际本轮结果和日志位于 `tmp/acceptance/remove-build-scheduler-20261119/`；
  本轮不执行正式安装包构建或原生 GUI 验收，不形成 Release 正式验收结论。
