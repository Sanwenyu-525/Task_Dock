# 桌面层（Desktop Layer）

> 状态：方案已获用户确认（2026-12-19）。P0 骨架、P1 桌面舱与 P2 接管图标均已落地；接管默认开启（显式关闭后持久化保留），桌面舱入口并入任务栏 Dock，桌面层底边悬浮拉手已移除。自动化检查见 §12，真机验收状态见各验收报告。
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
| `desktop-layer` | 挂到桌面壁纸层；透明、无边框、铺满主屏；不进任务栏与 Alt+Tab | 默认态胶囊：场景、搜索入口、整理入口、接管图标开关、隐身、分区胶囊、状态胶囊；底边不再保留悬浮拉手，桌面舱入口统一由任务栏 Dock 的桌面舱按钮承担 | 经原始输入转发，只开鼠标；不放文本输入 |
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

**接管（默认开启；可在设置页或桌面层顶栏单独开关，开启与关闭均实时生效）**：隐藏原生图标视图，由桌面层渲染全部桌面图标。原型的分区胶囊、一键整理、双击空白隐身都依赖接管。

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
| 2.2 桌面舱入口 | 桌面层底部悬浮拉手 | 已并入任务栏 Dock（带暂存计数徽标与打开态指示），桌面层底边移除拉手；搜索入口与 `Ctrl K` 仍开舱 | 稳定可见、不占桌面空间，避免底边遮挡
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
| 整体 | 无任务栏 | 与桌面壳同时启用时底边让给 Dock；桌面舱入口并入 Dock，桌面层不再保留悬浮拉手 | [ADR-0047](../../adr/0047-desktop-shell-taskbar-replacement.md) |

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
- `desktop_layer_take_over_icons`：接管原生桌面图标，默认开启（旧库缺键按开启；显式关闭后持久化为 false 并在重开桌面层时保留）。首次启用桌面层经确认对话框明示接管；已运行后可在顶栏胶囊一键切换，关闭桌面层只释放原生图标、不改写本期望值。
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

**接管实现（独立开关默认开，设置页首次启用桌面层需确认；桌面层顶栏提供接管图标胶囊，关闭即直接释放，重新接管先确认）**：

| 部件 | 位置 | 说明 |
| --- | --- | --- |
| 接管与恢复 | `desktop_layer/icons.rs` | 查找 `Progman`/`WorkerW`（含 24H2 子 `WorkerW`）下的 `SHELLDLL_DefView` + `SysListView32`；隐藏列表、禁用视图并用带跳过标志的命中测试确认空白处不再命中原生视图；记录原始启用/可见性，恢复时按原值还原 |
| 恢复兜底 | `desktop_layer/icons.rs`、`main.rs` | 看护子进程 `--desktop-layer-icons-watchdog <pid>` 在父进程退出/崩溃后恢复；启动 crash marker 自愈并复位接管设置；Explorer 重启后监听 `wallpaper://reattached` 按新句柄重新接管 |
| 设置与命令 | `desktop_layer/{mod,commands}.rs`、`db/settings.rs`、`DesktopLayerSection.tsx`、`DesktopLayer.tsx` | `desktop_layer_take_over_icons` 默认 true（显式 false 保留，崩溃标记自愈仍会复位为 false 防启动循环）；`desktop_layer_set_take_over_icons` 放行设置窗、主窗与桌面层窗口；关闭桌面层仅释放原生图标不改写期望值；运行状态新增 `take_over_icons`、`icons_last_error`；桌面层顶栏提供带 `aria-pressed` 的「接管图标」胶囊与确认面板 |
| 桌面层图标视图 | `desktop-layer/DesktopIconSurface.tsx`、`useDesktopLayerIcons.ts`、`desktop-layer.css` | 接管时渲染四分区（开发项目 / 文档资料 / 常用应用 / 待整理）与真实 Shell 图标；单选 / Ctrl 加选 / Shift 连选；双击打开；右键「打开 / 打开方式 / 在资源管理器中显示 / 暂存到 Task Dock / 属性」；属性走 Windows 原生属性对话框（`fsShowProperties`）；暂存为引用不移动文件 |
| v16 交互补齐 | `DesktopIconSurface.tsx`、`DesktopIconZones.tsx`、`DesktopIconMenus.tsx`、`useIconKeyboard.ts`、`useIconFileActions.ts`、`iconSurfaceModel.ts`、`desktop_layout.rs` | 待整理分区头部移除计数胶囊（其他分区保留）；20 步可逆撤销栈（删除 / 一键整理 / 移到分区 / 拖拽重排 / 视图偏好写入），右键菜单与空白菜单均可撤销；排序方向切换「升序 / 降序」并持久化 `sort_desc`；键盘增强：Home/End、PageUp/PageDown、字母定位、Shift+F10 / ContextMenu、Alt+Enter、F5、Ctrl+Z、Ctrl+Shift+N 新建文件夹；Dock 新增桌面舱入口（暂存徽标 + 开合态），桌面层移除底部悬浮拉手 |
| Windows 原生右键菜单 | `desktop_layer/shell_menu.rs`、`commands.rs`、`lib/bridge/desktopLayer.ts`、`DesktopIconSurface.tsx` | 通过 `SHParseDisplayName` + `SHBindToParent` + `IShellFolder::GetUIObjectOf` 取得 `IContextMenu`/`IContextMenu3`，在 STA 工作线程枚举菜单项与子菜单（最多 3 层、保留禁用态）；点击后在原 STA 线程 `InvokeCommand`（不阻塞 IPC，会话 60s 过期）。前端在任务快捷项下方显示「Windows 菜单」分组，子菜单以缩进分组展示；加载失败降级保留任务快捷项。当前要求所选项目同父目录，暂不显示 Shell 菜单图标 |
| 重命名临时窗口 | `desktop_layer/{prompt,windows}.rs`、`desktop-layer-prompt.html`、`src/desktop-layer/PromptApp.tsx`、`desktop-layer-prompt.css` | 桌面层本身不放文本输入；右键「重命名」按需创建普通可聚焦小窗 `desktop-layer-prompt`，自动选中主名（保留扩展名）；Enter 提交 / Esc 或失焦取消；后端校验绝对路径与保护目录并复用既有 rename 核心，成功后发 `desktop-layer://prompt-result` 刷新桌面，失败保留窗口显示原因；关闭桌面层 / 退出时强制销毁 |
| 删除到回收站与撤销 | `DesktopIconSurface.tsx`、既有 `fs_delete_job_start` / `fs_undo_delete_job_start` | 右键「删除」先弹层内确认条（无 `window.confirm`）→ `fsDeleteJobStart(paths, false)` → `finishFileJob`；完成后刷新并显示内嵌 Toast「已移入回收站 N 项 · 撤销」10 秒，撤销走既有 `fsUndoDeleteJobStart`；桌面层不提供永久删除 |
| 复制 / 剪切 / 粘贴与新建 | `clipboard/platform*`、`file_workspace/clipboard_export.rs`、`desktop_layer/commands.rs`、`DesktopIconSurface.tsx` | 复制复用 `fs_copy_paths_to_system_clipboard`（CF_HDROP）；剪切走新命令 `desktop_layer_clipboard_write(paths, true)`，额外写 `Preferred DropEffect = DROPEFFECT_MOVE`（必需格式，失败整体回退原剪贴板）；`clipboard_read_files_for_paste` 增加 `effect: copy/cut`。空白右键读取剪贴板后显示「粘贴到桌面」（复制走 `fsCopyJobStart`、剪切走 `fsMoveJobStart`，冲突 `rename`，同目录剪切不移动）；「新建」复用 `fs_windows_new_menu_list/create/dismiss`；均带加载/失败降级与结果 Toast |
| 分区手动归类与一键整理 | `desktop_layer/desktop_files.rs`、`commands.rs`、`DesktopIconSurface.tsx` | 手动归类存既有 `application_settings` 键 `desktop_layer_zone_overrides`（`{version:1, zones:{路径:分区}}`，最多 500 项，无新表）；`desktop_layer_zone_overrides_replace` 仅桌面层/桌面舱可调，逐项校验路径在桌面目录内与分区枚举、整表原子写入；`DesktopFiles` 增加 `auto_zone` 与 `zone_overrides`。右键「移到分区」/ 拖拽到分区卡片写 override（移到自动分区时清除）；待整理标题「整理 N 项」弹确认面板（目录→开发项目、exe/msi→常用应用、其余→文档资料），确认后一次性写 override 并给 10 秒撤销快照；只改视图不移动磁盘文件 |
| 拖拽排序 / 拖到文件夹 / 暂存架 / OLE 拖出 | `desktop_layer/{desktop_layout.rs,desktop_files.rs,commands.rs}`、`src/desktop-layer/{useIconDrag.ts,iconSurfaceModel.ts,DesktopIconSurface.tsx,DesktopIconZones.tsx,useIconFileActions.ts}` | 统一指针手势（不用 HTML5 `draggable` / `setPointerCapture`，左键移动超过 5px 进入拖拽）：同分区图标前/后插入指示并按 `item_order` 持久化（既有 `application_settings` 键 `desktop_layer_item_order`，`{version:1, order:[规范化路径]}`，上限 500，`desktop_layer_item_order_replace` 仅桌面层/桌面舱可调，整表校验路径位于桌面内、去重与上限后原子写入，与分区 override 互不覆盖）；拖到文件夹图标走 `fsMoveJobStart(..., "rename")` 真实移动并禁止自身/子目录/祖先；拖到分区卡片仍写归类 override；拖拽时底部出现暂存架落点，放下走 `shelfAddPaths(paths, "reference", "drag")`；拖出窗口边界调用既有 `fsDragOut`（OLE 复制语义） |
| 查看菜单 / 自动刷新 / 第三方角标 | `desktop_layer/{desktop_layout.rs,desktop_files.rs,commands/desktop_view.rs,badges.rs}`、`src/desktop-layer/{DesktopIconMenus.tsx,useDesktopLayerIcons.ts,useIconOverlays.ts,iconSurfaceModel.ts,CabinFileIcon.tsx}` | 空白右键新增「查看」分组：`自动排列图标`（`desktop_layer_view_prefs`，默认关；开启后分区内文件夹优先 + 按选定方式排序、禁用手动排序但不清空 `item_order`）、`将图标与网格对齐`（默认开：固定 84px 列 / 88px 行 / 两行名称；关闭改紧凑自适应行高、最多三行名称）、**`排序方式`**（名称 / 类型 / 修改日期，单选；选择排序时一并开启自动排列，默认名称；类型按扩展名升序、日期按修改时间倒序）、**`图标大小`**（小 / 中 / 大，单选，默认中；通过 `.dli-surface[data-icon-size]` CSS 变量统一调整列宽、瓦片高度、图标尺寸与名称字号）、**`显示桌面图标`**（默认开；关闭仅隐藏 `.dli-zone` 并清空选区/禁用框选与全选，不改磁盘文件，可在同一空白菜单重新勾选恢复）、`刷新`；`desktop_layer_view_prefs_set` 仅桌面层/桌面舱可调且不覆盖 override/order；`DesktopViewPrefs` 新字段带 serde 默认，旧数据 / 非法值逐项回默认（`decode_view_prefs` 与 `resolveViewPrefs` 双向容错）。刷新复用 `file_workspace::watch` 目录监听：前台立即保活并每 30s 续期、`fs-dir-changed` 匹配桌面根后 250ms 防抖重载、离开前台停定时器；新增 `desktop_layer_touch_desktop_watch`。新增 `desktop_layer_shell_badges` 读取 Windows Shell 叠标（`SHGetFileInfoW` + `SHGFI_ADDOVERLAYS`/`SHGFI_OVERLAYINDEX`，256 条缓存、200 项上限、桌面路径校验、`force` 手动重取），前端右下角叠加 PNG，无叠标不画假角标 |
| 快捷键与图片粘贴 | `desktop_layer/{paste_image.rs,commands/desktop_clipboard.rs}`、`src/desktop-layer/{useIconKeyboard.ts,useIconFileActions.ts,useIconMenus.ts,DesktopIconMenus.tsx,DesktopIconSurface.tsx}` | 桌面层图标视图聚焦时支持应用内 `Ctrl+C` / `Ctrl+X` / `Ctrl+V`（忽略输入框、文本域与可编辑区域，空选区不拦截，忙碌或确认面板显示时停用）：`Ctrl+C`/`Ctrl+X` 复用既有复制/剪切路径，`Ctrl+V` 优先粘贴文件剪贴板，无文件时读取剪贴板图片保存为桌面新 PNG。图片状态映射在 `paste_image.rs`：文件剪贴板优先，其次处理剪贴板图片载荷（PNG）；文件名 `截图 YYYY-MM-DD HHMMSS.png`，冲突依次尝试 ` (2)`…` (999)`，排他创建绝不覆盖已有文件；保存到用户桌面（缺失时退回公共桌面）。空白右键在文件剪贴板为空且探测到图片时显示「粘贴图片」（探测/粘贴结果带成功/空/占用/失败 Toast），文件剪贴板存在时仍只显示「粘贴到桌面」 |
| 选择与键盘交互（整模块） | `src/desktop-layer/{useIconSelection.ts,useIconMarquee.ts,iconSelectionNavigation.ts,useIconKeyboard.ts,DesktopIconSurface.tsx,desktop-layer.css}` | 选择模型抽离到 `useIconSelection`：Shift 连选锚点固定为最后一次无修饰/Ctrl 点击项，连续 Shift 点击不再漂移，Ctrl 点击切换并更新锚点；空白左键拖拽超过 4px 显示 `.dli-marquee` 框选覆盖层（普通拖拽替换选区并更新锚点/光标，Ctrl/Cmd/Shift 追加为起始快照 ∪ 框内项；忽略按钮、输入框、菜单、确认条、Toast、横幅、分区标题与可编辑区；松手 350ms 内抑制随后的空白 click）。键盘在原有 `Ctrl+C/X/V` 基础上补齐 `Enter` 打开选中全部、`Ctrl/Cmd+A` 全选、`Delete` 删除确认、`F2` 仅单选重命名、`Esc` 关菜单或清选区、方向键按中心点加权最近邻几何导航、`Shift+方向键` 追加选择；忽略 `Alt`、长按 `repeat`、编辑目标与非图标控件，`busy`/删除确认/整理确认显示时停用交互。`DesktopIconSurface.tsx` 397 行 |
| 权限 | `desktop_layer/{commands.rs,commands/desktop_view.rs,commands/desktop_clipboard.rs}`、`capabilities/desktop-layer.json` | `desktop_layer_desktop_files` / `zone_overrides_replace` / `item_order_replace` / `view_prefs_set` / `touch_desktop_watch` / `shell_badges` / `clipboard_write` / 原生菜单允许桌面层与桌面舱；`desktop_layer_clipboard_image_info` / `desktop_layer_clipboard_paste_image` 仅允许桌面层窗口；重命名打开仅桌面层、提交/状态/取消仅临时输入窗口；启停/接管仍只允许设置/主窗；capability `windows` 加入 `desktop-layer-prompt`，权限仍只 `core:default` + `core:event:default` |

**仍待补齐（不满足完整 P2 发布标准）**：

- 真实挂载后的 `Ctrl+C/X/V` 键盘操作、空白右键「粘贴图片」保存真实 PNG、鼠标框选与追加框选、`Enter` / `Ctrl+A` / `F2` / `Delete` / `Esc` / 方向键端到端，以及拖拽排序 / 拖到文件夹 / 拖入暂存架 / 拖出窗口 / 查看菜单与自动刷新 / 角标渲染的真实挂载端到端验收（独立验收桌面无 Progman，仍待真机或带 Explorer 会话补验）。
- 原生菜单限制：只支持同父目录多选；子菜单扁平缩进展示、不显示菜单项图标；未在真实挂载层做鼠标右键端到端验收（Shell COM 枚举与单元测试已跑）。
- 真实挂载 + 接管联调、Explorer 重启重接管真机验证、多缩放/多宽度、输入法组字、桌面壳同时启用与 Release 性能验收；独立验收桌面无 Progman，整链仍为 `ENVIRONMENT BLOCKED`。
- 详细记录见[P2 验收记录](../../acceptance/desktop-layer-p2-20261220/report.md)。

## 13. 胶囊快捷入口（2026-12-19）

分类胶囊新增「桌面」面板（`src/components/capsule/DesktopLite.tsx` + `DesktopLite.useDesktop.ts`），与桌面壳层设置共用同一组后端命令（`desktop_layer_status / desktop_layer_set_enabled / desktop_layer_set_hidden`，`"main"` 窗口已在白名单内）：

- 卡片展示桌面层真实运行态（运行中 / 未启用 / 已隐身 / 未挂载 / 不支持）与桌面前台/后台说明；
- 启用前走面板内确认条，启用后提供「隐身桌面层 / 显示桌面层」快捷动作（结果以接口返回与 `desktop-layer://hidden` 事件为准）；
- 监听 `settings-changed`（`desktop_layer_enabled`）同步工作台设置页或其他入口的变更；
- 底栏「窗口与快捷键」打开工作台设置页，完整设置（含开关与状态说明）仍以 `DesktopLayerSection` 为准；
- 面板内同时承载桌面壳层（替换 Windows 任务栏）开关，见 [桌面壳层文档 §2](../desktop-shell/README.md#2-架构) 与 [25 胶囊面板 UI 规范](../../ui-themes/25-capsule-panel-ui-spec.md#65-面板内交互收敛2026-12-15-第一批功能接入)。

## 14. 原型接入（2026-12-20）：桌面舱文件操作、搜索快捷指令、胶囊与待办联动、桌面便签

按 `output/taskbar-beautify.html`（v15）接入桌面层尚未落地的能力，复用既有命令与 `application_settings`（不建表、不加迁移）；文案分域 `src/locales/{zh-CN,en-US}/desktop-layer-{ops,search,capsule,note}.ts`。

| 能力 | 用户可见行为 | 关键文件 |
| --- | --- | --- |
| 桌面舱文件操作 | 文件网格支持多选（单击 / Ctrl / Shift 连选 / Ctrl+A / 点空白 / Esc 先清选区）；自绘右键菜单：打开、暂存到 Task Dock（`shelf_add_paths`，sourceKind 取 `manual`）、移到分区（写 `zone_overrides`，移到自动分区清除）、行内重命名（`fs_rename`，F2 进入，保留扩展名并校验非法名）、删除到回收站（`fs_delete_job_start`，完成后 10 秒 Toast 撤销走 `fs_undo_delete_job_start`，不提供永久删除）；「新建」下拉复用 `fs_windows_new_menu_list/create/dismiss`（无 `user_desktop` 时禁用）；指针拖拽（>5px）：分区内排序写 `desktop_layer_item_order_replace`（`auto_arrange` 开启时禁用并提示）、拖到左侧分区按钮等价归类并高亮；成功后用接口返回的 `DesktopFiles` 刷新，失败给真实原因 | `cabin/{cabinOpsModel.ts,useCabinFileOps.ts,useCabinDrag.ts,useCabinNewMenu.ts,CabinFileMenu.tsx}`、`CabinMain.tsx`、`CabinSidebar.tsx`、`useCabinData.ts`（`reloadFiles` / `applyFiles`）、`desktop-layer-cabin-files.css`、`DesktopLayerCabinOps.test.tsx` |
| 全量搜索与快捷指令 | 舱内搜索分组顺序：快捷指令 → 桌面文件 → 暂存托盘 → `global_search` 其他分类（本地暂存与后端 shelf 按 id 去重）；多 token AND、大小写不敏感；快捷指令均为真实动作：开始/结束专注、切场景、一键整理（仅写 zone override，10 秒撤销，无待整理项如实提示）、打开/收起暂存托盘、打开工作台暂存架/任务页、桌面便签（仅提供 `onOpenNote` 时注册）；↑↓ 循环、鼠标悬停同步、Enter 执行、Esc 先清输入再收舱；空查询不请求 `global_search` | `cabin/{cabinSearchModel,cabinCommands,useCabinSearch}.ts`、`CabinSearchResults.tsx`、`useCabinActions.ts`、`desktop-layer-cabin-panels.css`（仅追加 `.dlc-toast-action`） |
| 默认态一键整理 | 默认态顶部右侧新增整理圆钮（与场景胶囊 / 搜索入口 / 隐身同排，专注场景隐藏）：点击先读取桌面文件计算待整理预览，在右上弹出确认面板（项数 + 开发项目 / 文档资料 / 常用应用分类计数，注明只改归类不移动文件）；确认后一次性写 `zone_overrides`、回读左侧分区计数并显示 10 秒可撤销 Toast（撤销写回原 `zone_overrides`）；没有待整理项时只提示不弹面板；隐身 / 开舱 / 专注 / 离开桌面或点击面板外即收起确认面板与 Toast | `src/desktop-layer/{useLayerTidy.ts,DesktopLayer.tsx,desktop-layer.css}`、`DesktopLayer.test.tsx` |
| 胶囊与待办联动 | 左缘四分区胶囊 + 计数（事件驱动，桌面层前台可见才加载，点击带 `zone` 开舱并定位分区）；底部「暂存」胶囊显示 `shelf_list` 总数；右下状态胶囊保留专注标记并显示今日待办进度，点击展开状态面板：今日待办勾选（`toggle_task` 后广播 `tasks-changed`，主窗 `useTasksStore` 120ms 节流刷新）、专注开始/结束入口、系统状态（CPU/内存/系统盘仅在面板展开且前台时 2.5 秒采样）、桌面便签入口（`open_cabin(panel:"note")`）；Esc 或点面板外收起；≤480px 分区胶囊只留图标 + 计数；悬停分区胶囊可展开分区抽屉（`DesktopLayerDrawer.tsx` / `useZoneCapsuleHover`，真机未验收） | `DesktopLayer.tsx`、`StatusPanel.tsx`、`useLayerRail.ts`、`useLayerAgenda.ts`、`useLayerMetrics.ts`、`layerModel.ts`（`zoneCounts` / `todayAgendaTasks` / `monthKey` 等纯函数）；`desktop_layer/{cabin,commands,mod}.rs`（`open_cabin(zone, panel)`、事件载荷 `{open, reason, focus_search, zone, panel}`、`desktop_layer_metrics/agenda/open_in_workbench` 白名单纳入桌面层窗口）、`commands/tasks/mod.rs`（`toggle_task` / `undo_task_completion` emit `tasks-changed`）、`src/store/useTasksStore.ts`（`acquireTaskEvents`）、`src/App.tsx` 主窗一行接线 |
| 桌面便签 | 右栏上方滑出覆盖层：标题、关闭、正文（上限 20,000 字符，超长拒绝）、字数与保存状态；500ms 防抖自动保存，失焦 / 关闭 / 舱收起 / 卸载立即 flush；首开读取、无内容为空；右栏「桌面便签」入口卡片显示首行摘要；入口：右栏卡片、搜索快捷指令、`open_cabin(panel:"note")`；便签展开且焦点不在搜索框时 Esc 只收便签 | `cabin/{CabinNote.tsx,useCabinNote.ts,cabinNoteModel.ts}`、`CabinRight.tsx`、`useCabinRuntime.ts`（`openZone` / `noteNonce`）、`desktop-layer-cabin-note.css`；`desktop_layer/note.rs`（`{version:1,text,updated_at}`，设置键 `desktop_layer_note`）、`desktop_layer/commands/desktop_note.rs`（`desktop_layer_note_get/set` 仅桌面舱窗口） |

**默认态布局对齐（2026-12-20）**：左侧分区胶囊轨改为垂直居中（对齐原型 `.a-rail`），接管模式下图标表面仍按实测 `--dl-rail-w` 让出左缘宽度；底部拉手 / 状态胶囊仍贴工作区底边。

**Esc 层级收口（2026-12-20）**：桌面舱窗口级 keydown 与共享浮层窗口级 Esc 均先检查 `event.defaultPrevented`——重命名输入框按 Esc 只取消重命名（不清选区、不收起桌面舱），便签 / 搜索输入框自行消费 Esc 后不再触发全局层级；共享浮层搜索面板第一次 Esc 只清空关键词、第二次才收起面板。**新建菜单 Esc 补修（2026-12-21）**：第二阶段真机验收发现「新建」菜单按 Esc 会连带收起整个桌面舱（快速窗口实测 192ms，`menuGone=true` 但 `cabin_open=false`）；根因是 `CabinFileMenu` 与 `CabinNewMenu` 各自在 `window` 注册 Esc 监听且只调用 `onClose()`，父级 `DesktopLayerCabin` 的全局监听先注册、在没有选区与搜索时调用 `runtime.close()`。已移除两个菜单组件的 window Esc 监听（保留 `pointerdown` 外部关闭），由 `DesktopLayerCabin` 统一按「便签 → 新建菜单（仅关菜单）→ 右键菜单（关菜单并清选区）→ 选区 → 搜索 → 收舱」顺序处理；`DesktopLayerCabinOps.test.tsx` 新增「新建菜单按 Esc 只关闭菜单，不收起桌面舱」回归。
| 本地化与桥接 | 四模块文案中英键对齐并已登记 `locales/*/index.ts`；桥接 `desktopLayerOpenCabin(focusSearch, target?)`、`DesktopLayerCabinEvent` 增 `zone` / `panel`、便签 `desktopLayerNoteGet/Set` 位于 `src/lib/bridge/desktopLayer.ts` | `src/lib/bridge/desktopLayer.ts`、`src/locales/*/index.ts` |

**原型对照补全（第二轮，2026-12-20）**：

- **场景分区布局**：`cabinModel.ts` 新增 `SCENE_ZONES` / `visibleCabinZones` / `visibleZoneDefs` / `resolveSceneZone`：`daily` 全部分区，`coding` 隐藏文档资料，`writing` 隐藏开发项目，`focus` 不显示分区。桌面层左侧胶囊轨（`DesktopLayer`）、接管图标网格（`DesktopIconSurface` / `DesktopIconZones`，隐藏分区不参与排序/全选/框选）与桌面舱侧栏/落点同步过滤；切到聚焦模式自动收起桌面舱（`changeScene` / `toggleFocus`）。纯函数单测、`DesktopLayer.test` 与 `DesktopIconView.test`、`DesktopLayerCabinOps.test` 覆盖。
- **舱内文件交互对齐**：文件瓦片外套 `.dlc-file-wrap`，悬停/聚焦左上角显示「+」直接暂存到 Task Dock（`desktop-layer-cabin-file-stage`），暂存成功后经 `useCabinData.reloadShelf` 刷新托盘计数；多选后显示底部批量操作条（已选 N 项 / 暂存 / 移到分区 / 删除 / 取消），支持展开分区选择写 override；侧栏新增「一键整理」按钮（含待整理数量/已整齐状态），复用既有 `runTidy` 可撤销逻辑。
- **暂存托盘移出**：托盘条目行改为包裹结构，新增移出按钮调用 `shelfDelete([id], false)`；收藏/置顶受保护或删除失败时如实提示，不移出；成功后刷新托盘列表与总数。
- **焦点竞态修复**：`useCabinSearch` 打开舱后的 rAF 自动聚焦搜索框时，若用户已处于行内重命名 / 便签 / 其他输入框则不再抢焦点（避免刚进入 F2 重命名就被搜索框抢焦触发 `onBlur` 提交并丢失输入）。
- 仍未对齐（按原型修订/边界保留）：默认态搜索就地输入（桌面层窗口不放文本输入，改为打开舱内搜索）、专注计时环（修订为只保留状态与入口）、真实挂载端到端真机验收；舱内拖出窗口 / 拖入文件夹 / 拖入暂存托盘已于 2026-12-21 补齐（见下）。

**实际验证**：
- 前端：`npx tsc --noEmit` 退出 0；`npx vitest run src/desktop-layer`（含新增默认态一键整理确认 / 撤销 / 空态与重命名 Esc 回归）通过；`npx vitest run src/desktop-shell`（含共享浮层 Esc 两级关闭回归）通过；`npx vitest run src/store/useTasksStore.events.test.ts src/store/useTasksStore.test.ts src/components/settings/DesktopShellSection.test.tsx src/components/settings/DesktopShellAppearanceSection.test.tsx` 4 个文件 / 32 用例通过。
- Rust：`cargo check --manifest-path src-tauri/Cargo.toml --lib` 通过；`cargo test --lib`（`desktop_layer::note` / `desktop_layer::commands` / `commands::tasks::`）**未执行 · ENVIRONMENT BLOCKED**：测试目标被无关未跟踪文件 `src-tauri/src/agent_access/cli/project_update_tests.rs`（函数体未闭合）阻断编译，待其所有者补齐后复跑。
- **真机未执行**：桌面舱真实窗口内的右键菜单、拖拽排序 / 归类、行内重命名、删除撤销 Toast、便签输入与保存、桌面层胶囊呼出与状态面板采样等交互仅做组件 / 纯函数测试，需在 Windows 真机复核。

**本轮未纳入（2026-12-20 记录）**：悬停分区抽屉当时未真机验证暂不做；拖出舱窗 / 拖入文件夹 / 拖入暂存架、`create_task` / `update_task` / `delete_task` 后 `tasks-changed` 广播未纳入。上述舱内拖拽与任务广播已于 2026-12-21 补齐；悬停分区抽屉代码已有但真机仍未验收（见 §15）。

## 15. 原型 v16 全量接入（2026-12-21）

对照 `output/taskbar-beautify.html` v12–v16.1，把仍在原型侧的交互接入真实工程：

| 能力 | 真实实现 |
| --- | --- |
| Dock 桌面舱入口 / 移除拉手 | Dock 新增桌面舱按钮、徽标与 `shelfStats` 刷新，通过 `desktop_layer_open_cabin` 打开；桌面层删除底部悬浮 `.dl-handle`，保留 `Ctrl+K` 开舱 |
| 接管默认开启与顶栏胶囊 | `desktop_layer_take_over_icons` 默认 `true`（`serde(default = "default_true")`），关闭只释放原生图标不改写偏好；顶栏接管胶囊可一键切换 / 取消并带确认面板 |
| 四分区卡片与待整理 | 保持现有四分区卡片布局（不做 2×2 / 不等高）；待整理头部去掉重复计数胶囊 |
| 图标键盘 / 撤销 / 排序方向 | 键盘快捷操作增强、最多 20 步撤销栈、`sort_desc` 持久化排序方向；空态与边界如实提示 |
| 图标右键补全 | 新增「复制路径」（`navigator.clipboard.writeText`，不可用时报真实原因）；空白右键新增「显示设置 / 个性化」，经 `desktop_shell_system_action` 打开系统设置页，Rust 对 `desktop-layer` 仅放行这两个只读动作；新建文件夹（`fsCreateDir` 返回路径）与 Windows 新建菜单检测到新增项后调用 `desktopLayerPromptOpen` 进入重命名 |
| 左侧轨道落点 | 桌面层左缘 `.dl-rail-cap` 带 `data-drop-role="zone"`/`shelf`，拖拽图标可直接落在分区胶囊或暂存胶囊并高亮；`DesktopIconSurface` 通过 `onDragChange` 把拖拽态同步给外层 |
| 舱内拖拽补全 | 拖入文件夹：命中 `is_dir` 且 `canMoveIntoFolder` 时调用 `fsMoveJobStart` 移动并按结果提示；拖入暂存托盘（左侧按钮与主区暂存按钮）：`shelfAddPaths(..., "reference", "drag")` 并高亮；拖出窗口边界 / 指针离开文档：调用 `fsDragOut`；拖拽落点判定与左侧分区归类共用 `resolveDropTarget` |
| 任务事件广播 | `tasks-changed` 广播覆盖 `create_task` / `update_task` / `update_task_cas` / `delete_task` / `create_from_quick_add` / `pending_items_to_tasks`，与 `toggle_task` / `undo_task_completion` 一致供主窗、Dock、桌面层节流刷新 |

**边界**：桌面层窗口不承载文本输入，新建项重命名与默认态搜索都转交原生重命名窗口 / 桌面舱搜索；原型自绘的模拟资源管理器、贴靠布局预览、版本导引、载入本机壁纸、模拟系统设置与演示通知仍属原型演示外壳，对应真实能力由 Windows 原生窗口 / 系统设置 / 文件工作区 / 真实副屏任务栏承接。跨原型关联能力以真实系统为准：任务视图虚拟桌面动作条转发系统快捷键，但「移动窗口到下一桌面」受公开 `IVirtualDesktopManager` 限制（仅能移动本进程窗口），对其他应用窗口返回 Win+Tab 拖动指引；开始菜单固定 / 取消固定 / 卸载已接 Shell 动词与回退，受本机 Win11 23H2 限制时如实报错（详见 `docs/features/desktop-shell/README.md` §7.5）。

**本轮验证**：`npx tsc --noEmit` 退出 0；定向 Vitest（`src/desktop-layer` 全部 + `src/desktop-shell/{start-menu-pin-interactions,taskview-app,panels,shell-windows}.test.tsx`）**25 文件 / 232 用例全通过**，覆盖接管胶囊确认流、20 步撤销、排序方向持久化、图标右键复制路径 / 显示设置与个性化 / 新建文件夹重命名、左侧 rail 拖拽落点、舱内拖入文件夹 / 暂存托盘 / 拖出窗口、任务视图虚拟桌面动作条与移动失败提示、开始菜单固定·取消固定·卸载二次确认、输入法候选词与蓝牙连接。Rust `cargo check --lib --quiet` 通过；`cargo test --lib` 因无关未跟踪文件 `src-tauri/src/agent_access/cli/project_update_tests.rs` 未闭合仍 **ENVIRONMENT BLOCKED**（未执行）。真机后端探针见 `tmp/acceptance/desktop-shell-real-20261221/probe-output.txt`；真机 UI 已通过真实默认桌面隔离实例 + WebView2/CDP 验收（脚本 `verify-latest.mjs`，报告 `report-latest.json`，**40 通过 / 0 失败 / 2 环境阻塞**，截图 `shots-latest/`）：覆盖接管默认开启与顶栏胶囊释放 / 再接管确认、四分区卡片与待整理头部无计数胶囊、左缘 4 分区 + 1 暂存落点、空白右键查看 / 排序 / 图标大小 / 显示桌面图标 / 显示设置 / 个性化菜单、Dock 打开桌面舱、任务视图 / 输入法 / 蓝牙 / 开始菜单右键菜单与卸载二次确认、设置页桌面壳层设置区；待整理区无计数胶囊而其他三分区保留。环境阻塞与系统限制：输入法模式真实点击翻转（锁屏无输入上下文）、已配对 BLE 拒绝经典连接（本机无已配对 BLE）、真实经典蓝牙连接 / 断开（`connectable=0`）、任务栏固定 / 取消固定成功路径与跨进程移动成功路径受本机 Win11 23H2 限制未执行；真实桌面层窗口拖拽 / 拖出 OLE 仍主要依赖组件测试与真机 DOM / 落点验证，未做完整人工拖拽体验验收。

**第二阶段补充真机验收（2026-12-21）**：脚本 `verify-extra.mjs` → `report-extra.json`，**26 通过 / 1 失败 / 2 环境阻塞**，全程 `pageerror=0`，清理后壳层/桌面层停用、原生任务栏恢复、进程退出。通过项覆盖桌面舱快速窗口内 Ctrl+A 全选 25/25（250ms）、F2 行内重命名回填并 Esc 取消（169ms）、右键菜单结构与 Esc 关菜单清选区（186ms）、加号暂存后端 total 0→1 且托盘计数刷新（361ms）、重开 `panel:"shelf"` 托盘显示条目（91ms）、托盘移出按钮后端恢复 0（97ms）、关闭按钮恢复 `cabin_open=false`（132ms）、便签自动保存/清空、场景切换、任务视图缩略图与键盘切换、外观 Dock 位置真实移动窗口（Win32 x 593→154/686→593）、透明度滑杆/恢复默认/波浪开关、自动隐藏与桌面层开关确认流。遗留缺陷：① 桌面舱「新建」菜单按 Esc 连带收舱（`10d`，见 §14 Esc 层级收口）；② 桌面层接管图标视图交互（空白右键/排序/图标选择/键盘/复制路径/拖拽分区与暂存/悬停抽屉）与桌面舱长时间连续会话因锁屏环境 **ENVIRONMENT BLOCKED**（`desktop_foreground=false` 暂停加载图标；桌面舱 1.2s 前台看门狗在锁屏下自动收舱），需解锁后复验。

**第三轮真实缺陷修复复验（2026-12-21）**：脚本 `verify-fixes.mjs` → `report-fixes.json`，**5 通过 / 0 失败**，新 exe sha256 `d820f938…1772`：`F4` 在真实锁屏快速窗口内用真实键盘打开桌面舱「新建」菜单并按 Esc，菜单关闭且 `data-open="true"`、`desktop_layer_status.cabin_open=true`（477ms，无重试）；清理后桌面层/壳层停用、原生任务栏恢复并退出实例。`npx tsc --noEmit` 通过；定向 Vitest（`src/desktop-layer` 全部 + `src/desktop-shell/panels.test.tsx`）22 文件 203 用例通过；`cargo build --bin task-dock` 通过（`cargo test --lib` 仍被无关未跟踪文件 `project_update_tests.rs` 阻断，未执行）。蓝牙配对/扫描修复见 `docs/features/desktop-shell/README.md` §7.7。

**第四轮：滚动与窄屏缺陷修复 + 桌面层/任务栏真机验收（2026-12-21 夜）**：详细报告 `tmp/acceptance/desktop-layer-taskbar-20261221/report.md`。

- **分区列表无法滚动（已修）**：根因不是 CSS——`tauri-plugin-wallpaper` 4.1.0 对壁纸层窗口只在光标处派发脚本 `WheelEvent`（`isTrusted=false`），浏览器不对脚本事件做默认滚动；此前只补 `overflow-y:auto/min-height:0` 无效。新增 `src/desktop-layer/layerWheelScroll.ts`（`useLayerWheelScroll` 在 `DesktopLayer.tsx` 挂载）：仅接管 `!isTrusted && !defaultPrevented` 的滚轮，沿落点向上找最近可滚容器（`.dli-grid`/`.dli-menu`/`.dl-status-panel`），落在分区标题/内边距时回落到所在分区的 `.dli-grid`，支持 `deltaMode` 与边界夹取、水平方向同理；真实受信任滚轮仍走默认滚动不叠加。新增 `layerWheelScroll.test.tsx`（6 用例）。
- **窄屏 2×2 分区塌陷（已修）**：`desktop-layer.css` 中 `.dli-surface` 的 `grid-template-rows: minmax(0,1fr)` 改为 `grid-auto-rows: minmax(0, 1fr)`，≤1180px 改两列后第二行不再以隐式 `auto` 行挤压首行。
- **真机验收**（`tmp/acceptance/desktop-layer-taskbar-20261221/verify.mjs`，隔离 Debug 实例 + Vite 1422 + CDP，exe sha256 `f2bda29f0f8afa11…`）：22:27 轮 **T0–T9 全 PASS**——壳层启用、原生任务栏隐藏、Dock 11 应用 + 开始/任务视图/更多/搜索/桌面舱、1280/960 模拟视口不溢界、托盘岛 10 按钮；桌面层四分区真实图标 10/25/73/16、左缘分区/暂存胶囊齐全；脚本滚轮滚动 100/100/-100、标题落点回落 +100、受信任滚轮只 +100；布局 2048/1280 单行四列、1024/960 为 2×2 两行且各分区高 ≥293px、互不重叠、均在 surface 内；桌面舱 4 分区按钮 + 25 文件网格 `overflow-y:auto` 真实滚轮 0→200、关闭后 Dock `aria-pressed=false`。另一轮（`SKIP_EMU=1` 跳过 T6/T7）T10 开始菜单打开→「已固定 15…」加载→Esc 收起 42ms、T11 托盘蓝牙面板 8 台设备→Esc 收起均 PASS。定向 Vitest `layerWheelScroll.test.tsx` + `DesktopLayer.test.tsx` 26/26 通过；`tsc --noEmit` 本轮未复跑。
- **遗留缺陷（未修，待跟进）**：开始菜单打开/收起链路间歇主线程卡死（AppHang）。表现为点击 Dock 开始按钮后菜单未打开即卡死，或菜单加载完成后按 Esc 时 `desktop_shell_status` 等主线程同步命令超时、页面无响应，Windows 记录 `Application Hang (1002)` 并关闭进程（退出码 `0xCFFFFFFF`），原生任务栏停留隐藏需兜底恢复；无桌面层的独立探针 `probe-esc-ab.mjs` 3 次均成功（Esc 42–188ms）。观测期间另有调试实例 PID 99304（22:20 起）处于壳层启用态，疑似加剧前台/AppBar 争抢（未终止他方进程）。另见一次 Dock 窗口宽度停留 274px（胶囊被裁切）的首次采样，加入等待收敛后 5 轮未复现；`explorer.exe` 同期也出现一次 AppHang。
- **未覆盖**：壁纸层窗口无受信任物理滚轮注入（T6 用与插件一致的脚本 `WheelEvent` 验证，T8-b 在普通窗口用真实滚轮）；任务视图/搜索/快速设置/日历/天气/输入法等其余浮层与桌面层悬停抽屉、拖拽交互未在本次逐一点击验证。

**第五轮：悬停抽屉 / 拖拽真机验收（2026-12-22 凌晨）**：报告 `tmp/acceptance/desktop-layer-drawer-drag-20261221/report.md`。
- **缺陷（已修）**：快速抽屉独立预览窗口调 `desktop_layer_desktop_files` 被白名单拒绝（「窗口 desktop-layer-drawer 无权读取桌面文件」），抽屉空态「读取分区内容失败」、网格无图标。根因：`commands.rs` 的桌面文件只读白名单只含舱 / 层窗口，漏掉抽屉窗口 label。最小修复：`desktop_layer_desktop_files` 白名单追加 `super::drawer::DRAWER_LABEL`（`src-tauri/src/desktop_layer/commands.rs`）。复验：探针 `fromDrawer ok=true 124 项`；验收 D1 dev 10 项、D2 docs 12 项（分区上限 12）、D3 shelf 0 项，抽屉窗口可见且在工作区内、无横向裁切；前后真实桌面目录清单无变化（无文件移动 / 删除）。
- **验证**：`npx vitest run src/desktop-layer` 23 文件 / 194 用例全通过；`npx tsc --noEmit` 报 3 个既有无关报错（`DesktopIconTile.styles.test.ts`、`layerWheelScroll.test.tsx`、`workbench/.../ManuscriptChapterNavigation.tsx`，未代改）。Rust `cargo build --bin task-dock` 通过。
- **环境阻塞（未真机复验）**：验收会话处于锁屏（`desktop_foreground=false`，LockApp 前台），壁纸层暂停加载图标，指针悬停出抽屉、快速切换不残留、离开收起、胶囊点击开舱、shelf 悬停、接管态禁弹，以及同区重排、跨区预览、Esc 取消拖拽、移出窗口取消、拖拽-抽屉无冲突均 **ENVIRONMENT BLOCKED**；状态机 / 落点逻辑由前端单测覆盖。代码走读观察：`useIconDrag` 现有取消路径为 pointercancel / pointerup / window blur / 拖出窗口 OLE dragOut，未注册 Escape 键取消拖拽（Escape 仅经 `useIconKeyboard` 关菜单 / 清选区），是否补 Escape 取消待解锁后真机确认，本轮未改产品行为。
- **通道 B 补充（隔离 Chrome + mock IPC，2026-12-22）**：锁屏期间用 Playwright 真实指针 / 键盘在 Vite 页面上补齐下层证据（`channel-b.mjs` / `stub-init.js`，结果 `report-channel-b.json`，截图 `shots-b/`）。悬停抽屉 H1–H7、抽屉内容 D1–D4、拖拽 B1–B5 共 20 项 PASS；mock IPC 不替代原生 / E 通道结论。**缺陷（已修）**：拖拽中按 Escape 不能取消，`draggingId` 与落点高亮残留；`useIconDrag.ts` 拖拽监听期新增 Escape 处理，抑制本次落点 click 后 `reset()` 清拖拽态，不触发任何分区 / 暂存 / 文件夹动作，不改跨区移动语义；`DesktopIconSurface.test.tsx` 补 1 例 Escape 取消断言。复验 `npx vitest run src/desktop-layer` 23 文件 / 195 用例全通过；tsc 仅剩 1 个既有无关报错（`DesktopIconTile.styles.test.ts`）。原生锁屏项仍为 ENVIRONMENT BLOCKED。

**原型 v17 业务对齐（2026-12-22）**：快速抽屉悬停计时期间在胶囊底部显示 170ms 进度细线——`useZoneCapsuleHover` 暴露 `armingZone`（进入胶囊即置为当前分区、到时 / 离开 / 取消 / 禁用时清空），`DesktopLayer.tsx` 给等待中的分区 / 暂存胶囊挂 `is-arming`，`desktop-layer.css` 用 `.dl-rail-cap::after` + `dlRailArm` 170ms 线性填充（尺寸走规则内 `--dl-arm-*` 自定义属性，不增加样式字面值计数）。验证：`npx vitest run src/desktop-layer/drawer/useZoneCapsuleHover.test.ts src/desktop-layer/DesktopLayer.test.tsx` 24 用例通过（含 `armingZone` 与 `is-arming` 类断言）；样式守卫对 `desktop-layer.css` 的既有计数（他人未提交改动引入的 +27/+15/+9/zIndex+2）保持不变。
