# ADR-0049：桌面壳层 v3 系统深度集成（稀疏包身份、Radio、通知镜像、本地日历与定位）

- 状态：Accepted（2026-12-19，用户确认 v3 方案后实施）
- 相关：[桌面壳层 v3 增量方案](../features/desktop-shell/v3-plan.md)、[v2 完整任务栏](../features/desktop-shell/v2-full-taskbar.md)、[ADR-0047](0047-desktop-shell-taskbar-replacement.md)、[ADR-0048 桌面壳层 v2](0048-desktop-shell-full-taskbar.md)

## 背景

桌面壳层 v2 已完成三岛布局、共享浮层、系统指标与基础面板，但以下能力依赖打包身份、受限 WinRT API 或额外系统授权，v2 明确留作后续：

- 快速设置磁贴只能打开系统设置页，无法真实切换 Wi‑Fi / 蓝牙 / 飞行模式；
- 通知中心只展示 Task Dock 自有 `notification_history`，无法镜像 Windows 系统通知；
- 日历只读 Task Dock 任务，无法展示 Windows 本地系统日历；
- 天气使用服务端 IP 粗略定位并在失败时固定回退杭州坐标；
- 托盘面板只列 Task Dock 面板入口，缺少真实系统项与临时查看原生任务栏的兜底。

## 决策

1. **引入稀疏 MSIX（Sparse MSIX）清单模板**：保留现有 NSIS/开发目录与数据路径，用最小能力集（`runFullTrust`、`userNotificationListener`、`appointments`、`location`）承载受限能力；开发期走 `src-tauri/msix/AppxManifest.xml` + `scripts/desktop-shell/register-sparse-msix.ps1` 自签注册；正式签名证书与安装器集成另评。
2. **所有 v3 能力显式降级、不伪造状态**：新增 `identity::IntegrationsStatus`（打包身份 + 通知/日历/定位/Radio 权限），未打包或拒绝时各功能返回 `unavailable/denied` 与可读提示，并保留 v2 能力。
3. **Radio 真实开关**：`radios.rs` 经 WinRT `Radio` 枚举、`RequestAccessAsync`、`SetStateAsync` + 回读确认；无独立飞行模式 Radio 时以同时关闭 Wi‑Fi+蓝牙并记住恢复状态实现；失败回滚；未打包/无权限时前端磁贴回退打开系统设置。
4. **通知镜像而非替换**：`notifications.rs` 经 `UserNotificationListener` 拉取 `Toast` 通知、按 `ToastGeneric` 绑定提取文本、支持单条/全部清除；原生 toast 保留；通知中心与 Task Dock 未读通知合并展示，`desktop_shell_clear_notifications` 保持兼容。
5. **Windows 本地日历为主**：`local_calendar.rs` 只读 `AppointmentStore`（`AllCalendarsReadOnly`），按月查询并缓存授权状态；日历面板分「Windows 本地日历」与「Task Dock 任务」两个独立分组，保留 v2 任务能力。
6. **天气自动定位 + 手动回退**：`geolocation.rs` 优先 `Geolocator` 授权与坐标，反向地理编码城市名；失败/拒绝不再无条件回退杭州，改由设置键 `desktop_shell_weather_city` 手动城市回退，并新增 Open-Meteo AQI（US AQI 六档）。定位/天气缓存 15 分钟。
7. **托盘项与原生预览**：`tray_items.rs` 提供系统真实动作 + Task Dock 托盘项（不枚举第三方图标）；`preview.rs` 维护 `native_preview` 临时预览状态（隐藏三岛、显示 `Shell_TrayWnd` 与 `desktop-shell-native-return` 返回浮窗、保持工作区收缩）；`native.rs` 自愈在预览期间不再隐藏任务栏；「切回原生任务栏」仍为永久停用。
8. **白名单最小权限**：新增命令沿用窗口白名单；`desktop_shell_set_radio` 仅共享浮层可调，原生预览仅返回浮窗/Dock/共享浮层可调；新增窗口 `desktop-shell-native-return` 纳入 capabilities。

## 后果

- **正面**：系统开关、通知、日历、定位具备真实数据源与明确权限状态；打包与未打包运行均可优雅降级；保留 v2 全部交互与恢复兜底。
- **代价/约束**：
  - 通知镜像与本地日历在未注册稀疏包/未授权时不可用（设置页如实提示）；
  - WinRT 调用为同步阻塞调用，命令层放入 `spawn_blocking`，授权弹窗在不同系统版本上的行为需真机验收；
  - 定位/反向地理编码与 AQI 引入外部网络依赖（有超时与缓存）；
  - 原生预览依赖宿主状态标志，需回归 `TaskbarCreated`/自愈/强杀恢复路径。