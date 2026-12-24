# 浏览器应用（Browser）

> 文档状态：当前规范（与代码同步维护）
> 适用范围：应用与网址共用工作页中的网址能力
> 最后更新：2026-12-06
>
> 2026-12-17 补充：工作台大窗口新增了一级模块「浏览器」（内嵌 WebView2，见
> [内嵌浏览器](../../features/embedded-browser/README.md) 与 [ADR-0046](../../adr/0046-embedded-webview-browser.md)）。
> 那是独立的真实网页浏览能力；本文件的「浏览器」仍是网址管理与外部浏览器启动器，两者并存：
> 网址卡片的默认打开方式不变（外部浏览器），更多菜单额外提供「在 Task Dock 浏览器中打开」。

## 1. 产品定位

Task Dock 的「浏览器」是**常用网址管理与外部浏览器启动器**，不是内嵌浏览器：

- 它管理用户主动登记的网址（`navigation_targets.target_type = 'url'`）；
- 点击网址时交给**真实的外部浏览器**打开；
- 它不渲染网页、不维护 WebView 标签页、不实现前进/后退、下载、书签同步。

一句话边界：**可以管理网址、选择用哪个浏览器打开、展示网站真实图标；不承载网页浏览本身。**

## 2. 解决的问题

| 问题 | 本功能的行为 |
|---|---|
| 常用网址散落在浏览器书签里，切换工具后找不到 | 集中登记、搜索、收藏、最近打开 |
| 某些站点必须用指定浏览器打开 | 单网址覆盖浏览器；未指定时跟随全局默认 |
| 图标只能显示首字母，难以快速识别 | 复用网站自身声明的 Favicon，本地缓存展示 |
| 内网/私有地址不应被后端抓取 | Favicon 获取拒绝私有地址，使用默认图标；网址本身仍可由外部浏览器打开 |

## 3. 功能范围（V2，2026-12-06 应用与网址合页）

1. 单页入口：应用与网址共用页头、左栏和一个搜索框；常用「全部 / 收藏 / 最近」跨类型，
   网址全量与自定义分区在同一左栏进入；全量网址按分区看板组织。
2. 自定义分区：新建、重命名、图标/语义颜色、排序、删除（网址回到未分组，不删除网址）。
3. 共用搜索按当前范围过滤，网址支持名称、子域名、路径、完整 URL；收藏与最近中的网址内容保持扁平全局排序。
4. 新增网址：URL、名称（首页取域名、深层路径可建议末段）、打开方式、所属分区（默认当前分区）。
5. 编辑：名称、打开方式、所属分区；**网址可修改**，走专用 `nav_update_url` 保留 ID/历史/任务关联。
6. 删除（二次确认）；批量删除、批量移动分区、批量收藏、批量复制。
7. 完整网址展示：域名 + 路径 + 非默认端口；查询参数/片段默认不显示具体值，但复制始终是原始完整地址。
8. 拖拽归组：卡片拖到左栏分区、分区标题、分区内容、空分区或未分组；同分区落点执行手动排序。
9. 一键打开分区：复用 `navNavigate`，保留每个网址的浏览器覆盖；超过阈值先确认，限制并发并可取消剩余。
10. 从剪贴板批量添加（用户主动触发，不后台监听）。
11. 真实 Favicon：HTML 声明 → manifest → 同源首页 → 根 `/favicon.ico`，带真实解码校验与 Origin 级缓存。

## 4. 明确不做（本轮）

- 内嵌 Chromium/WebView 标签页、网页渲染、开发者工具；
- 浏览器书签导入/导出（后续阶段；不在本轮验收口径内）；
- 第三方公共 Favicon 服务（禁止依赖）；关闭 HTTPS 校验或绕过 DNS/SSRF 换取图标成功率；
- 后台监控剪贴板并自动保存网址；
- 项目级网址作用域（浏览器网址与分区保持全局作用域，切换项目不变）。

## 5. 复用与所有权

| 能力 | 归属 | 本功能如何使用 |
|---|---|---|
| 共用页面外壳 | `AppsPanel` + `AppsLauncherLayout` | 单一 `WorkbenchPageHeader`、`WorkspaceSplit id="apps"` 与搜索；应用分类/运行中留应用侧，文件快捷方式留应用内容 |
| 网址交互与渲染 | 单个受控宿主 `BrowserWorkspace` | 提供分区导航、网址内容和操作入口；选择、拖拽、批量操作及弹层不复制到应用页 |
| 网址存储 | `navigation_targets`（`target_type='url'`） | 唯一事实来源，不新建网址表 |
| 浏览器分区 | `browser_groups` + `navigation_targets.browser_group_id/browser_sort_order`（迁移 v128） | navigation 领域自有实体，不复用 `shelf_groups` |
| 分区公共契约/组件 | `src/lib/contracts/models/grouping.ts`、`src/grouping/*` | 只共享类型、校验、排序、管理 UI、折叠容器，不共享业务数据 |
| 目标保存/更新/删除 | `nav_save_target` / `nav_update_target` / `nav_update_url` / `nav_delete_target` | 不新建网址写入口 |
| 打开网址 | `nav_navigate` → `navigation/router.rs::navigate_url` | 不新建浏览器启动服务 |
| 默认浏览器设置 | `nav_default_browser`（设置页「应用与快捷方式」） | 读取同一设置，跟随默认是动态的 |
| 应用发现 | `navigation/app_discovery.rs` | 浏览器候选 = `application` 且 `category='browser'` |
| 安全下载 | `shelf/url_download.rs`（`FaviconDownload`） | 公网地址钉扎、系统代理与 HTML 前缀读取；仅手动刷新失败可使用系统已配置的备用加密 DNS，详见图标规范 |

## 6. 文档索引

| 文档 | 内容 |
|---|---|
| [ARCHITECTURE](ARCHITECTURE.md) | 模块架构、调用链、失败回退 |
| [DATA_MODEL](DATA_MODEL.md) | 数据模型、迁移 v120/v128、兼容与删除语义 |
| [GROUP_SPECIFICATION](GROUP_SPECIFICATION.md) | 浏览器分区数据、交互、迁移与验收 |
| [UI_SPECIFICATION](UI_SPECIFICATION.md) | 页面布局、卡片、状态矩阵、i18n |
| [FAVICON_SPECIFICATION](FAVICON_SPECIFICATION.md) | 图标发现、真实解码、缓存、刷新与安全 |
| [SECURITY](SECURITY.md) | SSRF、下载边界、进程启动安全 |
| [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md) | 功能与验收矩阵 |
| [公共分区架构](../../architecture/grouping-system.md) | 跨模块分区能力职责与边界 |

## 7. 位置与入口

- 组件：`src/components/apps/browser/`
- 入口：`AppsPanel` 的应用与网址共用页；常用、应用分类/运行中、网址全量/分区共用左栏，
  不再经页头「浏览器 / 返回应用库」往返；
- 路由：仍是 `apps` 逻辑 Tab，不新增顶层 Tab、不占用 `Ctrl+数字`。

## 8. 状态口径

- 功能是否实现看代码与本轮测试；
- 本次合页文档同步不改变既有 P0/P1/P2 进度或门禁结论；历史独立浏览器页的截图与
  测试只证明当次快照，不能作为合页已通过的证据。历史记录和当前门禁继续见
  [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md)；
- 需要 Windows 原生窗口/网络/系统默认浏览器取证的项目只在
  [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md) 记录，不写成「已通过」。
