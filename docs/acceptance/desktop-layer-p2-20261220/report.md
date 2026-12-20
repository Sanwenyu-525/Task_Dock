# 桌面层 P2 第一阶段 · 接管原生图标与第二次原型验证（2026-12-20）

- 功能文档：`docs/features/desktop-layer/README.md`「P2 接管原生图标（2026-12-20，第一阶段）」
- 决策：`docs/adr/0048-desktop-layer-workerw-attachment.md`
- 结论：**第一阶段已实现并通过自动化检查，并完成 Windows 原生右键菜单增量；完整 P2 原生操作与原生活跃桌面整链验收未完成**。接管开关独立、默认关闭、开启需确认；关闭/退出/崩溃由正常恢复、看护子进程与 crash marker 三重兜底。

## 1. 第二次原型验证（真实桌面）

执行方式：桌面被其他窗口遮挡时，用 `prototype.ps1` 只通过 `ShowWindow` / `EnableWindow` 短暂操作原生图标视图，`finally` 恢复；不移动光标、不抢前台、不调用 `0x7402`、不改系统设置。证据：`tmp/acceptance/desktop-layer-p2/20261220/prototype.ps1`、`prototype.json`。

初始层级（Windows 11 22631）：`WorkerW(723430) → SHELLDLL_DefView(527016) → SysListView32 "FolderView"(590452)`，三者均可见/启用。

| 试验 | 桌面空白处命中（`ChildWindowFromPointEx`，跳过不可见/禁用/透明） | 刷新 `WM_COMMAND 0x7103` 后 | 900ms 内自发恢复 |
| --- | --- | --- | --- |
| 隐藏 `SysListView32` | `SHELLDLL_DefView(527016)`（右键/框选仍被原生视图拦截） | 仍隐藏，句柄不变 | 否 |
| 隐藏 `SHELLDLL_DefView` | `WorkerW(723430)` | 不恢复显示，句柄不变 | 否 |
| 隐藏 `SysListView32` + 禁用 `SHELLDLL_DefView` | `WorkerW(723430)` | 仍禁用 + 隐藏，命中仍为 WorkerW | 否 |

结论：接管采用 **隐藏 `SysListView32` + `EnableWindow(SHELLDLL_DefView, FALSE)`**，恢复时按原启用/可见性还原；不依赖刷新后会失效的 `0x7103` 消息，也不调用会持久化「隐藏桌面图标」的 `0x7402`。原型结束恢复后 `DefView enabled=true`、`ListView visible=true`。

未执行（标记清楚）：真实鼠标右键菜单 / 框选 / 「原生列表与层同时响应同一次操作」需要真实输入注入或人工操作，本次未移动光标、未抢前台；带活跃桌面层挂载 + Explorer 的联调仍为 `ENVIRONMENT BLOCKED`（独立验收桌面无 Progman）。

## 2. 第一阶段实现

| 部件 | 位置 | 说明 |
| --- | --- | --- |
| 接管与恢复 | `src-tauri/src/desktop_layer/icons.rs` | 枚举 `Progman`/`WorkerW`（兼容 24H2 子 WorkerW）下 `SHELLDLL_DefView` + `SysListView32`；隐藏列表、禁用视图；用 `CWP_SKIPINVISIBLE|CWP_SKIPDISABLED|CWP_SKIPTRANSPARENT` 命中测试确认空白处不再命中原生视图；记录原始状态并还原 |
| 恢复兜底 | `icons.rs`、`src-tauri/src/main.rs` | `--desktop-layer-icons-watchdog <pid>` 看护子进程在父进程退出后恢复；启动 crash marker `desktop-layer-icons.session` 自愈并写回接管设置 false；监听 `wallpaper://reattached` 在 Explorer 重启后重新接管新句柄 |
| 状态与命令 | `desktop_layer/{mod,commands}.rs`、`db/settings.rs`、`commands/settings.rs` | 设置 `desktop_layer_take_over_icons`（默认 false）；`desktop_layer_set_take_over_icons` 仅设置/主窗可调；关闭桌面层同步释放；状态新增 `take_over_icons`、`icons_last_error`；`desktop_layer_desktop_files` 允许桌面层读取 |
| 设置 UI | `src/components/settings/DesktopLayerSection.tsx` | 独立开关；开启前确认对话框；未挂载时禁用并说明；显示已接管 / 失败原因；如实列出第一阶段未补齐项 |
| 桌面层图标视图 | `src/desktop-layer/DesktopIconSurface.tsx`、`useDesktopLayerIcons.ts`、`desktop-layer.css` | 四分区（开发项目 / 文档资料 / 常用应用 / 待整理）、真实 Shell 图标（复用现有 `fs_thumbnail(..., iconFallback=true)`）；单选 / Ctrl 加选 / Shift 连选；双击打开（手动双击判定，兼容转发消息）；右键「打开 / 打开方式 / 在资源管理器中显示 / 暂存到 Task Dock / 属性」；双击空白隐身；待整理分区刷新按钮；极淡分区底座，中央留壁纸 |

### 第一阶段未完成（不满足完整 P2 发布标准）

- 原生 Shell 右键菜单含第三方扩展项、拖拽排序 / 拖到文件夹、重命名 / 删除到回收站 / 撤销、Windows 新建菜单、剪切 / 复制 / 粘贴（含贴图）、对齐 / 自动排列 / 刷新、手动归类与可撤销「一键整理」、第三方角标。
- 真实挂载 + 接管联调（需要带 Explorer 的测试会话；独立桌面无 Progman）、Explorer 重启后重接管的真机验证、多缩放/多宽度、输入法、桌面壳共存、Release 性能。

## 3. 检查结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `npx tsc --noEmit` | 通过 | 本机执行 |
| 前端定向 Vitest（desktop-layer / DesktopLayerSection / DesktopLite） | 7 文件 / 55 用例通过 | 含新增 `DesktopIconSurface` 6 用例（原生菜单加载/子菜单/失败降级）、`DesktopLayer` 接管图标视图 1 用例、设置区接管确认/未挂载禁用 2 用例 |
| 前端生产构建 + 入口 CSS 检查 | 通过：生成成功；`CHECK-PASSED`（1 个 CSS / 18549 规则） | `.tmp/dl-p2-build.log`、`.tmp/dl-p2-dist` |
| Rust 定向单测 `desktop_layer::` | 21 通过 / 0 失败 / 2 ignored（真实桌面图标往返 + 真实 Shell COM 枚举默认忽略） | `tmp/acceptance/desktop-layer-p2/20261220/rust-tests-shell-menu.log` |
| Rust 真实桌面隐藏/恢复往返 | 通过（仅在有其他窗口遮挡桌面时执行；恢复后复核 DefView enabled、ListView visible） | `tmp/acceptance/desktop-layer-p2/20261220/rust-live-icons.log` |
| Rust 真实 Shell COM 菜单枚举 | 通过：临时文本文件经 `IContextMenu` 枚举到可执行项（不执行命令；部分扩展输出一次 `CreateFile() Error: 5` 未影响枚举） | `tmp/acceptance/desktop-layer-p2/20261220/rust-live-shell-menu.log` |
| 独立桌面原生集成验收（挂载层 + 开启接管 + 实际点击） | 未执行 / `ENVIRONMENT BLOCKED` | 独立验收桌面无 Explorer/Progman；本轮未在用户当前桌面常驻开启桌面层 |

## 4. 增量：Windows 原生 Shell 右键菜单（2026-12-20）

为补齐 P2「与原生右键菜单逐项对照、含第三方扩展项」缺口，新增原生 Shell 菜单接入：

- **后端** `src-tauri/src/desktop_layer/shell_menu.rs`：
  - `SHParseDisplayName` + `SHBindToParent` 取得父 `IShellFolder` 与子 PIDL，`GetUIObjectOf` 取 `IContextMenu`（存在时转 `IContextMenu3`）；
  - `QueryContextMenu` + `WM_INITMENUPOPUP` 后递归枚举菜单项（最多 3 层子菜单、保留禁用态、去掉快捷访问键标记）；
  - 所选项目必须同一父目录（不同目录多选返回校验错误，前端降级只显示任务快捷项）；每个窗口同时只保留一个菜单会话（60s 过期）；
  - 点击菜单项后在原 STA 线程 `InvokeCommand`，IPC 立即返回（不等可能弹出的属性/确认等模态窗口）；执行失败记 warn 日志；
  - 新命令 `desktop_layer_shell_menu_prepare / invoke / dismiss`，仅桌面层与桌面舱窗口可调，路径走现有绝对路径与保护目录校验。
- **前端** `src/lib/bridge/desktopLayer.ts`、`src/desktop-layer/DesktopIconSurface.tsx`、`desktop-layer.css`、locales：
  - 右键图标时先显示任务快捷项，同时异步请求 Windows 原生菜单；加载中显示占位，失败显示降级提示；
  - 原生菜单项显示在「Windows 菜单」分组，子菜单以缩进分组展开，禁用项不可点；
  - 点击原生项调用 invoke 并消费会话；关闭/切换菜单或请求过期时调用 dismiss，避免泄漏 STA 工作线程。
- **验证**：`cargo test --lib desktop_layer::` **21 passed / 0 failed / 2 ignored**；单独运行 `live_shell_menu_lists_items_for_temp_file --ignored` 通过（真实 Windows Shell COM 枚举到可执行项，不执行命令）；前端 **7 文件 / 55 用例**通过；`tsc` 通过；生产构建与入口 CSS 检查通过（18549 规则）。
- **边界**：未做真实挂载层上的鼠标右键端到端点击（仍受独立验收桌面无 Explorer 限制）；多选跨目录、菜单项图标、第三方扩展的图标/自定义绘制暂不支持；Shell 命令本身的模态窗口与执行结果由 Windows 负责，无应用内撤销 Toast。

## 5. 证据与后续

证据目录（本机，未入库）：`tmp/acceptance/desktop-layer-p2/20261220/`（新增 `rust-tests-shell-menu.log`、`rust-live-shell-menu.log`）。

后续按 P2 发布清单补齐：文件操作（应用内重命名/新建/剪切复制粘贴与撤销、删除到回收站/撤销）→ 拖拽排序与拖到暂存架 → 分区手动归类/一键整理与可撤销 → 带 Explorer 的真实挂载整链验收与 Release 性能复测。