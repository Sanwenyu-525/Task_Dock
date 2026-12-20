# 桌面壳层 v3 系统深度集成 · 验收报告（2026-12-19）

- 方案：`docs/features/desktop-shell/v3-plan.md`
- 决策：`docs/adr/0049-desktop-shell-v3-deep-integration.md`
- 环境：Windows 11 22631，2560×1440，125% 缩放；当前为多会话共享工作树，未提交 Git。
- 本次运行身份：稀疏 MSIX 包 `TaskDock.DesktopShell`（`0.3.0.0`），外部位置运行最新 Debug 构建 `task-dock.exe`；数据目录隔离在 `tmp/desktop-shell-v3-accept/data`。
- 最终状态：验收实例与临时 Vite 已停止；`Shell_TrayWnd` 已恢复可见，工作区恢复为 `0,0,2560,1380`；隔离 DB 已置 `desktop_shell_enabled=false`，会话标记已清理。
- 独立 Release 补充（22:44 构建）：`task-dock.exe` 85,993,984 字节已嵌入前端资产，并在无 Vite 条件下完成稀疏包身份启动与真机 UI 复验，结果见 §2.4。

## 1. 实施范围

已实施 v3 增量（不重做 v2 三岛/共享浮层）：

- `identity.rs`：MSIX/稀疏包身份检测与通知/日历/定位/Radio 授权状态、主动请求授权。
- `radios.rs` + `QuickPanel`：WinRT Radio 真实开关（Wi‑Fi / 蓝牙 / 飞行模式），写入后回读确认，失败回滚；不可用时磁贴回退打开系统设置。
- `notifications.rs` + `CalendarPanel`：`UserNotificationListener` 镜像系统通知（ToastGeneric 文本解析、单条/全部清除），与 Task Dock 通知合并展示、未读计数与权限提示。
- `local_calendar.rs` + `CalendarPanel`：`AppointmentStore` 只读本地日历，按 `YYYY-MM` 查询；日历分「Windows 本地日历」与「Task Dock 任务」两个独立分组。
- `geolocation.rs` + `weather.rs` + `WeatherPanel`：Windows 定位自动定位 + 反向地理编码城市名、Open-Meteo 空气质量 AQI（六档）、手动回退城市设置键 `desktop_shell_weather_city`、15 分钟缓存。
- `tray_items.rs` + `TrayPanelList`：真实系统项（任务视图/显示桌面/网络/蓝牙/声音/显示/个性化/锁定/睡眠）+ Task Dock 托盘项（工作台/退出）+ 快捷面板入口；不镜像第三方托盘图标。
- `preview.rs` + `native.rs` + `windows.rs` + `geometry.rs` + 新窗口 `desktop-shell-native-return`：临时查看原生任务栏/托盘（隐藏三岛、显示 `Shell_TrayWnd` 与返回浮窗、宿主自愈预览期间不重隐任务栏）；保留「切回原生任务栏（停用壳层）」。
- 打包资产：`src-tauri/msix/AppxManifest.xml`、`src-tauri/msix/Assets/*`、`src-tauri/app-manifest.xml`、`src-tauri/build.rs`（嵌入 `<msix>` 元数据）、`scripts/desktop-shell/register-sparse-msix.ps1`、CLI 探针 `src-tauri/src/desktop_shell/probe.rs`（`--desktop-shell-probe`）、WinRT COM 公寓初始化 `winrt.rs`。
- 设置页：系统集成状态、四项授权请求按钮、天气回退城市输入/恢复自动、原生预览状态提示。
- IPC/白名单/能力：`commands/desktop_shell.rs` 新增命令与白名单，`capabilities/desktop-shell.json`、`vite.config.ts` 新增返回浮窗入口，`lib.rs` 注册命令。

## 2. 已执行验证

### 2.1 自动化检查（19:40 执行）

| 检查 | 结果 | 证据 |
|---|---|---|
| TypeScript 类型检查 `npx tsc --noEmit` | 通过（无输出） | 本机执行 |
| 前端定向单测 `npx vitest run src/desktop-shell src/components/settings/DesktopShellSection.test.tsx` | 通过：5 文件 / 41 用例 | 本机执行 |
| Rust 单元测试 | **已执行（使用既有 `TASK_DOCK_TEST_MANIFEST=1` 测试清单机制）**：`desktop_shell::apps` 4/4 通过、`desktop_shell::taskbar_pins` 2/2 通过；根因是 `cargo test --lib` 未带 `TASK_DOCK_TEST_MANIFEST=1` 时 lib test 未链入 Common-Controls v6 测试清单，链接后正常启动；见 §2.6 | `target\debug\deps\task_dock_lib-b0850347f9c2552d.exe` 直接运行输出 |
| Rust 独立 `cargo check --lib` | 受并发工作树阻塞（其他会话的 `desktop_layer/metrics.rs` 编译错误/多路 cargo）；本次任务代码随后随共享 Dev 构建编译进 20:34 `task-dock.exe` 并由打包探针实际运行验证 | 构建产物与探针日志 |
| 静态文档检查 `npm run docs:check` | 报告模式：仅既有历史归档告警（含 ADR-0047 既有状态不一致），本次修改文档未见新增错误 | 命令输出 |
| 规模门禁 `npm run size:guard` | 报告模式：仅共享工作树既有超限文件；本次新增 Rust 模块均 < 500 行 | 命令输出 |

### 2.2 稀疏 MSIX 打包身份与 WinRT 探针（真机，已通过）

打包流程：`makeappx` 打包 identity MSIX → 自签证书 `CN=TaskDockDev` 导入 `LocalMachine\TrustedPeople` → 管理员 PowerShell `Add-AppxPackage -Path ...identity.msix -ExternalLocation tmp\desktop-shell-v3-accept\app` 注册成功；`Get-AppxPackage TaskDock.DesktopShell` 为 `0.3.0.0`，状态 Ok。外部目录补齐 Debug CRT 与 `WebView2Loader.dll` 后，以 `--desktop-shell-probe` 真实运行探针：

| 探针项 | 真实结果 |
|---|---|
| 打包身份 | `packaged=true`，`package_name=TaskDock.DesktopShell_0.3.0.0_neutral__22vb03cddbmke`；`mt.exe` 从 exe 提取到 `<msix>` 元数据 |
| 托盘项 | `tray_items` 返回系统 9 项 + Task Dock 2 项 |
| Wi‑Fi / 蓝牙 / 飞行模式 | `radios access=Allowed`；`available=true wifi=true bluetooth=true airplane=false wifi_supported=true bluetooth_supported=true message=null` |
| Windows 通知镜像 | `notifications access=Allowed`；读到 12 条真实系统通知（含 Windows PowerShell、ZCode 等，最新时间 `2026-12-19T09:54:48Z`） |
| Windows 本地日历 | `local_calendar status=Allowed month=2026-12 events=0` |
| Windows 定位 | `geolocation access=Allowed`，坐标约 `lat≈30.31 lon≈120.21` |
| 手动城市天气 | `weather_manual available=true city="杭州" temp=Some(1.0) aqi=Some(77) aqi_level=Some("良") hours=4` |
| 自动定位天气 | `weather_auto available=true city="杭州市" temp=Some(1.0) aqi=Some(76) aqi_level=Some("良") source=auto status=allowed hours=4` |

探针日志保留在 `tmp/desktop-shell-v3-accept/probe.log`。

### 2.3 打包身份 UI 真机验收（已通过项）

> 说明：当前打包运行的是 Debug 构建，前端 URL 指向 `http://localhost:1420`；验收期间临时启动了 Vite 开发服务器（验收后已停止）。以下「物理点击」均为真实鼠标输入，不是仅调用前端函数。

| 功能 | 结果 | 证据 |
|---|---|---|
| 壳层自动启用 | 隔离 DB 置 `desktop_shell_enabled=true` 后启动即启用：`Shell_TrayWnd` 不可见，工作区 `0,0,2560,1360`；天气岛/Dock/托盘岛可见 | `evidence-islands.png` |
| 天气面板 + AQI | 物理点击天气岛打开面板：`1°`、`杭州市 · 雪`、`空气质量 76 · 良`、4 个逐小时时段、`天气数据：Open-Meteo · 定位：Windows 定位 · 缓存 15 分钟` | `evidence-weather.png` |
| 日历与通知中心 | 物理点击托盘时钟打开：`2026年12月` 日历（19 日高亮）、专注 `25:00 · 准备开始`、Windows 本地日历空态「当日暂无本地日历日程」、Task Dock 任务空态、`通知 · 12` 列出真实系统通知（Windows PowerShell「Agent 连接中断」、ZCode「任务已完成」等） | `evidence-calendar-notifications.png` |
| 托盘面板 | 物理点击托盘 chevron 打开：`系统项 + Task Dock · 11 项`；快捷面板 6 项；系统项 9 项（任务视图/显示桌面/网络设置/蓝牙设置/声音设置/显示设置/个性化/锁定/睡眠）；Task Dock 2 项（工作台/退出）；预览与停用两个按钮 | `evidence-tray-panel.png` |
| 快速设置面板 | 物理点击 Wi‑Fi 按钮打开：Wi‑Fi `1401`、蓝牙 `8 台设备`、飞行模式 `已关闭`、节电模式 `打开设置`、显示器亮度 `--`（当前显示器不支持系统亮度控制）、音量 `100%`、电池 `60% · 充电中`；状态与真实系统一致 | `evidence-quick-panel.png` |
| 原生任务栏临时预览 | UI 点击「临时显示原生任务栏与托盘」：三岛隐藏、`Shell_TrayWnd` 可见、底部显示「返回 Task Dock 任务栏」浮窗；工作区按设计继续保留底部收缩（未让最大化窗口抖动） | `evidence-native-preview.png` |
| 返回任务栏 | 物理点击「返回 Task Dock 任务栏」浮窗：原生任务栏重新隐藏、三岛恢复可见、返回浮窗隐藏 | Win32 回读 `trayVis=False`，窗口枚举三岛可见 |
| 验收后清理 | 停止验收实例与临时 Vite；`Shell_TrayWnd` 可见、工作区 `0,0,2560,1380`；隔离 DB `desktop_shell_enabled=false`；无残留 `task-dock.exe` / watchdog 进程；会话标记清理 | Win32 回读与进程枚举 |

### 2.4 独立 Release 打包与无 Vite 验收（已通过）

- 构建修复：`src-tauri/app-manifest.xml` 的中文注释会被 Windows 资源嵌入转成 ANSI 字节，而清单声明 `encoding="utf-8"`，导致 SideBySide 激活上下文报「无效的 Xml 语法」、进程无法启动。已将清单改为纯 ASCII 注释，并在 `src-tauri/build.rs` 加入 `app-manifest.xml` 必须纯 ASCII 的构建期防回归检查；重建后内嵌清单资源为 859 字节纯 ASCII。
- 构建命令：`npm run tauri -- build --no-bundle -- --bin task-dock`（Tauri CLI 仍按 `--bins` 构建全部 bin）；`Finished release profile` 产出 `src-tauri/target/release/task-dock.exe`（85,993,984 字节，2026-12-19 22:44:45）。前端 `dist` 由 `beforeBuildCommand` 嵌入。
- 稀疏包重新注册：`scripts/desktop-shell/register-sparse-msix.ps1 -ExternalLocation tmp\desktop-shell-v3-accept\release-app -WorkDir tmp\desktop-shell-v3-accept\pkg -SkipCertificate`，注册成功：`TaskDock.DesktopShell 0.3.0.0` / Family `TaskDock.DesktopShell_22vb03cddbmke`。
- 无 Vite 探针：端口 `1420` 关闭状态下从 `release-app` 运行 `task-dock.exe --desktop-shell-probe` 退出码 0；`packaged=true package_name=Some("TaskDock.DesktopShell_0.3.0.0_neutral__22vb03cddbmke")`；`radios Allowed`、`notifications Allowed` 读到 12 条真实通知、`local_calendar Allowed events=0`、`geolocation Allowed lat≈30.31 lon≈120.21`、自动定位天气 `杭州市 0.9°C AQI 70 良`、`weather_manual 杭州 0.9°C AQI 70 良`。日志：`tmp/desktop-shell-v3-accept/release-probe.log`。
- 无 Vite 正常启动：WebView2 全部页面来自 `http://tauri.localhost/desktop-shell-*.html`（无 `localhost:1420`）；隔离 DB 启用后壳层自动生效：`Shell_TrayWnd` 不可见、工作区 `0,0,2560,1360`，三岛窗口可见。
- 无 Vite 真实鼠标点击：点击天气岛打开面板显示 `1°`、`杭州市 · 雪`、`空气质量 70 · 良`、逐小时与 `Open-Meteo · Windows 定位 · 缓存 15 分钟`；再点击托盘 Wi-Fi 按钮打开快速设置面板，显示真实 `Wi‑Fi 1401`、`蓝牙 8 台设备`、`飞行模式 已关闭`、显示器亮度不支持、`音量 100%`、`电池 60% · 充电中`（证据 `evidence-release-quick-panel.png`）。
- 清理：停止 Release 验收实例后 `Shell_TrayWnd` 可见、工作区恢复 `0,0,2560,1380`；隔离 DB 置回 `desktop_shell_enabled=false`，会话标记已清理（未触碰其他会话的 `target\debug\task-dock.exe` 进程）。

### 2.5 「已固定」与 Windows 任务栏固定项对齐（已通过）

- 来源调整：`pinned` / `dock` 不再取 Task Dock 应用库收藏（`navigation_targets.favorite`），改为读取 `%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\*.lnk`（新增 `src-tauri/src/desktop_shell/taskbar_pins.rs`）。顺序按快捷方式创建时间升序近似任务栏从左到右；开始菜单不截断数量，Dock 取前 8；任务栏固定目录不可用时才回退应用库收藏。
- 目标映射与合成项：按 exe 路径（大小写/斜杠归一）或显示名匹配 Task Dock 应用库目标；未匹配的固定项保留为 `winpin:<快捷方式文件名>` 合成项，图标用真实 exe 通过 `nav_app_icon(exePath)` 提取，点击通过 `ShellExecuteW("open", .lnk)` 启动（后端校验仅允许任务栏固定目录内真实存在的 `.lnk`）。
- 刷新：每次打开开始菜单触发菜单可见性事件时重新读取 Windows 固定项，Dock 同步刷新。
- 真机验证（对齐后 Release 构建 `2026-12-20 00:07`，无 Vite）：
  - 探针 `step=taskbar_pins count=9`：`File Explorer`、`酷狗音乐`、`微信`、`douyin`、`钉钉`、`Visual Studio Code`、`迅雷`、`Google Chrome`、`Task Manager`，9 项 exe 全部解析成功；其余打包能力仍为 `Allowed`（12 条通知、定位杭州 AQI 66 良）。
  - 开始菜单「已固定」显示 `9`，9 项全部使用真实图标；Dock 显示同一列表前 8 项（少 `Task Manager`），与 Windows 固定目录数量/内容一致。
  - 未入库固定项可搜索：搜索 `code` 命中 `Visual Studio Code`（以及应用库中的 `ZCode`）。搜索 `vscode` 目前不命中（无别名键），可按显示名或 exe 名搜索。
  - 证据：`docs/acceptance/desktop-shell-v3-20261219/evidence-taskbar-pins-align.png`。
- 清理：已停止验收实例；`Shell_TrayWnd` 可见、工作区恢复 `0,0,2560,1380`；隔离 DB `desktop_shell_enabled=false`，会话标记清理。

### 2.6 已固定体验补全：中文名 / 搜索别名 / 自动同步（2026-12-20 00:24 单测，01:21–01:26 Release 真机复验）

- 中文友好名：未入库的系统内置固定项中，`explorer.exe` 显示「文件资源管理器」、`Taskmgr.exe` 显示「任务管理器」（`apps.rs::pin_friendly_name`）；品牌应用保留原名。
- 搜索别名：固定项补充原快捷方式名、英文紧凑名（`visualstudiocode`）、首字母缩写（`vsc`）与常见别名（`vscode`、`vs code`、`explorer`、`资源管理器`、`taskmgr`、`谷歌浏览器` 等），并生成对应拼音键；匹配到应用库的固定项目同样追加别名。搜索 `vscode` 现在可命中 `Visual Studio Code`。
- 自动同步：Dock 每 4 秒调用 `desktop_shell_apps`；`taskbar_pins.rs` 按固定目录签名（`.lnk` 文件名 + 创建/修改时间）做进程内缓存，目录未变化时不重复 COM 解析；`desktop_shell_apps` 改为 `async + spawn_blocking`，避免主线程阻塞。提示卡文案更新为“自动同步”。
- 验证：
  - Rust 单测（`TASK_DOCK_TEST_MANIFEST=1` 构建的测试 exe 直接运行）：`desktop_shell::apps` 4/4 通过（含中文名与别名用例）；`desktop_shell::taskbar_pins` 2/2 通过，`real_taskbar_pin_dir_reads_safely` 输出 `taskbar_pins count=9` 及 9 项真实 exe（`explorer.exe`、`KuGou.exe`、`Weixin.exe`、`douyin.exe`、`DingTalk.exe`、`Code.exe`、`ThunderStart.exe`、`chrome.exe`、`taskmgr.exe`）。
  - 前端：`npx tsc --noEmit` 通过；`shellModel.test.ts` + `shell-windows.test.tsx` 2 文件 22 用例通过。
  - **Release 复验（01:21–01:26）**：在其他会话编译错误修复后重新构建 Release（`Finished release profile in 28m 47s`，exe 86,192,640 字节 / 01:21:53），复制到 `release-app`。探针退出码 0：`packaged=true`、`step=taskbar_pins count=9`（9 项名称/exe 全部解析）、`radios access=Allowed`、`done=true`。
  - **UI 复验（隔离 APPDATA 固定目录，复制真实 9 个 `.lnk` 到临时目录，未改动用户真实固定项）**：开始菜单「已固定」= 9 项、真实图标 9/9，名称为 `钉钉、酷狗音乐、微信、迅雷、抖音、文件资源管理器、Google Chrome、任务管理器、Visual Studio Code`；提示卡已更新为“自动同步”。搜索 `vscode` → `1 个结果 / Visual Studio Code / Windows 固定`。
  - **Dock 自动同步复验**：不打开菜单，删除临时固定目录中的 `钉钉.lnk`，5.2 秒后 Dock 固定项由 `[钉钉, 酷狗音乐, 微信, 迅雷, 抖音, 文件资源管理器, Google Chrome, 任务管理器]` 变为 `[酷狗音乐, 微信, 迅雷, 抖音, 文件资源管理器, Google Chrome, 任务管理器, Visual Studio Code]`；放回 `钉钉.lnk` 后 5.2 秒恢复原列表。验证了 4 秒轮询、目录签名缓存失效与顺序稳定。
  - 截图说明：复验期间主机处于锁屏桌面，PowerShell 桌面截图只能抓到锁屏壁纸，未保存/未引用误导性截图；本轮证据为 CDP DOM 实测输出与探针输出。上一张 `evidence-taskbar-pins-align.png` 仍为 00:07 版本（当时内置项尚未中文化）。
  - 清理：已停止本次 Release 实例与看护进程；`Shell_TrayWnd` 可见、工作区恢复 `0,0,2560,1380`；隔离 DB `desktop_shell_enabled=false`、会话标记清理；临时 fake-appdata 与锁屏截图已删除。

## 3. 未执行 / 受限项（如实记录）

| 项目 | 状态 | 说明 |
|---|---|---|
| Radio 真实写入切换（Wi‑Fi / 蓝牙 / 飞行模式） | 未执行（主动规避风险） | 探针已验证 `Allowed` 与真实状态读取，UI 已显示真实 SSID/设备数/飞行模式；为避免断开当前网络与 8 台蓝牙设备，未实际点击切换开关。写入后回读与失败回滚逻辑目前由代码与单测覆盖 |
| 系统通知清除（单条 / 全部） | 未执行（主动规避风险） | 已读取并展示用户真实 12 条系统通知；为避免清空用户现有通知，未执行清除动作 |
| Windows 本地日历真实事件渲染 / 月切换 | 部分执行 | 授权 `Allowed`、面板空态已验证；当前账户本地日历事件数为 0，因此真实事件条目与跨月加载未执行 |
| 独立发布包 UI 验收 | 已完成（§2.4） | Release 前端资产已嵌入，无 Vite 条件下通过打包身份探针、壳层启动与真实点击复验；正式对外分发仍需受信任代码签名与安装器集成（本地 Release 构建不等同于集成快照正式包） |
| 多显示器、100%/150% DPI、深色主题 | 未执行 | 当前仅主屏 2560×1440 @125% 真机验收 |
| Rust 单测运行 | 已执行（2026-12-20 00:24） | 使用 `TASK_DOCK_TEST_MANIFEST=1` 后 lib test exe 可运行；`desktop_shell::apps` 4/4、`desktop_shell::taskbar_pins` 2/2 通过。直接运行未带该环境变量构建的旧测试 exe 仍会 `0xc0000139`，构建命令见 `docs/DEVELOPMENT.md` |
| 00:24 后新增的别名/缓存/轮询 Release UI 复验 | 已执行（2026-12-20 01:21–01:26，已完成） | Release 重新构建成功并复制到 `release-app`；探针与 UI 复验见 §2.6（中文名、`vscode` 搜索命中、Dock 目录变化自动同步）；因主机锁屏未更新截图，以 CDP 实测输出为证据 |
| Rust 独立 `cargo check --lib` | 受并发任务阻塞 | 检查期间其他会话修改 `desktop_layer/metrics.rs` 产生类型错误；本次改动已随 Dev 构建编译并由打包探针真实运行验证 |

## 4. 遗留风险与后续动作

- 自签开发证书 `CN=TaskDockDev` 已导入 `LocalMachine\TrustedPeople`，稀疏包 `TaskDock.DesktopShell` 仍注册且外部位置指向 `tmp\desktop-shell-v3-accept\release-app`；正式分发前应替换为正式签名/打包流程，或按需 `Remove-AppxPackage TaskDock.DesktopShell` 清理开发包。
- 本地 Release 已不依赖 Vite；正式对外发布仍需从集成快照构建并走正式签名/安装器流程（本报告中的本地 Release 属诊断与验收构建）。
- 另发现 `src-tauri/app-manifest.xml` 必须保持纯 ASCII（`build.rs` 已加防回归检查）；修改清单注释时需同步遵守，否则会再次触发 SideBySide 激活上下文错误。
- 天气逆地理编码使用 BigDataCloud 公共接口（失败显示「当前位置」），手动城市地理编码与天气来自 Open-Meteo；均为外部网络依赖。
- 通知文本可能因应用实现不同缺少 ToastGeneric 字段，已有「来自 {app} 的通知」降级。
- 本次改动与 v1/v2 及其他会话改动同处未提交工作树，未提交 Git；交付时需按精确路径复核后单独提交。

## 5. 验收证据

- `docs/acceptance/desktop-shell-v3-20261219/evidence-islands.png`
- `docs/acceptance/desktop-shell-v3-20261219/evidence-weather.png`
- `docs/acceptance/desktop-shell-v3-20261219/evidence-calendar-notifications.png`
- `docs/acceptance/desktop-shell-v3-20261219/evidence-tray-panel.png`
- `docs/acceptance/desktop-shell-v3-20261219/evidence-quick-panel.png`
- `docs/acceptance/desktop-shell-v3-20261219/evidence-native-preview.png`
- `docs/acceptance/desktop-shell-v3-20261219/evidence-release-quick-panel.png`
- `docs/acceptance/desktop-shell-v3-20261219/evidence-taskbar-pins-align.png`
- 原始现场 log：`tmp/desktop-shell-v3-accept/probe.log`、`tmp/desktop-shell-v3-accept/release-probe.log`、`tmp/desktop-shell-v3-accept/align-release-probe.log`