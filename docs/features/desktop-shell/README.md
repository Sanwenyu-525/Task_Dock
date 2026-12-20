# 桌面壳层（Desktop Shell）

> 状态：v2 已实现（代码、TypeScript 检查与前端定向单测通过；Rust 编译检查与 Windows 真机验收按 `docs/ACCEPTANCE_ROUTING.md` 执行并归档）。
> 决策记录：[ADR-0047](../../adr/0047-desktop-shell-taskbar-replacement.md)（首版两窗口）、[ADR-0048](../../adr/0048-desktop-shell-full-taskbar.md)（v2 三岛 + 共享浮层）。
> 实施方案：[v2-full-taskbar.md](v2-full-taskbar.md)。视觉基准：`output/taskbar-beautify.html`（「完整功能任务栏 · 拟态液态玻璃 v8」）。
> 下一阶段增量方案：[v3-plan.md](v3-plan.md)（打包身份与系统深度集成：Radio 真实开关、系统通知镜像、Windows 本地日历、自动定位天气、原生任务栏临时预览）。
> v3 增量已实施（2026-12-19）：`identity / radios / notifications / local_calendar / geolocation / tray_items / preview` 模块、设置页系统集成状态、托盘面板真实项与原生预览返回浮窗；决策记录 [ADR-0049](../../adr/0049-desktop-shell-v3-deep-integration.md)。未打包或未授权时按降级矩阵如实提示，不伪造状态。稀疏 MSIX 打包身份真机探针与 UI 验收已执行，随后完成无 Vite 依赖的 Release 独立启动复验（含 `app-manifest.xml` 纯 ASCII 构建期防护），结果与未执行项见 [验收报告](../../acceptance/desktop-shell-v3-20261219/report.md)。
> 开始菜单全量应用索引（2026-12-20）：新增 `installed_apps.rs` 与 `desktop_shell_installed_apps`，复用 `navigation::app_discovery` 的扫描缓存把已安装应用并入搜索与「全部应用」视图；`installed:` 条目启动前按当前索引复核 app_key，图标走 `nav_app_icon(app_key)`。
> 多显示器副任务栏（2026-12-20）：新增 `secondary.rs`、副屏入口 `desktop-shell-secondary.html` 与 `SecondaryTaskbar.tsx`；每块副屏底部预留条带生成整宽任务栏，隐去 `Shell_SecondaryTrayWnd` 并用空窗口区域保留 Explorer 工作区预留；共享浮层按来源窗口 label 锚定到对应副屏；单屏环境为空操作，多屏真机验证需在有双屏的 Windows 环境执行。
> 副屏任务栏自动协调（2026-12-20）：新增 `secondary_watch.rs` 独立后台隐藏窗口，监听 `TaskbarCreated` / `WM_DISPLAYCHANGE` 广播并 1 秒定时兜底；显示器热插拔、分辨率/DPI/排列变化自动重建副屏任务栏，Explorer 重启只刷新并隐去新的原生副任务栏句柄；`OP_LOCK` 串行化协调与启停/原生预览生命周期。
> 快速设置 Wi‑Fi 网络列表（2026-12-20）：新增 `wifi.rs`、`desktop_shell_wifi_networks` / `desktop_shell_wifi_connect` 与 `WifiSubView.tsx`；通过 Windows 原生 WLAN API（`WlanGetAvailableNetworkList` / `WlanQueryInterface` / `WlanConnect` / `WlanSetProfile`）枚举可用网络、展示信号/安全/已保存/已连接状态，并支持已保存网络、开放网络与 WPA/WPA2‑Personal 密码连接。
> 开始菜单全局搜索（2026-12-20）：新增 `useStartMenuSearch.ts`、`startMenuSearchModel.ts`、`useStartMenuLaunchers.ts` 与 `StartMenuSearchResults.tsx`；输入关键词时本地应用过滤保持即时，同时防抖（180ms）复用既有只读 `global_search` 搜索 10 类 Task Dock 内容（任务/剪贴板/收集箱/暂存架/笔记/工作现场/规划/知识/Agent/生活，每类 3 条，排除重复的 apps 与开发者 components），分组展示并合并为统一 ↑↓/Enter 列表；内容结果经共享 `src/services/searchOpenPlan.ts` 映射后调用 `desktop_layer_open_in_workbench` 打开并定位主工作台（仅该命令白名单追加 `desktop-shell-menu`，其余桌面层命令权限不变）；内容搜索失败仅影响内容区，支持重试，过期响应自动丢弃。
> 开始菜单搜索增强（2026-12-20）：新增 `search_history.rs` 与 `desktop_shell_search_history` / `desktop_shell_record_search` / `desktop_shell_clear_search_history`（仅 `desktop-shell-menu` 可调用；设置键 `desktop_shell_search_history` 最多 8 条，折叠空白、忽略大小写去重、单项限 80 字符）；搜索视图在内容命中非空时显示「全部 + 命中分类」筛选标签（横向滚动），按分类过滤内容并隐藏应用分组，切换筛选后焦点回到搜索框、键盘选择重置首行；主页右栏在历史非空时显示「最近搜索」紧凑标签，点击复用关键词并聚焦搜索框、可清除；仅在搜索状态下成功启动应用或打开内容结果时记录关键词。
> 快速设置音量混合器（2026-12-20）：新增 `audio_mixer.rs`、`VolumeMixer.tsx` 与 `desktop_shell_audio_sessions` / `desktop_shell_set_audio_session_volume`；通过 Core Audio `IAudioSessionManager2` / `ISimpleAudioVolume` 枚举默认输出设备上的非过期应用会话，按 exe 合并同一应用（静音按 0 计入有效音量），排除系统声音（PID 0）与 Task Dock 自身；快速设置音量滑杆下方提供「音量混合器」折叠区，展开时按需加载并每 2.5 秒刷新、拖动滑杆提交逐应用音量（静音应用调高音量会解除静音），失败保留原值并提示重试。
> Dock 窗口交互（2026-12-20）：Dock 改为展示全部固定项（取消前 8 个截断，超出可视宽度横向滚动）；`ShellApp` 新增 `is_pinned` 与运行窗口摘要 `windows`（`ShellWindowInfo { hwnd, title, is_foreground, is_minimized }`），支持悬停 300ms 显示窗口预览、右键跳转列表（聚焦/关闭单窗口/关闭全部窗口）、固定项拖拽重排并经设置键 `desktop_shell_dock_order` 持久化；弹层在 Dock 窗口内绝对定位，通过 `desktop_shell_set_dock_metrics` 临时上报舞台宽高扩展 Dock 窗口（几何上限 `DOCK_STAGE_MAX_HEIGHT = 460`，底边仍锚定胶囊）。
> 输入法独立面板（2026-12-20）：新增 `ime.rs`、共享浮层 `ime` 面板种类与 `desktop_shell_ime_state` / `desktop_shell_set_ime_layout` 命令；通过 `GetKeyboardLayoutList` / `GetKeyboardLayout` 读取系统已安装键盘布局与前台窗口当前输入法，布局名称优先解析注册表 `Layout Display Name` 的本地化资源（`SHLoadIndirectString`，回退 `Layout Text` 与语言名映射）；点击布局向浮层打开前记录的目标应用窗口投递 `WM_INPUTLANGCHANGEREQUEST` 切换（无可用目标窗口、布局不可用时如实报错，不伪造候选词）；托盘岛输入法按钮改为打开独立输入法面板，另有「语言与区域设置」入口（`open_language_settings`）。
> 快速设置声音输出与电源电池子页（2026-12-20）：新增 `audio.rs` / `power.rs` 及 `desktop_shell_audio_state` / `desktop_shell_set_audio_output` / `desktop_shell_power_state` / `desktop_shell_set_power_plan`；声音输出通过 Core Audio（`IMMDeviceEnumerator` / `IPropertyStore` 的 `PKEY_Device_FriendlyName`）枚举活动播放端点并标记默认输出，切换默认设备使用 `IPolicyConfig::SetDefaultEndpoint`（依次设置 eConsole/eMultimedia/eCommunications）；电源子页展示 `metrics.battery` 真实电池信息，并通过 `powercfg /list`（`chcp 65001` 解码本地化方案名）枚举电源方案、点击调用 `powercfg /setactive` 切换；两子页复用快速设置高度锁定与内部滚动，读取失败/无设备时如实提示并提供系统设置入口。
> 通知中心与通知横幅（2026-12-20）：新增 `notification_tracker.rs`（首次观察只建基线、不补弹历史；只弹新增 key；同来源队列上限 6 条，超出淘汰最旧）、`notification_monitor.rs`（1.5 秒轮询系统通知与 `notification_history` 未读，维护权威横幅队列并广播）与 `desktop-shell-banner` 窗口（主屏右下贴边，386×136 DIP 含透明投影边距）；日历通知面板的专注卡接入既有 Rust 专注子系统（开始 / 暂停 / 继续 / 结束 / 跳过休息，面板关闭后会话继续）；托盘铃铛未读红点统一统计系统通知未读 + Task Dock 未读并随事件实时更新。横幅同一时间展示队列首条，6.2 秒自动收起并切下一条，悬停 / 聚焦暂停计时；「查看」打开日历通知面板并滚动高亮对应通知 1.4 秒，「忽略」/ 关闭只移除横幅不把通知标记已读；原生任务栏预览期间抑制并清空，退出预览不补弹。不实现演示通知；未打包或未授权系统通知时仅 Task Dock 通知通道可产生横幅。
> 开始菜单固定项拖拽与右键菜单（2026-12-20）：新增 `useStartMenuPinDrag.ts`、`StartMenuContextMenu.tsx`、`app_actions.rs` 及 `desktop_shell_set_start_pinned_order` / `desktop_shell_app_action`；固定网格支持 6px 阈值拖拽（抬起跟手、邻位实时让位、落位回弹、Esc 取消、松手抑制误触启动），顺序独立持久化到设置键 `desktop_shell_start_pinned_order`，不影响 Dock 顺序与 Windows 固定目录；「应用库 + 全局搜索」保持原样。右键固定项提供「打开文件位置」与「以管理员身份运行」（后端按 `target_id` 解析真实路径，拒绝前端传入任意命令）；Windows 11 不提供受支持的固定/取消固定与卸载编程接口，菜单如实引导到 Windows 开始菜单管理，不伪造操作。
> Dock 固定项溢出菜单（2026-12-20）：新增 `DockOverflow.tsx` 与 `desktop-shell-dock-overflow.css`；Dock 主区保留 8 个固定位（取代此前的横向滚动），超出固定项收进末尾「更多固定应用」按钮（chevUp 图标 + 数量角标）与玻璃浮层。浮层 3 列网格展示图标/名称/运行点，点击启动或切换、右键打开与主区一致的跳转列表、Esc 或点击外部收起；拖拽重排仅作用于主区固定位，但提交顺序仍包含溢出项并保持其相对顺序。
> Dock 溢出菜单独立弹层窗口（2026-12-20）：修复点击「更多固定应用」时任务栏短暂上跳到扩展后舞台顶部的问题——原实现把溢出菜单画在 Dock 窗口内并临时扩高 Dock 窗口，窗口顶边上移后 DWM 会在新位置短暂呈现旧帧。现新增固定尺寸、不聚焦、常驻透明且默认鼠标穿透的 `desktop-shell-dockpop` 窗口（`desktop-shell-dockpop.html`、`dockpop-main.tsx`、`DockPop.tsx`、`desktop-shell-dockpop.css`；宽 = 胶囊宽 + 48 DIP，高 = 最大弹层空间 404 + 上 24 + 下 10 DIP，底边贴胶囊顶边不遮挡胶囊点击），溢出菜单与从溢出菜单打开的跳转列表改由该窗口渲染，Dock 主窗只下发 `dockpop-spec` 内容并在不再扩高，任务栏位置保持不变；`desktop_shell_set_dock_pop_interactive` 切换鼠标穿透并参与自动隐藏保持判定，`geometry::dock_pop_window_rect` 负责定位（Dock 胶囊宽高变化时同步）。
> 任务栏与托盘右键菜单（2026-12-20）：新增 `ShellContextMenu.tsx`、`shellContextModel.ts`、`shellContextActions.ts`、`quickPanelIntent.ts` 与 `desktop-shell-context.css`；Dock 空白区和托盘岛 Wi‑Fi / 音量 / 电池 / 蓝牙 / 系统资源 / 时钟 / 托盘 / 输入法 / 恢复原生 / 显示桌面等位置按区域弹出玻璃右键菜单，支持任务视图、显示桌面、任务栏/日期时间/通知设置、任务管理器（真实启动 `taskmgr.exe`）、刷新系统占用、原生预览与恢复 Task Dock。选择 Wi‑Fi 网络、音量混合器、蓝牙设备或电源方案时通过同源 `localStorage` 写入快速设置意图并调用 `desktop_shell_open_panel` 打开共享浮层并直达对应子页；托盘舞台高度上限放宽到 460 DIP 以承载菜单且底边仍锚定胶囊。不提供项目不具备的自动隐藏开关。
> 桌面壳层提示与高光打磨（2026-12-20）：新增 `useIslandTooltip`，三岛胶囊控件改用主题化 `data-tip` 深色气泡提示（对齐原型 `[data-tip]::after` 外观）：悬停 450ms 延迟显示，`pointerout` / 按下 / 悬停预览 / 右键菜单 / 拖拽期间隐藏，气泡实测宽高计入舞台（`extraW/extraH`）由窗口向上扩展承载；Dock 应用磁贴 / 任务视图 / 更多固定应用 / 搜索按钮与托盘全部按钮移除原生 `title`，不再出现系统白底 tooltip（运行中应用的悬停预览 300ms 先接管，不再与气泡重复）。`useGlassSpotlight` 在指针离开胶囊时改为 rAF 240ms（easeOutCubic）缓动回默认 `22%/0%` 后再移除 `--gx/--gy`，不再瞬间清空导致整条胶囊镜面高光闪动；`prefers-reduced-motion` 或没有 rAF 时直接复位。
> 壳层提示全面主题化（2026-12-20）：壳层所有原生 `title` 全部换成 `data-tip` + 主题气泡，不再出现系统白底 tooltip。`useIslandTooltip` 的作用域扩到整个 Dock 舞台并按锚点抑制（预览 / 右键菜单 / 溢出菜单打开时只让位胶囊上的图标，预览卡窗口行与跳转列表条目、关闭按钮仍可提示）；`DockPop` 溢出弹层、天气岛 AQI 徽标（`WeatherIsland` 新增 `.ds-weather-stage`，窗口上限放宽到 `DOCK_STAGE_MAX_HEIGHT / TRAY_MAX_WIDTH`）、副屏任务栏（`.ds2-stage` + 新命令 `desktop_shell_set_secondary_stage` 临时向上扩窗、底边锚定，`secondary::stage_rect` 计算）均接入舞台气泡。新增 `FloatingTooltip.tsx`（`useFloatingTooltip` / `FloatingTooltip` / `computeFloatingTipPosition`）供共享浮层（开始菜单 / 所有面板）、任务视图与通知横幅使用：同一 `data-tip` 约定与 `.ds-island-tip.is-floating` 气泡外观，portal 到 body 后 fixed 定位、不改变窗口几何，上方空间不足自动翻到下方、水平夹紧视口；`resetKey` 在切换面板 / 通知换条时收起气泡。

> 任务栏固定项与原生任务栏对齐（2026-12-20）：`taskbar_pins.rs` 改为经 Explorer 任务栏固定列表（`CLSID_TaskbandPin` → `IPinnedList3::EnumObjects`，只读枚举，独立 STA 线程）读取原生任务栏真实固定项及其从左到右顺序，覆盖 `TaskBar\*.lnk`、`ImplicitAppShortcuts\<hash>\*.lnk`（Edge / PWA 等隐式快捷方式）与 UWP / MSIX 打包应用（解析名为 AUMID）；修复此前只扫描 `TaskBar\*.lnk` 并按文件创建时间排序导致打包应用 / 隐式快捷方式缺席、数量与顺序和原生任务栏不一致的问题。缓存签名扩展为 TaskBar 目录 + ImplicitAppShortcuts 目录 + `Taskband\Favorites` 原始值，任一变化即重新枚举；COM 不可用时回退旧的目录扫描。`ShellApp` 新增 `app_user_model_id`：`winpin:<AUMID>` 固定项经 `nav_app_icon(app_key)` 直接提取包图标（`extract_icon` 对合法 AUMID 免扫描登记放行，未登记的路径 / 非法字符仍拒绝）；打包应用 key 为 AUMID，启动走 `explorer.exe shell:AppsFolder\<AUMID>`，右键「打开文件位置 / 以管理员身份运行」如实提示不支持；普通 / 隐式快捷方式 key 分别为文件名与相对 `User Pinned` 路径，启动只允许打开当前用户 `User Pinned` 目录内真实存在的 `.lnk`；排序 id 长度上限放宽到 300 以容纳 `winpin:<AUMID>`。

## 1. 定位与范围

用 Task Dock 自己的任务栏替换 Windows 11 原生任务栏和开始菜单，不注入 Explorer、不改系统文件/注册表，不新增数据表：

- **左天气岛**（`desktop-shell-weather`，158×56 DIP，不聚焦）：Open-Meteo 当前天气与逐小时预报（后端缓存 15 分钟；定位/网络失败显示 `--°` 与「天气暂不可用」），温度旁显示 AQI 等级徽标（优/良/轻度污染/中重度分色，无 AQI 数据时不显示；悬停徽标以 `data-tip` 主题气泡显示完整「空气质量 AQI N」，气泡计入舞台由窗口向上临时扩展），点击开合天气面板。
- **中 Dock**（`desktop-shell-dock`，不聚焦）：圆形开始按钮、任务视图（`SendInput Win+Tab`）、固定应用磁贴（46×46，36px 真实图标四边 5px 均匀间隙，运行点与前台应用高亮）、搜索入口；鼠标滑过应用区触发波浪放大（升余弦衰减、邻位推开、底部锚定向上生长，尊重 `prefers-reduced-motion`，拖拽期间暂停）。**固定项与已运行应用**：主区固定磁贴保留前 8 个固定位（对齐原型 v12），超出固定项收进末尾「更多固定应用」按钮与玻璃溢出菜单（数量角标、3 列网格、列表区内部滚动；点击启动或切换，右键打开与主区一致的跳转列表，Esc 或点击外部收起），未固定运行中应用仍追加在主区固定位之后（`running_apps.rs` 复用 `window_manager` 按 exe 分组，过滤任务栏/桌面/系统浮层与 Task Dock 自身，UWP `ApplicationFrameHost` 按窗口独立；保留首次出现顺序，按 exe / 名称 / target_id 与固定项去重），点击运行中条目只聚焦现有窗口（`running:hwnd:` 句柄目标同样先校验仍在顶层窗口列表），不重新启动进程；点击固定项或应用库条目时若对应 exe 已有运行窗口，也会先聚焦现有窗口（`focus_existing_for_target`），没有窗口才走原启动流程；同一 exe 多窗口时重复点击按 Z 序循环切换（`cycle_target_hwnd`）；Dock 每 2 秒刷新一次以同步窗口开关与固定项变化。**窗口预览与跳转列表**：悬停主区固定/运行应用 300ms 显示窗口预览（最多 4 个窗口，点击窗口经 `running:hwnd:<hwnd>` 精确聚焦）；主区与溢出菜单右键均打开跳转列表，可切换窗口、关闭单个窗口或关闭全部窗口（`desktop_shell_close_app_windows`），关闭后广播 `desktop-shell://apps-changed`；未运行应用提供「打开应用」，运行中但无窗口提供「切换到应用」。**悬停提示**：磁贴 / 任务视图 / 搜索 / 更多固定应用按钮以及预览卡窗口行、跳转列表窗口行与「关闭窗口」的提示都走 `data-tip` 主题气泡（`useIslandTooltip` 作用域为整个 Dock 舞台，450ms 延迟；预览 / 右键菜单 / 溢出菜单打开时只抑制胶囊图标的提示、弹层条目照常提示，拖拽期间整体暂停，`pointerout`/按下立即隐藏），不再使用原生 `title`；气泡高度计入舞台由窗口向上扩展承载。**拖拽重排**：拖动主区固定磁贴（6px 阈值）按指针位置实时重排，松手提交 `desktop_shell_set_dock_order`（仅固定项，去重、最多 64 项、单项 id 不超过 260 字符），后端持久化到设置键 `desktop_shell_dock_order`，仅影响 Dock 顺序、不改 Windows 固定目录；仅主区前 8 个固定位可拖拽，溢出项保持相对顺序随完整顺序一并保存；未记录的固定项与未固定运行应用保持原顺序追加在后。弹层（悬停预览 / 跳转列表 / 右键菜单）在 Dock 窗口内部绝对定位，以锚点偏移居中并夹紧在舞台左右 8px 内；弹层开合时前端动态上报舞台宽高（最大高度 `geometry::DOCK_STAGE_MAX_HEIGHT`），Rust 临时扩大 Dock 窗口承载弹层且底边仍锚定胶囊；「更多固定应用」溢出菜单不扩高 Dock 窗口，固定在独立的 `desktop-shell-dockpop` 弹层窗口内渲染（见 7.2 与上方更新记录）。**右键菜单**：Dock 空白/非应用按钮区域右键弹出任务栏菜单（任务视图、显示桌面、任务栏设置、任务管理器、临时显示原生任务栏、恢复 Task Dock 等真实动作；应用磁贴与溢出项仍走各自跳转列表）。
- **右托盘岛**（`desktop-shell-tray`，靠右，不聚焦）：托盘面板入口（托盘面板含 Windows 托盘图标镜像）、输入法状态（前台键盘布局 中/英，点击打开独立输入法面板）、网络/音量（音量图标支持滚轮 ±5% 调节并合并写入 `desktop_shell_set_volume`）/电池（打开快速设置）、纵向紧凑的蓝牙设备电量芯片与磁盘/内存芯片、切回原生任务栏、时钟日期（未读通知红点）、显示桌面（`SendInput Win+D`）。**右键菜单**：Wi‑Fi / 音量 / 电池 / 蓝牙 / 系统资源 / 时钟 / 托盘 / 输入法 / 恢复原生 / 显示桌面等按钮各自弹出带当前状态的玻璃菜单（如 SSID、音量百分比、电量、蓝牙设备数、内存占用），可直接打开快速设置对应子页（Wi‑Fi、蓝牙、声音输出、电源电池）、音量混合器、相关 Windows 设置页、刷新占用、原生预览或恢复 Task Dock；舞台高度随菜单动态扩展且底边保持胶囊贴底；按钮提示统一走 `data-tip` 主题气泡（不再使用原生 `title`），气泡高度与右键菜单高度取最大值扩展舞台。
- **快速设置**：顶部媒体卡接入 Windows GSMTC 真实媒体会话——显示来源应用、标题、艺术家/专辑、专辑封面与进度，多系统媒体会话时可切换目标会话，支持播放/暂停、上一首、下一首以及进度条点击/拖动/键盘（←/→ ±5 秒、Home/End）跳转；没有活跃会话时隐藏卡片。Wi‑Fi / 蓝牙采用复合磁贴——左半区切真实 Radio 开关，右半区进入详情子页（Wi‑Fi 当前连接与可用网络列表 / 真实蓝牙设备电量，可返回、刷新或打开 Windows 设置）；**Wi‑Fi 详情**：进入时通过 WLAN API 扫描并列出附近网络（按已连接、已保存、信号排序），显示信号强度与安全类型；已保存或开放网络一键连接，WPA/WPA2‑Personal 新网络内联输入密码创建配置后连接，连接成功后回读刷新；WPA3 首次连接、企业 802.1X 与 WEP 明确提示使用 Windows 设置。进入子页时锁定主面板高度，列表区内部滚动，底部操作贴底。**声音输出子页**：音量滑杆右侧箭头进入，列出 Core Audio 活动播放设备并标记当前默认输出，点击设备切换默认输出，底部提供「声音设置 / 刷新」；空列表或系统不支持时如实提示。**电源与电池子页**：磁贴或底部电池状态进入，展示真实电池电量/充电/预计剩余时间与 `powercfg` 电源方案列表，点击方案切换活动方案，底部提供「电源与电池设置 / 刷新」；两子页视觉对齐原型 v14（卡片式设备/方案行、当前项勾选圆标、电量概览绿色图标与状态 chip）。**音量混合器**：音量滑杆下方提供可折叠「音量混合器 · 按应用」入口，展开后列出默认输出设备上正在占用音频的应用会话（按应用合并，排除系统声音与 Task Dock 自身），每条显示应用名与 0-100 滑杆，拖动松手即写入系统音量；无会话或不可用时如实提示并支持重试。另有亮度/音量滑杆、飞行模式与「电源与电池」入口及所有设置。
- **共享浮层**（`desktop-shell-menu`，可聚焦、失焦自动收起）：承载开始菜单、快速设置、日历通知、托盘面板、蓝牙设备、系统资源、天气面板与输入法面板；按面板锚点（开始菜单居中、天气左锚、其余右锚）动态定位。
- **输入法面板**（共享浮层 `ime`，独立 300px 面板）：展示目标应用当前输入法（语言徽标 + 本地化布局名）与系统已安装输入法列表，标明当前项；点击其他布局切换目标应用输入法（异步请求后乐观高亮并回读确认，每 2 秒刷新一次，切换在途时不覆盖乐观状态）；读取失败/无可用目标窗口时如实提示，底部提供「语言与区域设置」入口；不伪造候选词或演示中英文模式。
- **开始菜单**：620px 双栏拟态液态玻璃面板——搜索框（拼音首字母/英文/分类）、已固定 4 列网格（**来源为 Windows 任务栏固定应用**：经 Explorer 任务栏固定列表（`CLSID_TaskbandPin` → `IPinnedList3::EnumObjects`）读取原生任务栏真实固定项——含 `TaskBar\*.lnk`、`ImplicitAppShortcuts\<hash>\*.lnk` 与 UWP / MSIX 打包应用（AUMID），顺序即原生任务栏从左到右的顺序，数量与 Windows 固定项一致、不截断；COM 不可用时回退读取 `%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\*.lnk`；未匹配 Task Dock 应用库的固定项以 `winpin:` 合成项保留（快捷方式用文件名 / 相对路径 key，打包应用用 AUMID）并可直接搜索/启动，系统内置项显示中文名「文件资源管理器 / 任务管理器」，检索键含原文、紧凑英文名、首字母缩写与 `vscode` 等常见别名）、最近使用前 4、提示卡、搜索全宽结果（↑↓ / Enter / Esc）、底部账户区（Windows 用户名 + 打开 `ms-settings:yourinfo`）与电源菜单（锁定 / 睡眠 / 关机 / 重启，真实系统调用）。**全量应用索引**：`desktop_shell_installed_apps` 复用 `navigation::app_discovery`（开始菜单快捷方式 / 注册表 / UWP / 常用路径，进程内 5 分钟缓存）为「全部应用」视图与搜索补充未入库应用（排除 `advanced` 卸载/安装例程等项），按显示名排序、按 exe 路径/显示名与固定项及应用库目标去重；`installed:` 条目点击后由后端按当前索引复核 app_key 再启动（Win32 走 exe + 参数，UWP 走 `explorer.exe shell:AppsFolder\<AUMID>`），真实图标经 `nav_app_icon(app_key)` 提取。每次打开菜单都会重新读取 Windows 固定项与已安装索引，常驻 Dock 每 4 秒同步固定项（后端按 TaskBar / ImplicitAppShortcuts 目录签名与 `Taskband\Favorites` 值缓存，均未变化时不重复枚举解析）；Dock 固定磁贴取同一列表全部固定项（不截断，超出可视宽度横向滚动）；任务栏固定目录不可用时回退到应用库收藏（前 12）。**Task Dock 内容搜索**：输入关键词时除本地应用过滤外，防抖调用 `global_search` 搜索任务、剪贴板、收集箱、暂存架、笔记、工作现场、规划、知识、Agent 与生活记录 10 类内容（每类最多 3 条，排除 apps 与 components）；结果按「应用」与各内容分类分组展示，分组标题显示命中数，超出时标注「还有更多」；结果区固定最大高度内部滚动，应用与内容合并为统一 ↑↓ / Enter 列表，内容结果打开并聚焦主工作台对应条目，不支持的类型与打开失败在菜单内明确提示。**筛选与最近搜索**：内容命中非空时在结果区上方显示「全部 + 各命中分类」标签（横向滚动），选择分类后仅显示该分类内容行并隐藏应用分组，键盘选择重置到首行、焦点回到搜索框；切换关键词或重新打开菜单时回到「全部」。主页右栏展示持久化「最近搜索」标签（最多 8 条），点击复用关键词并聚焦搜索框、支持「清除」；仅在搜索状态下成功启动应用或打开内容结果时记录。**拖拽重排与右键菜单**：固定网格按住拖动超过 6px 进入重排（拖动项跟手浮起、邻位实时让位、松手回弹落位；Esc 或 pointercancel 取消；松手后 60ms 内抑制 click 防止误触启动），松手调用 `desktop_shell_set_start_pinned_order` 保存独立顺序（设置键 `desktop_shell_start_pinned_order`，去重、最多 64 项），`desktop_shell_apps` 返回 `pinned` 时应用该顺序，与 Dock 顺序互不影响；右键固定项弹出玻璃菜单，提供「打开文件位置」（`explorer /select` 定位 exe 或快捷方式）与「以管理员身份运行」（`ShellExecuteW runas`，由系统弹出 UAC），后端经 `desktop_shell_app_action` 按 `target_id` 从应用清单/任务栏固定目录解析路径并校验动作白名单；Windows 11 不提供受支持的固定/取消固定与卸载编程接口，菜单底部如实提示到 Windows 开始菜单管理。
- **接管与恢复**：隐藏主屏 `Shell_TrayWnd`；用隐藏 Win32 宿主窗口通过 `SPI_GETWORKAREA / SPI_SETWORKAREA` 把主屏工作区底部收缩 64 DIP 并每秒自愈（不用 AppBar：实测 `ABM_QUERYPOS` 始终避开原生任务栏）；四层恢复兜底（正常关闭/退出、`Ctrl+Win+T`、看护进程、crash marker 自愈）。
- **多显示器副任务栏**：检测非主屏显示器，仅当该副屏工作区底部存在 Explorer 预留条带时，为它生成标签为 `desktop-shell-secondary-<index>` 的整宽贴底窗口（高度严格等于条带高度，不修改副屏工作区）；用 `SetWindowRgn(空区域)` 隐去该副屏的 `Shell_SecondaryTrayWnd`（保留工作区预留），停用/临时预览原生任务栏/退出/看护恢复时清空区域恢复原生副屏任务栏。副屏任务栏提供开始/搜索/任务视图、固定与已运行应用、快速设置/托盘/日历/显示桌面入口，共享浮层按来源窗口 label 锚定到对应副屏。**提示气泡**：按钮提示统一走 `data-tip` + `useIslandTooltip`（`.ds2-stage` 撑满窗口、任务栏条带自身高度锁定贴底），气泡显示时前端经 `desktop_shell_set_secondary_stage(extraHeight)` 上报额外高度，Rust 按 `secondary::stage_rect`（底边不动、向上扩展且不越过该屏顶边、上限 160 CSS px）临时扩窗，隐藏后收回原生条带高度。

**不在当前范围**：主屏仍为唯一支持工作区占位与壁纸快照的屏幕；副屏无预留条带（无任务栏 / 自动隐藏 / 竖直任务栏）时不生成副任务栏。

## 2. 架构

```
src-tauri/src/desktop_shell/
├─ mod.rs        状态机（Mutex 串行）、启停事务、菜单开合、启动对账、退出清理
├─ geometry.rs   布局纯函数：DPI、Dock / 天气 / 托盘三岛、浮层锚点、通知横幅窗口矩形（含单测）
├─ windows.rs    主屏壳层窗口（三岛 / 共享浮层 / 原生返回 / 通知横幅 / Dock 弹层 dockpop）与动态副屏任务栏窗口的创建/定位/销毁（无 SetWindowRgn 裁剪）
├─ secondary.rs  多显示器副屏探测、预留条带几何、原生副屏任务栏空区域隐去/恢复（含单测）
├─ secondary_watch.rs 副屏热插拔 / Explorer 重启协调器（隐藏窗口事件 + 1 秒定时兜底、纯规划单测）
├─ search_history.rs 开始菜单搜索历史持久化（最多 8 条、空白折叠、大小写去重、限长，含纯函数单测）
├─ menu.rs       共享浮层面板状态机（PanelKind）、前台提升/轮询、失焦收起、尺寸上报
├─ native.rs     隐藏/恢复任务栏、读写主屏工作区、隐藏宿主窗口与 WndProc、区域截图
├─ backdrop.rs   三岛壁纸快照（天气/Dock/托盘）抓取、读取与清理
├─ hook.rs       WH_KEYBOARD_LL 线程 + WinKeyFilter（Win 单击 / Ctrl+Esc / Ctrl+Win+T）
├─ watchdog.rs   --taskbar-watchdog 看护子进程
├─ apps.rs       Windows 任务栏固定项 / navigation_targets → dock/pinned/recent/all + search_keys + running/is_foreground
├─ app_actions.rs 开始菜单固定项右键动作：按 target_id 解析路径、打开文件位置与管理员启动（含动作白名单单测）
├─ taskbar_pins.rs 经 IPinnedList3::EnumObjects 读取原生任务栏固定列表（.lnk / 隐式快捷方式 / UWP AUMID），解析目标 exe 与按 key 启动
├─ running.rs    Toolhelp 进程快照 + 前台窗口进程，exe 词干匹配
├─ metrics.rs    电池 / 内存 / 固定磁盘 / 蓝牙设备电量（SetupAPI 设备属性）/ Wi‑Fi SSID / 输入法布局
├─ ime.rs        已安装键盘布局枚举（含本地化名称解析）、前台窗口当前输入法与输入法切换（含纯函数单测）
├─ audio.rs      Core Audio 活动播放设备枚举、PKEY 友好名称、IPolicyConfig 默认输出切换（含纯函数单测）
├─ audio_mixer.rs Core Audio 应用音频会话枚举、按应用分组与逐应用音量调整（含纯函数单测）
├─ notification_tracker.rs 通知增量基线、key 去重、清理与待展示队列（含纯函数单测）
├─ notification_monitor.rs 通知轮询线程、横幅窗口显示/隐藏、统一未读广播与点击激活
├─ power.rs      powercfg 电源方案枚举与切换（UTF-8 输出解析、GUID 校验、纯函数单测）
├─ controls.rs   电源与系统动作、设置页 URI、WinMM 音量、Dxva2 亮度（不支持时返回 null）
├─ media.rs      Windows GSMTC 媒体会话状态、专辑封面与播放控制（无会话返回 available=false）
├─ tray_items.rs / tray_items/explorer.rs / explorer/win.rs  托盘面板系统项镜像（UIAutomation 读取 Windows 11 托盘按钮与隐藏溢出区）
├─ agenda.rs     当月到期任务（tasks.due_at）+ 未读通知（notification_history）
├─ weather.rs    Open-Meteo 天气（IP 粗定位，失败回退杭州，缓存 15 分钟）
├─ wifi.rs       Windows WLAN API 可用 Wi‑Fi 网络枚举与连接（配置 XML / 错误码映射 / 纯函数单测）
├─ pinyin_keys.rs 拼音首字母与全拼
src-tauri/src/commands/desktop_shell.rs   IPC 命令 + 窗口白名单
src/desktop-shell/                        WeatherIsland / Dock / DockOverflow / DockHoverPreview / DockContextMenu / ShellContextMenu / shellContextModel / shellContextActions / quickPanelIntent / TrayIsland / SecondaryTaskbar / NotificationBannerApp / FlyoutApp / StartMenuApp / StartMenuContextMenu / useStartMenuPinDrag / StartMenuHistory / useStartMenuHistory / StartMenuSearchResults / useStartMenuSearch / useStartMenuLaunchers / startMenuSearchModel / panels/* / hooks / 图标 / 样式
src/services/searchOpenPlan.ts            搜索结果打开计划（桌面舱与开始菜单共用：应用启动 / 工作台定位）
desktop-shell-{weather,dock,tray,menu,secondary,banner}.html  主屏/副屏入口与通知横幅极轻入口（Vite 多页）
src/components/settings/DesktopShellSection.tsx  设置页区块
src/lib/bridge/desktopShell.ts            前端 IPC 封装与类型
```

### 启停事务

`enable_inner`：检查平台与主屏 → 销毁残留 → 创建全部隐藏壳层窗口（含通知横幅）→ 多显示器准备（隐去副屏原生任务栏并创建副屏任务栏窗口，单屏为空）→ 读取并记录原始主屏工作区 → 写 crash marker（含原始工作区）→ 隐藏主屏任务栏（记录原可见性）→ 启动隐藏宿主并把工作区底部收缩 64 DIP → 抓取三岛背后的壁纸快照（天气/Dock/托盘）→ 拉起看护子进程 → 可选安装键盘钩子（失败只降级 `hook_active=false`）→ 给三岛上报初始矩形并显示主屏三岛与副屏任务栏 → 启动副屏协调线程（失败只告警不阻塞启用）→ 启动通知监控线程。

`disable_inner`：先停止副屏协调线程与通知监控线程 → 停钩子 → 停宿主 → 显示任务栏 → 还原原始工作区 → 杀看护进程 → 删除 marker → 清理快照 → 在 `OP_LOCK` 内销毁全部壳层窗口（含副屏任务栏与通知横幅）并清空原生副屏任务栏隐去区域 → 广播浮层/菜单收起。临时预览原生任务栏时协调器暂停（`enter_preview` 置位预览标志、隐藏副屏任务栏并恢复原生副屏任务栏，同时清空并隐藏通知横幅）；退出预览（`exit_preview`）恢复副屏任务栏并立即补一次协调，覆盖预览期间发生的 Explorer 重启或显示器变化；预览期间新增通知记为已见，退出后不补弹。

### 命令与事件（v2）

| 命令 | 入参 | 允许窗口 |
|---|---|---|
| `desktop_shell_status` | — | 设置窗口 + 四个壳层窗口 |
| `desktop_shell_set_enabled` | `enabled` | `workspace`、`main` |
| `desktop_shell_restore_native` | — | 设置窗口 + 三岛 |
| `desktop_shell_apps` / `desktop_shell_launch` | `targetId` | 四个壳层窗口 |
| `desktop_shell_set_dock_order` | `order: string[]`（仅固定项 id，去重、最多 64 项） | `desktop-shell-dock`（写设置键 `desktop_shell_dock_order`） |
| `desktop_shell_set_start_pinned_order` | `order: string[]`（开始菜单固定项 id，去重、最多 64 项） | `desktop-shell-menu`（写设置键 `desktop_shell_start_pinned_order`，与 Dock 顺序独立） |
| `desktop_shell_app_action` | `targetId: string`, `action: "open_location" \| "run_as_admin"` | 四个壳层窗口（异步 `spawn_blocking`，后端按 `target_id` 解析路径，拒绝任意命令） |
| `desktop_shell_close_app_windows` | `targetId`, `hwnd?: number \| null`（`null` 关闭全部窗口） | `desktop-shell-dock`（关闭后广播 `desktop-shell://apps-changed`） |
| `desktop_shell_ime_state` / `desktop_shell_set_ime_layout` | — / `hkl: string`（必须来自 `ime_state` 列表） | 四个壳层窗口（输入法独立面板读取布局与切换前台窗口输入法） |
| `desktop_shell_audio_state` / `desktop_shell_set_audio_output` | — / `id: string`（必须来自 `audio_state` 列表） | 四个壳层窗口（快速设置声音输出子页枚举/切换默认播放设备） |
| `desktop_shell_power_state` / `desktop_shell_set_power_plan` | — / `id: string`（GUID，必须来自 `power_state` 列表） | 四个壳层窗口（快速设置电源与电池子页枚举/切换电源方案） |
| `desktop_shell_open_menu` / `desktop_shell_close_menu` | `focusSearch?` | 三岛（close 全部壳层窗口） |
| `desktop_shell_toggle_panel` | `panel`: menu/quick/cal/tray/bt/sysmon/weather/ime | 三岛 |
| `desktop_shell_open_panel` | `panel`: quick 等浮层面板种类 | 三岛（异步打开共享浮层并记录来源窗口锚点，供右键菜单直达快速设置子页） |
| `desktop_shell_set_dock_metrics` / `desktop_shell_set_island_metrics` | `width,height`（CSS px） | 对应三岛窗口 |
| `desktop_shell_set_dock_pop_interactive` | `interactive: boolean`（打开弹层=放行鼠标事件并保持自动隐藏展开，关闭=鼠标穿透） | `desktop-shell-dockpop` |
| `desktop_shell_set_menu_height` / `desktop_shell_set_flyout_metrics` | `height` / `width,height` | 浮层窗口 |
| `desktop_shell_backdrop` | `kind`: dock/weather/tray（必须与调用窗口一致） | 三岛 |
| `desktop_shell_metrics` | — | 四个壳层窗口（异步 `spawn_blocking`） |
| `desktop_shell_set_volume` / `desktop_shell_set_brightness` | `percent` | 四个壳层窗口 |
| `desktop_shell_wifi_networks` / `desktop_shell_wifi_connect` | `scan?` / `ssid, password?` | `desktop-shell-menu`（异步 `spawn_blocking`，原生 WLAN 网络列表与连接） |
| `desktop_shell_media` | `sessionId?` | 四个壳层窗口（异步 `spawn_blocking`，GSMTC 会话状态、封面 data URL 与会话列表） |
| `desktop_shell_media_action` | `action`: play/pause/toggle/next/previous/seek；seek 需 `positionMs`；`sessionId?` | 四个壳层窗口（异步 `spawn_blocking`，按目标会话执行并回读状态） |
| `desktop_shell_tray_items` | — | 四个壳层窗口（异步 `spawn_blocking`，固定系统项 + Task Dock + Windows 托盘镜像） |
| `desktop_shell_tray_action` | `id` | 四个壳层窗口（`explorer_tray:*` 走 UIA 点击 Windows 托盘按钮，其余执行系统/自身动作） |
| `desktop_shell_system_action` | `lock/sleep/shutdown/restart/task_view/show_desktop/open_*_settings/open_taskbar_settings/open_datetime_settings/open_notification_settings/open_task_manager/open_all_settings` | 四个壳层窗口 |
| `desktop_shell_weather` | `refresh?` | 四个壳层窗口 |
| `desktop_shell_agenda` / `desktop_shell_clear_notifications` | `month?` / — | 四个壳层窗口 |
| `desktop_shell_search_history` / `desktop_shell_record_search` / `desktop_shell_clear_search_history` | — / `keyword: string` / — | `desktop-shell-menu`（读写设置键 `desktop_shell_search_history`，最多 8 条） |
| `desktop_shell_audio_sessions` / `desktop_shell_set_audio_session_volume` | — / `sessionId: string`, `percent: 0-100` | 四个壳层窗口（快速设置音量混合器枚举默认输出上的应用会话与调节逐应用音量） |
| `desktop_shell_notification_banners` / `desktop_shell_dismiss_notification_banner` / `desktop_shell_open_notification_banner` | — / `key: string` / `key: string` | `desktop-shell-banner`（读取队列、忽略或关闭并返回新队列、打开日历通知面板并广播待定位 key） |
| `desktop_shell_take_notification_focus` | — | 五个壳层窗口（通知中心挂载时一次性消费待定位 key） |

事件：`desktop-shell://panel` `{ panel, open, reason, focusSearch? }`（v2 主事件）；`desktop-shell://menu-visibility`（兼容首版）；`desktop-shell://apps-changed`；`desktop-shell://notification-banner` `{ items }`（权威横幅队列快照）；`desktop-shell://notification-focus` `{ key }`（点击横幅后定位通知）；`desktop-shell://notifications-changed` `{ unread }`（统一未读数变化）；设置变更沿用 `settings-changed`。

动态 label `desktop-shell-secondary-<index>` 的副屏任务栏窗口可调用全部壳层/岛屿通用命令（`status / apps / launch / open_menu / toggle_panel / system_action` 等），不可调用设置页专属命令；`open_menu / toggle_panel` 按来源窗口 label 把共享浮层锚定到对应副屏，`desktop_shell_backdrop` 对副屏返回 `None`（副屏任务栏使用 CSS 玻璃渐变）。

**浮层焦点与收起**：`open_panel` 先 `apply_flyout_frame` 定位当前面板尺寸/锚点再 `show`，用 `AttachThreadInput + BringWindowToTop + SetForegroundWindow + SetFocus` 强制置前；前台轮询每 120ms，260ms 宽限，观察到浮层成为前台后失焦即收起，1.2s 从未获得前台同样收起；`Focused(false)` 与 WebView `blur` 兜底；Esc 优先收起电源菜单再收起面板。

**壁纸快照**：`backdrop.rs` 在启用时抓取三块区域 PNG（天气 158×56 左对齐、Dock 800×56 居中、托盘 620×56 右对齐）；抓取前用 `DwmFlush` 等约 360ms 让刚隐藏原生任务栏后的壁纸重绘完成，避免把旧任务栏残留像素抓进快照（会让胶囊整体发灰、顶部发白）。若抓取时前台窗口仍遮住桌面、结果出现大块纯黑/纯白，后端判定快照无效并删除旧文件，前端 `useShellBackdrop` 同样会校验并回退到渐变玻璃层（不把灰底快照铺进胶囊）。三岛 Tauri 窗口比胶囊可视矩形大一圈透明投影安全边距（顶/外 24 DIP、底 8 DIP、贴屏边 12 DIP，见 `geometry::ISLAND_SHADOW_*` 与 `.ds-*-window` padding），外阴影和背景模糊不会被窗口矩形裁成方形底板。胶囊内用「模糊快照 + 顶部镜面高光 / 斜向流光 / 右下环境折射 + 缓慢扫过的液态流光层（`.ds-liquid-sheen`）+ 噪点 + 折光描边」叠层呈现液态玻璃（对齐原型 `.liquid-sheen` 与 `--glass-streak` 分层）；WebView2 透明窗口下 `backdrop-filter` 不能采样桌面壁纸，浮层使用近不透明主题渐变 + 镜面描边/高光带。

### 设置与持久化

- 胶囊快捷入口（2026-12-19）：分类胶囊新增「桌面」面板（`src/components/capsule/DesktopLite.tsx` + `DesktopLite.useDesktop.ts`），直接提供任务栏（桌面壳层）与桌面层（桌面上的胶囊）的状态回读、启用前面板内确认、Win 键唤起开关、恢复原生任务栏与桌面层隐身/显示；底栏「窗口与快捷键」打开工作台完整设置页。入口元数据在 `src/lib/desktopNavEntry.ts`（默认上轨，原轨道槽位满 7 个后文件工作区/手机互传收进「更多」）。

- `desktop_shell_enabled`（默认 `false`）：期望状态，下次启动自动恢复；运行时只走 `desktop_shell_set_enabled` 单一入口。
- `desktop_shell_win_key`（默认 `true`）：是否安装 Win 键钩子；`update_settings` 直接调用 `desktop_shell::apply_win_key_setting`。
- 会话标记 `<data_dir>/desktop-shell.session`、快照 `desktop-shell-backdrop*.png`（临时文件，不进备份）。

## 3. 数据与真实系统边界

- **蓝牙设备电量**：SetupAPI 枚举 Bluetooth 类在场设备，读设备属性 `{104EA319-6EE2-4701-BD47-8DDBF425BBE5}` pid 2；仅设备上报时显示数值，否则提示不支持。
- **磁盘 / 内存**：`GlobalMemoryStatusEx` + `GetLogicalDriveStringsW/GetDriveTypeW/GetDiskFreeSpaceExW`。
- **电池 / 网络**：`GetSystemPowerStatus`、WLAN API 当前连接 SSID（失败降级已连接/未连接）。
- **音量 / 亮度**：WinMM 默认输出、Dxva2 主显示器亮度（动态加载，失败返回 null 禁用滑杆）。
- **日历 / 通知**：`tasks.due_at` 当月任务与 `notification_history` 未读通知；「全部清除」仅标记已读，不删除历史。
- **通知中心与横幅**：`notification_monitor` 在壳层启用期间每 1.5 秒读取 Windows 系统通知（仅 `PermissionState::Allowed` 时，经既有 `notifications::list_system` 镜像）与 `notification_history` 未读（最多取 20 条用于增量比较），首次观察各来源只建基线，不把历史通知补弹为横幅；此后仅新增 key 入队（`sys-<id>` / `td-<id>`，同一来源最多 6 条，按 `created_at`、key 排序，超出淘汰最旧）。Task Dock `kind="focus"` 的来源标签为「专注」，其他为「Task Dock」，系统通知空应用名回退「系统通知」。托盘与通知中心未读数 = `notification_history` 未读数 + 最近一次成功读取的系统通知数；`desktop_shell_notification_center` 与系统通知清除命令会刷新缓存并广播统一未读数。横幅窗口固定主屏右下（卡片底边高于 64 DIP 工作区预留条带），忽略 / 关闭 / 自动收起仅移除队列项，不修改通知已读状态；「查看」通过 `open_panel_from(Cal, "notification-banner")` 打开共享浮层的日历通知面板，面板订阅定位事件或挂载时消费 `take_focus` 并滚动高亮 1.4 秒。专注卡直接调用既有 `focus_*` 命令并订阅 `focus-changed` / `focus-completed` / `focus-sedentary`，面板关闭后后端会话继续，完成时写入的 `notification_history` 经增量跟踪触发横幅。
- **天气**：Open-Meteo + ipapi.co 定位（超时 4s，缓存 15 分钟，离线回退占位）。
- **快速设置详情**：Wi‑Fi 子页通过 Windows 原生 WLAN API 枚举可用网络与当前连接（`wlanSignalQuality`、`dot11DefaultAuthAlgorithm`、`HAS_PROFILE`/`CONNECTED` 标志），按 SSID 去重排序；已保存/开放网络直接 `WlanConnect`，WPA/WPA2‑Personal 新网络用 `WlanSetProfile` 创建配置（per-user 失败回退默认）后连接并轮询当前连接至多 10 秒；WPA3 首次连接、企业 802.1X 与 WEP 返回明确降级文案，不伪造连接结果。蓝牙子页复用 SetupAPI 电量设备列表，不伪造扫描/配对结果。声音输出子页只列活动渲染端点，切换默认设备使用 raw COM `IPolicyConfig::SetDefaultEndpoint`（vtable 槽位 13，失败返回 HRESULT，不伪造切换成功）；设备无友好名称时回退「输出设备 N」。电源子页解析 `powercfg /list` 的 GUID、括号内本地化方案名与 `*` 活动标记，切换前校验 GUID 必须存在于当前方案列表；节电模式与电池百分比阈值仍由 Windows 设置管理。
- **媒体会话（GSMTC）**：`GlobalSystemMediaTransportControlsSessionManager` 枚举系统媒体会话并按来源 AUMID 去重，优先当前会话、其次正在播放、再回退首个可用会话；指定 `sessionId` 时切到目标会话。标题、艺术家、专辑、播放状态、可用控制与时间轴全部来自系统回读；专辑封面从 `MediaProperties.Thumbnail()` 读取（限 2MB，按魔数识别 PNG/JPEG/GIF/WEBP 并编码为 data URL，按来源/标题/艺术家/专辑缓存单条避免 1 秒轮询重复读图）。没有活跃会话或非 Windows 时返回 `available=false`，前端隐藏媒体卡；不伪造曲目与进度。进度条拖动期间仅本地预览，松手提交一次 `seek`；操作失败时回滚并显示错误。
- **音量混合器（Core Audio 会话）**：默认输出设备通过 `IMMDeviceEnumerator::GetDefaultAudioEndpoint(eRender, eConsole)` 获取，`Activate(IAudioSessionManager2)` 后枚举 `GetSessionEnumerator`；跳过已过期会话、PID 0（系统声音）与 Task Dock 自身；会话分组 GUID 经 `GetSimpleAudioVolume` 取得 `ISimpleAudioVolume`，读取 `GetMasterVolume` / `GetMute`，静音会话按有效音量 0 统计；同一 exe 词干（`running::exe_stem`）的多个会话合并为一个应用条目，显示音量取有效音量算术平均，调整时遍历该应用当前全部会话调用 `SetMasterVolume`，静音且目标音量大于 0 时调用 `SetMute(false)`；应用名常见进程映射为中文/产品名（Chrome、Edge、微信、网易云音乐等），未命中时回退 exe 词干首字母大写，进程路径不可读时显示「未知应用」并回退 `pid:` 标识；无会话返回 `available=true` 空列表，默认设备缺失或读取失败返回 `available=false` 与原因，不伪造示例会话。
- **Windows 托盘镜像（UIAutomation）**：`tray_items/explorer/win.rs` 用 `CUIAutomation` 读取 `Shell_TrayWnd` 常显通知按钮（`NotifyItemIcon`），并临时打开 `TopLevelWindowForOverflowXamlIsland` 隐藏图标溢出区枚举其余按钮；枚举时把溢出窗口移到屏外后立即关闭，点击时恢复原位调用 `Invoke`。桌面壳层接管时原生任务栏处于隐藏状态（隐藏窗口 UIA 子树为空），读取期间临时给 `Shell_TrayWnd` 设空窗口区域并不激活显示，结束后按原可见性隐藏并清空区域（不绘制任务栏像素）；与宿主每秒隐藏任务栏存在极小竞争时最多重试 3 次。只镜像名称（取首行）与点击，不读取第三方像素图标，失败/非 Windows 仅返回空列表，不影响固定系统项。真实桌面探针（原生任务栏可见/隐藏两种状态）均读取到 11 个隐藏溢出区托盘项；常显第三方图标会以 `explorer_tray:v:*` 一并列出。

## 4. 测试与检查

- Rust：`npm run cargo -- check --lib`（构建槽位可用时）；定向 `npm run cargo -- test desktop_shell`（若测试 exe 环境允许）。
- 前端定向：`npx vitest run src/desktop-shell/shellModel.test.ts src/desktop-shell/shellDataModel.test.ts src/desktop-shell/shell-windows.test.tsx src/desktop-shell/panels.test.tsx src/components/settings/DesktopShellSection.test.tsx`。
- 媒体模块：Rust `npm run cargo -- test --lib desktop_shell::media`（5 项纯函数单测通过；真机轨迹/封面读取需在 Windows 实机探针核对）；前端 `panels.test.tsx` 覆盖暂停/切歌/键盘与指针跳转、专辑封面渲染、会话切换与动作携带目标会话 id，浏览器 mock IPC 预览见 `.tmp/preview-shell-v2.mjs`。
- 托盘镜像：Rust `npm run cargo -- test --lib desktop_shell::tray_items`（纯函数单测；真实桌面探针用 `-- --ignored` 手动执行，读取 Windows 11 托盘 UIA 树并在结束时恢复任务栏原状态）；前端 `panels.test.tsx` 覆盖 Windows 托盘分组与点击传 `explorer_tray:*` id。
- 运行中应用/窗口切换：Rust `npm run cargo -- test --lib desktop_shell::running_apps` 覆盖窗口分组过滤、固定项去重、多窗口 Z 序循环（`cycle_target_hwnd`）与固定项 exe 解析；真机点击行为需在桌面壳层启用后按验收清单复核。
- 多显示器副任务栏：Rust `npm run cargo -- test --lib desktop_shell::secondary` 覆盖 label 解析、副屏筛选/稳定编号、底部条带几何与副任务栏窗口归属；`desktop_shell::secondary_watch` 纯规划单测覆盖拓扑不变、Explorer 重启句柄刷新、句柄消失、新增/移除/移动/条带高度/缩放变化与窗口缺失触发重建；前端 `secondary-taskbar.test.tsx` 覆盖应用清单、开始/搜索、应用启动、面板切换与系统动作。当前单屏环境无法验证真实副屏显示、副屏工作区预留、原生副屏任务栏隐去/恢复、热插拔/Explorer 重启自动恢复与跨屏浮层锚定，相关真机验收未执行。
- Wi‑Fi 网络列表与连接：Rust `desktop_shell::wifi` 纯函数单测覆盖安全类型文案、开放/WPA2/WPA 配置判定、PSK 密码规则、XML 转义、去重排序；Windows 实机 `-- --ignored` 探针通过真实 WLAN API 枚举本机网络并验证已连接 SSID 幂等连接。前端 `wifi-subview.test.tsx` 覆盖列表加载/已保存/已连接状态、开放与已保存网络连接、密码表单校验与错误提示。
- 开始菜单全局搜索：前端 `start-menu-search.test.tsx` 覆盖固定分类集与每类 3 条、分组渲染与「还有更多」、应用与内容合并键盘导航和跨窗打开计划、内容失败重试不阻塞应用、加载/过期响应丢弃与关闭清空、不支持分类提示；`src/services/searchOpenPlan.test.ts` 覆盖共享定位映射与规划/Agent 上下文，`cabinModel.test.ts` 回归桌面舱复用；`shell-windows.test.tsx` 回归原应用搜索；Rust `desktop_layer::commands` 单测覆盖仅 `desktop_layer_open_in_workbench` 白名单开始菜单窗口。真机开始菜单输入内容并跳转工作台的交互按验收清单第 9 项复核。
- 开始菜单搜索筛选与历史：Rust `desktop_shell::search_history` 纯函数单测覆盖空白折叠与限长、重复置顶与 8 条上限、空关键词保持及损坏值容错；前端 `start-menu-search-history.test.ts` 覆盖筛选分组/回退/行构建与历史合并，`start-menu-filters-history.test.tsx` 覆盖历史复用与清除、分类筛选后焦点回到搜索框并用 Enter 打开、`全部`/换关键词重置筛选、仅成功打开结果后记录；真机交互按验收清单第 11 项复核。
- 音量混合器：Rust `desktop_shell::audio_mixer` 纯函数单测覆盖按 exe 合并多会话与静音有效音量、过滤 PID 0、常见应用名映射与回退、非法会话标识/越界音量前置校验；前端 `volume-mixer.test.tsx` 覆盖折叠按需加载、按应用滑杆提交与回读、无会话空态、加载失败重试与提交失败回退；真机会话枚举与音量调节按验收清单第 12 项复核。
- 通知中心与通知横幅：Rust `desktop_shell::notification_tracker` 单测覆盖首次基线不补弹、Task Dock 专注标签与 key、权限延迟可用、排序去重、清理 reconcile、6 条上限、预览抑制且退出不补弹、remove/clear；`desktop_shell::geometry` 单测覆盖横幅窗口各 DPI 位置/尺寸与窄屏夹紧；前端 `notification-banner.test.tsx` 覆盖队列首条、6.2 秒自动收起切下一条、悬停暂停与剩余时间、查看刷新队列、忽略/关闭、失败重试与队列事件；`panels.test.tsx` 覆盖专注卡开始/暂停/继续/结束/跳过休息命令流与通知定位高亮；`useShellMetrics.test.tsx` 覆盖托盘未读事件实时更新；真机系统通知 / 专注完成横幅、位置与主题按验收清单第 13 项复核。
- 开始菜单固定项拖拽与右键菜单：Rust `desktop_shell::apps::apply_pinned_order` 纯函数单测覆盖按顺序重排、缺失项保序追加与未知/重复 id；`desktop_shell::app_actions::parse_action` 覆盖动作白名单；前端 `shellModel.test.ts` 覆盖 `applyPinnedOrder` 与 `reorderPinnedIds`，`start-menu-pin-interactions.test.tsx` 覆盖右键菜单动作调用与 Esc 关闭、拖拽落位保存新顺序并抑制误触启动、Esc 取消拖拽保持原顺序；真机交互按验收清单第 14 项复核。
- Dock 溢出菜单：前端 `dockModel.test.ts` 覆盖 8 固定位/溢出项与未固定运行中应用拆分；`shell-windows.test.tsx`（联合渲染 `Dock` 与 `DockPop` 并用内存事件总线模拟 `dockpop-spec/hover/dismiss`）覆盖超过 8 项收进独立弹层溢出菜单、数量角标、点击启动与 Esc 关闭、溢出项右键跳转列表、溢出存在时拖拽仍提交包含溢出项的完整固定顺序；Rust `desktop_shell::geometry::dock_pop_window_rect` 单测覆盖多 DPI 下弹层窗宽度/中心与贴胶囊顶边不遮挡；真机溢出定位/列表滚动/跳转列表与点击「更多」时任务栏零跳动按验收清单第 15 项复核。
- 任务栏与托盘右键菜单：`shellContextModel.test.ts` 覆盖各区域动态标题、真实系统动作与快速设置意图校验/消费清理；`shell-windows.test.tsx` 覆盖任务栏空白右键菜单执行系统设置/任务管理器与 Esc 关闭、托盘 Wi‑Fi 右键直达 Wi‑Fi 子页并写入意图、音量右键直达音量混合器、时钟设置动作、刷新指标与原生任务栏预览；`panels.test.tsx` 覆盖快速设置挂载消费意图直接进入 Wi‑Fi 子页；Rust `desktop_shell::controls` 单测补充新增系统动作与设置 URI 映射；真机菜单上翻/边界、托盘窗口向上扩展与快速设置子页直达按验收清单第 16 项复核。
- 类型与守卫：`npm run typecheck`、`npm run size:guard`（报告模式，历史文件基线不阻断）、`npm run docs:check`。

## 5. 原生验收清单（Windows 11 真机）

1. 启用：`Shell_TrayWnd` 不可见；工作区底部扣除 64 DIP；天气/Dock/托盘三岛定位正确，点击穿透透明区域；浮层可聚焦输入并失焦自动收起。
2. 真实数据：托盘显示真实电池/蓝牙设备电量/磁盘/内存/网络 SSID；输入法状态随前台窗口变化；系统资源面板 2 秒刷新；日历圆点与日程来自真实任务；通知来自 Task Dock 未读并支持全部清除。
3. 操作：开始菜单启动应用、搜索/键盘导航、任务视图、显示桌面；音量/亮度滑杆实际生效（不支持的显示器禁用并提示）；电源菜单四项系统动作；切回原生恢复工作区与设置。
4. 天气：在线时显示真实温度与逐小时；断网/超时显示占位并可刷新恢复。
5. 恢复：设置页恢复、`Ctrl+Win+T`、关闭开关、正常退出、强杀看护、Explorer 重启（`TaskbarCreated`）、crash marker 自愈。
6. 主题/DPI：深/浅主题 + 125% DPI 截图核对；多显示器和 200% 如环境不具备如实记录未执行。
7. 多屏自动恢复（当前单屏环境未执行）：启用壳层后插拔副屏、切换副屏分辨率/DPI/排列，副任务栏自动按新条带重建；重启 Explorer 后副屏原生任务栏重新被隐去且副任务栏置顶可用；原生预览期间发生上述变化，退出预览后自动补齐；关闭壳层后无协调线程残留。
8. Wi‑Fi 网络列表与连接：打开快速设置 Wi‑Fi 子页能扫描并列出附近网络（信号/安全/已保存/已连接）；点击已保存或开放网络成功连接并刷新当前网络；WPA2‑Personal 新网络输入正确密码连接成功、错误密码超时提示；WPA3 首次连接/企业/WEP 显示明确降级提示；断开或关闭 Wi‑Fi 后列表按预期清空/提示。
9. 开始菜单全局搜索：输入任务/笔记/剪贴板等关键词，本地应用结果立即显示、内容结果按分类分组且每类最多 3 条；↑↓ 可在应用与内容行间连续循环、Enter/点击应用可启动、Enter/点击内容可打开并聚焦主工作台并定位到对应条目；关闭菜单后不出现旧响应回填；错误/超时仅影响内容区且可重试；深/浅主题和 125% DPI 下结果区内部滚动正常、不遮挡底部账户区。
10. 快速设置声音输出与电源电池：打开声音输出子页列出真实活动播放设备并标出默认输出，点击其他设备后系统默认输出切换且列表刷新；打开电源与电池子页显示真实电池状态与 `powercfg` 电源方案，点击方案后活动方案切换；无设备/无电池/命令失败时如实提示，深浅主题与锁定高度下内部滚动正常。
11. 开始菜单搜索筛选与最近搜索：多分类命中时点击「全部 / 任务 / 笔记…」切换，筛选后应用分组隐藏、仅显示所选分类内容，焦点回到搜索框后 ↑↓ / Enter 仍可打开首行；切换关键词或关闭菜单后筛选回到「全部」；成功打开结果后主页右栏出现最近搜索且最新在前，点击可复用关键词，清除或重启菜单后不再出现（持久化到设置键 `desktop_shell_search_history`）；失败/不支持的结果不写入历史。
12. 音量混合器：打开快速设置并展开「音量混合器」，列出默认输出设备上当前占用音频的应用（按应用合并，系统声音与 Task Dock 自身不出现）；拖动某应用滑杆松手后该应用实际音量变化、数值回读一致且其他应用不受影响；静音应用调高音量后恢复出声；无应用发声时显示空态，读取失败时提示并可重试，深浅主题、125% DPI 与多会话列表内部滚动正常。
13. 通知中心与通知横幅：启用壳层后触发真实 Windows 系统通知与 Task Dock 通知（含专注完成）→ 主屏右下按队列依次出现横幅，进度条与 6.2 秒自动收起正常、悬停/聚焦暂停并切下一条；点击「查看」打开日历通知面板并滚动高亮对应通知约 1.4 秒；忽略 / 关闭仅移除横幅，通知中心仍保留该条未读；通知中心「全部清除」后对应横幅消失且托盘铃铛红点与未读数实时归零；进入原生任务栏预览或关闭壳层时横幅立即隐藏，预览期间新增通知退出后不补弹；未打包/未授权时只弹 Task Dock 通知；深浅主题与 125% DPI 下位置、卡片尺寸与文字截断正常。
14. 开始菜单固定项拖拽与右键菜单：拖动已固定磁贴跨过阈值后跟手浮起、邻位实时让位、落位后回弹且不误触启动应用；关闭并重新打开开始菜单后顺序保持，Dock 顺序不受影响；拖拽中按 Esc 恢复原顺序；右键固定项在鼠标附近弹出玻璃菜单（靠近底部时自动上翻），点击「打开文件位置」在资源管理器中定位应用，点击「以管理员身份运行」出现 UAC 并启动，取消 UAC 或应用已移除时菜单显示错误提示；深浅主题与 125% DPI 下菜单、拖拽层不遮挡底部账户区。
15. Dock 固定项溢出菜单：Windows 固定项超过 8 个时主区只显示前 8 个，分隔线后出现「更多固定应用」按钮与数量角标；点击展开玻璃浮层，3 列网格显示其余固定项图标/名称/运行点，多到超出时列表内部滚动；点击溢出项启动或切换应用并收起浮层；右键溢出项弹出与主区一致的跳转列表，可切换/关闭窗口；Esc、再次点击按钮或移开指针收起浮层；主区拖拽重排后关闭再打开 Dock，完整固定顺序（含溢出项相对顺序）保持；深浅主题与 125% DPI 下浮层不越界、不遮挡底部任务栏。
16. 任务栏与托盘右键菜单：Dock 空白处右键弹出任务栏菜单并执行任务视图、显示桌面、任务栏设置、任务管理器、原生预览/恢复 Task Dock；托盘 Wi‑Fi / 音量 / 电池 / 蓝牙 / 系统资源 / 时钟 / 托盘 / 输入法 / 恢复原生等位置右键弹出对应菜单且标题显示当前 SSID/音量/电量/设备数/内存；「选择 Wi‑Fi 网络」「打开音量混合器」「蓝牙设备列表」「选择电源方案」打开快速设置并直达对应子页，日期时间/通知/任务栏设置与任务管理器实际打开系统页面或进程；右键菜单在托盘窗口向上扩展、不越屏且胶囊仍贴底，Esc、点击外部或移开指针收起；深浅主题与 125% DPI 下文字与边界正常。
17. 任务栏外观设置：设置页「外观」拖动透明度（越高越通透）/ 模糊 / 圆角滑杆时三岛与菜单 / 面板 / 横幅 / 开始菜单右键菜单实时变化，松手后重开设置页与重启壳层仍保持；指针在三岛上移动时镜面高光跟随（离开以 240ms 缓动回到默认位置，不瞬移闪动）；Dock 应用磁贴 / 任务视图 / 更多 / 搜索、托盘按钮与预览卡 / 跳转列表 / 溢出菜单 / 天气 AQI / 副屏任务栏悬停显示自绘深色气泡提示（`data-tip`，壳层已无原生 `title` 提示，不再出现系统原生 tooltip；运行中应用的悬停预览先于气泡出现）；开始菜单、各面板、任务视图与通知横幅的截断文本 / 图标按钮同样显示主题气泡（`FloatingTooltip`，视口内自动上下翻转并夹紧）；关闭 Dock 波浪开关后 Dock 图标悬停不再放大，调整强度后最大放大随之变化；「恢复默认」恢复默认值并广播到所有壳层窗口；保存失败时回滚并提示。副任务栏不随透明度 / 模糊变化。
18. 独立搜索面板：点击 Dock 与副任务栏搜索按钮弹出居中搜索面板（不再打开开始菜单），输入自动聚焦；空态显示最近搜索 / 推荐应用 / 最近文件 / 快捷操作，快捷操作直达对应快速设置子页或系统页面；输入关键词应用、桌面文件、内容、操作分组出现且范围标签可筛选，↑↓ / Enter / Esc 正常，右侧预览随高亮切换（≤640px 隐藏）；仅成功打开应用或文件 / 内容后写入最近搜索，快捷操作不记历史；点击外部或 Esc 收起。
19. 任务栏自动隐藏：设置页或 Dock 空白右键菜单开启后，光标离开三岛约 650ms 三岛隐藏；光标进入屏幕底部热区或岛屿位置立即呼出且不抢当前窗口焦点；打开开始菜单 / 快速设置 / 溢出菜单 / 跳转列表 / 右键菜单期间保持显示；关闭开关、停用壳层、进入原生任务栏预览或退出应用时三岛立即恢复显示；副屏任务栏不参与。
20. 任务视图：点击 Dock 任务视图按钮（或副任务栏）打开全屏玻璃任务视图，列出真实顶层窗口缩略图与标题，空态 / 加载 / 失败重试正常；点击卡片或 Enter 切到对应窗口（含最小化恢复）并收起；悬停关闭按钮关闭窗口后列表刷新；Esc / 点空白收起；缩略图失败时显示占位而非假图；关闭壳层或进入原生预览后窗口销毁 / 隐藏，无残留定时器。

## 6. 已知限制与风险

- 新增 Win32 调用较多，亮度/蓝牙电量/Wi‑Fi SSID 依赖设备与驱动能力，失败均独立降级不阻塞主流程。
- 声音输出默认设备切换依赖 Windows 私有 COM 接口 `IPolicyConfig`（vtable 槽位 13，未在 SDK 头文件公开），当前仅完成编译与前端交互验证，真实切换需在 Windows 11 真机复核；电源方案依赖 `powercfg` 命令与本地化输出解析，节电模式开关/电池百分比阈值未做内联控制，统一提供系统设置入口。
- Wi‑Fi 真实开关与状态读取已接入 WinRT Radio（`radios.rs`）；可用网络列表与连接已接入 Windows 原生 WLAN API（`wifi.rs`），支持已保存/开放网络与 WPA/WPA2‑Personal 密码配置；WPA3 首次连接、企业 802.1X、WEP 与热点创建仍进 Windows 设置；Wi‑Fi 关闭/飞行模式或 WLAN AutoConfig 服务未运行时列表按降级文案提示，不伪造网络。
- Windows 托盘镜像依赖 Windows 11 的 UI Automation 树（`SystemTray.NormalButton` / `NotifyItemIcon` / 溢出窗口类名）；只展示名称与通用托盘图标，点击按重新枚举后的 scope + index 定位，若图标顺序变化会提示重新打开托盘面板；部分第三方图标的右键菜单/拖拽排序不在镜像范围，失败时仍可用「原生任务栏预览」。
- 开始菜单全量索引复用 `app_discovery` 缓存（5 分钟 TTL），首次打开冷扫描可能需要数秒并显示「正在索引已安装应用…」；卸载/安装例程等 `advanced` 项默认不进入开始菜单；仅扫描当前用户与公共开始菜单、注册表和 UWP 可发现项，不索引文件/网页/命令搜索；开始菜单内容搜索复用只读 `global_search`（10 类 Task Dock 内容、每类 3 条），不新增独立索引；提供内容分类筛选标签与本地最近搜索历史（最多 8 条，仅记录成功打开结果时的关键词，保存在本地 `application_settings`），仍不提供文件/网页/命令搜索。
- 音量混合器仅枚举默认输出设备上的非过期应用会话，按 exe 词干合并同一应用的多进程/多会话；系统声音（PID 0）与 Task Dock 自身不显示；静音会话按 0 显示，调高音量会解除静音；独占模式/受保护音频或无法读取进程路径的应用可能不出现或显示为未知应用，失败不伪造会话。
- 开始菜单固定项重排只影响 Task Dock 开始菜单的展示顺序（`desktop_shell_start_pinned_order`），不修改 Windows 任务栏固定目录或原生开始菜单顺序；Windows 11 不提供受支持的编程接口固定/取消固定任务栏或按应用卸载，因此右键菜单仅提供「打开文件位置」与「以管理员身份运行」，其余操作引导至 Windows 开始菜单管理。管理员启动会触发 UAC，取消授权或路径解析失败时在菜单错误条如实提示；`explorer /select` 定位快捷方式/可执行文件的行为需在 Windows 11 真机复核。
- Dock 固定项溢出菜单仅按桌面 8 个固定位切分（不做窄屏动态 4/5/6 容量），超出 8 个的固定项按当前保存顺序进入溢出菜单；拖拽只在主区前 8 个固定位之间进行，溢出项不可直接拖拽但保留相对顺序；溢出菜单内右键复用主区跳转列表，不提供 Windows 11 不支持的取消固定/固定操作。浮层高度上限与溢出菜单列表内部滚动行为需按验收清单第 15 项在 Windows 11 真机复核。
- 任务栏与托盘右键菜单的「自动隐藏」已接入真实实现（见 §7.3），其余系统项不伪造；Wi‑Fi 子页、音量混合器、蓝牙/电源子页直达通过同源 `localStorage` 快速设置意图 + `desktop_shell_open_panel` 完成，若共享浮层打开失败或用户在其他窗口写入意图可能被覆盖；托盘舞台高度上限放宽到 460 DIP，右键菜单定位、从托盘窗口向上扩展及真实系统设置/任务管理器启动需按验收清单第 16 项在 Windows 11 真机复核。
- 浮层窗口标签仍为 `desktop-shell-menu`（历史兼容），实际语义已是共享浮层。
- 通知横幅窗口固定主屏右下，不随副屏任务栏复制；系统通知横幅依赖 Windows 通知访问授权，未打包或未授权的开发实例只显示 Task Dock 通知（含专注完成）；监控为 1.5 秒轮询，首次启动/重新启用时不补弹既有历史，同一来源瞬时超过 6 条只保留最新 6 条；未实现演示通知，真实系统通知与专注完成横幅须在打包后的 Windows 11 环境按验收清单第 13 项复核。
- 媒体卡展示当前会话的标题/艺术家/专辑/封面/来源与进度，多会话时显示应用切换条；部分应用不提供封面缩略图时回退音符占位图。同一来源应用只保留一个会话（按 AUMID 去重），会话切换条最多列出 8 个会话；来源应用名称由前端按 AUMID 常见映射生成（未知时回退可执行名）。媒体应用不支持的动作（如不可跳转、不可切歌）对应按钮禁用或进度条只读；真实 Windows GSMTC 与全量应用启动真机行为需按验收清单复核。
- 工作区占位与第三方任务栏工具可能相互覆盖：宿主窗口每秒校正并尊重保存原值；恢复时写回启用前工作区。多显示器副任务栏不改副屏工作区，仅覆盖 Explorer 为副屏任务栏预留的底部条带；副屏没有预留条带（无任务栏/自动隐藏/竖直任务栏）时不生成副任务栏。启用期间 `secondary_watch` 独立隐藏窗口监听 `TaskbarCreated` / `WM_DISPLAYCHANGE` 并以 1 秒定时兜底：副屏拓扑变化时销毁并重建副屏任务栏，Explorer 重启时只刷新并隐去新的原生副任务栏句柄，协调失败限频告警并在下次事件重试；预览期间协调器暂停，退出预览立即补一次协调。真实多屏热插拔、DPI 变化与 Explorer 重启自动恢复受当前单屏环境限制未真机验证，按验收清单第 7 项在双屏机器复核。

## 7. 原型接入（2026-12-20）：外观设置、独立搜索面板、自动隐藏、任务视图

按 `output/taskbar-beautify.html`（v15）接入任务栏尚未落地的能力，均沿用既有 `application_settings` 版本化 JSON 与窗口白名单（不建表、不加迁移）；文案分域 `src/locales/{zh-CN,en-US}/desktop-shell-{appearance,searchpanel,autohide,taskview}.ts`。

### 7.1 外观设置

- 设置键 `desktop_shell_appearance`：`{version:1, clarity:82, blur:38, radius:20, wave_enabled:true, wave_gain:46}`，写入前 clamp（clarity 25–100、blur 10–64、radius 12–30、wave_gain 20–70）；缺失 / 损坏回默认。
- 命令：`desktop_shell_appearance_get`（壳层窗口 + 设置页可读）、`desktop_shell_set_appearance`（仅设置页可写，落库后广播 `desktop-shell://appearance`）。
- 前端：`shellAppearanceModel.ts`（`normalizeAppearance` / `appearanceFromJson` / `alphaFromClarity`）、`useShellAppearance.ts`（模块单例，写 `<html data-shell-appearance>` 与 CSS 变量 `--ds-glass-clarity/blur/radius/alpha`、`--ds-wave-enabled/gain`，订阅广播）、`desktop-shell-appearance.css`、设置页 `DesktopShellAppearanceSection.tsx`（玻璃质感 3 滑杆实时预览 + 400ms 防抖保存、Dock 波浪开关与强度、恢复默认，失败回滚并提示）。
- 7 个壳层入口（dock / tray / weather / menu / banner / secondary / native-return）调用 `initShellAppearance()`；`useDockWave` 新增 `enabled` / `gainPercent`，关闭时不挂监听，最大放大 = clamp(gain/100, 0.2, 0.7)。
- 覆盖范围：三岛壁纸快照模糊（`blur(38px) saturate(215%) brightness(1.10) contrast(1.04)`，对应原型 `backdrop-filter`）与底色叠层（`--ds-glass-tint` 平铺底色 + `--ds-glass-streak` + `--ds-island-bg`，不透明度按原型 `(100 - clarity) / 100 * 0.6`，默认 82 → 0.108）、三岛圆角与面板共用 `--ds-glass-radius`（默认 20px，不再强制胶囊）、三岛指针镜面高光（`useGlassSpotlight` 写 `--gx/--gy`，对应原型 `.island` pointermove；指针离开胶囊时以 240ms 缓动回默认位置后再移除变量，避免瞬移闪动）；壳层 `data-tip` 主题气泡（浮岛 / 弹层走 `useIslandTooltip` 舞台内绝对定位，开始菜单 / 面板 / 任务视图 / 通知横幅走 `FloatingTooltip` 视口级 fixed 翻转夹紧，共用 `.ds-island-tip` 外观）；菜单 / 面板 / 横幅 / 开始菜单右键菜单容器圆角。**未覆盖**：副任务栏 `.ds2-bar` 为贴边不透明渐变、不采样快照，清晰度 / 模糊不映射；共享浮层面板底色仍为近不透明渐变。

### 7.2 Dock 独立搜索面板

- `menu.rs` 新增 `PanelKind::Search`（锚点居中，`SEARCH_PANEL_SIZE = (700, 564)`，见 `geometry.rs`）；Dock 与副任务栏搜索按钮改为 `desktopShellOpenPanel("search")`，开始菜单按钮行为不变；`FlyoutApp` 新增 `case "search"` 渲染 `panels/SearchPanel.tsx`（容器）+ `panels/search/{searchLabels.ts,SearchHomeView.tsx,SearchResultsView.tsx,SearchPreviewPane.tsx}` + `searchPanelModel.ts` + `desktop-shell-search-panel.css`。
- 空态：最近搜索（复用 `desktop_shell_search_history` / `record_search` / `clear_search_history`，最多 8 条，无历史不显示）、推荐应用（pinned 前 6）、最近文件（桌面文件按修改时间倒序前 6）、快捷操作（任务栏设置、声音输出 / 电源与电池 / Wi‑Fi 经 `quickPanelIntent` 直达快速设置子页、锁定桌面、任务管理器、所有设置）。
- 搜索：应用（`data.all` + 已安装应用索引，复用开始菜单 `filterApps`）、桌面文件（经新命令 `desktop_shell_desktop_files`，仅共享浮层窗口，内部复用 `desktop_layer::desktop_files::collect_desktop_files`）、Task Dock 内容（`useStartMenuSearch` 180ms 防抖，每类 3 条，按 `planSearchOpen` 映射 `open_in_workbench`，不支持类型如实提示）、快捷操作；本地多 token AND、大小写不敏感；范围标签 全部 / 应用 / 文件 / 内容 / 操作（命中为 0 禁用）。
- 键盘 ↑↓ 跨分组合并循环、Enter 打开、Esc 先清空关键词再关闭；右侧预览栏（≤640px 隐藏）；桌面文件走 `fs_open`；仅在成功启动应用或打开文件 / 内容后调用 `record_search`，快捷操作不记历史；不提供网页搜索。`shell-windows.test.tsx` 仅更新搜索按钮一处断言。

### 7.3 任务栏自动隐藏

- 设置键 `desktop_shell_auto_hide`（默认 `false`）；命令 `desktop_shell_auto_hide_get` / `desktop_shell_set_auto_hide`（设置 / 主窗与三岛窗口），写库后广播 `settings-changed`；`desktop_shell_status` 增可选字段 `auto_hide_enabled`。
- `desktop_shell/autohide.rs`：仅主屏三岛（weather / dock / tray）参与；开启且壳层运行时协调线程每 100ms 读一次光标，进入底部 4 DIP 热区条带或任一岛屿矩形立即呼出，离开且无弹层时延迟 650ms 隐藏（期间回到岛上取消）；共享浮层与岛屿本地弹层打开期间保持显示；关闭自动隐藏、停用壳层、进入原生预览、退出应用均立即停线程并显示三岛，退出预览后按设置恢复。不抢焦点、窗口不销毁。
- 入口：设置页 `DesktopShellSection` 新增「自动隐藏任务栏」开关（监听 `settings-changed` 实时同步）；Dock 空白右键菜单新增「自动隐藏」勾选项（`shellContextModel.ts` / `shellContextActions.ts`）。
- 限制：副屏不参与；岛屿本地弹层按舞台高度增量（基准 +8 CSS px）启发式判定，共享浮层 / 右键菜单为状态精确判定；真机显隐体验待按验收清单第 19 项复核。

### 7.4 任务视图与窗口概览

- 新窗口 label `desktop-shell-taskview`：`desktop-shell-taskview.html`、`src/desktop-shell/taskview-main.tsx`、`TaskViewApp.tsx`、`taskviewModel.ts`、`desktop-shell-taskview.css`；`vite.config.ts` 多页入口与 `capabilities/desktop-shell.json` 窗口白名单已登记。
- Rust `desktop_shell/taskview.rs`（纯函数与数据结构在 `taskview_model.rs`，纯函数单测在 `taskview_tests.rs`）：`EnumWindows` 过滤顶层可见、非最小化隐藏、有标题、非工具窗口，排除桌面 / 任务栏类名、系统宿主进程与本进程壳层窗口；按 Z 序返回 hwnd / 标题 / 应用名 / 进程路径 / 前台标记 / 最小化标记 / 缩略图（优先 `PrintWindow(PW_RENDERFULLCONTENT)`，失败回退屏幕区域 BitBlt，限幅 480×270 PNG data URL，失败或无权限返回 null，不伪造），列表读取走 `spawn_blocking`，打开时抓取一次、无常驻轮询。
- 命令：`desktop_shell_open_taskview` / `desktop_shell_close_taskview`（三岛窗口）、`desktop_shell_taskview_windows` / `desktop_shell_taskview_activate` / `desktop_shell_taskview_close_window`（仅任务视图窗口）；停用 / 退出 / 原生预览时隐藏或销毁并 `reset_open`。Dock 任务视图按钮优先打开自绘任务视图，失败回退既有 `desktop_shell_system_action("task_view")`。
- 交互：点卡片恢复最小化并置前、悬停关闭（`WM_CLOSE`）、方向键移动高亮、Enter 激活、Esc 或点空白收起；空态 / 加载 / 失败重试齐全；窗口多时网格内部滚动、窄屏减少列数。
- 限制：虚拟桌面条本期不做（无受支持的公开枚举 / 切换接口，页面不展示假桌面数量）；右键菜单「任务视图」仍走原生 Win+Tab；窗口图标未从 exe 提取（首字母占位块）；任务视图窗口仅覆盖主屏，副屏窗口进入同一网格；受保护 / 提权 / 部分 UWP 窗口缩略图可能为 null。

**实际验证**：
- 前端：`npx tsc --noEmit` 退出 0；`npx vitest run src/desktop-shell` 20 个文件 / 146 用例全通过；`src/components/settings/DesktopShellSection.test.tsx` + `DesktopShellAppearanceSection.test.tsx` 随 4 文件 / 32 用例通过。
- Rust：`cargo check --manifest-path src-tauri/Cargo.toml --lib` 通过；`cargo test --lib`（`desktop_shell::appearance` / `autohide` / `taskview` / `menu` / `geometry` 与 `commands::desktop_shell` 白名单用例）**未执行 · ENVIRONMENT BLOCKED**：测试目标被无关未跟踪文件 `src-tauri/src/agent_access/cli/project_update_tests.rs`（函数体未闭合）阻断编译，待其所有者补齐后复跑。
- **真机未执行**：外观滑杆视觉 / 波浪开关、独立搜索面板浮层定位与失焦收起、自动隐藏呼出 / 延迟 / 弹层保持、任务视图真实窗口缩略图与切换均需启用桌面壳层后在 Windows 11 真机按验收清单第 17–20 项复核。