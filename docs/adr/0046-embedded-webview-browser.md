# ADR 0046 · 工作台内嵌浏览器采用子 WebView2

## 状态

Accepted（2026-12-17 提出，2026-12-18 完成 v1–v13 Dev 验收与视觉走查并修订实现细节；2026-12-19 追加 v14 隐藏标签挂起与内存实测、v15 标签图标补全、v16 浏览器键盘快捷键、v17 页面内查找 Ctrl+F、v18 下载进度/取消/记录持久化）。实现与验证状态见 [内嵌浏览器模块文档](../features/embedded-browser/README.md)。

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
- 协议白名单：地址栏与页面跳转只放行 `http/https/about:blank`，拦截 `javascript:/file:/data:` 等。`target=_blank` / Ctrl+点击由初始化脚本转成一次 `taskdock-newtab://open/?url=<encoded>` 导航，宿主在 `NavigationStarting` 中取消该导航并发出 `browser://new-tab-requested`，由前端在应用内新建标签。`window.open` 不这样改写，而是走 Tauri `WebviewBuilder::on_new_window`（wry 注册的 `NewWindowRequested`）：登录域名/授权路径/`about:blank` 返回 `NewWindowResponse::Allow`，由 WebView2 开真实弹窗并保留 `window.opener`；其余目标返回 `Deny`，再由初始化脚本把占位窗口（`closed === true`）兜底转成应用内标签。
- 数据：网址库仍以 `navigation_targets` + `browser_groups` 为唯一事实来源；浏览器只通过现有命令收藏/读取；导航成功时按 URL 匹配已登记目标调用 `target_resolver::bump_use`，不自动写入 URL 记录。
- 会话恢复：标签页会话存 SQLite 设置键 `browser_session`（JSON，上限 20 条，仅 http/https）；进入模块时才重建标签列表，活动标签立即加载，其余标签首次切换时惰性创建子 WebView，不在启动时预建。
- 下载：wry/Tauri 的 `on_download` 在子 WebView 上未触发，改为用 `webview2-com` 直接在 `ICoreWebView2_4` 上注册 `DownloadStarting`、`ICoreWebView2DownloadOperation::add_BytesReceivedChanged` 与 `add_StateChanged`：`DownloadStarting` 改写到系统「下载」目录（重名追加 ` (n)` 去重）并 `SetHandled(true)`，登记 `requested` 记录（含初始总字节 `totalBytes`，0 视为未知）；若新 `DownloadStarting` 与现有 `requested` 记录同 URL 且同目标路径（WebView2 自动重试会沿用同一目标路径再次触发事件），复用该记录并重置进度；`ICoreWebView2DownloadOperation` 句柄按下载 id 存入 `BrowserState.download_ops`（`Vec` 保留该记录的所有重试操作；经 `Send/Sync` 包装仅用于跨线程传递，永不在非 UI 线程解引用），直到记录终态/清除才整体释放——旧操作句柄若在重试中途提前释放，WebView2 不再送达最终失败终态（真机验收定位）。进度事件按 id 更新内存中的 `receivedBytes/totalBytes` 并按 ≥200ms（`PROGRESS_EMIT_INTERVAL_MS`，首次立即）节流 emit `browser://downloads-changed`，不落盘；终态按 id 落定：`COMPLETED` → `finished`（总量未知时补成已接收字节），中断读 `InterruptReason` 经纯函数 `classify_interrupt_reason` 归并为 `userCanceled / network / file / server / policy / other`，`userCanceled` 落 `canceled` 并 best-effort 删除本次分配目标路径的残留文件，其余落 `failed` + `interruptReason`；随后清句柄、emit 并落盘。记录经设置键 `browser_downloads`（`version: 1`，上限 100，camelCase）在开始/终态/清除/重启归一化时同步持久化，首次访问下载命令或开始下载时懒加载，上次退出时仍为 `requested` 的记录归一化为 `failed` + `appRestarted` 并补 `finishedAt`，`next_download_id` 从已存最大 id 续号；`browser_clear_downloads` 只清终态并落盘；命令 `browser_cancel_download(id)` 校验记录仍为 `requested` 且有操作句柄后，取该 id 最新一次操作句柄，经所属标签 `with_webview` 调度到 WebView2 UI 线程闭包调用 `DownloadOperation.Cancel()`（命令线程等待结果 1.5s 超时），终态由 `StateChanged` 回调统一落定；记录解析坏数据逐条容错、失败回退空。前进/后退/停止同样经 `with_webview` + `webview2-com` 调用 WebView2 原生能力。
- v2 增强：页面缩放新增命令 `browser_set_zoom(tabId, factor)`（`manager::set_zoom` 将因子限幅到 0.5–2.0，`with_webview` 中调用 `ICoreWebView2Controller::SetZoomFactor`）；缩放记在前端标签态 `zoom`，空白标签首次创建子 WebView 后补发。标签栏支持 HTML5 拖拽排序与右键菜单（重新加载、复制网址、关闭其他标签、关闭右侧标签），菜单打开时注册 `overlayStack` 隐藏原生子 WebView。
- v3 增强：地址栏输入建议（纯函数 `addressSuggestions.ts`：搜索行 + 其他标签页 + 网址库收藏/书签，去重并限 7 条），下拉打开时注册 `overlayStack` 隐藏原生子 WebView，收起时通过 `ensureActiveNative` 的 `preserveHostFocus` 保留地址栏焦点；空白新标签页展示「常用网站」快捷入口（收藏优先，最多 8 个）；会话结构升级到 `version: 2`，`SessionTab` 增加 `zoom`（缺省 1.0、归一化限幅 0.5–2.0），重启恢复后重建子 WebView 时重新应用缩放。
- v4 增强：浏览历史持久化（设置键 `browser_history`，`version: 1`，最多 200 条、按 URL 去重保留最新、仅 http/https），由 Rust 在页面加载完成/标题变化时写入并推送 `browser://history-changed`；新增命令 `browser_history_list`/`browser_history_clear`；工具栏新增「历史记录」菜单（最近 30 条、点击打开、清空）并注册 `overlayStack`；`addressSuggestions.ts` 增加历史匹配（搜索 → 标签 → 历史 → 书签，按 URL 去重）。
- v5 视觉修复：常用网站卡片图标复用全局 `WebsiteFavicon`（真实 favicon → 首字回退，不再用通用地球占位），图标位不垫色块底衬；地址栏聚焦改为单层表达（`border-color: transparent` + 1.5px 强调贴边 + 4px 14% 外扩），去掉「强调色 1px 边框 + `--focus-ring` 白隙 + 强调环」的三层同心边。
- v6 起始页搜索框：空白新标签页新增居中搜索框，与工具栏地址栏并存但共用同一条输入解析（`browser_resolve_input`）；搜索框用 `role=search` + `input type=search`，建议下拉仍只挂在地址栏，避免两套建议状态；焦点只由容器 `:focus-within` 表达，`BrowserPanel` 的焦点保留判定同时覆盖 `.browser-newtab-search`。
- v7 卡片版式：常用网站快捷入口改为 speed dial（图标在上、站点名在下，名字最多两行；host 只留在 `title`；卡片默认透明，hover 才出描边与浅底），与「网址」页卡片的横向排布区分开。
- v8 登录弹窗：`window.open` 不再无条件改写成同标签导航（那会让 OAuth 收尾页失去 `window.opener` 变成白页，例如 `accounts.google.com/gsi/transform`）。改为按 URL 分流：登录域名（`accounts.google.com`、`accounts.youtube.com`、`appleid.apple.com`、`login.microsoftonline.com`、`login.live.com`、`open.weixin.qq.com` 等）、通用站点上的 OAuth 授权路径（GitHub `/login/oauth`、X `/i/oauth2`、Discord `/oauth2`、Slack `/openid`）与 `about:blank` 交回 WebView2 开真实弹窗；其余目标拒绝真实窗口并由初始化脚本兜底转应用内标签，保持原有新标签体验。分流规则是纯函数 `embedded_browser::popups::classify_new_window`（含单测）。
- v11 标签图标：标签栏不再固定显示地球占位。子 WebView 注册 WebView2 `ICoreWebView2_15::FaviconChanged`，事件触发时用 `GetFavicon(PNG)` 取图标流（上限 256 KB）转 data URL，经 `browser://tab-updated` 的 `favicon` 字段推送（`null` = 清空）；图标由 WebView2 自身会话与代理获取，不新增网络抓取链路，也不改动既有 `nav_website_favicon` 的 SSRF 策略；图标不持久化到会话。
- v9 书签卡片：书签菜单由「站名 + host」文本行改为三列卡片网格（`WebsiteFavicon` 24px 图标在上、站名在下），并把收藏项从分组/未分组段排除，修掉同一收藏在菜单里重复出现两遍的问题。
- v10 书签导入：新增 `navigation/bookmark_import.rs`（解析 Chrome/Edge `Bookmarks` JSON：只收 http/https、按规范化 URL 去重、第一层文件夹作为分区名、文件上限 20MB、单次上限 500 条）与命令 `nav_bookmark_sources` / `nav_import_bookmarks`；网址仍写 `navigation_targets`，分区仍用 `browser_groups`，不新增表、不改迁移；书签菜单底部提供导入入口，导入后刷新网址库与分区。账号同步与密码导入不做：WebView2 与 Chrome profile 隔离，也没有账号同步能力。
- v13 标签栏视觉精修：按项目 `taskdock-ux-review` 与 `impeccable polish` 走查，并参考 Chrome 桌面/Material You 标签栏与文件工作区目录标签的肩线设计：`browser.css` 轨道 40px、页签 34px 高且宽 216px（下限 108px，窄屏继续收缩后横向滚动）、顶部圆角 8px、页签间距 6px、背景标签透明无框（相邻背景标签间 1px 竖线分隔，悬停内缩圆角矩形底），活动页签 `--color-bg-surface` + 顶部 1px 边框，并用 `::before/::after` 的 `clip-path: path("M 0 10 C 4 10 6 8 6 0 H 7 V 10 Z")` 绘制 7×10px 向外肩线弧面（沿用 `.fw-tab[aria-selected="true"]` 的文件工作区弧线做法），铺满两侧间距并覆盖标签栏底线连接工具栏；活动标题 600 字重；16px favicon/地球回退、关闭按钮 20px、新建按钮 30px/8px 圆角；关闭按钮加 `tabIndex`（仅活动页签可 Tab 到），补齐 `focus-visible` 焦点环与 `prefers-reduced-motion`。不改业务逻辑、事件或选择器。
- v12 空白页提示：针对「页面壳已加载但没有可见内容、外链脚本未加载导致白屏」（如 Google 付款中心 `/payments/home`），`on_page_load(Finished)` 后在阻塞线程延迟调用 WebView2 `ExecuteScript` 运行 `blank.rs` 的探测脚本（检查可见文本与有尺寸的媒体/表单控件），首轮空白推送 `browser://page-blank`，第二轮发现内容后推送 `blank:false` 自动清除；前端工具栏下方显示提示条（`role=status`），提供「重新加载」与关闭，提示条占布局高度、原生子 WebView 随视口缩短让位。探测只作启发式提示、不自动刷新或改写页面；新导航、重新加载、`loading:true` 与 URL 变化均清除提示；无法获取内容时不误报。

- v14 隐藏标签挂起：非活动标签 `hide()` 后登记延迟挂起，满 1.2s 仍未被切回/重新显示才经 `ICoreWebView2_3::TrySuspend` 挂起（暂停脚本定时器/动画并触发渲染进程工作集裁剪），重新显示前按 `IsSuspended` 调用 `Resume` 再 `show()`；去抖状态放在 `BrowserState`（`TabMeta.suspend_token` + `BrowserInner.visible_tab`，隐藏时代次 +1 并由 `tauri::async_runtime::spawn` 的 `tokio::time::sleep` 任务到点校验，切回/重新显示/关闭会清 token 使旧任务作废，避免快速切换标签反复冻结与换页）；`browser_hide_all(suspend: Option<bool>)` 在离开浏览器模块/窗口不可见/回到空白起始页时传 `true`（清空可见标记并给全部标签登记延迟挂起），仅全局弹层遮挡时传 `false` 只隐藏、不改变挂起计划。挂起为尽力而为：WebView2 判定不满足休眠条件（加载中、播放音频、被 DevTools/CDP 检查等）时保持运行；工作集裁剪由 Chromium 异步分批完成（实测约 5–30 秒）。
- v15 标签图标补全：标签栏图标优先复用全局 `nav_website_favicon`（`WebsiteFavicon.tsx` 抽出 `useWebsiteFavicon` 共享订阅，新增 `BrowserTabIcon.tsx`）：恢复会话后未点击、尚未创建子 WebView 的后台标签也会在挂载时主动加载图标；同时该服务的栅格图标优先于 WebView2 推送的 `tab.favicon`，避免 ChatGPT 这类 SVG 内嵌暗色白色填充在浅色活动标签上被光栅化成不可见白字；全局服务未就绪或失败（内网、登录后站点、本地验收站点）时回退到 WebView2 图标，再回退地球占位。图标仍不写会话。
- v16 浏览器键盘快捷键：新增 `embedded_browser/shortcuts.rs`（虚拟键 + Ctrl/Shift/Alt → 语义动作纯映射与单测：Ctrl+T/W/L/R、Ctrl+Tab/Ctrl+Shift+Tab、Ctrl+1…9、Ctrl+=/-/0、Ctrl+Shift+I、Alt+←/→/D、F5/F12/Esc）；`manager.rs::attach_webview_hooks` 注册 `ICoreWebView2Controller::add_AcceleratorKeyPressed`（只处理按下；修饰键由 user32 `GetKeyState` 读取；命中 `SetHandled(true)` 并 emit `browser://shortcut-requested`，未命中不拦截）；新增命令 `browser_focus_host`（Ctrl+L/Alt+D 把键盘焦点交还主 WebView）。前端新增 `browserShortcuts.ts`（宿主 `keydown` → 同一套动作，输入框内只放行 Ctrl+T/W/L/R、数字切换与缩放）、`browserStore.handleShortcut` / `openDevtools` / `requestAddressFocus`，`BrowserPanel` 订阅事件与 `keydown`、`BrowserToolbar` 响应地址栏聚焦请求。全局弹层打开时不响应宿主快捷键。
- v17 页面内查找：WebView2 没有可编程的 Find API，采用向活动标签顶层主文档注入 `window.__taskDockFind` 单例脚本（`find.rs::build_find_script`，查询经 JSON 字面量转义）：`TreeWalker` 扫文本节点（跳过 `script/style/noscript/template/textarea`，过滤无 client rect 的隐藏匹配，上限 5000），CSS Custom Highlight API 画全部（黄）与当前（橙）两个高亮且不修改页面 DOM（样式优先 `adoptedStyleSheets`、退回 `<style>`；不支持 `CSS.highlights` 时降级为只计数 + 滚动）；`new` 重扫、`next`/`prev` 复用缓存 `Range` 循环回绕并把当前匹配滚入视口。命令 `browser_find_in_page(tabId, query, direction)` / `browser_find_clear(tabId)`（`manager.rs::find_in_page` 沿用空白探测的 `ExecuteScript` + `mpsc recv_timeout` 模式，失败/超时折算为无结果，不弹错误提示）；快捷键新增 Ctrl+F（打开/聚焦并全选）、Ctrl+G / F3、Ctrl+Shift+G / Shift+F3（`shortcuts.rs` 与 `browserShortcuts.ts` 对齐，可编辑控件内也放行查找家族）。查找条 `BrowserFindBar.tsx` 位于工具栏与内容区之间、占用正常布局高度（不注册 `overlayStack`），子 WebView 由 `ResizeObserver` → `browser_set_bounds` 自动收缩让位；Esc（`stop` 动作）在查找条打开时优先关闭查找条并 `browser_focus` 归还页面焦点，其次才是停止加载；切/关/新建标签清除旧标签高亮并重置，`loading:false` 后按当前查询自动重跑。
- 标签栏底部圆角与分隔线贯通（2026-12-19，实机截图三轮反馈后定稿；取代 v13 的白色外扩肩线弧面做法）：取消活动页签 `::before/::after` 的白色外扩肩线弧面（`clip-path: path(...)`）——用户反馈白色弧面比相邻背景标签底部的灰线亮；去掉后变直角又被指出缺弧度。最终改为 `.browser-tabstrip::after` 的 1px 分隔线贯穿整条标签栏、活动页签 `border-radius: var(--radius-sm)` 四角圆角（底部两角为 8px 凸弧圆角，圆角外角隙露出灰底与底线）并以同色 `border-bottom: 1px solid var(--color-border-default)` 接入底线，活动标签与两侧背景标签底部显示同一条灰线；同时取消为肩线在 `.browser-tabstrip-scroll` 上加的内边距/负外边距/`scroll-padding-inline` 及 `--browser-tab-shoulder`、`--browser-tab-gap` 局部变量。不改布局几何、业务逻辑、事件或选择器。

已知边界（v1–v18）：

- 原生子 WebView 始终位于主 WebView 之上；弹层打开时隐藏子 WebView，可能有一帧切换。
- 页面内查找（v17）只查活动标签顶层主文档：iframe、Shadow DOM、PDF 与 textarea/输入框值不查；无正则、区分大小写、整词开关；页面局部改 DOM 后计数不自动重算（查询变化、切换匹配、页面加载完成或 URL 变化时重算）；匹配上限 5000；切标签/关闭标签会关闭查找条并清空查询，各标签不独立保留查找条；高亮依赖 CSS Custom Highlight API（WebView2 ≥ 105，缺失时降级为只计数 + 滚动）；CSP 严格站点若同时拦截构造样式表与 `<style>` 时只失去高亮，不影响计数与滚动。
- 登录弹窗是 WebView2 自己开的窗口（不带应用 chrome，也没有地址栏），关闭与尺寸由 WebView2 管理；它不参与标签会话恢复。
- 网址卡片/书签/搜索结果的站点图标沿用全局 `nav_website_favicon` 抓取链路（拒绝内网/回环目标；直连连接失败时按策略回退系统代理）：标签栏图标（v15 起）优先使用该链路的栅格图标与缓存，服务未就绪或失败时回退到 WebView2 自身会话图标（登录后站点、内网/本地验收站点因此仍能显示图标），再没有则回退地球占位；同一 `http(s)` 标签可能先由全局服务、后被 WebView2 图标更新，但全局服务 `ready` 时始终以其栅格图标为准。
- 标签栏的 WebView2 图标来源依赖 Runtime 支持 `ICoreWebView2_15`（Runtime ≥ 1.0.1293.44）；旧 Runtime 或全局图标服务失败时保持地球占位。
- 子 WebView 获得焦点时，v16 的浏览器保留快捷键经 WebView2 `AcceleratorKeyPressed` 拦截并交宿主分发；其他应用级快捷键（Ctrl+K 等）仍转发不到主页面（不转发未知键）。
- wry `WebView::close_devtools()` 在 Windows 为空实现且 WebView2 没有 CloseDevTools API：`browser_close_devtools` 命令是 no-op；v16 的 F12 / Ctrl+Shift+I 与工具栏 DevTools 按钮只负责打开 DevTools 窗口，关闭用窗口自身关闭按钮。
- 空白页提示是启发式判定：纯 CSS 背景/动画且无文本、无媒体/表单控件的页面可能被提示，用户可关闭提示继续浏览；反之有可见文本但内容被隐藏/错位的页面不会提示。提示依赖 WebView2 `ExecuteScript` 返回结果，脚本执行失败或被禁止时忽略本次探测（不误报）。
- 隐藏标签挂起（v14）是尽力而为且异步：被 DevTools/CDP 检查的标签不进入休眠（`scripts/acceptance/embedded-browser.mjs` 用 Playwright 连接全部 target，无法用它验证挂起；采用只 attach workspace 的原始 CDP 探针，见 features/embedded-browser/README §4.3）；工作集裁剪在隐藏后约 5–30 秒分批完成，期间挂起标签仍可能显示较高 WorkingSet；页面播放音频/有活动下载等时 WebView2 拒绝挂起，保持原样运行。
- 下载（v18）：直接持有 `ICoreWebView2DownloadOperation` 绕开了 Tauri `DownloadEvent` 只提供 Requested/Finished、无进度与取消的限制；但暂停/恢复（`Pause`/`Resume`/`CanResume`）与断点续传不做，重启后未完成记录只归一化为 `failed` + `appRestarted`、不会续传；进度事件 ≥200ms 节流且不落盘，重启归一化记录的 `receivedBytes` 只反映最后一次落盘值（通常为 0）；`TotalBytesToReceive` 为 0（无 `Content-Length` 等）时前端显示不确定进度条 + 已下载字节；`InterruptReason` 只做粗粒度归并用于失败原因提示；`userCanceled` 清理残留文件为 best-effort（文件被占用/删除失败时忽略，记录仍为已取消）；下载中不能改名/另存为，不展示速度与预计剩余时间，不提供完成通知/历史搜索/导出/跨设备同步；跨线程取消通过所属标签的 `with_webview` UI 线程闭包调用 `Cancel()`，若标签已关闭/调度失败/1.5s 超时返回校验错误（记录保持 `requested`，后续由 WebView2 中断回调或重启归一化收尾）。
- `unstable` 特性 API 可能随 Tauri 升级变化（当前锁定 2.12.5）。

## 兼容、迁移和恢复

- 不新增数据库表、不修改已发布迁移；仅使用设置表新键 `browser_session`（`version: 2` 起每项含可选 `zoom`；`version: 1` 旧数据缺省按 1.0 兼容读取）、`browser_history`（`version: 1`，缺失/损坏回退空历史）与 `browser_downloads`（`version: 1`，`{ version, records }`，缺失/损坏回退空记录，旧版本缺少的 `receivedBytes/totalBytes/interruptReason` 按 `serde(default)` 缺省为 0/0/null），旧库缺失按空会话/空历史/空下载记录处理；进程内旧下载记录不迁移。
- 修改 `capabilities/workspace.json` 属于安全契约变更，需回归主窗口（`workspace` 主 WebView）核心命令；子 WebView 无能力。
- 回退：移除导航入口、`page:browser` 功能登记与 `embedded_browser` 命令注册，恢复 `capabilities/workspace.json` 的 `windows` 字段；已写入的 `browser_session`、`browser_history`、`browser_downloads` 键保留但不再读取。

## 验收条件

- 真机验收项见 [内嵌浏览器模块文档](../features/embedded-browser/README.md) 与阶段验收记录；自动化覆盖 URL 归一化/白名单/Google 搜索、下载命名去重、会话序列化与上限、前端 store/组件与导航/路由/功能注册契约。
- 远程页面探测 `__TAURI_INTERNALS__` / invoke 全部被拒；主 WebView 核心命令正常。
- 脚本验收：`node scripts/acceptance/embedded-browser.mjs` 在独立 Win32 桌面启动隔离 Dev 实例，已覆盖 B1–B6、B8–B24、B27（v12 空白页提示条，2026-12-19 `run-20261219100633` 回归 v1–v15 通过）并回归 v1–v8；B28（v13 标签栏视觉精修）以隔离 Dev 视觉夹具 `tmp/acceptance/browser-tabs-polish/` 的改前/改后 1600/1280/960 明暗主题、悬停与 9 标签溢出截图验收；B30（v15 标签图标补全）由 `BrowserPanel.test.tsx`/`WebsiteFavicon.test.tsx` 自动化覆盖（后台恢复标签免点击加载、全局栅格图标优先于 WebView2 白字、服务失败回退），并以真实 ChatGPT 图标源与缓存核对为证；B7 的 DPI/真实弹层遮挡像素、B25/B26 的独立探针未并入该脚本。B31（v16 键盘快捷键）由 `tmp/acceptance/browser-shortcuts/shortcut-check.mjs` 覆盖宿主 `keydown` 与真实 Tauri 事件总线路径（13 项通过）；子 WebView 的真实 OS 按键 → `AcceleratorKeyPressed` 在非活动验收桌面 ENVIRONMENT BLOCKED，需真实交互桌面按 README §4.5 清单人工冒烟。B32（v17 页面内查找）由前端单测（`browserShortcuts` / `browserStore` / `BrowserPanel` 新增用例）、Rust `find.rs`/`shortcuts.rs` 单测与 `tmp/acceptance/browser-find/` 真机脚本覆盖（宿主 `keydown` 与 `browser://shortcut-requested` 两条路径；子 WebView 内真实 OS 按键同属 v16 的 ENVIRONMENT BLOCKED 人工冒烟范围）。B33（v18 下载进度/取消/记录持久化）由前端 `downloadProgress.ts`/`browserStore`/`BrowserPanel` 新增用例、Rust `downloads.rs` 15 项单测与 `tmp/acceptance/browser-downloads/dl-check.mjs` 真机脚本覆盖（进行中进度条与节流刷新、取消与残留文件清理、完成 sha256、重名、自动重试复用单条记录并终态失败、重启持久化/归一化/id 续号/清除结果持久化；见 README §4.7）。
