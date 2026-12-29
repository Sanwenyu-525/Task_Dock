# 桌面壳层（Desktop Shell）

> 状态：v2 已实现（代码、TypeScript 检查与前端定向单测通过；Rust 编译检查与 Windows 真机验收按 `docs/ACCEPTANCE_ROUTING.md` 执行并归档）。
> 决策记录：ADR-0047（首版两窗口）、ADR-0048（v2 三岛 + 共享浮层）。
> 实施方案：[v2-full-taskbar.md](v2-full-taskbar.md)。视觉基准：`output/taskbar-beautify.html`（「完整功能任务栏 · 透明高亮液态玻璃 v31」）。
> 下一阶段增量方案：[v3-plan.md](v3-plan.md)（打包身份与系统深度集成：Radio 真实开关、系统通知镜像、Windows 本地日历、自动定位天气、原生任务栏临时预览）。
> v3 增量已实施（2026-12-19）：`identity / radios / notifications / local_calendar / geolocation / tray_items / preview` 模块、设置页系统集成状态、托盘面板真实项与原生预览返回浮窗；决策记录 ADR-0049。未打包或未授权时按降级矩阵如实提示，不伪造状态。稀疏 MSIX 打包身份真机探针与 UI 验收已执行，随后完成无 Vite 依赖的 Release 独立启动复验（含 `app-manifest.xml` 纯 ASCII 构建期防护），结果与未执行项见 验收报告。
> 稀疏包任务栏图标修复（2026-12-26）：`register-sparse-msix.ps1` 注册前把 `src-tauri/msix/Assets` 部署到外部位置 `Assets/`（清单引用的视觉资产运行时从外部位置解析，不来自 `.msix`；缺失时带包身份的窗口在任务栏显示为空白图标）；`src-tauri/msix/Assets` 同步为规范尺寸品牌图（44×44 / 150×150 / 310×310 / 50×50 / 310×150，源自 `assets/branding/icons/01-flat-2d`）。真机验证：重跑注册脚本并重启 debug 实例后，任务栏按钮恢复 Task Dock 图标。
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
> 开始菜单固定项拖拽与右键菜单（2026-12-20）：新增 `useStartMenuPinDrag.ts`、`StartMenuContextMenu.tsx`、`app_actions.rs` 及 `desktop_shell_set_start_pinned_order` / `desktop_shell_app_action`；固定网格支持 6px 阈值拖拽（抬起跟手、邻位实时让位、落位回弹、Esc 取消、松手抑制误触启动），顺序独立持久化（R10 起按原生 / 库收藏来源隔离，旧设置键只读，详见下方持久化契约），不影响 Dock 顺序与 Windows 固定目录；「应用库 + 全局搜索」保持原样。右键固定项提供「打开文件位置」「以管理员身份运行」「固定到任务栏」/「从任务栏取消固定」与「卸载」（危险色 + 内联二次确认）。固定 / 取消固定仅在明确没有对应 Shell 动词时单次回退 `IPinnedList3::Modify`，并统一强制回读确认；卸载优先 Shell 卸载动词、回退卸载注册表 `UninstallString`/`QuietUninstallString`。本机 Win11 23H2 实测 `IPinnedList3::Modify` 返回 `S_OK` 但不生效、WinRT `TaskbarManager` 受 LAF 限制（`0x80070005`），因此固定 / 取消固定失败时如实提示到 Windows 开始菜单 / 系统任务栏右键操作，不伪造成功；卸载动作存在真实系统入口但未对用户应用实际执行验收。
> Dock 固定项溢出菜单（2026-12-20）：新增 `DockOverflow.tsx` 与 `desktop-shell-dock-overflow.css`；Dock 主区保留 8 个固定位（取代此前的横向滚动），超出固定项收进末尾「更多固定应用」按钮（chevUp 图标 + 数量角标）与玻璃浮层。浮层 3 列网格展示图标/名称/运行点，点击启动或切换、右键打开与主区一致的跳转列表、Esc 或点击外部收起；拖拽重排仅作用于主区固定位，但提交顺序仍包含溢出项并保持其相对顺序。
> Dock 溢出菜单独立弹层窗口（2026-12-20）：修复点击「更多固定应用」时任务栏短暂上跳到扩展后舞台顶部的问题——原实现把溢出菜单画在 Dock 窗口内并临时扩高 Dock 窗口，窗口顶边上移后 DWM 会在新位置短暂呈现旧帧。现新增固定尺寸、不聚焦、常驻透明且默认鼠标穿透的 `desktop-shell-dockpop` 窗口（`desktop-shell-dockpop.html`、`dockpop-main.tsx`、`DockPop.tsx`、`desktop-shell-dockpop.css`；宽 = 胶囊宽 + 48 DIP，高 = 最大弹层空间 404 + 上 24 + 下 10 DIP，底边贴胶囊顶边不遮挡胶囊点击），溢出菜单与从溢出菜单打开的跳转列表改由该窗口渲染，Dock 主窗只下发 `dockpop-spec` 内容并在不再扩高，任务栏位置保持不变；`desktop_shell_set_dock_pop_interactive` 切换鼠标穿透并参与自动隐藏保持判定，`geometry::dock_pop_window_rect` 负责定位（Dock 胶囊宽高变化时同步）。
> Dock 悬停预览与提示气泡迁至独立弹层（2026-12-21）：修复鼠标划过 Dock 图标时任务栏闪烁——悬停 300ms 的窗口预览与 450ms 的胶囊提示气泡原先计入 Dock 舞台并反复经 `desktop_shell_set_dock_metrics` 扩高/还原透明 Dock 主窗，透明 WebView2 窗口反复 `SetWindowPos` 触发画面闪动。现 `DockPopSpec` 扩展 `preview` / `tooltip` 两种视图：运行窗口预览与胶囊（含本地跳转列表 / 任务栏右键菜单条目）提示气泡均交由固定尺寸 `desktop-shell-dockpop` 窗口渲染，Dock 主窗不再因悬停扩高（仅本地跳转列表 / 任务栏右键菜单扩舞台）；预览视图放开 dockpop 鼠标事件并参与自动隐藏保持与 hover 桥接，提示气泡视图保持鼠标穿透；Rust `set_dock_metrics` 增加 `1e-3` CSS px 容差短路（指标未变化时跳过外观读取、几何重算与窗口定位），并补 dockpop 固定尺寸/多 DPI/不遮挡胶囊几何单测。
> 原型缺口补全 · 实用性优先（2026-12-21）：① 独立搜索面板输入关键词后在「全部」范围末尾追加「网页搜索」行（固定 Bing 查询、由系统默认浏览器打开），Rust 新增 `desktop_shell_open_url` 仅接受 http/https（长度 ≤2048、拒绝控制/空白字符与无主机名），成功后记录搜索历史并收起面板；② 输入法面板新增真实转换模式控制：`ImmGetDefaultIMEWnd` + `WM_IME_CONTROL`（`IMC_GETCONVERSIONMODE` / `IMC_SETCONVERSIONMODE`）读取并翻转中/英（`IME_CMODE_NATIVE`）、全/半角（`IME_CMODE_FULLSHAPE`）、中文/英文标点（`IME_CMODE_SYMBOL`），无可用 IME 窗口时如实置 `available=false` 不伪造；③ 蓝牙设备面板新增真实设备配对：`BluetoothDevice` / `BluetoothLEDevice` 已配对选择器快速列出已配对设备，点击「扫描附近设备」追加未配对选择器发现附近设备，`DeviceInformation::CreateFromIdAsync` + `Pairing().PairAsync()` / `UnpairAsync()` 执行配对与取消配对并按系统状态码如实报告；Windows 下连接由系统蓝牙栈在配对后自动管理，不提供虚假「连接」按钮。新增 Rust 模块 `desktop_shell/bluetooth.rs` 与命令 `desktop_shell_bluetooth_list` / `desktop_shell_bluetooth_pair` / `desktop_shell_bluetooth_unpair`、`desktop_shell_set_ime_conversion`、`desktop_shell_open_url`；`windows-sys` 追加 `Win32_UI_Input_Ime`、`windows` 追加 `Devices_Bluetooth` / `Devices_Enumeration` feature（同版本，无新增 crate 下载）。
> 托盘面板网格裁切修复（2026-12-21）：`.ds-hidden-item` 补 `min-width: 0`，修复 Windows 托盘分组 3 列网格中长标签（安全中心、弹出媒体、Snipaste 等）把列宽撑出面板右缘、右列条目横向裁切的问题；既有标签省略号规则随之生效。CDP 真机复验托盘面板 `clipX=[]`、无文档/横向溢出；`src/desktop-shell` 定向单测 27 文件 177 用例通过。
> Wi‑Fi 详情子页与原型 v20 对齐（2026-12-22）：`WifiSubView` 补齐 3 处与 `output/taskbar-beautify.html` v20 的差异——① 列表成功返回后记录扫描时刻，头部显示「N 个 · 上次扫描 刚刚 / N 秒前 / N 分钟前」（每 5 秒刷新相对时间，不重新请求网络）；② 刷新时保留旧列表并在列表上方显示扫描条（`.ds-wifi-scanbar`），首次无列表仍是整块扫描态；③ 未保存的 WPA3‑Personal / 企业 802.1X / WEP 网络点击「连接」不再调用后端，而在该行下方显示「企业认证与 WPA3 首次连接请使用 Wi‑Fi 设置」+ 分类型说明与「打开 Wi‑Fi 设置」按钮（`.ds-wifi-notice*`，颜色走 `--ds-*` Token，间距 / 字号 / 圆角用局部自定义属性，不增加样式字面值计数），已保存的同类网络仍直接连接。新增纯函数 `unsupportedSecurityKind` / `formatScanAgo` 与 3 个单测（`wifi-subview.test.tsx` 6 用例）；`npx vitest run src/desktop-shell/wifi-subview.test.tsx src/desktop-shell/panels.test.tsx src/desktop-shell/quick-panel-intent.test.tsx` 3 文件 23 用例通过；`npx tsc --noEmit` 仅剩无关的 `src/desktop-layer/DesktopIconTile.styles.test.ts` 存量错误。
> 原型 v17–v18 剩余差异对齐（2026-12-22）：任务视图空桌面（无窗口卡片）时 ← / → 转发「上一个 / 下一个虚拟桌面」动作（有窗口时方向键仍用于卡片网格导航，`TaskViewApp`）；任务视图按来源窗口铺满目标屏幕——从副屏任务栏唤起时铺满对应副屏，其余仍铺满主屏（`windows::place_taskview_fullscreen(app, source_label)`、`taskview::open`，命令传入 `window.label()`）；副屏任务栏窄屏断点由 720 对齐为 660 CSS px（搜索胶囊折叠为 32px 图标，应用区横向滚动不变，`desktop-shell-secondary.css`）。`taskview-app.test.tsx` 12 用例通过（含新增空桌面 ← / → 切换用例）；`npx tsc --noEmit` 仅剩上述无关存量错误；`cargo check --lib` 退出 0（仅既有警告，未做真机验收）。
> 液态玻璃 v31 像素级对齐（2026-12-24）：按原型最终 computed style 逐项复核三岛——① 岛圆角改用 `var(--ds-glass-radius, 20px)`（原型 v31 实际 computed 为 20px 而非 999px），天气按钮继承圆角；② 薄染色从覆盖快照的独立 `.ds-island-tint` 层改回画在岛根背景上（浅色 10% / 深色 16%，有快照时不再给折射画面叠白/暗罩），无快照时由根背景透出；③ 托盘时钟按钮去掉被 `.tray .island-btn` 级联覆盖的 82px 最小宽与 10px 内边距，改回内容宽 + 8px 内边距（托盘总宽 491.94px 与原型一致），日期字重 400，电池/恢复图标 17px，IME 按钮继承 8px 内边距，通知红点去 2px 晕圈，深色 `--ds-ink-3` 对齐 `#93a1bb`；④ Dock 激活态补回内高光/内暗边，运行指示条按 `data-wins` 1/2/3 与激活态 16/22/28px 规则显示，`dock-more` 去掉 `.island-btn` 叠加并按原型保留独立旧玻璃悬停/展开态与 `.94` 按压；⑤ 三岛 computed 样式审计（浅/深双主题）已无圆角、尺寸、间距、颜色、阴影、字重差异（剩余仅图标按钮继承字号/`flex-shrink` 等无文本渲染影响的差异）。`npx tsc --noEmit` 通过，`src/desktop-shell` 28 文件 186 用例通过；隔离桌面 WebView2 验收 C1–C9 全通过（Dock 712×56 过滤区、天气 158×56、托盘 492×56，根背景 `rgba(255,255,255,0.1)`、圆角 20px、无 tint 覆盖层），E2 桌面合成截图仍因非活动私有桌面无屏幕 DC 环境受限。
> 液态玻璃 v31 像素级对齐 · 第二轮交互 / 拖拽 / 高光相位（2026-12-24）：继续按原型最终 computed 对齐三岛——① `.ds-island` 补回继承基值（16px / 400 / normal 行高与颜色）及 `background / box-shadow / transform` 过渡，`.ds-island-btn` 在三岛内恢复继承字型与 `flex-shrink:1`；② 移除原型没有的通用 `[aria-expanded=true]` 与天气按钮展开高亮，仅保留原型专有的开始钮 / Dock 更多按钮展开样式；③ Dock 激活磁贴悬停走扁平 `--ds-hover` + 去阴影（保留 accent ring），按压与桌面舱打开态同样去阴影；托盘恢复按钮悬停为 accent 色、电池悬停为 ink，音量 `is-adjusted` 恢复原型无额外样式；④ Dock 拖拽态对齐原型 v5（`z-index:30`、`--ds-hover-strong`、1.5px accent-ring 内描边、图标 1.06 放大与 drop-shadow、静态 `translateY(-7px) scale(1.12)`、拖拽中胶囊 `.ds-pin-dragging` 邻位过渡 / 分隔线 .55 / grabbing 光标，保留 TaskDock `useDockDrag` 实时重排）；⑤ Dock sheen keyframes 改为 `liquid-sheen-v31`，补回 `animation-delay:-3.6s` 与浅色 Dock `opacity:.72`（深色 1）。三岛默认态 + 交互态 CDP 审计（light/dark）已无渲染差异，剩余仅无文本渲染的图标继承字型 / SVG transition / 隐藏噪点等非视觉项。`npx tsc --noEmit` 通过，`src/desktop-shell` 28 文件 186 用例通过；隔离桌面 WebView2 验收 C1–C9 全通过（sheen 动画名 `liquid-sheen-v31`、浅色 Dock opacity .72、天气 / 托盘 1），E2 仍为已知环境受限。

> 液态玻璃 v31 像素级对齐 · 第三轮：降级图标与完整拖拽手势（2026-12-24）：① `.ds-icon--fallback` 补齐原型 `.app-icon--fallback` 的 135deg 默认渐变、800 字重、`calc(var(--sz) * .46)` 字号与可见溢出，并为 Dock 内降级色块补上原型 `.dock-btn .app-icon` 的集中内高光 / 外投影；在真实 Chrome 中注入同参数降级块逐项比对 computed，零差异；② `useDockDrag` 改为原型同款 Pointer 手势模型：7px 阈值后拖拽按钮 `translate3d(dx, clamp(dy,±24)*.55-7) scale(1.12)` 跟手，其余固定位按目标槽位用 `translate3d(±step,0,0)` + `.24s` 过渡实时让位，松手才保存新顺序并用 260ms `cubic-bezier(.22,1,.36,1)` 从浮起位置回弹落位；Esc / pointercancel / blur 取消回原位；拖拽期间读取 DOM 布局 `offsetLeft` 避开波浪 transform，并让 `useDockWave` 清理时保留 `.is-dragging` 的跟手 transform；③ 新增 `useDockDrag.test.tsx`（跟手 / 让位 / 提交 / Esc 取消 / 未固定项不参与）与真实 Chrome 拖拽审计（.tmp/v31-drag-audit.mjs）：MID 变换、邻位让位、落位回弹 260ms、松手不误触启动、Esc 取消均符合原型。④ 天气岛补齐原型 ≤1180px 紧凑断点：天气岛为独立窗口，按逻辑屏幕宽度 `window.screen.width` 判断，≤1180 时隐藏描述、胶囊收窄到 112px、按钮内边距改为 `0 12px 0 10px`，并监听 `resize` / 屏幕 `change` 同步；新增 `weatherViewport.ts` 纯函数与 3 个单测，真实 Chrome 对照 1093 CSS px（1366×768@125%）与 1638 CSS px 两档均与原型规则一致。⑤ 独立只读验收子智能体复核：隔离桌面 `verify.mjs` 14/15 PASS（仅 E2 非活动隔离桌面截图受环境限制），元素 / 状态 / fallback / 真实指针拖拽审计全部通过，可见差异 0；残余项为首挂载 Dock 宽度上报时序（既有，非本任务引入）、≤760px 隐藏两侧岛屿（独立窗口架构不适用）、fallback 色相按名称确定性生成、侧位 Dock 隐藏折射层（C8 设计预期）与提示气泡 450ms 延迟；独立报告见 `tmp/acceptance/liquid-glass-v31-shell-20261223/independent-acceptance-report.md`。

> 液态玻璃 v31 像素级对齐 · 第三轮残余复核与自愈（2026-12-24）：① 首挂载 Dock 裁切自愈：壳层启用时 Rust `enable_inner` 会把预创建窗口重置为默认 560 DIP 胶囊宽（窗口内容 608 CSS px），此时前端尺寸测量不再变化，导致 712px 胶囊左右被裁（x=-52）。`Dock.tsx` 在原有尺寸上报 effect 中保留初始上报，并新增 `ensureFit`：当 `window.innerWidth/innerHeight` 小于已测舞台尺寸（或页面由隐藏变可见）时补报真实尺寸，监听 `resize` 与 `visibilitychange`；真实隔离桌面复验首挂载即为 760×88 视口、胶囊 x=24、712×56，`pillFitsViewport=true`，并在天气 / 托盘上报触发的窗口重排后保持稳定。② Esc 取消拖拽回弹实测：增强 `.tmp/v31-drag-audit.mjs`，Esc 后 24ms / 220ms 采样确认被拖按钮处于 CSS 过渡动画中、computed transform 连续回位，属于正常平滑回弹而非瞬跳，R5 静态疑点关闭。③ 其余边界项按架构保留：≤760px 隐藏两侧岛屿（三岛为独立 Tauri 窗口，320/400px 仅作页面兜底，不驱动壳层窗口显隐）；fallback 色相按应用名确定性 HSL（TaskDock 应用数据无原型 `app.a/app.b` 品牌色字段）；提示气泡 450ms（避让 300ms 悬停预览）；侧位 Dock 隐藏折射层（C8 设计预期）。④ 最终隔离桌面验收 `report.json`：15 PASS / 0 FAIL / 1 ENVIRONMENT BLOCKED（仅 E2 非活动私有桌面 `CopyFromScreen` 无屏幕 DC）；`npx tsc --noEmit` 与 `src/desktop-shell` 30 文件 192 用例通过；Debug exe 由共享开发会话于 19:02 重建（SHA256 `39e18793463b…`），前端经 Vite 加载当前源码。

> 任务栏与托盘右键菜单（2026-12-20）：新增 `ShellContextMenu.tsx`、`shellContextModel.ts`、`shellContextActions.ts`、`quickPanelIntent.ts` 与 `desktop-shell-context.css`；Dock 空白区和托盘岛 Wi‑Fi / 音量 / 电池 / 蓝牙 / 系统资源 / 时钟 / 托盘 / 输入法 / 恢复原生 / 显示桌面等位置按区域弹出玻璃右键菜单，支持任务视图、显示桌面、任务栏/日期时间/通知设置、任务管理器（真实启动 `taskmgr.exe`）、刷新系统占用、原生预览与恢复 Task Dock。选择 Wi‑Fi 网络、音量混合器、蓝牙设备或电源方案时通过同源 `localStorage` 写入快速设置意图并调用 `desktop_shell_open_panel` 打开共享浮层并直达对应子页；托盘舞台高度上限放宽到 460 DIP 以承载菜单且底边仍锚定胶囊。不提供项目不具备的自动隐藏开关。
> 桌面壳层提示与高光打磨（2026-12-20）：新增 `useIslandTooltip`，三岛胶囊控件改用主题化 `data-tip` 深色气泡提示（对齐原型 `[data-tip]::after` 外观）：悬停 450ms 延迟显示，`pointerout` / 按下 / 悬停预览 / 右键菜单 / 拖拽期间隐藏，气泡实测宽高计入舞台（`extraW/extraH`）由窗口向上扩展承载；Dock 应用磁贴 / 任务视图 / 更多固定应用 / 搜索按钮与托盘全部按钮移除原生 `title`，不再出现系统白底 tooltip（运行中应用的悬停预览 300ms 先接管，不再与气泡重复）。`useGlassSpotlight` 在指针离开胶囊时改为 rAF 240ms（easeOutCubic）缓动回默认 `22%/0%` 后再移除 `--gx/--gy`，不再瞬间清空导致整条胶囊镜面高光闪动；`prefers-reduced-motion` 或没有 rAF 时直接复位。
> 壳层提示全面主题化（2026-12-20）：壳层所有原生 `title` 全部换成 `data-tip` + 主题气泡，不再出现系统白底 tooltip。`useIslandTooltip` 的作用域扩到整个 Dock 舞台并按锚点抑制（预览 / 右键菜单 / 溢出菜单打开时只让位胶囊上的图标，预览卡窗口行与跳转列表条目、关闭按钮仍可提示）；`DockPop` 溢出弹层、天气岛 AQI 徽标（`WeatherIsland` 新增 `.ds-weather-stage`，窗口上限放宽到 `DOCK_STAGE_MAX_HEIGHT / TRAY_MAX_WIDTH`）、副屏任务栏（`.ds2-stage` + 新命令 `desktop_shell_set_secondary_stage` 临时向上扩窗、底边锚定，`secondary::stage_rect` 计算）均接入舞台气泡。新增 `FloatingTooltip.tsx`（`useFloatingTooltip` / `FloatingTooltip` / `computeFloatingTipPosition`）供共享浮层（开始菜单 / 所有面板）、任务视图与通知横幅使用：同一 `data-tip` 约定与 `.ds-island-tip.is-floating` 气泡外观，portal 到 body 后 fixed 定位、不改变窗口几何，上方空间不足自动翻到下方、水平夹紧视口；`resetKey` 在切换面板 / 通知换条时收起气泡。

> 任务栏固定项与原生任务栏对齐（2026-12-20）：`taskbar_pins.rs` 改为经 Explorer 任务栏固定列表（`CLSID_TaskbandPin` → `IPinnedList3::EnumObjects`，只读枚举，独立 STA 线程）读取原生任务栏真实固定项及其从左到右顺序，覆盖 `TaskBar\*.lnk`、`ImplicitAppShortcuts\<hash>\*.lnk`（Edge / PWA 等隐式快捷方式）与 UWP / MSIX 打包应用（解析名为 AUMID）；修复此前只扫描 `TaskBar\*.lnk` 并按文件创建时间排序导致打包应用 / 隐式快捷方式缺席、数量与顺序和原生任务栏不一致的问题。缓存签名扩展为 TaskBar 目录 + ImplicitAppShortcuts 目录 + `Taskband\Favorites` 原始值，任一变化即重新枚举；COM 不可用时回退旧的目录扫描。`ShellApp` 新增 `app_user_model_id`：`winpin:<AUMID>` 固定项经 `nav_app_icon(app_key)` 直接提取包图标（`extract_icon` 对合法 AUMID 免扫描登记放行，未登记的路径 / 非法字符仍拒绝）；打包应用 key 为 AUMID，启动走 `explorer.exe shell:AppsFolder\<AUMID>`，右键「打开文件位置 / 以管理员身份运行」如实提示不支持；普通 / 隐式快捷方式 key 分别为文件名与相对 `User Pinned` 路径，启动只允许打开当前用户 `User Pinned` 目录内真实存在的 `.lnk`；排序 id 长度上限放宽到 300 以容纳 `winpin:<AUMID>`。

> 原型全量接入 · 深度系统能力（2026-12-21 第二轮）：① 输入法候选词：`ime.rs` 新增 `ImeCandidateState` / `parse_candidate_list` / `build_candidate_state` / `candidate_state()`，经 IMM32（`ImmGetContext` / `ImmGetCompositionStringW` / `ImmGetCandidateListW`）读取前台窗口组合串与真实候选词，`ImePanel` 展示候选词区块并高亮当前项；TSF / 无输入上下文时 `available=false` 并如实提示。② 蓝牙连接 / 断开：`bluetooth.rs` 设备新增 `connected` 与 `can_connect`（仅已配对经典蓝牙），命令 `desktop_shell_bluetooth_set_connected` 经 `BluetoothEnumerateInstalledServices` + `BluetoothSetServiceState` 启停经典蓝牙服务并按 WinRT `ConnectionStatus` 回读，BLE 设备与空 id 明确拒绝；`BluetoothPanel` 增加连接 / 断开按钮与 BLE 说明。③ 开始菜单固定 / 取消固定 / 卸载：新增 `shell_verbs.rs`（Shell 动词枚举与执行、卸载注册表回退、快捷方式写入、`IPinnedList3::Modify` 固定 / 取消固定）与 `app_actions.rs` 的 `pin_taskbar` / `unpin_taskbar` / `uninstall` 动作；右键菜单展示对应操作、卸载有危险色与内联二次确认，取消固定后回读固定列表校验，失败时如实说明系统限制。④ 任务视图虚拟桌面动作条与移动窗口：`desktop_shell_taskview_desktop_action` 转发 `Win+Ctrl+←/→/D/F4`；`desktop_shell_taskview_move_window_to_next_desktop` 从虚拟桌面注册表求下一桌面 GUID 并调用公开 COM `IVirtualDesktopManager::MoveWindowToDesktop`。真机限制：本机 Win11 23H2（22631，UBR 5335）上 `IPinnedList3::Modify` 返回 `S_OK` 但不生效（WinRT `TaskbarManager` 因 LAF 返回 `0x80070005`），且公开 `MoveWindowToDesktop` 对其他进程窗口必返回 `0x80070005`（同桌面目标亦然）；因此跨进程窗口移动在调用前即返回「Windows 仅允许应用移动自己的窗口；请在系统任务视图（Win+Tab）中拖动该窗口到目标桌面」，固定 / 取消固定失败时提示到系统右键菜单操作，不伪造成功。

## 1. 定位与范围

用 Task Dock 自己的任务栏替换 Windows 11 原生任务栏和开始菜单，不注入 Explorer、不改系统文件/注册表，不新增数据表：

- **左天气岛**（`desktop-shell-weather`，158×56 DIP，不聚焦）：Open-Meteo 当前天气与逐小时预报（后端缓存 15 分钟；定位/网络失败显示 `--°` 与「天气暂不可用」），温度旁显示 AQI 等级徽标（优/良/轻度污染/中重度分色，无 AQI 数据时不显示；悬停徽标以 `data-tip` 主题气泡显示完整「空气质量 AQI N」，气泡计入舞台由窗口向上临时扩展），点击开合天气面板。
- **中 Dock**（`desktop-shell-dock`，不聚焦）：透明底强调色 Windows 标志开始按钮（42×42、14px 圆角，无实心底块）、任务视图（`SendInput Win+Tab`）、固定应用磁贴（46×46，36px 真实图标四边 5px 均匀间隙、无占位底块/滤镜，运行点与前台应用高亮）、搜索入口、**桌面舱入口**（26×26 四分区渐变图标；挂载时回读 `desktop_layer_status` 并监听舱开合事件，每 2 秒同步暂存计数 `shelf_stats` 显示强调色徽标，大于 99 显示 `99+`；点击开舱 / 收舱，打开态显示底部强调色指示条；后端 `desktop_layer_status` / `open_cabin` / `close_cabin` 对 `desktop-shell-dock` 白名单放行）；鼠标滑过应用区触发波浪放大（升余弦衰减、邻位推开、底部锚定向上生长，尊重 `prefers-reduced-motion`，拖拽期间暂停）。**固定项与已运行应用**：主区固定磁贴保留前 8 个固定位（对齐原型 v12），超出固定项收进末尾「更多固定应用」按钮与玻璃溢出菜单（数量角标、3 列网格、列表区内部滚动；点击启动或切换，右键打开与主区一致的跳转列表，Esc 或点击外部收起），未固定运行中应用仍追加在主区固定位之后（`running_apps.rs` 复用 `window_manager` 按 exe 分组，过滤任务栏/桌面/系统浮层与 Task Dock 自身，UWP `ApplicationFrameHost` 按窗口独立；保留首次出现顺序，按 exe / 名称 / target_id 与固定项去重），点击运行中条目只聚焦现有窗口（`running:hwnd:` 句柄目标同样先校验仍在顶层窗口列表），不重新启动进程；点击固定项或应用库条目时若对应 exe 已有运行窗口，也会先聚焦现有窗口（`focus_existing_for_target`），没有窗口才走原启动流程；同一 exe 多窗口时重复点击按 Z 序循环切换（`cycle_target_hwnd`）；Dock 每 2 秒刷新一次以同步窗口开关与固定项变化。**窗口预览与跳转列表**：悬停主区固定/运行应用 300ms 显示窗口预览（最多 4 个窗口，点击窗口经 `running:hwnd:<hwnd>` 精确聚焦）；主区与溢出菜单右键均打开跳转列表，可切换窗口、关闭单个窗口或关闭全部窗口（`desktop_shell_close_app_windows`），关闭后广播 `desktop-shell://apps-changed`；未运行应用提供「打开应用」，运行中但无窗口提供「切换到应用」。**悬停提示**：磁贴 / 任务视图 / 搜索 / 更多固定应用按钮以及预览卡窗口行、跳转列表窗口行与「关闭窗口」的提示都走 `data-tip` 主题气泡（`useIslandTooltip` 作用域为整个 Dock 舞台，450ms 延迟；预览 / 右键菜单 / 溢出菜单打开时只抑制胶囊图标的提示、弹层条目照常提示，拖拽期间整体暂停，`pointerout`/按下立即隐藏），不再使用原生 `title`；Dock 气泡改由独立 `desktop-shell-dockpop` 固定窗口承载，不再计入 Dock 舞台高度。**拖拽重排**：拖动主区固定磁贴（7px 阈值；抬起跟手、邻位实时让位、松手落位回弹，Esc / 取消回原顺序），松手提交 `desktop_shell_set_dock_order`（完整当前可见固定项集合 + 修订快照，拒绝重复、超 64 项或单项 id 超过 300 字符），后端按来源独立持久化，仅影响 Dock 顺序、不改 Windows 固定目录；仅主区前 8 个固定位可拖拽，溢出项保持相对顺序随完整顺序一并保存；未记录的固定项与未固定运行应用保持原顺序追加在后。弹层：本地跳转列表与任务栏右键菜单在 Dock 窗口内部绝对定位，以锚点偏移居中并夹紧在舞台左右 8px 内，开合时前端动态上报舞台宽高（最大高度 `geometry::DOCK_STAGE_MAX_HEIGHT`），Rust 临时扩大 Dock 窗口且底边仍锚定胶囊；悬停预览、胶囊提示气泡与「更多固定应用」溢出菜单固定在独立的 `desktop-shell-dockpop` 弹层窗口内渲染（不扩高 Dock 主窗，见 7.2 与上方更新记录）。**右键菜单**：Dock 空白/非应用按钮区域右键弹出任务栏菜单（任务视图、显示桌面、任务栏设置、任务管理器、临时显示原生任务栏、恢复 Task Dock 等真实动作；应用磁贴与溢出项仍走各自跳转列表）。
- **右托盘岛**（`desktop-shell-tray`，靠右，不聚焦）：托盘面板入口（托盘面板含 Windows 托盘图标镜像）、输入法状态（前台键盘布局 中/英，点击打开独立输入法面板）、网络/音量（音量图标支持滚轮 ±5% 调节并合并写入 `desktop_shell_set_volume`）/电池（打开快速设置）、纵向紧凑的蓝牙设备电量芯片与磁盘/内存芯片、切回原生任务栏、时钟日期（未读通知红点）、显示桌面（`SendInput Win+D`）。**右键菜单**：Wi‑Fi / 音量 / 电池 / 蓝牙 / 系统资源 / 时钟 / 托盘 / 输入法 / 恢复原生 / 显示桌面等按钮各自弹出带当前状态的玻璃菜单（如 SSID、音量百分比、电量、蓝牙设备数、内存占用），可直接打开快速设置对应子页（Wi‑Fi、蓝牙、声音输出、电源电池）、音量混合器、相关 Windows 设置页、刷新占用、原生预览或恢复 Task Dock；舞台高度随菜单动态扩展且底边保持胶囊贴底；按钮提示统一走 `data-tip` 主题气泡（不再使用原生 `title`），气泡高度与右键菜单高度取最大值扩展舞台。
- **快速设置**：顶部媒体卡接入 Windows GSMTC 真实媒体会话——显示来源应用、标题、艺术家/专辑、专辑封面与进度，多系统媒体会话时可切换目标会话，支持播放/暂停、上一首、下一首以及进度条点击/拖动/键盘（←/→ ±5 秒、Home/End）跳转；没有活跃会话时隐藏卡片。Wi‑Fi / 蓝牙采用复合磁贴——左半区切真实 Radio 开关，右半区进入详情子页（Wi‑Fi 当前连接与可用网络列表 / 真实蓝牙设备电量，可返回、刷新或打开 Windows 设置）；**Wi‑Fi 详情**：进入时通过 WLAN API 扫描并列出附近网络（按已连接、已保存、信号排序），显示信号强度与安全类型；已保存或开放网络一键连接，WPA/WPA2‑Personal 新网络内联输入密码创建配置后连接，连接成功后回读刷新；WPA3 首次连接、企业 802.1X 与 WEP 明确提示使用 Windows 设置。进入子页时锁定主面板高度，列表区内部滚动，底部操作贴底。**声音输出子页**：音量滑杆右侧箭头进入，列出 Core Audio 活动播放设备并标记当前默认输出，点击设备切换默认输出，底部提供「声音设置 / 刷新」；空列表或系统不支持时如实提示。**电源与电池子页**：磁贴或底部电池状态进入，展示真实电池电量/充电/预计剩余时间与 `powercfg` 电源方案列表，点击方案切换活动方案，底部提供「电源与电池设置 / 刷新」；两子页视觉对齐原型 v14（卡片式设备/方案行、当前项勾选圆标、电量概览绿色图标与状态 chip）。**音量混合器**：音量滑杆下方提供可折叠「音量混合器 · 按应用」入口，展开后列出默认输出设备上正在占用音频的应用会话（按应用合并，排除系统声音与 Task Dock 自身），每条显示应用名与 0-100 滑杆，拖动松手即写入系统音量；无会话或不可用时如实提示并支持重试。另有亮度/音量滑杆、飞行模式与「电源与电池」入口及所有设置。
- **共享浮层**（`desktop-shell-menu`，可聚焦、失焦自动收起）：承载开始菜单、快速设置、日历通知、托盘面板、蓝牙设备、系统资源、天气面板与输入法面板；按面板锚点（开始菜单居中、天气左锚、其余右锚）动态定位。
- **输入法面板**（共享浮层 `ime`，独立 300px 面板）：展示目标应用当前输入法（语言徽标 + 本地化布局名）、**输入模式三段开关**（中/英、全/半角、中文/英文标点，来自前台窗口真实 IME 转换模式，点击翻转后按后端返回状态更新）与系统已安装输入法列表，标明当前项；点击其他布局切换目标应用输入法（异步请求后乐观高亮并回读确认，每 2 秒刷新一次，切换在途时不覆盖乐观状态）；读取失败/无可用目标窗口时如实提示，底部提供「语言与区域设置」入口；候选词经 IMM32 读取真实组合串与候选列表并高亮当前项，TSF 输入法 / 无输入上下文时如实降级，不伪造候选词。
- **开始菜单**：620px 双栏拟态液态玻璃面板——搜索框（拼音首字母/英文/分类）、已固定 4 列网格（**来源为 Windows 任务栏固定应用**：经 Explorer 任务栏固定列表（`CLSID_TaskbandPin` → `IPinnedList3::EnumObjects`）读取原生任务栏真实固定项——含 `TaskBar\*.lnk`、`ImplicitAppShortcuts\<hash>\*.lnk` 与 UWP / MSIX 打包应用（AUMID），顺序即原生任务栏从左到右的顺序，数量与 Windows 固定项一致、不截断；COM 不可用时回退读取 `%APPDATA%\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\*.lnk`；未匹配 Task Dock 应用库的固定项以 `winpin:` 合成项保留（快捷方式用文件名 / 相对路径 key，打包应用用 AUMID）并可直接搜索/启动，系统内置项显示中文名「文件资源管理器 / 任务管理器」，检索键含原文、紧凑英文名、首字母缩写与 `vscode` 等常见别名）、最近使用前 4、提示卡、搜索全宽结果（↑↓ / Enter / Esc）、底部账户区（Windows 用户名 + 打开 `ms-settings:yourinfo`）与电源菜单（锁定 / 睡眠 / 关机 / 重启，真实系统调用）。**全量应用索引**：`desktop_shell_installed_apps` 复用 `navigation::app_discovery`（开始菜单快捷方式 / 注册表 / UWP / 常用路径，进程内 5 分钟缓存）为「全部应用」视图与搜索补充未入库应用（排除 `advanced` 卸载/安装例程等项），按显示名排序、按 exe 路径/显示名与固定项及应用库目标去重；`installed:` 条目点击后由后端按当前索引复核 app_key 再启动（Win32 走 exe + 参数，UWP 走 `explorer.exe shell:AppsFolder\<AUMID>`），真实图标经 `nav_app_icon(app_key)` 提取。每次打开菜单都会重新读取 Windows 固定项与已安装索引，常驻 Dock 每 4 秒同步固定项（后端按 TaskBar / ImplicitAppShortcuts 目录签名与 `Taskband\Favorites` 值缓存，签名未变化时短期缓存：完整来源最多 30 秒、部分来源最多 5 秒，显式排序保存须强制回读）；Dock 固定磁贴取同一列表全部固定项（不截断，超出可视宽度横向滚动）；任务栏固定目录不可用时回退到应用库收藏（前 12）。**Task Dock 内容搜索**：输入关键词时除本地应用过滤外，防抖调用 `global_search` 搜索任务、剪贴板、收集箱、暂存架、笔记、工作现场、规划、知识、Agent 与生活记录 10 类内容（每类最多 3 条，排除 apps 与 components）；结果按「应用」与各内容分类分组展示，分组标题显示命中数，超出时标注「还有更多」；结果区固定最大高度内部滚动，应用与内容合并为统一 ↑↓ / Enter 列表，内容结果打开并聚焦主工作台对应条目，不支持的类型与打开失败在菜单内明确提示。**筛选与最近搜索**：内容命中非空时在结果区上方显示「全部 + 各命中分类」标签（横向滚动），选择分类后仅显示该分类内容行并隐藏应用分组，键盘选择重置到首行、焦点回到搜索框；切换关键词或重新打开菜单时回到「全部」。主页右栏展示持久化「最近搜索」标签（最多 8 条），点击复用关键词并聚焦搜索框、支持「清除」；仅在搜索状态下成功启动应用或打开内容结果时记录。**拖拽重排与右键菜单**：固定网格按住拖动超过 6px 进入重排（拖动项跟手浮起、邻位实时让位、松手回弹落位；Esc 或 pointercancel 取消；松手后 60ms 内抑制 click 防止误触启动），松手调用 `desktop_shell_set_start_pinned_order` 保存独立顺序（完整可见集合与修订快照，最多 64 项、单项 id 最多 300 字符；不静默截断或去重后写入），`desktop_shell_apps` 返回 `pinned` 时应用该顺序，与 Dock 顺序互不影响；右键固定项弹出玻璃菜单，提供「打开文件位置」（`explorer /select` 定位 exe 或快捷方式）、「以管理员身份运行」（`ShellExecuteW runas`，由系统弹出 UAC）、「固定到任务栏 / 从任务栏取消固定」与「卸载」（二次确认），后端经 `desktop_shell_app_action` 按 `target_id` 从应用清单/任务栏固定目录解析路径并校验动作白名单；固定 / 取消固定 / 卸载按 Shell 动词 → `IPinnedList3` / 卸载注册表回退执行并回读校验，受当前 Windows 版本限制时如实提示到系统开始菜单或任务栏右键操作。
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
├─ app_actions.rs 开始菜单固定项右键动作：按 target_id 解析路径、打开文件位置 / 管理员启动 / 固定·取消固定任务栏 / 卸载（含动作白名单与固定列表回读校验单测）
├─ app_actions/native_pins.rs 原生固定操作的可信来源、精确身份、提交状态与只读回读核验（合成执行器与内存数据库测试）
├─ shell_verbs.rs Shell 动词、独立 STA 严格固定项启动信息读取、卸载注册表回退、独占暂存快捷方式及 IPinnedList3 请求提交（含纯字段和暂存清理策略单测）
├─ taskbar_pins.rs 经 IPinnedList3::EnumObjects 读取原生任务栏固定列表（.lnk / 隐式快捷方式 / UWP AUMID），解析目标 exe 与按 key 启动
├─ running.rs    Toolhelp 进程快照 + 前台窗口进程，exe 词干匹配
├─ metrics.rs    电池 / 内存 / 固定磁盘 / 蓝牙设备电量（SetupAPI 设备属性）/ Wi‑Fi SSID / 输入法布局
├─ ime.rs        已安装键盘布局枚举（含本地化名称解析）、前台窗口当前输入法、输入法切换、转换模式与 IMM32 候选词读取（含纯函数单测）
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
├─ pinyin_keys.rs 拼音首字母与全拼（音乐/音樂词组明确读 yinyue；其它词默认字库读音）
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
| `desktop_shell_apps` / `desktop_shell_launch` | — / `targetId`, `expectedPanelSession?: string`（应用列表含来源及两个表面的排序快照） | 壳层通用窗口；仅共享菜单窗口携真实当前会话才可在成功启动后自动收起 |
| `desktop_shell_set_dock_order` | `order: string[]`, `snapshot: PinOrderSnapshot` | `desktop-shell-dock`；返回 `PinOrderReceipt`，校验真实集合与修订 |
| `desktop_shell_set_start_pinned_order` | `order: string[]`, `snapshot: PinOrderSnapshot` | `desktop-shell-menu`；返回 `PinOrderReceipt`，与 Dock 顺序独立 |
| `desktop_shell_app_action` | `targetId: string`, `action: "open_location" \| "run_as_admin" \| "pin_taskbar" \| "unpin_taskbar" \| "uninstall"` | 四个壳层窗口（异步 `spawn_blocking`，后端按 `target_id` 解析路径，拒绝任意命令） |
| `desktop_shell_close_app_windows` | `targetId`, `hwnd?: number \| null`（`null` 关闭全部窗口） | `desktop-shell-dock`（关闭后广播 `desktop-shell://apps-changed`） |
| `desktop_shell_ime_state` / `desktop_shell_set_ime_layout` | — / `hkl: string`（必须来自 `ime_state` 列表） | 四个壳层窗口（输入法独立面板读取布局、候选词与切换前台窗口输入法） |
| `desktop_shell_bluetooth_list` / `desktop_shell_bluetooth_pair` / `desktop_shell_bluetooth_set_connected` / `desktop_shell_bluetooth_unpair` | `id` 必须来自列表 / `connected: boolean` | 四个壳层窗口（异步 `spawn_blocking`，真实枚举、配对、经典蓝牙连接 / 断开与取消配对） |
| `desktop_shell_taskview_windows` / `desktop_shell_taskview_activate` / `desktop_shell_taskview_close_window` / `desktop_shell_taskview_desktop_action` / `desktop_shell_taskview_move_window_to_next_desktop` | — / `hwnd` / `action: prev\|next\|new\|close_current` / `hwnd` | 任务视图窗口（虚拟桌面动作先收起任务视图再发系统快捷键；跨进程窗口移动按系统限制如实提示） |
| `desktop_shell_audio_state` / `desktop_shell_set_audio_output` | — / `id: string`（必须来自 `audio_state` 列表） | 四个壳层窗口（快速设置声音输出子页枚举/切换默认播放设备） |
| `desktop_shell_power_state` / `desktop_shell_set_power_plan` | — / `id: string`（GUID，必须来自 `power_state` 列表） | 四个壳层窗口（快速设置电源与电池子页枚举/切换电源方案） |
| `desktop_shell_open_menu` / `desktop_shell_close_menu` | `focusSearch?` / `expectedPanelSession?: string` | 三岛（close 全部壳层窗口；有 token 条件收起，无 token 保持即时手动收起） |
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

事件：`desktop-shell://panel` `{ panel, open, reason, focusSearch?, sessionId, transitionSeq }`（v2 主事件）；`desktop-shell://menu-visibility` `{ open, reason, focusSearch?, sessionId, transitionSeq }`（兼容首版）；`desktop-shell://apps-changed`；`desktop-shell://notification-banner` `{ items }`（权威横幅队列快照）；`desktop-shell://notification-focus` `{ key }`（点击横幅后定位通知）；`desktop-shell://notifications-changed` `{ unread }`（统一未读数变化）；设置变更沿用 `settings-changed`。

动态 label `desktop-shell-secondary-<index>` 的副屏任务栏窗口可调用全部壳层/岛屿通用命令（`status / apps / launch / open_menu / toggle_panel / system_action` 等），不可调用设置页专属命令；`open_menu / toggle_panel` 按来源窗口 label 把共享浮层锚定到对应副屏，`desktop_shell_backdrop` 对副屏返回 `None`（副屏任务栏使用 CSS 玻璃渐变）。

**浮层焦点与收起**：`open_panel` 先定位当前面板尺寸/锚点再 `show`，置前操作在主线程执行（`ShowWindow / BringWindowToTop / SetForegroundWindow / SetFocus`，不使用可能耦合其它进程消息队列的 AttachThreadInput）；前台轮询每 120ms，260ms 宽限，观察到本会话成为前台后失焦即条件收起，1.2s 从未获得前台同样收起；`Focused(false)` 与 WebView `blur` 兜底；Esc 优先收起电源菜单再收起面板。
**共享浮层会话 R11**：状态 `active_panel_session: string|null`、`panel_transition_seq: string` 与上述事件的 `sessionId`（打开为当前、关闭为被关闭会话）、`transitionSeq`（十进制单调转移序号）来自同一 STATE 锁快照。新面板、同面板跨屏迁移、关闭后重开均有新会话；同面板同屏纯聚焦保留会话。已过期状态/事件按转移序号忽略。启动只有真实 `NavigationResult.success=true`、发起窗口为共享菜单且回传 `expectedPanelSession` 在开始/结束两次仍为当前会话才自动收起；失败保留原错误展示上下文，无 token 旧调用及 Dock/副屏启动不猜测要关闭的浮层。异步打开内容/网页后的收起同样须回传原 token；过期或非法 token 安全无操作并返回实际当前状态。即时手动关闭无 token 保持原有行为。关闭状态在同一锁内核验，排队 hide/置前在主线程执行前再次检查世代，既有失焦检查也只影响原观察会话；不持 STATE 锁跨系统窗口调用。R11 验收先用真实模块状态与合成调度验证；原生窗口并发和真实桌面交互仍需独立安全环境验收。

**壁纸快照**：`backdrop.rs` 在启用时抓取三块区域 PNG（天气 158×56 左对齐、Dock 800×56 居中、托盘 620×56 右对齐）；抓取前用 `DwmFlush` 等约 360ms 让刚隐藏原生任务栏后的壁纸重绘完成，避免把旧任务栏残留像素抓进快照。若抓取时前台窗口仍遮住桌面、结果出现大块纯黑/纯白，后端判定快照无效并删除旧文件，前端 `useShellBackdrop` 同样会校验并回退到无快照路径（不把灰底快照铺进胶囊）。三岛 Tauri 窗口比胶囊可视矩形大一圈透明安全边距（顶/外 24 DIP、底 8 DIP、贴屏边 12 DIP，见 `geometry::ISLAND_SHADOW_*` 与 `.ds-*-window` padding），避免窗口矩形裁切胶囊内容。三岛胶囊（`.ds-island`）按 v31 透明高亮液态玻璃实现：无模糊、无乳白底、无噪点，仅保留薄染色层（`.ds-island-tint`，深色约 16% / 浅色约 10%，随透明度滑杆缩放）、1.5px 亮白/冷色镜缘（`--ds-island-rim`）与锐利高光层（`.ds-liquid-sheen`：左上受光、顶部亮边、固定斜向反光、指针跟随亮点与慢速扫过折光带）。有快照时 `IslandGlass` 在胶囊内渲染快照副本（Dock 800×56 居中、托盘 620×56 右对齐、天气铺满），由 `liquidLens.ts` 生成圆角矩形 SDF 位移贴图并用内联 SVG `feImage + 3×feDisplacementMap + feColorMatrix` 做边缘折射与窄色散（不依赖 `backdrop-filter: url()`）；无快照时透明窗口直接透出真实桌面，仅叠薄染色与高光。浮层 / 菜单 / 面板仍使用近不透明主题渐变 + 镜面描边/高光带。

### 设置与持久化

- 胶囊快捷入口（2026-12-19）：分类胶囊新增「桌面」面板（`src/components/capsule/DesktopLite.tsx` + `DesktopLite.useDesktop.ts`），直接提供任务栏（桌面壳层）与桌面层（桌面上的胶囊）的状态回读、启用前面板内确认、Win 键唤起开关、恢复原生任务栏与桌面层隐身/显示；底栏「窗口与快捷键」打开工作台完整设置页。入口元数据在 `src/lib/desktopNavEntry.ts`（默认上轨，原轨道槽位满 7 个后文件工作区/手机互传收进「更多」）。

- `desktop_shell_enabled`（默认 `false`）：期望状态，下次启动自动恢复；运行时只走 `desktop_shell_set_enabled` 单一入口。
- `desktop_shell_win_key`（默认 `true`）：是否安装 Win 键钩子；`update_settings` 直接调用 `desktop_shell::apply_win_key_setting`。
- 固定项排序 R10（`desktop_shell/pin_order.rs`）：`desktop_shell_apps` 返回 `pin_source`、`dock_order_snapshot`、`start_order_snapshot`。来源为 `shell_complete`（仅正常结束且未遗漏/折叠的真实枚举，只有此来源的空列表表示 Windows 无固定项）、`shell_partial`、`directory_partial`（仅 .lnk 目录回退）、`library_fallback`（真实应用库收藏前 12，独立范围）、`unknown`。部分、未知、损坏记录、非法或超限集合只读。完整原生非空及明确库收藏可见集合方可提交排序，原生与库收藏不是同一个列表。快照包含 `source`、字典序精确可见 `active_ids`、不透明 `revision`、`can_reorder`；成功回执 `{ snapshot, order }` 仅含确认的可见顺序。每次保存在原生强制只读扫描后，复用数据库真实应用库查询及单 writer 事务重新校验来源、可见集合、修订，拒绝旧回执、缺项、重复或无效/超长 id（64 项 / 300 字符上限），无部分写入，不改变 Windows 任务栏。
- 排序私有持久键 `desktop_shell_dock_order_native_v2`、`desktop_shell_dock_order_fallback_v2`、`desktop_shell_start_pinned_order_native_v2`、`desktop_shell_start_pinned_order_fallback_v2` 各自独立，版本记录含 generation 与完整历史序列；通过上述 IPC 写入，不加入公共设置白名单。旧 `desktop_shell_dock_order` 与 `desktop_shell_start_pinned_order` 原样保留，不自动迁移；首次明确拖拽以当前确证的旧身份投影生成新域，暂不可见的确认历史仍保留（只替换活跃槽，保留休眠槽）。无法确认来源的旧记录保持在原始键，不猜身份。本次不改变已有 target_id、启动、右键、最近使用或备份契约。
- 原生固定动作 R13（`desktop_shell_app_action` 返回类型仍为 bool）：库收藏回退与展示 `is_pinned` 不是 Windows 固定状态证据。只有强制真实 `shell_complete` 枚举，以及可唯一核实的原生 key 或真实普通应用启动身份才允许变更；部分/未知来源、未解析/歧义元数据、自定义且不可保留的启动配置、未知安装索引身份均拒绝提交。精确 `.lnk` 取消固定不退化成同名 exe；无参数、无自定义 cwd 的默认启动允许空/程序父目录等价的唯一原生匹配，显式 cwd 严格保留。固定/取消固定只有强制完整回读确认新唯一固定项出现/指定原生 key 消失时才返回 true；命令已尝试或系统接受但状态未确认，返回检查/刷新提示，不自动再发变更请求。进程内单飞保护不代表可隔离 Explorer/其他进程的并发。严格 STA 解析保留原始参数和工作目录、不将读取失败或合成展示值当成操作身份。固定回退使用应用自有独占 UUID 暂存子目录，仅明确未尝试提交时允许清理该次暂存件；已尝试/已接受/未知均保留，当前无可信外部引用查询，不自动回收。前端契约：只在完整原生来源加精确 pinned ID 成员确认已固定；库普通应用可提交待核实固定意图，安装索引/部分/回退/未知/读失败禁止原生动作，错误后只读刷新而非重复变更。实际 Windows 固定 COM/Explorer 引用与同步行为仍需隔离真机验收；不扩展既有 ID、排序或启动契约。
- 会话标记 `<data_dir>/desktop-shell.session`、快照 `desktop-shell-backdrop*.png`（临时文件，不进备份）。

## 3. 数据与真实系统边界

- **蓝牙设备电量**：SetupAPI 枚举 Bluetooth 类在场设备，读设备属性 `{104EA319-6EE2-4701-BD47-8DDBF425BBE5}` pid 2；仅设备上报时显示数值，否则提示不支持。经典蓝牙连接 / 断开仅在已配对且传输为 `classic` 时开放（`BluetoothEnumerateInstalledServices` + `BluetoothSetServiceState` 启停服务，再按 WinRT `ConnectionStatus` 回读真实状态）；BLE 设备由使用它的应用按需建立连接，返回明确拒绝并说明原因。
- **输入法候选词**：`ImeCandidateState` 经 IMM32 `ImmGetContext` / `ImmGetCompositionStringW(GCS_COMPSTR)` / `ImmGetCandidateListW` 读取前台窗口真实组合串、候选词与当前高亮索引（偏移越界夹紧）；无目标窗口、无输入上下文、TSF 输入法不暴露 IMM 候选列表时 `available=false` 并给出原因，不伪造候选词。
- **磁盘 / 内存**：`GlobalMemoryStatusEx` + `GetLogicalDriveStringsW/GetDriveTypeW/GetDiskFreeSpaceExW`。
- **电池 / 网络**：`GetSystemPowerStatus`、WLAN API 当前连接 SSID（失败降级已连接/未连接）。
- **音量 / 亮度**：WinMM 默认输出、Dxva2 主显示器亮度（动态加载，失败返回 null 禁用滑杆）。
- **日历 / 通知**：`tasks.due_at` 当月任务与 `notification_history` 未读通知；「全部清除」仅标记已读，不删除历史。
- **通知中心与横幅**：`notification_monitor` 在壳层启用期间每 1.5 秒读取 Windows 系统通知（仅 `PermissionState::Allowed` 时，经既有 `notifications::list_system` 镜像）与 `notification_history` 未读（最多取 20 条用于增量比较），首次观察各来源只建基线，不把历史通知补弹为横幅；此后仅新增 key 入队（`sys-<id>` / `td-<id>`，同一来源最多 6 条，按 `created_at`、key 排序，超出淘汰最旧）。Task Dock `kind="focus"` 的来源标签为「专注」，其他为「Task Dock」，系统通知空应用名回退「系统通知」。托盘与通知中心未读数 = `notification_history` 未读数 + 最近一次成功读取的系统通知数；`desktop_shell_notification_center` 与系统通知清除命令会刷新缓存并广播统一未读数。横幅窗口固定主屏右下（卡片底边高于 64 DIP 工作区预留条带），忽略 / 关闭 / 自动收起仅移除队列项，不修改通知已读状态；「查看」通过 `open_panel_from(Cal, "notification-banner")` 打开共享浮层的日历通知面板，面板订阅定位事件或挂载时消费 `take_focus` 并滚动高亮 1.4 秒。专注卡直接调用既有 `focus_*` 命令并订阅 `focus-changed` / `focus-completed` / `focus-sedentary`，面板关闭后后端会话继续，完成时写入的 `notification_history` 经增量跟踪触发横幅。
- **天气**：Open-Meteo + ipapi.co 定位（超时 4s，缓存 15 分钟，离线回退占位）。
- **快速设置详情**：Wi‑Fi 子页通过 Windows 原生 WLAN API 枚举可用网络与当前连接（`wlanSignalQuality`、`dot11DefaultAuthAlgorithm`、`HAS_PROFILE`/`CONNECTED` 标志），按 SSID 去重排序；已保存/开放网络直接 `WlanConnect`，WPA/WPA2‑Personal 新网络用 `WlanSetProfile` 创建配置（per-user 失败回退默认）后连接并轮询当前连接至多 10 秒；WPA3 首次连接、企业 802.1X 与 WEP 返回明确降级文案，不伪造连接结果。蓝牙子页复用 SetupAPI 电量设备列表；独立蓝牙面板（托盘右键「蓝牙设备」等入口）另有真实设备配对区：已配对快速列表 / 主动扫描附近设备 / 配对与取消配对（由系统状态码决定结果），不伪造扫描与配对结果。声音输出子页只列活动渲染端点，切换默认设备使用 raw COM `IPolicyConfig::SetDefaultEndpoint`（vtable 槽位 13，失败返回 HRESULT，不伪造切换成功）；设备无友好名称时回退「输出设备 N」。电源子页解析 `powercfg /list` 的 GUID、括号内本地化方案名与 `*` 活动标记，切换前校验 GUID 必须存在于当前方案列表；节电模式与电池百分比阈值仍由 Windows 设置管理。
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
- Dock 溢出菜单：前端 `dockModel.test.ts` 覆盖 8 固定位/溢出项与未固定运行中应用拆分；`shell-windows.test.tsx`（联合渲染 `Dock` 与 `DockPop` 并用内存事件总线模拟 `dockpop-spec/hover/dismiss`）覆盖超过 8 项收进独立弹层溢出菜单、数量角标、点击启动与 Esc 关闭、溢出项右键跳转列表、溢出存在时拖拽仍提交包含溢出项的完整固定顺序，以及悬停窗口预览在 dockpop 渲染且不扩高 Dock 本地舞台、点击窗口聚焦收起、tooltip 视图保持鼠标穿透；Rust `desktop_shell::geometry::dock_pop_window_rect` 单测覆盖多 DPI 下弹层窗宽度/中心与贴胶囊顶边不遮挡，`dock_pop_window_rect_at` 覆盖弹层固定高度/预览与气泡容量/不覆盖胶囊、`dock_window_rect_at` 覆盖主窗底边锚定与同指标稳定；真机溢出定位/列表滚动/跳转列表、点击「更多」及划过 Dock 图标时任务栏零跳动按验收清单第 15 项复核。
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
17. 任务栏外观设置：设置页「外观」拖动透明度滑杆时三岛薄染色实时变化，拖动圆角滑杆时菜单 / 面板 / 横幅 / 开始菜单右键菜单实时变化，松手后重开设置页与重启壳层仍保持；三岛胶囊使用 v31 透明高亮液态玻璃（无模糊、薄染色、1.5px 亮白镜缘、快照边缘折射/色散；Dock 靠左 / 靠右或无快照时透明直透桌面 + 薄染色高光）；指针在三岛上移动时镜面高光跟随（离开以 240ms 缓动回到默认位置，不瞬移闪动）；Dock 应用磁贴 / 任务视图 / 更多 / 搜索、托盘按钮与预览卡 / 跳转列表 / 溢出菜单 / 天气 AQI / 副屏任务栏悬停显示自绘深色气泡提示（`data-tip`，壳层已无原生 `title` 提示，不再出现系统原生 tooltip；运行中应用的悬停预览先于气泡出现）；开始菜单、各面板、任务视图与通知横幅的截断文本 / 图标按钮同样显示主题气泡（`FloatingTooltip`，视口内自动上下翻转并夹紧）；关闭 Dock 波浪开关后 Dock 图标悬停不再放大，调整强度后最大放大随之变化；「恢复默认」恢复默认值并广播到所有壳层窗口；保存失败时回滚并提示。副任务栏不随透明度 / 模糊变化。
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
- 开始菜单固定项重排只影响 Task Dock 开始菜单的展示顺序（`desktop_shell_start_pinned_order`），不修改 Windows 任务栏固定目录或原生开始菜单顺序。右键菜单已接入「固定到任务栏 / 从任务栏取消固定 / 卸载」：优先调用 Shell 动词，仅明确不存在对应动词方单次回退 `IPinnedList3::Modify`；R13 对固定与取消固定都要求可信完整原生回读，不把系统接受或未知回读当成功。但此前在本机 Windows 11 23H2（22631，UBR 5335）上 `IPinnedList3::Modify` 返回 `S_OK` 却无实际效果，WinRT `TaskbarManager` 因 LAF 返回 `0x80070005`，因此固定 / 取消固定失败时如实提示到 Windows 开始菜单 / 系统任务栏右键操作，不把 `S_OK` 当成功；卸载优先 Shell 动词并回退卸载注册表命令，真实卸载动作未对用户安装的应用执行验收。管理员启动会触发 UAC，取消授权或路径解析失败时在菜单错误条如实提示；`explorer /select` 定位快捷方式/可执行文件的行为需在 Windows 11 真机复核。
- Dock 固定项溢出菜单仅按桌面 8 个固定位切分（不做窄屏动态 4/5/6 容量），超出 8 个的固定项按当前保存顺序进入溢出菜单；拖拽只在主区前 8 个固定位之间进行，溢出项不可直接拖拽但保留相对顺序；溢出菜单内右键复用主区跳转列表，不提供 Windows 11 不支持的取消固定/固定操作。浮层高度上限与溢出菜单列表内部滚动行为需按验收清单第 15 项在 Windows 11 真机复核。
- 任务栏与托盘右键菜单的「自动隐藏」已接入真实实现（见 §7.3），其余系统项不伪造；Wi‑Fi 子页、音量混合器、蓝牙/电源子页直达通过同源 `localStorage` 快速设置意图 + `desktop_shell_open_panel` 完成，若共享浮层打开失败或用户在其他窗口写入意图可能被覆盖；托盘舞台高度上限放宽到 460 DIP，右键菜单定位、从托盘窗口向上扩展及真实系统设置/任务管理器启动需按验收清单第 16 项在 Windows 11 真机复核。
- 浮层窗口标签仍为 `desktop-shell-menu`（历史兼容），实际语义已是共享浮层。
- 通知横幅窗口固定主屏右下，不随副屏任务栏复制；系统通知横幅依赖 Windows 通知访问授权，未打包或未授权的开发实例只显示 Task Dock 通知（含专注完成）；监控为 1.5 秒轮询，首次启动/重新启用时不补弹既有历史，同一来源瞬时超过 6 条只保留最新 6 条；未实现演示通知，真实系统通知与专注完成横幅须在打包后的 Windows 11 环境按验收清单第 13 项复核。
- 媒体卡展示当前会话的标题/艺术家/专辑/封面/来源与进度，多会话时显示应用切换条；部分应用不提供封面缩略图时回退音符占位图。同一来源应用只保留一个会话（按 AUMID 去重），会话切换条最多列出 8 个会话；来源应用名称由前端按 AUMID 常见映射生成（未知时回退可执行名）。媒体应用不支持的动作（如不可跳转、不可切歌）对应按钮禁用或进度条只读；真实 Windows GSMTC 与全量应用启动真机行为需按验收清单复核。
- 工作区占位与第三方任务栏工具可能相互覆盖：宿主窗口每秒校正并尊重保存原值；恢复时写回启用前工作区。多显示器副任务栏不改副屏工作区，仅覆盖 Explorer 为副屏任务栏预留的底部条带；副屏没有预留条带（无任务栏/自动隐藏/竖直任务栏）时不生成副任务栏。启用期间 `secondary_watch` 独立隐藏窗口监听 `TaskbarCreated` / `WM_DISPLAYCHANGE` 并以 1 秒定时兜底：副屏拓扑变化时销毁并重建副屏任务栏，Explorer 重启时只刷新并隐去新的原生副任务栏句柄，协调失败限频告警并在下次事件重试；预览期间协调器暂停，退出预览立即补一次协调。真实多屏热插拔、DPI 变化与 Explorer 重启自动恢复受当前单屏环境限制未真机验证，按验收清单第 7 项在双屏机器复核。

## 7. 原型接入（2026-12-20）：外观设置、独立搜索面板、自动隐藏、任务视图

按 `output/taskbar-beautify.html`（v15）接入任务栏尚未落地的能力，均沿用既有 `application_settings` 版本化 JSON 与窗口白名单（不建表、不加迁移）；文案分域 `src/locales/{zh-CN,en-US}/desktop-shell-{appearance,searchpanel,autohide,taskview}.ts`。

### 7.1 外观设置

- 设置键 `desktop_shell_appearance`：`{version:1, clarity:82, blur:38, radius:20, wave_enabled:true, wave_gain:46, dock_position:"center"}`，写入前 clamp（clarity 25–100、blur 10–64、radius 12–30、wave_gain 20–70，`dock_position` 仅接受 `center/left/right`，非法/缺失回 `center`）；缺失 / 损坏逐项回默认。
- 命令：`desktop_shell_appearance_get`（壳层窗口 + 设置页可读）、`desktop_shell_set_appearance`（仅设置页可写，落库后广播 `desktop-shell://appearance`）。
- 前端：`shellAppearanceModel.ts`（`normalizeAppearance` / `appearanceFromJson` / `alphaFromClarity`）、`useShellAppearance.ts`（模块单例，写 `<html data-shell-appearance>` 与 CSS 变量 `--ds-glass-clarity/blur/radius/alpha`、`--ds-wave-enabled/gain`，订阅广播）、`desktop-shell-appearance.css`、设置页 `DesktopShellAppearanceSection.tsx`（玻璃质感 3 滑杆实时预览 + 400ms 防抖保存、Dock 波浪开关与强度、恢复默认，失败回滚并提示）。
- 7 个壳层入口（dock / tray / weather / menu / banner / secondary / native-return）调用 `initShellAppearance()`；`useDockWave` 新增 `enabled` / `gainPercent`，关闭时不挂监听，最大放大 = clamp(gain/100, 0.2, 0.7)。
- 覆盖范围：三岛透明高亮液态玻璃（`desktop-shell.css` + `IslandGlass.tsx` + `liquidLens.ts`，对应原型 v31）：薄染色不透明度按 `(100 - clarity) / 100 * 0.6` 映射（默认 82 → 0.108；浅色直接用作白底 alpha，深色 ×1.48 约 0.16），有壁纸快照时经 SVG 圆角矩形位移贴图做边缘折射与窄色散且全程无 blur，无快照时透明窗口直透桌面；三岛固定胶囊圆角（999px），面板 / 菜单 / 横幅 / 开始菜单右键菜单仍使用 `--ds-glass-radius`（默认 20px）；三岛指针镜面高光（`useGlassSpotlight` 写 `--gx/--gy`，对应原型 `.island` pointermove；指针离开胶囊时以 240ms 缓动回默认位置后再移除变量，避免瞬移闪动）；按钮 / Dock 磁贴 / 开始钮改为扁平悬停与按下反馈（无渐变高光、投影与图标上浮），真实应用图标取消 drop-shadow；壳层 `data-tip` 主题气泡（浮岛 / 弹层走 `useIslandTooltip` 舞台内绝对定位，开始菜单 / 面板 / 任务视图 / 通知横幅走 `FloatingTooltip` 视口级 fixed 翻转夹紧，共用 `.ds-island-tip` 外观）；菜单 / 面板 / 横幅 / 开始菜单右键菜单容器圆角。**未覆盖**：副任务栏 `.ds2-bar` 为贴边不透明渐变、不采样快照，清晰度 / 模糊不映射；共享浮层面板底色仍为近不透明渐变；模糊强度滑杆不再作用于三岛（v31 使用折射而非背景模糊），仅保留持久化字段与横幅背景模糊兼容。

- Dock 位置（原型「任务栏布局 · Dock 位置」）：设置页「任务栏外观」新增三段选择（居中 / 靠左 / 靠右，点击即时保存并广播）。`geometry::dock_pill_rect` / `dock_window_rect_at` / `dock_pop_window_rect_at` 纯函数计算位置：`center` 居中；`left` 位于天气岛右缘 + `DOCK_SIDE_GAP`（8 DIP）；`right` 位于托盘岛左缘 − `DOCK_SIDE_GAP`，并夹在主屏左右 `SIDE_GAP` 内；Dock 弹层（溢出菜单 / 跳转列表）跟随胶囊同列。`desktop_shell_set_appearance` 保存后调用 `windows::refresh_dock_position` 重排 Dock 与弹层窗口；天气岛 / 托盘岛宽度上报变化时同步重排。靠左 / 靠右时 Dock 不使用按屏幕中心抓取的壁纸快照（`desktop_shell_backdrop` 返回 `None`，前端按 `html[data-dock-position]` 隐藏 `.ds-dock-pill .ds-island-refract`），回退到透明窗口薄染色 + 高光；自动隐藏按真实窗口矩形判定，随新位置自动生效。

### 7.2 Dock 独立搜索面板

- `menu.rs` 新增 `PanelKind::Search`（锚点居中，`SEARCH_PANEL_SIZE = (700, 564)`，见 `geometry.rs`）；Dock 与副任务栏搜索按钮改为 `desktopShellOpenPanel("search")`，开始菜单按钮行为不变；`FlyoutApp` 新增 `case "search"` 渲染 `panels/SearchPanel.tsx`（容器）+ `panels/search/{searchLabels.ts,SearchHomeView.tsx,SearchResultsView.tsx,SearchPreviewPane.tsx}` + `searchPanelModel.ts` + `desktop-shell-search-panel.css`。
- 空态：最近搜索（复用 `desktop_shell_search_history` / `record_search` / `clear_search_history`，最多 8 条，无历史不显示）、推荐应用（pinned 前 6）、最近文件（桌面文件按修改时间倒序前 6）、快捷操作（任务栏设置、声音输出 / 电源与电池 / Wi‑Fi 经 `quickPanelIntent` 直达快速设置子页、锁定桌面、任务管理器、所有设置）。
- 搜索：应用（`data.all` + 已安装应用索引，复用开始菜单 `filterApps`）、桌面文件（经新命令 `desktop_shell_desktop_files`，仅共享浮层窗口，内部复用 `desktop_layer::desktop_files::collect_desktop_files`）、Task Dock 内容（`useStartMenuSearch` 180ms 防抖，每类 3 条，按 `planSearchOpen` 映射 `open_in_workbench`，不支持类型如实提示）、快捷操作；本地多 token AND、大小写不敏感；范围标签 全部 / 应用 / 文件 / 内容 / 操作（命中为 0 禁用）。
- 键盘 ↑↓ 跨分组合并循环、Enter 打开、Esc 先清空关键词再关闭（共享浮层窗口级 Esc 尊重面板已 `preventDefault` 的消费标记，搜索面板清空关键词时不会连带关闭面板）；右侧预览栏（≤640px 隐藏）；桌面文件走 `fs_open`；仅在成功启动应用、打开文件 / 内容或网页搜索打开成功后调用 `record_search`，快捷操作不记历史；输入关键词后「全部」范围末尾追加「网页搜索」行（Bing，系统默认浏览器打开），不以自绘页面模拟搜索结果。`shell-windows.test.tsx` 仅更新搜索按钮一处断言。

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
- 限制（2026-12-21 更新）：任务视图底部已新增虚拟桌面动作条（见 §7.5），只转发系统快捷键而不展示伪造的桌面数量 / 索引；「移动窗口到下一桌面」由 `next_virtual_desktop_id` 从虚拟桌面注册表求下一桌面 GUID 并调用公开 COM `IVirtualDesktopManager::MoveWindowToDesktop`，但公开接口只允许移动调用进程自己的窗口，对其他进程窗口必返回 `E_ACCESSDENIED (0x80070005)`（本机 Win11 23H2 实测，同桌面目标亦然；任务视图列出的均为其他进程窗口），因此跨进程窗口在调用前即返回「Windows 仅允许应用移动自己的窗口；请在系统任务视图（Win+Tab）中拖动该窗口到目标桌面」，按钮气泡同样提示该限制，不伪造移动成功。右键菜单「任务视图」仍走原生 Win+Tab；窗口卡片使用 `ShellAppIcon` + `exe_path` 显示真实应用图标；任务视图窗口仅覆盖主屏，副屏窗口进入同一网格；受保护 / 提权 / 部分 UWP 窗口缩略图可能为 null。

**实际验证**：
- 前端：`npx tsc --noEmit` 退出 0；`npx vitest run src/desktop-shell` 20 个文件 / 146 用例全通过；`src/components/settings/DesktopShellSection.test.tsx` + `DesktopShellAppearanceSection.test.tsx` 随 4 文件 / 32 用例通过。
- Rust：`cargo check --manifest-path src-tauri/Cargo.toml --lib` 通过；`cargo test --lib`（`desktop_shell::appearance` / `autohide` / `taskview` / `menu` / `geometry` 与 `commands::desktop_shell` 白名单用例）**未执行 · ENVIRONMENT BLOCKED**：测试目标被无关未跟踪文件 `src-tauri/src/agent_access/cli/project_update_tests.rs`（函数体未闭合）阻断编译，待其所有者补齐后复跑。
- **Dock 位置新增验证（2026-12-20）**：`geometry.rs` 新增靠左跟随天气岛 / 靠右贴托盘岛与窄屏夹紧用例（独立 `rustc --test` 运行 14/14 通过）；`shellAppearanceModel.test.ts` 覆盖默认居中、JSON 解码与非法值回退；`DesktopShellAppearanceSection.test.tsx` 覆盖三段选择默认态、点击即时保存与重复点击不重复写库；`search-panel.test.tsx` 新增共享浮层窗口内 Esc 两级关闭回归；`npx tsc --noEmit` 通过；桌面壳层 / 桌面层 / 设置区定向 Vitest 52 文件 369 用例通过；`cargo check --lib` 通过（`cargo test --lib` 仍被无关未跟踪文件 `agent_access/cli/project_update_tests.rs` 未闭合阻断，未执行）。
- **真机未执行**：外观滑杆视觉 / 波浪开关、独立搜索面板浮层定位与失焦收起、自动隐藏呼出 / 延迟 / 弹层保持、任务视图真实窗口缩略图与切换均需启用桌面壳层后在 Windows 11 真机按验收清单第 17–20 项复核。

### 7.5 原型能力核对与系统限制（2026-12-21 第二轮复核）

按 `output/taskbar-beautify.html`（v1–v16.1）逐项对照。**已补全**：蓝牙扫描 / 配对 / 取消配对 / 经典蓝牙连接断开（独立蓝牙面板，命令 `desktop_shell_bluetooth_set_connected`）、输入法中/英 · 全/半角 · 中文标点切换与 IMM32 真实候选词读取（`ImeCandidateState`）、独立搜索面板网页搜索行、接管图标视图的大中小尺寸 / 按名称·类型·日期排序 / 显示隐藏桌面图标（见 `docs/features/desktop-layer/README.md`）、任务视图虚拟桌面动作条（上一 / 下一 / 新建 / 关闭当前，转发系统快捷键）、开始菜单右键固定 / 取消固定 / 卸载（Shell 动词 + `IPinnedList3` / 卸载注册表回退）。仍受系统能力限制、不应当作无条件可用：

- **虚拟桌面移动窗口**：动作条的前四动作（上一 / 下一 / 新建 / 关闭当前）通过 `SendInput` 转发 `Win+Ctrl+←/→/D/F4`；任务视图不枚举或伪造桌面数量与当前索引。跨进程窗口「移到下一桌面」：公开 `IVirtualDesktopManager::MoveWindowToDesktop` 只允许移动调用进程自己的窗口（对其他进程返回 `0x80070005`，本机 23H2 实测；未公开 `IVirtualDesktopManagerInternal` 随 Windows 版本变化、维护风险高，不引入），任务视图列出的又都是其他进程窗口，因此界面保留按钮但在调用前返回可执行指引：请在系统任务视图（Win+Tab）中拖动该窗口到目标桌面；只有一个桌面时仍先提示桌面数量不足。`next_virtual_desktop_id` 纯函数与注册表读取保留，供自身窗口/后续系统能力复用。
- **蓝牙连接 / 断开**：仅已配对经典蓝牙开放，经 `BluetoothSetServiceState` 启停服务并回读 WinRT `ConnectionStatus`；BLE 设备由使用它的应用按需连接，不提供虚假开关；真实连接 / 断开效果依赖设备与驱动，未对真实设备执行连接验收。**2026-12-21 第三轮修复**：此前 `paired=0 / connectable=0` 与 `nearby=true` 33.6s 未返回均为真实后端缺陷（详见 §7.7）；现已修复为 14 台全部 `paired=true`、6 台经典蓝牙 `can_connect=true`，`nearby=true` 7.5s 返回。
- **输入法候选词**：IMM32 读取真实组合串与候选列表；TSF 输入法不暴露 IMM 候选列表或控制台无输入上下文时 `available=false` 并如实提示（本机探针：`available=false candidates=0 message_present=true`）；各输入法私有模式（如微软拼音/五笔内部切换）无公开统一接口，不伪造。
- **任务栏固定 / 取消固定与卸载**：本机 Win11 23H2 上 `IPinnedList3::Modify` 返回 `S_OK` 但不生效，WinRT `TaskbarManager` 受 LAF 授权限制（`0x80070005`）；固定 / 取消固定失败时返回「当前 Windows 版本限制了程序发起的任务栏固定/取消固定；请在开始菜单/系统任务栏中右键该应用选择『固定到任务栏 / 从任务栏取消固定』」，取消固定还轮询回读固定列表确认。本机探针：固定返回上述限制错误、`pin-staging` 残留 0、固定列表枚举 15 项且匹配正常。卸载 Shell 动词 / 注册表回退已实现但未实际卸载真实应用验收；`IPinnedList3::Modify` 与 WinRT LAF 限制待更高版本 Windows 复核。
- **网页搜索**：已补 Bing 网页搜索行（默认浏览器打开）；不内嵌结果列表或抓取网页摘要。
- **原型演示外壳不属产品功能**：文件资源管理器模拟窗口、贴靠布局预览、版本导引、载入本机壁纸、模拟系统设置/全屏/双屏演示态、演示通知等为原型展示外壳，产品对应实际能力由 Windows 原生窗口/系统设置/文件工作区/真实副屏任务栏承接，未逐像素复刻。

**验证（2026-12-21 第二轮）**：`npx tsc --noEmit` 退出 0；定向 Vitest `start-menu-pin-interactions.test.tsx` / `taskview-app.test.tsx` / `panels.test.tsx` 3 文件 33 用例通过（覆盖右键固定 / 取消固定 / 卸载二次确认、虚拟桌面动作与移动失败提示、输入法候选词与转换模式、蓝牙连接 / 断开 / BLE 提示）。Rust `cargo check --lib --quiet` 通过；`cargo test --lib` 仍被无关未跟踪文件 `src-tauri/src/agent_access/cli/project_update_tests.rs` 未闭合阻断编译（**ENVIRONMENT BLOCKED**，本轮新增 Rust 单测未执行）。真机探针输出见 `tmp/acceptance/desktop-shell-real-20261221/probe-output.txt`：输入法控制台无上下文降级、蓝牙枚举 14 台 / 空 id 拒绝、固定尝试返回真实系统限制且 staging 0 残留、固定列表 15 项匹配、旧版跨进程移动返回 `0x80070005`；补丁后复测 `move_guard ok=false explained=true`（返回 Win+Tab 拖动指引）。**真机 UI 验收（2026-12-21，Dev 构建）**：在真实默认桌面启动隔离 Dev 实例（独立数据目录 + WebView2 目录，Vite 1421，`task-dock.exe` sha256 `0dffe6ad…782950`），用 Playwright `connectOverCDP` 仅连接 `127.0.0.1` 执行真实鼠标 / 键盘事件，结果 **40 通过 / 0 失败 / 2 环境阻塞**（见 `tmp/acceptance/desktop-shell-real-20261221/report-latest.json`，脚本 `verify-latest.mjs`，截图 `shots-latest/`）。实测通过：壳层启用后原生任务栏隐藏与各壳层页面齐全；Dock 桌面舱入口打开 / 关闭真实桌面舱；桌面壳层设置区可见；任务视图真实 4 窗口卡片 + 底部 4 个虚拟桌面动作按钮 + 跨进程移动错误条与 `title` 指引 + Esc 关闭；输入法面板真实 2 个布局 / 三模式按钮可用 / 候选区如实降级「未提供候选列表」；蓝牙面板 14 行真实设备（含 8 台电量上报）/ 0 个连接按钮 / 空 id 拒绝；开始菜单 15 个固定项 / 226 全部应用 / 右键菜单含取消固定·打开位置·管理员运行·卸载 / 卸载内联二次确认；非法应用动作与非法虚拟桌面动作返回真实错误；全程 `pageerror=0`；结束时停用壳层、原生任务栏恢复、本轮进程退出。**ENVIRONMENT BLOCKED（2 项）**：4d 输入法中/英·全/半角·标点真实点击翻转（锁屏前台无输入上下文，仅验证按钮渲染与后端转换状态）；5d 已配对 BLE 设备拒绝经典连接（当时后端误报 `paired=0`，第三轮已修复，见 §7.7）。另未执行成功路径：真实经典蓝牙连接 / 断开（当时误报 `connectable=0`，第三轮确认 6 台可连接但只读、未执行连接）、任务栏固定 / 取消固定成功（Win11 23H2 系统限制）、真实卸载执行、跨进程虚拟桌面移动成功（公开 COM 限制）。同轮 `npx tsc --noEmit` 退出 0；定向 Vitest `src/desktop-layer` + 4 个桌面壳层测试文件 **25 文件 / 232 用例全通过**；`cargo test --lib` 仍被无关未跟踪文件 `project_update_tests.rs` 未闭合阻断（**ENVIRONMENT BLOCKED**）。

### 7.6 第二阶段补充真机验收（2026-12-21）

- 产物：`tmp/acceptance/desktop-shell-real-20261221/{verify-extra.mjs,report-extra.json,probe-bluetooth.mjs,report-bluetooth.json,report.md}`，截图 `shots-extra/`；**26 通过 / 1 失败 / 2 环境阻塞**，全程 `pageerror=0`，清理停壳/停桌面层成功、原生任务栏恢复、进程退出。
- 通过：Dock 搜索面板空态 7 个快捷操作与键入「记事」真实结果行（549ms）；任务视图 4 张真实缩略图非空白、方向键高亮切换、Esc 后 Win32 隐藏且 `active_panel=null`；设置页 Dock 位置靠左/靠右/居中真实移动窗口（Win32 `Task Dock · Dock` x 593→154/686→593）；透明度滑杆 82→78 落库并更新 `--ds-glass-clarity/alpha`、恢复默认、波浪开关双向生效；自动隐藏开关 true→false；桌面层开关关闭生效、再启用确认框取消保持关闭、确认后恢复运行并接管图标；桌面舱快速窗口内 Ctrl+A 全选 25 项、F2 重命名取消、右键菜单 Esc、加号暂存 + 托盘显示 + 移出、关闭按钮等单步交互。
- 缺陷/阻塞：① 桌面舱「新建」菜单按 Esc 连带收舱（192ms，`cabin_open=false`；`CabinNewMenu` Esc 未消费事件，详见 `docs/features/desktop-layer/README.md` §14）；② 蓝牙 `nearby=true` 附近扫描 33.6s 未返回（上一轮 >12min），应用主线程/状态命令仍响应；③ 桌面层接管图标视图交互与桌面舱长时间连续会话因锁屏 `LockApp` 环境阻塞，需解锁后复验。

### 7.7 第三轮真实缺陷修复与复验（2026-12-21）

- **桌面舱新建菜单 Esc**：已按 §14 的层级方案修复并真机复验（见 `docs/features/desktop-layer/README.md`：5 通过，新建菜单 Esc 后桌面舱保持打开 477ms）。
- **蓝牙配对状态误判**：WinRT `DeviceInformation.Pairing().IsPaired()` 对 AEP 枚举出的 14 台设备全部误报 false。现以 `HKLM\SYSTEM\CurrentControlSet\Services\BTHPORT\Parameters\Devices` 的 12 位设备地址集合作为已配对判定，WinRT 结果保留兜底；`pair` / `set_connected` 复用同一判定，避免 UI 显示连接按钮却提示“请先配对”。经典蓝牙连接态改由 Win32 缓存查询 `BluetoothFindFirstDevice/NextDevice`（不发起 inquiry）一次性获取；BLE 连接态由系统按需管理，列表返回 `connected=false` 且 `can_connect=false`。
- **蓝牙附近扫描挂起**：`nearby=true` 不再调用含 `IssueInquiry=True` 的非配对 AQS `FindAllAsyncAqsFilter`（实测阻塞 >25s）；改为 Win32 `BluetoothFindFirstDevice/NextDevice`（`fIssueInquiry=1`、`cTimeoutMultiplier=4`），用 radio 地址构造经典设备 id 并与缓存列表按 id 去重合并。相关 `device_address_hex` 纯函数补了单测（`cargo test --lib` 仍被无关未跟踪文件阻断，待复跑）。
- **真机复验**：`probe-bluetooth.mjs` → `report-bluetooth.json`，`verify-fixes.mjs` → `report-fixes.json`（截图 `shots-fixes/`，新 exe sha256 `d820f938…1772`）：
  - `nearby=false` 冷调用 260ms（热 46ms）：14 台（经典 6 / BLE 8），`paired=14`、`can_connect=6`；`nearby=true` 7.5s 返回 14 台去重结果，全部 `paired=true`、6 台经典 `can_connect=true`。
  - 真实点击托盘蓝牙按钮：面板加载完成，显示「已配对 14 台」、14 行设备、6 个经典蓝牙「连接」按钮、14 个启用「取消配对」按钮，BLE 行无连接按钮；全程只读，未点击连接/断开/配对/取消配对。
  - 清理：壳层/桌面层停用、原生任务栏恢复 visible、隔离实例退出；`npx tsc --noEmit` 通过；定向 Vitest（`src/desktop-layer` + `panels.test.tsx`）22 文件 203 用例通过；`cargo build --bin task-dock` 通过。

### 7.8 开始菜单开/收链路主线程卡死（AppHang）修复与复验（2026-12-21）

**现象**：真机启用桌面壳层（隐藏原生任务栏 `Shell_TrayWnd`）后，点击 Dock 开始按钮（或菜单加载完后按 Esc）出现主进程 UI 线程卡死：`desktop_shell_status` 等 sync 命令 `invoke timeout 2500ms`、页面 evaluate 无响应；Windows 事件日志记录 `Application Hang (1002)` 并关闭进程。两种表现：①菜单尚未打开（`active_panel` 一直 null）即卡死；②菜单加载出「已固定 N」后按 Esc 卡死。无桌面层的独立探针 3/3 通过，验收 T10 多数轮次卡死。

**取证与根因**（证据强度：中高——本轮未在卡死现场抓到主线程转储/栈，结论基于 Tauri/wry 框架源码路径与既有事件日志）：

- 事件日志：`task-dock.exe` 21:41:53、`task-dock-snapshot.exe` 22:21:10 / 22:48:07 记录 1002 AppHang，另有一次 `explorer.exe` AppHang（22:22:52）。
- `desktop_shell/menu.rs`：`force_menu_foreground` 在 async 命令的 tokio 线程上对「当前前台窗口所属线程」直接做 `AttachThreadInput`，把本进程与他人进程（或另一个 Task Dock 实例）的消息队列耦合在一起；对方消息泵异常时本线程会同步阻塞，是跨进程卡死的最可疑来源。
- `close_panel` 同时被 async 命令线程、前台轮询 std 线程、主线程 `Focused(false)` 失焦回调复用，历史实现里 `flyout.hide()` 从非主线程直接调用，属于跨线程 Win32 窗口操作。
- `desktop_shell/snapshot.rs` 的 `status()` 在主线程 sync 命令里持有 `STATE` 锁的同时做任务栏探测（Win32）与显示器枚举（运行时消息），存在与其它线程抢锁形成锁序反转的面。

**修复（最小增量，命令名/参数/返回结构不变）**：

- `menu.rs`：移除 `AttachThreadInput`；浮层置前/聚焦（`ShowWindow`/`BringWindowToTop`/`SetForegroundWindow`/`SetFocus`）经 `AppHandle::run_on_main_thread` 调度回主线程执行。
- `menu.rs`：`close_panel` 的窗口隐藏同样经 `run_on_main_thread` 回主线程；状态清理与事件广播保持原顺序。
- `snapshot.rs`：`status()` 先在锁内拷贝运行态字段并立即释放，再做任务栏探测与显示器枚举，不再跨进程/运行时调用期间持有 `STATE` 锁。

**真机复验**（隔离数据目录 + WebView2 CDP；另一调试实例 PID 99304 全程在场）：

- 连续 8 轮、每轮「点开始 → 等菜单加载 → Esc 收起 → 再开一次并 Esc 关闭」，共 16 次开/收，**16/16 通过**；Esc 收起 14–42ms（均值 29ms），热态打开 326–500ms（首轮冷开 2860ms）；全程无命令超时、无页面无响应，构建后无新增 1002 AppHang 事件。
- 基线回归：不启用壳层启动，`desktop_shell_status` 3/3 返回（161/88/230ms）。
- 清理：壳层停用、原生任务栏恢复 visible、隔离实例退出；`cargo build --bin task-dock` 通过。

**遗留风险**：

- 未在卡死现场采集主线程转储，根因为框架路径分析与保守修复；若线上仍偶发，需在 hang 现场补 `MiniDumpWriteDump` 后用调试器核对阻塞栈。
- 移除 `AttachThreadInput` 后，若前台锁导致浮层拿不到焦点，由前台轮询兜底收起；极端多实例/输入法场景的焦点行为与旧版可能不同。
- 日志中存在 `lnk-0.5.1` 快捷方式解析 panic（tokio worker），与本链路无关，属既有未提交问题，未纳入本次改动。
- 两个壳层实例同时隐藏 `Shell_TrayWnd`（AppBar/低级钩子注册）的全局副作用本次未改动，多实例并行场景仍需后续观察。
