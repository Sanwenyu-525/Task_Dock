# ADR 0048 · 桌面壳层 v2：三岛 + 共享浮层的完整功能任务栏

## 状态

Accepted（2026-12-19，基于用户确认的「完整功能任务栏 · 拟态液态玻璃 v3」原型；方案全文见 [v2-full-taskbar.md](../features/desktop-shell/v2-full-taskbar.md)）。

## 背景

ADR-0047 的首版桌面壳层只实现了居中 Dock + 双栏开始菜单（应用启动与搜索），系统托盘、天气、任务视图、快速设置、日历与海量系统状态均未接入。随后多轮原型迭代（`output/taskbar-beautify.html`，在线预览 `app_17m9brks5un`）确认了完整任务栏的视觉与交互，包括三岛布局、拟态液态玻璃、开始菜单账户/电源区、蓝牙设备电量、磁盘/内存、回原生按钮等，用户确认「就这样了，写一个方案，然后实施」。

## 决策

1. **三岛 + 一个共享浮层**：新增 `desktop-shell-weather`（左）与 `desktop-shell-tray`（右）两个不聚焦窄窗口，保留 `desktop-shell-dock`；把原 `desktop-shell-menu` 泛化为共享浮层，承载 7 种面板（menu/quick/cal/tray/bt/sysmon/weather），按面板锚点（居中/左/右）动态定位。拒绝全宽单窗口方案（透明区域仍拦截鼠标），也不为每个面板建独立 WebView2 窗口（内存过高）。
2. **真实系统数据与操作优先**：电池/内存/磁盘/蓝牙设备电量/网络 SSID/音量/亮度/运行进程/任务与通知全部走 Win32 / WLAN / SetupAPI / 现有 SQLite；电源操作走系统 API。不复制原型里的演示数值（12°、76%、罗技鼠标等）。
3. **不引入新依赖**：沿用现有 `windows-sys 0.60`，仅追加特性开关；蓝牙电量通过 SetupAPI 设备属性 `{104EA319-6EE2-4701-BD47-8DDBF425BBE5}` pid 2 读取。
4. **保留四层恢复兜底与最小权限**：新增命令按窗口白名单（三岛/浮层/设置窗口）分流；`desktop_shell_enabled` 仍只允许设置窗口写入；回原生按钮直接调用 `desktop_shell_restore_native`，真机恢复真实 Windows 任务栏，不绘制假原生条。
5. **壁纸快照扩展**：启用时分别抓取天气/Dock/托盘三块区域，前端在各自窗口内模糊+染色+噪点呈现玻璃质感；浮层仍使用主题渐变 + backdrop 模糊。
6. **诚实的边界**：Explorer 原生托盘图标跨进程枚举、WinRT Radio 硬开关、多屏副任务栏、系统级通知镜像不在本轮；快速设置磁贴本轮打开对应 Windows 设置页，系统通知面板直接消费 Task Dock 自身的 `notification_history`。

## 后果

- 正面：完整任务栏功能落地到真实壳层；窗口数量维持 4 个 WebView2；数据真实、无演示值；首版恢复链路与 Win 键钩子不受影响。
- 负面/风险：新增 Windows API 较多，需要真机逐项验证（特别是亮度、WLAN SSID、蓝牙属性、电源特权）；无电池/不支持亮度的设备需优雅降级；`desktop-shell-menu` 标签保留但语义已成为共享浮层，文档与白名单需同步。