# 浏览器应用架构

> 最后更新：2026-12-01
> 事实依据：`src/components/apps/AppsPanel.tsx`、`src/components/apps/browser/*`、
> `src/lib/navigation.ts`、`src-tauri/src/commands/navigation.rs`、
> `src-tauri/src/navigation/{router,target_resolver,app_discovery,favicon}.rs`

## 1. 分层

```text
BrowserWorkspace（页面容器：左栏视图 + 工具栏 + 卡片网格 + 弹层编排）
├─ 左栏：全部 / 收藏 / 最近（内联在 BrowserWorkspace）
├─ WebsiteFavicon     前端图标状态机（loading / ready / fallback）
├─ WebsiteEditorDialog 新增 / 编辑（名称、浏览器打开方式）
└─ browserModel.ts    纯函数：URL 归一、默认名称、筛选、浏览器候选

useNavigationStore（已有）
├─ targets                所有导航目标（含 url / application）
├─ loadTargets / loadTaskLinks
└─ 不新增第二套网址 store

src/lib/navigation.ts（已有契约层）
├─ navListTargets / navSaveTarget / navUpdateTarget / navDeleteTarget
├─ navNavigate
└─ navWebsiteFavicon（新增）

backend
├─ commands/navigation.rs       命令壳（参数校验、状态注入）
├─ navigation/router.rs         打开网址：单网址浏览器 → 全局默认 → 系统默认
├─ navigation/target_resolver.rs 目标保存/更新/删除、browser_target_id 校验
├─ navigation/favicon.rs        图标抓取、HTML 解析、磁盘缓存、并发限制
└─ shelf/url_download.rs        唯一受控 HTTP 出口（SSRF 防护、重定向、限流）
```

## 2. 调用链

### 2.1 页面加载

1. `AppsPanel` 切到浏览器视图 → `BrowserWorkspace` 挂载；
2. 读 `useNavigationStore.targets`，`target_type === "url" && !hidden` 为网址集合；
3. 浏览器候选：`target_type === "application" && category === "browser"`（与应用设置页
   `AppManagement` 的默认浏览器候选完全同源，避免两处口径漂移）；
4. 每张卡片挂载 `WebsiteFavicon`：按 origin 去重后进入前端请求队列（并发 4）；
5. 图标请求 → `nav_website_favicon(url)` → 命中磁盘缓存直接返回，否则安全抓取。

### 2.2 新增网址

1. 编辑器校验 URL（`http/https`、无账号密码、有主机名）与名称（非空、≤120 字符）；
2. `nav_save_target({ target_type: "url", display_name, url, category?, browser_target_id? })`；
3. 后端 `validate_input` 再次校验 URL；`app_key = url`（同一 URL 幂等复用）；
4. 保存成功后刷新 `useNavigationStore.targets`，卡片立即可见；
5. 失败保留表单内容并就近提示，不关闭弹层。

### 2.3 编辑 / 收藏 / 删除

- 编辑名称/收藏/打开方式 → `nav_update_target(id, patch)`；
- 收藏也有卡片快捷按钮，仍走同一补丁，不复制状态；
- 删除 → 二次确认 → `nav_delete_target(id)`；后端删除目标并清理无引用的图标缓存。

### 2.4 打开网址

```text
卡片点击 → navNavigate(target.id) → commands::nav_navigate
→ router::navigate → navigate_url
   1) target.browser_target_id 非空且目标仍为合法 application 且 exe 校验通过
        → Command::new(exe).arg(url).spawn()
   2) 否则读全局 nav_default_browser（app_key）→ 找到应用的 exe → 同 1
   3) 否则 tauri_plugin_opener::open_url（系统默认浏览器）
→ navigation_log 记录 requested/actual/fallback/reason
→ 成功后 bump_use（last_used_at / use_count → 「最近打开」排序）
```

### 2.5 Favicon

详见 [FAVICON_SPECIFICATION](FAVICON_SPECIFICATION.md)。核心约束：

- 只信任网站自身声明，不回退第三方 Favicon 服务；
- 网络请求只能经 `shelf::url_download::get`；
- 私有/回环/链路本地地址直接拒绝，前端显示默认图标；
- 缓存按 origin 共享，TTL 7 天，手动刷新强制绕过。

## 3. 失败与回退

| 场景 | 行为 |
|---|---|
| 指定浏览器已卸载/路径失效 | 记录原因；允许回退时用全局默认或系统默认，`fallback_used=true`；网址数据不变 |
| 指定浏览器目标被删除 | 外键 `ON DELETE SET NULL`，自动回到「跟随默认」，不报错 |
| 全局默认浏览器被删除/失效 | 回退系统默认浏览器，保留原设置值（下次扫描重新发现后可继续生效） |
| 网址非法/含账号密码 | 保存时拒绝并提示；已保存数据执行前再次校验，失败写导航日志 |
| Favicon 抓取失败（含内网拒绝） | 前端默认图标；不阻塞卡片与打开操作；允许手动重试 |
| 图标缓存文件损坏/超限 | 视为未命中，重新抓取；仍失败则默认图标 |

## 4. 与「应用库」的关系

- 同一个 `apps` 路由内切换视图，不新增 Tab、不新增窗口；
- 应用库继续显示应用目标；浏览器页只显示 `url` 目标，不复制应用卡片；
- 两处共享 `useNavigationStore`，收藏/删除在任一视图完成后双方同步刷新；
- 应用页「添加应用」仍走 `AppPicker`（含网址登记能力），浏览器页的「添加网址」
  是面向网址场景的窄表单，提交到同一 `nav_save_target`，不存在第二套存储。

## 5. 不变量

1. 不新建网址数据库/浏览器启动服务；
2. 不把任意 EXE 当浏览器：候选必须来自真实扫描且 `category='browser'`；
3. 单一网址覆盖只允许关联 `application` 目标，且必须通过 exe 校验；
4. 所有打开动作使用结构化参数（`Command::new` + `.arg`），禁止拼接 shell；
5. Favicon 不得由前端直连（CORS 不可控且无法做 SSRF 防护）；
6. 缓存清理必须按引用计数，不能误删其他网址仍在使用的图标。
