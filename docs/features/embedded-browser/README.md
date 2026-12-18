# 内嵌浏览器（工作台一级模块「浏览器」）

> 文档状态：实现中（2026-12-18，含 v2：页面缩放/标签拖拽/标签右键菜单；v3：地址栏建议、新标签页常用网站、缩放随会话恢复；v4：浏览历史持久化、历史菜单、地址栏建议接入历史；v5：常用网站真实站点图标、地址栏聚焦单层焦点环；v6：起始页居中搜索框；v7：常用网站卡片改 speed dial 版式）。与 [应用与网址](../../apps/browser/README.md)（网址管理与外部浏览器启动器）是两套能力：本模块在大窗口内渲染真实网页。

## 1. 产品定位

- 大窗口（窗口 label `workspace`，`workspace.html`）左侧导航一级模块「浏览器」，整页使用。
- 用 Tauri 子 WebView（Windows = WebView2）在窗口内容区内渲染真实网页。
- 第一版能力：地址栏与导航（Google 搜索）、多标签页、打通现有网址库、下载、开发者工具；新标签页为简洁空白起始页；关闭重开应用后恢复上次标签页会话。
- v2 能力：页面缩放（工具栏缩放菜单，50%–200%，作用于原生子 WebView）、标签拖拽排序、标签右键菜单（重新加载、复制网址、关闭其他标签、关闭右侧标签）。
- v3 能力：地址栏输入建议（搜索提示 + 其他标签页 + 网址库收藏/书签匹配，键盘/鼠标选择）、新标签页「常用网站」快捷入口、页面缩放随会话恢复（保存 `zoom` 并在重建子 WebView 时重新应用）。
- v4 能力：浏览历史（后端在页面加载/标题变化时写入设置键 `browser_history`，同 URL 去重、最多 200 条）、工具栏「历史记录」菜单（列出最近 30 条、点击在当前标签打开、清空历史）、地址栏建议接入历史（匹配标题/URL，位于标签页之后、书签之前，带「历史」标记）。
- v5 能力（视觉缺陷修复）：常用网站卡片显示站点真实 favicon（复用 `WebsiteFavicon`，抓取失败回退站点名首字头像，不再用通用地球占位）；地址栏聚焦只保留一层焦点环。
- v6 能力：空白起始页居中搜索框（与工具栏地址栏并存，两处入口共用同一解析规则；回车导航当前空白标签，Esc 清空，聚焦只有一层焦点环）。
- v7 能力：常用网站卡片改为 speed dial 版式（图标在上、名字在下；名字最多两行、超长省略；host 移到 `title` 提示；默认无边框，hover 才出描边与浅底）。
- v8 能力：书签菜单改为卡片网格（三列，图标在上、站名在下，与起始页常用网站同一套版式）；同时修掉「收藏项既在『已收藏』又在『未分组』出现两遍」的重复条目。
- 非目标（v1–v8）：书签导入导出、扩展、账号同步、隐身、密码/自动填充、页面内查找、打印、独立设置页、历史搜索框/按时间分组、起始页搜索框的建议下拉。

## 2. 架构

```text
前端 src/components/browser/
├─ BrowserPanel.tsx          页面编排：可见性门控、几何同步、离开/弹层隐藏、会话恢复
├─ BrowserTabStrip.tsx       标签栏（新建 / 切换 / 关闭 / 加载态 / 拖拽排序 / 右键菜单）
├─ BrowserToolbar.tsx        后退/前进/刷新/停止、地址栏与输入建议、缩放菜单、收藏、书签菜单、历史菜单、下载、DevTools
├─ BrowserZoomMenu.tsx       工具栏缩放按钮与菜单（放大/缩小/重置 100%）
├─ BrowserHistoryMenu.tsx    工具栏历史记录菜单（最近访问、点击打开、清空）
├─ BrowserNewTab.tsx         空白起始页（提示文案 + 常用网站快捷入口，地址输入统一在工具栏地址栏）
├─ addressSuggestions.ts     纯函数：地址栏建议（搜索行 + 其他标签 + 浏览历史 + 网址库收藏/书签）
├─ BrowserDownloadsPanel.tsx 下载记录面板
├─ browserStore.ts           zustand：tabs/activeId/downloads/history/会话初始化 + 事件订阅
└─ browser.css
src/lib/browser.ts           类型化 invoke / listen 桥接（事件名、返回类型）

Rust src-tauri/src/embedded_browser/
├─ mod.rs                    命令（tauri::command）与公开导出
├─ manager.rs                标签生命周期、子 WebView 创建/显隐/边界/销毁、事件推送、浏览历史写入
├─ url.rs                    纯函数：地址栏输入归一化、协议白名单、Google 搜索拼装
├─ session.rs                纯函数：会话序列化/过滤/上限
├─ history.rs                纯函数：浏览历史规范化/去重/上限与设置值解析
└─ downloads.rs              纯函数 + 下载记录状态：命名去重、环形上限
```

### 2.1 标签与子 WebView

- 一个标签对应一个子 WebView `browser-tab-<id>`，挂在 `workspace` 窗口上（`Window::add_child`，Tauri `unstable` 特性）。
- 同一时刻只显示 active 标签；其余隐藏（`Webview::hide`）。
- 空白新标签没有 URL，不创建子 WebView；首次导航时才创建。
- 地址输入有两处入口，行为一致（都走 `browser_resolve_input` 的同一套网址/Google 搜索规则）：工具栏地址栏（含建议下拉）与空白起始页居中搜索框。新建或切换到空白标签时自动聚焦工具栏地址栏；页面创建/激活后把键盘焦点交给子 WebView，避免地址栏失焦后按键无响应。
- 标签栏：标签等宽（176px，拥挤时收缩到 104px 后横向滚动并自动把活动标签滚入视野）；「+」紧邻标签之后；活动/悬停时才显示关闭按钮；双击标签栏空白处新建标签页。
- 标签拖拽排序：HTML5 拖拽，`moveTab(sourceId, targetId)` 调整顺序并保存会话；拖拽中/落点有 `.is-dragging`/`.is-drop-target` 视觉反馈。
- 标签右键菜单：重新加载（仅已创建子 WebView 的标签可用）、复制网址（写入剪贴板，失败提示）、关闭其他标签、关闭右侧标签；菜单打开期间注册 `overlayStack`（隐藏原生子 WebView），外部点击或 Esc 关闭。
- 地址栏建议：输入非空时展开（`role=listbox`），首行固定「搜索「query」」（Google），其后匹配当前其他标签页（标题/URL，排除当前标签）、浏览历史（最新在前，标题/URL）与网址库 URL 目标（收藏优先，过滤隐藏/非 http(s)，按规范化 URL 去重，上限 7 条）。支持 ↑/↓ 高亮、Enter 选中、Esc 收起、Tab 收起、鼠标点击；打开期间注册 `overlayStack`（menu 层）隐藏原生子 WebView；Esc 收起时 `BrowserPanel` 传 `preserveHostFocus` 避免原生 WebView 抢走地址栏焦点。建议列表构建在纯函数 `addressSuggestions.ts`。
- 历史记录菜单：工具栏「历史记录」按钮打开下拉（`role=menu`，`aria-label="浏览历史"`），列出 `history`（最多 30 条，按最近访问倒序），每项显示标题、host、本地时间；点击在当前标签内嵌打开；右上「清空历史记录」调用 `browser_history_clear` 并切换为空状态「暂无历史记录」。打开时调用 `refreshHistory` 并注册 `overlayStack`（menu 层）隐藏原生子 WebView，外部点击/Esc 关闭。
- 地址栏聚焦只画一层：1.5px 强调色贴边 + 4px 极淡外扩（与胶囊搜索 `.ui-search--capsule:focus-within` 同一套表达），聚焦时边框透明；不再叠 `--focus-ring`（2px 表面色间隙 + 3.5px 强调环）与 1px 强调边框，避免读成「两个输入框」。
- 空白新标签页：居中搜索框（`role=search`，`input type=search`，回车导航当前空白标签、Esc 清空；焦点只由容器 `:focus-within` 画一层）、提示文案，以及「常用网站」快捷入口（来自网址库 URL 目标，收藏存在时只列收藏，最多 8 个；无则隐藏），点击后在当前空白标签内打开。卡片为 speed dial 版式：站点图标在上、站点名在下（最多两行，超长省略；host 只留在 `title` 提示里），卡片默认无边框底色，hover 才出现描边与浅底。图标复用全局组件 `WebsiteFavicon`（与「网址」页、全局搜索同一条 `nav_website_favicon` 抓取/缓存链路）：可用时显示站点真实 favicon，抓取失败时显示站点名首字符主题色头像，不再使用通用地球占位；图标位不垫色块底衬。居中搜索框暂不带建议下拉（建议只挂在工具栏地址栏）。
- 离开浏览器模块、窗口不可见或存在全局弹层（`overlayStack`）时隐藏全部子 WebView；恢复后显示 active 标签并同步边界。
- 边界由前端占位元素 `getBoundingClientRect()` 取得（CSS px，与逻辑像素等价），经 `browser_set_bounds` 同步；尺寸为 0 时不显示。

### 2.2 导航与状态

- 导航命令：`browser_navigate` / `browser_back` / `browser_forward` / `browser_reload` / `browser_stop` / `browser_open_devtools` / `browser_close_devtools`。
- 前进/后退/停止：`with_webview` + `webview2-com` 的 `GoBack/GoForward/CanGoBack/CanGoForward/Stop`。
- 页面缩放：工具栏 `BrowserZoomMenu` 读取活动标签的 `zoom`（默认 1，范围 0.5–2.0，步进 0.1）；`browser_set_zoom(tabId, factor)` 在 `with_webview` 中调用 `ICoreWebView2Controller::SetZoomFactor`，返回实际限幅后的值。空白标签只记录缩放值，首次创建子 WebView 时由 `ensureActiveNative` 在打开成功后补发一次 `browser_set_zoom`。缩放随标签会话保存（`zoom` 字段，Rust 归一化限幅 0.5–2.0，旧会话缺省 1.0），重启恢复后首次创建子 WebView 时重新应用。
- 标题：`WebviewBuilder::on_document_title_changed`；加载状态与 URL：`on_page_load` + `on_navigation`。
- 新标签桥接：wry 的 `on_new_window` 在子 WebView 上实测不触发，改为 `initialization_script` 注入脚本拦截 `a[target=_blank]`、`window.open`、Ctrl/Cmd+点击，跳转 `taskdock-newtab://open/?url=<encoded>`；Rust 侧 `NavigationStarting`（COM）取消该导航并发出 `browser://new-tab-requested`。
- 事件（emit 到 `workspace`）：
  - `browser://tab-updated`：`{ tabId, url?, title?, loading?, canGoBack?, canGoForward? }`
  - `browser://new-tab-requested`：`{ url, sourceTabId }`
  - `browser://downloads-changed`：下载记录数组
  - `browser://history-changed`：`HistoryEntry[]`（最新在前，写入历史后推送）
- 浏览历史写入：`on_page_load` 的 `Finished` 与 `on_document_title_changed` 在阻塞线程池调用 `record_history_for_url`（仅 http/https；读取 `browser_history` → `add_entry` 去重置顶/更新标题/限 200 条 → 写回并推送 `browser://history-changed`）；标题为空时回退为 URL host。前端 `init` 与打开历史菜单时读取 `browser_history_list`，通过事件实时更新 store。

### 2.3 安全

- `capabilities/workspace.json` 使用 `"webviews": ["workspace"]`（不是 `"windows"`）：只有主 WebView 获得能力；`browser-tab-*` 不匹配任何 capability，IPC 全部拒绝。
- 协议白名单：仅 `http/https/about:blank`；地址栏与 `on_navigation` 双重校验；不允许 `file://`、`javascript:` 等。
- 地址栏输入：裸域名补 `https://`；非网址拼 `https://www.google.com/search?q=<encoded>`；不合法输入返回校验错误。
- `on_new_window` 由上面的 `taskdock-newtab` 桥接替代（页面无法直接弹出窗口）；`about:blank` 等非 http(s) 目标不转标签。
- 不配置任何 `remote` 能力。

### 2.4 下载

- wry/Tauri 的 `on_download` 在子 WebView 上实测不触发，改为用 `webview2-com` 直接注册 `ICoreWebView2_4::DownloadStarting` 与下载操作 `StateChanged`：
  - `DownloadStarting`：把 `ResultFilePath` 改到系统「下载」目录 + 不冲突文件名（重名追加 ` (n)` 后缀），`SetHandled(true)` 隐藏默认下载弹窗；写入下载记录（`requested`）。
  - 下载操作 `StateChanged` 变为完成/中断：更新记录为 `finished` / `failed` 并推送。
- 下载记录内存环形上限 100，不持久化；命令：`browser_list_downloads`、`browser_open_download`、`browser_reveal_download`、`browser_clear_downloads`。
- 验收注意：Playwright 建立 CDP 连接会抑制 WebView2 宿主 `DownloadStarting` 事件；脚本验收在断开 CDP 后用原始 CDP `Input.dispatchMouseEvent` 真实点击下载链接，落盘后重连验证下载面板（真实用户无 CDP 连接不受影响）。

### 2.5 会话恢复

- 设置键 `browser_session`（`application_settings`，JSON，当前 `version: 2`）：
  `{ version: 2, tabs: [{ url, title, zoom }], activeIndex, updatedAt }`
- 只存 http/https、最多 20 条、跳过空白页与重复 URL；`zoom` 缺省 1.0，归一化时非有限回退 1.0、限幅 0.5–2.0 并保留两位小数；读取时同样归一化，损坏回退空会话。
- 进入浏览器模块时首次可见才加载并重建标签列表；不在应用启动时预建 WebView。
- 恢复策略：活动标签立即创建子 WebView 并加载；其余标签在首次切换激活时再创建 WebView 并加载（惰性，避免一次创建多个 WebView2）。
- 每次标签集合/激活标签变化后由前端防抖保存（`browser_session_save`）。

### 2.6 浏览历史

- 设置键 `browser_history`（`application_settings`，JSON，当前 `version: 1`）：
  `{ version: 1, entries: [{ url, title, visitedAt }] }`（camelCase）。
- 只记录 http/https 页面，同一 URL 去重保留最新一条并移到最前；标题为空回退 host，标题最多 200 字符，条目最多 200 条；缺失或损坏回退空列表。
- 命令：`browser_history_list`、`browser_history_clear`（清空写回空历史并返回空数组）；记录由 Rust 页面加载/标题回调负责，不暴露前端写入命令。
- 历史菜单与地址栏建议共用 store `history`：初始化加载、历史菜单打开时 `refreshHistory`、收到 `browser://history-changed` 时覆盖更新。

### 2.7 网址库互通

- 收藏当前页：按规范 URL 查 `useNavigationStore.targets`；已登记切换 `favorite`；未登记 `navSaveTarget({ target_type:"url", url, display_name, overwrite_name:true })`（未分组）。
- 书签菜单：320px 宽浮层内按「已收藏 / 各分组 / 未分组」分段，段内为三列卡片网格（`WebsiteFavicon` 24px 图标在上、站名在下，名字最多两行，host 在 `title`），点击在当前标签内嵌打开。收藏项只在「已收藏」出现一次，分组与未分组段一律排除收藏，避免同一网址重复两次。打开期间注册 `overlayStack`（menu 层）隐藏原生子 WebView，Esc/外部点击关闭。
- 导航成功时 Rust 按 URL 匹配已登记 URL 目标并调用 `navigation::target_resolver::bump_use`（不新增 URL 记录）。
- 现有「应用与网址」页网址卡片：保留外部打开，新增「在 Task Dock 浏览器中打开」入口（写入共享待打开请求后切到 `browser` 模块）。

## 3. 按需加载（ON_DEMAND_LOADING §9）

1. 页面代码何时加载：首次可见时由 `FeatureView` 加载 `page:browser` → `BrowserPanel`。
2. 业务数据何时获取：进入模块时分页读取 `browser_session`、网址库；不预取。
3. 重型服务何时初始化：用户首次导航或恢复会话时创建子 WebView（Rust `embedded_browser` 状态由 `manage` 托管，本身不做后台活动）。
4. 页面离开后如何处理：`instance: keep`，页面隐藏；隐藏时释放子 WebView 可见性（`browser_hide_all`），不删除标签，返回时恢复。
5. 后台资源由谁管理：Rust `BrowserState`（标签/下载记录）；关闭标签时 `Webview::close()` 并从状态移除；窗口关闭由 Tauri 回收子 WebView；前端事件监听随页面卸载清理。
6. 是否需要缓存：会话写入设置键 `browser_session`，标签集合/激活变化时保存，读侧归一化；下载记录仅内存。
7. 是否允许预加载：`preload: hover`（仅取代码，不创建 WebView）。
8. 如何释放资源：前端 `useEffect` 清理 ResizeObserver/事件订阅；Rust 标签关闭/清空/窗口销毁回收。

## 4. 验收矩阵

| 编号 | 场景 | 自动化（2026-12-17） | 真机（2026-12-18 Dev 脚本验收） |
|---|---|---|---|
| B1 | 左栏一级入口、路由、空白起始页；切走/返回不残留遮挡 | 已通过：导航契约、feature/workbenchLayout/rail 契约、`BrowserPanel.test.tsx` | 通过：独立桌面 Dev 实例进入「浏览器」，单输入框且自动聚焦，空白标签不创建子 WebView |
| B2 | 地址栏 URL / 关键词（Google）、前进/后退/刷新/停止 | 已通过：store/组件测试；Rust `url.rs` 单测已编写、未执行 | 部分通过：裸回环地址补 `http://` 并真实加载；前进/后退/刷新验证通过；关键词拼装 `https://www.google.com/search?q=...` 通过（外网不可达，未验证 Google 结果页）；停止未单独验证 |
| B3 | 多标签新建/切换/关闭；`target=_blank` 转应用内新标签 | 已通过：`browserStore.test.ts`（13 项）、`BrowserPanel.test.tsx`（8 项） | 通过：新建/切换/标题同步；子页面真实点击 `target=_blank` 经 `taskdock-newtab` 桥接打开第 3 个标签并创建独立子 WebView |
| B4 | 收藏与网址库互通；「应用与网址」页入口 | 已通过：`AppsPanel.test.tsx`（66 项）、`BrowserWorkspace.test.tsx` | 通过：收藏星标、书签菜单列出；应用与网址页「在 Task Dock 浏览器中打开」切回浏览器并新增标签 |
| B5 | 下载落系统下载目录、重名去重；面板打开/定位 | 组件测试已通过；Rust `downloads.rs` 6 个单测已编写、未执行 | 通过：断开 CDP 后原始 CDP 鼠标点击下载链接，文件落系统下载目录且内容一致；重连后下载面板显示文件名与「已完成」；重名去重/打开/定位未单独验证 |
| B6 | DevTools 开关 | 未执行 | 通过：点击工具栏 DevTools 按钮后出现 `devtools:` CDP 目标 |
| B7 | 弹层/切模块隐藏；窗口缩放与 DPI 边界 | 组件测试已通过（不可见/弹层触发 `browser_hide_all`）；DPI 未验证 | 未执行（未做真实弹层遮挡/DPI/缩放像素验证） |
| B8 | 重开应用恢复上次标签页 | store 会话恢复/防抖保存测试已通过；Rust `session.rs` 5 个单测已编写、**未执行** | 通过：退出后用同一隔离数据目录重启，「首页 + /second」按 URL 去重恢复，活动标签立即加载，非活动标签切到时才创建子 WebView |
| B9 | 远程页 IPC 全部被拒；主 WebView 核心命令正常 | 未执行 | 通过：子 WebView 页面内调用 `browser_list_downloads` 被拒（not allowed/插件不可用）；主 WebView 全部浏览器命令正常 |
| B10 | v2：页面缩放菜单（放大/缩小/重置），真实作用于子 WebView | 已通过：`browserStore.test.ts`、`BrowserPanel.test.tsx` | 通过：缩放按钮显示 100%，菜单放大两次显示 120%，子页面 `devicePixelRatio` 由 1.25 增至 1.5（真实缩放生效）；「重置为 100%」恢复 |
| B11 | v2：标签拖拽排序 | 已通过：store `moveTab` 测试 | 通过：将首页标签拖到第三个位置后顺序由 `[Home, Second, Second]` 变为 `[Second, Second, Home]` |
| B12 | v2：标签右键菜单（重新加载/复制网址/关闭其他/关闭右侧） | 已通过：store 关闭其他/关闭右侧/按标签重载测试；组件菜单项断言 | 通过：右键菜单四项齐全；「重新加载」触发后台标签重新请求；重启恢复后「关闭其他标签」仅保留被操作标签 |
| B13 | v3：地址栏输入建议（搜索行 + 其他标签 + 书签），Esc 收起保持焦点，选择建议导航 | 已通过：`addressSuggestions.test.ts`（v4 后 5 项）、`BrowserPanel.test.tsx` 键盘选择/焦点保持断言 | 通过：输入 `accept` 显示「搜索「accept」」与书签「Acceptance Home」；Esc 收起且地址栏保持焦点；↓ 重新展开后点击书签建议重新导航首页 |
| B14 | v3：新标签页「常用网站」快捷入口 | 已通过：`BrowserPanel.test.tsx` 快捷入口展示与点击打开 | 通过：新建空白标签显示「常用网站」与「打开「Acceptance Home」」，点击后当前标签加载首页并创建子 WebView |
| B15 | v3：页面缩放随会话恢复 | 已通过：`browserStore.test.ts` 会话读取（缺省/限幅）/保存 `zoom` 测试 | 通过：首页标签调至 130%（重启前 `devicePixelRatio` 1.625），重启后缩放按钮显示 130% 且子 WebView `devicePixelRatio` 恢复为 1.625 |
| B16 | v4：浏览历史记录与工具栏历史菜单 | 已通过：`BrowserPanel.test.tsx` 历史菜单展示/点击打开/事件更新/清空；`browserStore.test.ts` 历史加载/刷新/清空；Rust `history.rs` 单测已编写、未执行 | 通过：访问 `/history-entry` 后离开，历史菜单列出「Acceptance History Entry」「Acceptance Home」等记录（截图 `C-09-history-menu.png`） |
| B17 | v4：地址栏建议接入浏览历史 | 已通过：`addressSuggestions.test.ts` 历史建议排序/去重/过滤非 http(s) | 通过：新标签输入 `history entry` 显示带「历史」标记的「Acceptance History Entry」建议（`C-10-history-suggestion.png`），点击在当前标签打开 `/history-entry` |
| B18 | v4：浏览历史持久化与清空 | 已通过：`browserStore.test.ts` 清空失败 notice；`BrowserPanel.test.tsx` 清空后空状态 | 通过：重启后历史菜单仍保留记录（`C-11-history-persisted.png`）；点击「清空历史记录」后显示「暂无历史记录」且无历史条目 |
| B19 | v5：常用网站卡片显示站点图标 | 已通过：`BrowserPanel.test.tsx` 断言图标位渲染 `WebsiteFavicon`（真实 data URL 图片）、不再出现通用地球 `svg` | 通过：卡片图标为站点图标组件，回环夹具站点按安全策略回退为站点名首字「A」头像（`C-08-newtab-quicklinks.png`）；公网站点探针见 B20 |
| B20 | v5：地址栏聚焦只有一层焦点环 | 未单独自动化（组件测试只断言可达性） | 通过：聚焦后计算样式 `border-color` 为 `rgba(0,0,0,0)`、`box-shadow` 为 1.5px 强调色 + 4px 14% 外扩；截图 `C-12-address-focus.png` 逐像素采样只有一条强调色实线 + 外侧淡晕，无「白缝 + 第二圈」 |
| B21 | v6：起始页居中搜索框（与地址栏并存、回车导航、Esc 清空、单层焦点） | 已通过：`BrowserPanel.test.tsx` 居中搜索框存在/combobox 仍为 1/默认焦点在地址栏/Esc 清空/回车导航且不新增标签 | 通过：空白标签内 `.browser-panel input` 为 2 且 combobox 为 1；居中框回车导航 `/second`（地址栏同步、标签标题更新、复用当前空白标签），聚焦计算样式为 `rgba(0,0,0,0)` 边框 + 1.5px/4px 外扩（`C-13-newtab-search-focus.png`） |
| B22 | v7：常用网站卡片为「图标在上、名字在下」speed dial 版式 | 已通过：`BrowserPanel.test.tsx` 快捷入口断言（图标组件 + 名称按钮可点击），版式由样式承担 | 通过：`C-08-newtab-quicklinks.png` 显示 28px 图标在上、站点名在下（长名换行到两行），卡片默认无边框、hover 出描边；点击仍正常导航 |
| B23 | v8：书签菜单卡片化（图标 + 站名）与收藏去重 | 已通过：`BrowserPanel.test.tsx` 新增用例——菜单内只有 1 张卡片、卡片含图标位与站名、不再出现「未分组」段 | 通过：种入 DeepSeek / QQ邮箱 两个公网书签后，菜单显示 3 张卡片（每个收藏只出现一次），DeepSeek 与 QQ邮箱 图标为真实 favicon 图片（`C-14-bookmarks-cards.png`），回环夹具站点回退首字「A」 |

### 4.1 构建验证记录（2026-12-17）

- Rust：前几轮重编拿不到编译输出（旧 Dev 监听把 rustc 输出写在它自己的控制台）；第 6 轮通过采样该控制台缓冲定位到唯一错误——`mod.rs` 中 `use manager::BrowserState;` 未公开，导致 `lib.rs` 引用私有导入（E0603），改为 `pub use` 后第 7 轮于 00:46 编译链接成功，并启动工作台窗口（`WORKBENCH_WINDOW_CREATED label="workspace"`）。
- 前端：`npx tsc --noEmit` 通过；新增与受影响测试通过（`WorkbenchShell.test.tsx` 77 项复跑通过；`catalogs.test.ts` 存在既有 key 重复失败，与本次无关）。
- Rust 单元测试：`cargo test` 未执行——旧 Dev 监听（PID 133596，无受管标记）持续占用 Windows 重型构建名额，共享入口会无限等待。

### 4.2 真机脚本验收（2026-12-18）

- 命令（仓库根）：`node scripts/acceptance/embedded-browser.mjs [Dev task-dock.exe]`。
- 机制：`isolated_desktop.py` 独立 Win32 桌面 + `TASK_DOCK_DATA_DIR`/`WEBVIEW2_USER_DATA_FOLDER` 隔离 + 本地 HTTP 夹具站 + Playwright CDP 真实交互；下载步骤断开 Playwright，用原始 CDP `Input.dispatchMouseEvent` 真实点击避免 CDP 对宿主 `DownloadStarting` 的抑制。
- 最近通过记录（含 v4）：`tmp/acceptance/embedded-browser/run-20261218104510/`（`trace.jsonl`、`C-*.png`、`r1-app.log`/`r2-app.log`）；退出码 0，记录 `passed`。v3 基线：`run-20261218043822/`；v2 基线：`run-20261218022122/`；v1 基线：`run-20261218020718/`。
- v4 覆盖（2026-12-18 `run-20261218104510`）：`v4-history-menu`（访问独立页 `/history-entry` 后离开，历史菜单列出历史页与首页）、`v4-history-suggestion`（空白新标签输入 `history entry` 显示带「历史」标记的建议并点击打开）、`v4-history-persistence-clear`（重启后历史仍保留；点击清空显示「暂无历史记录」且无历史条目）；v1–v3 全部项（B1–B6、B8–B15）回归通过。前端单测 `addressSuggestions.test.ts` 5 + `browserStore.test.ts` 17 + `BrowserPanel.test.tsx` 13 = 35 passed；`npx tsc --noEmit` 通过。
- v3 覆盖（2026-12-18 `run-20261218043822`）：`v3-address-suggestions`（书签匹配、搜索行、Esc 保留焦点、↓ 重开、点击导航）、`v3-newtab-quicklinks`（常用网站展示 + 点击打开 + 子 WebView 加载）、`v3-zoom-persist`（130% 缩放重启后按钮显示 130% 且 `devicePixelRatio` 恢复 1.625）；v1/v2 全部项（B1–B6、B8–B12）回归通过。前端单测 `addressSuggestions.test.ts` 4 + `browserStore.test.ts` 16 + `BrowserPanel.test.tsx` 12 = 32 passed；`npx tsc --noEmit` 通过。
- v2 覆盖（2026-12-18 `run-20261218022122`）：`v2-zoom`（120% 时 `devicePixelRatio` 1.25→1.5，再重置 100%）、`v2-tab-drag-reorder`、`v2-tab-context-menu`（菜单项齐全 + 后台标签重新加载）、`v2-tab-close-others`；其余 v1 项（B1–B6、B8、B9）全部回归通过。前端单测 `browserStore.test.ts` 15 + `BrowserPanel.test.tsx` 9 = 24 passed；`npx tsc --noEmit` 通过。
- v2 实现说明：新增 Rust 命令 `browser_set_zoom`（`manager::set_zoom` 限幅 0.5–2.0 后经 `ICoreWebView2Controller::SetZoomFactor` 应用），前端 `browserStore.ts` 新增 `zoom`（v3 起随会话持久化）、`setZoom`/`reloadTab`/`moveTab`/`closeOtherTabs`/`closeTabsToRight`，新建 `BrowserZoomMenu.tsx`，`BrowserTabStrip.tsx` 增加 HTML5 拖拽与标签右键菜单，文案与样式同步。
- v3 实现说明：新增 `addressSuggestions.ts`（纯函数，搜索行 + 其他标签 + 网址库收藏/书签，最大 7 条）；`BrowserToolbar.tsx` 地址栏改为 `role=combobox` 并渲染建议 `listbox`，打开时注册 `overlayStack` 隐藏原生子 WebView；`ensureActiveNative(bounds, { preserveHostFocus })` 在收起建议时保留地址栏焦点；`BrowserNewTab.tsx` 展示「常用网站」快捷入口（收藏优先，最多 8 个）；Rust `session.rs` 升级 `SESSION_VERSION = 2`，`SessionTab` 增加 `zoom`（缺省 1.0，归一化限幅 0.5–2.0），`browserStore` 保存/恢复 `zoom` 并在重建子 WebView 时应用。脚本验收适配：地址栏 `role=combobox` 与全局搜索框区分（限定 `.browser-panel` 内计数）；`getByLabel("地址栏")` 需 `{ exact: true }` 以避免匹配建议列表 `地址栏建议`。
- v4 实现说明：新增 Rust `history.rs`（`BrowserHistory`/`HistoryEntry`、`normalize_history`、`history_from_value`、`add_entry` 与 4 个单测）与命令 `browser_history_list`/`browser_history_clear`（设置键 `browser_history`，`version: 1`，最多 200 条）；`manager.rs` 在 `on_page_load(Finished)` 与 `on_document_title_changed` 的阻塞线程中调用 `record_history_for_url` 并推送 `browser://history-changed`；前端 `lib/browser.ts` 增加历史类型/命令/事件订阅，`browserStore.ts` 增加 `history`/`setHistory`/`refreshHistory`/`clearHistory`；新增 `BrowserHistoryMenu.tsx` 与工具栏历史按钮；`addressSuggestions.ts` 增加历史匹配（排序：搜索 → 标签 → 历史 → 书签，按 URL 去重）；文案/样式与验收脚本同步（夹具新增 `/history-entry` 页面）。
- v5 实现说明（视觉缺陷修复）：① 常用网站卡片图标由固定 Lucide 地球改为复用全局 `WebsiteFavicon`（与「网址」页/全局搜索同一条 `nav_website_favicon` 链路：真实 favicon → 失败回退站点名首字主题色头像），图标位去掉色块底衬；② 地址栏 `:focus` 只保留一层焦点表达（`border-color: transparent` + `1.5px` 强调贴边 + `4px` 14% 外扩），移除原来的「强调色 1px 边框 + `--focus-ring` 白隙 + 强调环」三层同心边。验收脚本新增 `v5-address-focus-single-ring`（等 320ms 过渡结束后读计算样式）、`v5-live-site-favicon`（国内可直连站点探针，抓取策略禁用系统代理，失败记为 skip 不伪造通过）与常用网站图标断言。
- v6 实现说明：`BrowserNewTab.tsx` 新增居中搜索框（本地草稿状态 + `submitNavigation`，Esc 清空，`role=search` + `input type=search` 以便与地址栏 `combobox` 区分），`browser.css` 新增 `.browser-newtab-search*`（焦点只由容器 `:focus-within` 画，内层 input 重置边框/阴影）；`BrowserPanel` 的 `hostFieldFocused` 扩展到 `.browser-newtab-search`，弹层收起时不会抢走居中搜索框焦点；文案 `browser.newTabHint` 改为「在搜索框或地址栏输入网址、关键词…」并新增 `browser.newTabSearchAria`。验收脚本新增 `v6-newtab-search`，并把 B1 的「仅一个输入框」断言改为「`.browser-panel input` 为 2、combobox 仍为 1」。
- v7 实现说明：`BrowserNewTab.tsx` 卡片结构改为「图标（`WebsiteFavicon` 28px）+ 名称」，移除卡片内的 host 行（host 仍在 `title` 提示里）；`browser.css` 的 `.browser-newtab-shortcut` 改为纵向居中、112px 宽、默认透明边框与背景（hover 才出现描边 + 浅底），名称用两行 `-webkit-line-clamp` 并给 `min-height` 保持卡片等高。
- v8 实现说明：`BrowserBookmarksMenu.tsx` 的条目改为卡片（`WebsiteFavicon` 24px + 站名，host 移入 `title`），每段内容包进 `.browser-bookmarks-grid`（三列 grid）；`grouped`/`ungrouped` 过滤掉收藏项，修掉同一收藏既出现在「已收藏」又出现在「未分组」的重复；`browser.css` 菜单宽度 260→328px，新增 `.browser-bookmark-card*` 与 grid 样式（默认透明、hover 出描边与浅底、`focus-visible` 单层焦点环）。验收脚本新增 `v8-bookmarks-cards`：先经 IPC 种入 DeepSeek / QQ邮箱 两个公网书签（星标动作会 reloadTargets 带进前端），再断言每张卡片有图标位与站名、存在真实 favicon 图片、收藏项不重复。
- 验收中发现并修复的问题：
  1. 子 WebView 上 Tauri `on_new_window` 与 `on_download` 回调不触发：改为 `initialization_script` + `taskdock-newtab` 协议导航（`NavigationStarting` 拦截）实现新标签；下载改为 `webview2-com` 直接注册 `DownloadStarting`/`StateChanged`。
  2. 子 WebView 无导航白名单事实校验：`NavigationStarting` 自定义处理器与 `on_navigation` 双重保留协议白名单。
  3. Playwright CDP 连接会抑制宿主下载事件（仅验收工具链边界，非产品缺陷）：验收脚本绕过方式见上。
- 未覆盖边界：真实 Google 结果页（外网不可达）、下载取消/失败态与打开/定位按钮、真实弹层遮挡与 DPI/窗口缩放像素（B7）、Rust 单元测试（构建名额被旧 Dev 监听占用，未获授权结束）。