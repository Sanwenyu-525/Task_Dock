# 浏览器应用（Browser）

> 文档状态：当前规范（与代码同步维护）
> 适用范围：应用模块中的「浏览器」工作页
> 最后更新：2026-12-01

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

## 3. 功能范围（本期）

1. 网址列表：全部 / 收藏 / 最近打开三个视图（左侧导航）。
2. 搜索（名称、域名、URL）。
3. 新增网址：URL、名称（默认取域名）、打开方式。
4. 编辑：名称、收藏、打开方式；URL 属于身份字段，修改 URL 走新增后删除旧项。
5. 删除（二次确认）。
6. 更多操作：编辑、复制网址、刷新图标、收藏/取消收藏、删除。
7. 点击卡片直接打开（复用统一导航路由）。
8. 真实 Favicon：网站声明 → `/favicon.ico` → 默认图标三级回退。

## 4. 明确不做（本期）

- 内嵌 Chromium/WebView 标签页、网页渲染、开发者工具；
- 浏览器书签导入/同步、文件夹层级、多级标签系统；
- 网址分组排序、批量打开；
- 第三方公共 Favicon 服务（禁止依赖）；
- 后台轮询刷新图标（仅页面挂载、手动刷新、收藏/编辑后按需获取）。

## 5. 复用与所有权

| 能力 | 归属 | 本功能如何使用 |
|---|---|---|
| 导航目标存储 | `navigation_targets`（迁移 v4/v33） | 直接复用，`target_type='url'` |
| 目标保存/编辑/删除 | `nav_save_target` / `nav_update_target` / `nav_delete_target` | 不新建网址表 |
| 打开网址 | `nav_navigate` → `navigation/router.rs::navigate_url` | 不新建浏览器启动服务 |
| 默认浏览器设置 | `nav_default_browser`（设置页「应用与快捷方式」） | 读取同一设置，跟随默认是动态的 |
| 应用发现 | `navigation/app_discovery.rs` | 浏览器候选 = `application` 且 `category='browser'` |
| 真实应用图标 | `nav_app_icon` / `app_icons.rs` | 仅用于浏览器选择项，不用于网站图标 |
| 安全下载 | `shelf/url_download.rs` | Favicon 抓取唯一网络出口 |

## 6. 文档索引

| 文档 | 内容 |
|---|---|
| [ARCHITECTURE](ARCHITECTURE.md) | 模块架构、调用链、失败回退 |
| [DATA_MODEL](DATA_MODEL.md) | 数据模型、迁移 v120、兼容与删除语义 |
| [UI_SPECIFICATION](UI_SPECIFICATION.md) | 页面布局、卡片、状态矩阵、i18n |
| [FAVICON_SPECIFICATION](FAVICON_SPECIFICATION.md) | 图标获取、缓存、刷新与清理 |
| [SECURITY](SECURITY.md) | SSRF、下载边界、进程启动安全 |
| [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md) | 功能与验收矩阵 |

## 7. 位置与入口

- 组件：`src/components/apps/browser/`
- 入口：应用页页头「浏览器」按钮（`AppsPanel`），返回按钮回到应用库；
- 路由：仍是 `apps` 逻辑 Tab，不新增顶层 Tab、不占用 `Ctrl+数字`。

## 8. 状态口径

- 功能是否实现看代码与本轮测试；
- 需要 Windows 原生窗口/网络/系统默认浏览器取证的项目只在
  [ACCEPTANCE_MATRIX](ACCEPTANCE_MATRIX.md) 记录，不写成「已通过」。
