# 桌面壳层 v2 · 完整功能任务栏实施方案

> 状态：已批准（2026-12-19，基于「完整功能任务栏 · 拟态液态玻璃 v3」原型 `output/taskbar-beautify.html` 定稿并实施）。
> 决策记录：[ADR-0048](../../adr/0048-desktop-shell-full-taskbar.md)；原首版架构见 [README](README.md) 与 [ADR-0047](../../adr/0047-desktop-shell-taskbar-replacement.md)。

## 1. 目标与边界

把已确认的拟态液态玻璃 v3 单文件原型落到 Task Dock 真实桌面壳层：

- **左天气岛**（158×56）：当前天气 + 逐小时预报；点击打开天气面板。
- **中 Dock 岛**（居中）：开始按钮、任务视图、固定/运行中应用（运行态圆点、前台应用高亮）、搜索。
- **右托盘岛**（靠右）：面板入口、输入法状态、网络/音量/电池（打开快速设置）、蓝牙设备电量、磁盘/内存、切回原生任务栏、时钟日期、显示桌面。
- **共享浮层窗口**：承载开始菜单、快速设置、日历与通知、托盘面板、蓝牙设备、系统资源、天气面板，打开时获得焦点、失焦自动收起。
- **真实数据与操作**：Windows 系统电池/内存/固定磁盘/蓝牙设备电量/网络 SSID/音量/亮度、进程运行态、任务日历与 Task Dock 通知、系统电源（锁定/睡眠/关机/重启）、任务视图与显示桌面。

**不做/后续阶段**：Explorer 托盘图标跨进程枚举与第三方图标点击、WinRT Radio 硬开关（本轮快速设置磁贴打开系统设置页）、多显示器副任务栏、Windows 系统级通知镜像。真机切换回原生任务栏时显示真实 Windows 任务栏，不再绘制假原生条。

**约束**：延续首版原则——不注入 Explorer、不改系统文件/注册表、不新增数据表；四层恢复兜底（关闭/退出清理、`Ctrl+Win+T`、看护进程、crash marker 自愈）全部保留；任何新增窗口与 IPC 都要做窗口白名单。

## 2. 窗口模型（3 岛 + 1 浮层）

| 窗口 label | 入口 HTML | 尺寸 / 定位 | 焦点 |
|---|---|---|---|
| `desktop-shell-weather` | `desktop-shell-weather.html` | 左岛 158×56 DIP；主屏左缘 12 DIP、底边距 8 DIP | 不聚焦（同 Dock） |
| `desktop-shell-dock` | `desktop-shell-dock.html` | 居中，宽高由前端胶囊上报，底边距 8 DIP | 不聚焦 |
| `desktop-shell-tray` | `desktop-shell-tray.html` | 靠右，宽度由托盘内容上报（上限 760 DIP），右缘 12 DIP、底边距 8 DIP | 不聚焦 |
| `desktop-shell-menu`（共享浮层） | `desktop-shell-menu.html` | 宽高由当前面板上报；开始菜单居中，天气左锚，其余右锚，底边在任务栏预留区上方 14 DIP | 可聚焦，失焦收起 |

**为什么不用一整条全宽窗口**：透明 WebView2 窗口在透明像素处仍会拦截鼠标，单一全宽窗口会挡住桌面底部点击；继续沿用「每个可点击区域一个紧凑窗口」的已验证方案，浮层只保留一个窗口以控制 WebView2 内存。

**工作区**：仍隐藏主屏 `Shell_TrayWnd`，把主屏工作区底部收缩 64 DIP（`SPI_SETWORKAREA`），退出/恢复按保存原值还原。

**壁纸快照**：启用时、显示三岛前分别抓取三块区域 PNG（天气 158×56 左对齐、Dock 800×56 居中、托盘 620×56 右对齐），抓取前等待 `DwmFlush` + 约 360ms 让桌面重绘，避免抓到旧任务栏残留；各窗口内做模糊 + 叠层染色（顶部镜面高光 / 斜向流光 / 右下环境折射）+ 噪点实现真实拟态液态玻璃。三岛窗口预留透明投影安全边距（`geometry::ISLAND_SHADOW_*`），避免外阴影被窗口矩形裁成方形底板；命令 `desktop_shell_backdrop(kind)` 仅允许对应窗口读取。

## 3. 浮层与事件

- 统一状态：`ShellState.panel: Option<PanelKind>`（`menu | quick | cal | tray | bt | sysmon | weather`），`menu_open` 为 `panel == menu` 的兼容视图。
- 事件：`desktop-shell://panel` `{ panel: string | null, open, reason, focusSearch? }`；保留 `desktop-shell://menu-visibility` 供现有测试/调用兼容；`desktop-shell://apps-changed`。
- 命令：
  - `desktop_shell_open_menu` / `desktop_shell_close_menu`（兼容保留；close 关闭当前任意浮层）
  - `desktop_shell_toggle_panel(panel)`（三岛按钮；同面板再点即收起）
  - `desktop_shell_set_island_metrics(width, height)`（三岛窗口上报自身胶囊尺寸）
  - `desktop_shell_set_flyout_metrics(width, height)`（浮层内容上报；Rust 按当前面板锚点重排窗口）
  - `desktop_shell_backdrop(kind)`（`dock | weather | tray`）
- 浮层聚焦沿用首版 `AttachThreadInput + BringWindowToTop + SetForegroundWindow + SetFocus` 前台提升与前台轮询兜底；宽限 260ms，Observed 后失焦收起，1.2s 从未获得前台同样收起；WebView `blur` 兜底。Esc 统一收起。

## 4. 数据与操作（真实系统对接）

| 能力 | 来源 | IPC |
|---|---|---|
| 电池 | `GetSystemPowerStatus`（百分比/充电/预计时间；台式机无电池返回 null） | `desktop_shell_metrics` |
| 内存 | `GlobalMemoryStatusEx` | 同上 |
| 磁盘 | `GetLogicalDriveStringsW` + `GetDriveTypeW(FIXED)` + `GetDiskFreeSpaceExW` + 卷标 | 同上 |
| 蓝牙设备电量 | SetupAPI 枚举 Bluetooth 类、当前在场设备，读设备属性 `{104EA319-6EE2-4701-BD47-8DDBF425BBE5} pid 2`（byte，0–100），取友好名 | 同上 |
| Wi‑Fi | WLAN API 查询当前连接 SSID；失败降级为已连接/未连接 | 同上 |
| 音量 / 亮度 | 默认波形输出音量（WinMM）；显示器亮度（Dxva2，最佳努力，不支持则返回 null 并禁用滑杆） | `desktop_shell_controls` / `desktop_shell_set_volume` / `desktop_shell_set_brightness` |
| 运行态应用 | Toolhelp 快照进程名 + 前台窗口进程名，匹配应用目标 exe 词干 | `desktop_shell_apps`（`ShellApp.running` / `is_foreground`） |
| 日历 / 通知 | `tasks.due_at` 当月任务与已到期/未完成状态；`notification_history` 未读通知 + 全部标记已读 | `desktop_shell_agenda(month)` / `desktop_shell_clear_notifications` |
| 账户名 | `GetUserNameW`；账户按钮打开 `ms-settings:yourinfo` | `desktop_shell_metrics` / `desktop_shell_system_action` |
| 电源与系统操作 | `LockWorkStation` / `SetSuspendState` / `ExitWindowsEx`（先启用关机特权）；任务视图 `SendInput(Win+Tab)`、显示桌面 `SendInput(Win+D)`、打开系统设置 URI | `desktop_shell_system_action` |
| 天气 | Open-Meteo 当前 + 逐小时预报（服务端请求，超时 4s，缓存 15 分钟；定位/网络失败返回 `available=false`，UI 显示 `--°` 并保留面板入口） | `desktop_shell_weather(refresh?)` |
| 切回原生 | 复用 `desktop_shell_restore_native`（恢复任务栏+工作区并持久化关闭） | 白名单含三岛窗口 |

所有系统读取命令只允许壳层窗口/设置窗口调用；写操作（电源、音量、亮度、清除通知）只允许壳层窗口调用；`desktop_shell_set_enabled` 仍只允许 `workspace`/`main`。

## 5. 前端结构（`src/desktop-shell/`）

- `WeatherIsland.tsx`：天气胶囊（158×56，悬停填满圆角裁切）。
- `Dock.tsx`：开始、任务视图、应用磁贴（46×46，36px 真实图标四周 5px 均匀间隙，运行点）、搜索。
- `TrayIsland.tsx`：托盘胶囊（纵向紧凑的蓝牙设备电量/磁盘内存小芯片、回原生小按钮、时钟日期、显示桌面）。
- `ShellFlyout.tsx`（菜单窗口内）：按事件在 `StartMenuApp` 与面板组件间切换；各面板独立文件 `panels/*.tsx`，单文件保持 < 400 行。
- `shellModel.ts` + `shellDataModel.ts`：纯函数（时间格式、内存/磁盘/百分比、日历网格、天气描述映射、应用运行态派生）便于 Vitest。
- 样式：`desktop-shell.css`（tokens + 玻璃层 + 三岛）与 `desktop-shell-panels.css`（菜单 + 各面板）拆分，均使用 `--ds-*` 命名空间；支持深浅主题与 125% DPI。
- 静态图标：全部内联 SVG；应用图标继续走 `ShellAppIcon`（真实图标，失败回退首字母色块）。

## 6. 分阶段实施与验收

1. **方案与契约**：本文件 + ADR-0048；更新 README。
2. **Rust 后端**：geometry 新布局纯函数与单测 → 4 窗口创建/定位/销毁 → 浮层状态机与 IPC 白名单 → 快照三区域 → metrics/controls/agenda/weather/system action 模块 → apps 运行态。
3. **前端**：三岛入口 + CSS → 共享浮层与菜单底部账户/电源 → 快速设置、日历通知、托盘、蓝牙、系统资源、天气面板 → 交互与 hover 统一。
4. **检查**：`cargo check --lib`（定向 `cargo test desktop_shell` 若环境允许）、Vitest 定向用例、`npm run typecheck`、`npm run size:guard`、`npm run docs:check`；真机 Dev 验收按 `docs/ACCEPTANCE_ROUTING.md` 单独记录，本轮未执行项如实列明。

## 7. 风险与回退

- 新增 Win32 API 均按 `cfg(windows)` 隔离，非 Windows 返回不可用/空数据；新增 `windows-sys` feature 只扩展现有依赖，不引入新 crate。
- 蓝牙电量依赖设备上报（部分老设备不提供属性），缺失时显示「不支持电量读取」而非伪造数值。
- 亮度控制仅部分笔记本/显示器支持；失败时 `brightness=null`，滑杆禁用并提示。
- 天气依赖外网，离线或超时缓存为空时显示不可用占位；不阻塞启动与托盘。
- 任一新模块异常不影响原有隐藏任务栏/工作区/恢复链路；`Ctrl+Win+T` 与看护进程不受新窗口影响。