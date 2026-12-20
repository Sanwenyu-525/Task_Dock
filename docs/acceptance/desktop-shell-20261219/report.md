# 桌面壳层（Desktop Shell）Dev 功能验收报告 · 2026-12-19

> 结论：**部分通过**。启用/禁用链路、隐藏原生任务栏、工作区占位、自动恢复、Dock 磨砂背景、菜单打开/单焦点环/点击外部收起、其他应用前台时从 Dock 打开菜单均已真机验证通过；验收中发现并修复 3 个缺陷。应用启动、Win 键钩子矩阵、强杀看护、Explorer 重启、深色主题/多屏等未在本轮完成验证。验收后已恢复原生任务栏与工作区，并清理测试设置与临时文件。

## 1. 环境与元信息

| 项 | 值 |
|---|---|
| 日期/时区 | 2026-12-19，UTC+8 |
| 系统/显示 | Windows 11 22631，2560×1440，125% 缩放，单屏 |
| Git HEAD | `c602803`（工作树 490 项脏改动，多会话共享，本任务未提交） |
| 运行模式 | Debug（Dev） |
| 启动命令 | `D:\Develop\task_dock> node scripts/dev-launch.mjs dev`（日志 `tmp/acceptance/desktop-shell-20261219/dev-launch.log`、`dev-launch2.log`） |
| 数据目录 | 默认 Dev 隔离目录 `%APPDATA%\com.taskdock.desktop\dev-instance`（`TASK_DOCK_DATA_DIR` 未显式设置） |
| 实际 exe | `D:\Develop\task_dock\src-tauri\target\debug\task-dock.exe`（Debug） |
| 证据目录 | `tmp/acceptance/desktop-shell-20261219/`（截图、日志、DB 读写脚本） |

## 2. 已执行步骤与结果

| # | 操作步骤 | 可观察结果 | 证据 | 结论 |
|---|---|---|---|---|
| 1 | 打开 Dev 实例设置 →「窗口与快捷键」→ 桌面壳层，查看初始状态 | 文案「当前状态 · 未启用（使用 Windows 原生任务栏）」；首次点击坐标偏差未命中开关，校正后弹出确认框「启用桌面壳层？」 | `01-dev-start.png`、`04-settings-labels.png`、`02-confirm-dialog.png` | 通过 |
| 2 | 点击确认框「启用」 | 设置页状态变为「运行中：任务栏已隐藏，底边已预留 80px（物理像素）· Win 键 / Ctrl+Esc 唤起已生效」；`Shell_TrayWnd` `IsWindowVisible=False`；`SPI_GETWORKAREA` 从 `0,0,2560,1380` 收缩到 `0,0,2560,1360`（80px@125%）；生成 `desktop-shell.session`（含原始工作区 bottom=1380）与 `desktop-shell-backdrop.png`（35–41KB）；主进程与 `--taskbar-watchdog` 子进程同时存在 | `03-enabled.png`、`03-enabled-dock.png`、控制台输出（trayVisible=False，workArea bottom=1360） | 通过 |
| 3 | 检查 Dock 外观与尺寸 | 首次启用发现 Dock 被裁成约 160 CSS px（只露前 3 个图标）：窗口按加载态宽度缩窄后胶囊被 flex 压缩，`ResizeObserver` 测不到自然宽度。修复 `.ds-dock-pill { flex:0 0 auto; width:max-content }`（Vite HMR 生效）后恢复完整宽度（475×70 物理像素），圆角平滑无毛边，壁纸快照在胶囊内模糊+染色形成磨砂效果 | `03-enabled-dock.png`（修复后） | 修复后通过 |
| 4 | 点击 Dock 开始按钮打开菜单（后台为 Task Dock 设置页） | 菜单窗口显示：620 CSS 宽双栏、搜索框仅剩外层单层蓝色焦点环（双聚焦已修复）、无外阴影、圆角平滑、背景清晰可读；显示「已固定 5 / 最近使用 / 小提示」 | `04-menu-open.png` | 通过 |
| 5 | 点击菜单外其他应用区域 | 菜单自动隐藏，`IsWindowVisible(菜单)=False` | 控制台输出 `menuVisible=False` | 通过 |
| 6 | 让抖音为前台，再点击 Dock 开始按钮（验证非本进程前台） | **首次失败**：菜单出现后约 160ms 被前台轮询关闭（Windows 前台锁阻止后台进程 `SetForegroundWindow`）。修复 `menu.rs`：`AttachThreadInput + BringWindowToTop + SetForegroundWindow + SetFocus` 强制置前，并把宽限调至 260ms、轮询在「观察到菜单成为前台」或 1.2s 超时后才允许收起。重新编译后复测：`fgTitle=Task Dock · 开始菜单 menuVisible=True`，菜单稳定显示，可按任意键输入（`05-menu-open-other-app.png` 显示菜单完整浮于抖音视频之上） | `05-menu-open-other-app.png`、控制台输出 | 修复后通过 |
| 7 | 通过 DB 将 `desktop_shell_enabled=true` 后启动 Dev（验证 auto_enable 路径） | 应用启动后自动进入壳层：`desktop-shell.session` 创建、工作区收缩（1360）、watchdog 启动、Dock 显示；无需手动点击 | 控制台输出（17:30:33 marker=True，task-dock 双进程） | 通过 |
| 8 | Dev 重建/重启后的恢复 | 代码重建导致 Dev 实例重启后，新实例启动对账检测到残留 marker：`Shell_TrayWnd` 恢复可见、工作区还原 `0,0,2560,1380`、marker 删除、设置置 false（`06-after-restart.png`） | `06-after-restart.png`、控制台输出 | 通过（启动自愈路径） |

## 3. 验收过程中发现并修复的问题

1. **Dock 被裁窄**（`src/desktop-shell/desktop-shell.css`）：首次宽度上报发生在数据加载前，窗口缩窄后胶囊作为 flex 子项被压缩到窗口宽度；改为 `flex:0 0 auto; width:max-content; max-width:none`。
2. **其他应用为前台时从 Dock 打开菜单立刻消失**（`src-tauri/src/desktop_shell/menu.rs`）：新增 `force_menu_foreground`（`AttachThreadInput` 到当前前台线程后 `BringWindowToTop/SetForegroundWindow/SetFocus`）；前台轮询改为跟踪 `seen_foreground`，宽限 260ms，1.2s 从未获得前台才收起。
3. 菜单命令白名单已允许 `desktop-shell-dock` 调用 `desktop_shell_restore_native`（后端）；Dock 前端已补「切回原生任务栏」图标按钮（`Dock.tsx`，位于搜索按钮右侧，调用 `desktopShellRestoreNative()` 并以 `.catch(() => {})` 忽略窗口销毁导致的 invoke 中断；文案 `desktopShell.restoreNative` 中英双语），`shell-windows.test.tsx` 增加点击调用断言；该按钮的真机点击未执行（当时共享工作区有另一并发构建/实例占用桌面，未干扰）。
4. **设置页状态不随 Dock 切回刷新**（`DesktopShellSection.tsx`）：新增 `onSettingsChanged` 监听，收到 `desktop_shell_enabled` / `desktop_shell_win_key` 变更时重新回读 `desktop_shell_status`；`DesktopShellSection.test.tsx` 新增「收到 settings-changed 后从运行中刷新为未启用」用例。桌面壳层前端定向单测 3 个文件共 **27 例全过**（`shellModel` 13、`shell-windows` 6、`DesktopShellSection` 8），`npx tsc --noEmit` 退出码 0。

## 4. 未执行 / 未通过项

- **应用启动与搜索**：本轮未完成「菜单输入关键词 → Enter 启动真实应用 → 菜单收起、最近使用更新」链路（尝试输入时被并发编译重启打断）；仅确认搜索框单层焦点与默认视图展示。**未执行**。
- **Win 键钩子矩阵**（Win 单击开合、Win+E 等组合键放行、Ctrl+Esc、Ctrl+Win+T）：低层钩子按设计忽略 `LLKHF_INJECTED` 注入事件，脚本注入无法验证真实键盘路径，需物理键盘手工验证。**未执行**。
- **看护进程强杀恢复**：Dev 监听器重建时会连带结束子进程树（含 watchdog），本轮观察到任务栏在工作区保持隐藏直到下次实例启动对账恢复，而非 watchdog 回复；真实「仅强杀主进程」场景**未执行**。
- **Explorer 重启 / TaskbarCreated**：**未执行**。
- **深色主题、多显示器、200% DPI**：仅验证浅色 125% 单屏；其余**未执行**。
- **Dock「切回原生任务栏」按钮真机点击**：前端按钮、后端白名单与单测已完成；剩余真机验收（菜单搜索启动、Dock 按钮点击、强杀 watchdog、Win 键矩阵等）在补完设置页状态刷新后再次尝试，但共享工作区有其他会话持续 `cargo build` 并运行其 `task-dock.exe` 实例占用桌面与构建锁；为避免干扰未启动第二实例，均**未执行**。已用 `sqlite3.backup` 准备隔离验收数据库 `tmp/debug/desktop-shell-accept/task-dock.db`（`desktop_shell_enabled=true`），待构建间隙可直接复用。
- **Rust 单测运行**：本机 `cargo test` 测试 exe 启动报 `0xc0000139`（ENVIRONMENT BLOCKED，既有测试 exe 同样失败），仅编译通过。
- **文档/提交**：`docs/features/desktop-shell/README.md` 已补磨砂快照与菜单焦点说明；`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md` 与历史验收报告未同步；全部改动未提交（共享工作树含他人改动）。

## 5. 验收后桌面恢复

- 已停止本次启动的 Dev 后台任务，手动执行 `ShowWindow(Shell_TrayWnd, SW_SHOW)` 与 `SPI_SETWORKAREA(0,0,2560,1380)` 并回读确认：`trayVisible=True，workArea=0,0,2560,1380`。
- 已将 DB 中 `desktop_shell_enabled` 写回 `false`，删除测试产生的 `desktop-shell.session` 与 `desktop-shell-backdrop.png`，恢复用户原生任务栏状态。