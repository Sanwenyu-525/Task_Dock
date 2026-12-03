# 浏览器应用 UI 规范

> 最后更新：2026-12-01
> 依赖：`src/components/ui/*`、`WorkspaceSplit`、`WorkbenchPageHeader`、
> `src/styles-flat.css` 语义 Token、`src/locales/{zh-CN,en-US}/apps.ts`

## 1. 页面结构

```text
┌ WorkbenchPageHeader ─ 浏览器 / 常用网址管理与外部浏览器启动 ─ [返回应用库] ─┐
├ WorkspaceSplit ────────────────────────────────────────────────────────────┤
│ 左栏（浏览器导航）              │ 主内容                                     │
│  全部网址        N              │  搜索框                     [添加网址]      │
│  收藏网址        N              │  结果行：标题 + N 个网址                    │
│  最近打开        N              │  卡片网格（自适应列）                       │
│  （可选）说明文字               │  空态 / 加载 / 错误 / 搜索无结果             │
└─────────────────────────────────┴────────────────────────────────────────────┘
```

- 不新增顶层 Tab、不新增第二套页面外壳；与「应用库」共用 `apps` 路由与页头体系；
- 左栏宽度沿用 `WorkspaceSplit` 的既有规则，窄窗自动折叠为顶部横向筛选（与收集页一致）。

## 2. 左栏（BrowserRail）

| 项 | 语义 | 计数 |
|---|---|---|
| 全部网址 | 所有未隐藏 url 目标 | 总数 |
| 收藏网址 | `favorite = true` | 收藏数 |
| 最近打开 | `last_used_at != null`，按时间倒序 | 有使用记录的条数 |

- 选中项使用 `.is-active` 与 `aria-pressed`；
- 计数来自真实字段，不用已加载条数冒充全量；
- 搜索词不改变左栏计数口径（计数始终是全量，结果行显示搜索命中数）。

## 3. 卡片

```text
┌──────────────────────────────────────────┐
│ [Favicon 28]  GitHub            ★   ⋯   │
│               github.com                 │
└──────────────────────────────────────────┘
```

- Favicon：28×28，圆角 `--radius-sm`，`object-fit: contain`，加载中骨架、失败默认图标；
- 名称：单行省略，`title` 仅在实际截断时提供；
- 域名：`host`（不含协议与路径），次要文本色；
- 收藏：星标按钮，`aria-pressed`，点击只切换收藏，不打开网址；
- 更多：DropdownMenu，项为 编辑 / 复制网址 / 刷新图标 / 收藏或取消收藏 / 删除；
- 整卡点击（不含按钮区域）→ 打开网址；
- 网格：`repeat(auto-fill, minmax(220px, 1fr))`，间距使用语义 Token；
- 卡片高度固定，Favicon 尺寸固定，加载不引发布局跳动。

## 4. 必须覆盖的状态

| 状态 | 表现 |
|---|---|
| 正常 | 网格 + 计数 + 可操作卡片 |
| 尚未添加网址 | EmptyState：说明 + 「添加网址」主按钮 |
| 加载中 | 列表骨架/加载文案，不显示空态 |
| 加载失败 | 错误块 + 重试按钮（保留上次成功数据时不覆盖） |
| 搜索无结果 | EmptyState：关键词 + 「清空搜索」 |
| 收藏为空 / 最近为空 | 各自专属空态文案，不显示通用错误 |
| 图标加载中 | 固定尺寸骨架 |
| 图标失败 | 默认 Globe 图标 + 提示「图标不可用」 |
| 浏览器不可用 | 卡片二级提示「指定浏览器不可用，将回退默认」；仍可打开 |
| 删除确认 | ConfirmDialog：名称 + URL + 取消/删除；删除中禁用 |
| 保存中 | 保存按钮 loading 文案，防重复提交 |
| 操作成功 | Toast：已保存/已删除/已复制/已收藏 |
| 操作失败 | Toast 带原因，表单不关闭、不丢输入 |
| 窄窗口 | 卡片单列；页头动作不截断；左栏折叠为横向段控 |

## 5. 添加 / 编辑弹层

字段：

1. **URL**（必填，编辑时只读）：`http/https`，无账号密码，自动补全 `https://`（仅当用户输入 `www.` 或无协议且形似域名时）；
2. **网站名称**（必填）：默认取域名主干（去掉 `www.` 与后缀），可修改，≤120 字符；
3. **打开方式**：
   - 「跟随默认浏览器」；
   - 已发现浏览器列表（`category='browser'` 的 application 目标，按名称排序）；
   - 无浏览器时只显示「跟随默认浏览器」并提示「未发现已登记的浏览器」。

校验与反馈：

- URL 非法 → 字段下方红字，不提交；
- 名称空 → 字段错误；
- 保存失败 → 弹层保留输入 + 错误文案 + 可重试；
- 保存成功 → 关闭弹层、刷新列表、Toast。

## 6. 交互细节

- 打开网址期间：卡片进入 `is-launching`，按钮禁用，返回成功/失败后恢复；
- 打开结果 `fallback_used=true` 时 Toast 显示真实原因（如「指定浏览器不可用，已回退默认」）；
- 复制网址使用 `copyText`，成功后 Toast；
- 刷新图标是显式操作：调用 `force=true`，成功/失败都有反馈；
- 删除后若当前筛选为空，展示对应空态，不自动切换筛选；
- 所有图标按钮必须有 `aria-label` 与 `data-tip`（复用全局 Tooltip）。

## 7. 视觉 Token

| 用途 | Token |
|---|---|
| 卡片背景/边框 | `--surface-raised` / `--line`（或现有卡片 Token） |
| 悬停 | `--surface-hover` |
| 主/次/三级文字 | `--text-primary` / `--text-secondary` / `--text-tertiary` |
| 圆角 | `--radius-lg`（卡片）、`--radius-md`（控件）、`--radius-sm`（图标） |
| 间距 | 复用页面既有 `--space-*` / gap Token，不新增魔法数字 |
| 阴影 | `--shadow-sm` 或现有卡片阴影，不新造 |

禁止：大面积纯白背景拼接、硬编码颜色、混用第二套组件库、Emoji 充当图标。

## 8. 国际化

新增文案统一放在 `src/locales/zh-CN/apps.ts` 与 `src/locales/en-US/apps.ts`，
键前缀 `browser.`：

```text
browser.title / browser.subtitle / browser.backToApps
browser.rail.all / browser.rail.favorite / browser.rail.recent / browser.rail.heading / browser.rail.note / browser.rail.aria
browser.searchPlaceholder / browser.searchAria / browser.clearSearch / browser.add / browser.count / browser.gridAria
browser.empty.* / browser.emptyFiltered.title / browser.emptyQuery / browser.emptyFavorite / browser.emptyRecent
browser.loading / browser.loadFailed / browser.retry / browser.clearFilter / browser.recentNote
browser.card.openAria / browser.card.edit / browser.card.copy / browser.card.refreshIcon
browser.card.favorite / browser.card.unfavorite / browser.card.favoriteAria / browser.card.unfavoriteAria
browser.card.delete / browser.card.more / browser.card.moreAria
browser.card.browser / browser.card.browserUnavailable / browser.card.specifiedBrowser / browser.card.iconUnavailable
browser.dialog.addTitle / browser.dialog.editTitle / browser.dialog.url / browser.dialog.urlHint
browser.dialog.urlReadOnly / browser.dialog.name / browser.dialog.namePlaceholder
browser.dialog.openWith / browser.dialog.followDefault / browser.dialog.noBrowser
browser.dialog.save / browser.dialog.saving / browser.dialog.cancel
browser.error.urlEmpty / browser.error.urlScheme / browser.error.urlCredentials / browser.error.urlHost
browser.error.nameRequired / browser.error.saveFailed
browser.toast.openFailed / browser.toast.saved / browser.toast.deleted / browser.toast.deleteFailed
browser.toast.copied / browser.toast.copyFailed / browser.toast.favorited / browser.toast.unfavorited
browser.toast.favoriteFailed / browser.toast.refreshingIcon / browser.toast.iconRefreshed
browser.toast.iconRefreshFailed
browser.confirmDelete.title / browser.confirmDelete.body
```

- 中英文必须同时补齐；
- 参数统一 `{name}` 插值；
- 不在文案中拼接用户 URL 的查询串。

## 9. 可访问性

- 左栏是 `nav` + `aria-label`，当前项 `aria-current="page"`；
- 卡片是 `button`（整卡）或 `article` + 内部按钮，键盘 Tab 顺序：卡片 → 收藏 → 更多；
- 删除确认与编辑器使用 `Dialog` 焦点陷阱与 Esc 关闭；
- 图标失败不影响读屏：卡片可访问名由名称 + 域名组成。
