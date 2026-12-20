# 桌面层 P2 · 接管原生图标、原生右键菜单、文件操作与分区整理（2026-12-20）

- 功能文档：`docs/features/desktop-layer/README.md`「P2 接管原生图标（2026-12-20，第一阶段 + 原生菜单 + 文件操作与分区整理增量）」
- 决策：`docs/adr/0048-desktop-layer-workerw-attachment.md`
- 结论：**P2 第一阶段、Windows 原生右键菜单、应用内文件操作（重命名 / 回收站删除与撤销 / 复制剪切粘贴 / 新建）与分区手动归类 / 拖拽改分区 / 可撤销一键整理已实现并通过自动化检查；真实活跃桌面挂载整链与拖拽排序等仍待补齐**。接管开关独立、默认关闭、开启需确认；关闭/退出/崩溃由正常恢复、看护子进程与 crash marker 三重兜底。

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

## 5. 增量：应用内文件操作与分区整理（2026-12-20）

在原生 Shell 右键菜单之上补齐日常操作闭环，仍不建表、不移动磁盘文件（剪切 / 粘贴为用户显式文件操作）：

- **重命名临时窗口**：`desktop_layer/{prompt,windows}.rs`、`desktop-layer-prompt.html`、`src/desktop-layer/{PromptApp,prompt-main}.tsx`、`desktop-layer-prompt.css`、`capabilities/desktop-layer.json`。桌面层本身不放文本输入；打开 `desktop-layer-prompt` 普通可聚焦小窗并自动选中主名（保留扩展名），Enter 提交 / Esc 或失焦取消；后端校验绝对路径与保护目录、复用既有 rename 核心，成功后广播 `desktop-layer://prompt-result`，失败保留窗口并显示原因；桌面层关闭 / 退出时强制销毁。
- **删除到回收站与撤销**：右键先弹层内确认条（无 `window.confirm`），调用既有 `fsDeleteJobStart(paths, false)` + `finishFileJob`；成功后刷新并显示层内 Toast「已移入回收站 N 项 · 撤销」10 秒，撤销调用 `fsUndoDeleteJobStart`；不提供永久删除入口。
- **文件剪贴板**：复制复用 `fs_copy_paths_to_system_clipboard`（CF_HDROP）；剪切走新命令 `desktop_layer_clipboard_write(paths, true)`，额外写 `Preferred DropEffect = DROPEFFECT_MOVE`（必需格式，写失败整体回退原剪贴板，不静默降级成复制）；`clipboard_read_files_for_paste` 增加 `effect: copy/cut`。空白右键读取剪贴板后显示「粘贴到桌面」（复制走 `fsCopyJobStart`、剪切走 `fsMoveJobStart`，冲突 `rename`，同目录剪切不移动）；「新建」复用 `fs_windows_new_menu_list/create/dismiss`。
- **分区手动归类与一键整理**：手动归类存既有 `application_settings` 键 `desktop_layer_zone_overrides`（`{version:1, zones:{路径:分区}}`，最多 500 项）；`desktop_layer_zone_overrides_replace` 仅桌面层 / 桌面舱可调，逐项校验路径位于桌面目录内与分区枚举、整表原子写入；`DesktopFiles` 增加 `auto_zone` 与 `zone_overrides`。右键「移到分区」/ 拖拽到分区卡片写 override（移到自动分区时清除）；「整理 N 项」弹确认面板（目录→开发项目、exe/msi→常用应用、其余→文档资料），确认后一次性写 override 并给 10 秒快照撤销；只改视图不移动磁盘文件。
- **前端模块拆分（控制文件规模）**：`DesktopIconSurface.tsx`（359 行）只做选择与组合；`useIconMenus.ts`（256）管理菜单与原生菜单 / 新建菜单会话释放；`useIconFileActions.ts`（332）管理文件操作与 Toast；`DesktopIconZones.tsx`（145）、`DesktopIconMenus.tsx`（274）、`DesktopIconDialogs.tsx`（133）、`iconSurfaceModel.ts`（162）负责展示与纯模型。

### 检查结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `npx tsc --noEmit` | 通过 | `.tmp/dl-fileops-tsc-final.log` |
| 前端定向 Vitest（desktop-layer / DesktopLayerSection / DesktopLite） | **7 文件 / 65 用例通过** | `.tmp/dl-fileops-vitest-all.log` |
| 前端生产构建 + 入口 CSS 检查 | 通过：生成 `desktop-layer-prompt.html` 等入口；`CHECK-PASSED`（1 个 CSS / 18611 规则） | `.tmp/dl-p2-build.log`、`.tmp/dl-p2-css.log`、`.tmp/dl-p2-dist` |
| Rust 定向单测 `desktop_layer::` | **25 通过 / 0 失败 / 2 ignored**（真实桌面图标往返 + 真实 Shell COM 枚举默认忽略） | `tmp/acceptance/desktop-layer-p2/20261220/rust-tests-fileops-2.log` |
| Rust 剪贴板平台单测 `clipboard::platform::tests` | **47 通过 / 0 失败**（含新增 `Preferred DropEffect` 解析 / 剪切标记必需格式用例） | `tmp/acceptance/desktop-layer-p2/20261220/rust-tests-clipboard-cut.log` |
| Rust 文件剪贴板导出单测 `file_workspace::clipboard_export::` | **5 通过 / 0 失败** | `tmp/acceptance/desktop-layer-p2/20261220/rust-tests-clipboard-export.log` |
| 真实桌面挂载 + 接管 + 鼠标端到端点击 / 提示窗输入 | 未执行 / `ENVIRONMENT BLOCKED` | 独立验收桌面无 Explorer/Progman；本轮未在用户当前桌面常驻开启桌面层 |

### 边界（未覆盖项）

- 本轮不做应用内 Ctrl+C/X/V 键盘快捷键与贴图粘贴（插件键盘转发收不到可靠 keydown），仅提供菜单操作与系统剪贴板互通。
- 拖拽仅支持桌面层内改分区，不支持拖拽排序 / 拖到文件夹 / 拖入暂存架（OLE 拖出）；未做对齐网格 / 自动排列 / 第三方角标。
- 原生菜单仍限同父目录多选、无菜单项图标；真实挂载层上的鼠标右键 / 拖拽 / 提示窗端到端交互仍待带 Explorer 的测试环境补验。
- 重命名输入窗的失焦取消依赖桌面层窗口 `Focused(false)` 事件与 450ms 宽限期，真实转发点击后的失焦时序需真机确认。

## 6. 验收复跑：应用内文件操作与分区整理（2026-12-20 下午，独立桌面 Debug）

**对象与环境**：干净 dev-head worktree 构建的 Debug 实例，验收提交 `ed03b45c801057ab650d3e4daf2c7ce1f0abf966`（包含本增量提交 `008a28f`、`986dd93`、`e75b5ad`、`999688f`；准备期间主仓 HEAD 已被并行任务推进到 `2e82223`，本轮固定以该干净构建为准）。构建命令：`cargo build --no-default-features --bin task-dock`（经共享构建入口，`CARGO_TARGET_DIR=target-dev-head`）；产物 `src-tauri/target-dev-head/debug/task-dock.exe`（129,953,792 字节，sha256 `ff1d2994dac8e5cfd404fdb6ff0c5490fd6cffcfc00c44afe6deb470c49de4a3`，构建于 12:56:24）。隔离数据 `tmp/acceptance/desktop-layer-p2/20261220/fileops/data`、`webview2`；独立 Win32 验收桌面执行（13:07:52–13:08:19）。证据：`tmp/acceptance/desktop-layer-p2/20261220/fileops/`（`report.json`、`verify.out.log`、`dev.log`、`vite.log`、`build.log`、`tsc.log`、`vitest.log`、`shots/01-cabin-degraded.png`）。

**隔离说明**：Task Dock 启动后会离开 `isolated_desktop.py` 的 Job（与桌面壳 v3 稀疏 MSIX 身份/Windows 11 应用模型有关），官方 `isolated-cdp.mjs --check-port` 会报“进程不属于本次验收”。本轮改为核对 CDP 监听进程仅属于本轮唯一 `WEBVIEW2_USER_DATA_FOLDER`、随机 CDP 端口与 `task-dock.exe`，并单独用 Win32 枚举确认应用窗口只出现在独立桌面（私有桌面可见 `Tauri Window` 等窗口，输入桌面匹配窗口数为 0）。并行会话的 Vite 占用 `::1:1420`，本轮验收 Vite 绑定 `127.0.0.1:1420` 并让 WebView2 以 `--host-resolver-rules="MAP localhost 127.0.0.1"` 访问，已通过 `Get-NetTCPConnection` 确认应用连接建立在本轮 Vite 上。

**原生验收结果：13 PASS / 0 FAIL / 1 ENVIRONMENT BLOCKED**

| 验收项 | 结果 | 实测要点 |
| --- | --- | --- |
| 干净 HEAD Debug 实例启动与 CDP 归属 | PASS | 独立桌面启动，CDP 监听进程匹配唯一隔离 WebView2 目录与端口；`main` 页面就绪 |
| 退化形态回归 | PASS | 无 Progman → `enabled=false, desired=true, watcher_active=false, last_error=Progman…`；桌面层窗口销毁，桌面舱保留且初始隐藏；设置/主窗可打开桌面舱 |
| 桌面文件新字段 | PASS | `desktop_layer_desktop_files` 返回 124 项；全部含 `auto_zone` / `zone`（枚举值合法），`zone_overrides` 初始为空；用户桌面与公共桌面根目录均可解析 |
| 分区 override 白名单 | PASS | 主窗调用 `desktop_layer_zone_overrides_replace` 被拒（`窗口 main 无权修改桌面分区归类`） |
| override 写入 | PASS | 舱窗写入 1 项：`zone` 由自动 `apps` 改为 `dev`，`auto_zone` 保持 `apps`，返回整表 override，原文件仍存在 |
| override 持久化 | PASS | 关闭并重开桌面舱后再次读取，`zone=dev`、`auto_zone=apps`、`overrideCount=1` 从隔离数据库回读一致 |
| 非法输入整表拒绝 | PASS | 未知分区（`未知的桌面分区`）与桌面外路径（`路径不在桌面目录内`）均被拒，已有 override 保持不变 |
| 清空与文件不动 | PASS | 传空 map 后 `zone` 恢复 `auto_zone=apps`、`overrideCount=0`；文件仍存在且大小/mtime 未变化 |
| 重命名窗口 IPC 白名单 | PASS | 主窗与舱窗调用 `desktop_layer_prompt_open/state/submit/cancel` 全部被拒；无残留 `desktop-layer-prompt` 页面 |
| 剪贴板 IPC 白名单与只读校验 | PASS | 主窗调用 `desktop_layer_clipboard_write` 被拒；舱窗空路径返回 `empty`、受保护路径返回 `protectedPath`（不写共享剪贴板）；`clipboard_read_files_for_paste` 返回 `effect=copy` |
| 关闭清理 | PASS | 关闭总开关后 `enabled=false, desired=false, last_error=null`，桌面舱页面销毁；仅清理本轮 PID 树，未触碰其他会话实例（`target/debug/task-dock.exe`） |

**ENVIRONMENT BLOCKED / 未执行**

- **真实挂载 + 接管图标 + 文件操作/分区 UI 端到端**：`ENVIRONMENT BLOCKED`。独立验收桌面无 Explorer/Progman，桌面层窗口在挂载失败后退化销毁，无法渲染 `DesktopIconSurface` 与 prompt 窗口；因此右键菜单、重命名输入窗、删除确认/撤销 Toast、复制/剪切/粘贴、新建菜单、拖拽改分区、一键整理确认/撤销未做原生点击。对应前端交互由同 HEAD 的 Vitest/jsdom 7 文件 / 65 用例覆盖，分区/剪贴板后端由 Rust 定向单测覆盖。
- **未执行（避免污染真实数据）**：真实系统剪贴板的剪切写入（`Preferred DropEffect`）、真实桌面文件的重命名/回收站删除与撤销/复制移动/新建、真实鼠标右键与拖拽端到端；需在带 Explorer 的测试会话或获授权的真机环境补验。

**本轮复跑的自动化检查（同一干净 HEAD `ed03b45`）**

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 前端定向 Vitest（desktop-layer / DesktopLayerSection / DesktopLite） | **7 文件 / 65 用例通过** | `fileops/vitest.log` |
| `npx tsc --noEmit` | **失败 111 行 / 13 文件，均为并行任务遗留**：`src/components/browser/*` 的文案键类型与 `src/desktop-layer/cabin/*` 3 处 `WorkbenchNavTarget.locate`（修复在共享工作树未提交）；本增量新增文件（`DesktopIconSurface`、`PromptApp`、`useIconFileActions` 等）无报错 | `fileops/tsc.log` |
| 前端生产构建 + 入口 CSS 检查 | 未通过（构建前置 `tsc` 同上失败；`check-entry-css` 因无产物跳过） | `fileops/frontend-build.log`、`check-entry-css.log` |
| Rust 定向单测（实现阶段同代码，`999688f..HEAD` 未改本增量后端文件） | `desktop_layer::` 25/0/2 ignored；`clipboard::platform::tests` 47/0；`file_workspace::clipboard_export::` 5/0 | 上文 §5 对应日志 |

## 7. 证据与后续

证据目录（本机，未入库）：`tmp/acceptance/desktop-layer-p2/20261220/`（`rust-tests-fileops-2.log`、`rust-tests-clipboard-cut.log`、`rust-tests-clipboard-export.log`、`rust-tests-shell-menu.log`、`rust-live-shell-menu.log`），以及本轮复跑 `fileops/`（`verify.mjs`、`report.json`、`verify.out.log`、`dev.log`、`vite.log`、`build.log`、`tsc.log`、`vitest.log`、`shots/01-cabin-degraded.png`）。

后续按 P2 发布清单补齐（原顺序）：~~拖拽排序 / 拖到文件夹 / 拖入暂存架~~（见 §8 增量已实现）→ 对齐网格 / 自动排列 / 第三方角标 → 带 Explorer 的真实挂载整链验收、Explorer 重启重接管与 Release 性能复测。

## 8. 增量：拖拽排序 / 拖到文件夹 / 拖入暂存架 / OLE 拖出（2026-12-20）

在「拖到分区卡片改归类」的基础上升级为统一指针拖拽手势，不引入新表、不改壁纸、不移动文件除非用户显式拖入文件夹：

- **布局偏好模块**：新增 `src-tauri/src/desktop_layer/desktop_layout.rs`，把原分区 override 的校验 / 编解码迁入并新增图标排序：既有 `application_settings` 键 `desktop_layer_item_order`（`{version:1, order:[规范化小写路径]}`，上限 500，损坏值读取容错）。`validate_item_order` 整表校验绝对路径位于桌面目录内、去重与上限，任一项非法整体拒绝；`DesktopFiles` 增加 `item_order`，枚举时按 order 排名优先、未登记项保持原默认排序（modified desc + name）。
- **命令与权限**：`desktop_layer_item_order_replace` 仅桌面层 / 桌面舱窗口可调（主窗与设置窗被拒）；写入顺序与分区 override 互不覆盖，二者返回最新桌面文件列表。旧 `desktop_files.rs` 通过 re-export 保持公开函数名兼容，文件规模 419 行。
- **前端拖拽**：新增 `useIconDrag.ts`（指针手势：左键移动超过 5px 进入拖拽，不使用 HTML5 `draggable` / `setPointerCapture`，短暂抑制拖拽后的 click），`iconSurfaceModel.ts` 增加 `orderedItems` / `zoneItems`（按 `item_order` 排序）/ `reorderItemOrder` / `canMoveIntoFolder` / `placementFromPointer` 纯函数：
  - 同分区拖到图标前/后：显示插入线，松手调用 `desktop_layer_item_order_replace` 持久化并应用返回结果；
  - 拖到文件夹图标：调用 `fsMoveJobStart(paths, folder.path, "rename")` 真实移动，禁止拖入自身、子目录、已在其中的位置或祖先；
  - 拖到分区卡片或其他分区图标：继续写分区 override（只改视图）；
  - 拖拽时底部出现「拖到这里暂存到 Task Dock」落点，放下调用 `shelfAddPaths(paths, "reference", "drag")` 并提示结果；
  - 拖出窗口边界：调用既有 `fsDragOut(paths)`（OLE 复制语义）。
- **测试**：`iconSurfaceModel.test.ts` 新增排序 / 文件夹校验 / 插入位置纯模型 4 用例；`DesktopIconSurface.test.tsx` 更新原 HTML5 拖拽用例为指针手势，并新增排序、拖入文件夹、暂存架落点、拖出窗口 4 个交互用例；中英文案 8 键。

### 检查结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `npx tsc --noEmit` | 通过（0 错误） | `tmp/acceptance/desktop-layer-p2/20261220/drag/tsc.log` |
| 前端定向 Vitest（desktop-layer / DesktopLayerSection / DesktopLite） | **8 文件 / 73 用例通过**（新增 `iconSurfaceModel.test.ts` 4 用例；`DesktopIconSurface.test.tsx` 20 用例） | `drag/vitest.log` |
| 前端生产构建 + 入口 CSS 检查 | 通过：`build_exit=0`；`CHECK-PASSED`（1 个 CSS / 18674 条规则） | `drag/frontend-build.log`、`drag/check-entry-css.log` |
| Rust 定向单测 `desktop_layer::` | **29 通过 / 0 失败 / 2 ignored**（含 `desktop_layout` 5 个布局校验新用例与 `desktop_files` 排序应用用例） | `drag/rust-tests.log` |
| 独立桌面 Debug 原生验收（隔离数据目录） | **11 PASS / 0 FAIL / 1 ENVIRONMENT BLOCKED** | `drag/report.json`、`drag/verify.out.log`、`drag/verify.mjs` |
| 真实挂载 + 接管图标 + 鼠标拖拽端到端 | `ENVIRONMENT BLOCKED`；前端拖拽手势与落点由 jsdom 用例覆盖 | 同上报告 `blocked` 项 |

### 原生验收（隔离桌面）细节与偏差

- **验收对象偏差（如实记录）**：本轮 Debug 二进制由**主工作树当前代码**构建（`cargo build --no-default-features --bin task-dock`，`CARGO_TARGET_DIR=target-dev-head`，产物 `src-tauri/target-dev-head/debug/task-dock.exe`，130,440,704 字节，sha256 `e12ad44f407335d1174ae2b02d55cec8b9672dd7805593129698e6758f62a98a`，构建于 2026-12-20 13:59:19），构建时主仓 HEAD `9d7cc1d` 且包含其他并行任务未提交改动，**不是干净 HEAD 构建**；本报告结论仅针对本增量 IPC / 隔离数据库排序行为。独立验收桌面无 Explorer/Progman，启用仍进入退化形态；Vite 绑定 `127.0.0.1:1420`，应用使用 `--host-resolver-rules="MAP localhost 127.0.0.1"` 连接本轮 Vite。首次运行在启用后等待桌面舱页面超时（未执行到本增量检查）；改为先由主窗调用 `desktop_layer_open_cabin` 再定位页面后通过，其余环境与上一轮一致。
- **PASS 覆盖**：实例启动与 CDP 归属；退化形态（`enabled=false, desired=true, last_error` 含 Progman）；主窗打开桌面舱；`desktop_layer_desktop_files` 返回 124 项、`item_order=[]` 且分区枚举合法；主窗调用 `desktop_layer_item_order_replace` 被拒（`无权修改桌面图标顺序`）；舱窗写入两项顺序后返回规范化 `item_order` 且视图 B 排在 A 前；关闭重开桌面舱从隔离 DB 回读一致；重复路径 / 桌面外路径 / 超 500 项分别返回明确校验错误并保留原顺序；写入分区 override 时 `item_order` 保持且 `auto_zone` 不变；清空顺序后 `item_order=[]` 且两项原文件大小/mtime 不变；关闭桌面层后期望值 / `last_error` 清除、桌面舱页面销毁。
- **ENVIRONMENT BLOCKED / 未执行**：真实挂载 + 接管图标 + 真实鼠标排序指示 / 拖到文件夹移动 / 拖到暂存架 / 拖出窗口 OLE 拖出未执行（独立验收桌面无 Progman、桌面层窗口被销毁，且避免污染用户真实桌面与共享剪贴板）；由同代码 Vitest 8 文件 / 73 用例、Rust 定向单测与既有 `fs_drag_out` / `fsMoveJobStart` / `shelf_add_paths` 链路覆盖，待带 Explorer 的测试会话或真机授权环境补验。
- **交互边界**：排序仅在同一分区图标之间显示插入线；拖到其他分区图标按分区归类处理并仅改视图；暂存架落点采用引用模式不复制文件；拖出窗口为复制语义且不提供应用内撤销；未做对齐网格 / 自动排列 / 第三方角标 / 键盘快捷键。

## 9. 增量：查看菜单（自动排列 / 网格对齐 / 刷新）与第三方 Shell 叠标（2026-12-20）

在分区网格语义上补齐 P2 的视图设置与图标叠标缺口，不建表、不改壁纸、不移动文件（除既有拖入文件夹）：

- **视图偏好**：`desktop_layout.rs` 新增 `desktop_layer_view_prefs`（`{version:1, auto_arrange, snap_to_grid}`，默认 `false/true`，损坏/缺失容错）；`DesktopFiles` 增加 `view_prefs`；`replace_zone_overrides` / `replace_item_order` / 新增 `replace_view_prefs` 写入时互不覆盖其他布局偏好。三个新命令放在 `commands/desktop_view.rs`（保持 `commands.rs` 444 行、新文件 74 行），仅桌面层/桌面舱可调。
- **查看菜单与行为**：空白右键新增「查看」分组（`自动排列图标` / `将图标与网格对齐` / `刷新`）。自动排列忽略 `item_order`（保留存储、关闭即恢复），分区内按「文件夹优先 → 名称自然升序（数字按数值）」并禁用手动排序拖拽；网格对齐默认开：固定列宽 84px、行高 88px 与两行名称高度，关闭后紧凑自适应行高、名称最多三行；刷新并入分组。
- **自动刷新**：复用既有 `file_workspace::watch`（`ReadDirectoryChangesW` 注册表），新增 `desktop_layer_touch_desktop_watch` 保活桌面根目录；前端 `useDesktopLayerIcons` 在桌面前台立即保活并每 30s 续期、订阅 `fs-dir-changed` 匹配当前桌面根后 250ms 防抖重载，离开前台清理定时器与订阅。
- **第三方 Shell 叠标**：新增 `desktop_layer/badges.rs` 与 `desktop_layer_shell_badges(paths, force)`（仅桌面层/桌面舱，200 项上限、桌面路径校验、重复拒绝、256 条缓存、`force` 强制重取）；Windows `SHGetFileInfoW` 使用 `SHGFI_ICON | SHGFI_LARGEICON | SHGFI_SYSICONINDEX | SHGFI_ADDOVERLAYS | SHGFI_OVERLAYINDEX`，叠标索引为 0 时不返回假角标，HICON 复用 `app_icons` 位图转换输出 PNG data URL。前端 `useIconOverlays` 批量缓存获取，`CabinFileIcon` 右下角叠加 16px 角标；普通文件夹等无叠标项不显示。
- **测试**：`iconSurfaceModel.test.ts` 增加视图偏好默认值与自动排列纯模型用例；新增 `DesktopIconView.test.tsx`（查看菜单勾选态/写入偏好、自动排列排序与禁用排序拖拽、角标渲染与刷新强制重取）与 `useDesktopLayerIcons.test.tsx`（30s 保活、目录事件防抖重载、离开前台清理）；Rust 新增视图偏好编解码、叠标校验/缓存与 ignored live 用例。

### 检查结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `npx tsc --noEmit` | 通过（0 错误） | `tmp/acceptance/desktop-layer-p2/20261220/view/tsc.log` |
| 前端定向 Vitest（desktop-layer / DesktopLayerSection / DesktopLite） | **10 文件 / 80 用例通过**（新增 3 文件 7 用例；`iconSurfaceModel.test.ts` 6 用例） | `view/vitest.log` |
| 前端生产构建 + 入口 CSS 检查 | 通过：`build_exit=0`；`CHECK-PASSED`（1 个 CSS / 18785 条规则） | `view/frontend-build.log`、`view/check-entry-css.log` |
| Rust 定向单测 `desktop_layer::`（独立验证 worktree） | **33 通过 / 0 失败 / 3 ignored** | `view/rust-tests.log` |
| Rust Shell 叠标 ignored live 测试（真实 `.lnk`） | **1 通过 / 0 失败**（`TASK_DOCK_BADGE_TEST_PATH=D:\One Drive\OneDrive\桌面\抖音.lnk`，返回 PNG data URL） | `view/rust-live-badge.log` |
| 独立桌面 Debug 原生验收（隔离数据目录） | **14 PASS / 0 FAIL / 1 ENVIRONMENT BLOCKED** | `view/report.json`、`view/verify.out.log`、`view/verify.mjs` |
| 真实挂载 + 查看菜单鼠标点击 / 网格视觉对齐 / 自动刷新端到端 / 界面角标渲染 | `ENVIRONMENT BLOCKED`；由 jsdom/hook 用例、Rust live 测试与本轮隔离 IPC 覆盖 | 同上报告 `blocked` 项 |

### 原生验收（隔离桌面）细节与偏差

- **验收对象与构建偏差**：Rust 单测与 Debug 二进制在独立验证 worktree `D:\Develop\task_dock-worktrees\desktop-view-verify-20261220` 中完成（worktree HEAD `8cfc0b1de47dd4965d55929a49248c2782d0f3bf`，复制本增量 Rust 与前端改动文件，`cargo build --no-default-features --bin task-dock`，`CARGO_TARGET_DIR=target-dev-head`）；产物 `src-tauri/target-dev-head/debug/task-dock.exe`，130,250,240 字节，sha256 `24f7b02151053359996deb100ae62a29480b7ff9a368a1b1498b87e57b0eed59`，mtime 16:42:51。验收时主仓 HEAD 已推进到 `5d7013b48df61f29bc6cdf1663bff698d95cf8f0`，不包含本增量未提交改动；主工作树当时存在其他并行任务临时未完成文件阻断 Rust 编译，因此使用独立验证 worktree 完成 Rust 编译、测试与前端 Vite（`127.0.0.1:1420`，WebView2 host resolver 映射；通过 junction 复用主工作树 node_modules）；该 worktree 非干净 HEAD（含本增量副本），结论针对本增量 IPC / 隔离数据库行为。
- **PASS 覆盖**：实例启动与 CDP 归属；退化形态（`enabled=false, desired=true, last_error` 含 Progman）；主窗打开桌面舱；`desktop_layer_desktop_files` 返回 124 项与默认 `view_prefs={auto_arrange:false,snap_to_grid:true}`；预置排序与分区 override；主窗调用 `desktop_layer_view_prefs_set` / `desktop_layer_touch_desktop_watch` / `desktop_layer_shell_badges` 全部被拒（无权）；舱窗写入 `{auto_arrange:true,snap_to_grid:false}` 并保留 `item_order` 与 `zone_overrides`；关闭重开桌面舱从隔离 DB 回读一致；`desktop_layer_touch_desktop_watch` 返回 `watched=2`；`desktop_layer_shell_badges` 空列表返回空 map，桌面外 / 重复 / 超 200 项分别返回明确校验错误；真实 `.lnk`（`C:\Users\Public\Desktop\ego (lite).lnk`）返回 PNG data URL（3094 字符），`force=true` 重取仍有效；普通文件夹不返回假角标；恢复默认偏好、清空排序/override 后两项原文件大小/mtime 不变；关闭桌面层后期望值 / `last_error` 清除、桌面舱页面销毁。
- **ENVIRONMENT BLOCKED / 未执行**：真实挂载 + 接管图标后的查看菜单鼠标点击、网格视觉对齐、目录监听事件自动刷新端到端与界面角标渲染未执行（独立验收桌面无 Progman、桌面层窗口被销毁，且避免污染用户真实桌面）；由同代码 Vitest 10 文件 / 80 用例、Rust 定向单测 + 真实 `.lnk` live 测试与本轮隔离 IPC 验收覆盖，待带 Explorer 的测试会话或真机授权环境补验。
- **交互边界**：自动排列仅按名称自然排序，不提供自定义排序字段，不清空手动 `item_order`；对齐网格在四分区 CSS 网格内实现固定单元/紧凑流式两档，不做自由画布像素定位；第三方角标仅显示 Windows Shell 实际返回的叠标，OneDrive 占位文件取叠标可能触发云状态读取（已用 200 项上限、批量请求、缓存与手动刷新强制重取控制，失败静默无角标）；自动刷新只在桌面前台运行，离开前台停止定时器与事件订阅。

## 10. 增量：应用内 Ctrl+C/X/V 快捷键与剪贴板图片粘贴（2026-12-20）

在既有图标右键菜单复制/剪切/粘贴基础上补齐键盘快捷操作与剪贴板图片落盘，不建表、不改壁纸、不覆盖已有文件：

- **后端图片粘贴**：新增 `src-tauri/src/desktop_layer/paste_image.rs`（330 行含测试）与 `commands/desktop_clipboard.rs`（36 行）。`image_read_from_clipboard` 把平台只读结果映射为 `Image / NotImage / Empty / Busy`：文件剪贴板优先（含文件时不按图片处理）；`Content.image.png` 非空为图片；空为 `Empty`；含「占用」的 `Skip` 为 `Busy`。`desktop_layer_clipboard_image_info` 只读探测并返回 `{width, height} | null`；`desktop_layer_clipboard_paste_image` 复用 `resolve_desktop_roots()`（用户桌面缺失退回公共桌面），文件名 `截图 YYYY-MM-DD HHMMSS.png`，冲突依次尝试 ` (2)`…` (999)`，经 `clipboard::export::save_png_bytes(..., false)` 排他创建，绝不覆盖已有文件，耗尽返回 `Conflict`。两个命令仅允许 `LAYER_WINDOWS`（桌面层窗口）；设置/主窗与桌面舱被拒。
- **前端快捷键**：新增 `src/desktop-layer/useIconKeyboard.ts`（60 行），在桌面层图标视图前台且非忙碌/无确认面板时监听 `keydown`：忽略 `repeat`、`Alt/Shift` 组合与 `INPUT/TEXTAREA/SELECT/contenteditable/textbox`；空选区不拦截 `Ctrl+C/X`；`Ctrl+C/X` 复用 `copyOrCut`（含 Toast/失败上报），`Ctrl+V` 走 `pasteShortcut()`（`busy` 去重）。`useIconFileActions.ts` 增加 `pasteShortcut` 与 `pasteImageFromClipboard`：`Ctrl+V` 先读文件剪贴板，有文件按既有复制/剪切任务执行，否则调用图片粘贴命令；保存成功刷新桌面并 Toast「已粘贴图片：{name}」，`notImage/empty` Toast「剪贴板里没有可粘贴的图片或文件」，`busy` Toast「剪贴板正忙，请稍后重试」，失败走统一错误上报。
- **空白菜单与文案**：`useIconMenus.ts` 在空白右键探测文件剪贴板为空时再只读探测图片信息（token 防过期，探测失败静默）；`DesktopIconMenus.tsx` 在无文件可粘贴但存在图片时显示「粘贴图片」（`data-testid="desktop-layer-paste-image"`）；文件剪贴板存在时只显示「粘贴到桌面」，不探测图片。`iconSurfaceModel.ts` 的 `BlankMenuState` 增加可选 `imageInfo`；中英文案新增 6 键并更新接管进度说明。`DesktopIconSurface.tsx` 接入 `useIconKeyboard`、`pasteShortcut` 与菜单 `onPasteImage`。
- **测试**：Rust 新增 4 个 `paste_image` 单测（剪贴板状态映射与文件优先、候选文件名序号、跳过已有文件绝不覆盖、空字节/缺失目录/名称耗尽）；前端 `DesktopIconSurface.test.tsx` 增至 25 用例（新增多选键盘复制/剪切、编辑态与空选区忽略、`Ctrl+V` 文件优先、图片粘贴成功/空/占用提示、进行中去重、空白菜单粘贴图片与文件优先不探测）。

### 检查结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `npx tsc --noEmit`（主工作树） | 未通过（全仓 1 个错误，均为并行任务 `NovelSourcesDialog.selection.test.tsx` 的 `NovelSourceFile.materialKind` 类型）；本增量新增/修改文件无报错 | 主工作树 `.tmp/p2-clipboard-tsc.log` |
| `tsc --noEmit`（验证 worktree） | 未通过（HEAD `1fafab0` 基线自带 126 行无关错误：`components/browser/*` 文案键与 `WorkbenchNavTarget.locate`）；本增量新增/修改文件 0 报错 | `tmp/acceptance/desktop-layer-p2/20261220/clipboard/tsc.log` |
| 前端定向 Vitest（desktop-layer / DesktopLayerSection / DesktopLite，验证 worktree） | **10 文件 / 85 用例通过**（`DesktopIconSurface.test.tsx` 25 用例） | `clipboard/vitest.log` |
| 前端生产构建 + 入口 CSS 检查（验证 worktree 直接 Vite 构建，因基线 tsc 非本增量失败） | 通过：`build exit=0`；`CHECK-PASSED`（1 个 CSS / 18481 条规则） | `clipboard/frontend-build.log`、`clipboard/check-entry-css.log` |
| Rust 定向单测 `desktop_layer::`（验证 worktree） | **37 通过 / 0 失败 / 3 ignored**（新增 `paste_image` 4 个单测全通过） | `clipboard/rust-tests.log` |
| 独立桌面 Debug 原生验收（隔离数据目录） | **9 PASS / 0 FAIL / 1 ENVIRONMENT BLOCKED** | `clipboard/report.json`、`clipboard/verify.out.log`、`clipboard/verify.mjs` |
| 真实挂载 + `DesktopIconSurface` 内 `Ctrl+C/X/V` 与「粘贴图片」保存 PNG 端到端 | `ENVIRONMENT BLOCKED`；由 jsdom 用例、Rust 单测与隔离 IPC 覆盖 | 同上报告 `blocked` 项 |

### 原生验收（隔离桌面）细节与偏差

- **验收对象与构建偏差**：Rust 单测、Debug 二进制与前端 Vite 均在独立验证 worktree `D:\Develop\task_dock-worktrees\desktop-clipboard-verify-20261220` 中完成（worktree HEAD `1fafab096fc606758f46a70d3ef7042597df2b7b`，复制本增量 Rust 与前端改动文件；`cargo build --no-default-features --bin task-dock`，`CARGO_TARGET_DIR=target-dev-head`；node_modules 通过 junction 复用主工作树）。产物 `src-tauri/target-dev-head/debug/task-dock.exe`，130,536,960 字节，sha256 `72814f8b4356d91f0b3284e96b7c43cc09fd3582d29905c122f3021270e21db2`，mtime `2026-12-20T17:48:16+08:00`（报告 JSON 以 UTC 记录为 `09:48:16.061Z`）。验收时主仓 HEAD 已推进到 `5306d96ffc645d1c9a84e1ed565de5adc4417e7b`（仅 `refactor(clipboard): 拆分 commands/clipboard.rs 为域子模块` 与桌面壳音量混合器，未改动本增量依赖的 `clipboard::{platform,export}` 与 `desktop_layer` 模块），worktree 非干净 HEAD（含本增量副本）。
- **Rust 单测编译前置偏差**：验证 worktree 的 HEAD `1fafab0` 中无关测试模块 `src-tauri/src/navigation/target_resolver/tests/part_3.rs` 引用了不可见 helper 导致 lib test 无法编译；仅在验证 worktree 临时注释 `mod part_3;` 后运行 `cargo test --lib desktop_layer:: -- --test-threads=1`，未改动主工作树与该无关测试文件。首次 Debug 构建误带 `TASK_DOCK_TEST_MANIFEST=1` 导致 `LNK1123/CVT1100` 清单重复，清除该环境变量后构建成功（`clipboard/build-rust.log`）。
- **PASS 覆盖**：实例启动与 CDP 归属；退化形态（`enabled=false, desired=true, last_error` 含 Progman）；主窗打开桌面舱；`desktop_layer_desktop_files` 返回 124 项作为回归基线；IPC 白名单：主窗调用 `desktop_layer_clipboard_image_info` 返回「窗口 main 无权读取剪贴板图片」，调用 `desktop_layer_clipboard_paste_image` 返回「窗口 main 无权粘贴剪贴板图片」，桌面舱调用 `desktop_layer_clipboard_image_info` 返回「窗口 desktop-layer-cabin 无权读取剪贴板图片」；白名单拒绝后桌面项目数量与首项大小/mtime 未变化；关闭桌面舱与关闭桌面层清理（期望值/last_error 清除，桌面舱页面销毁）。
- **ENVIRONMENT BLOCKED / 未执行**：真实挂载 + 接管图标后的 `Ctrl+C/X/V` 键盘操作、空白右键「粘贴图片」保存真实 PNG、真实剪贴板图片/空/占用状态端到端未执行（独立验收桌面无 Progman、桌面层窗口被销毁，且避免向用户真实桌面写文件或污染共享剪贴板）；由同代码 Vitest 10 文件 / 85 用例、Rust 定向单测 37/0/3 与本轮隔离 IPC 白名单验收覆盖，待带 Explorer 的测试会话或真机授权环境补验。
- **交互边界**：快捷键只在桌面层图标视图启用（文件操作忙碌或删除确认/整理确认面板显示时、编辑态、重复按键不触发，空选区不拦截 `Ctrl+C/X`，`Ctrl+V` 总是拦截以避免默认粘贴）；图片粘贴仅处理剪贴板图片载荷，不解析文本或 HTML 转图片；文件剪贴板始终优先于图片；保存到用户桌面（缺失退回公共桌面），不改系统剪贴板、不入采集历史、不覆盖已有文件；独立开关默认仍为关，未改变壁纸与接管策略。

## 11. 增量：选择与键盘交互模块（2026-12-20）

按「一个模块一起做」补全桌面层图标选择模型、空白框选与键盘操作，纯前端增量，不改 Rust / DB / 壁纸、不新增依赖：

- **选择模型**：新增 `src/desktop-layer/useIconSelection.ts`（146 行），统一维护 `selected`、Shift 锚点（最后一次无修饰/Ctrl 点击项）、方向键光标与框选起始快照。Ctrl 点击切换并更新锚点，Shift 点击与现有选区取并集且不移动锚点（修复连续 Shift 连选漂移）；框选普通模式替换选区并更新锚点/光标，追加模式取「起始快照 ∪ 框内 ids」；框选命中集合不变时复用原 Set 引用；方向键普通移动重置单选与锚点，Shift+方向键追加并推进光标；失效项在刷新后裁剪。
- **空白框选**：新增 `src/desktop-layer/useIconMarquee.ts`（144 行）与 `.dli-marquee` 覆盖层（`desktop-layer.css`，z-index 5，低于菜单/确认/Toast）。空白左键按下移动超过 4px 才进入框选；忽略 `.dli-item`、`button`、`a`、`input`、`textarea`、`select`、菜单、确认条、Toast、横幅、分区标题、`role=menuitem/button` 与 `contenteditable`；遍历桌面图标 `getBoundingClientRect` 取交叠命中；`document` pointermove/up/cancel 与 `window` blur 清理；松手后 350ms 内抑制随后的空白 click，避免误清选区或触发双击隐身。
- **方向键几何导航**：新增 `src/desktop-layer/iconSelectionNavigation.ts`（76 行），按图标中心点主方向距离 + 垂直偏移 ×2 加权挑选最近项，要求主方向位移 >1px；无光标时向右/下选首项、向左/上选末项，空列表返回空。
- **键盘交互**：扩展 `src/desktop-layer/useIconKeyboard.ts`（125 行），保留既有 `Ctrl+C/X/V`；新增 `Ctrl/Cmd+A` 全选、`Enter` 打开选中全部、`Delete` 删除确认、`F2` 仅单选重命名、`Esc` 优先关菜单再清选区、方向键导航与 `Shift+方向键` 追加。忽略 `Alt`、`repeat`、可编辑目标及非图标按钮/链接/菜单项/选项/页签；`DesktopIconSurface` 在 `busy`、删除确认或整理确认显示时停用交互。
- **接入与文案**：`DesktopIconSurface.tsx`（397 行，满足 ≤400 行约束）接入上述 hooks，刷新裁剪选区、右键未选中项先选中、空白 click 先判断框选抑制；中英文 `settings.desktopLayer.takeOverPending` 补充框选、回车打开、`Ctrl+A`、`F2`、`Delete`、`Esc` 与方向键说明。
- **测试**：新增 `iconSelectionNavigation.test.ts`（3）、`useIconSelection.test.tsx`（6）、`useIconMarquee.test.tsx`（4）；`DesktopIconSurface.test.tsx` 由 25 增至 32 用例，覆盖 Shift 锚点漂移、`Ctrl+A`/`Esc`/`Enter` 多选打开、`Delete`/`F2` 多选忽略与目标过滤、方向键及 `Shift+方向键`、空白框选覆盖层与 click 抑制、Ctrl 追加框选与标题区域忽略。

### 检查结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `npx tsc --noEmit`（主工作树） | 通过（exit 0，0 错误） | `selection/tsc.log`（空日志） |
| 定向 Vitest（desktop-layer / DesktopLayerSection / DesktopLite） | **13 文件 / 105 用例通过**（本模块 4 个测试文件共 45 用例：新增 3 文件 13 用例 + `DesktopIconSurface.test.tsx` 32 用例，其中新增 7 用例） | `selection/vitest.log`、`selection/vitest-new-module.log` |
| 前端生产构建 + 入口 CSS 检查 | 通过：`build exit=0`；`CHECK-PASSED`（1 个 CSS / 18965 条规则） | `selection/frontend-build.log`、`selection/check-entry-css.log` |
| 样式入口作用域测试 `src/styles-entry-scope.test.ts` | **12 / 12 通过** | `selection/style-scope.log` |
| 独立桌面 Debug 原生验收（隔离数据目录） | **8 PASS / 0 FAIL / 1 ENVIRONMENT BLOCKED** | `selection/report.json`、`selection/verify.out.log`、`selection/verify.mjs` |
| 真实挂载 + `DesktopIconSurface` 内鼠标框选与键盘操作端到端 | `ENVIRONMENT BLOCKED`；由 jsdom 用例与隔离桌面回归覆盖 | 同上报告 `blocked` 项 |

### 原生验收（隔离桌面）细节与偏差

- **验收对象与构建偏差**：本模块为纯前端增量（无 Rust/IPC 变更）。验收在独立验证 worktree `D:\Develop\task_dock-worktrees\desktop-selection-verify-20261220` 完成（worktree HEAD `ea7d1615f508bd84d61ee0cf1ebf04004bda5d09`，复制本模块前端文件副本；node_modules 通过 junction 复用主工作树）。验收时主仓 HEAD 已推进到 `77cbe7a0035101b2226945c0f2e7f25cf19bef88`；主仓后续提交（如 `72447e8` 快速设置音量混合器）中的无关 `audio_mixer.rs` 缺少 `Win32_Media_Audio` Cargo 特性导致全仓 `cargo build` 失败，仅在验证 worktree 临时补该特性后 `cargo build --no-default-features --bin task-dock` 成功（`CARGO_TARGET_DIR=target-dev-head`），未改动主工作树；worktree 非干净 HEAD（含本模块副本与上述临时特性）。产物 `src-tauri/target-dev-head/debug/task-dock.exe`，130,596,864 字节，sha256 `8e05c25c15c9d40f0ef7d77c29d6810e9307cb4cb109987efc44bcb457dc7796`，mtime `2026-12-20T10:55:37.953Z`（北京时间 18:55:37）。
- **PASS 覆盖**：独立桌面实例启动与 CDP 归属；退化形态（`enabled=false, desired=true, last_error` 含 Progman）；主窗打开桌面舱（退化形态回归）；`desktop_layer_desktop_files` 返回 124 项作为回归基线；worktree Vite（`127.0.0.1:1420`）可正常提供 `useIconSelection.ts` / `useIconMarquee.ts` / `useIconKeyboard.ts` / `iconSelectionNavigation.ts` 源码（全部 200）；桌面项目数量与首项大小/mtime 未变化；关闭桌面舱；关闭桌面层清除期望值与 `last_error`、桌面舱页面销毁。
- **ENVIRONMENT BLOCKED / 未执行**：真实挂载 + 接管图标后的鼠标框选、Ctrl/Shift 追加框选、`Enter` / `Ctrl+A` / `F2` / `Delete` / `Esc` / 方向键端到端未执行（独立验收桌面无 Progman，桌面层窗口被销毁无法渲染 `DesktopIconSurface`）；由同代码 Vitest 13 文件 / 105 用例、构建与 CSS 检查及本轮隔离桌面回归覆盖，待带 Explorer 的测试会话或真机授权环境补验。
- **交互边界**：框选只在桌面图标区域空白处左键拖动生效，忽略控件与标题区域；追加框选保留起始快照，不因拖动途中列表刷新丢失已选项；`F2` 仅单选重命名，多选忽略；方向键按几何中心加权最近邻，不保证与 DOM 顺序一致；菜单/确认条/整理预览/进行中文件操作期间停用选择与快捷键；不改变原生菜单、拖拽、双击与空白双击隐身行为。

## 12. 增量：默认态分区胶囊、暂存托盘胶囊与快速抽屉（2026-12-20）

按「一个模块一起做」实现默认态左侧四分区胶囊 + 暂存托盘胶囊的悬停只读快速抽屉与点击开舱定位；抽屉、桌面舱与暂存托盘均为普通窗口，桌面层窗口不放文本输入：

- **独立抽屉窗口（前后端基础，已提交 `0981a23`）**：新增 `src-tauri/src/desktop_layer/drawer.rs`（窗口 label `desktop-layer-drawer`、入口 `desktop-layer-drawer.html`、事件 `desktop-layer://drawer`、`show_drawer` / `hide_drawer` / `create_drawer_window` / `destroy_drawer_window` / `current_state` 与 2 个单测）、`commands/desktop_drawer.rs`（`desktop_layer_drawer_show` / `_hide` 仅允许 `LAYER_WINDOWS`，`desktop_layer_drawer_state` 仅允许抽屉窗口，含权限隔离 1 个测试）；`geometry.rs` 增加 340×380 DIP 抽屉矩形（主屏工作区左偏 176 DIP、顶偏 72 DIP、边距 12 并夹取，多屏/缩放测试）；前端新增 `drawer/drawerModel.ts`（`DRAWER_HOVER_DELAY_MS=170`、分区 12 项/暂存 4 项上限、分区路径与预览模型）、`drawer/useZoneCapsuleHover.ts`、`DesktopLayerDrawer.tsx`、`drawer-main.tsx`、`desktop-layer-drawer.html`、`desktop-layer-drawer.css`、`src/lib/bridge/desktopLayerDrawer.ts`、Vite 入口、capability 窗口与中英文 `desktopLayer.drawer.*` 文案。
- **生命周期与命令接线**：`desktop_layer/mod.rs` 在 `enable_once` 清理旧抽屉、建舱后创建抽屉（失败回滚），挂载失败/Fatal/禁用/退出时销毁抽屉，隐身时先收起抽屉；`cabin.rs::open_cabin` 开舱前调用 `hide_drawer`；`commands.rs` 注册 `desktop_drawer` 子模块并将 `parse_panel` 扩展为允许 `"note"` 与 `"shelf"`；`lib.rs` 注册 3 个抽屉命令。
- **前端接入**：`src/lib/bridge/desktopLayer.ts` 的 `panel` 类型扩展为 `"note" | "shelf" | null`；`cabin/useCabinRuntime.ts` 增加 `shelfNonce`（收到 `panel: "shelf"` 打开事件递增）；`DesktopLayerCabin.tsx` 只消费新的 shelf 事件自动展开暂存托盘，普通重开不自动展开；`DesktopLayer.tsx` 接入 `useZoneCapsuleHover`，隐身/离桌/开舱/专注场景/接管图标时禁用，悬停调用 `desktopLayerDrawerShow(zone)`、移出调用 `desktopLayerDrawerHide()`，点击与开舱入口前 `cancel()`，`openShelf()` 传 `{ zone: null, panel: "shelf" }`，左侧分区胶囊与暂存胶囊均挂 hover handlers。抽屉加载态按目标数据类型判断，避免从分区切到暂存时误显示空态。
- **测试**：`DesktopLayer.test.tsx` 新增抽屉桥接 mock 与 4 个交互用例（悬停 170ms/提前离开取消/移出收起、跨胶囊先收旧再计时、点击先收抽屉再按 `zone` 或 `panel: "shelf"` 开舱、专注场景与接管图标禁用），共 15 用例；`DesktopLayerCabin.test.tsx` 新增 `panel=shelf` 自动展开与普通重开不展开用例，共 7 用例；抽屉 3 文件 10 用例。
- **功能说明文档**：新增 `docs/features/desktop-layer/quick-drawer.md`（共享 `docs/features/desktop-layer/README.md` 当时被并行任务暂存/未暂存改动占用，未修改该共享文件）。

### 检查结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| 定向 Vitest（抽屉 3 文件 + `DesktopLayer.test.tsx` + `DesktopLayerCabin.test.tsx`） | **5 文件 / 32 用例通过**（exit 0） | `.tmp/drawer-final-tests.log` |
| 桌面层全量 Vitest（`src/desktop-layer`） | **21 文件 / 160 用例通过**（exit 0） | `.tmp/drawer-final-all-layer-tests.log` |
| 真实 Chromium（Edge）+ Vite + Tauri IPC 桩页面验收 | **3 PASS / 0 FAIL**；截图 3 张 | `drawer/ui-report.json`、`drawer/verify-ui.out.log`、`drawer/shots/01-drawer-docs.png`、`02-drawer-shelf.png`、`03-layer-rail-hover.png` |
| 样式守卫 `scripts/styles-guard.mjs` | 通过（无待检查的样式改动；本模块新 CSS 已在 `0981a23` 提交） | `.tmp/drawer-final-styles-guard.log` |
| `npx tsc --noEmit`（主工作树） | **通过（exit 0，74s）**；首次运行因并行任务 `desktop-shell` WIP 报 `SearchPanel.tsx` `SEARCH_QUICK_ACTIONS` 未定义与 `search-panel.test.tsx` 类型错，其修复后复跑通过，本模块文件 0 报错 | `.tmp/drawer-final-tsc2.log`（首次失败：`.tmp/drawer-final-tsc.log`） |
| 文件规模守卫 `scripts/architecture/size-guard.mjs` | 报告模式（exit 0，仅报告不阻断）；本模块新增/修改文件未出现在超限记录中 | `.tmp/drawer-final-size-guard.log` |
| Rust 全仓检查 `cargo check --no-default-features` | **通过（exit 0，148s）**；首次运行曾因并行 `desktop_shell` WIP 报 5 错（exit 101），其修复后复跑通过，`desktop_layer` / 抽屉相关 0 错 | `.tmp/drawer-final-cargo-check2.log`（首次失败：`.tmp/drawer-final-cargo-check.log`） |
| Rust 定向单测 `desktop_layer::` | **未执行（编译测试目标被并行 WIP 阻断）**：`src-tauri/src/agent_access/cli/project_update_tests.rs:228` `root_of` 缺少闭合分隔符（文件非本模块改动），lib test 无法编译；本模块 Rust 代码已通过 `cargo check` | `.tmp/drawer-final-rust-tests.log` |
| 独立桌面原生验收（隔离数据目录） | **未执行 / ENVIRONMENT BLOCKED**（前置：无包含本轮抽屉命令的新 Debug 构建，现有 `target-dev-head` 二进制 mtime 18:55 早于本模块；独立验收桌面无 Progman，真实挂载仍阻塞） | — |

### 真实页面验收细节与偏差

- 脚本 `tmp/acceptance/desktop-layer-p2/20261220/drawer/verify-ui.mjs` 在真实 Edge Chromium（Playwright `channel: "msedge"`）中加载主工作树 Vite 的 `desktop-layer-drawer.html` 与 `desktop-layer.html`，通过 `window.__TAURI_INTERNALS__` IPC 桩驱动。首次运行因系统物理内存接近满载导致 Vite 入口 `fetch` 2s 超时失败；放宽入口探测与页面等待超时后通过（3 PASS / 0 FAIL），根因为验收脚本超时参数过紧，非产品代码问题。
- PASS 覆盖：抽屉挂载调用 `desktop_layer_drawer_state` 并按 `docs` 渲染 14 项中前 12 项真实图标网格、数量「14 项」、路径与「还有 2 项」提示；暂存抽屉调用 `shelf_list({sort:"recent",limit:4})` 渲染最近 4 项（总数 6）与提示；桌面层左侧分区胶囊悬停 90ms 不请求抽屉、170ms 后请求 `desktop_layer_drawer_show(docs)`、移出调用 `desktop_layer_drawer_hide`，点击分区与暂存胶囊分别以 `{zone:"docs",panel:null}` 与 `{zone:null,panel:"shelf"}` 调用 `desktop_layer_open_cabin`。
- 未执行 / 阻塞：Rust 全仓 `cargo check` 在并行 `desktop_shell` 修复后通过（exit 0）；Rust 定向单测因无关并行文件 `src-tauri/src/agent_access/cli/project_update_tests.rs:228` 缺少闭合分隔符导致测试目标无法编译而未执行；前端全仓 `tsc` 见上表；独立桌面原生窗口显示、点击穿透、几何定位与真实挂载下的悬停/开舱定位未执行（无新构建且独立桌面无 Progman），由前端 jsdom 用例、真实页面渲染与 Rust 类型检查覆盖，待并行任务收敛后补跑 Rust 单测与原生构建验收。

