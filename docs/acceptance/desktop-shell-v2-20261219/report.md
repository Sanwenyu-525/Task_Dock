# 桌面壳层 v2（完整功能任务栏）实施与验证记录 · 2026-12-19

> 结论：**代码与前端自动化验证通过；原生真机验收未执行（环境阻塞）**。
> 方案：[v2-full-taskbar.md](../../features/desktop-shell/v2-full-taskbar.md) / [ADR-0048](../../adr/0048-desktop-shell-full-taskbar.md)。

## 1. 环境与范围

| 项 | 值 |
|---|---|
| 日期/时区 | 2026-12-19，UTC+8 |
| 工作区 | `D:\Develop\task_dock`（共享工作树，存在其他任务未提交改动） |
| 实施范围 | 三岛（天气/Dock/托盘）+ 共享浮层 7 面板、真实系统指标与动作、开始菜单账户/电源与 hover 统一、文档与 ADR |
| 未包含 | Explorer 原生托盘图标枚举、WinRT Radio 硬开关、系统级通知镜像、多显示器副任务栏 |

## 2. 已执行验证

| 验证 | 命令/方式 | 结果 |
|---|---|---|
| 前端类型检查 | `npm run typecheck` | **通过（exit 0）** |
| 前端定向单测 | `npx vitest run src/desktop-shell/shellModel.test.ts src/desktop-shell/shellDataModel.test.ts src/desktop-shell/shell-windows.test.tsx src/desktop-shell/panels.test.tsx src/components/settings/DesktopShellSection.test.tsx` | **41/41 通过**（5 个测试文件） |
| 前端视觉冒烟（mock IPC） | Playwright 打开 Vite dev 的 4 个壳层入口，注入 `__TAURI_INTERNALS__` mock，依次截取 Dock / 天气岛 / 托盘岛 / 开始菜单（磁贴 hover、电源菜单）/ 快速设置 / 日历通知 / 托盘面板 / 蓝牙 / 系统资源 / 天气面板 | 10 张截图人工核对：布局、悬停填充、账户与电源区、各面板内容与真实数据字段渲染正常（证据 `.tmp/v2-preview-*.png`） |
| 文档检查 | `node scripts/docs-check.mjs` | 退出码 0；新增/修改文档无链接错误（仅既有历史归档告警） |
| 规模守卫 | `npm run size:guard` | 报告模式；壳层新增/修改文件均未超限（最大 `StartMenuApp.tsx` 421 行、`mod.rs` 532 行、`metrics.rs` 486 行） |
| Rust 编译检查 | `cargo check --lib --message-format=short` | **ENVIRONMENT BLOCKED（共享工作树并发改动）**：首次检查被并发任务 `src-tauri/src/desktop_layer/desktop_files.rs:120` 的 `E0382 borrow of moved value: name` 阻塞；随后其他任务在同一 `desktop_shell` 目录开展 v3 增量实现（新增/改动 `identity.rs`、`radios.rs`、`notifications.rs`、`local_calendar.rs`、`geolocation.rs`、`weather.rs`、`commands/desktop_shell.rs` 等），检查输出仅包含这些未完成改动（`windows` crate 特性/API 未启用、`reqwest` 缺 `query` 特性、`local_calendar::ensure_access` 未定义、天气命令参数不匹配），v2 既有模块未报编译错误；按共享工作区规范未修改他人文件。另：`scripts/agent-build-command.mjs` 因手动 Dev watcher 持续占用重型构建槽位而等待。 |

## 3. 未执行项（需真机/隔离桌面环境）

- 原生运行：启用壳层后的四窗口创建、三岛定位、透明区点击穿透、浮层锚点定位与前台提升/失焦收起。
- 真实数据：电池、内存、固定磁盘、SetupAPI 蓝牙设备电量、WLAN SSID、输入法布局、音量/亮度读写。
- 系统动作：任务视图（Win+Tab）、显示桌面（Win+D）、锁定/睡眠/关机/重启（关机/重启需真机授权确认，未在本次执行）。
- 天气联网获取与超时降级（本机网络下未在真机运行壳层验证）。
- 原有四层恢复兜底回归（关闭/退出、Ctrl+Win+T、看护进程、crash marker 自愈）与 Win 键钩子矩阵。
- 深浅主题 + 125% DPI 真机截图核对。

## 4. 证据路径

- 前端单测日志：`.tmp/vitest-shell.log`
- 类型检查/守卫日志：`.tmp/typecheck.log`、`.tmp/size-guard.log`、`.tmp/docs-check.log`
- Rust 检查日志：`.tmp/check-direct.log`（外部错误位置）
- 视觉冒烟截图：`.tmp/v2-preview-{dock,weather,tray,menu,menu-power,quick,cal,traymenu,bt,sysmon,weatherpanel}.png`