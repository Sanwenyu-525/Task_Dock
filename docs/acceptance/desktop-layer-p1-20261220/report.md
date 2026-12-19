# 桌面层 P1 · 退化形态与桌面舱原生补充验收（2026-12-20）

- 功能文档：`docs/features/desktop-layer/README.md` §1 / §6 / §12
- 决策：`docs/adr/0048-desktop-layer-workerw-attachment.md`
- 提交链：`59e5ca3`（P1）→ `f6715fb` → `f4a5e4b` → `42ddc8a` → `26d0fd1` → **`6e881ef`（退化形态）→ `e17e4a6`（退化形态切场景）→ `5eae1f3`（真实 Shell 图标）**
- 环境：Windows 11 家庭中文版 10.0.22631；主屏 2560×1440 @125%（`LogPixels=120`，本次工作区 `[0,0,2560,1360]`）；Debug 模式；`dev-head` 干净 worktree（HEAD `5eae1f3`）+ `target-dev-head`；独立验收桌面 `TaskDockAcceptance-51c00d2f…` 与全新隔离数据目录。
- 结论：**部分通过（27 PASS / 0 FAIL / 1 ENVIRONMENT BLOCKED）**。挂载失败退化形态与桌面舱完整交互已获得原生窗口 + CDP 验证；真实 WorkerW 挂载、默认态桌面层胶囊仍因独立桌面没有 Explorer 外壳（无 `Progman`）阻塞。本报告不等同于 Release 验收。

## 1. 本轮开发修复（验收发现或验收前置）

| 提交 | 变更 | 解决 |
|---|---|---|
| `6e881ef` | 挂载失败退化形态：`enable_once` 销毁桌面层窗口但保留隐藏桌面舱窗口；`set_enabled(true)` 返回成功但 `enabled=false, desired=true, last_error=Progman…` 并持久化期望值；`open_cabin` 允许设置/主窗；设置页显示「未挂载」并新增「打开桌面舱 / 关闭桌面层」；托盘菜单新增「桌面舱」（`desktop-cabin`）；系统级快捷键新增 `toggle_desktop_cabin`（默认 `Ctrl+Alt+D`） | 修复上一轮验收发现的「文档承诺退化形态，实际硬失败并销毁舱窗口」不一致 |
| `e17e4a6` | 退化形态下 `set_scene` 同样允许切换 | 桌面舱内专注入口可正常联动 `focus` / `daily` 场景，不因未挂载报错 |
| `5eae1f3` | `fs_thumbnail` 新增 `iconFallback` 可选参数：无缩略图处理器时走 Shell `ICONONLY` 真实文件类型图标（`.lnk` 解析目标图标）；`CabinFileIcon` 以 `iconFallback=true` 懒取；新增设置区退化形态与图标回退测试 | 修复上一轮验收截图中桌面文件全部为内置线性兜底图标的问题；实测 25/25 文件全部加载 64×64 真实 Shell 图标 |

同时更新了上下文菜单测试（托盘项 10 → 11、键盘序、初始 fit 等待），并把 `fs_thumbnail` 无回退路径保持原语义（其他文件区不受影响）。

## 2. 自动化验证

| 检查 | 结果 | 证据 |
|---|---|---|
| `npx tsc --noEmit` | 通过 | 本机执行，无输出 |
| 前端定向 Vitest（`src/desktop-layer`、`src/context-menu`、`DesktopLayerSection.test.tsx`、`DesktopLite.test.tsx`） | 通过：9 文件 / 88 用例 | 含新增 `DesktopLayerCabin` 图标回退用例、`DesktopLayerSection` 退化形态 2 用例、上下文菜单 11 项与托盘 `desktop-cabin` 动作用例 |
| 前端生产构建 + CSS 入口范围 | 通过：生成完整产物；`check-entry-css.mjs` CHECK-PASSED（1 个打包 CSS / 18476 规则） | `node scripts/frontend-build.mjs --outDir .tmp/dl-p1-dist --emptyOutDir`；`node scripts/check-entry-css.mjs .tmp/dl-p1-dist` |
| Rust 单测（最终 HEAD `5eae1f3`，干净 dev-head worktree） | `desktop_layer::` **18/18 通过**（4m50s 编译，1.08s 运行，含 `geometry::tests::clamps_to_small_work_areas` 与新增别名/权限测试）；`hotkeys::` 41/41 通过 | `tmp/acceptance/desktop-layer-p1/rust-tests-final.log`、`rust-tests-degraded.log` |
| 干净 HEAD Dev 编译与启动 | 通过：`npm run tauri dev` 在 `dev-head` 真实编译并启动；`task-dock.exe` sha256 `1429e326d7175e3443f28c26d80687fd0ba804c4c3efbe9f3922c70c640783bd`，126,900,224 字节，mtime `2026-12-20T01:24:35+08:00` | `tmp/acceptance/desktop-layer-p1/report-degraded.json`、`dev-degraded.log` |

## 3. 独立桌面原生验收（27 PASS）

| 验收项 | 结果 | 实测要点 |
|---|---|---|
| 退化形态状态机 | PASS | `desktop_layer_set_enabled(true)` 返回 `ok=true`，`supported=true, enabled=false, desired=true, watcher_active=false, last_error="挂到桌面壁纸层失败：Progman window not found"`；`get_settings` 回读 `desktop_layer_enabled=true` |
| 退化形态窗口边界 | PASS | `desktop-layer` 页面已销毁；`desktop-layer-cabin` 页面保留且初始隐藏（`data-open` 为空）；无残留桌面层窗口 |
| 设置/主窗入口 | PASS | `"main"` 窗口调用 `desktop_layer_open_cabin({focusSearch:false})` 成功，舱进入 `data-open=true`；`focusSearch=true` 时搜索框获得焦点 |
| 托盘入口动作 | PASS | 从主窗调用 `context_menu_action({action:"desktop-cabin"})`：第一次打开舱（`ok=true` + 菜单快照），第二次收起舱；真实托盘点击未单独模拟，分支已原生执行 |
| 快捷键登记 | PASS（登记）/ 备注 | 快照含 `toggle_desktop_cabin`，`scope=system_global, accelerator=Ctrl+Alt+D, default_accelerator=Ctrl+Alt+D`；本次运行 `state=conflict`（本机已有其他实例/程序占用该组合），按设计不阻止舱的托盘与设置入口；未做真实按键注入 |
| 三栏数据与布局 | PASS | 四分区 `dev/docs/apps/inbox`；文档资料 25 项；专注按钮、今日待办（含本轮创建任务）、时钟、CPU/内存/系统盘、最近文件 4 项均渲染 |
| 真实文件图标 | PASS | 滚动网格触达全部 25 项：`loadedImages=25, fallbackIcons=0`；样本 `naturalWidth=64, naturalHeight=64, complete=true`，`data:image/png;base64,…`；截图中 `.md/.txt/.pdf/.docx` 均为系统真实图标 |
| 窗口尺寸 | PASS | 视口与窗口均为 960×600 DIP（`innerWidth/innerHeight=960/600`，`outerWidth/outerHeight=960/600`，`dpr=1.25`，`screenX/Y=544/244`） |
| 搜索与键盘 | PASS | `Ctrl+K` 聚焦搜索框；输入验收任务标题，`global_search` 返回 1 条并包含任务；第一次 Esc 只清空搜索（舱仍开），第二次 Esc 收舱并移除 `data-open` |
| 系统状态采样门控 | PASS | 包装 2500ms 定时器：舱打开 5.8s 内采样 3 次；收舱后 3.2s 计数保持 3（无新增） |
| 今日待办 | PASS | `desktop_layer_agenda({month:"2026-12"})` 返回当月 1 条任务；点击勾选后 `toggle_task` 落库为 `completed`，UI `aria-pressed=true`；再点恢复 `pending` |
| 专注入口联动 | PASS | 点击专注：`scene=focus`、焦点按钮显示「25:00 · 专注中」；再次点击结束会话并恢复 `scene=daily` |
| IPC 白名单 | PASS | 主窗调用 `desktop_layer_metrics` → `窗口 main 无权读取系统状态`；舱窗调用 `desktop_layer_set_enabled` → `窗口 desktop-layer-cabin 无权启停桌面层`；主窗可调用开舱命令 |
| 指标命令 | PASS | `desktop_layer_metrics` 返回 `cpu_percent=31, memory_percent=76, disk_percent=84, disk_label="C:"` 等合法数值 |
| 工作台导航 | PASS | `desktop_layer_open_in_workbench({tab:"tasks"}, 1220001)` 返回 `{requestId:1220001, created:false}` |
| 关闭清理 | PASS | `desktop_layer_set_enabled(false)` → `enabled=false, desired=false, last_error=null`；桌面舱页面销毁；再次 `open_cabin` 返回 `桌面层未启用` |
| 进程清理 | PASS | 仅按本轮 PID 树 `taskkill /PID 58184 /T /F`；`target-dev-head` 残留进程 `[]`；其他会话的 `target/debug` 与 `tmp/desktop-shell-v3-accept` 实例保持不动 |

截图证据：`tmp/acceptance/desktop-layer-p1/shots-degraded/01-cabin-right-panels.png`、`02-cabin-full.png`（真实 Shell 图标、完整三栏）。

## 4. ENVIRONMENT BLOCKED / 未执行

| 项目 | 状态 | 说明 |
|---|---|---|
| 挂载到 WorkerW、默认态胶囊（场景 / 搜索入口 / 隐身 / 状态胶囊 / 拉手）、桌面层场景与隐身 | **ENVIRONMENT BLOCKED** | 独立验收桌面无 Explorer 外壳，`FindWindow("Progman")` 为空，`wallpaper().attach` 必然失败；按 `docs/ACCEPTANCE_ROUTING.md` §5.1 不使用默认桌面规避 |
| 桌面舱失焦 260ms 自动收起 | 未执行 | 独立桌面内无法可靠制造真实前台窗口切换；本轮验证了 Esc / 托盘 / 停用收起，需在带 Explorer 的测试会话补验原生失焦 |
| Win+D、最大化、全屏往返、Explorer 重启、改分辨率/缩放/换壁纸、与桌面壳同时启用、输入法组字、悬停/滚轮/右键/双击/拖动 | 未执行 | 需带 Explorer 外壳的独立测试会话或真人操作（输入法） |
| 1280 / 960 / 2560 × 100% / 125% / 150% 多宽度布局扫描 | 未执行 | 本轮仅当前主屏 2560×1440 @125% 下验收 960×600 舱窗口 |
| Release 性能 / 内存 / GPU / 启动耗时 | 未执行 | Debug 构建不能给性能结论 |

## 5. 后续建议与证据位置

1. 在带 Explorer 的独立测试会话运行既有 `tmp/acceptance/desktop-layer-p1/verify.mjs`，补验真实挂载、默认态胶囊、失焦收起与 Explorer 重启/多缩放/桌面壳共存；本轮退化链路脚本 `verify-degraded.mjs` 可继续复用。
2. 在真实桌面环境确认 `Ctrl+Alt+D` 是否与其他程序冲突；冲突时可在「窗口与快捷键」改键，或走托盘「桌面舱」/设置页按钮。
3. 证据（本机，未入库）：`tmp/acceptance/desktop-layer-p1/report-degraded.json`、`report-degraded.md`、`dev-degraded.log`、`verify-degraded.mjs`、`verify-degraded.out.log`、`rust-tests-final.log`、`rust-tests-degraded.log`、`data-degraded/`、`webview2-degraded/`、`shots-degraded/`。