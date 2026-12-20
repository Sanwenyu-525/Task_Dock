# 内嵌浏览器（工作台一级模块「浏览器」）

> 文档状态：实现中（2026-12-18，含 v2：页面缩放/标签拖拽/标签右键菜单；v3：地址栏建议、新标签页常用网站、缩放随会话恢复；v4：浏览历史持久化、历史菜单、地址栏建议接入历史；v5：常用网站真实站点图标、地址栏聚焦单层焦点环；v6：起始页居中搜索框；v7：常用网站卡片改 speed dial 版式；v8：`window.open` 登录弹窗保留真实窗口；v9：书签菜单卡片化；v10：导入 Chrome/Edge 本地书签；v11：标签页站点图标；v12：加载完成但页面空白时的重新加载提示条；v13：标签栏视觉精修与焦点/可读性打磨；v14：非活动标签隐藏满 1.2s 仍未被切回时经 WebView2 `TrySuspend` 挂起、重新显示前 `Resume`，释放后台渲染进程内存；v15：标签图标补全——未点击的后台恢复标签也通过全局图标服务主动加载 favicon，并优先使用栅格图标替代 WebView2 对暗色 SVG 的白字变体；v16：浏览器键盘快捷键——宿主页面 `keydown` 与子 WebView 的 WebView2 `AcceleratorKeyPressed` 两条路径共用一套动作分发：Ctrl+T/W/L/R、Ctrl+Tab/Ctrl+Shift+Tab、Ctrl+1…9、Ctrl+=/-/0、Ctrl+Shift+I/F12、Alt+←/→/D、F5、Esc；v17：页面内查找 Ctrl+F / Ctrl+G / F3，页内高亮与计数、Enter/Shift+Enter 切换、Esc 关闭；v18：下载进度条与取消、中断原因归类、下载记录持久化与重启归一化；v19：重新打开已关闭标签 Ctrl+Shift+T（LIFO 关闭栈上限 20，标签右键菜单入口）；v20：标签静音与音频状态——标签栏喇叭按钮（播放中/已静音时替代图标位）与标签右键菜单静音/取消静音，WebView2 原生音频事件推送，关闭栈保留静音偏好）。与 [应用与网址](../../apps/browser/README.md)（网址管理与外部浏览器启动器）是两套能力：本模块在大窗口内渲染真实网页。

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
- v8 能力（缺陷修复）：`window.open` 不再一律改写成同标签导航。普通页面仍进应用内新标签，OAuth/SSO 登录弹窗（`accounts.google.com` 等登录域名、GitHub/X/Discord/Slack 的授权路径、`about:blank`）交回 WebView2 开真实弹窗，保留 `window.opener` 与可用的 `WindowProxy`，修复「用 Google 登录时弹出空白页」。
- v11 能力：标签栏显示站点真实 favicon（由 WebView2 `ICoreWebView2_15::GetFavicon` 取 PNG data URL，经 `browser://tab-updated` 的 `favicon` 字段推送），加载中显示转圈、无图标（或页面未声明图标被清空）回退地球图标；图标不写入会话，重启后随子 WebView 重建重新获取。
- v9 能力：书签菜单改为卡片网格（三列，图标在上、站名在下，与起始页常用网站同一套版式）；同时修掉「收藏项既在『已收藏』又在『未分组』出现两遍」的重复条目。
- v10 能力：书签菜单可导入 Chrome / Edge 的本地书签（只读原 `Bookmarks` 文件）：只收 http/https、按规范化 URL 去重、第一层书签文件夹映射成浏览器分区、重复导入幂等；导入结果在菜单内显示汇总并立即刷新网址库与分区。
- v12 能力：页面加载完成但文档没有任何可见内容（典型如 Google 付款中心那类只靠外链脚本启动的空壳页）时，工具栏下方显示提示条并说明「可能是站点脚本未加载完成」，提供「重新加载」与关闭提示；正常有内容的页面不显示。
- v13 能力（视觉精修，参考 Chrome 桌面标签栏与文件工作区目录标签的肩线弧面）：标签栏改为 Chrome/Material You 式分区——背景标签不再带外框，以 1px 细竖线分隔相邻背景标签（悬停标签自身与紧邻处分隔线隐藏），悬停显示圆角矩形底；活动标签白底、四角 8px 圆角（底部两角为凸弧圆角），底部以 1px 同色分隔线收口——标签栏底部分隔线全程贯通，不再绘制两侧外扩的白色肩线弧面（2026-12-19 按实机反馈修订，实现见 §4.2 末条）；轨道 40px、页签 34px、最大 216px / 最小 108px 宽度（宽屏少截断长标题、窄屏收缩后横向滚动）、16px 站点图标、活动标题 600 字重；新建按钮 30px 并与页签圆角一致；仅活动页签的关闭按钮进入 Tab 顺序（`roving tabindex`），支持减少动效偏好。
- v14 能力（内存）：非活动标签隐藏满 1.2s 仍未被切回时经 WebView2 `ICoreWebView2_3::TrySuspend` 挂起、重新显示前 `Resume`（暂停页面脚本定时器/动画并让系统回收渲染进程内存；窗口期内切回/重新显示则放弃挂起，避免快速切换标签的冻结-换页抖动）；离开浏览器模块/窗口不可见/回到空白起始页时连活动标签一并挂起，仅被全局弹层临时遮挡时只隐藏不挂起。
- v15 能力（标签图标补全）：标签栏图标改为优先复用全局 `nav_website_favicon`（与「网址」页、书签、常用网站同一条带 7 天缓存的栅格图标链路）——恢复会话后尚未点击、尚未创建子 WebView 的后台标签也会立即主动加载图标；同时优先采用该服务返回的可见栅格图标，避免 ChatGPT 这类在 SVG 里内嵌 `prefers-color-scheme: dark` 白色变体的图标被 WebView2 光栅化成透明白字、在浅色活动标签上看不见。全局图标服务未就绪/失败（内网、登录后站点、本地验收站点）时回退到 WebView2 推送的 `tab.favicon`，仍没有则回退地球占位；图标仍不写入会话。
- v16 能力（键盘快捷键）：Ctrl+T 新建标签、Ctrl+W 关闭当前标签、Ctrl+L / Alt+D 聚焦并全选地址栏、Ctrl+R / F5 重新加载、Esc 停止加载（仅加载中）、Alt+←/→ 后退/前进、Ctrl+Tab / Ctrl+Shift+Tab 循环切换标签、Ctrl+1…8 切到第 N 个标签、Ctrl+9 切到最后一个标签、Ctrl+= / Ctrl+- / Ctrl+0 放大/缩小/重置缩放、F12 / Ctrl+Shift+I 打开 DevTools（WebView2 无关闭 API，关闭用 DevTools 窗口自身关闭按钮）。焦点在主页面（工具栏/标签栏/空白起始页）时由宿主 `keydown` 处理；焦点在原生子 WebView 时由 WebView2 `AcceleratorKeyPressed` 拦截后经 `browser://shortcut-requested` 转发给宿主，两条路径共用同一个 store 分发动作；全局弹层打开时不响应。
- v17 能力（页面内查找 Ctrl+F）：Ctrl+F 打开工具栏下方的查找条并聚焦输入框（空白起始页忽略；已打开时再按全选查询文本）；输入即查（大小写不敏感，仅活动标签顶层主文档，跳过隐藏文本，匹配上限 5000）：全部匹配黄色高亮、当前匹配橙色高亮，计数显示「当前/总数」，无匹配显示「无结果」；Enter / Ctrl+G / F3 下一个，Shift+Enter / Ctrl+Shift+G / Shift+F3 上一个，循环回绕并把当前匹配滚入视口；Esc 或关闭按钮关闭并清除高亮、把焦点还给页面（查找条打开时 Esc 优先关闭而不是停止加载）；切/关/新建标签时清除旧标签高亮并重置，页面加载完成后按当前查询自动重跑。不查 iframe / Shadow DOM / PDF / 输入框值，无正则、区分大小写、整词开关。
- v18 能力（下载进度 / 取消 / 记录持久化）：进行中的下载项显示进度条（`role="progressbar"`，`aria-valuenow/aria-valuemax` 为已接收/总字节；总量未知时显示不确定动画条 + 已下载字节）与「百分比 · 已下载 / 总量」文本；`BytesReceivedChanged` 更新内存记录并按 ≥200ms 节流推送 `browser://downloads-changed`；进行中项提供「取消下载」按钮调用 `browser_cancel_download(id)` → WebView2 `DownloadOperation.Cancel()`，终态 `canceled`（「已取消」）并 best-effort 删除本次分配目标路径的残留文件；中断终态读取 `InterruptReason` 归类为 `userCanceled / network / file / server / policy / other`，失败项显示原因（网络错误 / 文件错误 / 服务器错误 / 被策略阻止 / 应用重启中断 / 其他原因）；下载记录经设置键 `browser_downloads`（`version: 1`，上限 100）在开始/终态/清除/归一化时同步持久化，重启后恢复历史记录（已完成项可继续打开/定位），上次退出时仍在进行中的记录重启后归一化为 `failed` + `appRestarted`，新下载 id 从已存最大 id 续号；「清除记录」只清终态并落盘、保留进行中。
- v19 能力（重新打开已关闭标签）：`Ctrl+Shift+T` 与标签右键菜单「重新打开关闭的标签」按后进先出恢复最近关闭的网页标签（关闭栈 `closedTabs` 上限 20 条，仅当前运行期内存保存，不写 SQLite）；仅记录非空 `http/https` 标签（空白起始页/`about:blank` 不入栈），保留 URL、标题、缩放与已缓存 favicon；恢复为新 `tabId`、`hasWebview:false` 的新激活标签并追加到标签栏末尾，由现有激活逻辑懒创建子 WebView 重新加载（当只剩一个未使用的空白占位页时直接替换它，不额外保留空白标签）；关闭按钮、中键、`Ctrl+W`、关闭其他/关闭右侧均入栈（开始关闭时同步入栈并防重入；批量关闭按标签栏从左到右入栈，连续恢复先最右再向左）；空栈静默无操作。不恢复页内滚动位置、表单内容、前进后退栈、查找条状态，不跨重启/整页重载保留关闭记录。
- v20 能力（标签静音与音频状态）：当标签正在播放音频或已静音时，图标位改为可点击的喇叭按钮（未静音播放显示 `Volume2`，静音显示 `VolumeX`；`aria-label`/`title` 为「静音「{标题}」」/「取消静音「{标题}」」，仅活动标签可 Tab 聚焦；点击只切换该标签静音，不激活/不切换标签）；未播放且未静音时保持现有 spinner/favicon/地球占位。标签右键菜单在「重新加载」之后提供「静音标签页」/「取消静音」（空白起始页禁用；已恢复但尚未创建子 WebView 的后台标签可先记录静音意图，首次创建 WebView 后应用）。后端通过 WebView2 `ICoreWebView2_8` 注册 `IsDocumentPlayingAudioChanged` / `IsMutedChanged`，读取当前 `IsDocumentPlayingAudio` / `IsMuted` 经 `audio.rs` 纯逻辑去重后推送 `browser://tab-updated` 的 `playingAudio` / `muted` 增量字段；命令 `browser_set_muted(tabId, muted)` 经所属标签 `with_webview` 在 UI 线程调用 `SetIsMuted` 并读回实际状态，命令与事件中去重；`PageLoadEvent::Started` 主动清空播放态（静音状态跨同标签导航/刷新保持）。前端 `browserStore` 的静音请求按标签串行队列合并（快速连续切换按最后意图落地，不被旧响应/事件覆盖），无 WebView 时只记期望状态不调用后端；关闭栈 `ClosedTabEntry.muted` 保留并在 `Ctrl+Shift+T` 恢复后首次创建 WebView 时应用。静音只静音输出、不暂停媒体播放，不改变 v14 的 `TrySuspend` 判定；`muted` 不写入 `browser_session`（重启/整页重载默认未静音）。
- 非目标（v1–v20）：书签导出、扩展、账号同步（Google/Edge 账号里的书签不会自动出现，见 §2.8）、隐身、密码/自动填充、打印、独立设置页、历史搜索框/按时间分组、起始页搜索框的建议下拉、快捷键自定义/设置页；页面内查找的边界见 v17 能力说明（不查 iframe/Shadow DOM/PDF/输入框值，无正则/大小写/整词开关，各标签不独立保留查找条）；下载的边界见 v18 能力说明与 §2.4（断点续传、暂停/恢复、下载速度/预计剩余时间、下载中改文件名/另存为、批量操作、完成通知、下载历史搜索/导出/跨设备同步均不做）；重新打开已关闭标签的边界见 v19 能力说明（不持久化关闭栈、不恢复页面状态/历史栈、不提供历史关闭列表界面）；标签静音的边界见 v20 能力说明（仅按标签静音、不按站点静音、不持久化到会话、不暂停媒体、不提供音量控制/静音快捷键）。

## 2. 架构

```text
前端 src/components/browser/
├─ BrowserPanel.tsx          页面编排：可见性门控、几何同步、离开/弹层隐藏、会话恢复
├─ BrowserTabStrip.tsx       标签栏（新建 / 切换 / 关闭 / 加载态 / 拖拽排序 / 右键菜单）
├─ BrowserToolbar.tsx        后退/前进/刷新/停止、地址栏与输入建议、缩放菜单、收藏、书签菜单、历史菜单、下载、DevTools
├─ BrowserFindBar.tsx        页面内查找条（v17）：查询输入、计数、上一个/下一个/关闭
├─ BrowserZoomMenu.tsx       工具栏缩放按钮与菜单（放大/缩小/重置 100%）
├─ BrowserHistoryMenu.tsx    工具栏历史记录菜单（最近访问、点击打开、清空）
├─ BrowserNewTab.tsx         空白起始页（提示文案 + 常用网站快捷入口，地址输入统一在工具栏地址栏）
├─ addressSuggestions.ts     纯函数：地址栏建议（搜索行 + 其他标签 + 浏览历史 + 网址库收藏/书签）
├─ BrowserDownloadsPanel.tsx 下载记录面板（v18：进度条/取消/失败原因/持久化记录）
├─ downloadProgress.ts       纯函数：字节格式化、进度百分比、中断原因映射（v18）
├─ browserStore.ts           zustand：tabs/activeId/downloads/history/会话初始化 + 事件订阅
└─ browser.css
src/lib/browser.ts           类型化 invoke / listen 桥接（事件名、返回类型）

Rust src-tauri/src/embedded_browser/
├─ mod.rs                    命令（tauri::command）与公开导出
├─ manager.rs                标签生命周期、子 WebView 创建/显隐/边界/销毁、事件推送、浏览历史写入
├─ url.rs                    纯函数：地址栏输入归一化、协议白名单、Google 搜索拼装
├─ session.rs                纯函数：会话序列化/过滤/上限
├─ history.rs                纯函数：浏览历史规范化/去重/上限与设置值解析
├─ blank.rs                  页面空白探测脚本与结果解析（加载完成后延迟两轮探测）
├─ find.rs                   页面内查找脚本构建与结果解析（v17）
└─ downloads.rs              纯函数 + 下载记录状态：命名去重、环形上限、按 id 进度/终态、中断原因归类、browser_downloads 持久化与重启归一化（v18）
```

### 2.1 标签与子 WebView

- 一个标签对应一个子 WebView `browser-tab-<id>`，挂在 `workspace` 窗口上（`Window::add_child`，Tauri `unstable` 特性）。
- 同一时刻只显示 active 标签；其余隐藏（`Webview::hide`）。
- 空白新标签没有 URL，不创建子 WebView；首次导航时才创建。
- 地址输入有两处入口，行为一致（都走 `browser_resolve_input` 的同一套网址/Google 搜索规则）：工具栏地址栏（含建议下拉）与空白起始页居中搜索框。新建或切换到空白标签时自动聚焦工具栏地址栏；页面创建/激活后把键盘焦点交给子 WebView，避免地址栏失焦后按键无响应。
- 标签栏（v13，参考 Chrome 桌面/Material You 与文件工作区目录标签）：轨道高 40px、左右内边距 10px、页签间距 6px；页签宽 216px（空间不足时等比收缩，下限 108px；仍不足时横向滚动并自动把活动标签滚入视野），高 34px，顶部圆角 8px；背景标签透明无边框、相邻背景标签间在间距中线画 1px 细竖线（悬停标签自身与紧邻处隐藏），悬停时在页签内显示圆角矩形淡底；站点图标/回退地球 16px；活动标签为 `--color-bg-surface` 白底四角圆角卡片（`border-radius: var(--radius-sm)`，底部两角为 8px 凸弧圆角，圆角外露出灰底与底线）+ 顶部 1px 边框，底边用 `border-bottom: 1px solid var(--color-border-default)` 接入轨道底部 `.browser-tabstrip::after` 的 1px 分隔线——分隔线贯穿整条标签栏，活动标签与两侧背景标签底部显示同一条灰线，不再绘制向外扩的白色肩线弧面（2026-12-19 按实机反馈修订，横向滚动容器不再需要为肩线留内边距），标题 600 字重；关闭按钮 20px 且仅在活动/悬停/键盘聚焦时显示（仅活动页签的关闭按钮 `tabIndex=0`，其余为 `-1`）；「+」为 30px、圆角 8px 图标按钮，紧邻最后一个标签，悬停升为表面底；双击标签栏空白处新建标签页；`prefers-reduced-motion` 下关闭过渡动画。
- 标签图标（v11 基础 + v15 补全）：子 WebView 挂载后注册 `ICoreWebView2_15::FaviconChanged`；事件触发时读 `FaviconUri`，为空则推送 `favicon: null`（清空），否则 `GetFavicon(PNG)` 读流（上限 256 KB）转 `data:image/png;base64,...` 推送 `browser://tab-updated`，与上次相同不重复推送。图标由 WebView2 自己的会话/代理获取，登录后的站点（如 Gmail）也能拿到；前端只存在标签态 `favicon`，不写入会话。v15 起 `BrowserTabIcon` 通过 `useWebsiteFavicon` 订阅全局 `nav_website_favicon`：`http(s)` 标签在标签栏挂载时即发起加载（不等子 WebView，因此恢复后未点击的后台标签也能出图标），渲染优先级为「全局图标服务 `ready` 的 data URL → `tab.favicon`（WebView2 推送）→ 地球占位」；全局服务对加载中/失败保持回退，不阻塞标签切换。
- 标签拖拽排序：HTML5 拖拽，`moveTab(sourceId, targetId)` 调整顺序并保存会话；拖拽中/落点有 `.is-dragging`/`.is-drop-target` 视觉反馈。
- 标签右键菜单：重新加载（仅已创建子 WebView 的标签可用）、复制网址（写入剪贴板，失败提示）、关闭其他标签、关闭右侧标签；菜单打开期间注册 `overlayStack`（隐藏原生子 WebView），外部点击或 Esc 关闭。
- 地址栏建议：输入非空时展开（`role=listbox`），首行固定「搜索「query」」（Google），其后匹配当前其他标签页（标题/URL，排除当前标签）、浏览历史（最新在前，标题/URL）与网址库 URL 目标（收藏优先，过滤隐藏/非 http(s)，按规范化 URL 去重，上限 7 条）。支持 ↑/↓ 高亮、Enter 选中、Esc 收起、Tab 收起、鼠标点击；打开期间注册 `overlayStack`（menu 层）隐藏原生子 WebView；Esc 收起时 `BrowserPanel` 传 `preserveHostFocus` 避免原生 WebView 抢走地址栏焦点。建议列表构建在纯函数 `addressSuggestions.ts`。
- 历史记录菜单：工具栏「历史记录」按钮打开下拉（`role=menu`，`aria-label="浏览历史"`），列出 `history`（最多 30 条，按最近访问倒序），每项显示标题、host、本地时间；点击在当前标签内嵌打开；右上「清空历史记录」调用 `browser_history_clear` 并切换为空状态「暂无历史记录」。打开时调用 `refreshHistory` 并注册 `overlayStack`（menu 层）隐藏原生子 WebView，外部点击/Esc 关闭。
- 地址栏聚焦只画一层：1.5px 强调色贴边 + 4px 极淡外扩（与胶囊搜索 `.ui-search--capsule:focus-within` 同一套表达），聚焦时边框透明；不再叠 `--focus-ring`（2px 表面色间隙 + 3.5px 强调环）与 1px 强调边框，避免读成「两个输入框」。
- 空白新标签页：居中搜索框（`role=search`，`input type=search`，回车导航当前空白标签、Esc 清空；焦点只由容器 `:focus-within` 画一层）、提示文案，以及「常用网站」快捷入口（来自网址库 URL 目标，收藏存在时只列收藏，最多 8 个；无则隐藏），点击后在当前空白标签内打开。卡片为 speed dial 版式：站点图标在上、站点名在下（最多两行，超长省略；host 只留在 `title` 提示里），卡片默认无边框底色，hover 才出现描边与浅底。图标复用全局组件 `WebsiteFavicon`（与「网址」页、全局搜索同一条 `nav_website_favicon` 抓取/缓存链路）：可用时显示站点真实 favicon，抓取失败时显示站点名首字符主题色头像，不再使用通用地球占位；图标位不垫色块底衬。居中搜索框暂不带建议下拉（建议只挂在工具栏地址栏）。
- 离开浏览器模块、窗口不可见或存在全局弹层（`overlayStack`）时隐藏全部子 WebView；恢复后显示 active 标签并同步边界。
- 隐藏标签挂起（v14）：切走/新建活动标签时对隐藏的子 WebView 登记延迟挂起（先 `hide()`；`TabMeta.suspend_token` 记代次、`BrowserInner.visible_tab` 记当前可见标签，等 `SUSPEND_DEBOUNCE` = 1.2s 后仍未被切回/重新显示才调用 WebView2 `ICoreWebView2_3::TrySuspend`，暂停页面脚本定时器/动画，降低 CPU 并让系统回收渲染进程内存）；重新显示前按 `IsSuspended` 调用 `Resume` 再 `show()`，并清掉该标签的挂起 token 使窗口期内到点的旧任务作废。离开浏览器模块、窗口不可见或回到空白起始页时 `browser_hide_all(suspend=true)` 清空可见标记并为全部标签登记延迟挂起（连活动标签一并挂起）；仅被全局弹层临时遮挡（地址建议/书签/历史/标签右键菜单）时只隐藏、不改变挂起计划，避免菜单开关触发挂起-恢复抖动。WebView2 判定不满足休眠条件（加载中、播放音频、被 DevTools/CDP 检查等）时保持运行，不影响浏览。
- 键盘快捷键（v16）：`embedded_browser/shortcuts.rs` 把「虚拟键 + Ctrl/Shift/Alt」映射为语义动作（规则见 §1 v16）；`manager.rs::attach_webview_hooks` 给子 WebView 注册 `ICoreWebView2Controller::add_AcceleratorKeyPressed`，只处理按下（`KEY_DOWN` / `SYSTEM_KEY_DOWN`），修饰键由 user32 `GetKeyState` 读取；命中则 `SetHandled(true)` 屏蔽页面/WebView2 默认处理并 emit `browser://shortcut-requested`（`{ action, index?, tabId }`，`index` 仅 `select-tab` 携带，0 起始），未命中不拦截。宿主页面（焦点在工具栏/标签栏/空白起始页）由 `browserShortcuts.ts::domEventToShortcut` 从 `keydown` 映射同一套动作，输入框/可编辑控件内只放行 Ctrl+T/W/L/R、查找家族（v17：Ctrl+F / Ctrl+G / F3）、Ctrl+数字切换与缩放。两条路径统一交 `browserStore.handleShortcut` 分发：过期来源标签（事件 `tabId` ≠ 当前活动标签）忽略、Ctrl+9（index 8）选最后一个标签、Ctrl+1…8 越界忽略、缩放复用 `setZoom`（步进 0.1，0.5–2.0 限幅）、DevTools 由 `openDevtools` 复用 `browser_open_devtools`（工具栏按钮共用；wry 的 `close_devtools` 在 Windows 为空实现、WebView2 无关闭 API，只负责打开）。Ctrl+L / Alt+D 递增 `focusAddressRequest`，`BrowserToolbar` 先调用 `browser_focus_host`（主 WebView `set_focus`）把键盘焦点交还宿主，再聚焦并全选地址栏。全局弹层打开（`overlayCount > 0`）时不响应宿主快捷键，Esc/方向键仍归弹层。
- 页面内查找（v17）：`embedded_browser/find.rs` 生成 `window.__taskDockFind` 单例脚本（查询串经 JSON 字面量转义；`new` 重扫、`next`/`prev` 复用缓存 `Range` 循环回绕并把当前匹配滚入视口）；`manager.rs::find_in_page` 经 `ExecuteScript` + `ExecuteScriptCompletedHandler`（与空白探测同一模式，1.2s 超时）执行并 `parse_find_result`；命令 `browser_find_in_page(tabId, query, direction)`（`new`/`next`/`prev`）与 `browser_find_clear(tabId)`。脚本用 `TreeWalker` 扫文本节点（跳过 `script/style/noscript/template/textarea`，过滤无 client rect 的隐藏匹配，上限 5000），经 CSS Custom Highlight API（`CSS.highlights` 的 `taskdock-find`（黄）/ `taskdock-find-active`（橙）两个条目，样式优先 `adoptedStyleSheets`、退回 `<style>`）高亮，不修改页面 DOM；不支持 `CSS.highlights` 时降级为只计数 + 滚动。`BrowserFindBar` 是工具栏与内容区之间正常文档流的一行（不注册 `overlayStack`）：显示时 `.browser-viewport` 高度变小，`ResizeObserver` → `browser_set_bounds` 自动收缩子 WebView；从子 WebView 按 Ctrl+F 时先 `browser_focus_host` 再聚焦并全选输入框，关闭时 `browser_focus` 把焦点还给页面。`browserStore` 用请求序号丢弃乱序/过期响应；`stop`（Esc）动作在查找条打开时优先关闭查找条，其次才是停止加载；切/关/新建标签清除旧标签高亮并重置，`tab-updated` 的 URL 变化/加载开始清零计数、`loading:false` 后按当前查询重跑。
- 边界由前端占位元素 `getBoundingClientRect()` 取得（CSS px，与逻辑像素等价），经 `browser_set_bounds` 同步；尺寸为 0 时不显示。

### 2.2 导航与状态

- 导航命令：`browser_navigate` / `browser_back` / `browser_forward` / `browser_reload` / `browser_stop` / `browser_open_devtools` / `browser_close_devtools`。
- 页面内查找命令：`browser_find_in_page` / `browser_find_clear`（见 §2.1 v17）；找不到子 WebView、脚本执行失败或超时都折算为 `{ count: 0, active: -1 }`，不弹错误提示。
- 前进/后退/停止：`with_webview` + `webview2-com` 的 `GoBack/GoForward/CanGoBack/CanGoForward/Stop`。
- 页面缩放：工具栏 `BrowserZoomMenu` 读取活动标签的 `zoom`（默认 1，范围 0.5–2.0，步进 0.1）；`browser_set_zoom(tabId, factor)` 在 `with_webview` 中调用 `ICoreWebView2Controller::SetZoomFactor`，返回实际限幅后的值。空白标签只记录缩放值，首次创建子 WebView 时由 `ensureActiveNative` 在打开成功后补发一次 `browser_set_zoom`。缩放随标签会话保存（`zoom` 字段，Rust 归一化限幅 0.5–2.0，旧会话缺省 1.0），重启恢复后首次创建子 WebView 时重新应用。
- 标题：`WebviewBuilder::on_document_title_changed`；加载状态与 URL：`on_page_load` + `on_navigation`。
- 新标签与弹窗分流：`a[target=_blank]` 与 Ctrl/Cmd+点击由 `initialization_script` 转成一次 `taskdock-newtab://open/?url=<encoded>` 导航，Rust 侧 `NavigationStarting`（COM）取消该导航并发出 `browser://new-tab-requested`，前端在应用内新建标签。`window.open` 改走 Tauri `WebviewBuilder::on_new_window`（wry 的 `NewWindowRequested`）：`embedded_browser::popups::classify_new_window` 判定为登录域名/授权路径/`about:blank` 时返回 `NewWindowResponse::Allow`（WebView2 自己开真实弹窗，`Handled=false` 时把可用 `WindowProxy` 还给 opener）；其余 http(s) 返回 `Deny`，由初始化脚本的 `window.open` 兜底（拿到的是立即关闭的占位窗口，`closed === true`）转成 `taskdock-newtab` 应用内标签。两条路径都不放行非 http(s)/`about:blank` 目标。
- 空白页提示（v12）：`on_page_load(Finished)` 后在阻塞线程按延迟（2.5s、再 5s）通过 WebView2 `ICoreWebView2::ExecuteScript` 运行 `blank.rs::BLANK_PROBE_SCRIPT`：可见文本为空且没有具备实际尺寸的媒体/表单控件时判定空白；首次为空白推送 `browser://page-blank`（`{ tabId, url, blank: true }`），第二轮若页面已渲染出内容推送 `blank: false` 清除提示；期间文档 `href` 变化或标签关闭则放弃本次探测。提示条位于工具栏下方、`browser-body` 上方，占布局高度（原生子 WebView 边界随 ResizeObserver 缩短，不遮挡提示条与按钮）；前端在开始新导航、重新加载、`loading: true` 或收到 `blank: false` 时清除该标签的提示，也可点「关闭提示」手动收起。正常有内容的页面首轮即非空白，不推送事件。
- 事件（emit 到 `workspace`）：
  - `browser://tab-updated`：`{ tabId, url?, title?, loading?, canGoBack?, canGoForward?, favicon? }`（`favicon` 缺省 = 不变；`null` = 清空；字符串 = PNG data URL）
  - `browser://new-tab-requested`：`{ url, sourceTabId }`
  - `browser://downloads-changed`：下载记录数组（v18：开始/终态/取消/清除立即推送；`BytesReceivedChanged` 进度按 ≥200ms 节流推送）
  - `browser://history-changed`：`HistoryEntry[]`（最新在前，写入历史后推送）
  - `browser://page-blank`：`{ tabId, url, blank }`（页面加载完成但无可见内容时为 `true`，后续探测发现内容后为 `false`）
- 浏览历史写入：`on_page_load` 的 `Finished` 与 `on_document_title_changed` 在阻塞线程池调用 `record_history_for_url`（仅 http/https；读取 `browser_history` → `add_entry` 去重置顶/更新标题/限 200 条 → 写回并推送 `browser://history-changed`）；标题为空时回退为 URL host。前端 `init` 与打开历史菜单时读取 `browser_history_list`，通过事件实时更新 store。

### 2.3 安全

- `capabilities/workspace.json` 使用 `"webviews": ["workspace"]`（不是 `"windows"`）：只有主 WebView 获得能力；`browser-tab-*` 不匹配任何 capability，IPC 全部拒绝。
- 协议白名单：仅 `http/https/about:blank`；地址栏与 `on_navigation` 双重校验；不允许 `file://`、`javascript:` 等。
- 地址栏输入：裸域名补 `https://`；非网址拼 `https://www.google.com/search?q=<encoded>`；不合法输入返回校验错误。
- 页面不能任意弹窗：`window.open` 只对登录域名/授权路径/`about:blank` 放行真实弹窗（且弹窗是 WebView2 自己的窗口，不继承应用 chrome，也不匹配任何 capability），其余目标转应用内标签或被拒绝；`target=_blank` 一律转应用内标签。
- 不配置任何 `remote` 能力。

### 2.4 下载

- wry/Tauri 的 `on_download` 在子 WebView 上实测不触发，改为用 `webview2-com` 直接注册 `ICoreWebView2_4::DownloadStarting`、`ICoreWebView2DownloadOperation::add_BytesReceivedChanged` 与 `add_StateChanged`，并持有 `ICoreWebView2DownloadOperation` 句柄（`BrowserState.download_ops`，按下载 id 索引）：
  - `DownloadStarting`：把 `ResultFilePath` 改到系统「下载」目录 + 不冲突文件名（重名追加 ` (n)` 后缀），`SetHandled(true)` 隐藏默认下载弹窗；懒加载持久化记录后登记 `requested`（读取初始 `TotalBytesToReceive` 写入 `totalBytes`，0 表示未知）；若新事件与现有 `requested` 记录同 URL 且同目标路径（WebView2 对部分可自动恢复中断会自动重试、沿用同一目标路径再次触发 `DownloadStarting`），则复用该记录、更新总量并清零进度，不新建重复项；同一记录 id 的多次操作句柄按列表保存在 `download_ops` 中（取消取最新一次句柄），直到终态/清除才释放——实测提前释放旧操作句柄会让 WebView2 不再送达最终失败终态（记录停在 `requested`）；立即推送并落盘。
  - 进度（`BytesReceivedChanged`）：读取 `BytesReceived` / `TotalBytesToReceive` 按 id 更新内存记录的 `receivedBytes` / `totalBytes`；距上次推送 ≥200ms（`PROGRESS_EMIT_INTERVAL_MS`，首次进度立即推送）才 emit `browser://downloads-changed`；进度 tick 不落盘。
  - 终态（`StateChanged` 非 `IN_PROGRESS`）：`COMPLETED` → `finished`（`totalBytes` 为 0 时补成 `receivedBytes`，`receivedBytes` 对齐 `totalBytes`，记录 `ResultFilePath`）；中断 → 读取 `InterruptReason` 交由 `downloads.rs::classify_interrupt_reason` 归类为 `userCanceled / network / file / server / policy / other`，`userCanceled`（同一次运行内由取消按钮触发）落为 `canceled`，其余落为 `failed` + `interruptReason`；清理操作句柄与节流计时；`canceled` 时 best-effort `remove_file(record.path)` 删除本次分配目标路径的残留文件；立即推送并落盘。
  - 取消命令 `browser_cancel_download(id)`：懒加载记录后校验记录存在且仍为 `requested` 且有操作句柄，否则返回 `NotFound` / `Validation` 错误（前端写 notice）；取到最新句柄后在锁外调度到所属标签的 WebView2 UI 线程闭包（`with_webview`，遵守 WebView2 线程模型）调用 `DownloadOperation.Cancel()` 并等待结果（1.5s 超时），终态由 `StateChanged` 回调统一落定并推送（已取消项由终态回调 best-effort 删除残留文件）。
  - 持久化：设置键 `browser_downloads`（`application_settings`，JSON，`version: 1`，`{ version, records }` camelCase，最多 100 条，新记录追加、超出丢最旧）。开始、终态（完成/失败/取消）、清除与重启归一化时同步落盘（与 `record_history_for_url` 同模式，失败静默）；首次访问下载命令或开始下载时懒加载，上次退出时仍为 `requested` 的记录归一化为 `failed` + `interruptReason: "appRestarted"` 并补 `finishedAt` 后回写，`next_download_id` 从已存最大 id 续号（避免重启后 id 冲突串号）。进度 tick 不落盘，因此重启归一化记录的 `receivedBytes` 只反映最后一次落盘值（通常为 0），不承诺精确。
  - 损坏容错：`downloads_from_value` 逐条校验必填字段、未知 state 归一化 failed、重复 id 丢后者、条数截断 100；解析失败/非对象回退空记录，不阻塞下载功能启动。
  - 清除语义：`browser_clear_downloads` 只移除终态记录（`requested` 保留）并清理对应节流计时，随后落盘并返回剩余记录；`browser_open_download` / `browser_reveal_download` 懒加载后要求记录为 `finished`，重启后仍可打开/定位已完成文件。
- 命令：`browser_list_downloads`、`browser_cancel_download`、`browser_open_download`、`browser_reveal_download`、`browser_clear_downloads`。
- 前端：`downloadProgress.ts` 提供 `formatBytes` / `downloadPercent` / `isActiveDownload` / `interruptReasonKey`；`BrowserDownloadsPanel` 对进行中项渲染进度条与「百分比 · 已下载 / 总量」（总量未知显示不确定条 +「已下载 {size}」）和「取消下载」按钮，已完成项保留「打开文件 / 在文件夹中显示」，已取消显示「已取消」，失败项在状态下方显示归类后的原因；`browserStore.cancelDownload` 只调桥接，成功不本地改状态、失败写 notice，统一等 `browser://downloads-changed` 刷新（单一事实来源）。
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

### 2.8 导入 Chrome / Edge 书签

- 命令：`nav_bookmark_sources`（列出 `%LOCALAPPDATA%\Google\Chrome\User Data\` 与 `%LOCALAPPDATA%\Microsoft\Edge\User Data\` 下 `Default`/`Profile *` 里存在的 `Bookmarks` 文件）、`nav_import_bookmarks(path, createGroups)`（只读该文件，上限 20MB）。
- 解析（`navigation/bookmark_import.rs`，纯函数可单测）：按 `roots.bookmark_bar → other → synced` 展开，其余根兜底；只收 http/https（`javascript:`/`file:`/`chrome://` 等逐条跳过并计数）；标题为空回退 host，最多 120 字符；按规范化 URL 去重保留首次出现。
- 落库：网址仍写 `navigation_targets`（`target_type='url'`，不新建表）；书签的**第一层**文件夹映射成 `browser_groups` 同名分区（小写同名复用），直接挂在书签栏/其他书签根上的网址不建分区；单次最多导入 500 条，超出部分标记 `truncated`。
- 幂等：重复导入同一文件只统计为 `existing`，不新增网址、不重复建分区。
- 前端：书签菜单底部「导入浏览器书签」段，打开菜单时拉取来源；点某来源即导入，结果行显示「已导入 N 个网址（新增 A、已存在 B），新建 C 个分区」，随后刷新 `targets` 与 `browserGroups`，导入的书签与分区在同一菜单里立即可见。
- 为什么不会自动带上 Google 账号里的书签：内嵌浏览器是 WebView2 实例，使用 Task Dock 自己的用户数据目录，与 Chrome/Edge 的 profile 隔离；WebView2 也不提供账号同步能力（同步是 Chrome/Edge 客户端功能）。因此只能用上面的方式从**本地书签文件**导入，密码/登录态不参与导入。

## 3. 按需加载（ON_DEMAND_LOADING §9）

1. 页面代码何时加载：首次可见时由 `FeatureView` 加载 `page:browser` → `BrowserPanel`。
2. 业务数据何时获取：进入模块时分页读取 `browser_session`、网址库；不预取。
3. 重型服务何时初始化：用户首次导航或恢复会话时创建子 WebView（Rust `embedded_browser` 状态由 `manage` 托管，本身不做后台活动）。
4. 页面离开后如何处理：`instance: keep`，页面隐藏；隐藏时释放子 WebView 可见性（`browser_hide_all`，离开模块/窗口不可见/空白起始页时 `suspend=true` 一并挂起），不删除标签，返回时恢复。
5. 后台资源由谁管理：Rust `BrowserState`（标签/下载记录）；关闭标签时 `Webview::close()` 并从状态移除；窗口关闭由 Tauri 回收子 WebView；前端事件监听随页面卸载清理。
6. 是否需要缓存：会话写入设置键 `browser_session`，标签集合/激活变化时保存，读侧归一化；下载记录写入设置键 `browser_downloads`（`version: 1`，上限 100），首次访问下载记录命令或开始下载时懒加载，读侧归一化未完成记录。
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
| B22 | v7：常用网站卡片为「图标在上、名字在下」speed dial 版式 | 已通过：`BrowserPanel.test.tsx` 快捷入口断言（图标组件 + 名称按钮可点击），版式由样式承担 | 通过：`C-08-newtab-quicklinks.png` 显示 32px 图标在上、站点名在下（长名换行到两行），卡片默认无边框、hover 出描边；点击仍正常导航 |
| B23 | v9：书签菜单卡片化（图标 + 站名）与收藏去重 | 已通过：`BrowserPanel.test.tsx` 用例——菜单内每项只有 1 张卡片、卡片含图标位与站名 | 通过：种入 DeepSeek / QQ邮箱 两个公网书签后，菜单显示 3 张卡片（每个收藏只出现一次），两个公网站点图标为真实 favicon 图片（`C-14-bookmarks-cards.png`），回环夹具站点回退首字「A」 |
| B24 | v10：导入 Chrome/Edge 本地书签（去重、分区映射、幂等、菜单可见） | 已通过：`BrowserPanel.test.tsx` 书签菜单「从 Chrome（Default）导入」→ 断言 IPC 参数、结果文案与网址库刷新；Rust `bookmark_import.rs` 解析单测 4 项已编写、未执行 | 通过：夹具书签 3 条 → 首次导入 `total 2 / created 2 / groupsCreated 1 / skippedInvalid 1`；二次导入 `created 0 / existing 2 / groupsCreated 0`；「验收分组」分区存在且导入网址归入该分区；重载工作台后书签菜单显示该分区与「验收历史页」卡片（`C-15-bookmarks-import.png`） |
| B25 | v11：标签页显示站点真实 favicon；无图标回退地球；`null` 清空 | 已通过：`browserStore.test.ts` 18 项（含图标写入/保持/清空）、`BrowserPanel.test.tsx` 17 项（含标签栏渲染 `img.browser-tab-favicon` 与清空回退） | 通过（`tmp/acceptance/favicon-probe/run-20261218134612/trace.jsonl`）：夹具页声明 `<link rel=icon>` 后标签栏出现 `data:image/png;base64,...` 图片（naturalWidth 16、complete）；导航到无图标页清空并回退地球；返回后重新出现；真实站点 Google 首页图标（16px PNG）也能取到 |
| B26 | v8：`window.open` 分流 —— 登录弹窗保留真实窗口（`window.opener` 可用、可 `postMessage`），普通页面仍进应用内标签 | 已通过：`popups.rs` 6 项单测（GSI 收尾页/授权路径/普通页/`about:blank`/登录域名匹配） | 通过（`tmp/acceptance/popup-probe/run-20261218135024/trace.jsonl`）：`window.open("")` 弹窗可被 opener 写入并回传 `MSG:PONG`；`https://accounts.google.com/gsi/transform` 为真实弹窗且 `window.opener` 存在；普通 `window.open("/plain")` 仍新增应用内标签「Plain Page」 |
| B27 | v12：加载完成但页面空白时显示提示条，可重新加载/关闭，正常页面不误报 | 已通过：`blank.rs` 3 项单测（解析/异常/脚本常量）已编写、未执行；`browserStore.test.ts` 空白探测状态机（URL 校验/加载中忽略/导航与重载清除/手动关闭）、`BrowserPanel.test.tsx` 提示条文案/重新加载/关闭 | 通过（`tmp/acceptance/embedded-browser/run-20261218144048/`）：空白夹具页加载后出现 `.browser-blank-hint`（文案含「页面已加载完成，但没有显示任何内容」）；点击「重新加载」重新请求页面（`/blank-shell` 共 2 次）后提示短暂收起并再次出现；点击「关闭提示」后子 WebView `innerHeight` 由 552 复原为 590；正常页面 `/second` 等过探测窗口（3.2s）不出现提示条（截图 `C-16-blank-page-hint.png`） |
| B28 | v13：标签栏视觉精修（Chrome 式分隔线 + 文件工作区式肩线弧面、宽屏标题空间、悬停/窄屏/多标签溢出、明暗主题） | 已通过：`BrowserPanel.test.tsx` 补充 roving tabindex 断言（57 项浏览器相关单测通过）；`styles-guard` 不再报告 `browser.css` 新增字面值；`impeccable detect` 返回 `[]` | 通过（`tmp/acceptance/browser-tabs-polish/`，隔离 Dev 实例 + 5 标签夹具）：1600 宽页签宽 199px（改前 176px，长标题多显示约 23px）、高 34px、轨道 40px、间距 6px；背景页签透明无框、相邻背景页签间显示 1px 竖线，悬停显示圆角矩形底，活动页签纯表面（`rgb(255,255,255)`）顶部圆角 8px、底部两侧 6×10px 肩线弧面并与工具栏同面、标题字重 600 vs 400、新建按钮 30px；1280/960 宽页签 135/133px 无溢出；960 宽 9 标签 `scrollW 1026 > clientW 688` 横向滚动且活动标签 `inView=true`、新建按钮仍在条内；明暗主题（1600/960）与悬停态截图见 `before-*`/`after-*` |
| B29 | v14：隐藏标签挂起（`TrySuspend`）/ 恢复（`Resume`）；离开模块/窗口不可见/空白起始页连活动标签一并挂起，弹层遮挡只隐藏不挂起 | 已通过：`browserStore.test.ts` 20 项（空白起始页 `browserHideAll(true)`、`hideNative` 透传挂起标记）、`BrowserPanel.test.tsx` 18 项（弹层遮挡传 `false`、切走模块传 `true`）；`npx tsc --noEmit` 通过 | 通过（`tmp/acceptance/browser-tab-suspend/`，隔离 Dev 实例 + 只 attach workspace 的原始 CDP 探针）：8 标签时隐藏标签渲染进程 WS 0–33MB（未挂起基线 75–82MB）、Private 36–40MB，切回后标题/输入值/JS 标记保持；详见 §4.3 |
| B30 | v15：标签图标补全——后台恢复标签免点击加载图标；ChatGPT 白色 SVG 变体不遮住可见栅格图标；全局服务失败回退 WebView2 图标/地球 | 已通过：`BrowserPanel.test.tsx` 19 项（新增「未点击的后台恢复标签主动加载图标并优先于 WebView2 图标」及回退用例）、`WebsiteFavicon.test.tsx` 15 项，浏览器相关前端单测合计 59 项通过；`npx tsc --noEmit` 通过；`impeccable detect` 返回 `[]` | 通过（前端单元测试 + 真实图标源核对 + 回归）：ChatGPT 站点同时声明含 `prefers-color-scheme: dark` 白色填充的 SVG 与 48×48 双色 PNG，WebView2 光栅化 SVG 得透明白字；全局图标服务优先抓取 PNG 48（白底深描边）或回退旧缓存 ICO（黑色），在浅/深主题均可见；恢复会话后未点击的后台标签只调用全局图标服务、不创建子 WebView。`node scripts/acceptance/embedded-browser.mjs` 在 `run-20261219100633` 退出码 0、v1–v15 回归通过 |
| B31 | v16：浏览器键盘快捷键——宿主 `keydown` 与子 WebView 事件（`browser://shortcut-requested`）两条路径共用 `handleShortcut`：新建/关闭/切换/选择标签、聚焦地址栏、缩放、刷新/停止、前进/后退、打开 DevTools | 已通过：`browserShortcuts.test.ts` 9 项（映射/输入框例外/IME/辅助计算）、`browserStore.test.ts` 23 项（`handleShortcut` 分发/过期来源标签忽略/缩放/DevTools）、`BrowserPanel.test.tsx` 21 项（事件与宿主 keydown 两条路径、弹层不抢键），浏览器相关前端单测合计 58 项通过；`npx tsc --noEmit` 通过 | 部分通过（`tmp/acceptance/browser-shortcuts/run-20261219124813`，隔离桌面 + 新 debug exe）：13 项检查全过（宿主 `KeyboardEvent` 与真实 Tauri 事件总线发 `browser://shortcut-requested`，覆盖新标签/关标签/切换/选中/缩放/前进后退/reload/back/forward/停止/focus-address/open-devtools）；**子 WebView 的真实 OS 按键 → WebView2 `AcceleratorKeyPressed` 回调在非活动验收桌面 ENVIRONMENT BLOCKED**（见 §4.5）；需在真实交互桌面按 §4.5 清单人工冒烟 |
| B32 | v17：页面内查找 Ctrl+F——查找条显示/聚焦与子 WebView 边界收缩、输入即查高亮与计数、Enter/Shift+Enter/Ctrl+G/F3 循环切换与滚动、无结果、Esc 关闭清高亮、切标签清理、加载完成按当前查询重跑 | 已通过：`browserShortcuts.test.ts` 11 项（查找家族映射/未命中组合/可编辑控件放行）、`browserStore.test.ts` 28 项（`openFind`/`setFindQuery` 乱序丢弃/`findNext`/`findPrev`/Esc 优先关闭查找条/切关新建标签清理/加载完成重跑）、`BrowserPanel.test.tsx` 23 项（Ctrl+F 显示并聚焦、输入计数、Enter/Shift+Enter、无结果、再次 Ctrl+F 全选、Ctrl+G、页面焦点 Esc 优先级），浏览器相关前端单测合计 67 项通过；`npx tsc --noEmit` 通过；Rust `shortcuts.rs` 6 项 + `find.rs` 5 项单测通过（`cargo test --lib --no-default-features` 编译，测试副本按 `docs/TESTING.md` 用 `mt.exe` 嵌入 `tests.manifest` 运行） | 通过（`tmp/acceptance/browser-find/run-20261219141020/`，隔离桌面 + 新 debug exe sha256 `492b6115…`，13 项检查全过）：宿主 keydown 与 Tauri 事件两条路径；子页面真实 `CSS.highlights` 5 处/2 处、隐藏文本不计、底部匹配滚动 `scrollY 0→2143`、查找条显示时内容区与子页面 `innerHeight 592→556`（36px）、切标签旧高亮清零；详见 §4.6 |
| B33 | v18：下载进度 / 取消 / 记录持久化——进行中进度条与 ≥200ms 节流刷新、取消与残留文件清理、完成/失败原因归类、`browser_downloads` 持久化与重启归一化、id 续号、清除记录持久化 | 已通过：`downloadProgress.test.ts` 4 项、`browserStore.test.ts` 29 项（新增取消下载成功/失败写 notice）、`BrowserPanel.test.tsx` 27 项（含工作树中他人未提交的 1 项样式隔离用例；本任务新增进度条与取消、未知总量不确定进度条、已取消/失败/已完成混合 3 项），浏览器相关前端单测合计 76 项通过；`npx tsc --noEmit` 通过；`styles-guard` 本任务新增下载进度块无新增字面值；Rust `downloads.rs` 15 项单测通过（`cargo-test-downloads.log`） | 通过（`tmp/acceptance/browser-downloads/run-20261220022023/`，隔离桌面 + 最终 debug exe sha256 `35c81326…`，11 项检查全过）：进度条 `aria-valuenow` 增长与文本变化、取消后 `canceled/userCanceled` + DOM「已取消」+ 残留文件删除 + 服务端连接中断、完成文件 sha256 一致、重名 `small (1).bin`、自动重试复用单条记录并终态 `failed/server`、重启记录完全一致、强杀重启归一化 `failed/appRestarted`、id 续号与 `small (2).bin`、清除记录与重启后空态；详见 §4.7 |
| B34 | v19：重新打开已关闭标签——`Ctrl+Shift+T`（宿主 `keydown` 与子 WebView 事件两路径）+ 标签右键菜单，LIFO 关闭栈上限 20、恢复 URL/标题/缩放/图标、关闭最后标签替换空白占位页、批量关闭按左到右入栈、`Ctrl+W` 关闭 IPC 竞态防重入 | 已通过：`browserShortcuts.test.ts` 11 项（新增 Ctrl+Shift+T 映射、可编辑控件放行、多余修饰键不命中）、`browserStore.test.ts` 36 项（新增入栈恢复、LIFO、空白/空栈、20 上限、批量关闭顺序、慢关闭竞态防重入、`handleShortcut` 分发 7 项）、`BrowserPanel.test.tsx` 29 项（新增宿主快捷键恢复并重建子 WebView、右键菜单入口与子 WebView 事件路径 2 项），浏览器相关前端单测合计 85 项通过；`npx tsc --noEmit` 通过；Rust `shortcuts.rs` 7 项单测通过（`cargo-test-shortcuts.log`；独立 `rustc --test` 运行，crate 级 lib test 受无关模块既有编译错误阻塞） | 通过（`tmp/acceptance/browser-reopen/run-20261220030251/`，隔离桌面 + debug exe sha256 `c8933788…`，10 项检查全过）：宿主 Ctrl+W 关闭后 Ctrl+Shift+T 恢复标题/缩放 120%/标签顺序并重新请求 `/b`、关闭最后两个标签后恢复替换唯一空白占位页、再次恢复与空栈 no-op、`/c`→`/b` 关闭的 LIFO 顺序、Tauri 事件总线 `reopen-tab`、关闭按钮入栈与右键菜单禁用/可用/点击恢复；详见 §4.8 |
| B35 | v20：标签静音与音频状态——`ICoreWebView2_8` 音频/静音事件、`browser_set_muted`、标签喇叭按钮、右键菜单静音/取消静音、WebView 未创建时的静音意图与关闭栈恢复、快速连续切换串行合并 | 已通过：`browserStore.test.ts` 41 项（新增 `applyTabUpdated` 音频字段、无 WebView 先静音创建时应用、乐观更新/后端校准/失败回滚、关闭栈保留静音、快速连续切换串行 5 项）、`BrowserPanel.test.tsx` 32 项（新增喇叭按钮显隐与点击切换、后台标签点击不切激活、右键菜单静音项 3 项）、`browserShortcuts.test.ts` 11 项、`addressSuggestions.test.ts` 5 项、`downloadProgress.test.ts` 4 项，浏览器相关前端单测合计 93 项通过；`npx tsc --noEmit` 通过；Rust `audio.rs` 5 项 + `manager.rs` 音频状态去重 1 项单测通过（`cargo test --lib --no-default-features` 编译成功并运行，`cargo-test-audio-crate.log`；独立 `rustc --test` 日志 `cargo-test-audio.log`） | 通过（`tmp/acceptance/browser-audio/run-20261220041336/`，隔离桌面 + debug exe sha256 `02d09dca…`，11 项检查全过，夹具命中 `{"/audio-a":2,"/audio-b":2,"/audio-c":0,"/tone.wav":4}`）：空白菜单禁用、真实 WAV 播放后显示未静音喇叭、点击喇叭/右键菜单静音与取消静音（不暂停媒体）、暂停与静音组合显隐、后台标签点击只切静音不切激活、同标签刷新保持静音、关闭静音标签后 Ctrl+Shift+T 恢复并应用；详见 §4.9 |

### 4.1 构建验证记录（2026-12-17）

- Rust：前几轮重编拿不到编译输出（旧 Dev 监听把 rustc 输出写在它自己的控制台）；第 6 轮通过采样该控制台缓冲定位到唯一错误——`mod.rs` 中 `use manager::BrowserState;` 未公开，导致 `lib.rs` 引用私有导入（E0603），改为 `pub use` 后第 7 轮于 00:46 编译链接成功，并启动工作台窗口（`WORKBENCH_WINDOW_CREATED label="workspace"`）。
- 前端：`npx tsc --noEmit` 通过；新增与受影响测试通过（`WorkbenchShell.test.tsx` 77 项复跑通过；`catalogs.test.ts` 存在既有 key 重复失败，与本次无关）。
- Rust 单元测试：`cargo test` 未执行——旧 Dev 监听（PID 133596，无受管标记）持续占用 Windows 重型构建名额，共享入口会无限等待。

### 4.2 真机脚本验收（2026-12-18）

- 命令（仓库根）：`node scripts/acceptance/embedded-browser.mjs [Dev task-dock.exe]`。
- 机制：`isolated_desktop.py` 独立 Win32 桌面 + `TASK_DOCK_DATA_DIR`/`WEBVIEW2_USER_DATA_FOLDER` 隔离 + 本地 HTTP 夹具站 + Playwright CDP 真实交互；下载步骤断开 Playwright，用原始 CDP `Input.dispatchMouseEvent` 真实点击避免 CDP 对宿主 `DownloadStarting` 的抑制。
- 最近通过记录（含 v15 回归）：`tmp/acceptance/embedded-browser/run-20261219100633/`（`trace.jsonl`、`C-*.png`、`r1-app.log`/`r2-app.log`）；退出码 0，记录 `passed`，v1–v15 全部回归通过（含 `v5-live-site-favicon`、`v11-blank-page-hint`、`v10-bookmark-import`）。此前基线：`run-20261218150431`（v13 回归）、`run-20261218144048`（v12）、`run-20261218134441`（v10）、`run-20261218114748`（v7 speed dial）、`run-20261218104429`（v4）、`run-20261218043822`（v3）、`run-20261218022122`（v2）、`run-20261218020718`（v1）。
- v13 视觉验收（2026-12-18，`tmp/acceptance/browser-tabs-polish/`）：隔离 Dev 实例 + 本地五标签夹具（DeepSeek / QQ邮箱 / ChatGPT / X 长标题 / 设置），改前 `before-*` 与改后 `after-*` 同条件对照，覆盖 1600 / 1280 / 960 三档宽度、明暗主题（1600、960）、悬停态以及 960 宽 9 标签溢出；尺寸指标见 `after-*.json`。CDP 页面截图只覆盖工作台 DOM 层（原生子 WebView 内容区不在 CDP 截图中，显示为灰底），用于对照标签栏与工具栏的可见边缘、字重、悬停和溢出状态；改动按 `taskdock-ux-review` 整页走查与 `impeccable polish` 准则执行（`impeccable detect --json` 返回 `[]`）。回归：`node scripts/acceptance/embedded-browser.mjs` 在 `run-20261218150431` 通过，退出码 0。
- v12 覆盖（2026-12-18 `run-20261218144048`）：新增 `v11-blank-page-hint`（空白夹具页 `/blank-shell` 加载后出现提示条；点击「重新加载」重新请求 `/blank-shell` 并再次探测出提示；点击「关闭提示」后子 WebView `innerHeight` 552 → 590，证明提示条占布局高度且原生视图同步让位；`/second` 正常页等过 3.2s 探测窗口不显示提示条）；其余 v1–v10 项全部回归通过（含 `v10-bookmark-import`）。前端单测 57 passed（`addressSuggestions` 5 + `browserStore` 19 + `BrowserPanel` 18 + `WebsiteFavicon` 15）；`npx tsc --noEmit` 通过。Rust 侧新增 `embedded_browser/blank.rs`（3 个单测已编写、未执行，受 Dev 监听占用重型构建名额限制），Dev 重编任务已通过并产出新 exe。
- v10 覆盖（2026-12-18 `run-20261218134441`）：`v5-address-focus-single-ring`、`v5-live-site-favicon`、`v6-newtab-search`、`v9-bookmarks-cards`、`v10-bookmark-import`（夹具书签：首次 `total 2 / created 2 / groupsCreated 1 / skippedInvalid 1`，二次导入 `created 0 / existing 2 / groupsCreated 0`；「验收分组」实体 `itemCount ≥ 1`，导入网址归入该分区；重载工作台后书签菜单显示该分区与「验收历史页」卡片），其余 v1–v8 项全部回归通过。前端单测 53 passed（`addressSuggestions` 5 + `browserStore` 17 + `BrowserPanel` 16 + `WebsiteFavicon` 15）；`npx tsc --noEmit` 通过。Rust 侧本次新增 `navigation/bookmark_import.rs`（4 个解析单测已编写，`cargo test` 仍受重型构建名额限制未执行，解析/去重/跳过非法协议已在脚本验收里经真实 JSON 走通）。
- v11 / v8 补充验证（2026-12-18，独立桌面探针，`tmp/acceptance/` 下临时脚本，未并入 `embedded-browser.mjs`）：
  - v11 标签图标：`node tmp/acceptance/favicon-probe/probe.mjs` → `run-20261218134612` 通过（夹具页图标 → 无图标页清空 → 返回重现；Google 首页真实图标 16px PNG）。前端 `browserStore.test.ts` 18 + `BrowserPanel.test.tsx` 17 + `addressSuggestions.test.ts` 5 = 40 passed；`npx tsc --noEmit` 通过。
  - v8 登录弹窗：`node tmp/acceptance/popup-probe/probe.mjs` → `run-20261218135024` 通过（`about:blank` 弹窗可写并回传 `MSG:PONG`；`accounts.google.com/gsi/transform` 为真实弹窗且 `window.opener` 存在；普通 `window.open` 仍进应用内标签）。Rust `popups.rs` 6 个单测已编写，受重型构建名额限制未单独执行（库已编译链接通过）。（首次探针失败均为探针自身时序/断言问题，非产品缺陷：`probe.mjs` 已修正。）
- v4 覆盖（2026-12-18 `run-20261218104510`）：`v4-history-menu`（访问独立页 `/history-entry` 后离开，历史菜单列出历史页与首页）、`v4-history-suggestion`（空白新标签输入 `history entry` 显示带「历史」标记的建议并点击打开）、`v4-history-persistence-clear`（重启后历史仍保留；点击清空显示「暂无历史记录」且无历史条目）；v1–v3 全部项（B1–B6、B8–B15）回归通过。前端单测 `addressSuggestions.test.ts` 5 + `browserStore.test.ts` 17 + `BrowserPanel.test.tsx` 13 = 35 passed；`npx tsc --noEmit` 通过。
- v3 覆盖（2026-12-18 `run-20261218043822`）：`v3-address-suggestions`（书签匹配、搜索行、Esc 保留焦点、↓ 重开、点击导航）、`v3-newtab-quicklinks`（常用网站展示 + 点击打开 + 子 WebView 加载）、`v3-zoom-persist`（130% 缩放重启后按钮显示 130% 且 `devicePixelRatio` 恢复 1.625）；v1/v2 全部项（B1–B6、B8–B12）回归通过。前端单测 `addressSuggestions.test.ts` 4 + `browserStore.test.ts` 16 + `BrowserPanel.test.tsx` 12 = 32 passed；`npx tsc --noEmit` 通过。
- v2 覆盖（2026-12-18 `run-20261218022122`）：`v2-zoom`（120% 时 `devicePixelRatio` 1.25→1.5，再重置 100%）、`v2-tab-drag-reorder`、`v2-tab-context-menu`（菜单项齐全 + 后台标签重新加载）、`v2-tab-close-others`；其余 v1 项（B1–B6、B8、B9）全部回归通过。前端单测 `browserStore.test.ts` 15 + `BrowserPanel.test.tsx` 9 = 24 passed；`npx tsc --noEmit` 通过。
- v2 实现说明：新增 Rust 命令 `browser_set_zoom`（`manager::set_zoom` 限幅 0.5–2.0 后经 `ICoreWebView2Controller::SetZoomFactor` 应用），前端 `browserStore.ts` 新增 `zoom`（v3 起随会话持久化）、`setZoom`/`reloadTab`/`moveTab`/`closeOtherTabs`/`closeTabsToRight`，新建 `BrowserZoomMenu.tsx`，`BrowserTabStrip.tsx` 增加 HTML5 拖拽与标签右键菜单，文案与样式同步。
- v3 实现说明：新增 `addressSuggestions.ts`（纯函数，搜索行 + 其他标签 + 网址库收藏/书签，最大 7 条）；`BrowserToolbar.tsx` 地址栏改为 `role=combobox` 并渲染建议 `listbox`，打开时注册 `overlayStack` 隐藏原生子 WebView；`ensureActiveNative(bounds, { preserveHostFocus })` 在收起建议时保留地址栏焦点；`BrowserNewTab.tsx` 展示「常用网站」快捷入口（收藏优先，最多 8 个）；Rust `session.rs` 升级 `SESSION_VERSION = 2`，`SessionTab` 增加 `zoom`（缺省 1.0，归一化限幅 0.5–2.0），`browserStore` 保存/恢复 `zoom` 并在重建子 WebView 时应用。脚本验收适配：地址栏 `role=combobox` 与全局搜索框区分（限定 `.browser-panel` 内计数）；`getByLabel("地址栏")` 需 `{ exact: true }` 以避免匹配建议列表 `地址栏建议`。
- v4 实现说明：新增 Rust `history.rs`（`BrowserHistory`/`HistoryEntry`、`normalize_history`、`history_from_value`、`add_entry` 与 4 个单测）与命令 `browser_history_list`/`browser_history_clear`（设置键 `browser_history`，`version: 1`，最多 200 条）；`manager.rs` 在 `on_page_load(Finished)` 与 `on_document_title_changed` 的阻塞线程中调用 `record_history_for_url` 并推送 `browser://history-changed`；前端 `lib/browser.ts` 增加历史类型/命令/事件订阅，`browserStore.ts` 增加 `history`/`setHistory`/`refreshHistory`/`clearHistory`；新增 `BrowserHistoryMenu.tsx` 与工具栏历史按钮；`addressSuggestions.ts` 增加历史匹配（排序：搜索 → 标签 → 历史 → 书签，按 URL 去重）；文案/样式与验收脚本同步（夹具新增 `/history-entry` 页面）。
- v5 实现说明（视觉缺陷修复）：① 常用网站卡片图标由固定 Lucide 地球改为复用全局 `WebsiteFavicon`（与「网址」页/全局搜索同一条 `nav_website_favicon` 链路：真实 favicon → 失败回退站点名首字主题色头像），图标位去掉色块底衬；② 地址栏 `:focus` 只保留一层焦点表达（`border-color: transparent` + `1.5px` 强调贴边 + `4px` 14% 外扩），移除原来的「强调色 1px 边框 + `--focus-ring` 白隙 + 强调环」三层同心边。验收脚本新增 `v5-address-focus-single-ring`（等 320ms 过渡结束后读计算样式）、`v5-live-site-favicon`（国内可直连站点探针，抓取策略禁用系统代理，失败记为 skip 不伪造通过）与常用网站图标断言。
- v6 实现说明：`BrowserNewTab.tsx` 新增居中搜索框（本地草稿状态 + `submitNavigation`，Esc 清空，`role=search` + `input type=search` 以便与地址栏 `combobox` 区分），`browser.css` 新增 `.browser-newtab-search*`（焦点只由容器 `:focus-within` 画，内层 input 重置边框/阴影）；`BrowserPanel` 的 `hostFieldFocused` 扩展到 `.browser-newtab-search`，弹层收起时不会抢走居中搜索框焦点；文案 `browser.newTabHint` 改为「在搜索框或地址栏输入网址、关键词…」并新增 `browser.newTabSearchAria`。验收脚本新增 `v6-newtab-search`，并把 B1 的「仅一个输入框」断言改为「`.browser-panel input` 为 2、combobox 仍为 1」。
- v7 实现说明：`BrowserNewTab.tsx` 卡片结构改为「图标（`WebsiteFavicon` 28px）+ 名称」，移除卡片内的 host 行（host 仍在 `title` 提示里）；`browser.css` 的 `.browser-newtab-shortcut` 改为纵向居中、112px 宽、默认透明边框与背景（hover 才出现描边 + 浅底），名称用两行 `-webkit-line-clamp` 并给 `min-height` 保持卡片等高。
- v9 实现说明（书签卡片）：`BrowserBookmarksMenu.tsx` 的条目改为卡片（`WebsiteFavicon` 24px + 站名，host 移入 `title`），每段内容包进 `.browser-bookmarks-grid`（三列 grid）；`grouped`/`ungrouped` 过滤掉收藏项，修掉同一收藏既出现在「已收藏」又出现在「未分组」的重复；`browser.css` 菜单宽度 260→328px，新增 `.browser-bookmark-card*` 与 grid 样式（默认透明、hover 出描边与浅底、`focus-visible` 单层焦点环）。验收脚本新增 `v8-bookmarks-cards`：先经 IPC 种入 DeepSeek / QQ邮箱 两个公网书签（星标动作会 reloadTargets 带进前端），再断言每张卡片有图标位与站名、存在真实 favicon 图片、收藏项不重复。
- v11 实现说明（标签页站点图标）：`embedded_browser/manager.rs` 在 `attach_webview_hooks` 注册 `ICoreWebView2_15::FaviconChanged`；`capture_favicon` 读 `FaviconUri`（空 → 推送 `favicon: null`），否则 `GetFavicon(PNG)` 读流（上限 256 KB）转 `data:image/png;base64,...`；`publish_favicon` 与 `BrowserState` 记录的图标比较，相同不重复推送；`TabUpdatedPayload` 增加 `favicon: Option<Option<String>>`（外层 None 不序列化、内层 None 序列化为 `null`）。前端 `BrowserTab` 增加 `favicon: string | null`，`applyTabUpdated` 仅当 `payload.favicon !== undefined` 时写入，`BrowserTabStrip` 在 `tab.loading` 为假且 `tab.favicon` 非空时渲染 `<img class="browser-tab-favicon">`（14px，`border-radius: 2px`），否则回退 `Globe`。图标不写会话。验证探针 `tmp/acceptance/favicon-probe/probe.mjs`（临时脚本，未纳入交付）。
- v13 实现说明（标签栏视觉精修）：按 `taskdock-ux-review` 与 `impeccable polish` 走查，仅调整标签栏表现与一个可访问性细节，不改业务契约与选择器：`browser.css` 将轨道调为 40px、页签高 34px（顶部 6px 留白、底部贴工具栏）/ 宽度上限 216px / 下限 108px / 顶部圆角 `--radius-sm`（8px）/ 页签间距 `--space-1-5`（6px），图标位与 favicon 16px；参考 Chrome 桌面/Material You 与文件工作区目录标签：背景标签透明无外框，`::before` 在相邻背景标签间画 1px 竖线（`left: calc(var(--space-1-5) / -2)` 居中于间距），悬停用 `::after` 画内缩圆角矩形淡底（选择器均限定 `:not(.is-active)`，不干扰活动标签肩线）；活动页签使用 `--color-bg-surface` + 顶部 1px `--color-border-default`、无侧/底边框，`::before/::after` 各绘制 7×10px 的向外肩线弧面（`clip-path: path("M 0 10 C 4 10 6 8 6 0 H 7 V 10 Z")`，右侧 `scaleX(-1)`，`left/right: calc(-1px - var(--space-1-5))`，沿用文件工作区 `.fw-tab[aria-selected="true"]` 的弧线路径），弧面铺满两侧间距并覆盖标签栏 `::after` 底线，与下方工具栏同面连接；活动标题 600 字重；关闭按钮 20px/`--radius-xs`、悬停 12% 淡底，新建按钮 30px/`--radius-sm`（提高选择器优先级避免被 `.browser-icon-btn` 覆盖）；间距/圆角改用 `--space-*`/`--radius-*` Token，并补齐 `prefers-reduced-motion` 与关闭按钮 `focus-visible` 焦点环。`BrowserTabStrip.tsx` 将 favicon 尺寸同步为 16px、关闭图标 13px，并给关闭按钮加 `tabIndex={active ? 0 : -1}`，避免非活动标签的隐藏关闭按钮进入 Tab 顺序。验证：`browser-tabs-visual.mjs`（临时脚本，未纳入交付）抓取改前/改后 1600/1280/960 宽明暗主题与溢出截图；`BrowserPanel.test.tsx` 补充 roving tabindex 断言；全量 `embedded-browser.mjs` 回归通过。
- v12 实现说明（空白页提示条）：新增 Rust `embedded_browser/blank.rs`（`BLANK_PROBE_SCRIPT` 统计可见文本与有尺寸的媒体/表单控件、`BLANK_CHECK_DELAYS_MS = [2500, 5000]`、`BlankResult` 与 `parse_blank_result`）；`manager.rs` 新增 `EVENT_PAGE_BLANK`/`PageBlankPayload`、`inspect_page_blank`（`with_webview` + `ICoreWebView2::ExecuteScript` + `ExecuteScriptCompletedHandler`，1.2s 超时）与 `schedule_blank_check`（加载完成后延迟两轮探测，`href` 变化或标签关闭放弃，首轮空白推送 `blank:true`，后续渲染出内容推送 `blank:false`，首轮非空白不推送）；前端 `lib/browser.ts` 增加事件常量/订阅，`browserStore` 增加 `blank` 状态、`applyPageBlank`（校验 URL、加载中忽略空白报告）与 `dismissBlank`，`newTab`/`submitNavigation`/`reloadTab`/`applyTabUpdated(loading:true 或 URL 变化)` 清除提示；`BrowserPanel` 在工具栏下方渲染 `.browser-blank-hint`（`role=status`，提示文案 +「重新加载」+ 关闭），占布局高度，子 WebView 随 `.browser-viewport` 尺寸变化缩短（验收实测 552 → 590）。验收脚本 `embedded-browser.mjs` 新增夹具 `/blank-shell` 与 `v11-blank-page-hint`（重载工作台后先新建空白标签再导航，避免与恢复标签的子 WebView 创建竞态）。
- v8 实现说明（登录弹窗）：新增 `embedded_browser/popups.rs`（`AUTH_POPUP_HOSTS` / `AUTH_POPUP_PATHS`、`classify_new_window`、`js_rules` 与 6 个单测）；`manager.rs` 的 `WebviewBuilder::on_new_window` 对登录域名/授权路径/`about:blank` 返回 `NewWindowResponse::Allow`（WebView2 自己开真实弹窗并保留 `window.opener`），其余 `Deny`；初始化脚本改为按同一份规则（`new_tab_bridge_script()` 注入 `js_rules()`）决定 `window.open` 是 `nativeOpen` 还是 `taskdock-newtab` 应用内标签，`target=_blank`/Ctrl+点击仍走 `taskdock-newtab`。验证探针 `tmp/acceptance/popup-probe/probe.mjs`（临时脚本，未纳入交付）。
- v15 实现说明（标签图标补全）：`WebsiteFavicon.tsx` 抽出并导出 `useWebsiteFavicon(url)`（校验 `http(s)`、共享全局 `faviconOrigin`/`subscribeFavicon`/`faviconSnapshot`/`loadFavicon`/`handleFaviconRenderError`，原 `WebsiteFavicon` 行为与测试保持不变）；新增 `BrowserTabIcon.tsx` 负责标签图标：`tab.loading` 显示 spinner，否则按「全局图标服务 `ready` 的栅格 data URL → `tab.favicon`（WebView2 推送）→ `Globe`」渲染 `<img class="browser-tab-favicon">`，全局服务仅在服务端缓存失效/数据 URL 渲染失败时回退。`BrowserTabStrip.tsx` 改为挂载 `<BrowserTabIcon tab={tab} />`，不再只在 `tab.favicon` 存在时显示图标；因此恢复会话里的非活动标签无需点击就会订阅/加载图标。根因核对：ChatGPT 首页同时声明 `favicon.6a33781f61.svg`（内嵌 `@media (prefers-color-scheme: dark) { :root { fill: #fff } }`）和 `favicon-48x48.7d42b2e65f.png`（白填充+深描边的双色栅格图），WebView2 `GetFavicon` 把 SVG 光栅化成透明白字，在浅色活动标签上读作空白；`nav_website_favicon` 的发现顺序固定「栅格优先、SVG 兜底」，返回的 PNG/ICO 在浅/深主题均可见。验证：`BrowserPanel.test.tsx` 新增恢复会话后台标签免点击加载与优先级用例，调整原 WebView2 图标用例显式模拟全局服务失败；`WebsiteFavicon.test.tsx` 15 项回归通过。
- v14 实现说明（隐藏标签挂起）：`manager.rs` 新增 `suspend_webview`（`ICoreWebView2_3::TrySuspend` + `TrySuspendCompletedHandler`）与 `resume_webview`（`IsSuspended` 为真时 `Resume`）；`create_tab`（活动分支隐藏其余 / 非活动分支隐藏自身）、`activate_tab`（隐藏并挂起其余，恢复并显示目标）、`hide_all(suspend)` 调用；`browser_hide_all` 增加可选参数 `suspend: Option<bool>`（缺省 false 兼容旧调用），前端 `browserHideAll(suspend=false)` 透传，`BrowserPanel` 在 `!visible` 时 `hideNative(true)`、仅弹层遮挡/未量到尺寸时 `hideNative(false)`，`ensureActiveNative` 空白起始页分支传 `true`。单测：`browserStore.test.ts` 新增 `hideNative` 透传用例并断言空白起始页 `browserHideAll(true)`，`BrowserPanel.test.tsx` 断言弹层传 `false`、切走模块传 `true`；真机内存对比见 §4.3。
- 标签栏底部圆角与分隔线贯通（2026-12-19，实机截图三轮反馈后定稿；取代 v13 的白色外扩肩线弧面做法）：首轮把肩线放大为 8×10px 四分之一椭圆后，用户反馈活动标签两侧外扩的白色弧面明显比相邻背景标签（如 ChatGPT）底部的灰线亮，希望「第一处（白弧）和第二处（灰线）一样」；去掉弧面改为直角卡片 + 贯通底线后，用户又指出「怎么变成直角了」（底部缺弧度）。最终形态：删除活动页签 `::before/::after` 的白色肩线弧面，`.browser-tab.is-active` 改为四角同圆角 `border-radius: var(--radius-sm)`（底部两角是 8px 凸弧圆角，圆角外侧的角隙露出与背景标签底部相同的 `--color-bg-surface-secondary` 灰底与底线），并用 `border-bottom: 1px solid var(--color-border-default)` 接入轨道底部 `.browser-tabstrip::after` 的 1px 分隔线，整条标签栏底线全程贯通（活动标签下也不断开）；撤回为肩线加的 `.browser-tabstrip-scroll` 内边距 / 负外边距 / `scroll-padding-inline` 及 `--browser-tab-shoulder`、`--browser-tab-gap` 局部变量（`gap` 与相邻背景标签竖线恢复直接使用 `--space-1-5`）。验证：`node scripts/styles-guard.mjs --files src/components/browser/browser.css` 通过（未新增字面值）；Playwright 以真实 `styles-tokens.css` + `browser.css` 在 125% DPI（明/暗主题）下渲染 3 标签（首/中/末分别为活动标签）与 9 标签横向溢出用例，确认活动页签伪元素已消失、活动标签底部两角为 8px 圆角（角隙像素露出 `#F8FAFC` 灰底与 `#E2E8F0` 底线）、底边线与两侧底线连续且同高同色、首/末页签与「+」按钮位置不变、溢出滚动正常；`BrowserPanel.test.tsx` 21 项 + `browserStore.test.ts` 23 项共 44 项通过；隔离 Dev 实例真机重截未执行（待在热更新后的应用里目视复核）。
- 验收中发现并修复的问题：
  1. 子 WebView 上 Tauri `on_new_window` 与 `on_download` 回调不触发：改为 `initialization_script` + `taskdock-newtab` 协议导航（`NavigationStarting` 拦截）实现新标签；下载改为 `webview2-com` 直接注册 `DownloadStarting`/`StateChanged`。
  2. 子 WebView 无导航白名单事实校验：`NavigationStarting` 自定义处理器与 `on_navigation` 双重保留协议白名单。
  3. Playwright CDP 连接会抑制宿主下载事件（仅验收工具链边界，非产品缺陷）：验收脚本绕过方式见上。
- 未覆盖边界：真实 Google 结果页（外网不可达）、下载取消/失败态与打开/定位按钮、真实弹层遮挡与 DPI/窗口缩放像素（B7）、Rust 单元测试（构建名额被旧 Dev 监听占用，未获授权结束）。

### 4.3 隐藏标签挂起（v14）实测（2026-12-19）

- 探针：`tmp/acceptance/browser-tab-suspend/probe.mjs`（独立 Win32 桌面 + 隔离数据目录/WebView2 缓存；只对 workspace 主页面建原始 CDP 会话，不 attach `browser-tab-*` 子页面，避免「被 DevTools 检查的页面不进入休眠」）。对比 exe：`bin/baseline-task-dock.exe`（改造前 22:37 构建，sha256 `aa8607bb…`）与 `bin/suspend-task-dock.exe`（含 v14，sha256 `4d845343…`）。
- 夹具页（本地 HTTP，每个标签独立回环主机名 `127.0.0.<i>` 得到独立站点/渲染进程）：1400 个卡片 DOM + 6 张 Canvas 生成的 1000×700 解码图片 + 每 100ms 一次的定时器（含轻量计算并 ping 夹具服务器）。
- 指标：只统计新建标签后才出现的 renderer 进程（按创建顺序归属到标签，排除应用自身 WebView 的渲染进程）；WS = `Win32_Process.WorkingSetSize`，Private = `PrivatePageCount`。
- 单标签（Dev debug 实例）：活动 ~85–95MB WS / ~50–55MB Private；改造前隐藏 22s 后 ~75–82MB WS / ~37–41MB Private（Chromium 对隐藏页已回收部分提交内存）；挂起且工作集裁剪完成后 WS 0–33MB（多数 0–26MB）、Private ~36–40MB。
- 全部标签隐藏（离开浏览器模块 22s 后，标签渲染进程合计）：

| N | 基线 WS / Private (MB) | 挂起 WS / Private (MB) | 挂起组已裁剪标签 |
|---|---|---|---|
| 3 | 240.2 / 123.7 | 129.3 / 121.6 | 2/3 |
| 5 | 391.5 / 195.2 | 291.9 / 203.3 | 2/5 |
| 8 | 619.1 / 316.8 | 510.0 / 303.1 | 2/8 |

  - 工作集裁剪由 Chromium 异步分批完成：同一轮 N=8 在约 25s 的 afterReturn 采样里 7 个隐藏标签 WS 合计 52.3MB（基线同态约 540MB）；上表是统一 22s 截面的保守值。
  - 计时器/恢复：空白起始页触发 `hide_all(true)` 挂起后页面 `setInterval` 计数在约 7 秒窗口内零增长（`run-suspend-dry3-20261218155001`，`ticksBefore=ticksAfter=317`）；主对比轮里挂起标签的累计 CPU 时间在 16 秒采样窗口内不变，隐藏未挂起的基线标签被限流至约 2.5–3.6 tick/s 且 CPU 时间仍增长；切回被挂起标签后 `window.__memMarker`、输入框值与标题保持并继续运行。
  - 说明：Dev debug 实例测量，数值受系统负载与裁剪时机影响，仅用于改造前后同条件对比，不作为 Release 内存承诺；`cargo test` 未执行（旧 Dev 监听与其他任务占用共享重型构建名额），Rust 编译由 Dev 监听重编产出新 exe 验证；`npx vitest run src/components/browser/browserStore.test.ts src/components/browser/BrowserPanel.test.tsx` 38 项通过。
- 证据：`tmp/acceptance/browser-tab-suspend/run-steady-baseline-20261218162533/result.json`、`run-steady-suspend-20261218162214/result.json`（22s 截面对比）；`run-baseline-20261218161527/result.json`、`run-suspend-20261218160948/result.json`（1/3/5/8 全流程与恢复验证）；`trace.jsonl`、`app-*.log` 同目录。

### 4.4 挂起去抖 1.2s 实测（2026-12-19）

- 脚本：`tmp/acceptance/browser-tab-suspend/debounce-check.mjs`（独立 Win32 桌面 + 隔离数据目录/WebView2 缓存；沿用 §4.3 的夹具页与只 attach workspace 主页面的原始 CDP 方式），对象为含去抖的新 debug exe（`target/debug/task-dock.exe`，2026-12-19 19:15 构建，sha256 `7e2801d90307b8b83288d47d8f740f86e78cddb4ff324aa352733ab40012d70f`）。
- 结果（`run-debounce-20261219111913/result.json`，`ok: true`，四项断言全部通过）：
  - 窗口期内切回不挂起：tab3 活动 → 点 tab2（tab3 隐藏 269ms）→ 点回 tab3；tab3 的 100ms 定时器 `ping` 连续 36 次、`gaps=[]`（无 ≥1.8s 空档），隐藏期间工作集仍 ~57.7MB。
  - 持续隐藏仍挂起：留在隐藏态的 tab2 在切走后只再 ping 5 次（ticks 到 21）即停止，之后 0 次 → 满 1.2s 后已挂起。
  - 短离开模块不挂起：离开浏览器模块约 300ms 即返回，tab3 的 31 次 ping `gaps=[]` → 挂起计划被切回取消。
  - 长离开模块全部挂起：离开 4s 后采样，tab2 的 ping 为 0，tab3 仅切走瞬间的 5 次 ping，离开窗口后的迟到 ping 数 `[0,0]` → tab2/tab3 均已挂起；切回后 tab3 工作集 ~60.5MB 恢复活动。
- 说明：本轮 debug exe 由 `cargo build --manifest-path src-tauri/Cargo.toml --no-default-features` 直接产出（当时共享入口在等手动 Dev 监听与产物锁）；`cargo test` 仍未执行（Rust 单测 `deferred_suspend_token_cancels_on_show_and_reschedule` 仅编译进 lib，未单独运行）。首次脚本运行因初始空白标签晚于固定 600ms 延时出现而失败，改为轮询等待初始标签出现后通过。

### 4.5 键盘快捷键（v16）实测（2026-12-19）

- 脚本：`tmp/acceptance/browser-shortcuts/shortcut-check.mjs`（隔离 Win32 桌面 + 隔离数据目录/WebView2 缓存 + 只 attach workspace 的原始 CDP）；对象 exe `target/debug/task-dock.exe`（2026-12-19 20:46 构建，sha256 `393ad640424d0a08f918ca4244b5dfecd750f7f73cda57b0ef601a17127a5648`）。
- 结果（`tmp/acceptance/browser-shortcuts/run-20261219124813/result.json`，`ok: true`，13 项检查全部通过）：
  - 宿主焦点路径（真实页面里 `window.dispatchEvent(new KeyboardEvent('keydown', …))` → `window` 捕获监听 → `domEventToShortcut` → `handleShortcut`）：Ctrl+T 新建空白标签并聚焦地址栏、Ctrl+W 关闭、F5 重新加载（`/fast` 服务器命中 3→4）、Esc 中止 `/slow` 慢请求且加载中指示消失、Ctrl+= / Ctrl+0 缩放 110%→100%、Ctrl+1 / Ctrl+2 切换标签。
  - 子 WebView 事件路径（经真实 Tauri 事件总线 `plugin:event|emit` 发送与 Rust 回调相同的事件 `browser://shortcut-requested` 与载荷）：`new-tab`、`select-tab`（index 0 / 8→最后一个）、`next-tab` / `prev-tab` 回绕、`zoom-in`×2 / `zoom-out` / `zoom-reset`（110/120/110/100%）、`back` / `forward` / `reload`、`focus-address`（地址栏聚焦且选区 0…长度全选）、`open-devtools`（devtools CDP 目标出现）、`close-tab`。
  - 自动化：`browserShortcuts.test.ts` 9 项、`browserStore.test.ts` 23 项、`BrowserPanel.test.tsx` 21 项（含本次新增，浏览器相关前端单测合计 58 项通过）；`npx tsc --noEmit` 通过；Rust `shortcuts.rs` 单测 5 项通过（`cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features embedded_browser::shortcuts` 编译，测试 exe 因既有 `0xC0000139` 清单问题按 `docs/TESTING.md` 用 `mt.exe` 给副本嵌入 `tests.manifest` 后运行：`5 passed; 0 failed`，见 `cargo-test-shortcuts.log`）。
- **ENVIRONMENT BLOCKED**：独立验收桌面不是输入桌面（`isolated_desktop.py` 强制 current ≠ input），`keybd_event` / `SendInput` / CDP `Input.dispatchKeyEvent` / `PostMessage` 均无法把键盘焦点交给子 WebView（焦点停在主 WebView；诊断版 exe 确认 `controller.add_AcceleratorKeyPressed` 注册成功但从未收到按键回调，详见 `key-injection-diagnostics.txt` 与 `key-injection-registered.log`）。因此「真实按键 → WebView2 `AcceleratorKeyPressed` → `GetKeyState` 修饰键 → emit」这一段未完成自动化真机验证。
- 真实交互桌面人工冒烟清单（未执行）：进入浏览器模块并打开一个页面，点进页面使其获得焦点后依次按 F5（重新加载）、Ctrl+Tab / Ctrl+Shift+Tab（切标签）、Ctrl+T（新增空白标签并聚焦地址栏）、Ctrl+W（关闭当前标签）、Ctrl+= / Ctrl+0（缩放 110%→100%）、Ctrl+L（地址栏聚焦全选，随后可立刻键入）、Alt+←/→（在有历史记录的标签后退/前进）、Esc（加载慢页时停止）、F12（DevTools 窗口出现）；v17 补充：Ctrl+F（聚焦在页面内时按也应打开查找条并聚焦输入框，键入词后回车逐处跳转、Shift+Enter 反向、Esc 关闭并把焦点交还页面，再次按页面内 Esc 在慢页加载中应恢复停止加载）；v19 补充：关闭一个网页标签后点进页面按 Ctrl+Shift+T 应恢复最近关闭标签（标题/缩放保持并重新加载），标签右键菜单「重新打开关闭的标签」在有关闭记录时可用、无记录时禁用；v20 补充：播放音频的标签图标位出现喇叭按钮，点击可静音/取消静音（后台标签点击不切标签），右键菜单「静音标签页」/「取消静音」同步切换；暂停后未静音按钮消失、静音按钮保留；静音后刷新仍静音；关闭静音标签后 Ctrl+Shift+T 恢复仍为静音。
- 实现说明：原计划的「DevTools 开关」改为只打开——wry `WebView::close_devtools()` 在 Windows 为空实现、WebView2 无 CloseDevTools API，`browser_close_devtools` 命令实际是 no-op（保留命令不改）。

### 4.6 页面内查找（v17）实测（2026-12-19）

- 脚本：`tmp/acceptance/browser-find/find-check.mjs`（隔离 Win32 桌面 + 隔离数据目录/WebView2 缓存 + 只 attach workspace 的原始 CDP；读取子页面高亮/滚动时临时 attach 子页面 CDP 后立即关闭）；对象 exe `target/debug/task-dock.exe`（2026-12-19 22:07 构建，sha256 `492b6115e89d4fc438fac73fb19a7cc02e213360c3ca254a4c1a8fd999c418df`）。
- 结果（`tmp/acceptance/browser-find/run-20261219141020/result.json`，`ok: true`，13 项检查全部通过）：
  - 空白起始页宿主 Ctrl+F 不出现查找条；打开夹具页 `/find`（可见 5 处 `needle`/`Needle`/`NEEDLE` + 1 处 `display:none` 隐藏文本 + 2400px 占位把最后一处推到底部）后宿主 Ctrl+F → 查找条出现、输入框为 `document.activeElement`、宿主 `.browser-viewport` 与子页面 `innerHeight` 592 → 556（36px，子 WebView 边界收缩、不重叠）。
  - 输入 `needle` → 计数 `1/5`，子页面 `CSS.highlights.get("taskdock-find").size === 5`（隐藏文本不计）、`taskdock-find-active` 高亮文本 `needle`；Enter ×4 → `5/5` 且 `scrollY 0 → 2143`（底部匹配滚入视口）；再 Enter 回绕 `1/5`（`scrollY` 回落 0）；Shift+Enter 反向回绕 `5/5`；窗口级 Ctrl+G / Ctrl+Shift+G / F3 / Shift+F3 依次 1/5→2/5→1/5→2/5→1/5。
  - 输入不存在词 → 「无结果」、上一个/下一个按钮禁用、无高亮；清空输入 → 计数为空、高亮清除；重新输入 `needle` 后查找条内 Esc → 关闭、高亮清除、内容区高度复原为 592、焦点离开输入框。
  - 子 WebView 事件路径：`browser://shortcut-requested` 的 `find` 动作打开查找条并保留上次查询 `needle`、全选（选区 0…6）、自动重搜 `1/5` 且子页面 5 处高亮；`stop` 动作（Esc）在查找条打开时关闭查找条并清高亮（不走停止加载）。
  - Ctrl+T 新建标签 → 旧标签 `/find` 高亮清零、查找条重置关闭；新标签打开 `/other` 输入 `needle` 显示「无结果」；Ctrl+W 关闭回到 `/find` 后查找条不残留。
  - `/find` 输入 `needle` 显示 `1/5` 后经地址栏导航 `/find2` → 加载完成计数自动刷新 `1/2`，子页面高亮 2 处；查找条关闭后宿主 Esc 不误触发查找条逻辑（标签数保持 1）。
- 自动化：`browserShortcuts.test.ts` 11 项、`browserStore.test.ts` 28 项、`BrowserPanel.test.tsx` 23 项、`addressSuggestions.test.ts` 5 项，合计 67 项通过；`npx tsc --noEmit` 通过；Rust `shortcuts.rs` 6 项 + `find.rs` 5 项单测通过（`cargo-test-browser-find.log`）；`node scripts/styles-guard.mjs --files src/components/browser/browser.css` 未新增字面值通过。
- 验收中修复的问题：首轮真机运行查找条已出现但输入框未拿到焦点（`document.activeElement` 为 `BODY`）——开发态 StrictMode 的 mount → cleanup → 再 mount 让「已处理序号」ref 守卫跳过第二次 effect，第一次调度的 rAF 已被 cleanup 取消；改为每次 effect 执行都重新调度 `browserFocusHost()` + 聚焦并全选、cleanup 只取消 rAF 后通过（`run-20261219141020`）。
- 既有全量脚本回归（`node scripts/acceptance/embedded-browser.mjs`，v1–v15）本轮 **ENVIRONMENT BLOCKED**：在 22:13 / 22:27 / 22:28 三次尝试均在脚本自身的 `isolated_desktop.py --check-port <随机端口>` 步骤报 `ENVIRONMENT BLOCKED: 进程 <msedgewebview2 pid> 不属于本次验收`（未进入任何用例即退出；与 v17 改动无关，疑似本机并发验收实例在该时间段的端口归属/作业检查问题）；v17 自身的独立脚本 `find-check.mjs` 与 v1–v16 前端/Rust 单测均已通过，v1–v15 真机回归待环境恢复后补跑。

### 4.7 下载进度 / 取消 / 记录持久化（v18）实测（2026-12-20）

- 脚本：`tmp/acceptance/browser-downloads/dl-check.mjs`（隔离 Win32 桌面 + 隔离数据目录/WebView2 缓存 + 只 attach workspace 的原始 CDP；触发下载前断开工作台 CDP 并用原始 CDP 向子页面发送真实鼠标点击，避免 Playwright/宿主连接抑制 `DownloadStarting`）。夹具服务器提供 `/slow.bin`（5MB、64KB/100ms，可观察进度并取消）、`/small.bin`（1MB 固定内容，校验 sha256）、`/drop.bin`（声明 512KB 仅发 16KB 后断开，触发 WebView2 自动重试与服务端中断失败）；文件名统一带 `taskdock-dl-<runId>-` 前缀，结束后只清理本次运行在系统下载目录产生的文件（`result.json` 的 `deletedDownloads` / `remainingOwnedFiles`）。
- 对象 exe：`target/debug/task-dock-v18.exe`（2026-12-20 10:18 构建，sha256 `35c81326a4e59732aef64ef9072e2883b527dc51b56f4c1c22b9de24b3d6daba`）。由共享入口构建的 `deps\task_dock-6ec8cb3ab7e4983a.exe` 复制为同目录 `task-dock-v18.exe`：本机运行中的 Dev 实例占用了 `target/debug/task-dock.exe`，cargo 最后一步复制目标可执行文件报 `os error 32/5`，不影响已产出的 deps 二进制；验收期间临时启动 1420 Vite 服务，结束后已停止。
- 结果（`tmp/acceptance/browser-downloads/run-20261220022023/result.json`，`ok: true`，11 项检查全部通过）：
  - 进行中下载：`/slow.bin` 以 `requested` 登记（`totalBytes=5242880`），进度条 `aria-valuemax=5242880`、`aria-valuemin=0`，`aria-valuenow` 与记录 `receivedBytes`（2228224 → 2818048）同步增长，进度文本带百分比与已下载/总量，显示「取消下载」按钮。
  - 取消下载：点击 `.browser-download-cancel` → 记录 `canceled` + `interruptReason=userCanceled`、DOM 显示「已取消」且进度条/取消按钮/操作按钮消失；记录路径残留文件已删除、下载目录无本 run 慢速残留；夹具服务端观察到慢速连接中断（`slowStarted=1, slowFinished=0, slowAborted=1`）；对已取消记录再次调用 `browser_cancel_download` 返回「下载已结束，无法取消」。
  - 完成下载与重名：`/small.bin` 落盘大小 1MB 且 sha256 与夹具一致、`receivedBytes=totalBytes=1048576`、`interruptReason=null`，DOM「已完成」+「打开文件 / 在文件夹中显示」；第二次下载生成 `small (1).bin` 且 sha256 一致。
  - 自动重试与失败：`/drop.bin` 触发 6 次 HTTP 请求与 6 次 `DownloadStarting`，同 URL + 同目标路径的自动重试复用同一条记录（仅 1 条 `drop.bin` 记录），最终 `failed` + `interruptReason=server`，DOM「下载失败」+「服务器错误」，无进度条/取消/操作按钮。
  - 重启持久化：正常退出后重启（同一隔离数据目录），记录与关闭前逐字段一致（4 条：slow canceled、small/small (1) finished、drop failed），DOM 状态与按钮、失败原因一致。
  - 强杀归一化：`/slow.bin` 进入 `requested` 且已有接收字节后直接杀进程；重启后该记录归一化为 `failed` + `interruptReason=appRestarted` + `finishedAt`，DOM「下载失败」+「应用重启中断」，全部记录无 `requested`；按方案约定进度 tick 不落盘，其 `receivedBytes` 为最后一次落盘值（0）。
  - id 续号与清除：重启后再次下载 `small (2).bin` 完成，新 id 大于重启前最大 id；点击「清除记录」→ `browser_list_downloads` 空、DOM「暂无下载记录」；再次重启后仍为空列表与空态。
- 验收中定位并修复的问题：① WebView2 对可自动恢复中断会自动重试并以同一目标路径再次触发 `DownloadStarting`，原实现每次新建记录导致 5 条僵尸 `requested`（首轮 `run-20261219171518` 暴露）→ 新增 `reuse_requested_record` 复用进行中记录并清零进度（单测覆盖）；② 复用记录时如果覆盖并释放旧 `ICoreWebView2DownloadOperation` 句柄，WebView2 不再送达最终失败终态（后续多轮调试运行 `run-20261219172520`/`172710`/`174625`/`015002` 停在 `requested`；调试日志确认 6 次 `add_StateChanged` 均 `Ok` 但回调从未触发）→ `download_ops` 改为按 id 保存句柄列表并保留到终态/清除（`run-20261220020022`、`run-20261220022023` 通过）；③ 取消下载改为经所属标签 `with_webview` 在 WebView2 UI 线程闭包调用 `Cancel()`（遵守 WebView2 线程模型），命令线程等待结果（1.5s 超时）。
- 自动化：`npx vitest run src/components/browser` 5 文件 76 项通过；`npx tsc --noEmit` 在浏览器改动完成时通过（2026-12-20 10:23 复跑时全量报 3 个错误，均位于他人未提交进行中改动的 `src/desktop-shell/Dock.tsx`，与浏览器文件无关）；`node scripts/styles-guard.mjs --files src/components/browser/browser.css` 本任务新增下载样式块未新增字面值（报告中的 `L409/423/425/434` 字面值属工作树中他人未提交的页签肩线改动）；Rust `downloads.rs` 15 项单测通过（`cargo test --lib --no-default-features embedded_browser::downloads` 编译，测试副本按 `docs/TESTING.md` 用 `mt.exe` 嵌入 `tests.manifest` 后运行，见 `tmp/acceptance/browser-downloads/cargo-test-downloads.log`）。
- 未覆盖/遗留：自动重试链路的旧操作句柄保留到记录终态或清除（通常重试 <1s 结束；若异常长期停留 `requested` 则随重启归一化释放）；进度 tick 不落盘，重启归一化后的 `receivedBytes` 不精确；无 `Content-Length` 时测试未单独覆盖不确定进度条的真机路径（前端单测已覆盖）；取消按钮点击调用的是 DOM `.click()`（Tauri 命令走真实 IPC 与 UI 线程调度，非 OS 鼠标点击）；v1–v15 全量脚本回归仍受 v17 记录的 `--check-port` 环境问题影响未重跑。

### 4.8 重新打开已关闭标签（v19）实测（2026-12-20）

- 脚本：`tmp/acceptance/browser-reopen/reopen-check.mjs`（隔离 Win32 桌面 + 隔离数据目录/WebView2 缓存 + 只 attach workspace 的原始 CDP；夹具页 `/a`=`Page A`、`/b`=`Page B`、`/c`=`Page C`，记录各页请求次数验证恢复后重新加载）。宿主路径在页面内派发真实 `KeyboardEvent` 走 `window` 捕获监听 → `domEventToShortcut` → `handleShortcut`；子 WebView 路径经真实 Tauri 事件总线 `plugin:event|emit` 发 `browser://shortcut-requested` 的 `{ action: "reopen-tab" }`；右键菜单在真实 DOM 上派发 `contextmenu` 后点击菜单项。
- 对象 exe：`target/debug/task-dock-v19.exe`（2026-12-20 11:02 构建自 `deps\task_dock-6ec8cb3ab7e4983a.exe`，sha256 `c8933788b7333fe3afa3acf2a6dc462eeb85fa0fd86537e4d79c4e8e04c2eb6c`）。
- 结果（`tmp/acceptance/browser-reopen/run-20261220030251/result.json`，`ok: true`，10 项检查全部通过；夹具命中 `{"/a":2,"/b":4,"/c":4}`）：
  - 初始空白标签时标签右键菜单包含「重新打开关闭的标签」且禁用；点击后菜单正常关闭。
  - 首个标签打开 `/a`，宿主 Ctrl+T 新建标签打开 `/b` 并 Ctrl+=×2 设缩放 120%；宿主 Ctrl+W 关闭 `/b` 后标签数 1、激活 Page A、`/b` 子页面销毁。
  - 宿主 Ctrl+Shift+T：新标签追加到末尾并激活，标题 Page B、缩放恢复 120%，`/b` 请求次数增加并重新出现子页面目标。
  - 关闭最后两个网页标签（Ctrl+W×2）只剩空白占位页且无网页子目标；Ctrl+Shift+T 恢复 Page A 并**替换唯一空白占位页**（标签数保持 1、无空白起始页），再次恢复 Page B 追加为第二个标签并激活；栈空再按 Ctrl+Shift+T 标签数与激活标签均不变。
  - LIFO：新建标签打开 `/c`，依次关闭 `/c`、`/b` 后连续 Ctrl+Shift+T 先恢复 Page B 再恢复 Page C（标签顺序 A、B、C）。
  - 子 WebView 事件路径：关闭 Page C 后经 Tauri 事件总线发 `reopen-tab`，恢复 Page C 并激活/重新加载 `/c`。
  - 右键菜单 + 关闭按钮：栈空时菜单项禁用；点击活动标签关闭按钮（`.browser-tab-close`）关闭 Page C 且 `/c` 子页面销毁后，右键菜单项变为可用，点击后菜单关闭并恢复 Page C（标签顺序 A、B、C）。
- 自动化：`npx vitest run src/components/browser` 5 文件 85 项通过（`browserShortcuts.test.ts` 11、`browserStore.test.ts` 36、`BrowserPanel.test.tsx` 29、`addressSuggestions.test.ts` 5、`downloadProgress.test.ts` 4）；`npx tsc --noEmit` 通过；Rust `shortcuts.rs` 7 项单测通过（`rustc --test --edition 2021 src-tauri/src/embedded_browser/shortcuts.rs` 独立编译运行，7 passed / 0 failed，见 `tmp/acceptance/browser-reopen/cargo-test-shortcuts.log`）。完整 `cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --no-run` 于 11:15 编译失败（6 个错误均位于与浏览器无关的 `src/clipboard/platform/tests/part_01.rs`、`src/desktop_layer/commands.rs`、`src/desktop_layer/prompt.rs`，且这些文件相对当前 HEAD `05386c5` 无改动，属已有问题；日志 `tmp/acceptance/browser-reopen/cargo-test-build.log`），故 lib test 全量通道记为 ENVIRONMENT BLOCKED，改用独立 `rustc --test` 验证本任务纯逻辑模块。
- 未覆盖/遗留：关闭栈只保存在当前运行期内存，整页重载/应用重启后清空（不新增 SQLite 键、不写 `browser_session`）；不恢复页内滚动位置、表单、前进后退栈、查找条状态，恢复后为全新加载；不提供历史关闭列表 UI；批量关闭顺序与关闭 IPC 慢返回竞态由前端单测覆盖，真机脚本通过 Ctrl+W 与关闭按钮覆盖单标签关闭路径；子 WebView 内真实 OS 按键 → WebView2 `AcceleratorKeyPressed` 同 v16 属 ENVIRONMENT BLOCKED，需按 §4.5 人工冒烟清单（已补 v19 项）验证；lib test 全量编译受上面所述无关模块既有错误阻塞，未把 `shortcuts.rs` 测试并入 crate 级 `cargo test` 运行。

### 4.9 标签静音与音频状态（v20）实测（2026-12-20）

- 脚本：`tmp/acceptance/browser-audio/audio-check.mjs`（隔离 Win32 桌面 + 隔离数据目录/WebView2 缓存 + 原始 CDP；本地夹具服务器生成 2 秒 440Hz 正弦 WAV `/tone.wav`，提供 `/audio-a`、`/audio-b`、`/audio-c` 页面，`<audio loop>` 播放真实音频；子页面经 CDP `Runtime.evaluate` + `userGesture:true` 调用 `audio.play()` 触发 WebView2 原生 `IsDocumentPlayingAudioChanged` 事件，暂停用 `audio.pause()`；右键菜单在真实 DOM 上派发 `contextmenu` 后点击菜单项，喇叭按钮/标签切换为真实 DOM `.click()`）。
- 对象 exe：`target/debug/task-dock-v20.exe`（2026-12-20 12:05 构建自 `deps\task_dock-6ec8cb3ab7e4983a.exe`，sha256 `02d09dca888e06b8479bb979dd5ec1c9b14c1d20e8ed4865a3a8581dcd5ce847`；构建日志 `tmp/acceptance/browser-audio/build.log`，`build.done` = `exit=0`；验收期间 1420 Vite dev server 已由环境运行，加载当前源码，含验收中修复的静音串行队列）。
- 结果（`tmp/acceptance/browser-audio/run-20261220041336/result.json`，`ok: true`，11 项检查全部通过；夹具命中 `{"/audio-a":2,"/audio-b":2,"/audio-c":0,"/tone.wav":4}`）：
  - 初始空白标签无音频按钮，右键菜单包含「静音标签页」且禁用；打开 `/audio-a` 后菜单项可用、仍无音频按钮。
  - 子页面 WAV 实际播放（`paused=false, readyState=4, currentTime` 增长）后，标签图标位替换为未静音喇叭按钮（`aria-label="静音「Audio A」"`，`hasIcon=false`）。
  - 点击喇叭按钮 → 标签变为 `is-muted`、`aria-label="取消静音「Audio A」"`，活动标签不变，子页面 `paused=false`（静音不暂停媒体）；右键菜单同步为「取消静音」且可用。
  - 右键菜单点击「取消静音」恢复普通喇叭；再经菜单「静音标签页」静音后点击喇叭取消静音。
  - 暂停音频：未静音时喇叭按钮消失并恢复站点图标；先静音再暂停时静音按钮保留，取消静音后消失。
  - 新建标签打开 `/audio-b` 并播放，切回 Audio A 后两标签各自保留音频按钮；点击后台 Audio B 喇叭仅使其静音（`paused=false`），活动标签仍为 Audio A。
  - 同标签刷新（Ctrl+R）：静音状态保持（`is-muted`/「取消静音」）；刷新后再次播放音频仍显示静音按钮；点喇叭取消静音恢复普通喇叭；后台 Audio B 静音不受影响。
  - 关闭静音的后台 Audio B（Ctrl+W）后 `Ctrl+Shift+T` 恢复：新标签仍显示静音按钮；新页面播放音频保持静音；取消静音后恢复普通喇叭。
- 验收中定位并修复：快速连续切换静音（菜单静音后立刻点喇叭取消）时并发 IPC 响应/事件乱序会把前端状态改回旧值（`run-20261220040848` 暴露）→ 前端 `browserStore` 新增按标签串行静音队列 `muteTarget`/`muteChains`，合并快速切换任务并按最后意图收尾，新增单测「快速连续切换静音：请求串行化并按最后意图落地，不被旧响应覆盖」；最终 `run-20261220041336` 通过。另前两轮失败 `run-20261220040733`/`run-20261220041226` 含验收脚本断言把「无音频按钮」时的 `muted=null` 误判为需为 `false` 的脚本问题，已修正脚本。
- 自动化：`npx vitest run src/components/browser` 5 文件 93 项通过（`browserStore.test.ts` 41、`BrowserPanel.test.tsx` 32、`browserShortcuts.test.ts` 11、`addressSuggestions.test.ts` 5、`downloadProgress.test.ts` 4）；`npx tsc --noEmit` 通过；Rust `audio.rs` 5 项 + `manager.rs::audio_state_updates_dedupe_and_keep_other_field` 1 项单测通过：`cargo test --manifest-path src-tauri/Cargo.toml --lib --no-default-features --no-run` 构建成功（`test-build.done` = `exit=0`，`cargo-test-build.log`），测试副本按 `docs/TESTING.md` 用 `mt.exe` 嵌入 `tests.manifest` 后运行 `embedded_browser::audio::tests` 5 passed 与 manager 用例 1 passed（`cargo-test-audio-crate.log`）；独立 `rustc --test --edition 2021 src-tauri/src/embedded_browser/audio.rs` 5 passed 亦通过（`cargo-test-audio.log`）；`node scripts/styles-guard.mjs --files src/components/browser/browser.css` 本任务新增 `.browser-tab-audio` 块未新增字面值（报告 +2 处字面值位于工作树中他人未提交的样式块 L445/L459/L461/L470）。
- 未覆盖/遗留：静音状态不写入 `browser_session`，应用重启/整页重载后默认未静音（关闭栈 `ClosedTabEntry.muted` 仅当前运行期内存保留）；不按站点静音、不提供音量控制与静音快捷键；静音只静音输出不暂停媒体，WebView2 仍可能因音频播放拒绝 `TrySuspend`；`IsDocumentPlayingAudio` 在静音状态下的取值以 WebView2 事件为准，前端显示条件为 `playingAudio || muted`（静音后图标不依赖播放态）；未执行真实交互桌面人工冒烟与远程站点音频（本地 WAV 夹具已覆盖真实 WebView2 音频事件与 `SetIsMuted` 路径）；Rust crate 级 lib test 构建与浏览器音频相关用例已通过，未运行全量 crate 测试。