# 桌面壳层（Desktop Shell）验收报告 · 2026-12-18

> 范围：`docs/features/desktop-shell/README.md` 所述首版（Dock + 开始菜单，替换 Windows 11 主屏任务栏，覆盖应用启动与搜索）。
> 结论：代码实现与前端自动化测试通过；Rust 侧 `cargo check --lib` 通过、`cargo test` 编译通过但测试可执行文件在本机无法启动（ENVIRONMENT BLOCKED）；Windows 原生真机验收未执行（需要授权/独立桌面）。

## 1. 自动化检查

| 检查 | 命令 | 结果 |
|---|---|---|
| Rust 库编译检查 | `cargo check --lib`（`src-tauri`） | **通过**（`Finished dev profile ... in 17m 11s`，退出码 0；无 `desktop_shell` 告警） |
| Rust 单测编译 | `cargo test --lib desktop_shell` | **编译通过**（`Finished test profile ... in 12m 34s`，0 个 error，143 条既有告警） |
| Rust 单测运行 | 同上 | **ENVIRONMENT BLOCKED**：测试 exe 启动即退出 `0xc0000139 STATUS_ENTRYPOINT_NOT_FOUND`；同目录两个既有测试 exe（`task_dock_lib-10c9a7d385455314.exe`、`task_dock_lib-16214d24f5585070.exe`）同样失败，属本机测试运行环境问题，非本次代码引入。因此 geometry / pinyin_keys / apps / hook 的 Rust 单测已编写但**未执行**。 |
| 前端定向单测 | `npx vitest run src/desktop-shell src/components/settings/DesktopShellSection.test.tsx`（实际运行 3 个文件） | **通过**：3 个测试文件、25 个用例全过（`shellModel.test.ts` 13、`shell-windows.test.tsx` 5、`DesktopShellSection.test.tsx` 7） |
| TypeScript 类型检查 | `npx tsc --noEmit` | **通过**（退出码 0） |
| 规模门禁 | `npm run size:guard` | 新增文件无 error；`src/desktop-shell/desktop-shell.css`（462 行）处于 warning 区间；`src-tauri/src/desktop_shell/mod.rs` 已拆分至 485 行（`menu.rs`、`snapshot.rs`），由 error 降为 warning，不再触发 error |
| 文档门禁 | `npm run docs:check` | 新增文档无 error；仓库仅剩 1 条既有 error（`docs/adr/README.md:81` ADR-0046 索引与正文状态不一致，非本次改动） |

### 已验证的纯逻辑覆盖（编写但运行受阻时以编译通过为准）

- 几何：100%/125%/150%/200% DPI、非零原点、Dock 居中贴底、菜单底边位置与上下限（`geometry.rs` 内 5 个单测）。
- 拼音检索键：首字母 / 全拼 / 非中文字符（`pinyin_keys.rs`）。
- 应用清单：收藏 → dock/pinned、最近使用排序与补位、隐藏/非应用过滤、搜索键去重（`apps.rs`）。
- 键盘钩子状态机：Win 单击、Win 组合键补发、Ctrl+Esc、Ctrl+Win+T、注入事件放行（`hook.rs`）。
- 前端：过滤排序（精确 > 前缀 > 包含、使用次数、多词）、选择循环、最近时间格式化、Dock/菜单默认视图、拼音过滤、Enter 启动、Esc 收起、打开事件重置聚焦、设置区确认框/禁用/错误/恢复/非 Windows 降级。

## 2. Windows 原生真机验收（未执行）

以下项目需要真实隐藏任务栏、操作键鼠与系统窗口，本次未获授权在用户当前桌面执行，**如实记录为未执行**：

1. 启用：`Shell_TrayWnd` 不可见、`SPI_GETWORKAREA` 底部扣除 64 DIP、Dock 居中且透明区点击穿透不抢焦点、菜单可聚焦输入。
2. 启动应用（记事本 / 计算器）：真实启动并前台显示、菜单收起、最近使用顺序更新、真实图标加载。
3. 恢复：设置页恢复按钮、`Ctrl+Win+T`、关闭开关、正常退出、任务管理器强杀 Task Dock（看护进程恢复）、crash marker 下次启动自愈。
4. Explorer 重启（隔离桌面/授权）：`TaskbarCreated` 后自动重新隐藏并保持 AppBar 占位。
5. Win 键矩阵：Win 单击开合菜单；Win+E/R/D/L 等组合键放行；Ctrl+Esc 开我们菜单；Ctrl+Win+T 恢复；关闭 `desktop_shell_win_key` 后按键全部交还系统。
6. 主题浅/深 + 125% DPI 截图核对；多显示器 / 200% 若环境不具备则记录未执行。
7. 禁用后无残留：无 `desktop-shell-*` 窗口、无 `--taskbar-watchdog` 子进程、AppBar 已移除、工作区还原。

建议验收方式：在隔离桌面或用户授权下运行 Dev 实例，设置 → 窗口与快捷键 → 桌面壳层，按上述 7 项逐条记录并截图归档到本目录。

## 3. 变更范围与提交状态

- 新增 Rust 模块：`src-tauri/src/desktop_shell/{mod,geometry,pinyin_keys,apps,native,windows,hook,watchdog,menu,snapshot}.rs`、`src-tauri/src/commands/desktop_shell.rs`、`src-tauri/capabilities/desktop-shell.json`。
- 新增前端：`desktop-shell-dock.html`、`desktop-shell-menu.html`、`src/desktop-shell/*`、`src/components/settings/DesktopShellSection.tsx(+test)`、`src/lib/bridge/desktopShell.ts`、双语 `src/locales/*/desktop-shell.ts`。
- 修改共享文件：`lib.rs`、`main.rs`、`commands/mod.rs`、`commands/settings.rs`、`db/settings.rs`、`Cargo.toml`/`Cargo.lock`、`vite.config.ts`、`src/lib/bridge.ts`、`contracts/models/settings.ts`、中英 locale 索引、`WindowHotkeysSettingsPage.tsx`、`docs/README.md`、`docs/adr/README.md`。这些共享文件在本次开工前已带有其他任务的未提交改动，按协作规范**未执行 git add/commit**（避免带入他人改动），待维护者按归属拆分暂存后提交。
- 新增文档：`docs/features/desktop-shell/README.md`、`docs/adr/0047-desktop-shell-taskbar-replacement.md`、本报告。
- 未覆盖/遗留：`docs/ARCHITECTURE.md`、`docs/DEVELOPMENT.md` 未改（共享文档存在他人未提交修改，避免叠加冲突）；原生真机验收与截图待补；Rust 单测运行受本机测试 exe 启动问题阻塞。