# 17 · 全局样式架构（CSS Layer、文件职责与页面样式边界）

> 状态：当前规范（2026-11-28 建立） · 适用：`src/` 全部桌面端页面、六个 Tauri WebView 入口
> 事实基线：源码 `main` @ `f416657`（工作区含其他任务未提交改动，本文只读调查，未修改任何 CSS/源码）。
> 标注约定：**[源码]** 本轮直接读源码确认；**[测试]** 有对应守卫测试；**[待验证]** 未在本轮运行验证。

## 1. 架构总览

Task Dock 的样式是「**单一事实源 + 分层覆盖 + 入口契约**」三层结构：

1. **Token 事实源**：`src/styles-tokens.css` 定义颜色、圆角、层级、间距、字号与组件 Token，旧语义名保留为别名。详见 [18 主题与 Token](18-theme-token-and-webview-contract.md)。
2. **分层骨架**：`styles.css`（base）/ `styles-themes.css`（theme）/ `styles-ui.css`（聚合 `styles-ui/` 功能文件，ui）/ `styles-flat.css`（flat）/ `styles-tokens.css`（tokens）/ `styles-components.css`（components）按固定 layer 顺序级联；页面适配层、拖拽条与 `styles-ui/` 中历史未分层规则保持未分层。
3. **入口契约**：六个 WebView 各自静态导入同一组层文件，`styles-entry-contract.test.ts` 锁死「必须加载」与「先后顺序」；`styles-entry-scope.test.ts` + `scripts/entryCssScope.mjs` 锁死裸根选择器不得声明布局属性。

**全局样式不承载业务**：页面结构、页面私有密度与状态映射写在页面自己的 CSS；公共层只提供 Token、控件结构、公共组件默认视觉与全局骨架。[源码]

## 2. CSS Layer 层叠顺序

### 2.1 Layer 声明位置

| 文件 | 声明 | 作用 |
|---|---|---|
| `src/styles.css` L1 | `@layer base, theme, ui, menu;` | **建立全局层序**（CSS 只认第一次声明），随后 `@layer base {` 写主体 |
| `src/styles-themes.css` L1 | `@layer base, theme, ui, menu;` | 重复声明既有层序（不改变顺序），主体在 `@layer theme` |
| `src/styles-ui/primitives.css` L7 | `@layer base, theme, ui, menu;` | 首个导入的功能文件建立/重复层序；`styles-ui.css` 只做 `@import` 聚合 |
| `src/styles-flat.css` L26 | `@layer base, theme, ui, menu, flat;` | **追加** `flat` 层（排在 menu 之后） |
| `src/styles-tokens.css` L25 | `@layer tokens {` | **追加** `tokens` 层（加载晚于 flat，故高于 flat） |
| `src/styles-components.css` L16 | `@layer components {` | **追加** `components` 层（加载晚于 tokens，故高于 tokens） |
| `src/styles-pages.css` | 无 `@layer` | 未分层，**高于所有 layer** |
| `src/styles-resizer.css` | 无 `@layer` | 未分层，高于所有 layer（有意：拖拽视觉必须压过分层样式） |
| `src/styles-resource.css` | `@layer base` / `@layer ui` 两个块 | 资源页差异覆盖，分别落在既有层 |

补充事实 **[源码]**：`styles.css` 并非只写 base —— L2591 有一段顶层 `@layer ui { ... }`（历史卡 hover 修正），L2599 再重开 `@layer base`。也就是说「一个文件只对应一层」不成立，**层由规则块决定，而不是由文件决定**。

### 2.2 层叠优先级

```mermaid
flowchart TD
    subgraph ORDER["同源、正常声明下的层叠优先级：低 → 高"]
        direction TB
        A["@layer base<br/>骨架与旧组件默认值"] --> B["@layer theme<br/>预设 × 明暗 × 材质 Token"]
        B --> C["@layer ui<br/>控件结构与布局原语"]
        C --> D["@layer menu<br/>旧菜单层"]
        D --> E["@layer flat<br/>二维扁平 Token 覆盖"]
        E --> F["@layer tokens<br/>Design System v1.0 唯一事实源"]
        F --> G["@layer components<br/>公共组件默认视觉"]
        G --> H["未分层规则<br/>styles-pages / styles-resizer / 页面 CSS / 动态 chunk"]
    end
```

关键规则 **[源码]**：

- 未分层（unlayered）的正常声明**优先于任何 `@layer` 内的声明**，与特异性无关；层内才继续比较特异性与先后顺序。
- `!important` 的层序是反向的（层越靠前越强），本项目不依赖这条规则；全局文件里 `!important` 仅少量历史兜底（见 §11）。
- 同一层内后声明覆盖前声明；不同文件只要进入同一层，就按加载顺序比较。
- 自定义属性（`--x`）同样参与层叠，所以 `tokens`/`flat` 覆盖 `theme` 的取值是**声明式**的，不依赖页面选择器改写。

### 2.3 为什么新增层要「追加」而不是重排

`base → theme → ui → menu` 是 v0.6「两套预设 × 明暗（四套上下文）」时代就固定的层级契约：`theme` 必须压过 `base` 才能整体换肤，`ui` 必须压过 `theme` 才能让控件结构稳定。v1.0 没有重排，而是在**尾部追加** `flat → tokens → components`：

- `flat` 用 `:root` 变量替换立体材质，不能影响任何选择器权重；
- `tokens` 晚于 `flat`，才能成为新的语义事实源；
- `components` 晚于 `tokens`，才能把 Token 落到 `.btn` / `.field` 等公共组件上，而不必回改旧文件。

## 3. CSS 文件职责与实测体量

体量列为正则统计的规则块数（含 `@media` / `@layer` 内规则），仅用于比较规模，不是 AST 精确计数。**[源码]**

| 文件 | 职责 | 主要规则块 | 体积 | hex 颜色 | `!important` | 定义变量（去重） |
|---|---|---|---|---|---|---|
| `src/styles.css` | 窗口骨架、标题栏、导航轨、旧面板与组件默认值、响应式兜底 | 约 2886 | 474KB | 134 | 7 | 153 |
| `src/styles-themes.css` | 两套视觉预设 × 明暗 × 材质的 Token 赋值 + 预设专属结构 | 约 342 | 167KB | 299 | 1 | 119 |
| `src/styles-flat.css` | v0.8 二维扁平：用语义 Token 抹掉立体材质，几乎只写 `:root` | 约 13 | 24KB | 168 | 1 | 206 |
| `src/styles-tokens.css` | **唯一颜色事实源**：Primitive / Semantic / Component 三层 | 约 9 | 32KB | 221 | 0 | 358 |
| `src/styles-ui/`（入口 `styles-ui.css`） | 控件结构（Select/Combobox/Menu/Popover/Dialog/日期族）、布局原语、`--z-*`、输入 Token | 约 245 | 53.6KB | 5 | 3 | 21 |
| `src/styles-components.css` | 公共组件默认视觉：按钮、输入、徽标、标签、浮层圆角 | 约 40 | 10KB | 0 | 0 | 0 |
| `src/styles-pages.css` | **只做静态层适配**，不得出现动态页面选择器 | 约 8 | 4KB | 0 | 0 | 0 |
| `src/styles-resizer.css` | 全站唯一拖拽条视觉（1px 细线 + 三段品牌色状态） | 约 17 | 6KB | 0 | 2 | 6 |
| `src/styles-resource.css` | 资源管理页专属（图表基元、分析/存储/清理），作用域限 `.resource-page` / `.resource-cleaning` | 约 631 | 92KB | 18 | 0 | 38 |

各文件的分段（源码注释分隔）可作为快速定位：

- `styles.css`：窗口骨架 → 标题栏 → 通用控件 → Agent 状态点 → 极简/紧凑/完整模式 → 任务面板 → 快速添加 → 提醒 → 空状态 → Agent 面板 → 历史 → 设置 → 资源 → 弹窗 → Toast → 提示 → 滚动条 → 响应式 → v0.4 统一导航 → 智能剪贴板抽屉。
- `styles-themes.css`：四套「预设 × 明暗」变量块 + 清透玻璃渲染（`data-glass-render="css"`）覆写。
- `styles-ui/`（入口 `styles-ui.css`）：控件族（`.ui-select-*` / `.ui-combobox-*` / `.ui-menu-*` / `.ui-popover` / `.ui-dialog-*` / `.ui-checkbox` / `.ui-switch` / `.ui-dp-*` / `.ui-dtp-*`）+ 布局原语（`.ui-page-frame` / `.ui-adaptive-grid` / `.ui-toolbar-row` / `.ui-content-pad`）+ `--z-*` + 输入 Token。
- `styles-components.css`：基础排版 → 按钮（`.btn` / `.icon-btn`）→ 输入框/文本域（`.field` / `.input-embedded`）→ 徽标/标签 → 浮层统一 10px 圆角。

### 3.1 CSS 文件粒度与归属（按功能域一个文件）

**口径（2026-11-28 定稿）**：按「**功能域**」拆分——弹窗、下拉框、表单控件、日期选择、浮层、导航等；同一功能域内多个组件共用一个 CSS，**不为每个组件单独开文件**。

#### 3.1.1 归属矩阵

| 样式对象 | 归属位置 | 命名 | 加载方式 | Layer |
|---|---|---|---|---|
| 窗口骨架、标题栏、旧面板默认值、响应式兜底 | `src/styles.css`（层职责文件，不按组件拆） | — | 入口静态 | `base` |
| 预设 × 明暗 × 材质赋值 | `src/styles-themes.css` | — | 入口静态 | `theme` |
| 共享控件功能域（弹窗 / 下拉 / 表单 / 日期 / 浮层） | `src/styles-ui/` 下按功能域文件；`styles-ui.css` 只做聚合导入 | primitives / overlay / dropdown / form-controls / dialog / date-picker / chrome / accessibility | 入口静态导入聚合入口 | `ui`，原未分层规则保持未分层 |
| 跨页公共组件默认视觉 | `src/styles-components.css`（**一类**） | `.btn` / `.field` / `.surface-card` | 入口静态 | `components` |
| 页面外壳（路由级） | 页面目录 `<page-name>.css` | 与页面同名 kebab-case | 页面 chunk 内静态 `import` | 未分层 |
| 页面功能区 | 页面目录 `page-function.css` | 按功能命名 | 页面根 import | 未分层 |
| 功能区内的组件差异 | 同一功能域 CSS，用本组件根选择器 | 不单独开文件 | 随功能域加载 | 未分层 |

现状：已按 8 个功能域文件拆分（2026-11-28），`styles-ui.css` 只保留 `@import`；245 条规则条目（选择器 + 声明）与拆分前一致，六个入口与入口契约不变。**[源码]**

已落地文件：`primitives.css`（读屏 / 根变量 / 图标 / 响应式布局）、`overlay.css`（Popover / Tooltip）、`dropdown.css`（Option / Select / Combobox / Menu）、`form-controls.css`（内嵌输入 / SearchField / StatusBadge / Checkbox / Switch / NumberInput）、`dialog.css`（Dialog / ConfirmDialog）、`date-picker.css`（DatePicker / DateTimePicker / CalendarGrid）、`chrome.css`（任务导航 / 拖拽 / 标题栏 / 灯箱平移）、`accessibility.css`（减少动画 / 高对比度）。

#### 3.1.2 硬规则

1. **单文件单功能域**：同类新组件（新的下拉变体、第二个确认弹窗）写入对应功能域 CSS，不新建单组件文件；一个文件出现两个无关功能前缀即违规。
2. **按功能命名**：用 dialog.css / dropdown.css / form-controls.css 这类功能名；页面用 page-function.css，不用 misc.css / common.css 这类无责任名。
3. **谁使用谁导入**：组件或页面根自己 `import "./xxx.css"`；禁止在入口、导航壳或 `index.ts` barrel 里集中导入页面 CSS（会破坏按需加载）。同一组合根需要固定顺序时可集中导入该页功能区块 CSS，但只限本页。
4. **选择器不出域**：规则只作用于本功能域/组件根作用域；不得定义其他页面前缀，不得改别的功能域基类默认值。
5. **一个功能域一个 owner**：弹窗 = dialog、下拉 = dropdown、表单 = form-controls、日期 = date-picker；同一功能域不得再起平行文件，超过阈值按子功能拆仍保持单事实源。
6. **层归属不变**：新增全局规则必须显式 `@layer`；页面/组件 CSS 保持未分层。`styles-ui/` 中从旧文件原样搬出的未分层规则（`chrome` 拖拽、日期尺寸复位、布局原语）保持未分层，不得顺手改层，登记为已知偏差。组件 CSS 不得声明或重排全局层序，不得新增 `:root` 颜色变量（布局/密度变量除外，见 §6）。
7. **不复制视觉**：拆文件不是复制样式。同一视觉（卡面、焦点环、输入态）只能有一个 owner 文件，其他文件通过基类或 Token 复用。

#### 3.1.3 拆分阈值

| 条件 | 动作 |
|---|---|
| 单文件 > 300 行或 > 8KB | 进入拆分评估，评审必须给出「拆 / 不拆 + 理由」 |
| 含 ≥ 2 个功能域（如列表 / 详情 / 对话框 / 工具栏） | **必须拆**，一域一文件 |
| 同一文件被 ≥ 2 个路由或页面复用 | 拆出公共部分到 `components` / `ui`，页面差异回各自文件 |
| 单个组件样式 < 80 行且无独立交互语义 | 不单独开文件，并入所属功能域 CSS |
| 全局层文件（`styles*.css`） | 不按组件拆，按层职责维护；`ui` / `components` 按功能域维护 |

阈值是评审触发器，不是自动门禁：现有 62 个 > 8KB 文件不会因为超线就阻断提交，但**新增功能不得继续把它们养大**。

#### 3.1.4 现状审计（2026-11-28 工作树快照）

> 统计口径：字节为工作树文件长度（含注释与空行），行为物理行；拆分文件按本机工作树读取。Git LF 快照会略小，不用于本表。

- `src/` 下共 **112 个 CSS、2196KB**；其中 **62 个 > 8KB（1962KB，占 89%）**，71 个 > 300 行。
- 9 个全局层入口（`styles-ui.css` 聚合 8 个功能文件）合计 **862KB（39%）**；`styles.css` 单文件 474KB / 19993 行。
- 页面级大文件：`files.css` 91KB、`novel.css` 68.6KB、`comic.css` 53.5KB、`d1.css` 48.1KB、`clipboard-page.css` 43.7KB、`ProjectWorkspacePanel.css` 25.4KB、`virtual-display.css` 35.2KB、`game-content.css` 33.6KB、`settings-page.css` 32.3KB、`novelOverview.css` 30.6KB、`preview.css` 26.6KB。
- `styles-ui/` 已拆为 8 个功能文件，合计 53.6KB（54,857 字节）/ 1822 行：`primitives` 7.1KB、`overlay` 7.9KB、`dropdown` 8.3KB、`form-controls` 12.2KB、`dialog` 2.8KB、`date-picker` 10.8KB、`chrome` 1.9KB、`accessibility` 2.5KB；245 条规则与拆分前一致，新增仅为文件头与 `@import` 聚合入口。
- 其中 `form-controls` 12.2KB / 385 行、`date-picker` 10.8KB / 455 行、`dropdown` 8.3KB / 346 行超过 §3.1.3 评估线；评审结论是**暂不再拆**：各自仍是单一功能域，继续按组件拆会违反“同域共用一文件”，等出现独立子功能（如独立的日期时间面板）再拆。
- 微件面板已完成机械拆分：`components/widgets/` 下 6 个 CSS（3.7 / 3.9 / 4.1 / 4.9 / 6.9 / 7.9KB），最大 `widgets-config.css` 410 行；规则文本经去注释、去空白后与拆分前逐字符一致。

已按功能域 / 页面功能区组织的正向样例：`workbench/creative/novel/` 下 19 个 CSS（`abilityDetail` / `charactersProfile` / `continuityDetail` / `eventDetail` / `factionDetail` / `itemDetail` / `locationDetail` / `sceneBoard` / `settingsGraph` / `timelineAxis` 等按面板拆分）；`files/recycle.css`、`files/preview/preview.css` 也是独立责任域；`components/widgets/` 已按外壳 / 卡片 / 通用小元素 / 内容型微件 / 微件库 / 布局配置拆为 6 个 CSS；`styles-ui/` 已按 8 个功能域拆分并保留聚合入口。这说明粒度规则在本仓库可执行，问题是剩余巨型文件没有按同一模式继续拆。

拆分候选（行号区间仅示意，迁移时以源码注释分段为准）：

| 文件 | 体量 | 已识别功能域（源码分段） | 建议拆分 |
|---|---|---|---|
| `components/files/files.css` | 91KB / 4141 行 | 顶部工具栏、分割树、分栏、列表/网格、拖拽、布局抽屉、打开文件夹对话框、空窗格、视频/音频/文本/PDF | 4 个：`files-shell.css`（工具栏+分栏树+抽屉）、`files-list.css`（列表/网格/拖拽）、`files-dialogs.css`（对话框/空窗格）、`files-media.css`（媒体预览，或并入 `preview.css`） |
| `workbench/creative/novel/novel.css` | 68.6KB / 3267 行 | Phase 1 故事规划、Phase 2 时间线与场景、Phase 3 人物弧光/关系/伏笔、Phase 4 正文版本、Phase 4 修订审校、Phase 5 连续性 | 5 个：`story-planning.css`、`timeline-scene.css`、`character-arc.css`、`manuscript-revision.css`、`continuity.css`；优先与同目录已有面板 CSS 合并边界 |
| `workbench/creative/comic/comic.css` | 53.5KB / 2656 行 | 素材/版本、镜头关联、剧集统计、角色形象、提示词、生成记录、布局基元、概览控制台、分镜工作台、剧集编辑、角色与场景、素材与产物 | 5 个：`comic-overview.css`、`comic-storyboard.css`、`comic-episode.css`、`comic-characters.css`、`comic-assets.css` |
| `workbench/creative/development/d1.css` | 48.1KB / 1800 行 | 色调变量、页头、模块导航、骨架、卡片、指标、徽标、按钮、表格、看板、工具栏、选项板、行动行、空态、流程线、风险、文件清单/diff、提交/分支、设置、响应式 | 5 个：`d1-shell.css`、`d1-cards.css`、`d1-tables.css`、`d1-detail.css`（选项板+diff+提交）、`d1-responsive.css` |
| `components/clipboard/clipboard-page.css` | 43.7KB / 1379 行 | 列表网格与密度、卡片态、大图预览、分组卡片、工具栏、详情宽屏 | 4 个：`clipboard-list.css`、`clipboard-card.css`、`clipboard-preview.css`、`clipboard-toolbar.css` |
| `workbench/ProjectWorkspacePanel.css` | 25.4KB / 1241 行 | 页头、小说概览、推进事项、项目设置、资源卡、开发概览、写作事项、设置页、任务关联 | 4 个：`project-overview.css`、`project-work-items.css`、`project-settings.css`、`project-dev-overview.css` |
| `components/mobile/virtual-display.css` | 35.2KB / 1882 行 | 设备连接、工具链、通用块、模式卡、启动配置、应用选择器、会话、高级设置与诊断、按钮、提示 | 4 个：`virtual-display-connection.css`、`-launch.css`、`-session.css`、`-diagnostics.css` |
| `components/settings/settings-page.css` | 32.3KB / 1170 行 | 两栏、树导航、紧凑导航、二级骨架、模板、断点、搜索、分组、指标、溢出、组合件、对比度、预览、窄区、预设卡 | 4 个：`settings-shell.css`、`settings-form.css`、`settings-preview.css`、`settings-preset.css` |
| `workbench/creative/novel/novelOverview.css` | 30.6KB / 1486 行 | 小说概览的多块统计与项目卡 | 2–3 个：概览壳 + 统计块 + 项目卡（与 `ProjectWorkspacePanel` 的小说概览边界合并评估） |

#### 3.1.5 迁移顺序（建议；微件与 styles-ui 已执行，其余未执行）

1. **冻结增量**：新代码只能写进对应功能域文件；不得以「先放这里」为由继续往 > 8KB 老文件追加新功能样式。
2. **已执行试点**：`widgets.css` 拆为 6 个功能文件；`styles-ui.css`（49.8KB / 1782 行）拆为 8 个功能文件，`styles-ui.css` 保留为聚合入口。两者都保持规则文本，`styles-ui` 的六个入口导入位置不变，172 个样式/拖拽用例通过。下一批 `settings-page.css`，按同一口径处理。
3. **有未提交改动的文件由当前任务所有者拆**：以开工 `git status --short` 为准，本节不维护固定占用名单；本轮 `files.css` / `novel.css` / `game-content.css` 有在途改动时不碰，避免覆盖他人修改。
4. **全局层最后**：`styles.css` 不按组件拆，按 `base` 层分区（窗口/标题栏/导航/面板/弹窗/响应式）独立立项；必须同步入口契约、层序与全量视觉验收，不能混在页面拆分里做。
5. **一次一个功能域**：每个拆分单独提交，先「只移动」后「再改值」；提交说明记录「原文件 + 行区间 → 新文件」。

#### 3.1.6 拆分验收

1. 受影响的组件/页面测试全部通过（至少覆盖该页主交互）。
2. 8 个样式守卫 140 用例通过（见 §12）。
3. **视觉走查**：明/暗 × 两套预设 × 1440/1024/400/320，覆盖受影响页；仅单测通过不足以证明拆分未改变观感。
4. `npm run typecheck`；若被其他任务未提交文件阻塞，需在交付中注明文件与错误数，不伪报通过。

## 4. CSS 文件加载顺序

### 4.1 顺序不等于层序

| 概念 | 决定什么 | 出错后果 |
|---|---|---|
| **Layer 顺序** | 不同层之间的优先级；未分层最高 | 层序写错 = 主题压不住骨架、Token 压不住主题，换肤失效 |
| **加载顺序** | 层内部的先后；未分层文件之间的先后；Token 文件是否被入口带上 | 顺序写错 = 后加载的 `base` 规则覆盖先加载的 `base` 规则；小窗口缺层 = 该窗口颜色语义与主窗分叉 |

**两者不能互换**：把 `styles-components.css` 调到 `styles.css` 之前，它仍然在 `components` 层，优先级不变；但把 `styles-tokens.css` 从入口删掉，`tokens` 层就不存在，`flat` 的旧值直接生效——这是真实发生过的窗口分叉故障（微件窗口曾缺 tokens 层）。**[源码]**

### 4.2 主窗与工作台的静态链

```mermaid
flowchart LR
    A["styles.css<br/>base"] --> B["styles-themes.css<br/>theme"]
    B --> C["styles-flat.css<br/>flat"]
    C --> D["styles-tokens.css<br/>tokens"]
    D --> E["styles-ui/*.css<br/>ui + 未分层"]
    E --> F["styles-resource.css<br/>base + ui"]
    F --> G["workbench.css / global-search.css<br/>未分层"]
    G --> H["styles-components.css<br/>components"]
    H --> I["styles-pages.css<br/>未分层"]
    I --> J["styles-resizer.css<br/>未分层"]
```

工作台入口 `src/workspace/workspaceEntry.tsx` 与主窗一致，只在 `resource` 之后额外加载 `workspace.css`。**[源码]**

### 4.3 六个 WebView 的实际导入链

| 入口 | 实际 import 序列（源码顺序） | 契约测试要求 |
|---|---|---|
| 主窗 `src/main.tsx` | styles → themes → flat → tokens → ui → resource → workbench → global-search → components → pages → resizer | 「前七项必须存在 + 五组先后」；**未要求 resource / resizer** |
| 工作台 `src/workspace/workspaceEntry.tsx` | 同上 + `workspace.css` | 同上 |
| 捕获 `src/capture/main.tsx` | themes → flat → tokens → ui → styles-capture | 五项 + 三组先后 |
| 通知 `src/notifications/main.tsx` | themes → flat → tokens → ui → styles-notifications | 同上 |
| 投屏工具栏 `src/toolbar/main.tsx` | themes → flat → tokens → ui → projection-controls.css | 同栏五项 |
| 桌面微件 `src/widgets/main.tsx` | themes → flat → tokens → ui → `widgets-*.css`（6 个，按 shell → card → elements → content → library → config 顺序）→ widgets-desktop.css | 五项，专用样式只登记 `widgets-desktop.css` |

完整的一致性要求与新增窗口流程见 [18 §6](18-theme-token-and-webview-contract.md)。

### 4.4 打包层事实

`vite.config.ts` 关闭了 CSS 拆分（`cssCodeSplit: false`），**六个入口共享同一份打包 CSS**：任何无作用域的 `html` / `body` / `#root` 布局规则都会作用到主窗。历史故障是 tab-hint 页的 `#root{position:absolute;display:flex}` 把主窗 `.dock-window` 压成 0 宽。守卫分两层：

1. `src/styles-entry-scope.test.ts`：解析选择器与声明（非字符串匹配），禁止裸根选择器声明布局属性，支持 `@layer` / `@media` 嵌套与压缩 CSS；
2. `scripts/check-entry-css.mjs`：在 `dist` 产物上复查（`npm run build` 后）。**[测试]**

## 5. 页面私有 CSS 与动态 chunk

### 5.1 机制

页面代码经 `featureRegistry` 登记、由 `FeatureView` 首见加载（见 [ON_DEMAND_LOADING](../ON_DEMAND_LOADING.md)）。页面 CSS 作为该 chunk 的依赖，**在运行时后插入 `<head>` 尾部**，而不是入口静态导入。**[源码]**

### 5.2 后果（必须记住的三条）

1. 动态页面 CSS 是**未分层**的，且比 `styles-pages.css` 更晚 → 同特异性下页面自己的规则生效，`styles-pages.css` 里针对动态页面的规则会成为**死规则**。
2. 因此页面最终视觉（卡面、边框、圆角、列宽）必须写在页面自己的 CSS：`files/files.css`、`tasks/tasks-workspace.css`、`settings/settings-page.css`、`workbench/workspaceSplit.css` 等。
3. `styles-pages.css` 只允许写「目标在静态层」的适配；`src/styles-pages.test.ts` 会断言它不再包含动态页面选择器。**[测试]**

### 5.3 归位判据

| 规则性质 | 应该写在哪 |
|---|---|
| 跨页面共享的结构/组件默认视觉 | `styles-components.css`（components 层）或组件自己的 CSS |
| 单页最终视觉、列数、卡面、密度 | 页面自己的 CSS（随 chunk 动态加载） |
| 对静态层的必要适配（极窄候选行、危险按钮、Agent 关注态） | `styles-pages.css`，并补 `styles-pages.test.ts` 断言 |
| 全站拖拽条 | `styles-resizer.css` |
| 资源页差异 | `styles-resource.css`（静态导入，见 §8） |

判断口诀：**「目标选择器定义在哪个文件」决定适配能不能写进 pages**；目标在动态 chunk 里，就必须写回那个 chunk 自己的 CSS。

## 6. 全局样式与业务样式的隔离原则

1. **作用域**：全局层只写 `.ui-*` / `.btn` / `.field` / `.surface-card` / `.wb-*`（外壳，归档在 `workbench.css`）等公共命名；页面私有前缀（`.clip-*` / `.files-*` / `.shelf-*` / `.novel-*` …）只在页面 CSS 内定义。
2. **不以页面选择器写全局默认值**：全局层不得针对某个业务页写 `!important` 或高特异性补丁；需要差异就在页面 CSS 覆盖。
3. **禁止第二套卡面/输入/焦点环**：卡片统一 `.surface-card`（+ `--interactive` / `--selected`），输入统一 `.field` / `.input-embedded`，焦点环只由容器 `:focus-within` 或 `:focus-visible` 表达一层。
4. **裸根规则**：全局层允许 `html` / `body` / `#root` 只声明非布局属性（背景、字体、滚动条等）；布局模型属性必须带作用域（见 §4.4）。
5. **页面自建 Token 的边界**：页面可以定义**布局/密度/数量**变量（如 `clipboard-page.css` 的 `--clip-text-lines`），但不得定义一套并行的颜色事实源。现状仍存在页面私有颜色 Token（如 `styles.css` 中的 `--clip-detail-face: #ffffff`），属历史遗留，迁移见 [14 §21/§25](14-enterprise-design-system.md)。**[源码]**

## 7. Resizer 统一规范

`styles-resizer.css` 是全站唯一拖拽条视觉口径（2026-11-22 收敛，基准取自工作台左导航分栏）：**[源码]**

- 可见部分只有正中 1px 细线；命中带保持透明（4–8px 实条会被误读成硬分界线）。
- 单卡片内部（`WorkspaceSplit`）由拖拽条自己画 1px 边界线（`--ui-resizer-line` + `.ui-resizer--edge-line`）；以卡片边框为空档的布局保留卡片边框，不叠第二根同色线。
- 状态：hover 30% 品牌色 → 键盘聚焦 38% → 拖拽中 46%，用 `.is-dragging` 显式标记，指针拖出命中带也不丢反馈。
- 拖拽条同时是 `role="separator"` 的可聚焦控件，键盘可调（见 `WorkspaceSplit`）。

## 8. Resource 专属样式隔离

`styles-resource.css`（92KB）是资源管理页唯一入口，采用 `@layer base` + `@layer ui` 两个块：base 写资源面板结构、图表基元与默认值，ui 写功能运行与页面级布局；所有选择器限定 `.resource-page` / `.resource-cleaning`，不泄漏到设置页或其他页面。颜色走语义 Token。**[源码]**

**与按需加载口径的偏差（已知）**：该文件被 `main.tsx` 与 `workspaceEntry.tsx` **静态导入**，因此资源页样式不随页面 chunk 动态加载，而是进入主窗/工作台首屏 CSS。92KB 是当前静态 CSS 中最大的一块页面样式。是否改为动态导入属于性能专项，需单独评估首屏收益与层叠顺序（改成动态后，资源规则会变成未分层且晚于 pages）——本轮不修改，登记为待决策。**[源码][待验证：首屏体积收益]**

## 9. 常见样式覆盖问题与排查

| 现象 | 最常见根因 | 证据/守卫 | 处理 |
|---|---|---|---|
| 页面规则写了却不生效 | 目标定义在动态 chunk 里，却写在 `styles-pages.css` | `styles-pages.test.ts` | 写回页面 CSS |
| 改全局后某页没变化 | 页面 CSS 未分层且更晚，压过全局层 | §2.2 层叠规则 | 在页面 CSS 覆盖，或把规则提到 `components`/`ui` 并清理页面旧规则 |
| 换肤后某块仍是浅色 | 该块写死 hex / 固定白纸色，或小窗口缺 tokens 层 | `styles-themes.test.ts`（深色/玻璃选中态）、`styles-entry-contract.test.ts` | 改语义 Token；补窗口层 |
| 弹层被模态挡住 | portal 到 body 后落在遮罩（`--z-dialog` 940）之下 | `overlay.ts` 的 `findOverlayPortal` | 让 `Popover` 自动挂进 `.ui-dialog-mask` |
| 主窗被压成 0 宽 / 停靠标签消失 | 某入口写了裸根布局规则 | `styles-entry-scope.test.ts` + `scripts/check-entry-css.mjs` | 给根规则加页面作用域 |
| 焦点环出现两层同心边 | 容器与内层 input 各画一次焦点 | `styles-themes.test.ts`（内嵌输入清焦点）、`styles-dialog.test.ts`（面板不画焦点环） | 只由容器表达焦点 |
| 拖拽条与卡片边框并排成两根线 | 在已有边框的布局里又画了一根 | `styles-resizer.css` 头注 | 用 `--edge-line` 或贴边规则 |
| 窄窗列数不切换 | 用 `@media` 按窗口宽度判断，或容器自查询 | `styles-flat.test.ts`（560 边界）、`docs/ui-responsive-layout.md` | 外层 frame 声明容器、内层响应 |
| 规则被静默丢弃 | 把渐变 Token 喂给 `color-mix()` 等不支持的语法 | `styles-themes.test.ts`（渐变 Token 不喂 color-mix） | 拆成可插值 Token |

排查顺序建议：**先确认文件与层（`@layer` 归属）→ 再确认加载/插入顺序（静态 or 动态）→ 再看特异性 → 最后看 Token 取值与主题上下文（`data-theme` / `data-preset` / `data-material` / `data-glass-render`）**。

## 10. 新增全局样式文件的接入流程

新增一个**全局层文件**属于架构变更，不是随手加 CSS：

1. 先判断能否并入既有层**或既有功能域文件**：能写进 `components` / `ui` / `tokens` / 对应功能域 CSS 就不新开文件；单功能域、单页样式按 §3.1 归属处理。
2. 确需新层时，在**已有层之后追加**声明（例如 `@layer charts` 必须晚于 `components`），并说明「为什么既有层放不下」。
3. 在 `styles-entry-contract.test.ts` 登记：哪些入口必须加载、相对顺序（前 → 后）。
4. 若只服务单页，不要进全局层：放页面 CSS；若必须静态（如需在动态页面之前生效），在文档与本文件 §8 登记理由与体积影响。
5. 补守卫：涉及颜色/主题 → `styles-themes.test.ts`；涉及层序 → `styles-flat.test.ts` / `styles-entry-contract.test.ts`；涉及适配层 → `styles-pages.test.ts`。
6. 更新本文 §3 职责表与 [18](18-theme-token-and-webview-contract.md) §6 入口矩阵。

## 11. 本轮调查发现（事实与风险）

| 级别 | 发现 | 证据 | 说明 |
|---|---|---|---|
| P2 | **文件粒度与职责不符**：112 个 CSS 中 62 个 > 8KB（1962KB，占 89%），`files.css` 91KB/4141 行、`novel.css` 68.6KB、`comic.css` 53.5KB 等单文件承载多个功能域 | §3.1.4 审计 | 按 §3.1.5 分批拆分；微件已完成 6 文件、`styles-ui` 已完成 8 文件（规则一致、172 用例通过），其余未拆 |
| P2 | `styles-resource.css` 静态导入（92KB），与「页面 CSS 按需加载」的通用口径不一致 | `src/main.tsx` L15、`workspaceEntry.tsx` | 需性能专项评估，非本轮范围 |
| P2（已修复 2026-11-28） | 入口契约测试原先未锁 `styles-resource.css` / `styles-resizer.css` 的存在与位置 | `styles-entry-contract.test.ts` | 已补 required + 顺序断言（`ui → resource → components → pages → resizer`），移除或调序会直接失败 |
| P2 | `styles.css` 仍有 134 处 hex、7 处 `!important`；`styles-themes.css` 299 处 hex；业务 CSS 448 处 hex、57 处裸 `z-index` | 正则统计（`#[0-9a-f]{3,8}` / `z-index:\s*[0-9]`） | 历史兼容层，删除需逐项确认引用；新代码不得继续增加 |
| P2 | 页面私有颜色 Token 与 v1.0 语义并存（如 `--clip-detail-face` 固定白/深值） | `styles.css` L19 / L196 | 见 [14 §25](14-enterprise-design-system.md) 迁移清单 |
| P3 | `styles.css` 内含一段顶层 `@layer ui`（历史卡 hover），文件与层不是一一对应 | `styles.css` L2591–2599 | 属有意修正，阅读时勿误判 |
| P3 | `styles-flat.css` 仍有 168 处 hex、1 处 `!important`，与「flat 只用语义 Token」的自述不完全一致 | 正则统计 | 多为颜色值本体，属该层职责；不代表可继续新增 |
| 观察 | `styles-themes.css` 与 `styles-tokens.css` 都定义了部分同名变量 | 两文件各 119 / 358 个唯一变量 | 层序保证 tokens 生效；修改时必须成对核对，避免「改了 theme 却没生效」 |

以上均**未修改**，仅登记；处置建议见 [21 治理](21-style-component-governance.md) §9。

## 12. 测试与守卫

| 测试 | 保护什么 | 方式 |
|---|---|---|
| `src/styles-entry-contract.test.ts` | 六个入口的层文件必须存在、先后正确（含 resource / resizer） | 读入口源码字符串（`toContain` + `indexOf`） |
| `src/styles-entry-scope.test.ts` | 裸根选择器不得声明布局属性；tab-hint 规则必须带页面作用域 | 解析 CSS 规则（结构级断言） |
| `src/styles-themes.test.ts`（61.9KB，最大） | 四套预设变量同名同层、深色不沿用浅色底、菜单/弹窗面不透明、玻璃约束、选中态、焦点环、输入光标、组件层不接管内嵌输入 | 读 CSS 文本 + 变量解析 |
| `src/styles-flat.test.ts` | 入口加载、flat 层序、圆角/描边/阴影独立 Token、旧材质选择器不再写内高光、560 窄窗边界 | 文本 + 结构断言 |
| `src/styles-dialog.test.ts` | 弹窗阴影不留外环/inset、遮罩不模糊、旧 `.modal` 同源、面板不画焦点环、大弹窗宽度落点 | 文本断言 |
| `src/styles-pages.test.ts` | pages 只保留三条静态适配、无动态页面选择器；分栏/任务/设置卡面归位 | 文本断言 |
| `src/styles-focus-and-accent.test.ts` | 对比度（状态色、三级文字、accent、主按钮渐变）、焦点环 Token、高对比度层位、极限宽度 | 计算对比度 + 文本断言 |
| `src/styles-page-scroll.test.ts` | 页面滚动骨架（page-fill / page-scroll）、吸顶标签、开发工作台滚动终点 | 文本断言 |
| `scripts/check-entry-css.mjs` | dist 产物上的裸根复查 | 构建后脚本 |

已知缺口（如实记录）：多数守卫是**源码文本/结构断言**，不渲染真实浏览器；主题与布局的最终观感仍依赖 `scripts/serve-preview.mjs` 视觉走查与真机验收（见 [ACCEPTANCE_ROUTING](../ACCEPTANCE_ROUTING.md)）。**[测试][待验证：本轮未跑全量]**

## 13. 变更记录

- 2026-11-28：建立本文；确认 layer 追加顺序、六入口导入链、动态 chunk 归位规则、resizer/resource 隔离与守卫覆盖；登记 6 项已知风险。
- 2026-11-28（后续）：补齐入口契约对 `styles-resource.css` / `styles-resizer.css` 的存在与顺序断言，17 §11 首条与 §12 已同步。
- 2026-11-28（粒度）：新增 §3.1「CSS 文件粒度与归属」——归属矩阵、7 条硬规则、拆分阈值、现状审计、拆分候选与迁移/验收顺序。
- 2026-11-28（功能域口径）：§3.1 明确「按功能域一个文件」——弹窗 / 下拉 / 表单 / 日期等；同域多个组件共用一个文件，不为单个组件单独开 CSS。微件 6 文件试点符合该口径。
- 2026-11-28（styles-ui 拆分）：`styles-ui.css` 49.8KB / 1782 行拆为 `src/styles-ui/` 下 8 个功能文件，聚合入口只做 `@import`；245 条规则条目与拆分前一致，172 个样式/拖拽用例通过；Rust 公共路径覆盖 `styles-ui/` 目录并新增单测通过；未做视觉走查。
- 2026-11-28（粒度试点）：`widgets.css`（29.7KB / 1428 行）拆为 6 个功能文件；两个导入点保持原顺序，规则文本逐字符一致，44 用例通过；未做视觉走查。
