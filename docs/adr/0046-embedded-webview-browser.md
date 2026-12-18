# ADR 0046 · 工作台内嵌浏览器采用子 WebView2

## 状态

Accepted（2026-12-17 提出，2026-12-18 完成 v1–v8 Dev 脚本验收并修订实现细节）。实现与验证状态见 [内嵌浏览器模块文档](../features/embedded-browser/README.md)。

## 背景与问题

既有 `docs/apps/browser/` 是「网址管理与外部浏览器启动器」，不承载网页浏览。工作台需要在同一窗口内直接浏览网页：地址栏与导航、多标签、与现有网址库互通、下载与开发者工具。

可选路线：

1. iframe 嵌入：实现最轻，但大量站点通过 `X-Frame-Options` / CSP 禁止被嵌入，且无法提供前进/后退历史、下载、DevTools 等真实浏览能力。
2. 独立 WebView 浏览器窗口：能力完整，但不在大窗口内，与"给大窗口内嵌浏览器"的目标不符。
3. Tauri 子 WebView（Windows 为 WebView2）：`Window::add_child` 在 `workspace` 大窗口内挂载真实 WebView2，可获得完整浏览能力。

## 决策与取舍

采用方案 3：在大窗口（窗口 label `workspace`，`workspace.html`）左侧导航新增一级模块「浏览器」，由 Rust `embedded_browser` 模块管理每个标签一个子 WebView。

- 启用 `tauri` 的 `unstable`（`Window::add_child` 必需）与 `devtools`（release 构建可开开发者工具）特性；直接依赖 `webview2-com 0.39`（与锁文件已有传递依赖同版本）调用 WebView2 原生前进/后退/停止。
- 标签页：一个标签 = 一个 `browser-tab-<id>` 子 WebView，挂在 `workspace` 窗口下；同一时刻只显示 active 标签，其余隐藏；离开浏览器模块或存在全局弹层时隐藏全部子 WebView。
- 安全隔离：`capabilities/workspace.json` 由 `"windows": ["workspace"]` 改为 `"webviews": ["workspace"]`。Tauri 的 `windows` 会把能力授予该窗口所有 WebView；改为 `webviews` 后只有主 WebView 获得能力，浏览器子 WebView 不匹配任何 capability，IPC 层全部拒绝。外部页面无任何 Task Dock 权限；不配置 `remote` 能力。
- 协议白名单：地址栏与页面跳转只放行 `http/https/about:blank`，拦截 `javascript:/file:/data:` 等。`target=_blank` / `window.open` / Ctrl+点击由初始化脚本转成一次 `taskdock-newtab://open/?url=<encoded>` 导航，宿主在 `NavigationStarting` 中取消该导航并发出 `browser://new-tab-requested`，由前端在应用内新建标签；不使用 wry 的 `on_new_window`（子 WebView 上未触发）。
- 数据：网址库仍以 `navigation_targets` + `browser_groups` 为唯一事实来源；浏览器只通过现有命令收藏/读取；导航成功时按 URL 匹配已登记目标调用 `target_resolver::bump_use`，不自动写入 URL 记录。
- 会话恢复：标签页会话存 SQLite 设置键 `browser_session`（JSON，上限 20 条，仅 http/https）；进入模块时才重建标签列表，活动标签立即加载，其余标签首次切换时惰性创建子 WebView，不在启动时预建。
- 下载：wry/Tauri 的 `on_download` 在子 WebView 上未触发，改为用 `webview2-com` 直接在 `ICoreWebView2_4` 上注册 `DownloadStarting` 与下载状态事件：`DownloadStarting` 改写到系统「下载」目录（重名去重）并 `SetHandled(true)`，状态变化时更新记录；下载记录为内存环形（上限 100，不持久化），提供打开/定位/清除。前进/后退/停止同样经 `with_webview` + `webview2-com` 调用 WebView2 原生能力。
- v2 增强：页面缩放新增命令 `browser_set_zoom(tabId, factor)`（`manager::set_zoom` 将因子限幅到 0.5–2.0，`with_webview` 中调用 `ICoreWebView2Controller::SetZoomFactor`）；缩放记在前端标签态 `zoom`，空白标签首次创建子 WebView 后补发。标签栏支持 HTML5 拖拽排序与右键菜单（重新加载、复制网址、关闭其他标签、关闭右侧标签），菜单打开时注册 `overlayStack` 隐藏原生子 WebView。
- v3 增强：地址栏输入建议（纯函数 `addressSuggestions.ts`：搜索行 + 其他标签页 + 网址库收藏/书签，去重并限 7 条），下拉打开时注册 `overlayStack` 隐藏原生子 WebView，收起时通过 `ensureActiveNative` 的 `preserveHostFocus` 保留地址栏焦点；空白新标签页展示「常用网站」快捷入口（收藏优先，最多 8 个）；会话结构升级到 `version: 2`，`SessionTab` 增加 `zoom`（缺省 1.0、归一化限幅 0.5–2.0），重启恢复后重建子 WebView 时重新应用缩放。
- v4 增强：浏览历史持久化（设置键 `browser_history`，`version: 1`，最多 200 条、按 URL 去重保留最新、仅 http/https），由 Rust 在页面加载完成/标题变化时写入并推送 `browser://history-changed`；新增命令 `browser_history_list`/`browser_history_clear`；工具栏新增「历史记录」菜单（最近 30 条、点击打开、清空）并注册 `overlayStack`；`addressSuggestions.ts` 增加历史匹配（搜索 → 标签 → 历史 → 书签，按 URL 去重）。
- v5 视觉修复：常用网站卡片图标复用全局 `WebsiteFavicon`（真实 favicon → 首字回退，不再用通用地球占位），图标位不垫色块底衬；地址栏聚焦改为单层表达（`border-color: transparent` + 1.5px 强调贴边 + 4px 14% 外扩），去掉「强调色 1px 边框 + `--focus-ring` 白隙 + 强调环」的三层同心边。
- v6 起始页搜索框：空白新标签页新增居中搜索框，与工具栏地址栏并存但共用同一条输入解析（`browser_resolve_input`）；搜索框用 `role=search` + `input type=search`，建议下拉仍只挂在地址栏，避免两套建议状态；焦点只由容器 `:focus-within` 表达，`BrowserPanel` 的焦点保留判定同时覆盖 `.browser-newtab-search`。
- v7 卡片版式：常用网站快捷入口改为 speed dial（图标在上、站点名在下，名字最多两行；host 只留在 `title`；卡片默认透明，hover 才出描边与浅底），与「网址」页卡片的横向排布区分开。
- v8 书签卡片：书签菜单由「站名 + host」文本行改为三列卡片网格（`WebsiteFavicon` 24px 图标在上、站名在下），并把收藏项从分组/未分组段排除，修掉同一收藏在菜单里重复出现两遍的问题。

已知边界（v1–v8）：

- 原生子 WebView 始终位于主 WebView 之上；弹层打开时隐藏子 WebView，可能有一帧切换。
- 站点图标沿用全局 `nav_website_favicon` 抓取链路（禁用系统代理、拒绝内网/回环目标）：需代理才能访问的站点在本机只会显示首字回退头像。
- 子 WebView 获得焦点时主页面收不到键盘事件（Ctrl+K 等应用内快捷键失效）。
- Tauri `DownloadEvent` 只提供 Requested/Finished，无进度与取消。
- `unstable` 特性 API 可能随 Tauri 升级变化（当前锁定 2.12.5）。

## 兼容、迁移和恢复

- 不新增数据库表、不修改已发布迁移；仅使用设置表新键 `browser_session`（`version: 2` 起每项含可选 `zoom`；`version: 1` 旧数据缺省按 1.0 兼容读取）与 `browser_history`（`version: 1`，缺失/损坏回退空历史），旧库缺失按空会话/空历史处理。
- 修改 `capabilities/workspace.json` 属于安全契约变更，需回归主窗口（`workspace` 主 WebView）核心命令；子 WebView 无能力。
- 回退：移除导航入口、`page:browser` 功能登记与 `embedded_browser` 命令注册，恢复 `capabilities/workspace.json` 的 `windows` 字段；已写入的 `browser_session` 键保留但不再读取。

## 验收条件

- 真机验收项见 [内嵌浏览器模块文档](../features/embedded-browser/README.md) 与阶段验收记录；自动化覆盖 URL 归一化/白名单/Google 搜索、下载命名去重、会话序列化与上限、前端 store/组件与导航/路由/功能注册契约。
- 远程页面探测 `__TAURI_INTERNALS__` / invoke 全部被拒；主 WebView 核心命令正常。
- 脚本验收：`node scripts/acceptance/embedded-browser.mjs` 在独立 Win32 桌面启动隔离 Dev 实例，已覆盖 B1–B6、B8–B23（B7 的 DPI/真实弹层遮挡像素未覆盖）。