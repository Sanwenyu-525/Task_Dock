# 浏览器应用架构

> 最后更新：2026-12-06（V2，应用与网址合页）
> 事实依据：`src/components/apps/AppsPanel.tsx`、`src/components/apps/AppsLauncherLayout.tsx`、`src/components/apps/browser/*`、
> `src/grouping/*`、`src/lib/navigation.ts`、`src/store/useNavigationStore.ts`、
> `src-tauri/src/commands/navigation.rs`、`src-tauri/src/navigation/*`、
> `src-tauri/src/db/migrations/part_05.rs`

## 1. 分层

```text
AppsPanel（单页编排：共用搜索、常用筛选、应用分类、网址范围）
├─ AppsLauncherLayout（唯一 WorkbenchPageHeader + WorkspaceSplit id="apps" + 搜索框）
│  ├─ 左栏：常用（全部 / 收藏 / 最近）+ 应用（全部 / 运行中 / 分类）+ 网址（全部 / 分区）
│  └─ 主区：应用网格、文件快捷方式、BrowserWorkspace 提供的网址内容
└─ BrowserWorkspace（一个受控 host 实例，提供分区导航、网址内容与操作入口）
   └─ 网址分区状态、选择、拖拽、批量操作与弹层仍由该实例维护

BrowserWorkspace（网址业务）
├─ BrowserGroupNavigation             注入共用左栏的分区导航与拖拽落点
├─ GroupSection（公共折叠容器）       每个分区一段，内容由浏览器注入
├─ GroupManager（公共分区管理）        浏览器适配 onCreate/onRename/...
├─ WebsiteFavicon                       Origin 级图标资源管理器
├─ WebsiteEditorDialog                  新增/编辑：URL、名称、分区、打开方式
├─ browserModel.ts                     纯函数：URL 展示、筛选、分区看板、计数
└─ useGroupCollapseState("browser")     折叠偏好（localStorage，按稳定分区 ID）

useNavigationStore（唯一权威前端读模型）
├─ targets                所有导航目标（url / application）
├─ browserGroups          navigation 领域分区列表（独立请求序号）
├─ loadTargets / loadBrowserGroups / loadTaskLinks
└─ 不新增第二套网址 store，也不在组件内各存一份分区列表

src/lib/navigation.ts（契约层）
├─ navSaveTarget / navUpdateTarget / navDeleteTarget / navUpdateUrl
├─ navNavigate / navTargetRunningStates
├─ navBrowserGroupsList/Create/Rename/UpdateAppearance/Delete/Reorder
├─ navBrowserUrlsAssign / navBrowserUrlsReorder
└─ navWebsiteFavicon

backend
├─ commands/navigation.rs          命令壳：参数接收、状态注入、调用领域服务
├─ navigation/router.rs            打开网址：单网址浏览器 → 全局默认 → 系统默认
├─ navigation/target_resolver.rs   目标 CRUD、browser_target_id 校验、update_url
├─ navigation/browser_groups.rs    分区 CRUD/排序/批量归组/分区内排序 + MIGRATION_128
├─ grouping.rs                     领域无关：名称/外观白名单、ID/排序集合校验
├─ navigation/favicon.rs           图标发现、真实解码、预算、磁盘缓存
└─ shelf/url_download.rs           唯一受控 HTTP 出口（get 严格全量 / get_prefix 前缀）
```

依赖方向：浏览器业务 → 公共分区组件/逻辑 → 通用类型；浏览器不得导入
`useShelfStore` / `ShelfItem` / `ShelfGroup` / 文件投递服务，暂存架也不反向依赖浏览器。

## 2. 调用链

### 2.1 页面加载

1. 进入 `apps` 路由 → `AppsPanel` 以受控宿主方式挂载一个 `BrowserWorkspace`，
   由 `AppsLauncherLayout` 渲染共用页头、左栏和搜索；
2. 并行读取 `targets` 与 `browserGroups`；网址集合 =
   `target_type === "url" && !hidden`；
3. 浏览器候选 = 真实扫描的 `application` 且 `category === "browser"`；
4. 分区计数由 `browserGroupCounts(items, groups)` 从网址派生，不信任旧 `item_count`；
5. 每张卡片挂载 `WebsiteFavicon`：按 origin 共享一条记录/一组订阅者，请求并发 4；
6. 图标请求 → `navWebsiteFavicon(url)` → 后端缓存命中或安全发现。

### 2.2 新增网址

1. 共用页头或网址内容区的添加入口调用同一个编辑器；选中分区时默认该分区。
   编辑器校验 URL（`http/https`、无账号密码、有主机名）与名称（非空、≤120 字符）；
2. `navSaveTarget({ target_type:"url", display_name, url, overwrite_name:true, browser_target_id? })`；
3. 若选择了分区，随后 `navBrowserUrlsAssign([newId], groupId)`（同一事务内校验目标与成员）；
4. 保存成功后并行刷新 targets 与 browserGroups；失败保留表单内容并就近提示。

### 2.3 编辑 / 修改网址

- 名称/收藏/打开方式 → `navUpdateTarget(id, patch)`；
- 所属分区 → `navBrowserUrlsAssign([id], groupId)`；
- 修改网址 → `navUpdateUrl(id, url)`：
  - 只允许 `target_type='url'`；
  - 保留 ID、分区、收藏、历史使用记录与任务关联；
  - `url` 与 `app_key` 同步；与现有地址冲突时返回稳定 Conflict，不先删后建；
  - 旧 origin 无其他引用时清理图标缓存。

### 2.4 分区管理

```text
左栏「分区管理」/ 页头「新建分区」
→ GroupManager（公共组件，policy = { kind: "any" }）
→ 业务回调（BrowserWorkspace）
→ navBrowserGroupCreate / Rename / UpdateAppearance / Delete / Reorder
→ navigation::browser_groups（事务内校验 + 写入）
→ 重新 loadBrowserGroups / loadTargets
```

删除分区：`browser_group_id` 批量置 NULL（`ON DELETE SET NULL` 兜底），**绝不删除网址**；
管理器确认文案明确说明「N 个网址将移动到未分组」。

### 2.5 拖拽归组与分区内排序

```text
卡片拖拽手柄 onDragStart → 仅记录本地 dragIds（不写库）
→ 分区标题/内容/左栏行 onDragOver 高亮当前真实命中
→ onDrop：navBrowserUrlsAssign(ids, groupId | null)
   或同一分区落点卡片：navBrowserUrlsReorder(groupId, orderedIds)
→ 并行刷新 targets + browserGroups
```

- `pointermove` 不提交数据库；
- 松手按落点重新解析目标；Esc / 窗口失焦 / dragEnd 清空会话；
- 跨分区与同分区排序共用同一个权威列表，不在组件维护第二份顺序。

### 2.6 打开网址与一键打开

```text
卡片点击 / 批量打开 → navNavigate(target.id) → commands::nav_navigate
→ router::navigate → navigate_url
   1) target.browser_target_id 非空且目标仍为合法 application 且 exe 校验通过
        → Command::new(exe).arg(url).spawn()
   2) 否则读全局 nav_default_browser（app_key）→ 找到应用 exe → 同 1
   3) 否则 tauri_plugin_opener::open_url（系统默认浏览器）
→ navigation_log 记录 requested/actual/fallback/reason
→ 成功后 bump_use（last_used_at / use_count → 「最近打开」排序）
```

一键打开分区：只复用上述路由；并发上限 3；超过 8 条先确认；可取消剩余；
结束后汇总成功/失败/取消数量，失败项支持重试。Task Dock 不能保证外部浏览器
最终使用窗口还是标签页（由浏览器自身设置决定）。

### 2.7 Favicon

详见 [FAVICON_SPECIFICATION](FAVICON_SPECIFICATION.md)。核心约束：

- 只信任网站自身声明与同源根图标，不回退第三方 Favicon 服务；
- 每次图标发现使用一个 `shelf::url_download::FaviconDownload`。只有显式手动刷新发生连接故障后，才允许使用 Windows 已配置的备用加密 DNS；
- 私有/回环/链路本地地址直接拒绝，前端显示稳定备用图标；
- 缓存按 origin 共享，TTL 7 天；内存快照与后端 `fetched_at` 对齐；
- 同一 origin 刷新成功后所有卡片同步；旧请求不得覆盖新结果。

## 3. 失败与回退

| 场景 | 行为 |
|---|---|
| 指定浏览器已卸载/路径失效 | 记录原因；允许回退时用全局默认或系统默认，`fallback_used=true`；网址数据不变 |
| 指定浏览器目标被删除 | 外键 `ON DELETE SET NULL`，自动回到「跟随默认」，不报错 |
| 全局默认浏览器被删除/失效 | 回退系统默认浏览器，保留原设置值 |
| 网址非法/含账号密码 | 保存或修改时拒绝并提示；已保存数据执行前再次校验 |
| 修改网址冲突 | 后端返回 Conflict；保留原记录，不删除旧网址 |
| 分区不存在/成员非法 | 批量归组在同一事务内整批回滚，返回稳定错误类别 |
| 分区排序集合不完整/含未知 ID | 拒绝提交；前端后端权威顺序重新加载 |
| Favicon 抓取失败 | 保留上次有效图标；无有效图标时用首字符 + 稳定 token 色；Tooltip 给失败原因 |
| 图标缓存文件损坏/无法解码 | 视为未命中并受限重试；仍失败则备用图标，不永久骨架 |
| 写入成功但刷新失败 | 提示刷新失败，不重放已成功的写操作；可手动重试读取 |

## 4. 应用与网址合页边界

- `apps` 是一个共用工作页，不再通过「浏览器 / 返回应用库」整页替换；
  `AppsLauncherLayout` 只负责展示外壳，不复制网址业务状态。
- 常用「全部 / 收藏 / 最近」跨应用、网址和文件快捷方式；应用分类与真实运行态筛选
  属于应用侧；网址全量、自定义分区与未分组入口共用同一左栏。
- 搜索由 `AppsPanel` 持有一个 query，并传给应用内容与 `BrowserWorkspace.host`；
  受控网址内容不再渲染第二个搜索框、页头或 `WorkspaceSplit`。
- 所有 URL 卡片均由同一个 `BrowserWorkspace` 渲染；它向外提供分区导航、内容和
  添加/分区管理入口，内部继续维护选择、拖拽与弹层。文件/目录快捷方式留在应用内容区。
- 页面仍共享 `useNavigationStore`，不新增目标列表或网址 store；应用添加沿用
  `AppPicker`（含网址登记能力），网址添加使用窄表单，提交到同一 `nav_save_target`。

## 5. 不变量

1. 不新建网址数据库/浏览器启动服务；`navigation_targets` 是唯一网址事实来源；
2. 不把任意 EXE 当浏览器：候选必须来自真实扫描且 `category='browser'`；
3. 单网址覆盖只允许关联 `application` 目标，且必须通过 exe 校验；
4. 所有打开动作使用结构化参数（`Command::new` + `.arg`），禁止拼接 shell；
5. Favicon 不得由前端直连，也不得为提升成功率关闭 SSRF/证书/DNS 校验；
6. 缓存清理必须按引用计数，不能误删其他网址仍在使用的图标；
7. 浏览器分区与暂存架分区数据完全独立，禁止跨表引用或多态外键；
8. 分区计数、视图计数与搜索命中数必须从真实 targets 派生；
9. 折叠状态属于 UI 偏好，按稳定分区 ID 存 localStorage，不写业务表；
10. 所有批量写操作有明确事务边界；前端不做长期冲突的局部副本；
11. 合页仅有一个展示外壳和一个受控网址实例，不在应用内容区另行复制 URL 卡片或分区交互。
