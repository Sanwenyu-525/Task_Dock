# 桌面层（Desktop Layer）

> 状态：方案已获用户确认（2026-12-19）。P0 骨架与 P1 桌面舱已实现；P2 接管图标进入第一阶段（默认关，底层接管 + 基础分区图标视图；完整原生操作仍在补齐）。自动化检查见 §12，真机验收状态见各验收报告。
> 决策记录：[ADR-0048](../../adr/0048-desktop-layer-workerw-attachment.md)。
> 视觉与交互基准：`output/desktop-layer-v2.html` 的 `#opt-ad` 分区，说明见 `output/desktop-layer-v2-AD方案.md`。两者在仓库外；与它们的差异见 §5。

## 1. 需求与边界

| 需求 | 判据 |
| --- | --- |
| 美化桌面 | 回到桌面就看到边缘胶囊；默认态中央留给壁纸 |
| 桌面层自身要轻 | 看不见时零开销；看得见且静止时不重绘 |
| 便捷操作 | 搜索、打开、暂存、待办从桌面一步可达，键盘路径闭环 |

边界：与暂存架、全局搜索、任务共用数据，后端不新写；不注入 Explorer，不改系统文件，不换壁纸；首版只做主显示器；不做系统清理加速。

## 2. 窗口模型

| 窗口 | 位置 | 承载 | 输入 |
| --- | --- | --- | --- |
| `desktop-layer` | 挂到桌面壁纸层；透明、无边框、铺满主屏；不进任务栏与 Alt+Tab | 默认态胶囊：场景、搜索入口、整理入口、隐身、分区胶囊、状态胶囊、拉手。P0 已实现状态胶囊、隐身与恢复拉手，其余随 P1 接入 | 经原始输入转发，只开鼠标；不放文本输入 |
| `desktop-layer-cabin` | 普通窗口；可聚焦、失焦收起 | 搜索框、分区与图标网格、暂存托盘、待办、系统状态、最近文件、专注入口 | 直接输入 |

| 状态 | 显示 | 运行 |
| --- | --- | --- |
| 隐身 | 只留一枚恢复拉手 | 时钟与过渡全停 |
| 默认态 | 边缘胶囊 | 只有悬停与按下的过渡 |
| 舱打开 | 舱盖在桌面之上 | 开合过渡；系统状态采样 |
| 桌面不在前台 | 原样留一帧 | 全部停止 |

- **退化形态**：挂载失败或系统更新后层级不成立时，桌面层窗口不显示，舱由热键或托盘呼出；设置页如实显示「未挂载」。
- **输入过滤**：应用只响应落在胶囊区域内的转发事件；桌面空白处的右键与拖动保持原生，层不处理。
- **与图标的重叠**：层在原生图标之下，重叠处图标在上。接管之前把胶囊放在右缘与底缘，避开图标默认所在的左上区域。
- **场景切换**：只变桌面层的布局与主题，不换壁纸。

## 3. 「轻」的保证

Rust 侧监听前台事件：前台窗口根为 Progman 或 WorkerW 即「桌面前台」，向前端发可见性事件。由事件驱动，不做定时轮询；前端按 [ON_DEMAND_LOADING](../../ON_DEMAND_LOADING.md) 的资源生命周期门控启停。

| 状态 | 动画与定时器 | 数据 |
| --- | --- | --- |
| 隐身 | 只留恢复拉手，时钟与过渡全停 | 不订阅 |
| 默认态，桌面前台 | 悬停与按下的过渡 | 时钟对齐分钟更新；待办进度按事件更新 |
| 默认态，桌面不在前台 | 全停止，留静态一帧 | 不采样 |
| 舱打开 | 开合过渡 | 系统状态采样间隔不低于 2 秒，舱关闭即停 |

静态规则：没有无限循环的动画；界面按事件局部更新，不做整页重绘。原型的每秒整页重绘与每秒计时不照搬。

| 指标 | 验收线（Release 构建） | 原型样本（debug，独立进程） |
| --- | --- | --- |
| 静止 CPU | ≤0.5% 单核 | 0–0.37% |
| 静止 GPU | ≤0.5% | 0.07–0.11% |
| 桌面不在前台 | 与静止相同 | 不暂停时动画占 GPU 10.7–11% |
| 内存增量 | 并入主程序后如实记录 | 整棵进程树工作集 580–600 MB，不能当增量 |

复测沿用原型的采样脚本 `tmp/desktop-layer-spike/scripts/measure.ps1`，逐状态记录。原型测试窗只有 480×300，铺满全屏后的静止开销要重测。

## 4. 与原生桌面的关系

**叠加（接管之前的默认）**：原生图标、右键菜单、框选、拖放全部不变。

**接管（已确认要做；单独开关，默认关；排在胶囊与舱之后）**：隐藏原生图标视图，由桌面层渲染全部桌面图标。原型的分区胶囊、一键整理、双击空白隐身都依赖接管。

开工前先做第二次原型验证：隐藏图标视图后右键与框选落到哪里；Explorer 会不会自动把它恢复；原生图标列表与层是否同时响应同一次操作。

接管后必须补齐的操作，缺一项就不发布：

| 操作 | 说明 |
| --- | --- |
| 单击选中、框选多选 | 含 Ctrl、Shift 加选 |
| 双击打开、回车打开 | 走统一导航的启动路径 |
| 右键菜单 | 与原生逐项对照，含第三方扩展项 |
| 拖动排序、拖到文件夹、拖入暂存架 | 复用现有 OLE 拖放 |
| 重命名、删除到回收站、撤销 | 复用文件工作区的删除与回收 |
| 新建 | 复用 Windows 新建菜单（ADR-0044） |
| 剪切、复制、粘贴 | 含贴图与文件 |
| 对齐网格、自动排列、刷新 | 随视图设置 |
| 图标角标 | 快捷方式小箭头、同步状态 |

**分区与整理的口径**：分区是桌面文件的视图，不移动磁盘文件。首版只按规则自动归类（类型），手动归类留到接管阶段再定；「整理」只改归类，可撤销。

## 5. 相对原型的修订

| 条目 | 原型 | 修订 | 原因 |
| --- | --- | --- | --- |
| 1 场景胶囊 | 切换同步整个桌面 | 只变桌面层的布局与主题 | 用户确认不换壁纸（2026-12-19） |
| 2.1 分区胶囊 | 悬停 170ms 出抽屉 | 保留；验证转发质量后再做，抽屉用普通窗口 | 悬停依赖转发的移动事件，未验证 |
| 2.2 拉手 | 悬停也开舱 | 取消，舱只由点击或快捷键打开 | 防误触 |
| 2.3 舱 | 画在桌面层里 | 普通窗口 | 桌面层在图标之下，会被图标穿透 |
| 2.5 一键整理 | 清空待整理分区 | 只改归类，不动磁盘文件；放到接管阶段 | 依赖接管图标 |
| 2.6 专注计时环 | 桌面中央 25:00 | 不造计时器，只做现有专注与场景的入口和状态 | 计时环会被最大化窗口挡住 |
| 2.7 `Ctrl+K` | 原型内唤出舱 | 只在自身聚焦时生效；全局唤出用可配置的系统热键 | `Ctrl+K` 已是应用内「快速添加任务」的默认键 |
| 1 状态胶囊 | 每秒刷新 | 对齐分钟更新 | 静止不重绘 |
| 3 系统状态 | 常驻显示 | 舱打开时才采样 | 同上 |
| 3 舱内网格 | 四列 | 按真实宽度自适应列数；抽屉固定四列 | 两者同为四列没有差别 |
| 5 毛玻璃 | 模糊桌面 | 半透明实色底加壁纸取色 | 透明 WebView2 模糊不到桌面 |
| 5 尺寸 | 按容器宽度百分比缩放 | 固定逻辑像素加断点（1280、960、2560） | 原型在 4K 上过大、小屏上过小 |
| 5 图标 | CDN 外链图片 | 本机文件类型图标与已有应用图标，随包内置 | 断网即失图，且外泄请求 |
| 整体 | 无任务栏 | 与桌面壳同时启用时底边让给 Dock，拉手上移 | [ADR-0047](../../adr/0047-desktop-shell-taskbar-replacement.md) |

## 6. 稳定性与兜底

| 场景 | 处理 |
| --- | --- |
| Explorer 重启 | 监听 `TaskbarCreated` 重挂（插件已做，未验证） |
| 分辨率、缩放、显示器变化 | 按主屏新矩形重设窗口尺寸 |
| 换壁纸 | 重新取色 |
| 挂载失败或层级不成立 | 退化形态；设置页显示实际状态 |
| 退出 | 卸载并销毁窗口；接管开着时先恢复原生图标 |
| 崩溃 | 启动时读崩溃标记，先恢复原生图标，再决定是否启用，避免循环 |
| 卸载 | 安装器负责恢复原生图标。遗留风险：接管开着时直接卸载 |

恢复模式与桌面壳共用一套：正常清理、应急快捷键、看护子进程、崩溃标记。

## 7. 设置项

- `desktop_layer_enabled`：总开关。
- `desktop_layer_take_over_icons`：接管原生桌面图标，默认关，开启经确认对话框。
- 唤出舱的系统热键。
- 托盘菜单：「打开桌面舱」「显示或隐藏桌面层」。

启停只走专用命令，照桌面壳的单一入口做法。

## 8. 分期与验收

| 期 | 范围 |
| --- | --- |
| P0 骨架 | 挂载、可见性判定与暂停、默认态胶囊、隐身、退化形态 |
| P1 桌面舱 | 普通窗口的舱与搜索，数据全部读现有模块 |
| P2 接管图标 | 隐藏原生图标视图、补齐 §4 的原生操作、恢复兜底 |

真机验收尚未完成。实现后按 [ACCEPTANCE_ROUTING](../../ACCEPTANCE_ROUTING.md) 执行：自动验收用独立桌面启动器 `scripts/acceptance/isolated_desktop.py`，输入法一项需真人操作。2026-12-19 的 P1 Dev 验收记录与阻塞项见[桌面层 P1 验收报告](../../acceptance/desktop-layer-p1-20261219/report.md)；2026-12-20 的退化形态与桌面舱原生验收见[补充验收报告](../../acceptance/desktop-layer-p1-20261220/report.md)。

1. 回到桌面可见胶囊，原生图标在上；Win+D、最大化、全屏往返后正常。
2. Release 构建逐状态采 CPU 与 GPU，达到 §3 验收线，记录内存增量。
3. 桌面不在前台时动画与定时器停止：rAF 计数为 0，GPU 回到静止值。
4. 点击胶囊打开舱；舱内输入法组字、搜索、打开、定位逐项通过。
5. 悬停、滚轮、右键、双击、拖动逐项记录结果。
6. Explorer 重启、改分辨率与缩放、换壁纸后恢复正常。
7. 与桌面壳同时启用不打架。
8. 退出与崩溃后无残留：图标显示恢复，无孤儿窗口。
9. 1280、960、2560 三档宽度 × 100%、125%、150% 缩放，布局无遮挡。
10. 接管后 §4 的操作逐项对照原生桌面通过。

## 9. 实施前检查

- 主程序的 Tauri 与 `windows` crate 版本和插件 4.1.0 兼容；插件要求 Tauri 2.12、`windows` 0.62。
- 两个窗口的 capability 最小化，IPC 按窗口 label 做白名单。
- 模块文件规模符合 [编码规范 §11](../../engineering/CODING_STANDARDS.md#11-代码规模与模块拆分)。
- 舱登记进 ADR-0025 的临时浮层识别。

## 10. 确认记录

落地形态、接管图标、场景切换范围三项已由用户于 2026-12-19 确认，见 [ADR-0048 确认记录](../../adr/0048-desktop-layer-workerw-attachment.md#用户确认2026-12-19)。

## 11. P0 实现记录（2026-12-19）

**范围**：挂载、前台监听与暂停、默认态的状态胶囊与隐身、退化形态、设置开关。搜索入口、桌面舱、分区胶囊、拉手随 P1 接入。

| 部件 | 位置 | 说明 |
| --- | --- | --- |
| 状态机与启停 | `src-tauri/src/desktop_layer/mod.rs` | 建窗 → 前台监听 → 挂载 → 显示；失败即回滚并记录原因，自动启用失败做 3 次有界重试 |
| 前台监听 | `src-tauri/src/desktop_layer/visibility.rs` | `EVENT_SYSTEM_FOREGROUND` 事件钩子，只在取值变化时发 `desktop-layer://visibility` |
| 窗口 | `src-tauri/src/desktop_layer/windows.rs` | 透明、铺满主屏、不进任务栏、不可聚焦；读主屏工作区，供页面让开任务栏 |
| IPC | `src-tauri/src/desktop_layer/commands.rs` | `desktop_layer_status`、`desktop_layer_set_enabled`、`desktop_layer_set_hidden`，按窗口白名单 |
| 页面 | `src/desktop-layer/` | `desktop-layer.html` 入口；分钟对齐的时钟；隐身与恢复；暂停态 |
| 设置 | `src/components/settings/DesktopLayerSection.tsx` | 「窗口与快捷键」页：开关（开启前确认）、运行状态、隐身或显示 |
| 权限 | `src-tauri/capabilities/desktop-layer.json` | 只给 `core:default` 与 `core:event:default` |
| 设置键 | `desktop_layer_enabled` | 期望状态，默认关；运行态以 `desktop_layer_status` 为准 |

与原方案的两处差异：

- **隐身留恢复拉手，不隐藏窗口。** 原型本就是「隐藏全部桌面层，仅保留恢复入口」。留一枚拉手时页面停掉时钟与过渡，开销等同静止一帧；关闭设置开关才销毁窗口。这样不必接托盘菜单也能恢复。
- **只开鼠标转发。** 插件的键盘转发会在点击桌面时给壁纸窗口抢真实焦点；桌面层没有文本输入，所以关掉。

**本期的已知局限**：分辨率、缩放、任务栏变化后窗口尺寸不重排（页面只在回到桌面时重读工作区）；胶囊用深色半透明实底，未做壁纸取色；搜索入口、桌面舱、场景与分区胶囊未接入。

## 12. P1 实现记录（2026-12-19）

**范围**：默认态胶囊补齐不依赖接管的部分（场景胶囊、搜索入口、隐身、状态胶囊、桌面舱拉手）；新增普通窗口桌面舱：分区文件网格、暂存托盘、今日待办、系统状态、最近文件、既有专注会话入口与全局搜索。分区胶囊、一键整理、双击空白隐身依赖 P2 接管原生桌面图标，本期不做。

| 部件 | 位置 | 说明 |
| --- | --- | --- |
| 桌面层默认态 | `src/desktop-layer/DesktopLayer.tsx`、`desktop-layer.css` | 右上场景胶囊（日常 / 编码 / 写作 / 专注）+ 搜索入口 + 隐身；底边居中拉手；右下状态胶囊（专注进行中显示「专注中」）；舱打开时 A 侧淡出禁用 |
| 场景与专注联动 | `useFocusSession.ts`、`layerModel.ts` | 场景只改布局与强调色、不换壁纸、不持久化；选「专注」且当前无会话时调用既有 `focus_start`，启动失败回退场景；桌面层不建计时器 |
| 桌面舱窗口 | `src-tauri/src/desktop_layer/{cabin,windows,geometry}.rs`、`desktop-layer-cabin.html` | 独立普通可聚焦窗口 `desktop-layer-cabin`，默认 960×600 DIP 在工作区居中（随工作区夹取）；失焦 260ms 宽限收起 + 120ms 前台轮询兜底；关闭只隐藏，停用/退出销毁 |
| 舱页面 | `src/desktop-layer/DesktopLayerCabin.tsx`、`cabin/*`、`desktop-layer-cabin*.css` | 三栏：左分区 + 暂存入口、中真实图标网格（`auto-fill` 自适应列数）、右时钟 / 专注 / 今日待办 / 系统状态 / 最近文件；`Ctrl K` 仅在舱聚焦时聚焦搜索框；Esc 先清搜索再收舱 |
| 搜索 | `cabin/useCabinSearch.ts`、`useCabinActions.ts` | 复用 `global_search`（180ms 防抖）；应用经 `nav_navigate`，其余经统一工作台导航队列 `desktop_layer_open_in_workbench`；↑↓、Enter、点击；不支持分类明确提示 |
| 桌面文件 | `src-tauri/src/desktop_layer/desktop_files.rs` | 用户桌面经现有 Known Folder、公共桌面经 `PUBLIC\\Desktop` 只读枚举；按类型归为开发项目 / 文档资料 / 常用应用 / 待整理；不移动磁盘文件；图标按可见项懒取 `fs_thumbnail`（`iconFallback=true`：缩略图优先，无处理器时取 Shell 真实文件类型图标），极端失败才回退内置线性图标 |
| 待办与暂存 | `commands.rs`、`cabin/CabinTray.tsx` | 待办复用既有 `commands::tasks::list_tasks_inner` 按本地月份过滤（只读、不设条数上限、不新增表；含跨 UTC 月界用例），前端筛今日到期，勾选调用既有 `toggle_task`，点击经工作台导航定位；暂存复用 `shelf_list` / `shelf_open_item` |
| 系统状态 | `src-tauri/src/desktop_layer/metrics.rs` | CPU 用 `GetSystemTimes` 差分（首次为 null）；内存 / 系统盘用 `GlobalMemoryStatusEx`、`GetLogicalDriveStringsW` + `GetDiskFreeSpaceExW` 轻量采样，不触发蓝牙 / WLAN 枚举；只在舱打开时每 2.5 秒采样，关闭即停 |
| IPC 与权限 | `desktop_layer/commands.rs`、`capabilities/desktop-layer.json` | `set_scene`、`open_cabin`、`close_cabin`、`desktop_files`、`metrics`、`agenda`、`open_in_workbench`；按窗口 label 白名单（`open_cabin` 额外允许设置/主窗，用于挂载失败退化形态）；capability `windows` 加入桌面舱，权限仍只 `core:default` + `core:event:default` |
| 退化形态入口 | `desktop_layer/mod.rs`、`DesktopLayerSection.tsx`、`context_menu/actions.rs`、`hotkeys/model.rs` | 壁纸层挂载失败（如无 Progman）时返回成功但 `enabled=false, desired=true, last_error=原因`，保留隐藏桌面舱窗口；设置页如实显示「未挂载」并提供「打开桌面舱 / 关闭桌面层」，托盘菜单新增「桌面舱」，系统级快捷键默认 `Ctrl+Alt+D`；退化形态下仍允许切场景以联动专注入口 |

**与原型 / 修订口径的对应**：

- 取消拉手悬停开舱；开舱仅点击拉手 / 搜索入口或舱快捷键。桌面层窗口不注册全局 `Ctrl K`，不接收文本输入。
- 舱是普通窗口而非桌面层内面板；打开时根节点 `data-cabin-open` 让 A 侧淡出，关闭/隐藏/停用后恢复。
- 材质为半透明深色实底 + 层次渐变（WebView2 毛玻璃不成立），不使用 CDN 外链图片。
- 场景切换不换壁纸；专注只做既有会话的入口与状态，不新造计时环。

**已知局限（本期未做）**：

- 未接入目录监听：桌面文件在舱重开时刷新；未做拖放、右键菜单、手动归类、重命名 / 删除（待 P2 接管）。
- 暂存托盘只读打开条目，完整管理跳转暂存架；待办勾选不广播给主窗（下次刷新以数据库为准）。
- 桌面层真实挂载、默认态胶囊交互与 Explorer 重启 / DPI / 桌面壳共存仍未在真机验收：独立验收桌面无 Explorer 外壳/Progman，挂载链路 `ENVIRONMENT BLOCKED`；退化形态与桌面舱完整交互已在独立桌面原生验收通过，详见[验收报告](../../acceptance/desktop-layer-p1-20261220/report.md)。
- 系统级文件图标采集通过 Shell ICONONLY 按需获取，未做后台批量预热或持久化缓存（仅在桌面舱打开且图标可见时懒取）。

**检查记录（2026-12-19）**：

- 提交自包含修复（`f6715fb`）：移除对未提交 `desktop_shell::agenda` 的依赖，桌面舱待办改为只读复用 `commands::tasks::list_tasks_inner`；`f4a5e4b` 改为本地月份过滤并覆盖跨 UTC 月界用例；`42ddc8a` 修正小工作区居中留白单测断言。
- `npx tsc --noEmit`：通过。
- `npx vitest run src/desktop-layer`：4 个测试文件 / 34 个用例通过（`DesktopLayer` 7、`DesktopLayerCabin` 5、`layerModel` 13、`cabinModel` 9）。
- `npx vitest run src/styles-entry-scope.test.ts`：12 个用例通过。
- 前端构建：`node scripts/frontend-build.mjs --outDir .tmp/dl-p1-dist --emptyOutDir` 成功（生成 `desktop-layer-cabin.html`），`node scripts/check-entry-css.mjs .tmp/dl-p1-dist` 通过。
- 干净 HEAD 编译：`npm run dev:head` 独立 worktree + `target-dev-head` 在 `f6715fb` 上真实编译并启动成功；`f4a5e4b` 测试目标编译/链接成功。
- Rust 定向单测（现有测试二进制嵌 manifest 运行）：18 个 `desktop_layer::` 用例中 17 通过；唯一失败为过时断言（已在 `42ddc8a` 修正，最终 `geometry.rs` 直接校验通过），最终 HEAD 全量复跑因共享重型构建槽位被其他会话 Dev 占用未执行。
- Dev 验收：独立桌面原生启动通过；启用桌面层因 `Progman window not found` 阻塞，失败回滚验证通过（无残留页面/进程）；挂载与桌面舱原生交互待带 Explorer 的测试环境补验。

**2026-12-20 补丁与验收**：

- `6e881ef`：实现挂载失败退化形态（保留桌面舱窗口、持久化 `desired=true`、设置页显示未挂载并可打开/关闭、托盘菜单「桌面舱」、系统级快捷键 `Ctrl+Alt+D`）；`e17e4a6`：退化形态下允许切场景以联动专注入口；`5eae1f3`：桌面文件图标改走 Shell 真实图标回退并补设置区退化形态测试。
- `npx tsc --noEmit` 通过；前端定向测试 9 文件 / 88 用例通过（含新增图标回退与设置区退化用例）；前端生产构建与 `check-entry-css.mjs` 通过；最终 HEAD `5eae1f3` 上 `cargo test --lib desktop_layer::` 18/18 通过，`hotkeys::` 41/41 通过。
- Dev 验收（`5eae1f3` 干净 HEAD worktree，独立验收桌面）：27 项 PASS / 0 FAIL / 1 ENVIRONMENT BLOCKED；覆盖退化形态、设置/主窗开舱、托盘 `desktop-cabin` 动作开关舱、窗口尺寸 960×600、25/25 桌面文件真实 Shell 图标、搜索、待办、专注、系统状态采样、IPC 白名单、工作台导航与关闭清理；仅真实壁纸层挂载与默认态胶囊因无 Progman 阻塞。

## P2 接管原生图标（2026-12-20，第一阶段 + 原生菜单 + 文件操作、分区整理、拖拽排序、视图与角标、快捷键与图片粘贴、选择与键盘交互模块增量）

**第二次原型验证（真实桌面、被其他窗口遮挡时执行并自动恢复）**：

- 桌面层级：`WorkerW(723430) → SHELLDLL_DefView(527016) → SysListView32 "FolderView"(590452)`，三者均可见/启用。
- 只隐藏 `SysListView32`：桌面空白处带跳过标志的命中变成 `SHELLDLL_DefView`，右键与框选仍会被原生视图拦截，**不够**。
- 隐藏 `SHELLDLL_DefView`：空白处命中变成 `WorkerW` 本身；发送刷新命令 `WM_COMMAND 0x7103` 不会恢复显示，900ms 内也未自发恢复；恢复后两层重新可见。
- 隐藏 `SysListView32` + `EnableWindow(SHELLDLL_DefView, FALSE)`：空白处命中同样落到 `WorkerW`；刷新命令不会改回启用/可见；恢复后 `DefView` 启用、`ListView` 可见。选用这一组合（不调用持久化的 `0x7402`，不改系统设置，恢复记录原始启用/可见性）。
- 未执行：真实鼠标右键 / 框选与「原生列表与层同时响应」的输入注入（本次不移动光标、不抢前台）；DPI / 桌面壳共存等整链仍需带 Explorer 的真实挂载验收。

**第一阶段实现（独立开关默认关，开启需确认）**：

| 部件 | 位置 | 说明 |
| --- | --- | --- |
| 接管与恢复 | `desktop_layer/icons.rs` | 查找 `Progman`/`WorkerW`（含 24H2 子 `WorkerW`）下的 `SHELLDLL_DefView` + `SysListView32`；隐藏列表、禁用视图并用带跳过标志的命中测试确认空白处不再命中原生视图；记录原始启用/可见性，恢复时按原值还原 |
| 恢复兜底 | `desktop_layer/icons.rs`、`main.rs` | 看护子进程 `--desktop-layer-icons-watchdog <pid>` 在父进程退出/崩溃后恢复；启动 crash marker 自愈并复位接管设置；Explorer 重启后监听 `wallpaper://reattached` 按新句柄重新接管 |
| 设置与命令 | `desktop_layer/{mod,commands}.rs`、`db/settings.rs`、`DesktopLayerSection.tsx` | `desktop_layer_take_over_icons` 默认 false；`desktop_layer_set_take_over_icons` 仅设置/主窗可调；关闭桌面层同步释放接管；状态新增 `take_over_icons`、`icons_last_error` |
| 桌面层图标视图 | `desktop-layer/DesktopIconSurface.tsx`、`useDesktopLayerIcons.ts`、`desktop-layer.css` | 接管时渲染四分区（开发项目 / 文档资料 / 常用应用 / 待整理）与真实 Shell 图标；单选 / Ctrl 加选 / Shift 连选；双击打开；右键「打开 / 打开方式 / 在资源管理器中显示 / 暂存到 Task Dock / 属性」；双击空白隐身为恢复拉手；暂存为引用不移动文件 |
| Windows 原生右键菜单 | `desktop_layer/shell_menu.rs`、`commands.rs`、`lib/bridge/desktopLayer.ts`、`DesktopIconSurface.tsx` | 通过 `SHParseDisplayName` + `SHBindToParent` + `IShellFolder::GetUIObjectOf` 取得 `IContextMenu`/`IContextMenu3`，在 STA 工作线程枚举菜单项与子菜单（最多 3 层、保留禁用态）；点击后在原 STA 线程 `InvokeCommand`（不阻塞 IPC，会话 60s 过期）。前端在任务快捷项下方显示「Windows 菜单」分组，子菜单以缩进分组展示；加载失败降级保留任务快捷项。当前要求所选项目同父目录，暂不显示 Shell 菜单图标 |
| 重命名临时窗口 | `desktop_layer/{prompt,windows}.rs`、`desktop-layer-prompt.html`、`src/desktop-layer/PromptApp.tsx`、`desktop-layer-prompt.css` | 桌面层本身不放文本输入；右键「重命名」按需创建普通可聚焦小窗 `desktop-layer-prompt`，自动选中主名（保留扩展名）；Enter 提交 / Esc 或失焦取消；后端校验绝对路径与保护目录并复用既有 rename 核心，成功后发 `desktop-layer://prompt-result` 刷新桌面，失败保留窗口显示原因；关闭桌面层 / 退出时强制销毁 |
| 删除到回收站与撤销 | `DesktopIconSurface.tsx`、既有 `fs_delete_job_start` / `fs_undo_delete_job_start` | 右键「删除」先弹层内确认条（无 `window.confirm`）→ `fsDeleteJobStart(paths, false)` → `finishFileJob`；完成后刷新并显示内嵌 Toast「已移入回收站 N 项 · 撤销」10 秒，撤销走既有 `fsUndoDeleteJobStart`；桌面层不提供永久删除 |
| 复制 / 剪切 / 粘贴与新建 | `clipboard/platform*`、`file_workspace/clipboard_export.rs`、`desktop_layer/commands.rs`、`DesktopIconSurface.tsx` | 复制复用 `fs_copy_paths_to_system_clipboard`（CF_HDROP）；剪切走新命令 `desktop_layer_clipboard_write(paths, true)`，额外写 `Preferred DropEffect = DROPEFFECT_MOVE`（必需格式，失败整体回退原剪贴板）；`clipboard_read_files_for_paste` 增加 `effect: copy/cut`。空白右键读取剪贴板后显示「粘贴到桌面」（复制走 `fsCopyJobStart`、剪切走 `fsMoveJobStart`，冲突 `rename`，同目录剪切不移动）；「新建」复用 `fs_windows_new_menu_list/create/dismiss`；均带加载/失败降级与结果 Toast |
| 分区手动归类与一键整理 | `desktop_layer/desktop_files.rs`、`commands.rs`、`DesktopIconSurface.tsx` | 手动归类存既有 `application_settings` 键 `desktop_layer_zone_overrides`（`{version:1, zones:{路径:分区}}`，最多 500 项，无新表）；`desktop_layer_zone_overrides_replace` 仅桌面层/桌面舱可调，逐项校验路径在桌面目录内与分区枚举、整表原子写入；`DesktopFiles` 增加 `auto_zone` 与 `zone_overrides`。右键「移到分区」/ 拖拽到分区卡片写 override（移到自动分区时清除）；待整理标题「整理 N 项」弹确认面板（目录→开发项目、exe/msi→常用应用、其余→文档资料），确认后一次性写 override 并给 10 秒撤销快照；只改视图不移动磁盘文件 |
| 拖拽排序 / 拖到文件夹 / 暂存架 / OLE 拖出 | `desktop_layer/{desktop_layout.rs,desktop_files.rs,commands.rs}`、`src/desktop-layer/{useIconDrag.ts,iconSurfaceModel.ts,DesktopIconSurface.tsx,DesktopIconZones.tsx,useIconFileActions.ts}` | 统一指针手势（不用 HTML5 `draggable` / `setPointerCapture`，左键移动超过 5px 进入拖拽）：同分区图标前/后插入指示并按 `item_order` 持久化（既有 `application_settings` 键 `desktop_layer_item_order`，`{version:1, order:[规范化路径]}`，上限 500，`desktop_layer_item_order_replace` 仅桌面层/桌面舱可调，整表校验路径位于桌面内、去重与上限后原子写入，与分区 override 互不覆盖）；拖到文件夹图标走 `fsMoveJobStart(..., "rename")` 真实移动并禁止自身/子目录/祖先；拖到分区卡片仍写归类 override；拖拽时底部出现暂存架落点，放下走 `shelfAddPaths(paths, "reference", "drag")`；拖出窗口边界调用既有 `fsDragOut`（OLE 复制语义） |
| 查看菜单 / 自动刷新 / 第三方角标 | `desktop_layer/{desktop_layout.rs,desktop_files.rs,commands/desktop_view.rs,badges.rs}`、`src/desktop-layer/{DesktopIconMenus.tsx,useDesktopLayerIcons.ts,useIconOverlays.ts,iconSurfaceModel.ts,CabinFileIcon.tsx}` | 空白右键新增「查看」分组：`自动排列图标`（`desktop_layer_view_prefs`，默认关；开启后分区内文件夹优先 + 名称自然升序、禁用手动排序但不清空 `item_order`）、`将图标与网格对齐`（默认开：固定 84px 列 / 88px 行 / 两行名称；关闭改紧凑自适应行高、最多三行名称）、`刷新`；`desktop_layer_view_prefs_set` 仅桌面层/桌面舱可调且不覆盖 override/order。刷新复用 `file_workspace::watch` 目录监听：前台立即保活并每 30s 续期、`fs-dir-changed` 匹配桌面根后 250ms 防抖重载、离开前台停定时器；新增 `desktop_layer_touch_desktop_watch`。新增 `desktop_layer_shell_badges` 读取 Windows Shell 叠标（`SHGetFileInfoW` + `SHGFI_ADDOVERLAYS`/`SHGFI_OVERLAYINDEX`，256 条缓存、200 项上限、桌面路径校验、`force` 手动重取），前端右下角叠加 PNG，无叠标不画假角标 |
| 快捷键与图片粘贴 | `desktop_layer/{paste_image.rs,commands/desktop_clipboard.rs}`、`src/desktop-layer/{useIconKeyboard.ts,useIconFileActions.ts,useIconMenus.ts,DesktopIconMenus.tsx,DesktopIconSurface.tsx}` | 桌面层图标视图聚焦时支持应用内 `Ctrl+C` / `Ctrl+X` / `Ctrl+V`（忽略输入框、文本域与可编辑区域，空选区不拦截，忙碌或确认面板显示时停用）：`Ctrl+C`/`Ctrl+X` 复用既有复制/剪切路径，`Ctrl+V` 优先粘贴文件剪贴板，无文件时读取剪贴板图片保存为桌面新 PNG。图片状态映射在 `paste_image.rs`：文件剪贴板优先，其次处理剪贴板图片载荷（PNG）；文件名 `截图 YYYY-MM-DD HHMMSS.png`，冲突依次尝试 ` (2)`…` (999)`，排他创建绝不覆盖已有文件；保存到用户桌面（缺失时退回公共桌面）。空白右键在文件剪贴板为空且探测到图片时显示「粘贴图片」（探测/粘贴结果带成功/空/占用/失败 Toast），文件剪贴板存在时仍只显示「粘贴到桌面」 |
| 选择与键盘交互（整模块） | `src/desktop-layer/{useIconSelection.ts,useIconMarquee.ts,iconSelectionNavigation.ts,useIconKeyboard.ts,DesktopIconSurface.tsx,desktop-layer.css}` | 选择模型抽离到 `useIconSelection`：Shift 连选锚点固定为最后一次无修饰/Ctrl 点击项，连续 Shift 点击不再漂移，Ctrl 点击切换并更新锚点；空白左键拖拽超过 4px 显示 `.dli-marquee` 框选覆盖层（普通拖拽替换选区并更新锚点/光标，Ctrl/Cmd/Shift 追加为起始快照 ∪ 框内项；忽略按钮、输入框、菜单、确认条、Toast、横幅、分区标题与可编辑区；松手 350ms 内抑制随后的空白 click）。键盘在原有 `Ctrl+C/X/V` 基础上补齐 `Enter` 打开选中全部、`Ctrl/Cmd+A` 全选、`Delete` 删除确认、`F2` 仅单选重命名、`Esc` 关菜单或清选区、方向键按中心点加权最近邻几何导航、`Shift+方向键` 追加选择；忽略 `Alt`、长按 `repeat`、编辑目标与非图标控件，`busy`/删除确认/整理确认显示时停用交互。`DesktopIconSurface.tsx` 397 行 |
| 权限 | `desktop_layer/{commands.rs,commands/desktop_view.rs,commands/desktop_clipboard.rs}`、`capabilities/desktop-layer.json` | `desktop_layer_desktop_files` / `zone_overrides_replace` / `item_order_replace` / `view_prefs_set` / `touch_desktop_watch` / `shell_badges` / `clipboard_write` / 原生菜单允许桌面层与桌面舱；`desktop_layer_clipboard_image_info` / `desktop_layer_clipboard_paste_image` 仅允许桌面层窗口；重命名打开仅桌面层、提交/状态/取消仅临时输入窗口；启停/接管仍只允许设置/主窗；capability `windows` 加入 `desktop-layer-prompt`，权限仍只 `core:default` + `core:event:default` |

**仍待补齐（不满足完整 P2 发布标准）**：

- 真实挂载后的 `Ctrl+C/X/V` 键盘操作、空白右键「粘贴图片」保存真实 PNG、鼠标框选与追加框选、`Enter` / `Ctrl+A` / `F2` / `Delete` / `Esc` / 方向键端到端，以及拖拽排序 / 拖到文件夹 / 拖入暂存架 / 拖出窗口 / 查看菜单与自动刷新 / 角标渲染的真实挂载端到端验收（独立验收桌面无 Progman，仍待真机或带 Explorer 会话补验）。
- 原生菜单限制：只支持同父目录多选；子菜单扁平缩进展示、不显示菜单项图标；未在真实挂载层做鼠标右键端到端验收（Shell COM 枚举与单元测试已跑）。
- 真实挂载 + 接管联调、Explorer 重启重接管真机验证、多缩放/多宽度、输入法组字、桌面壳同时启用与 Release 性能验收；独立验收桌面无 Progman，整链仍为 `ENVIRONMENT BLOCKED`。
- 详细记录见[P2 验收记录](../../acceptance/desktop-layer-p2-20261220/report.md)。
