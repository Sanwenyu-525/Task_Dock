# ADR 0047 · 桌面壳层：独立自绘 Dock + 开始菜单替换 Windows 任务栏

## 状态

Proposed（2026-12-18 方案获批并完成实现与自动化测试；Windows 原生真机验收待执行并归档证据后转 Accepted）。实现细节见 [桌面壳层模块文档](../features/desktop-shell/README.md)。

## 背景与问题

用户希望用 Task Dock 自建的 Dock（液态浮岛底栏）与 620px 双栏开始菜单替换 Windows 11 原生任务栏和开始菜单，首版聚焦应用启动与搜索。

可选路线：

1. **注入 Explorer**（ExplorerPatcher / StartAllBack / Windhawk 式）：能力最全，但依赖私有符号与版本适配，系统更新易失效且崩溃会拖垮 Explorer，维护与安全风险高。
2. **替换 `Winlogon\Shell` 注册表**（Seelen UI 式全壳层）：可完全接管，但需要改系统配置、提供完整桌面容器，超出首版范围。
3. **独立壳层**：普通应用自绘窗口 + 隐藏主屏原生任务栏 + 工作区底边占位 + 退出自动恢复。不注入、不改系统文件/注册表，风险局限在 Task Dock 自身进程。

## 决策与取舍

采用方案 3：新增 Rust `desktop_shell` 模块（Tauri 侧）与两个极轻前端入口；只调用 Win32 `ShowWindow(Shell_TrayWnd)`、`SystemParametersInfoW(SPI_GETWORKAREA/SPI_SETWORKAREA)`、`SetWindowsHookExW(WH_KEYBOARD_LL)`，并保留四层恢复兜底。

- **两窗口模型**：`desktop-shell-dock`（不聚焦 `set_focusable(false)`，点击不抢前台焦点）+ `desktop-shell-menu`（可聚焦、初始隐藏、`Focused(false)` 时收起）。只在启用时创建，禁用即销毁。
- **隐藏宿主 + 工作区底边占位（不用 AppBar）**：视觉 Dock 仅约 540px 宽但需要把主屏工作区底部整体收缩 64 DIP。最初设计用独立隐藏窗口 `TaskDockDesktopShellHost` 注册 AppBar，但真机实测 `ABM_QUERYPOS` 始终避开 Windows 任务栏（即使已 `ShowWindow(SW_HIDE)`，只给到任务栏上方 20px 高），且 `ABM_REMOVE` 不自动还原工作区；因此改为：启用前用 `SPI_GETWORKAREA` 读取并保存原始工作区 → 隐藏任务栏 → `SPI_SETWORKAREA` 把工作区底部设为 `monitor.bottom - reserved`（64 DIP 物理像素）→ 隐藏宿主窗口每秒自愈校正，并处理 `RegisterWindowMessageW("TaskbarCreated")`（Explorer 重启后重新隐藏任务栏并收缩工作区）与 `WM_DISPLAYCHANGE`（按新主屏分辨率重算）。恢复/回滚/看护/crash 自愈时用保存的原值 `SPI_SETWORKAREA` 写回。
- **预留 64 DIP**：Dock 56 + 底边间隙 8；几何由主显示器矩形与缩放系数纯函数计算（含 100%/125%/150%/200% DPI 与负坐标单测），Dock 窗口用 `CreateRoundRectRgn + SetWindowRgn` 裁成胶囊，外部透明区不接收点击。
- **应用数据不落新表**：固定应用 = 应用库收藏（前 8 上 Dock、前 12 进菜单），最近使用 = `last_used_at`（不足用 `use_count` 补位），图标复用 `nav_app_icon`，检索键由后端生成（名称、exe 词干、拼音首字母、全拼、分类；`pinyin` crate `plain` 特性）。启动经 `router::navigate` 复用统一导航与真实启动路径。
- **Win 键钩子可降级可关闭**：`WH_KEYBOARD_LL` 独立线程 + 纯状态机 `WinKeyFilter`：只吞纯 Win 单击与 Ctrl+Esc；Win 组合键通过 `SendInput` 补发 Win down/up 放行；`Ctrl+Win+T` 应急恢复；忽略注入事件。安装失败或设置 `desktop_shell_win_key=false` 时壳层照常运行（仅按钮唤起），状态如实上报。
- **四层恢复**：正常关闭/退出清理（显示任务栏 + 写回原始工作区）；`Ctrl+Win+T`；看护子进程 `--taskbar-watchdog <parent_pid> <left> <top> <right> <bottom>` 等待父进程退出后恢复任务栏并还原工作区；启动 crash marker（`<data_dir>/desktop-shell.session`，含原始工作区）检测异常退出 → 强制恢复任务栏与工作区并停用壳层避免崩溃循环。
- **权限最小化**：新增 `capabilities/desktop-shell.json` 仅授予两窗口 `core:default` + `core:event:default`；IPC 命令层对调用窗口 label 做白名单断言。
- **设置单一入口**：`desktop_shell_enabled` 运行时只走 `desktop_shell_set_enabled`（开启先经设置页 `ConfirmDialog` 确认）；`update_settings` 仅允许写入期望值，对 `desktop_shell_win_key` 联动启停钩子。

## 后果

- 正面：零 Explorer 注入与注册表改动，卸载/退出无系统残留；退出、强杀、断电后再次启动均可恢复任务栏；视觉与应用数据复用现有应用库；
- 负面/限制：首版无窗口列表、托盘、时钟与多屏副任务栏；Win 键组合放行依赖 `SendInput` 补发，需真机矩阵确认；`backdrop-filter` 在透明 WebView2 中不采样桌面壁纸；工作区占位与第三方任务栏工具可能相互覆盖（宿主每秒校正，恢复时写回启用前工作区）。