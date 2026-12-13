# 浏览器应用 UI 规范

> 最后更新：2026-12-06（V2，应用与网址合页）
> 依赖：`src/components/ui/*`、`WorkspaceSplit`、`WorkbenchPageHeader`、
> `src/styles-flat.css` 语义 Token、`src/locales/{zh-CN,en-US}/apps.ts`

## 0. 废止的旧规范

**原「卡片只显示 host（域名）」的要求自本版起废止。**
原因：同域名不同页面无法区分；用户需要看到路径与非默认端口。现行规范见 §3。

## 1. 页面结构

```text
AppsLauncherLayout
WorkbenchPageHeader  应用与网址 / 应用与网址数量
                      [管理应用] [新建分区（网址范围）] [添加应用] [添加网址]
WorkspaceSplit id="apps"
├─ 左栏
│  常用：全部 / 收藏 / 最近                （跨应用、网址、文件快捷方式）
│  应用：全部应用 / 运行中 / 真实应用分类
│  网址：全部网址 / 分区管理入口
│    开发工具 · 3 / AI 工具 · 4 / 学习资料 · 0 / 未分组 · 2
└─ 主内容
   共用搜索 + 刷新                         （只保留一个搜索框）
   应用内容（常用或应用范围）：应用网格 + 文件快捷方式
   网址内容（常用或网址范围，由 BrowserWorkspace 渲染）：
     当前网址范围/分区名称 + 数量；分区操作 [打开全部] [添加网址]
     网址工具栏：[从剪贴板添加] [选择]
     批量栏 / 打开进度 / 失败重试条（按需）
     全部网址：分区看板（GroupSection × N，未分组最后）
     收藏/最近/单分区网址：扁平自适应网格
```

- 单页共用 `apps` 路由，不新增顶层 Tab 或独立窗口；左栏切换内容范围，
  不再提供独立浏览器整页及「返回应用库」往返；
- 页头、左栏、搜索与滚动容器只由 `AppsLauncherLayout` 提供；受控
  `BrowserWorkspace` 保留网址分区、拖拽、选择与弹层，不再嵌套页面外壳；
- 左栏宽度沿用 `WorkspaceSplit` 既有设置；窄窗口使用其既有折叠模式；
- 应用分类行与分类内容标题使用同一图标，未知分类使用标签图标。网址总览、收藏、最近的内容标题分别使用地球、星标和时钟；
- 分区名称全部由用户决定；新用户空态提供「添加网址 / 新建分区」两个入口，
  不自动灌入示例分区或示例网址。

## 2. 左栏

### 2.1 常用与类型范围

| 项 | 语义 | 计数 |
|---|---|---|
| 常用：全部 | 所有未隐藏应用、网址与文件/目录快捷方式 | 跨类型总数 |
| 常用：收藏 | 上述目标中 `favorite = true` | 跨类型收藏数 |
| 常用：最近 | 上述目标中 `last_used_at != null` | 跨类型有记录数 |
| 应用：全部/分类 | 应用内容范围；分类来自真实 `category` | 真实应用数/分类数 |
| 应用：运行中 | 后端真实应用窗口/进程快照 | 真实运行应用数 |
| 网址：全部网址 | 所有未隐藏 url 目标 | 全量网址数 |

- 选中态 `.is-active` + `aria-pressed`；计数来自真实字段；
- 搜索不改变左栏全量计数；主区显示实际命中数；
- 共用搜索按当前范围过滤：常用同时作用于应用与网址，应用分类/运行中只作用于应用侧，
  单分区只作用于该分区网址；文件快捷方式保留在应用内容区；
- 最近打开中，网址内容按真实时间倒序；合页按应用与网址内容分区展示。

### 2.2 自定义分区

- 分区标题行：`分区` + 管理按钮（齿轮）；
- 每行显示彩色线条图标、名称和右对齐的计数。
- 左栏、看板、分区详情和空态沿用同一分区的图标与前景色。默认色（`neutral`）使用主题紫色 `--icon-violet`，用户选择的颜色随主题适配。新分区默认为地球，未分组使用收件箱。
- 名称单行长省略，`data-tip` 提供完整名称；行高一致；
- 列表独立滚动（`max-height: 40vh`），不把整页撑高；
- 选中态使用主题 `--accent-soft`，不使用大面积高饱和紫色填充；
- 拖拽经过时只高亮当前行，显示 `is-drop-target` 边框；
- 未分组行：有分区或未分组有网址时显示；始终可作为拖拽目标；
- 列表下方始终保留「新建分区」按钮，与侧栏导航行两端对齐，图标与文字居中。打开后焦点落在新分区名称输入框，可连续创建；
- 管理器的名称输入框位于左侧列表顶部，框内的加号或回车创建分区。没有分区时，右侧直接显示图标和颜色选项，可在创建第一个分区前选好外观。
- 编辑已有分区时，右侧所选图标和颜色即时显示在左侧对应行；保存外观后看板与分区详情同步。取消、切换分区或关闭弹窗会丢弃未保存的草稿。创建成功而外观保存失败时，可在同一分区重试。
- 分区读取失败：显示紧凑重试入口，不阻塞网址列表。

## 3. 完整网址与卡片

### 3.1 展示模型

```ts
interface WebsiteUrlPresentation {
  fullUrl: string;      // 原始地址，复制/编辑/打开只用它
  host: string;         // 含非默认端口，保留子域名
  path: string;         // 保留百分号编码
  displayUrl: string;   // https 省略协议；首页省略末尾 `/`
  hasQuery: boolean;    // 仅标志，不把查询值常驻卡片
  hasFragment: boolean;
}
```

展示规则：

| 输入 | 常态展示 |
|---|---|
| `https://github.com/` | `github.com` |
| `https://github.com/owner/task-dock` | `github.com/owner/task-dock` |
| `https://example.com:8443/docs` | `example.com:8443/docs` |
| `http://example.com/docs` | `http://example.com/docs`（非 https 保留协议） |
| `https://example.com/docs?token=...` | `example.com/docs` + `?` 徽标 |
| `https://例子.测试/路径` | 保留 Unicode 主机 |

- 查询参数/片段**不能从底层数据删除**；默认卡片不显示具体值；
- 悬停 `data-tip` 为完整原始地址；「查看完整网址」菜单复制完整地址；
- 超长 URL 单行尾部省略，不挤压右侧操作区。

### 3.2 卡片

```text
┌──────────────────────────────────────────────┐
│ ⠿ [Favicon 28]  Task_Dock          ★   ⋯    │
│                 github.com/owner/task-dock    │
│                 分区：开发工具（扁平视图时）    │
└──────────────────────────────────────────────┘
```

- Favicon 28×28（CSS `--radius-sm`），宽度固定；加载不引发布局跳动；
- 名称：次级标题字号、单行省略；
- URL：`displayUrl`，次要文本色但保持可读；与名称左对齐；
- 拖拽手柄在卡片左侧，独立于打开按钮；默认半透明，悬停加深；
- 收藏星标与更多按钮固定在独立操作区，不随 URL 长度移动；
- 卡片使用现有圆角/边框/背景 Token；支持浅色与深色；
- 整卡打开区域仍是按钮；多选模式点击只选择，不打开。

### 3.3 网格

- 扁平视图：`repeat(auto-fit, minmax(min(220px, 100%), 1fr))`，卡片吃满轨道；
- 分区内：`repeat(auto-fit, minmax(min(260px, 100%), 1fr))`，
  分区缩进后优先保证 URL 可读，不追求更多列；
- 不按窗口宽度写死列数；不在外层已有响应式布局上叠加冲突断点；
- 一个网址占一行；两个网址在可容纳两列时并排，空间不足时换行；多条网址沿用同一内容滚动区。

### 3.4 卡片菜单

顺序与分组：

1. 编辑；
2. 查看完整网址（复制原始地址）；
3. 复制完整网址；
4. 刷新图标；
5. 使用其他已登记浏览器打开（最多 5 项，真实 `category=browser`）；
6. ---
7. 移动到分区（当前分区项禁用；含未分组）；
8. 收藏 / 取消收藏；
9. ---
10. 删除（危险，二次确认）。

- 复制永远 `copyText(item.url)`，禁止复制格式化/脱敏/省略后的字符串；
- 删除确认展示名称 + 完整 URL；删除中禁用按钮。

## 4. 分区看板

- 常用「全部」中的网址内容与「全部网址」范围按 `browser_groups.sort_order` 渲染，未分组固定最后；
- 所有真实分区都显示，**包括空分区**；
- 每个分区标题：

```text
[▾] [彩色图标] 分区名称   3 个网址        [+] [▶] [⋯]
```

- 标题主体（折叠按钮）与右侧操作区并列，**禁止按钮嵌套**；
- 折叠：只保留紧凑标题行，`hidden` 隐藏内容区；不保留异常空白；
- 折叠时仍是有效拖拽落点；标题显示图标、名称、计数；
- 空分区：虚线轻提示「这个分区还没有网址」+ 添加入口；
- 分区内容不为每张卡片再套一层重复卡片背景/边框；
- 搜索命中 0 的分区仍保留标题。有内容的分区显示「此分区没有匹配的网址」，真正的空分区保留添加入口；
- 分区菜单：添加到此分区、打开全部、管理分区、删除分区（危险）；
- 删除分区确认必须明确：「该分区中的 N 个网址将移动到未分组，不会删除网址」。

## 5. 分区单独视图

- 全部网址、收藏和最近的标题直接显示线性图标；进入具体分区后，标题使用该分区的图标和颜色，并显示名称、数量、打开全部与添加网址入口；
- 返回全量网址使用共用左栏「全部网址」，不替换页头或左栏；
- 仅显示该分区网址；支持该分区内搜索；
- 添加网址默认归入当前分区；
- 点击左栏分区切换；删除当前分区后回退全部；
- 未分组视图同上，标题为「未分组」。

## 6. 收藏与最近打开

- 收藏与最近由共用左栏的常用视图进入，同时展示应用和网址内容；
- 收藏是独立筛选维度，不是分区；切换收藏不改变分区归属；
- 最近打开按真实 `last_used_at` 倒序，扁平列表，不按分区拆散；
- 卡片可显示所属分区作为辅助信息；
- 空态分别使用专属文案，不显示通用错误。

## 7. 状态矩阵

| 状态 | 表现 |
|---|---|
| 正常 | 看板/网格 + 计数 + 可操作卡片 |
| 无网址且无分区 | EmptyState：添加网址 + 新建分区 |
| 加载中 | 加载文案，不显示空态 |
| targets 加载失败 | 错误块 + 重试；保留上次成功数据 |
| groups 加载失败 | 左栏紧凑重试，不阻塞网址 |
| 搜索无结果 | 关键词 + 清空搜索 |
| 收藏为空 / 最近为空 | 专属空态 |
| 单分区为空 | 分区内轻量空态 + 添加 |
| 已建分区、全库无网址 | 看板保留每个分区与添加入口，收藏和最近提示只出现在相应视图 |
| 图标加载中 | 固定尺寸的无底色地球轮廓 |
| 图标失败 | 首字符备用图标 + 稳定 token 色；Tooltip 说明原因 |
| 浏览器不可用 | 二级提示「指定浏览器不可用，将回退默认」；仍可打开 |
| 删除确认 | ConfirmDialog：名称/数量 + URL（单条）；删除中禁用 |
| 保存中 | 按钮 loading 文案，禁止重复提交 |
| 保存失败 | 弹层保留输入 + 就近错误 |
| 写入成功但刷新失败 | 提示刷新失败，不重放写操作 |
| 打开进度 | `正在打开 done/total…` + 取消剩余 |
| 打开失败 | 失败数量条 + 重试失败项 |
| 批量选择 | 批量栏：已选 N / 移动分区 / 收藏 / 复制 / 删除 / 取消 |
| 窄内容区 | 工具栏换行，卡片单列，页头动作不截断 |

## 8. 添加 / 编辑弹层

字段：

1. **URL**（必填，新增与编辑都可改）：
   - `http/https`，无账号密码，自动补 `https://`（`www.` 或无协议域名）；
   - 编辑时提示「修改网址会保留收藏、分区、历史记录与任务关联」；
   - 冲突由后端拒绝，不先删后建。
2. **网站名称**（必填）：
   - 首页默认取域名主干（去 `www.` 与后缀）；
   - 深层路径建议末段（如 `github.com/owner/task-dock` → `task-dock`）；
   - 用户手动输入后，不因地址变化静默覆盖；≤120 字符。
3. **所属分区**：未分组 + 真实分区；新增默认当前分区；编辑默认原分区。
4. **打开方式**：跟随默认 / 已发现浏览器；无浏览器时提示。

校验反馈：URL 非法字段红字不提交；名称空字段错误；保存失败保留输入；成功关闭并刷新 + Toast。

## 9. 批量选择与拖拽

- 进入多选：Ctrl/Cmd 点击、Shift 范围、Ctrl+A 当前可见结果、Esc 退出；
- 多选模式下点击只选择，不打开网址；
- Shift 范围以最近一次选择为锚点，按当前可见顺序；
- 搜索/视图切换后清理选择，禁止对不可见旧选择执行批量操作；
- 批量移动调用与拖拽相同的归组服务；
- 拖拽：卡片手柄开始；仅实际命中高亮；同分区卡片落点显示 2px 插入线；
- 无效目标不高亮；松手重新命中；Esc/失焦/dragEnd 取消；drop 时才写库。

## 10. 视觉 Token

| 用途 | Token |
|---|---|
| 页面与侧栏 | 共用 `--color-bg-surface`，侧栏和页头图标不另加底色 |
| 卡片背景/边框 | 常态透明，边框使用 `--border-subtle`。应用图标采用 `AppIcon` 的 `plain` 展示，浅色原图保留轮廓，备用字母使用主题前景色 |
| 悬停 | `--surface-hover` |
| 分区选中/落点 | `--accent-soft` / `--accent` |
| 主/次/三级文字 | `--text-primary` / `--text-secondary` / `--text-tertiary` |
| 圆角 | `--radius-lg` 卡片、`--radius-md` 控件、`--radius-sm` 图标 |
| 间距 | `--space-*` / `--layout-gap` / `--card-pad-*` |
| 语义色 | `--color-success(-bg)` / `--color-warning(-bg)` / `--color-error(-bg)` / `--color-info(-bg)` |

禁止：硬编码 HEX/RGB、第二套组件库、Emoji 充当图标、大面积紫色填充。

## 11. 国际化

网址业务新增文案统一放 `src/locales/zh-CN/apps.ts` 与 `en-US/apps.ts`，前缀 `browser.`。
共用页头、导航与搜索文案沿用 `apps.*`（合页文案为 `apps.workspace.*`）；网址业务文案仍使用 `browser.*`。
V2 新增键组：

```text
browser.rail.groups / browser.rail.manage / browser.rail.ungrouped
browser.createGroup / browser.groupCount / browser.group.viewAria
browser.group.openAll / browser.group.openAllAria / browser.group.addHere
browser.group.manage / browser.group.delete / browser.group.emptyTitle / browser.group.emptyHint
browser.group.dropHint / browser.group.dropHintNone / browser.group.dropHintCard
browser.group.backToAll / browser.group.confirmDelete.* / browser.group.toast.*
browser.card.viewFull / browser.card.move / browser.card.moveTo / browser.card.moveToUngrouped
browser.card.openWith / browser.card.groupBadge / browser.card.hasQuery / browser.copyAll
browser.batch.* / browser.openAll.* / browser.clipboard.*
browser.dialog.group / browser.dialog.urlEditNote / browser.gm.*
```

- 中英同步，参数统一 `{name}` / `{count}`；
- 不在文案里拼接查询串具体值；
- 卡片 Tooltip 的完整 URL 属于用户数据，不做翻译。

## 12. 可访问性

- 左栏 `nav` + `aria-label`；固定视图与分区行都有 `aria-pressed`；
- 分区标题折叠按钮 `aria-expanded` / `aria-controls`，动作区不嵌套在按钮内；
- 卡片打开按钮有「打开 {name}」可访问名；多选状态 `aria-pressed`；
- 拖拽手柄是独立元素，不与打开按钮重叠；
- ConfirmDialog/Editor/Dialog 均有焦点陷阱与 Esc 关闭；
- 图标失败不影响读屏：可访问名由名称 + URL 提供；
- 批量栏是 `role="toolbar"`，打开进度/失败条是 `role="status"` / `role="alert"`。
