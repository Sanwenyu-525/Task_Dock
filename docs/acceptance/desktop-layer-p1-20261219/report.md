# 桌面层 P1（桌面舱）· Dev 验收报告（2026-12-19）

- 功能文档：`docs/features/desktop-layer/README.md` §12
- 决策：`docs/adr/0048-desktop-layer-workerw-attachment.md`
- 验收提交链：`59e5ca3`（P1）→ `f6715fb`（待办自包含）→ `f4a5e4b`（本地月份过滤）→ `42ddc8a`（单测断言修正）
- 环境：Windows 11 家庭中文版 10.0.22631；主屏 2560×1440，125% 缩放（`LogPixels=120`，工作区 `[0,0,2560,1380]`）；多会话共享工作树；Debug 模式。
- 结论：**部分通过（原生桌面挂载与桌面舱交互路径 ENVIRONMENT BLOCKED）**。本报告不把自动化或浏览器结果当作原生通过，也不等同于 Release 验收。

## 1. 验收期间发现并修复的提交问题

| 问题 | 证据 | 修复 |
|---|---|---|
| `59e5ca3` 在干净 HEAD 上无法编译：`desktop_layer/commands.rs` 引用 `crate::desktop_shell::agenda`，但 HEAD 没有 `desktop_shell` 目录与 `pub mod desktop_shell;`（该模块是其他任务未提交内容） | `git grep desktop_shell HEAD -- src-tauri/src/desktop_layer`；工作树 `cargo check` 通过仅因为工作树恰好存在未提交 `desktop_shell` | `f6715fb`：新增 `desktop_layer/agenda.rs`，只读复用已提交的 `commands::tasks::list_tasks_inner`，不再依赖 `desktop_shell`；同步 bridge 类型与文档 |
| 待办按月过滤直接比较 UTC 字符串前 7 位：月初凌晨本地时间换算为 UTC 后落到上月会被漏掉；`limit=200` 可能被历史任务挤掉本月任务 | 代码走查（`commands::tasks::parse_time_field` 存 UTC RFC3339；`TaskFilter.limit`） | `f4a5e4b`：`limit: None` + 转本地月份过滤，新增跨 UTC 月界的内存库用例 |
| 单测 `geometry::tests::clamps_to_small_work_areas` 期望 `left/top=0`，但函数在 960×540 工作区保留 16 DIP 留白后居中结果应为 16×16 | 测试二进制运行：`left: 16, right: 0` | `42ddc8a`：修正断言为 16 / 16；用 `rustc` 直接对最终 `geometry.rs` 校验通过 |

## 2. 已执行验证

| 检查 | 结果 | 证据 |
|---|---|---|
| `npx tsc --noEmit` | 通过（f6715fb 后复跑，无输出） | 本机执行；`desktopLayer.ts` 类型删除 `notifications` 字段 |
| `npx vitest run src/desktop-layer` | 通过：4 文件 / 34 用例（`DesktopLayer` 7、`DesktopLayerCabin` 5、`layerModel` 13、`cabinModel` 9） | 2026-12-19 19:55 本机执行；`f6715fb` 后复跑通过 |
| 前端生产构建 + CSS 入口范围 | 通过：生成 `desktop-layer-cabin.html`，`check-entry-css.mjs` 通过 | `59e5ca3` 前执行；此后前端仅 `desktopLayer.ts` 类型删除，无 CSS/入口改动 |
| 干净 HEAD Rust 编译 | `f6715fb` 上 `npm run dev:head` 路径真实编译并启动 Dev 二进制（5m05s）；`f4a5e4b` 上测试目标编译/链接成功（7m38s） | `tmp/acceptance/desktop-layer-p1/dev.log`；报告 `exeMtime` |
| Rust 定向单测（现有测试二进制嵌 manifest 后运行） | 18 个 `desktop_layer::` 用例：17 通过，1 失败（`clamps_to_small_work_areas` 断言过时，已在 `42ddc8a` 修正）；最终 HEAD 全量复跑未执行（共享重型构建槽位被其他会话 Dev 占用） | `tmp/acceptance/desktop-layer-p1/rust-tests-result.log`；`tmp/acceptance/desktop-layer-p1/task_dock_lib_manifest.exe` |
| 最终 `geometry.rs` 断言复核 | 通过：`cabin_window_rect([0,0,960,540], None, 1.0) == [16,16,944,524]`，1920×1040 工作区居中 `[480,220,1440,820]` | `tmp/acceptance/desktop-layer-p1/geometry-check.rs` 编译运行输出 `geometry assertions OK` |
| 独立桌面原生启动冒烟（C 通道） | 通过：最终前端（HEAD `42ddc8a` 的 dev-head worktree）+ 已编译 f6715fb dev 二进制在 `isolated_desktop.py` 新桌面启动；CDP 连接 `main` 窗口成功，页面 targets 有 `workspace.html` 等 6 个 | `tmp/acceptance/desktop-layer-p1/report.json`（pass=2 / fail=0 / blocked=1） |
| 启用失败回滚 | 通过：设置窗口调用 `desktop_layer_set_enabled({enabled:true})` 返回 `挂到桌面壁纸层失败：Progman window not found`；`desktop_layer_status` 保持 `enabled=false, desired=false, last_error` 含 Progman；无 `desktop-layer*` 残留页面 | 同上；`statusAfterFailedEnable` |
| 进程清理 | 通过：只按本轮 PID 树结束 Vite / app；`target-dev-head` 无残留 `task-dock.exe` | `report.json.cleanup` |

## 3. ENVIRONMENT BLOCKED / 未执行

| 项目 | 状态 | 说明 |
|---|---|---|
| 桌面层挂载到 WorkerW、默认态胶囊（场景胶囊 / 搜索入口 / 隐身 / 状态胶囊 / 拉手） | **ENVIRONMENT BLOCKED** | `isolated_desktop.py` 创建的非活动桌面没有 Explorer 外壳，`FindWindow("Progman")` 为空，挂载失败。按 ACCEPTANCE_ROUTING §5.1 不切换到默认桌面规避 |
| 桌面舱打开 / 三栏数据 / 真实图标懒取 / 搜索 / 待办勾选 / 专注入口 / 系统状态采样 / IPC 白名单 / 工作台导航 / 窗口尺寸与失焦收起 | **ENVIRONMENT BLOCKED** | 同上，桌面舱窗口只能在挂载成功的事务中创建；本次未获得真实舱窗口/CDP 验证。对应逻辑由前端 34 用例 + Rust 17 用例部分覆盖，但不能替代原生验收 |
| 挂载失败退化形态（舱由热键或托盘呼出） | **未实现 / 与文档不一致** | README §1 / §6 写的是「挂载失败时桌面层窗口不显示，舱由热键或托盘呼出」；当前 `enable_once` 失败会销毁桌面层与桌面舱窗口并返回错误，桌面舱不可用 |
| Dev 验收 §8 真机项：Win+D / 最大化 / 全屏往返、桌面不在前台时 rAF 暂停、输入法组字、悬停/滚轮/右键/双击/拖动、Explorer 重启、改分辨率与缩放、换壁纸、与桌面壳同时启用、退出/崩溃无残留、1280/960/2560 × 100/125/150% 布局、接管后原生操作（P2） | 未执行 | 需在带 Explorer 外壳的测试机或单独授权的测试会话中执行；本次仅主屏 2560×1440 @125% |
| Release 性能 / 内存 / GPU / 启动耗时 | 未执行 | Debug 构建不能给性能结论 |

## 4. 遗留风险与后续建议

1. **先补挂载失败退化形态**：按 README §1 / §6 明确「启用失败」时的期望——是保持硬失败并更新文档，还是保留桌面舱由热键/托盘呼出；当前实现与文档不一致，建议单独确认后修复。
2. **在带 Explorer 的独立测试会话补验 P1**：可复用 `tmp/acceptance/desktop-layer-p1/verify.mjs`（已覆盖启用、拉手开舱、场景切换、搜索、待办勾选、专注、隐身/恢复、IPC 白名单、指标采样门控）；只需在可挂载 Progman 的环境运行。
3. **提交自包含检查**：P1 曾引用其他任务未提交的 `desktop_shell` 模块，合并前建议对交付提交做干净 worktree `cargo check`；本次已通过 `dev:head` 真实编译验证。
4. **验收证据位置**（均位于本机 `tmp/acceptance/desktop-layer-p1/`，不入库）：
   - `report.json`、`dev.log`、`verify.mjs`
   - `rust-tests-result.log`、`rust-tests-manifest.log`、`task_dock_lib_manifest.exe`
   - `geometry-check.rs`、`geometry-check.exe`
   - `report.md`（本文件副本）