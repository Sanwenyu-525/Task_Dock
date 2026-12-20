# 17 · 全局样式架构（CSS Layer、文件职责与页面样式边界）

> 状态：当前规范（2026-11-28 建立，2026-11-29 复核，2026-12-20 补充 `styles.css` 按域拆分现状） · 适用：`src/` 全部桌面端页面、八个 Tauri WebView 入口
> 事实基线：2026-11-29 体量快照保留在 §3 / §3.1.4 作历史对照；全局入口拆分结果见 §3.1.4「2026-12-20 `styles.css` 拆分结果」。
> 标注约定：**[源码]** 本轮直接读源码确认；**[测试]** 有对应守卫测试；**[待验证]** 未在本轮运行验证。

## 1. 架构总览

Task Dock 的样式是「**单一事实源 + 分层覆盖 + 入口契约**」三层结构：

1. **Token 事实源**：`src/styles-tokens.css` 定义颜色、圆角、层级、间距、字号与组件 Token，旧语义名保留为别名。详见 [18 主题与 Token](18-theme-token-and-webview-contract.md)。
2. **分层骨架**：`styles.css`（聚合 `src/styles/` 域文件，主体为 base）/ `styles-themes.css`（theme）/ `styles-ui.css`（聚合 `styles-ui/` 功能文件，ui）/ `styles-flat.css`（flat）/ `styles-tokens.css`（tokens）/ `styles-components.css`（components）按固定 layer 顺序级联；页面适配层、拖拽条与 `styles-ui/` 中历史未分层规则保持未分层。
3. **入口契约**由 `styles-entry-contract.test.ts` 校验，覆盖八个窗口及组件库开发预览。公共控件所需的四个样式文件统一在 `src/windowControlStyles.ts` 导入，各窗口分别声明骨架和专用样式。

**全局样式不承载业务**：页面结构、页面私有密度与状态映射写在页面自己的 CSS；公共层只提供 Token、控件结构、公共组件默认视觉与全局骨架。[源码]

## 2. CSS Layer 层叠顺序

### 2.1 Layer 声明位置

| 文件 | 声明 | 作用 |
|---|---|---|
| `src/styles/layer-order.css` L2（由 `src/styles.css` 第一条 `@import` 引入） | `@layer base, theme, ui, menu;` | **建立全局层序**（CSS 只认第一次声明），随后各壳层域文件用 `@layer base {` 写主体 |
| `src/styles.css` | 仅 `@import` 聚合入口（91 行，无规则） | 按原源顺序导入 `layer-order.css` + 85 个域文件 |
| `src/styles-themes.css` L1 | `@layer base, theme, ui, menu;` | 重复声明既有层序（不改变顺序），主体在 `@layer theme` |
| `src/styles-ui/primitives.css` L7 | `@layer base, theme, ui, menu;` | 首个导入的功能文件建立/重复层序；`styles-ui.css` 只做 `@import` 聚合 |
| `src/styles-flat.css` L26 | `@layer base, theme, ui, menu, flat;` | **追加** `flat` 层（排在 menu 之后） |
| `src/styles-tokens.css` L25 | `@layer tokens {` | **追加** `tokens` 层（加载晚于 flat，故高于 flat） |
| `src/styles-components.css` L16 | `@layer components {` | **追加** `components` 层（加载晚于 tokens，故高于 tokens） |
| `src/styles-pages.css` | 无 `@layer` | 未分层，**高于所有 layer** |
| `src/styles-resizer.css` | 无 `@layer` | 未分层，高于所有 layer（有意：拖拽视觉必须压过分层样式） |
| `src/styles-resource.css` | 仅 `@import` 聚合入口（25 行）；`src/styles-resource/` 下 18 个域文件分别用 `@layer base` / `@layer ui` 包装 | 资源页差异覆盖，保留原 `base` 5 域 + `ui` 13 域的源序，分别落在既有层 |

补充事实 **[源码]**：展开后的 `styles.css` 并非只写 base —— 原文件中间有一段顶层 `@layer ui { ... }`（历史卡 hover 修正，现独立为 `src/styles/panels/history-ui-layer.css`），其后重新开启 `@layer base`。拆分后每个 `base` 域文件各自用 `@layer base { ... }` 包装，同层内按入口 `@import` 顺序合并，等价于原单块；`capsule-unlayered-overrides.css` 与 `pages/` 等未分层尾部文件保持未分层。**层由规则块决定，而不是由文件决定**。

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

体量列为正则统计的规则块数（`{` 数减 `@media`/`@layer`/`@supports` 等 at-rule，含嵌套规则），仅用于比较规模，不是 AST 精确计数；字节为工作树 UTF-8 文件长度（含注释与空行），Git LF 快照会略小。**[源码]**

| 文件 | 职责 | 规则块 | 体积（字节 / 行） | hex 颜色 | `!important` | 定义变量（去重） |
|---|---|---|---|---|---|---|
| `src/styles.css`（聚合 `src/styles/` 86 个文件） | 窗口骨架、标题栏、导航轨、旧面板与组件默认值、弹窗、响应式及未分层页面样式；详见 §3.1.4 拆分结果 | 3,421（展开后 AST） | 入口 5,014B / 91 行；域文件合计 611,540B / 23,135 行（2026-12-20） | 142 | 7 | 193 |
| `src/styles-themes.css` | 两套视觉预设 × 明暗 × 材质的 Token 赋值 + 预设专属结构 | 约 347 | 170,683B / 4,313 | 299 | 1 | 119 |
| `src/styles-flat.css` | v0.8 二维扁平：用语义 Token 抹掉立体材质，几乎只写 `:root` | 约 12 | 24,770B / 606 | 168 | 1 | 206 |
| `src/styles-tokens.css` | **唯一颜色事实源**：Primitive / Semantic / Component 三层 | 约 9 | 33,376B / 805 | 221 | 0 | 369 |
| `src/styles-ui/`（入口 `styles-ui.css` 931B / 13 行） | 控件结构（Select/Combobox/Menu/Popover/Dialog/日期族）、布局原语、`--z-*`、输入 Token | 约 237 | 56,119B / 1,814（8 个功能文件） | 5 | 3 | 21 |
| `src/styles-components.css` | 公共组件默认视觉：按钮、输入、徽标、标签、分裂按钮、浮层圆角 | 约 52 | 14,127B / 428 | 0 | 0 | 0 |
| `src/styles-pages.css` | **只做静态层适配**，不得出现动态页面选择器 | 约 8 | 3,762B / 78 | 0 | 0 | 0 |
| `src/styles-resizer.css` | 全站唯一拖拽条视觉（1px 细线 + 三段品牌色状态） | 约 17 | 5,763B / 137 | 0 | 2 | 6 |
| `src/styles-resource.css`（聚合 `src/styles-resource/` 18 个文件） | 资源管理页专属（图表基元、分析/存储/清理），作用域限 `.resource-page` / `.resource-cleaning` | 633（展开后 AST） | 入口 1,656B / 25 行；域文件合计 96,458B / 4,465 行（2026-12-20） | 18 | 0 | 38 |

与 2026-11-28 基线相比，主要变化：`styles.css` 由 474KB/19,993 行增至 512KB/20,006 行；`styles-components.css` 由 10KB 增至 14KB（新增 `.split-btn` 族）；`styles-resource.css` 由 92KB 增至 99.6KB；`styles-ui/` 由 53.6KB/1,822 行变为 56.1KB/1,814 行。

各文件的分段（源码注释分隔）可作为快速定位：

- `styles.css`（2026-12-20 起为入口，域文件在 `src/styles/`）：`layer-order` → `shell/`（Token/基础、窗口骨架与标题栏、通用控件、模式、任务、快速添加/空态）→ `panels/`（Agent、历史、设置、音色/备份、弹窗、Toast、导航、行动中心、任务上下文、贴边反馈）→ `clipboard/`（智能剪贴板抽屉）→ `capsule/`（分类胶囊 v0.7 及尾段）→ `pages/`（规划中心、收集箱、文件暂存架、工作流、诊断、资源运行、dev workbench 等未分层页面样式）。
- `styles-themes.css`：四套「预设 × 明暗」变量块 + 清透玻璃渲染（`data-glass-render="css"`）覆写。
- `styles-ui/`（入口 `styles-ui.css`）：控件族（`.ui-select-*` / `.ui-combobox-*` / `.ui-menu-*` / `.ui-popover` / `.ui-dialog-*` / `.ui-checkbox` / `.ui-switch` / `.ui-dp-*` / `.ui-dtp-*`）+ 布局原语（`.ui-page-frame` / `.ui-adaptive-grid` / `.ui-toolbar-row` / `.ui-content-pad`）+ `--z-*` + 输入 Token。
- `styles-components.css`：基础排版 → 按钮（`.btn` / `.icon-btn`）→ 输入框/文本域（`.field` / `.input-embedded`）→ 徽标/标签 → 浮层统一 10px 圆角。

### 3.1 CSS 文件粒度与归属（按功能域一个文件）

**口径（2026-11-28 定稿）**：按「**功能域**」拆分——弹窗、下拉框、表单控件、日期选择、浮层、导航等；同一功能域内多个组件共用一个 CSS，**不为每个组件单独开文件**。

#### 3.1.1 归属矩阵

| 样式对象 | 归属位置 | 命名 | 加载方式 | Layer |
|---|---|---|---|---|
| 窗口骨架、标题栏、旧面板默认值、响应式兜底 | `src/styles.css`（仅 `@import` 聚合）+ `src/styles/{shell,panels,clipboard,capsule,pages}/` 功能域文件 | 功能域短名（如 `tokens-reset` / `dialogs`） | 入口静态导入聚合入口 | `base`（`panels/history-ui-layer.css` 为顶层 `ui`；`capsule/capsule-unlayered-overrides.css` 与 `pages/` 保持未分层） |
| 预设 × 明暗 × 材质赋值 | `src/styles-themes.css` | — | 入口静态 | `theme` |
| 共享控件功能域（弹窗 / 下拉 / 表单 / 日期 / 浮层） | `src/styles-ui/` 下按功能域文件；`styles-ui.css` 只做聚合导入 | primitives / overlay / dropdown / form-controls / dialog / date-picker / chrome / accessibility | 入口静态导入聚合入口 | `ui`，原未分层规则保持未分层 |
| 跨页公共组件默认视觉 | `src/styles-components.css`（**一类**） | `.btn` / `.field` / `.surface-card` | 入口静态 | `components` |
| 页面外壳（路由级） | 页面目录 `<page-name>.css` | 与页面同名 kebab-case | 页面 chunk 内静态 `import` | 未分层 |
| 页面功能区 | 页面目录 `page-function.css` | 按功能命名 | 页面根 import | 未分层 |
| 功能区内的组件差异 | 同一功能域 CSS，用本组件根选择器 | 不单独开文件 | 随功能域加载 | 未分层 |

现状：已按 8 个功能域文件拆分（2026-11-28），`styles-ui.css` 只保留 `@import`；合计 **56,119B / 1,814 行 / 约 237 个选择器规则块**（2026-11-29 重算，拆分前的「245 条规则条目」为旧口径），六个入口与入口契约不变。**[源码]**

已落地文件（2026-11-29 体量）：`primitives.css` 7,345B/160 行（读屏 / 根变量 / 图标 / 响应式布局）、`overlay.css` 8,214B/227 行（Popover / Tooltip）、`dropdown.css` 8,846B/345 行（Option / Select / Combobox / Menu）、`form-controls.css` 12,664B/384 行（内嵌输入 / SearchField / StatusBadge / Checkbox / Switch / NumberInput）、`dialog.css` 3,013B/114 行（Dialog / ConfirmDialog）、`date-picker.css` 11,497B/454 行（DatePicker / DateTimePicker / CalendarGrid）、`chrome.css` 1,975B/40 行（任务导航 / 拖拽 / 标题栏 / 灯箱平移）、`accessibility.css` 2,565B/90 行（减少动画 / 高对比度）。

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

阈值是评审触发器，不是自动门禁：现有 **69 个 > 8KB**（占总体积 91%）不会因为超线就阻断提交，但**新增功能不得继续把它们养大**。

#### 3.1.4 现状审计（2026-11-29 工作树快照）

> 统计口径：字节为工作树文件长度（含注释与空行），行为物理行；拆分文件按本机工作树读取。Git LF 快照会略小，不用于本表。2026-11-29 重算。

- `src/` 下共 **114 个 CSS、2,400,025B**；其中 **69 个 > 8KB（2,195,659B，占 91%）**，72 个 > 300 行。
- 9 个全局层入口（`styles-ui.css` 聚合 8 个功能文件）合计 **865,420B（36%）**；`styles.css` 单文件 512,379B / 20,006 行。
- 页面级大文件（当前工作树）：`files.css` 106.0KB/4,695 行、`workbench.css` 95.0KB/3,313 行、`novel.css` 73.0KB/3,269 行、`comic.css` 57.0KB/2,656 行、`d1.css` 55.0KB/1,899 行、`clipboard-page.css` 44.0KB/1,410 行、`virtual-display.css` 37.0KB/1,882 行、`game-content.css` 37.0KB/1,837 行、`settings-page.css` 33.0KB/1,170 行、`novelOverview.css` 32.0KB/1,497 行、`preview.css` 28.0KB/1,130 行、`ProjectWorkspacePanel.css` 26.0KB/1,241 行。
- `styles-ui/` 已拆为 8 个功能文件，合计 **56,119B / 1,814 行**（详见 §3 表）；237 个选择器规则块；新增仅为文件头与 `@import` 聚合入口。
- 其中 `form-controls` 12,664B/384 行、`date-picker` 11,497B/454 行、`dropdown` 8,846B/345 行超过 §3.1.3 评估线；评审结论是**暂不再拆**：各自仍是单一功能域，继续按组件拆会违反「同域共用一文件」，等出现独立子功能（如独立的日期时间面板）再拆。
- 微件面板已完成机械拆分：`components/widgets/` 下 6 个 CSS（3,843 / 4,156 / 4,420 / 5,397 / 7,427 / 8,605B，最大 `widgets-config.css` 410 行）；规则文本经去注释、去空白后与拆分前逐字符一致。**[源码]**

已按功能域 / 页面功能区组织的正向样例：`workbench/creative/novel/` 下 19 个 CSS（`abilityDetail` / `charactersProfile` / `continuityDetail` / `eventDetail` / `factionDetail` / `itemDetail` / `locationDetail` / `sceneBoard` / `settingsGraph` / `timelineAxis` 等按面板拆分）；`files/recycle.css`、`files/preview/preview.css` 也是独立责任域；`components/widgets/` 已按外壳 / 卡片 / 通用小元素 / 内容型微件 / 微件库 / 布局配置拆为 6 个 CSS；`styles-ui/` 已按 8 个功能域拆分并保留聚合入口。这说明粒度规则在本仓库可执行。2026-12-13 又完成 `components/files/files.css` 的按域拆分（27 行 `@import` 入口 + `css/` 下 22 个域文件，654 条规则逐条一致），2026-12-14 在 `css/` 增补 `folder-search.css`（打开文件夹对话框的目录语义检索，只引用语义 Token），入口 28 行、域文件 23 个。2026-12-20 完成 `workbench/creative/novel/novel.css`（73.2KB / 3,256 行）与 `novelOverview.css`（33.8KB / 1,446 行）的按域拆分（17 行 / 14 行 `@import` 入口 + 共用 `css/` 下 21 个域文件，规则逐条一致，见下表拆分结果）；同日也完成全局 `src/styles.css` 的按域拆分（`@import` 聚合入口 + `src/styles/` 下 85 个域文件 + 1 个 `layer-order.css`，见 §3.1.4 专项记录），并完成 `src/styles-resource.css` 的按域拆分（25 行 `@import` 入口 + `src/styles-resource/` 下 18 个域文件，见 §3.1.4 专项记录），其余巨型文件尚未按同一模式继续拆。

拆分候选（行号区间仅示意，迁移时以源码注释分段为准）。**状态口径**：已完成 = 规则已拆且入口/契约已同步；进行中 = 有明确 owner 与在途改动；仅建议 = 满足拆分条件但未立项；不建议 = 评估后维持现状。**不单凭文件大小决定拆分**。

| 文件 | 体量（2026-11-29） | 已识别功能域（源码分段） | 建议/结论 | 状态 |
|---|---|---|---|---|
| `components/files/files.css` | 106.0KB / 4,695 行（2026-11-29）→ 28 行入口 + 23 个域文件（2026-12-14） | 顶部工具栏、分割树、分栏、列表/网格、拖拽、布局抽屉、打开文件夹对话框、空窗格、视频/音频/文本/PDF | 按源码注释域落地 23 个：base / toolbar / split-tree / panes / selection / address-bar / list-grid / list-header / list-states / drag / layout-drawer / empty-pane / open-folder / folder-search / dialog-aids / dialog-compare / preview-shell / preview-media / preview-doc / queue / narrow / inspector / registry | **已完成**（2026-12-13 拆分，2026-12-14 新增 `folder-search.css`；入口只做 `@import`） |
| `workbench/workbench.css` | 95.0KB / 3,313 行 | 窗口外壳、顶栏、导航轨、页面头、详情宿主、滚动骨架 | 按「壳 / 顶栏 / 导航轨 / 页面骨架」分区；它是外壳事实源，不按业务页拆 | 仅建议（需单独立项 + 全量视觉验收） |
| `workbench/creative/novel/novel.css` | 73.2KB / 3,256 行（2026-12-20 工作树）→ 17 行入口 + 12 个域文件（2026-12-20） | 双栏骨架与列表、表单与提示空态、档案目录/指标、世界观统计、Phase 1 故事规划、Phase 2 时间线与场景、Phase 3 弧光/阶段/线索、Phase 4 正文版本与修订审校、Phase 5 连续性 | 按源码分段落地 12 个：`css/` 下 base / forms / profile / worldview / story-planning / timeline / scene-planning / character-arc / stage-thread / manuscript-revisions / review / continuity | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `workbench/creative/comic/comic.css` | 60.8KB / 2,666 行（2026-12-20 工作树）→ 19 行入口 + 14 个域文件（2026-12-20） | 基础表单、素材预览/比较/镜头关联、剧集统计、角色形象卡、提示词基元、工作空间布局基元、概览控制台、分镜工作台、剧集/角色场景/提示词/素材工作区 | 按源码注释域落地 14 个：`css/` 下 base / media / episode-stats / character-cards / prompt-tools / workspace / overview / overview-panels / storyboard / storyboard-table / episodes / characters / prompts / assets | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `workbench/creative/development/d1.css` | 55.0KB / 1,899 行 | 色调变量、页头、模块导航、骨架、卡片、指标、徽标、按钮、表格、看板、工具栏、选项板、行动行、空态、流程线、风险、文件清单/diff、提交/分支、设置、响应式 | 5 个：`d1-shell.css`、`d1-cards.css`、`d1-tables.css`、`d1-detail.css`（选项板+diff+提交）、`d1-responsive.css` | 仅建议 |
| `components/clipboard/clipboard-page.css` | 44.2KB / 1,411 行（2026-12-20 工作树）→ 13 行入口 + 8 个域文件（2026-12-20） | 页面壳/容器查询、列表网格与密度、卡片态模板、大图预览、分组卡片、工具栏、详情宽屏与右栏预览、左侧内容导航、响应式补缺与后期精修 | 按源码注释域落地 8 个：`css/` 下 shell / list-grid / media-preview / group-cards / toolbar / detail / navigation / refinements | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `components/shelf/shelf-ui.css` | 46.5KB / 1,929 行（2026-12-20 工作树）→ 15 行入口 + 10 个域文件（2026-12-20） | 工具条与双视图按钮、筛选摘要/浮层与批量栏、投递与框选、固定文件夹与文件列表、列表/网格卡片、浮层与右键菜单、右栏/抽屉详情、分区管理对话框、分区内容流与空态 | 按源码注释域落地 10 个：`css/` 下 toolbar / filters / drop-and-selection / folders / item-views / overlays / detail / section-dialogs / sections / section-states | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `components/mobile/virtual-display.css` | 37.2KB / 1,882 行（2026-12-20 工作树）→ 13 行入口 + 8 个域文件（2026-12-20） | 设备连接/工具链、模式卡与启动配置、应用选择器（含最近/收藏分组）、会话与导航键、高级设置与诊断、提示条与截图预览、响应式 | 按源码注释域落地 8 个：`css/` 下 device / modes-launch / app-picker / session / diagnostics / responsive / app-picker-groups / session-nav | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `workbench/creative/game/game-content.css` | 38.6KB / 1,829 行（2026-12-20 工作树）→ 15 行入口 + 10 个域文件（2026-12-20） | 列表与表单、W1 关联与实现、W2 三态与参数表、设计版本/对比/影响、W4b 试玩、W5a 质量用例、W5b 验收、W6 Agent 交接与独立核验 | 按 W 阶段与结构落地 10 个：`css/` 下 list / form-detail / relations / status-parameters / design-impact / playtest / quality / acceptance / handoff / handoff-verification | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `components/settings/settings-page.css` | 32.5KB / 1,056 行（2026-12-20 工作树）→ 15 行入口 + 10 个域文件（2026-12-20） | 页面壳、树形/紧凑导航、二级页面骨架、配置+预览模板、搜索/分组/指标、横向溢出防线、通用组合件、对比度与导航预览、窄区表单降级、预设预览卡 | 按源码注释域落地 10 个：`css/` 下 shell / navigation / skeleton / nav-custom / content / overflow-guard / controls / preview / narrow / preset-preview | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `workbench/creative/novel/novelOverview.css` | 33.8KB / 1,446 行（2026-12-20 工作树）→ 14 行入口 + 9 个域文件（2026-12-20） | 概览壳（Hero / 提示错误 / 指标）、卡片骨架与行布局、继续创作、创作进度与写作节奏、卷章结构、最近编辑、下一步重点、项目简介与快速操作、容器响应式 | 按源码分段落地 9 个：`css/` 下 overview-shell / overview-cards / overview-continue / overview-progress / overview-outline / overview-activity / overview-focus / overview-facts-actions / overview-responsive | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `components/notes/notes.css` | 23.0KB / 1,031 行（2026-12-20 工作树）→ 12 行入口 + 7 个域文件（2026-12-20） | 列表头/搜索/空态/保存徽标/分页、笔记卡与定位高亮、正文阅读区、编辑器精修、分类/标签、引用暂存、分类管理对话框 | 按源码注释域落地 7 个：`css/` 下 list / cards / reader / editor / taxonomy / references / category-dialog | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `components/files/preview/preview.css` | 28.0KB / 1,130 行 | 文件预览（文本/图片/PDF/媒体） | 已独立责任域，保持一个文件；与 `files-media` 合并只在拆 `files.css` 时评估 | 不建议单独再拆 |
| `workbench/ProjectWorkspacePanel.css` | 26.0KB / 1,241 行 | 页头、小说概览、推进事项、项目设置、资源卡、开发概览、写作事项、设置页、任务关联 | 4 个：`project-overview.css`、`project-work-items.css`、`project-settings.css`、`project-dev-overview.css` | 仅建议 |
| `styles-resource.css` | 99.6KB / 4,446 行（2026-12-20 工作树）→ 25 行入口 + 18 个域文件（2026-12-20） | 资源面板结构、图表基元、分析/存储/清理、功能运行与容器/窄屏响应式 | 按源码注释域落地 18 个：`styles-resource/` 下 base-overview / base-shell / base-charts / base-analysis / base-trends（`@layer base`）+ runtime-base / shell / overview-summary / overview-hero / overview-attention / overview-compact / disk-cleanup / disk-analysis / collapsible / memory / process / runtime-detail / responsive（`@layer ui`）；入口只做 `@import`，静态导入口径与动态导入性能专项不变 | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `styles.css` | 23,029 行（2026-12-20 死样式清理后）→ 91 行 `@import` 入口 + 86 个 `src/styles/` 文件（2026-12-20） | 窗口骨架、标题栏、导航轨、旧面板、弹窗、响应式、智能剪贴板抽屉、分类胶囊、规划中心、文件暂存架、诊断与 dev workbench | 按 `shell` / `panels` / `clipboard` / `capsule` / `pages` 五个目录落地 85 个域文件 + `layer-order.css`，保留原 `base` 层、顶层 `ui` 段与未分层尾部的顺序 | **已完成**（2026-12-20 拆分；入口只做 `@import`） |
| `components/widgets/widgets-*.css`（6 个） | 3.8–8.6KB / 111–410 行 | 外壳 / 卡片 / 通用小元素 / 内容型微件 / 微件库 / 布局配置 | 已按责任域拆分 | **已完成**（2026-11-28） |
| `src/styles-ui/`（8 个） | 56.1KB / 1,814 行 | primitives / overlay / dropdown / form-controls / dialog / date-picker / chrome / accessibility | 已按功能域拆分，`styles-ui.css` 只做聚合 | **已完成**（2026-11-28） |

**2026-12-13 拆分结果（`components/files/css/`，按源码注释域）**：共 22 个文件，最大 `inspector.css` 472 行，其余均 < 500 行，不含新增字面值。翻转文件为 `files.css`（27 行，仅 `@import`；原 5,396 行）：

| 域文件 | 行数 | 域文件 | 行数 |
|---|---:|---|---:|
| `base.css` | 51 | `layout-drawer.css` | 194 |
| `toolbar.css` | 190 | `empty-pane.css` | 85 |
| `split-tree.css` | 140 | `open-folder.css` | 438 |
| `panes.css` | 311 | `dialog-aids.css` | 376 |
| `selection.css` | 397 | `dialog-compare.css` | 240 |
| `address-bar.css` | 226 | `preview-shell.css` | 198 |
| `list-grid.css` | 387 | `preview-media.css` | 153 |
| `list-header.css` | 183 | `preview-doc.css` | 345 |
| `list-states.css` | 282 | `queue.css` | 192 |
| `drag.css` | 177 | `narrow.css` | 186 |
| `inspector.css` | 472 | `registry.css` | 196 |

校验方法：按 `@import` 递归展开后与原文件去注释、去空白比较，654 条规则逐条一致；切分点由括号深度状态机校验（depth=0 才允许断开）。

**2026-12-20 拆分结果（`workbench/creative/novel/css/`，按功能域）**：`novel.css` 由 3,256 行（73.2KB）翻转为 17 行 `@import` 聚合入口 + 12 个域文件；`novelOverview.css` 由 1,446 行（33.8KB）翻转为 14 行聚合入口 + 9 个域文件。域文件均含 1 行 `/*! 来源 */` 文件头，最大 `forms.css` 396 行，其余均 < 400 行；两个旧文件在当前工作树中未提交的 Token / 命中区 / 层级修正原样保留在对应域文件内（拆分不修改任何声明）。

| `novel.css` 域文件 | 原行区间 | 行数 | `novelOverview.css` 域文件 | 原行区间 | 行数 |
|---|---|---:|---|---|---:|
| `base.css` | 1–224 | 224 | `overview-shell.css` | 1–306 | 306 |
| `forms.css` | 225–620 | 396 | `overview-cards.css` | 307–492 | 186 |
| `profile.css` | 621–995 | 375 | `overview-continue.css` | 493–574 | 82 |
| `worldview.css` | 996–1218 | 223 | `overview-progress.css` | 575–751、1171–1243 | 250 |
| `story-planning.css` | 1219–1481 | 263 | `overview-outline.css` | 752–927 | 176 |
| `timeline.css` | 1482–1838 | 357 | `overview-activity.css` | 928–1055 | 128 |
| `scene-planning.css` | 1839–1982 | 144 | `overview-focus.css` | 1056–1170 | 115 |
| `character-arc.css` | 1983–2257 | 275 | `overview-facts-actions.css` | 1244–1337 | 94 |
| `stage-thread.css` | 2258–2507 | 251 | `overview-responsive.css` | 1338–1446 | 110 |
| `manuscript-revisions.css` | 2508–2748 | 241 | | | |
| `review.css` | 2749–2969 | 221 | | | |
| `continuity.css` | 2970–3256 | 287 | | | |

校验方法：按 `@import` 顺序展开后与拆分前原文对比——`novel.css` 去注释归一化后 428 个顶层节点、445 条规则、1,731 条声明逐条同序一致；`novelOverview.css` 170 个顶层节点、184 条规则、788 条声明一致（仅把「写作节奏」1171–1243 行并入 `overview-progress.css`，与其余域无同名选择器、无同等特异性冲突，按规则多重集比对一致）。五类字面值指标总量不变（spacing 139 / fontSize 22 / radius 8 / zIndex 0 / btnOverride 0）。`ScenePlanningTree.styles.test.ts` 改走 `src/test/readCssSource.ts` 展开读取；`vite build` 产物与 `check-entry-css.mjs` 均通过。

**2026-12-20 comic.css 拆分结果（`workbench/creative/comic/css/`，按源码注释域）**：`comic.css` 由 2,666 行（60.8KB）翻转为 19 行 `@import` 聚合入口 + 14 个域文件（物理行数：base 164 / media 267 / episode-stats 55 / character-cards 111 / prompt-tools 121 / workspace 316 / overview 240 / overview-panels 199 / storyboard 165 / storyboard-table 277 / episodes 248 / characters 142 / prompts 174 / assets 188，均含 1 行文件头，最大 316 行）。校验：按 `@import` 展开后 350 个顶层节点、383 条规则、1,467 条声明与原文件同序逐条一致；字面值指标总量不变（spacing 54 / fontSize 3 / radius 1 / zIndex 0 / btnOverride 0）。`comicResponsive.contract.test.ts` 改走 `readCssSource` 展开读取。

**2026-12-20 clipboard-page.css 拆分结果（`components/clipboard/css/`，按源码注释域）**：`clipboard-page.css` 由 1,411 行（44.2KB）翻转为 13 行 `@import` 聚合入口 + 8 个域文件（物理行数：shell 92 / list-grid 374 / media-preview 119 / group-cards 111 / toolbar 105 / detail 173 / navigation 291 / refinements 147，均含 1 行文件头，最大 374 行）。校验：按 `@import` 展开后 174 个顶层节点、178 条规则、650 条声明与原文件同序逐条一致；字面值指标总量不变（spacing 79 / fontSize 28 / radius 7 / zIndex 0 / btnOverride 0）。`clipboard-page.nav.test.ts`、`ClipboardItemCard.test.tsx` 与 `styles-responsive-gutter.test.ts` 改由 `src/test/clipboardPageCss.ts`（`readCssSource` 展开）读取。

**2026-12-20 settings-page.css 拆分结果（`components/settings/css/`，按源码注释域）**：`settings-page.css` 由 1,056 行（32.5KB）翻转为 15 行 `@import` 聚合入口 + 10 个域文件（物理行数：shell 60 / navigation 52 / skeleton 70 / nav-custom 117 / content 125 / overflow-guard 114 / controls 277 / preview 106 / narrow 58 / preset-preview 78，均含 1 行文件头，最大 277 行）。校验：按 `@import` 展开后 122 个顶层节点、133 条规则、474 条声明与原文件同序逐条一致；字面值指标总量不变（spacing 16 / fontSize 0 / radius 1 / zIndex 0 / btnOverride 0）。`styles-pages.test.ts` 改走 `readCssSource` 展开读取。

**2026-12-20 game-content.css 拆分结果（`workbench/creative/game/css/`，按 W 阶段与结构）**：`game-content.css` 由 1,829 行（38.6KB）翻转为 15 行 `@import` 聚合入口 + 10 个域文件（物理行数：list 103 / form-detail 102 / relations 144 / status-parameters 154 / design-impact 131 / playtest 262 / quality 209 / acceptance 303 / handoff 255 / handoff-verification 168，均含 1 行文件头，最大 303 行）。校验：按 `@import` 展开后 257 个顶层节点、264 条规则、947 条声明与原文件同序逐条一致；字面值指标总量不变（spacing 56 / fontSize 0 / radius 0 / zIndex 0 / btnOverride 0）。无测试直接以 `?raw` 读取该文件，由 `GameContentDialog`、`GameHandoffSection`、`GameAcceptanceSection` 等组件测试覆盖。

**2026-12-20 virtual-display.css 拆分结果（`components/mobile/css/`，按源码注释域）**：`virtual-display.css` 由 1,882 行（37.2KB）翻转为 13 行 `@import` 聚合入口 + 8 个域文件（物理行数：device 387 / modes-launch 288 / app-picker 209 / session 203 / diagnostics 312 / responsive 178 / app-picker-groups 221 / session-nav 85，均含 1 行文件头，最大 387 行）。校验：按 `@import` 展开后 238 个顶层节点、264 条规则、990 条声明与原文件同序逐条一致；字面值指标总量不变（spacing 67 / fontSize 10 / radius 1 / zIndex 0 / btnOverride 4）。`VirtualDisplaySection.test.tsx` 组件测试通过。

**2026-12-20 shelf-ui.css 拆分结果（`components/shelf/css/`，按源码注释域）**：`shelf-ui.css` 由 1,929 行（46.5KB）翻转为 15 行 `@import` 聚合入口 + 10 个域文件（物理行数：toolbar 110 / filters 168 / drop-and-selection 225 / folders 194 / item-views 185 / overlays 329 / detail 183 / section-dialogs 239 / sections 203 / section-states 94，均含 1 行文件头，最大 329 行）。校验：按 `@import` 展开后 272 个顶层节点、288 条规则、997 条声明与原文件同序逐条一致；字面值指标总量不变（spacing 40 / fontSize 5 / radius 0 / zIndex 0 / btnOverride 5）。`DropSaved.styles.test.ts` 与 `styles-responsive-gutter.test.ts` 改由 `src/test/shelfCssSource.ts`（`readCssSource` 展开）读取。

**2026-12-20 notes.css 拆分结果（`components/notes/css/`，按源码注释域）**：`notes.css` 由 1,031 行（23.0KB）翻转为 12 行 `@import` 聚合入口 + 7 个域文件（物理行数：list 167 / cards 262 / reader 116 / editor 147 / taxonomy 132 / references 115 / category-dialog 93，均含 1 行文件头，最大 262 行）。校验：按 `@import` 展开后 140 个顶层节点、146 条规则、585 条声明与原文件同序逐条一致；字面值指标总量不变（spacing 42 / fontSize 12 / radius 3 / zIndex 0 / btnOverride 0）。`NoteEditor.test.tsx` 与 `NotesPanel.test.tsx` 组件测试通过。

**2026-12-20 styles.css 拆分结果（`src/styles/`，按层与功能域）**：`styles.css` 由死样式清理后的 23,029 行翻转为 91 行 `@import` 聚合入口 + 86 个文件（1 个 `layer-order.css` + 85 个域文件），各域文件含 1 行 `/*! 来源 */` 文件头，最大 `pages/shelf-cleanup-targets-lightbox.css` 441 行，全部 < 500 行（8 个处于 401–441 行评审预警区）。原文件中间顶层 `@layer ui` 8 行独立为 `panels/history-ui-layer.css`；其余分段各自保留 `@layer base { ... }` 包装（同层内按 `@import` 源序合并），`capsule/capsule-unlayered-overrides.css` 与 `pages/` 保持未分层。拆分未修改任何选择器、声明值或顺序，未提交的工作树改动已随原片段保留。

| 目录 | 文件数 | 物理行数 | 最大文件 |
|---|---:|---:|---|
| `src/styles/`（`layer-order.css`） | 1 | 2 | `layer-order.css`（2 行） |
| `src/styles/shell/`（Token/基础、窗口骨架、模式、任务、快速添加） | 5 | 1,660 | `tokens-reset.css`（397 行） |
| `src/styles/panels/`（Agent、历史、设置、弹窗、Toast、导航、行动中心等） | 21 | 4,943 | `task-context-drawer.css`（423 行） |
| `src/styles/clipboard/`（智能剪贴板抽屉） | 9 | 2,869 | `clipboard-ocr-multitype.css`（419 行） |
| `src/styles/capsule/`（分类胶囊 v0.7、尾段与手机/桌面面板） | 28 | 7,297 | `capsule-app-grid.css`（438 行） |
| `src/styles/pages/`（规划中心、收集箱、文件暂存架、工作流、诊断、资源运行、dev workbench） | 22 | 6,364 | `shelf-cleanup-targets-lightbox.css`（441 行） |

校验：生成前以 PostCSS 按 `@import` 顺序展开并与拆分前逐节点比对，`equal true`（3,307 个归一化顶层节点、3,421 条规则、13,401 条声明同序一致，60 个 `base` 域文件 + 1 个顶层 `ui` 块 + 24 个未分层文件）。展开后首条规则为 `@layer base, theme, ui, menu;`，无残留 `@import`。字面值指标与拆分前一致（spacing / fontSize / radius / zIndex / btnOverride 未改值；`styles.css` 展开后 hex 142 / `!important` 7 / 定义变量 193）。16 个直接读取 `styles.css?raw` 的测试改由新增 `src/test/stylesCssSource.ts`（`readCssSource("src/styles.css")` 递归展开）；`styles-entry-scope.test.ts` 的 `readEntry` 改走 `readCssSource`；`scripts/style-assets.mjs` 的 `.panel-block` / `.toast` 指向实际域文件。定向验证：16 个测试文件中 14 个 / 411 项通过，`styles-themes.test.ts` 与 `styles-responsive-gutter.test.ts` 共 4 项既有失败（2 项 `--cap-iconbtn-face-hover` / `uiCss` 渐变令牌，2 项 `ShelfWorkspace` / `VaultPanel` JSX 类名归属其他任务，均与拆分无关）；`node scripts/style-assets.mjs`、`npx vite build`（exit 0，58.83s）与 `node scripts/check-entry-css.mjs`（CHECK-PASSED，19,061 条规则）均通过。`npx tsc --noEmit` 被其他任务在途的 `src/desktop-shell/panels/SearchPanel.tsx`（缺 `SEARCH_QUICK_ACTIONS`）与 `search-panel.test.tsx` 类型错误阻塞，未记为通过。

**2026-12-20 styles-resource.css 拆分结果（`src/styles-resource/`，按层与功能域）**：`styles-resource.css` 由 4,446 行 / 99,629B（633 条规则、2,381 条声明）翻转为 25 行 / 1,656B `@import` 聚合入口 + 18 个域文件（合计 4,465 行 / 96,458B），各域文件含 1 行 `/*! 来源 */` 文件头与原 `@layer` 包装，最大 `runtime-detail.css` 397 行，全部 < 400 行。`@layer base` 5 个域文件（base-overview / base-shell / base-charts / base-analysis / base-trends）+ `@layer ui` 13 个域文件（runtime-base + shell / overview-summary / overview-hero / overview-attention / overview-compact / disk-cleanup / disk-analysis / collapsible / memory / process / runtime-detail / responsive），入口导入顺序即原文件顺序。拆分未修改任何选择器、声明值或规则顺序；入口保持 `main.tsx` 与 `workspaceEntry.tsx` 的静态导入路径，未改变首屏加载口径（是否改动态导入仍属性能专项）。校验：按 `@import` 展开后与拆分前做 PostCSS 归一化比对 `equal true`（581 个去注释顶层节点；`base` 180 条规则 + 6 个 at-rule、`ui` 381 条规则 + 14 个 at-rule），hex 18 / `!important` 0 未变。`src/styles-responsive-gutter.test.ts` 中资源页选中态断言改走 `readCssSource("src/styles-resource.css")` 展开读取；`styles-entry-contract.test.ts` 保持通过。定向验证：`styles-responsive-gutter.test.ts` + `styles-entry-contract.test.ts` + `styles-entry-scope.test.ts` + `src/components/resource/` 共 8 个测试文件，127 项通过、2 项既有 JSX 类名失败（`ShelfWorkspace` / `VaultPanel`，属其他任务，与拆分无关）；`npx vite build`（exit 0，50.70s）与 `node scripts/check-entry-css.mjs`（CHECK-PASSED，19,061 条规则）均通过；`git diff --check` 通过；未做视觉走查。

#### 3.1.5 迁移顺序（2026-12-20 状态）

1. **冻结增量**：新代码只能写进对应功能域文件；不得以「先放这里」为由继续往 > 8KB 老文件追加新功能样式。
2. **已完成（2026-11-28）**：`widgets.css` 拆为 6 个功能文件；`styles-ui.css` 拆为 8 个功能文件、`styles-ui.css` 保留为聚合入口（规则文本只移动、六个入口导入位置不变）。两者均不再列为「未实施」。
3. **已完成（2026-12-13）**：`components/files/files.css` 拆为 `css/` 下 22 个域文件，`files.css` 保留 27 行 `@import` 聚合入口；导入顺序即原文件顺序，层叠优先级不变。规则文本经去注释、去空白后逐条一致（654 条）；11 处读取该文件的测试改走 `src/test/readCssSource.ts`（递归展开 `@import`）与 `src/test/filesCssSource.ts`，样式守卫与隔离桌面回归均按拆分后结构验收。
4. **已完成（2026-12-20）**：`workbench/creative/novel/novel.css`（3,256 行）与 `novelOverview.css`（1,446 行）拆为 `novel/css/` 下 21 个域文件，两个入口保留 17 / 14 行 `@import`；`workbench/creative/comic/comic.css`（2,666 行）拆为 `comic/css/` 下 14 个域文件，入口保留 19 行 `@import`；`components/clipboard/clipboard-page.css`（1,411 行）拆为 `clipboard/css/` 下 8 个域文件，入口保留 13 行 `@import`；`components/settings/settings-page.css`（1,056 行）拆为 `settings/css/` 下 10 个域文件，入口保留 15 行 `@import`；`workbench/creative/game/game-content.css`（1,829 行）拆为 `game/css/` 下 10 个域文件，入口保留 15 行 `@import`；`components/mobile/virtual-display.css`（1,882 行）拆为 `mobile/css/` 下 8 个域文件，入口保留 13 行 `@import`；`components/shelf/shelf-ui.css`（1,929 行）拆为 `shelf/css/` 下 10 个域文件，入口保留 15 行 `@import`；`components/notes/notes.css`（1,031 行）拆为 `notes/css/` 下 7 个域文件，入口保留 12 行 `@import`。只移动不改值（428 / 170 / 350 / 174 / 122 / 257 / 238 / 272 / 140 个顶层节点逐条一致），`ScenePlanningTree.styles.test.ts`、`comicResponsive.contract.test.ts`、`clipboard-page.nav.test.ts`、`ClipboardItemCard.test.tsx`、`styles-responsive-gutter.test.ts` 与 `styles-pages.test.ts` 改由 `readCssSource` 展开读取。`d1.css` / `workbench.css` / `ProjectWorkspacePanel.css` / `manuscript.css` 等有未提交改动的候选由当前任务所有者处理，避免覆盖。
5. **已完成（2026-12-20）**：全局 `styles.css`（23,029 行）拆为 `src/styles/` 下 85 个域文件 + `layer-order.css`，入口保留 91 行 `@import`；保留原 `base` 层、顶层 `ui` 段与未分层尾部的顺序。60 个 `base` 块按 `@import` 源序保持等价，逐节点与拆分前一致（3,307 个顶层节点 / 3,421 条规则 / 13,401 条声明）；直接读取 `styles.css?raw` 的测试、`styles-entry-scope.test.ts` 与 `scripts/style-assets.mjs` 已同步；受其他任务在途文件阻塞的类型检查与既有失败已记录在 §3.1.4。
6. **已完成（2026-12-20）**：`src/styles-resource.css`（4,446 行）拆为 `src/styles-resource/` 下 18 个域文件，入口保留 25 行 `@import`；保留原 `@layer base`（5 域）+ `@layer ui`（13 域）顺序，逐节点与拆分前一致（581 个去注释顶层节点 / 633 条规则 / 2,381 条声明）；`styles-responsive-gutter.test.ts` 改走 `readCssSource` 展开读取，静态导入与动态导入性能专项范围不变。
7. **仅建议（未立项）**：`workbench.css`、`d1.css`、`ProjectWorkspacePanel.css`、`manuscript.css` 等其余候选见 §3.1.4 状态列，按功能域可分且 owner 空闲时才立项；`settings-page.css` 已完成，不再列为候选。
8. **不建议**：`preview.css`（已是单一责任域）——不以「文件大」为唯一理由拆；`styles-resource.css` 已完成拆分，不再列为不建议。
9. **一次一个功能域**：每个拆分单独提交，先「只移动」后「再改值」；提交说明记录「原文件 + 行区间 → 新文件」。

#### 3.1.6 拆分验收

1. 受影响的组件/页面测试全部通过（至少覆盖该页主交互）。
2. 8 个样式守卫测试必须全部通过（见 §12）；本轮实跑存在 2 个与拆分无关的既有失败（Token 化后断言未同步），拆分验收时必须先清零或明确记录。
3. **视觉走查**：明/暗 × 两套预设 × 1440/1024/400/320，覆盖受影响页；仅单测通过不足以证明拆分未改变观感。
4. `npm run typecheck`；若被其他任务未提交文件阻塞，需在交付中注明文件与错误数，不伪报通过。

### 3.2 组件共置 CSS（有限例外，不逐组件拆）

`src/components/ui/` 下现有 **3 个组件共置 CSS**，由组件模块自己 `import`，而不是经 `styles-ui.css` 聚合：

| 文件 | 体量 | 导入方 | 责任 | Layer |
|---|---|---|---|---|
| `section-navigation.css` | 4,031B / 137 行 | `SectionTabs.tsx`、`SectionNavigation.tsx` | 导航轨道与项的共享视觉（沉降轨道 + raised 选中项 + accent 文字） | 未分层 |
| `tab-strip.css` | 2,480B / 79 行 | `useTabStrip.ts` | 横向 tab 滑动指示条（几何变量由 Hook 写入，属于动画层） | 未分层 |
| `workspace-state.css` | 2,259B / 100 行 | `WorkspaceState.tsx` | 状态块排版：block/inline 密度、tone 文字色、徽标 | 未分层 |

**允许共置的适用条件（须同时满足）**：

1. 视觉只服务**一个组件族**，没有第二个独立消费方；一旦被第二个功能域复用，必须上移 `styles-components.css` 或 `styles-ui/` 功能文件。
2. 样式与组件的**运行时几何或语义绑定**：如 `tab-strip.css` 依赖 `useTabStrip` 写入的 `--ui-tab-pill-*` 几何变量；`workspace-state.css` 依赖 `data-state/data-tone` 语义。
3. 不参与 portal/全局表面（菜单、对话框、浮层）的层级与不透明面规则；不声明或重排全局 `@layer`。
4. 文件头写清责任、作用域、层归属；类名带组件前缀（`.section-nav*`、`.ui-tab-pill`、`.ws-state*`），不得使用通用名。
5. 不新增 `:root` 颜色事实源；颜色只读语义 Token（布局/密度局部变量可带 fallback）。

**明确不逐组件拆**：默认仍按 §3.1「一个功能域一个文件」；`Select` / `Combobox` / `Dialog` / `DatePicker` 等继续共用 `styles-ui/` 功能文件与 `styles-components.css`，不得以「组件独立」为由新开第 4 个共置文件（需架构评审）。

**加载与验证后果**：共置 CSS 随组件模块进入使用方 chunk，**未分层且晚于全局层**，同特异性下会压过全局层；因此不能用它写跨页默认值，也不会被 `styles-entry-contract.test.ts` 覆盖（该测试只看入口静态 import）。组件级 Token 是否定义必须由组件测试或主题守卫补查——`workspace-state.css` 的 `--color-danger` 就是本轮发现的未定义引用（见 [18 §9.6](18-theme-token-and-webview-contract.md)）。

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

### 4.3 窗口与组件预览的静态导入链

`src/windowControlStyles.ts` 按 themes → flat → tokens → styles-ui 加载公共控件样式。契约测试用 TypeScript 语法树读取静态导入，核对共享模块的四条声明、各入口的完整顺序以及文件是否存在。

| 入口 | 样式导入顺序 |
|---|---|
| 主窗 | styles → 公共控件 → resource → workbench → global-search → components → pages → resizer |
| 工作台 | 同主窗，在 resource 和 workbench 之间加载 workspace.css |
| 快速捕获 / 通知 / 投屏工具栏 | 公共控件 → 各自的窗口样式 |
| 桌面微件 | 公共控件 → widgets-shell → card → elements → content → library → config → widgets-desktop |
| 右键菜单 / 标签提示 | themes → flat → 各自的窗口样式 |
| 组件库开发预览 | styles → 公共控件 → components |

新增窗口的接入流程见 [多 WebView 主题一致性](18-theme-token-and-webview-contract.md#10-多-webview-主题一致性)。

### 4.4 打包层事实

`vite.config.ts` 关闭了 CSS 拆分（`cssCodeSplit: false`），**八个窗口共享同一份打包 CSS**：任何无作用域的 `html` / `body` / `#root` 布局规则都会作用到主窗。历史故障是 tab-hint 页的 `#root{position:absolute;display:flex}` 把主窗 `.dock-window` 压成 0 宽。守卫分两层：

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

`styles-resource.css`（25 行 `@import` 聚合入口 + `src/styles-resource/` 下 18 个域文件，2026-12-20 拆分；原单文件 99.6KB / 4,446 行）是资源管理页唯一入口，域文件分别用 `@layer base`（5 个：基础结构、图表基元、分析/存储/清理默认值）与 `@layer ui`（13 个：功能运行与页面级布局/响应式）包装；所有选择器限定 `.resource-page` / `.resource-cleaning`，不泄漏到设置页或其他页面。颜色走语义 Token。**[源码]**

**与按需加载口径的偏差（已知）**：`styles-resource.css` 及其 18 个域文件仍由 `main.tsx` 与 `workspaceEntry.tsx` **静态导入**，因此资源页样式不随页面 chunk 动态加载，而是进入主窗/工作台首屏 CSS。拆分不改变静态导入总量（域文件合计 96,458B）；是否改为动态导入属于性能专项，需单独评估首屏收益与层叠顺序（改成动态后，资源规则会变成未分层且晚于 pages）——本轮不修改，登记为待决策。**[源码][待验证：首屏体积收益]**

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
| P2 | **文件粒度与职责不符**：114 个 CSS 中 69 个 > 8KB（2,195,659B，占 91%），`files.css` 106KB/4,695 行、`workbench.css` 95KB/3,313 行、`novel.css` 73KB 等单文件承载多个功能域 | §3.1.4 审计 | 按 §3.1.5 状态推进；微件 6 文件与 `styles-ui` 8 文件**已完成**，其余「仅建议」，不单凭大小拆 |
| P2 | `styles-resource.css` 及其 18 个域文件静态导入（域文件合计约 96.5KB），与「页面 CSS 按需加载」的通用口径不一致 | `src/main.tsx` L15、`workspaceEntry.tsx` | 需性能专项评估，非本轮范围 |
| P2（已修复 2026-11-28） | 入口契约测试原先未锁 `styles-resource.css` / `styles-resizer.css` 的存在与位置 | `styles-entry-contract.test.ts` | 已补 required + 顺序断言（`ui → resource → components → pages → resizer`） |
| P2（已修复 2026-11-29） | 桌面微件实际静态导入 6 个功能 CSS，但契约只要求 `widgets-desktop.css`；旧断言用字符串匹配，注释掉的 import 也能通过 | `src/widgets/main.tsx` L18–L24 | 契约改为真实 import 解析 + 6 文件存在/顺序断言，见 §4.3 |
| P2 | 全仓 CSS 仍有 1,165 处 hex（全局层 845、页面/业务 CSS 320）与 40 处裸数字 `z-index`（`styles.css` 17、`files.css` 6、`bootSplashCss.css` 4、`workbench.css` 3，其余 10） | 正则统计（`#[0-9a-f]{3,8}` / `z-index:\s*[0-9]`） | 历史兼容层，删除需逐项确认引用；新代码不得继续增加 |
| P2 | 页面私有颜色 Token 与 v1.0 语义并存（如 `--clip-detail-face` 固定白/深值） | `src/styles/shell/tokens-reset.css` L19（原 `styles.css` L19） | 见 [14 §25](14-enterprise-design-system.md) 迁移清单 |
| P2 | 组件共置 CSS 使用未定义 Token：`workspace-state.css` 的 `var(--color-danger)`、`section-navigation.css` 的 `var(--text-disabled)` 全仓无定义 | `src/components/ui/workspace-state.css` L75、`section-navigation.css` L81 | 声明被静默丢弃；按 §3.2 由组件测试/主题守卫补查，登记见 [18 §9.6](18-theme-token-and-webview-contract.md) |
| P3 | `styles.css` 展开后内含一段顶层 `@layer ui`（历史卡 hover），文件与层不是一一对应 | `src/styles/panels/history-ui-layer.css`（原 `styles.css` L2609–L2617） | 属有意修正，拆分时保持独立顶层 ui 层，阅读时勿误判 |
| P3 | `styles-flat.css` 仍有 168 处 hex、1 处 `!important`，与「flat 只用语义 Token」的自述不完全一致 | 正则统计 | 多为颜色值本体，属该层职责；不代表可继续新增 |
| 观察 | `styles-themes.css` 与 `styles-tokens.css` 都定义了部分同名变量 | 两文件各 119 / 369 个唯一变量 | 层序保证 tokens 生效；修改时必须成对核对，避免「改了 theme 却没生效」 |

以上均**未修改**，仅登记；处置建议见 [21 治理](21-style-component-governance.md) §9。

## 12. 测试与守卫

| 测试 | 保护什么 | 方式 |
|---|---|---|
| `src/styles-entry-contract.test.ts` | 共享控件四层、八个窗口及组件预览的完整导入顺序 | TypeScript 语法树与文件存在性检查 |
| `src/styles-entry-scope.test.ts` | 裸根选择器不得声明布局属性；tab-hint 规则必须带页面作用域 | 解析 CSS 规则（结构级断言） |
| `src/styles-themes.test.ts`（63.4KB，最大） | 四套预设变量同名同层、深色不沿用浅色底、菜单/弹窗面不透明、玻璃约束、选中态、焦点环、输入光标、组件层不接管内嵌输入 | 读 CSS 文本 + 变量解析 |
| `src/styles-flat.test.ts` | flat 层序、圆角/描边/阴影独立 Token、旧材质选择器不再写内高光、560 窄窗边界 | 文本 + 结构断言 |
| `src/styles-dialog.test.ts` | 弹窗阴影不留外环/inset、遮罩不模糊、旧 `.modal` 同源、面板不画焦点环、大弹窗宽度落点 | 文本断言 |
| `src/styles-pages.test.ts` | pages 只保留静态适配、无动态页面选择器；分栏/任务/设置卡面归位 | 文本断言 |
| `src/styles-focus-and-accent.test.ts` | 对比度（状态色、三级文字、accent、主按钮渐变）、焦点环 Token、高对比度层位、极限宽度 | 计算对比度 + 文本断言 |
| `src/styles-page-scroll.test.ts` | 页面滚动骨架（page-fill / page-scroll）、吸顶标签、开发工作台滚动终点 | 文本断言 |
| `scripts/check-entry-css.mjs` | dist 产物上的裸根复查 | 构建后脚本 |

8 个样式守卫文件源码共 139 个 `it()` 声明；入口循环参数化后实际执行 144 个用例。本轮实跑：`styles-entry-contract` 10/10、`styles-entry-scope` + `styles-flat` + `styles-pages` + `styles-focus-and-accent` 54 个中 53 通过、`styles-themes` + `styles-dialog` 74 个中 73 通过；**2 个失败为既有守卫与 Token 化改造不同步**（`styles-pages.test.ts` 仍断言 `padding: 10px`、`styles-themes.test.ts` 仍断言 `padding: 2px 4px 2px 7px`，对应 CSS 已改为等值 Token），与本次文档/契约改动无关，未在本任务修复。已知缺口（如实记录）：多数守卫是**源码文本/结构断言**，不渲染真实浏览器；主题与布局的最终观感仍依赖 `scripts/serve-preview.mjs` 视觉走查与真机验收（见 [ACCEPTANCE_ROUTING](../ACCEPTANCE_ROUTING.md)）。**[测试][待验证：未做视觉走查]**

## 13. 变更记录

- 2026-11-28：建立本文；确认 layer 追加顺序、六入口导入链、动态 chunk 归位规则、resizer/resource 隔离与守卫覆盖；登记 6 项已知风险。
- 2026-11-28（后续）：补齐入口契约对 `styles-resource.css` / `styles-resizer.css` 的存在与顺序断言，17 §11 首条与 §12 已同步。
- 2026-11-28（粒度）：新增 §3.1「CSS 文件粒度与归属」——归属矩阵、7 条硬规则、拆分阈值、现状审计、拆分候选与迁移/验收顺序。
- 2026-11-28（功能域口径）：§3.1 明确「按功能域一个文件」——弹窗 / 下拉 / 表单 / 日期等；同域多个组件共用一个文件，不为单个组件单独开 CSS。微件 6 文件试点符合该口径。
- 2026-11-28（styles-ui 拆分）：`styles-ui.css` 49.8KB / 1782 行拆为 `src/styles-ui/` 下 8 个功能文件，聚合入口只做 `@import`；245 条规则条目与拆分前一致，173 个样式/拖拽用例通过；Rust 公共路径覆盖 `styles-ui/` 目录并新增单测通过；未做视觉走查。
- 2026-11-28（粒度试点）：`widgets.css`（29.7KB / 1428 行）拆为 6 个功能文件；两个导入点保持原顺序，规则文本逐字符一致，44 用例通过；未做视觉走查。
- 2026-11-29（第二轮复核）：按当前工作树重算全部体量/行数/规则块；新增 §3.2 组件共置 CSS 适用条件；§4.3 改为真实 import 解析并登记微件 6 个功能 CSS；拆分候选改为「已完成 / 仅建议 / 不建议」状态列并补 `workbench.css`；§11 更新 hex、裸 z-index、组件共置未定义 Token；§12 同步测试方式与用例数。
- 2026-12-20（`styles-resource.css` 拆分）：4,446 行 / 99,629B 拆为 25 行 `@import` 入口 + `src/styles-resource/` 下 18 个域文件（`@layer base` 5 域 + `@layer ui` 13 域），最大 397 行；逐节点比对 `equal true`，静态导入路径与层叠语义不变；`styles-responsive-gutter.test.ts` 改走 `readCssSource` 展开读取，架构文档同步。
