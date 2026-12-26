# 桌面壳层 v3 · 系统深度集成增量方案

> 状态：已实施（2026-12-19，代码、类型检查与定向前端单测通过；真机验收范围与未执行项见 `docs/acceptance/desktop-shell-v3-20261219/report.md`）。
> 基线：已实现的 v2 完整功能任务栏（三岛 + 共享浮层），见 [v2-full-taskbar.md](v2-full-taskbar.md)、ADR-0048、[README](README.md)。视觉原型：`output/taskbar-beautify.html`（「完整功能任务栏 · 拟态液态玻璃 v3」）。
> 本方案只描述 **v2 之上需要新增/替换的增量**，不重做 v2 已完成的三岛布局、共享浮层、系统资源、蓝牙电量、音量/亮度、电源菜单、任务视图、显示桌面、运行态应用、磨砂快照与恢复兜底。

## 1. 背景与已确认决策

v2 已经把 v3 原型的三岛布局与大部分面板落地，但为了不引入打包身份与重权限 API，v2 明确留下了几块后续阶段能力。结合 2026-12-19 讨论，v3 的目标就是补齐这些「系统深度集成」缺口：

| 能力 | v2 现状 | v3 增量目标 | 用户决策 |
|---|---|---|---|
| Wi‑Fi / 蓝牙 / 飞行模式 | 快速设置磁贴以状态展示 + 打开系统设置 | **真实开关**（WinRT Radio API），状态回读/失败回滚 | 后者：必须真实可切换 |
| Windows 通知 | 只展示 Task Dock 自有 `notification_history` | 用 `UserNotificationListener` **镜像系统通知**（列表/角标/清除），与 Task Dock 通知并存；原生 toast 保留 | 接受「镜像 + 原生横幅保留」 |
| 日历/日程 | 读取 Task Dock 任务 `tasks.due_at` | 接入 **Windows 本地系统日历**（`AppointmentStore`，不接 Outlook）；Task Dock 任务保留为独立分组 | 本地日历 |
| 天气定位 | 服务端 IP 粗略定位 + 失败回退杭州坐标 | **Windows 定位服务自动定位**（`Geolocator`），失败回退设置里手动选城市；补空气质量 AQI | 自动定位 |
| 隐藏图标/托盘 | 托盘面板只列 Task Dock 自有面板入口 | 隐藏图标面板列**真实系统项 + Task Dock 自身托盘项**；新增**临时查看原生任务栏/托盘**兜底（可返回），保留「切回原生任务栏」永久停用 | 不镜像第三方图标，走兜底 |
| 打包身份 | NSIS 未打包 | 引入**稀疏 MSIX 打包身份**（首选）承载受限能力与用户授权 | 确认增加打包身份 |

**v3 仍不做**：Explorer 第三方托盘图标枚举/点击/镜像、注入 Explorer、替换 Shell、多显示器副任务栏、自建窗口缩略图列表（任务视图仍调原生 `Win+Tab`）、Win+A/S/N/X 原生浮层接管。Wi‑Fi 只做开关与状态，不做热点列表/连接切换（仍进系统设置）。

## 2. 架构增量

在现有 `src-tauri/src/desktop_shell/` 上新增（不改已有三岛窗口模型与恢复链路）：

```
desktop_shell/
├─ identity.rs        打包身份与能力探测（是否打包、各能力可用/授权状态）
├─ radios.rs          WinRT Radio：枚举/读写/回读 Wi-Fi、蓝牙、飞行模式
├─ notifications.rs   UserNotificationListener：系统通知镜像 + 清除；与 Task Dock 通知聚合
├─ local_calendar.rs  WinRT AppointmentStore：本地系统日历读取、按月缓存、变更刷新
├─ geolocation.rs     WinRT Geolocator：定位授权/坐标；失败回退设置城市
├─ tray_items.rs      系统项 + Task Dock 托盘项清单与动作路由（替代前端写死的面板入口）
└─ preview.rs         临时查看原生任务栏/托盘状态（隐藏三岛、显示 Shell_TrayWnd、返回浮窗）
```

- `native.rs`：宿主自愈 `enforce_shell_rect` 与 `TaskbarCreated`/定时器需要识别 `native_preview` 标志——预览期间**不隐藏** `Shell_TrayWnd`，但仍保持工作区收缩（原生任务栏高 48 DIP < 预留 64 DIP，不重叠）。
- `windows.rs`：新增小浮窗 `desktop-shell-native-return`（约 260×40 DIP，位于预留条上方居中，显示「返回 Task Dock 任务栏」），仅在预览模式显示；随壳层启停创建/销毁。
- `geometry.rs`：新增返回浮窗位置纯函数与单测（居中、底边 = 主屏底 − 64 DIP − 10 DIP，屏幕内收敛）。
- `mod.rs`：`ShellState` 增加 `native_preview: bool`、`panel` 沿用 v2；`status()` 增加 `native_preview`、集成授权摘要（或独立 `integrations` 命令）。
- `weather.rs`：`locate()` 改用 `geolocation.rs` 优先（不再无条件 IP 定位 + 杭州兜底）；新增 Open-Meteo 空气质量请求与 AQI 映射；手动城市设置作为回退。
- `agenda.rs` / `CalendarPanel.tsx`：`desktop_shell_agenda(month)` 兼容保留 Task Dock 任务，同时新增系统日历事件字段（`events` + `calendar_status`）；前端分「本地日程」「Task Dock 任务」两组展示。
- `TrayPanelList.tsx`：改成读取 `desktop_shell_tray_items()` 的真实清单；顶部保留 v2 的快捷面板入口（可选分组「快捷面板」）。
- `QuickPanel.tsx`：4 个磁贴改为真实 Radio 开关（Wi‑Fi / 蓝牙 / 飞行模式）与降级项（节电模式）；保留音量/亮度滑杆与电池。
- `desktop-shell-panels.css` / `TrayIsland.tsx`：tray chip/图标状态改为真实 Radio/网络状态；预览模式返回浮窗样式。

前端继续保持现有结构（`FlyoutApp` 共享浮层、`TrayIsland`/`Dock`/`WeatherIsland` 三岛），不新增 WebView 窗口除 `desktop-shell-native-return` 外。

## 3. 功能详细设计

### 3.1 打包身份与权限（`identity.rs` + 稀疏 MSIX）

- **首选稀疏包（Sparse MSIX）**：`AppxManifest.xml` 描述包身份与能力，`Application` 的 `Executable` 指向安装目录 `task-dock.exe`；不改变 NSIS 安装目录、更新流程与 `%APPDATA%\com.taskdock.desktop` 数据路径。
- **开发/验收注册**：自签证书导入受信任根/开发者模式后，运行 `scripts/desktop-shell/register-sparse-msix.ps1`（打包身份包 → 签名 → 把 `src-tauri/msix/Assets` 部署到外部位置 `Assets/` → `Add-AppxPackage -ExternalLocation`）；卸载用 `Remove-AppxPackage` 或脚本 `-Unregister`。清单引用的视觉资产（`Assets/Square44x44Logo.png` 等，尺寸须符合清单要求：44×44 / 150×150 / 310×310 / 50×50 / 310×150）**运行时从外部位置解析，不来自 `.msix`**；外部位置缺 `Assets/` 时，带包身份的窗口在任务栏会显示为空白图标。正式发布证书与安装器集成单列（需受信任代码签名证书），集成时安装器同样需把 `Assets/` 部署到安装目录。
- **Manifest 能力（以 Batch 0 实测为准）**：
  - `<uap:Capability Name="userNotificationListener" />`
  - `<uap:Capability Name="appointments" />`
  - `<DeviceCapability Name="location" />`
  - 蓝牙/Radio 所需能力按本机探测结果补（可能为 `bluetooth` / `radios` 或无需声明）；
  - 只声明实际用到的受限能力，保持最小权限。
- **Batch 0 能力探针**（必须先做，结果决定后续批次）：最小稀疏包示例中依次调用并记录：
  1. `UserNotificationListener::RequestAccessAsync` + `GetNotificationsAsync(Toast)` + `NotificationChanged` + `ClearNotification`；
  2. `AppointmentManager::RequestStoreAsync(AllCalendarsReadOnly)` + `FindAppointmentsAsync`；
  3. `Radio::RequestAccessAsync` + 枚举 `Radio` + `SetRadioStateAsync(On/Off)` + 回读 State；
  4. `Geolocator::RequestAccessAsync` + `GetGeopositionAsync`；
  记录：是否需要打包身份、是否弹系统授权、拒绝后的错误码、是否需要 UI 线程（STA/MTA）与超时行为。
- **降级矩阵**（探针失败时按此实现，禁止伪造状态）：
  - 未打包/拒绝通知：通知面板只展示 Task Dock 通知 + 提示「系统通知镜像需打包版并授权」；
  - 拒绝日历：系统日程分组显示授权提示 + 「重试授权/打开设置」；Task Dock 任务仍显示；
  - Radio 不可用：开关禁用并显示原因 + 「打开系统设置」按钮（不显示假开/关）；
  - 定位不可用：显示「定位不可用」+ 设置中手动城市回退。

### 3.2 Radio 真实开关（`radios.rs` + `QuickPanel`）

- 后端：
  - `Radio::GetRadiosAsync()` 枚举；按 `RadioKind::WiFi` / `RadioKind::Bluetooth` 筛选（飞行模式：若系统暴露对应 Radio 则用；否则以同时关闭 Wi‑Fi+蓝牙实现，并记住切换前状态用于关闭飞行模式时恢复）。
  - 状态回读：`Radio.State`（On/Off/Disabled）；写入：`SetRadioStateAsync(RequestRadioState::On/Off)`，等待完成（带超时）后**回读**确认；失败返回 `AppError::Unavailable` 并附带系统错误。
  - 授权：首次调用 `Radio::RequestAccessAsync()`（按 WinRT 要求切到 UI/STA 线程），结果缓存 + 可重试。
  - 刷新：快速设置面板打开期间 800ms 轮询（或 `StateChanged` 订阅可用时事件驱动）；托盘图标状态来自 `desktop_shell_metrics` 扩展字段 `radios { wifi, bluetooth, airplane }`（1s 快照节流，仅在壳层启用时）。
- 前端 `QuickPanel`：
  - 磁贴 `Wi-Fi` / `蓝牙` / `飞行模式` 点击调用 `desktop_shell_set_radio(kind, !current)`；调用中禁用并显示 loading；成功后以返回真实状态更新；失败 toast + 回滚到回读值。
  - 「节电模式」保持 v2 行为（打开系统设置或真实 API 探测可用后再接），不伪造。
  - 飞行模式开启时 Wi‑Fi/蓝牙磁贴显示为被动关闭（跟随），点击任一磁贴时提示需先关闭飞行模式或自动退出飞行模式（实现时二选一并写明）。
- 验收：切换后在 Windows 设置/托盘原生菜单确认状态一致；拒绝授权/API 失败路径显示禁用与说明。

### 3.3 Windows 通知镜像（`notifications.rs` + 通知中心 UI）

- 后端：
  - 权限状态：`Unknown / Allowed / Denied / Unavailable(未打包)`；`desktop_shell_request_permission("notifications")` 触发 `UserNotificationListener::Current().RequestAccessAsync()`（按 API 要求 UI 线程）；拒绝持久化到设置 `desktop_shell_integration_denied: string[]`，不反复弹窗。
  - 允许时：`GetNotificationsAsync(NotificationKinds::Toast)` 拉取当前列表；订阅 `NotificationChanged`（或 2s 轮询，若事件订阅在本机不稳定）增量刷新；映射：
    ```rust
    struct ShellSystemNotification { id: u32, app_name: String, title: String, body: String, created_at: String /*ISO*/, }
    ```
  - 内容解析：`UserNotification.Notification.Content.GetXml()` → 解析 `<text>` 节点：前 1–2 条作 title/body（去重/截断 200 字）；解析失败显示 `来自 {app_name} 的通知`。
  - 清除：`desktop_shell_clear_system_notification(id)` → `ClearNotification(id)`；`desktop_shell_clear_system_notifications()` → `ClearNotifications()`；回读列表。
  - 缓存仅内存；不写日志、不落库（隐私）。
- 与 Task Dock 通知合并展示：
  - v2 `desktop_shell_agenda` 已返回 `notification_history` 未读项并支持 `desktop_shell_clear_notifications`（标已读）；v3 保留该命令兼容，并在新命令 `desktop_shell_notification_center()` 返回：
    ```ts
    { permission, system: SystemNotification[], taskdock: TaskDockNotification[], unread: number }
    ```
  - 通知中心 UI（在 `CalendarPanel` 通知块）：按时间倒序混合展示，每条带来源标识（系统/Task Dock 图标或标签）；「全部清除」同时清系统通知 + 标已读 Task Dock 通知；空态/拒绝态明确文案；时钟按钮未读点依据 `unread > 0`。
  - 原生 toast 保留（不修改系统通知设置/注册表）。
- 验收：允许 → 用测试通知（Task Dock 自身发一条系统 toast 或系统设置触发）确认列表/未读/清除；拒绝 → 提示 + 仅 Task Dock 通知；权限撤销后刷新显示拒绝态。

### 3.4 本地系统日历（`local_calendar.rs` + `CalendarPanel`）

- 后端：
  - 授权/打开：`AppointmentManager::RequestStoreAsync(AppointmentStoreAccessType::AllCalendarsReadOnly)`（若触发授权/权限失败返回 `PermissionRequired`/`Unavailable`）；缓存 store；失败可重试。
  - 查询：`FindAppointmentsAsync(start, range)`；月视图取当月 1 日 00:00 至下月 1 日 00:00（本地时区）作为 `month_events`；单日议程取当天 00:00–24:00；读取 `Subject`、`StartTime`、`Duration`/`EndTime`、`Location`、`Details`（截断 200 字）、`Organizer`、`IsAllDay`；按开始时间排序；重复/全天事件由系统展开。
  - 刷新：`AppointmentStoreChanged` 事件若可用则失效缓存；否则面板打开时拉取 + 60s 缓存。
  - 输出结构（新增命令）：
    ```ts
    desktop_shell_local_calendar(month: "YYYY-MM") -> { status, events: LocalEvent[] }
    ```
  - `agenda.rs` 现有 `desktop_shell_agenda(month)` 继续返回 Task Dock 任务与通知（兼容不改）；`CalendarPanel` 同时调用两者：月历圆点合并「本地日程」与「Task Dock 任务截止日」；选中日议程显示两个分组：「本地日程」（系统日历）与「Task Dock 任务」；本地日历不可用时仅显示授权提示 + Task Dock 任务。
- 前端：
  - 月历/今日/上下月沿用 v2 组件；日期圆点区分来源色；日程行显示时间、标题、地点、时长；空态区分「本月无日程」/「未授权本地日历」。
  - 专注计时沿用 v2 实现，不改。
- 验收：授权允许且有真实日历事件 → 月视图圆点/当日列表正确；无事件空态；拒绝授权/未打包提示；月份切换不越界。

### 3.5 天气自动定位 + 空气质量（`geolocation.rs` + `weather.rs`）

- 定位：
  - `Geolocator::RequestAccessAsync()`（必须 UI 线程）→ `Allowed` 后 `GetGeopositionAsync()`（超时 5s）；取得经纬度；状态 `granted/denied/unavailable` 缓存。
  - 城市名：使用反向地理编码（如 BigDataCloud 免 Key 接口或 Nominatim，带超时与 User-Agent；失败显示「当前位置」）；不把原始坐标写日志。
  - 定位失败/拒绝：读取设置 `desktop_shell_weather_city`（手动城市，经 Open-Meteo Geocoding 解析坐标）；仍失败显示 `--°` +「定位不可用」；**不再无条件回退杭州坐标**（可保留「默认城市：杭州」作为设置里一键选项，需用户手动选）。
- 天气数据：沿用 Open-Meteo 当前/逐小时/逐日；新增空气质量接口 `air-quality-api.open-meteo.com/v1/air-quality?current=us_aqi,pm2_5`；`us_aqi` 映射六档中文/英文等级与对应色（优/良/轻度/中度/重度/严重）；AQI 请求失败不影响天气主数据显示（aqi 为 null）。
- 缓存：内存 + 可选文件缓存 15 分钟；离线显示上次缓存与「离线缓存 · HH:mm」；无缓存显示不可用占位。
- 前端：`WeatherIsland` 显示温度/现象/城市（窄屏截断）；`WeatherPanel` 追加 AQI 标签与发布机构/更新时间；定位授权状态在设置页「桌面壳层 → 系统集成」展示与重试。
- 验收：本机授权定位 → 与 Windows 天气/地图经纬度核对；拒绝定位 → 设置手动城市生效；断网 → 缓存；AQI 与 Open-Meteo 返回值一致。

### 3.6 隐藏图标面板 + 临时原生任务栏预览（`tray_items.rs` / `preview.rs`）

- **隐藏图标面板**（`TrayPanelList` 升级）：
  - 顶部保留「快捷面板」网格（v2 的天气/蓝牙/系统资源/网络与声音/日历通知/开始菜单入口）以避免功能倒退。
  - 新增「系统项」网格，全部是真实动作：任务视图、显示桌面、切换输入法、打开网络设置(`ms-settings:network-status`)、打开蓝牙设置(`ms-settings:bluetooth`)、打开个性化/任务栏设置(`ms-settings:personalization`)、锁定、睡眠（电源危险项仍走确认）。
  - 新增「Task Dock」网格：复用现有托盘菜单/主进程动作（打开工作台、显示胶囊、壳层设置、退出 Task Dock 等；以 `tray_items.rs` 实际枚举为准；退出/关机类走确认）。
  - 面板底部区分两个按钮：
    - **「临时显示原生任务栏与托盘」** → `desktop_shell_set_native_preview(true)`；
    - **「切回原生任务栏（停用壳层）」** → 现有 `desktop_shell_restore_native`（带确认）。
  - 不展示任何 mock 第三方图标。
- **临时预览状态机（`preview.rs` + `mod.rs` + `native.rs`）**：
  - `enter_preview`：关闭当前浮层 → 隐藏 `desktop-shell-weather/dock/tray` 三岛窗口 → 显示 `Shell_TrayWnd`（`SW_SHOW`）→ 显示 `desktop-shell-native-return` 小浮窗（顶部/底部居中位于预留条上方，文字「返回 Task Dock 任务栏」）→ `native_preview=true`，广播 `desktop-shell://native-preview { active:true }`。
  - 宿主自愈改造：`HostShared`/`enforce_shell_rect` 每分钟（v2 是 1s 定时器）执行时，若 `native_preview=true` 则**只保证工作区仍为 bottom−reserved**，不调用 `ShowWindow(SW_HIDE)`；`TaskbarCreated` 在预览期间把任务栏重新显示但不隐藏（保持预览可用）；退出预览后立即恢复隐藏并校准工作区。
  - 点击返回浮窗：调用 `desktop_shell_set_native_preview(false)`（仅允许 `desktop-shell-native-return` / Dock / 面板窗口）→ 隐藏 `Shell_TrayWnd` → 隐藏返回浮窗 → 重新显示三岛 → `native_preview=false` → 广播事件；面板不自动重开。
  - 预览期间应用退出/`Ctrl+Win+T`/调用 `restore_native`：先退出预览并正常恢复原生；crash/看护进程沿用 v1 显示原生任务栏 + 写回原始工作区（预览时工作区仍收缩，原始工作区在 marker 中，能正确还原）。
  - 预览期间 `desktop_shell_status.native_preview=true`；设置页可显示「当前正在预览原生任务栏」。
  - `taskbar_hidden` 字段语义不变（实时回读）；预览时如实为 false。
- 验收：点击「临时显示原生任务栏」→ 三岛消失、原生任务栏（含托盘/开始）出现、返回浮窗可见；点击返回 → 恢复三岛、原生任务栏隐藏、工作区仍底部 1360；预览期间等 >5s 自愈不会把任务栏重新隐藏；预览中点击「切回原生」可正常永久停用。

## 4. IPC 契约增量

| 命令 | 入参 | 返回 | 允许窗口 |
|---|---|---|---|
| `desktop_shell_integrations_status` | — | `{ packaged: boolean, notifications: PermissionState, calendar: PermissionState, location: PermissionState, radios: PermissionState }` | 设置窗口 / 面板窗口 |
| `desktop_shell_request_permission` | `kind: "notifications"\|"calendar"\|"location"\|"radios"` | `PermissionState` | 面板窗口 / 设置窗口 |
| `desktop_shell_set_radio` | `kind: "wifi"\|"bluetooth"\|"airplane"`, `enabled: boolean` | `RadiosState { wifi, bluetooth, airplane, available }` | 面板窗口（Dock 不写） |
| `desktop_shell_notification_center` | — | `{ permission, system: SystemNotification[], taskdock: TaskDockNotification[], unread }` | 面板窗口 |
| `desktop_shell_clear_system_notification` | `id: number` | `boolean` | 面板窗口 |
| `desktop_shell_clear_system_notifications` | — | `boolean` | 面板窗口 |
| `desktop_shell_local_calendar` | `month: "YYYY-MM"`（可选，默认本月） | `{ status: PermissionState, events: LocalCalendarEvent[] }` | 面板窗口 |
| `desktop_shell_weather_settings` / `desktop_shell_set_weather_city` | — / `city: string \| null` | 设置/天气快照 | 设置窗口 / 面板窗口 |
| `desktop_shell_tray_items` | — | `TrayItem[]`（`{ id, group: "system"\|"taskdock", label, icon, action, confirm? }`） | 面板窗口 / Dock |
| `desktop_shell_set_native_preview` | `preview: boolean` | `DesktopShellStatus` | `desktop-shell-native-return`、Dock、面板窗口 |
| 扩展既有 `desktop_shell_metrics` | — | 增加 `radios { wifi, bluetooth, airplane }`、`weather_city/定位状态`? 保持兼容可选字段 | 沿用 v2 白名单 |
| 保留 v2 命令 | `desktop_shell_agenda`、`desktop_shell_clear_notifications`（Task Dock 通知标已读）、`desktop_shell_weather`、`desktop_shell_system_action`、`desktop_shell_set_volume/brightness`、`desktop_shell_toggle_panel`、`desktop_shell_set_island_metrics`、`desktop_shell_set_flyout_metrics`、`desktop_shell_backdrop(kind)`、`desktop_shell_restore_native` | 保持兼容 | 按 v2 + 新窗口白名单 |

新事件：`desktop-shell://native-preview { active }`、`desktop-shell://notification-center { unread }`（可选轻量角标推送）、`desktop-shell://integrations-changed`（权限变化时）。保留 v2 事件 `desktop-shell://panel`、`desktop-shell://menu-visibility`、`apps-changed`。

## 5. 设置与数据

- 新增设置键（`db/settings.rs` + 白名单 + 校验 + 前端 `Settings` 类型 + 设置页控件）：
  - `desktop_shell_integration_denied`: `string[]`（记录用户已拒绝的能力，避免重复弹窗；默认 `[]`）
  - `desktop_shell_weather_city`: `string | null`（手动回退城市；默认 null=自动定位）
- 不新增数据表、不改现有表结构；系统通知/日历事件/定位坐标仅内存 + 天气轻量缓存（可选 `data_dir/desktop-shell-weather-cache.json`，退出清理）。
- 打包清单与签名文件放置：`src-tauri/msix/AppxManifest.xml`（或 Tauri bundle 配置引用的清单模板）+ 开发用自签脚本（不入库私钥）；构建/注册流程写入 `docs/DEVELOPMENT.md` 对应章节。

## 6. 分批实施

| 批次 | 内容 | 依赖/产出 |
|---|---|---|
| **V3-0 能力探针** | 最小稀疏包 manifest + 自签注册脚本；逐项验证通知、日历、Radio、定位权限与线程要求 | 探针报告（每个 API：是否需打包/弹窗/拒绝行为/错误码）；更新本方案能力清单与降级路径；不改产品代码 |
| **V3-1 打包与身份层** | `identity.rs`、设置页「系统集成」状态区、`desktop_shell_integrations_status`/`request_permission`、安装/开发注册脚本 | 设置页可看到打包状态与各能力授权；未打包/拒绝时明确提示 |
| **V3-2 Radio 真实开关** | `radios.rs` + metrics 扩展 + `QuickPanel` 磁贴真实切换 + 状态回读/失败回滚 | `cargo check`；真机 Wi‑Fi/蓝牙/飞行模式切换与系统状态核对；拒绝/失败路径 |
| **V3-3 通知镜像** | `notifications.rs` + `notification_center` 命令 + CalendarPanel 通知区合并 + 未读角标 | 真机允许/拒绝/清除/新通知实时刷新；原生 toast 保留 |
| **V3-4 本地日历** | `local_calendar.rs` + `CalendarPanel` 本地日程分组 + 月历圆点合并 | 真机授权/空态/真实事件/月份切换；Task Dock 任务保留 |
| **V3-5 自动定位天气** | `geolocation.rs` + `weather.rs` 改造 + AQI + 手动城市回退 + 设置项 | 真机定位成功/拒绝/断网缓存/AQI；城市设置持久化 |
| **V3-6 托盘项与原生预览** | `tray_items.rs` + `TrayPanelList` 分组清单 + `preview.rs` + `desktop-shell-native-return` 窗口 + 宿主自愈适配 + 返回事件 | 真机预览/返回/自愈不误隐藏/切回原生/预览中退出与强杀恢复 |
| **V3-7 文档与验收** | 更新 README/ADR-0049/ARCHITECTURE/DEVELOPMENT/验收报告；样式与规模门禁；全量定向测试 + 原生验收 | 验收报告（已执行/未执行/阻塞如实记录）与截图证据 |

## 7. 测试与验收要点（增量）

1. **打包/权限**：未打包运行（NSIS Dev）→ 设置页显示「未打包，通知/日历不可用」且不崩溃；注册稀疏包 → 各能力按探针结果弹出授权；拒绝后不重复弹窗、设置页可重新请求/打开系统设置。
2. **Radio**：快速设置三磁贴真实切换 Wi‑Fi/蓝牙/飞行模式；从 Windows 设置改变后回到面板状态同步；切换失败（权限/Radio 报错）回滚并 toast；无 Wi‑Fi/无蓝牙设备时磁贴禁用/标注不可用。
3. **通知**：允许 → 触发真实通知，列表/未读数/清除正确；Task Dock 通知与系统通知不重复；拒绝/撤销权限后提示明确。
4. **本地日历**：真实系统日历有/无事件两种；授权拒绝空态；月切换与今天；Task Dock 任务仍显示在独立分组。
5. **天气**：自动定位真实城市，拒绝定位回退手动城市；离线缓存；AQI 正确映射；Open-Meteo 超时不影响壳层启动。
6. **托盘/预览**：TrayPanelList 分组真实动作可用；临时预览显示原生任务栏 + 返回浮窗，等待 ≥5s 不被自愈重隐；返回恢复三岛；预览中 `Ctrl+Win+T`/切回原生/强杀/退出恢复正确；工作区始终 1380→1360→1380 可回读。
7. **回归 v2**：三岛、开始菜单、共享浮层焦点/失焦收起、音量/亮度/系统资源/蓝牙设备/运行态应用/显示桌面/任务视图/磨砂背景/四层恢复全部回归通过。
8. 自动化：新增纯函数单测（AQI/天气码、日历事件映射、tray_items 分组、geometry 返回窗定位、preview 状态机可用纯逻辑部分）；前端面板单测（Radio 开关待定/回滚、通知列表混合与清除、日历分组空态、托盘项渲染）；`tsc`、`size:guard`、`docs:check`。

## 8. 风险与回退

| 风险 | 影响 | 应对 |
|---|---|---|
| 稀疏包签名/注册在用户机器失败或被安全软件拦截 | 通知/日历/Radio 不可用 | V3-0 实测并记录；设置页显示「未打包/注册失败」原因；降级矩阵保底；安装器集成另评 |
| WinRT 线程模型（STA/UI 线程）与 Tauri 命令异步线程冲突 | 授权弹窗不出现/死锁 | 按 API 要求经主线程/专用 STA 线程调度；所有调用设超时；不持全局锁跨 await |
| Radio API 在部分网卡/系统版本行为不一 | 开关失败或状态滞后 | 以 `SetRadioStateAsync` 完成后回读为准；失败回滚；状态轮询兜底 |
| `UserNotificationListener` 返回 XML 结构差异 | 标题/正文解析缺失 | 解析失败降级为来源应用名；不崩不阻塞清除 |
| `AppointmentStore` 数据量大/无日历账户 | 月视图慢/空 | 按月范围查询 + 60s 缓存；空态提示；超时降级 |
| 原生预览期间自愈/TaskbarCreated 把任务栏重新隐藏 | 预览闪烁/不可用 | `native_preview` 标志进入宿主状态；自愈/重注册分支跳过隐藏；单测 + 真机等待验证 |
| 返回浮窗遮挡窗口/点击冲突 | 影响使用 | 放在预留条上方居中、紧凑 260×40；无焦点不抢；退出预览即隐藏销毁或隐藏 |
| 天气定位/反向地理编码依赖网络 | 位置/城市名失败 | 坐标本地缓存、手动城市、离线缓存；反向编码失败显示「当前位置」+ 温度照常 |
| 模块膨胀/文件超限 | 门禁失败 | 新能力单一模块 <500 行；`QuickPanel`/`CalendarPanel`/`TrayPanelList` 增量拆分组件 |

## 9. 涉及文件清单（增量）

**Rust 新增**：`src-tauri/src/desktop_shell/{identity,radios,notifications,local_calendar,geolocation,tray_items,preview}.rs`；可能新增 `src-tauri/msix/AppxManifest.xml` 与开发注册脚本。
**Rust 修改**：`desktop_shell/{mod,native,windows,geometry,weather,agenda,snapshot,metrics}.rs`、`commands/desktop_shell.rs`、`commands/system.rs`（如需打开系统设置 URI 复用）、`db/settings.rs`、`commands/settings.rs`、`lib.rs`（命令注册/托盘动作复用）、`capabilities/desktop-shell.json`（新窗口 `desktop-shell-native-return` 权限）。
**前端新增**：`src/desktop-shell/{hooks/useNotificationCenter.ts, hooks/useIntegrations.ts, panels/NativeReturn.tsx?}` 及必要子组件。
**前端修改**：`src/desktop-shell/{QuickPanel,CalendarPanel,TrayPanelList,WeatherIsland,WeatherPanel,TrayIsland,Dock,FlyoutApp}.tsx`、`desktop-shell-panels.css`/`desktop-shell.css`、`src/lib/bridge/desktopShell.ts`、`src/lib/contracts/models/settings.ts`、`src/locales/*/desktop-shell.ts`、`src/components/settings/DesktopShellSection.tsx`（系统集成状态与天气城市）、对应的 `*.test.ts(x)`。
**文档**：`docs/features/desktop-shell/{README.md,v3-plan.md}`、ADR-0049（打包身份与系统能力边界）、`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md`、验收报告 `docs/acceptance/desktop-shell-v3-*/report.md`。

## 10. 待确认/默认假设

- 假设稀疏包可在本机以自签方式注册并用于 Dev 验收；正式发行签名证书与安装器集成不在本方案首批实现内（V3-0 后单列评估）。
- 假设用户接受「系统通知镜像 + 原生 toast 保留」「本地日历为主、Task Dock 任务保留独立分组」「定位失败可手动选城市」。
- 飞行模式语义按本机 Radio 能力实现（有独立 Radio 用独立；没有则同时切换 Wi‑Fi+蓝牙并记住恢复状态）。