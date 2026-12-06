# Task Dock｜三大页面 UI 精修第二轮 · 修复与验收报告

- 日期：2026-12-05
- 范围：收集与暂存、应用中心、浏览器页面（展示层精修）
- 结论：清单内功能项均已落地并通过指定单测；类型检查与完整构建被**其他模块的 3 条 TS 错误**阻塞，未记为通过。实际截图 40 张，全部来自本项目 `make-preview` + `serve-preview` 的真实页面渲染，不是设计稿。
- 状态：源代码已提交 `12d4f86`（14 个文件）与 `0103663`（浏览器 3 个文件）；分区标题计数与新增交互测试因与其他 Agent 的在途改动交织未纳入，详见 §10。证据随后续文档提交。

## 1. 工程保护

开工与收尾均执行 `git status --short` / `git diff --stat`。工作区仍有大量其他任务改动，且其他 Agent 在本轮期间持续写入（最后一次复查为 126 个已跟踪修改、111 个未跟踪项；总 diff 126 files / +7706 −1821）。本轮：

- 未执行 `reset`、`restore`、`clean`、`stash`、`add .`、`commit -a`，未切换分支；本轮只按精确路径暂存并提交 `12d4f86`，未提交其他 Agent 的改动。
- 未重写 `ShelfWorkspace.tsx`，未改分区分页/筛选/投放路由/Store；只动展示层 JSX。
- 未修改后端、`NavTarget` 数据契约、`useShelfStore`、全局 `styles.css`、其他 Agent 的模块。
- 未清理他人未提交改动；`ShelfWorkspace.tsx`、`ShelfWorkspace.interaction.test.tsx`、`shelf-ui.css` 等共享文件中的并发 WIP 原样保留。

## 2. 本轮修改文件与原因

| 文件 | 修改原因 |
| --- | --- |
| `src/components/collection/CollectionRail.tsx` | 拆分「存储目录占用 / 托管配额」两套口径；托管进度条分子改为 `managed_bytes`；统计缺失时用已加载条目估算并明确标注；分组计数改为「N 个文件 / N 个文件夹」两行。 |
| `src/components/collection/collection-page.css` | 新增两个空间信息块、估算徽标、配额进度条与告警色；左栏分组计数改为纵向右对齐。 |
| `src/locales/zh-CN/workbench.ts`、`src/locales/en-US/workbench.ts` | 各新增 11 个空间/配额文案 key（目录说明、估算、配额、未知、未设置、百分比）。 |
| `src/components/shelf/ShelfItemCard.tsx` | 预览区增加 `shelf-thumb--folder / --image / --file` 形态类；普通文件图标放大、补扩展名角标；文件夹、Pointer 事件与拖拽属性未动。 |
| `src/components/shelf/shelf-ui.css` | 图片网格 4:3 + `object-fit: cover` + hover `scale(1.03)`（reduced-motion 关闭）；普通文件 58px 紧凑预览，底色走 `file-tone-*`；标题最多两行、元信息单行截断；分区 Empty/Loading/Error 三态样式。该文件同时包含其他 Agent 的筛选条/拖入提示改动。 |
| `src/components/shelf/ShelfWorkspace.tsx` | 分区标题计数带「N 个文件」单位；分区内容层补 Empty / Loading / Error 三态。`data-shelf-group-id`、折叠、分页、投放快照、外部拖入路由、Alt 归组均未改。该文件同时包含其他 Agent 的分页/筛选 WIP。 |
| `src/components/shelf/ShelfItemCard.test.tsx` | 补图片/普通文件形态类、图标尺寸、扩展名角标断言。 |
| `src/components/shelf/ShelfWorkspace.interaction.test.tsx` | 末尾新增 3 个用例：空态结构且投放命中节点仍在、错误保留真实信息、加载中不与空分区混淆。该文件同时包含其他 Agent 的用例。 |
| `src/components/apps/AppsPanel.tsx` | 磁贴 `AppIcon` 统一 32；状态点与文字拆层，文字独立省略；附加资源区加标题计数，图标 15。 |
| `src/components/apps/apps-page.css` | 状态三态 inline-flex 对齐、状态文字省略；磁贴 padding 改为 `var(--space-3) var(--space-2)`，去掉操作区预留宽度；删除按钮右下、操作区右上；焦点环；附加资源改为紧凑列表（20px 类型方块、pill 标签、容器/分隔线）；左栏标签 caption 700。 |
| `src/components/apps/appsLayout.contract.test.ts` | 滚动终点断言接受 `padding-bottom / padding-block / padding-block-end` 语义等价；未删除其他布局保护测试。 |
| `src/components/apps/browser/BrowserWorkspace.tsx` | 卡片名称加 `data-tip`，长名称截断后可查看全名；其余行为未动。 |
| `src/components/apps/browser/browser-page.css` | 网格改 `repeat(auto-fit, minmax(min(220px,100%),1fr))` + `justify-items:center` + `align-content:start`；卡片 100%/上限 360/`min-width:0`；工具栏换行、搜索占余宽、数量靠右；域名/浏览器降级字号；收藏淡底、整卡焦点环；删除 720px 强制单列规则。 |
| `src/components/apps/browser/BrowserWorkspace.test.tsx` | 新增 `browser-page.css?raw` 契约：auto-fit、220/100%、无 auto-fill、居中、无空轨道、卡片上限、无横向溢出、无第二份视口单列。 |
| `src/components/collection/CollectionRail.test.tsx`（新增） | 空间口径三例：disk/managed/quota 不混用、统计缺失估算且无伪造百分比、quota=0 未设置且无进度条。 |
| `scripts/make-preview.mjs` | 仅追加走查夹具：`?urls=many`、`?shelfSpace=demo`、`?shelfNoGroups=1`、分组文件/文件夹计数、`browser_target_id`、`kind:"files"` 按后端聚合语义过滤；默认输出不变。 |
| `scripts/ui-refine-round2-shots.mjs`（新增） | 40 张真实渲染截图脚本，支持 `PREVIEW_URL/SHOT_WIDTHS/SHOT_THEMES/SHOTS_OUT`。 |
| `docs/acceptance/ui-refine-round2-2026-12-05/` | 本报告、`test-log.txt`、40 张截图证据。 |

## 3. 空间统计与配额口径

后端 `ShelfStats` 未改，语义按现状拆分：

| 字段 | 含义 | UI 位置 |
| --- | --- | --- |
| `disk_bytes` | 暂存架存储目录实际占用（缩略图、存储文件、可能残留） | 「存储目录占用」 |
| `managed_bytes` | 托管副本已用配额 | 「托管配额」分子 |
| `quota_mb` | 托管配额上限（MB） | 「托管配额」分母 |

```text
quotaBytes   = quota_mb > 0 ? quota_mb * 1024 * 1024 : 0
quotaPercent = quotaBytes > 0 ? min(100, managed_bytes / quotaBytes * 100) : 0
```

- 进度条只以 `managed_bytes` 为分子，`disk_bytes` 不再参与；`aria-valuenow` 四舍五入（768/2048 → 38）。
- 负数、NaN、Infinity 一律按 0；`quota_mb <= 0` 视为未设置，不画进度条；≥85% 切换 `--status-warning` 告警色。
- `formatQuotaMb` 固定 MB 单位，`2048 MB` 不换算成 `2.00 GB`；`formatManagedBytes` ≥1 MB 用 MB，否则复用通用字节格式。
- `stats` 不存在：目录占用用已加载条目 `byte_size` 求和，显示「估算」徽标和“已知大小估算，不是真实磁盘占用”；配额显示「配额未知」，**不渲染任何百分比**。
- 测试覆盖：`CollectionRail.test.tsx` 断言 1.28 GB / 768 MB / 2048 MB / 37.5% / aria 38；统计缺失显示「估算」「配额未知」，无 progressbar、无“0%”；`quota_mb=0` 显示「未设置配额」，无进度条。

## 4. 三个页面的改造

### 4.1 收集与暂存

- 图片：真实缩略图 4:3、`object-fit: cover`、主体占卡片主要区域，hover 轻微放大，无厚遮罩。
- 普通文件：独立 `shelf-thumb--file`，58px 定高紧凑预览，图标 28（列表 24），底色取 `file-tone-*`，右下角扩展名角标（列表隐藏）；标题最多两行、元信息单行省略。
- 文件夹：固定大卡、36/82 图标、名称与项目数、原有拖入落点全部保留；`data-shelf-id / data-shelf-folder / data-kind` 与 Pointer 事件未改。
- 分区空态：小图标 + 「这个分区还没有内容」+「拖入文件或按住 Alt 拖动卡片，即可归入此分区」；Loading 用 `role=status` + Loader2 +「正在读取此分区…」；Error 用 `role=alert` + AlertTriangle + 真实 `group.error`；低饱和底 + 虚线边框保留。分区投放命中节点仍为 `data-shelf-group-id` 的 section。

### 4.2 应用中心

- 磁贴：32px 图标统一，名称 13px/600 完整展示；状态点与文字同层对齐，长状态只截断文字；操作区移到右上（收藏/关闭/更多），删除按钮单独右下，不与更多重叠；卡片有焦点环。
- 附加资源：网址/文件夹保留单行列表，与主磁贴区分层级；20px 类型图标块 + 名称 + pill 类型 + 操作；容器边框与分隔线、hover 底；标题带数量。
- 启动、运行状态、最近使用、收藏、分类/搜索/排序、关闭、删除确认、详情检查器、拖拽排序均未改。

### 4.3 浏览器

- 网格换成 `auto-fit + minmax(min(220px,100%),1fr)`，单卡上限 360 居中；无空轨道，窄内容区不横向溢出；删除了 `@media (max-width:720px)` 强制单列。
- 卡片顺序：网站图标 → 名称 → 域名 → 指定浏览器 → 操作；域名 10.5px 辅助层级；名称省略时 `data-tip` 看全名；收藏点亮加淡底；hover 只变边框/底色，键盘焦点整卡焦点环。
- 工具栏：`flex-wrap`、搜索 `flex:1 1 240px`、数量 `margin-inline-start:auto`，窄区可换行但不隐藏搜索与关键操作。
- `navNavigate / navUpdateTarget / navDeleteTarget`、URL 合法性、浏览器可用性、favicon 刷新、添加/编辑/删除确认均未改，未绕过统一导航服务。

## 5. 测试与构建结果

以下均来自 2026-12-05 17:37–17:39 对最终版代码的重新执行，完整输出见 [`test-log.txt`](./test-log.txt)。

| 命令 | 结果 |
| --- | --- |
| `npm run test -- src/components/apps/appsLayout.contract.test.ts` | ✅ 7/7，exit 0 |
| `npm run test -- src/components/apps/AppsPanel.test.tsx` | ✅ 40/40，exit 0 |
| `npm run test -- src/components/apps/browser/BrowserWorkspace.test.tsx` | ✅ 10/10，exit 0（有既有 `<p>` 嵌套告警，无失败） |
| `npm run test -- src/components/shelf/ShelfItemCard.test.tsx` | ✅ 6/6，exit 0 |
| `npm run test -- src/components/shelf/ShelfWorkspace.interaction.test.tsx` | ✅ 24/24，exit 0 |
| `npm run test -- src/components/shelf/ShelfWorkspace.drop.test.tsx` | ✅ 55/55，exit 0 |
| `npm run test -- src/components/collection/CollectionPanel.test.tsx` | ✅ 5/5，exit 0 |
| `npm run test -- src/components/collection/CollectionRail.test.tsx`（补充） | ✅ 5/5，exit 0 |
| `npm run typecheck` | ❌ exit 2，3 条错误均在本轮文件之外 |
| `npm run styles:guard` | ✅ exit 0（执行时本轮尚未 stage；随后提交时用 `--files` 定向审计） |
| `npm run build` | ❌ exit 2（被 `tsc` 同 3 条错误阻塞，`vite build` 未执行） |
| `npx vite build`（用于生成截图） | ✅ exit 0，2826 modules，dist 已生成 |

类型检查错误（**未修，避免越界改其他 Agent 文件**）：

- `src/workbench/creative/development/GitRiskPanel.tsx(566,17)`：`"branch"` 与 `"commits"` 无重叠比较。
- `src/workbench/creative/development/GitRiskPanel.tsx(755,40)`：`ShieldCheck` 未导入。
- `src/workbench/ProjectManagementPanel.test.tsx(13,1)`：`openExternalUrl` 未使用。

样式守卫补充：`styles:guard --files` 对 `collection-page.css`、`apps-page.css`、`browser-page.css` 均通过；`shelf-ui.css` 报 4 处既有间距字面值与 1 处 `z-index: 24`（L115/116/131/148/1692，属其他 Agent 的筛选条/拖入提示块，不在本轮新增块内），未改他人样式。

## 6. 真实 UI 截图证据

- 生成链路：`npx vite build` → `node scripts/make-preview.mjs` → `node scripts/serve-preview.mjs`（`http://localhost:4173/workbench-preview.html`）→ `node scripts/ui-refine-round2-shots.mjs`。
- 规模：5 场景 × 4 宽度（960/1200/1440/1920）× Light/Dark = **40 张 PNG**，全部重新生成于最终版代码。
- 高度：960/1200/1440 为 900，1920 为 1080；`deviceScaleFactor=1`。
- 截图位于 `screenshots/`。代表性文件为 [1440 px 浅色暂存架截图](./screenshots/01-shelf-grid-1440-light.png)。

| 场景 | 覆盖 | 代表性文件 |
| --- | --- | --- |
| 收集与暂存文件网格 | 图片 4:3、普通文件紧凑预览、文件夹大卡、左栏空间两块 | `01-shelf-grid-{960,1200,1440,1920}-{light,dark}.png` |
| 分区空状态 | 「截图」0 文件分区，图标+标题+说明+虚线框 | `02-shelf-group-empty-*.png` |
| 应用中心 | 32px 磁贴、完整名称、状态、附加资源列表 | `03-apps-panel-*.png` |
| 浏览器单卡 | 单卡居中、≤360、域名/浏览器层级 | `04-browser-single-*.png` |
| 浏览器多卡 | 6 个网址，自然换行/列数 | `05-browser-many-*.png` |

数据夹具：`?shelfSpace=demo`（目录 1.28 GB / 托管 768 MB / 配额 2048 MB）、`?shelfNoGroups=1`（全部条目网格）、`?urls=many`（6 个网址）。页面为项目预览 harness 渲染真实组件与 CSS，不是设计稿；**不是 Tauri 原生窗口**，原生窗口/系统级拖出未以截图覆盖，由 `ShelfWorkspace.drop.test.tsx` 55 例覆盖行为。

关键观察：

- 960 暂存 3 列、1440 4 列、1920 7 列；图片缩略图铺满、普通文件明显更矮且带 MD/扩展名角标；文件夹仍为大卡。
- 左栏显示「1.28 GB」与「768 MB / 2048 MB」，进度条约 37.5%；默认夹具显示「42.1 KB」与「24.1 KB / 2048 MB」，进度条接近 0，不伪造占用。
- 分区空态在浅/深色下均为低饱和虚线框，标题与操作说明可读。
- 应用中心 1200/1920 下「Visual Studio Code」不再被截断，状态点与文字基线一致，附加资源为紧凑列表。
- 浏览器 960 两列、1440 两列、1920 五列；单卡在各宽度居中且不超过 360。

### 1200 宽浏览器单列说明

1200 宽时右侧「上下文」面板出现，浏览器内容区约 438px；按 220px 最小列宽 + 间距，只能容 1 列，因此卡片以 360 上限居中。960 宽时上下文面板收起，内容区更宽，可见两列（见 `05-browser-many-960-light.png`）。这是遵守给定 `min(220px,100%)` 公式的结果，不是强制单列回归；若验收要求在 1200 也两列，需要放宽最小列宽或收起上下文面板，属产品取舍，本轮未擅自改。

## 7. 未解决问题与剩余风险

1. **后端 `dir_size()` 读取失败返回 0**：本轮按要求未改后端。失败与“目录真的为空”在 UI 上不可区分，可能显示 `0 B` 而不报错；建议后续给 `ShelfStats` 增加错误/可用状态。
2. **`npm run typecheck` / `npm run build` 不绿**：3 条错误在 `GitRiskPanel.tsx` 与 `ProjectManagementPanel.test.tsx`，属其他 Agent 未完成改动；`npx vite build` 单独成功。不能记为构建通过。
3. **`npm run styles:guard` 只审暂存区**：执行测试时本轮尚未 stage，所以默认命令显示“没有待检查的样式改动”。定向审计已做，`shelf-ui.css` 的 5 处字面值属其他 Agent 既有块；本轮新增块未触发。
4. **共享文件并发风险**：`ShelfWorkspace.tsx`、`ShelfWorkspace.interaction.test.tsx`、`shelf-ui.css` 含他人在途改动；收尾复查时其他 Agent 仍在写 `styles-tokens.css`、`styles-components.css`、`workbench.css` 等。本轮测试与截图只代表 17:36–17:39 的构建快照，合并后需重新构建/复跑，不能把本报告结果当成合并后结果。未擅自修其业务逻辑。
5. **超宽屏应用磁贴留白**：1920 且只有 3 个应用时，`auto-fit` 折叠空轨道，卡片 250 上限居中，横向间距较大（现有自适应网格契约），本轮未改。
6. **截图边界**：预览 harness + 夹具数据，不是真实用户数据，也不是 Tauri 原生壳；原生窗口、系统文件拖出、真实浏览器启动未以截图覆盖。
7. **提交范围有限**：源代码提交 `12d4f86` 只含可分离的本轮改动；浏览器、分区标题计数与 3 个分区态交互测试仍交织在其他 Agent 的 WIP，未提交。详见 §10。

## 8. 对其他 Agent 修改的影响

- 只改展示层 JSX/CSS 与测试；未触碰 `useShelfStore`、分页、筛选、投放快照、外部拖入路由、Alt 归组、`NavTarget`、后端。
- `ShelfWorkspace.tsx` 的改动集中在分区标题计数与内容层三态；同文件其他 hunk 为他人分页/筛选 WIP，未覆盖。
- `ShelfWorkspace.interaction.test.tsx` 仅在文件末尾追加 3 例；他人用例保留。
- `shelf-ui.css` 新增块位于文件后部/卡片与空态区域；他人的筛选条/拖入提示块未动。
- `make-preview.mjs` 全部为 query 参数驱动的 additive 夹具，默认输出保持原样。
- 未执行任何清理、还原或终止他人进程（仅停止本轮自建的 5299 dev server，已确认命令行归属）。

## 9. 复现

```powershell
npx vite build
node scripts/make-preview.mjs
node scripts/serve-preview.mjs   # 默认 4173
node scripts/ui-refine-round2-shots.mjs
```

测试逐条命令见 `test-log.txt`；截图与报告均在 `docs/acceptance/ui-refine-round2-2026-12-05/`。提交范围与遗留见 §10。

## 10. 提交范围与遗留

源代码提交：`12d4f86 fix(ui): 精修暂存空间口径、卡片与分区空态，完善应用中心`（14 files，+876/−72）；`0103663 fix(browser): 网址网格按内容宽度自适应，卡片与工具栏精修`（3 files，+78/−13）。

已纳入：

- `CollectionRail.tsx` / `collection-page.css` / 中英文案 / `CollectionRail.test.tsx`：空间两套口径与配额进度条。
- `ShelfItemCard.tsx` / `ShelfItemCard.test.tsx` / `shelf-ui.css`（仅卡片预览、元信息、空态块）：图片与普通文件视觉区分。
- `ShelfWorkspace.tsx`（仅 `AlertTriangle` 导入与分区 Empty/Loading/Error JSX）与 `shelf-ui.css` 空态样式：分区三态展示。
- `AppsPanel.tsx` / `apps-page.css` / `appsLayout.contract.test.ts`：应用磁贴与附加资源、padding-block 契约。
- `make-preview.mjs` / `ui-refine-round2-shots.mjs`：走查夹具与截图脚本。
- `0103663`：`BrowserWorkspace.tsx`（名称 `data-tip`）、`browser-page.css`（auto-fit 网格、360 上限、工具栏、域名层级、收藏态、焦点环、移除 720 单列）、`BrowserWorkspace.test.tsx`（网格 CSS 契约）。

未纳入（仍在工作树，属于其他 Agent 的在途改动或依赖其改动，不能整文件提交）：

- `ShelfWorkspace.tsx` 的分区标题「N 个文件 / N 个文件夹（固定区）」：依赖其他 Agent 新增的 `group.folderCount` 与 `contentId` 包装层；本次只提交了不依赖这些字段的三态内容层。
- `ShelfWorkspace.interaction.test.tsx` 末尾 3 个空态用例：依赖其他 Agent 新增的 `groupRow` / `renderBoard` 测试辅助函数，单独摘出不具备可编译前提，故未提交。
- `shelf-ui.css` 中的筛选条、外部拖入提示、折叠按钮等块：属其他 Agent 的 WIP，未纳入。
- 浏览器工作树中另一 Agent 后来新增的「计数移入 `SearchField` trailing、`flex: 1 1 auto`、卡片 padding 12px」工具栏方案：与 `0103663` 的工具栏实现重叠，保留给对方自行提交；本提交采用本轮走查版本。

验证边界：`test-log.txt` 与 40 张截图来自 17:36–17:39 的完整工作树快照；此时浏览器仍是本轮 10 个用例的版本，与 `0103663` 一致，其他 Agent 的工具栏新方案在快照之后才出现。`12d4f86` 的共享文件版本是测试版本的子集（分区三态逻辑相同，仅少了未提交的标题计数/内容包装），已通过 esbuild 语法解析与 CSS 花括号平衡检查；未创建 worktree、未 stash 做 clean-tree 复测。

后续：待分区标题计数等共享 WIP 的负责人提交后，按各自提交顺序复核剩余 diff，再补充提交；不要清理当前工作树。本轮到此为止，等待主 Agent 独立验收。
