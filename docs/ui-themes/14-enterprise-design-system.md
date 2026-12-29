# TaskDock 企业级 Design System v1.0

> 2026-11-20 · 全局 UI 视觉升级设计规范与落地记录
> 适用范围：Tauri 2 桌面端全部窗口（主窗、开发工作台、文件工作区、捕获、通知、工具栏）。
> 本文是设计约束与实现事实的记录，不替代 `01-design-spec.md` 的历史材质规范；
> 两者冲突时，以本文的语义 Token 与新组件层为准，旧预设章节保留为历史参考。

## 1. 设计定位与边界

TaskDock 的气质是「安静、可信、可长时间工作的桌面中枢」，参考 Linear / Notion / Stripe Dashboard 的信息层级，而不是传统后台模板。

- **要**：白色或深色实体卡片、1px 中性边框、极轻阴影、清晰字号层级、一个品牌色只用在关键动作与选中态。
- **不要**：全屏紫色/紫色渐变、所有卡片套同一圆角+阴影+强调色、大面积半透明模糊、靠装饰制造「高级感」、只换颜色不改结构。
- **优先级**：可读性 > 一致性 > 品牌感 > 装饰性。任何材质、动画、渐变都不得牺牲文字对比与操作命中。

## 2. 色彩系统

### 2.1 中性色（Slate）

| 语义 | 浅色 | 深色 | 用途 |
|---|---|---|---|
| `--color-bg-app` | `#F5F7FA` | `#0F172A` | 窗口/页面底色 |
| `--color-bg-sidebar` | `#F8FAFC` | `#0B1220` | 导航/筛选侧栏 |
| `--color-bg-surface` | `#FFFFFF` | `#162032` | 卡片、弹窗、工具栏 |
| `--color-bg-surface-secondary` | `#F8FAFC` | `#1B2639` | 卡中卡、输入底、次级面 |
| `--color-bg-hover` | `#F1F5F9` | `#223047` | hover / 轻选中 |
| `--color-border-default` | `#E2E8F0` | `#2A3648` | 1px 分隔与卡片边 |
| `--color-text-primary` | `#111827` | `#E5EAF3` | 标题、正文主信息 |
| `--color-text-secondary` | `#475569` | `#A8B4C7` | 说明、次级信息 |
| `--color-text-muted` | `#64748B` | `#7C8AA3` | 辅助、占位、时间 |

### 2.2 品牌色（Indigo）

| 语义 | 浅色 | 深色 | 用途 |
|---|---|---|---|
| `--color-brand` | `#4F46E5` | `#818CF8` | 选中、链接、焦点环 |
| `--color-brand-hover` | `#4338CA` | `#A5B4FC` | hover |
| `--color-brand-subtle` | `#EEF2FF` | `#1E2A4A` | 轻选中底、图标底 |
| `--color-brand-text` | `#3730A3` | `#C7D2FE` | 品牌底上的文字 |

### 2.3 状态色

| 语义 | 前景 | 浅底 | 使用 |
|---|---|---|---|
| success | `#15803D` | `#F0FDF4` | 完成、在线、健康 |
| warning | `#B45309` | `#FFFBEB` | 等待、注意、临近 |
| error | `#B91C1C` | `#FEF2F2` | 失败、危险、删除 |
| info | `#1D4ED8` | `#EFF6FF` | 运行中、提示 |
| neutral | `#475569` | `#F1F5F9` | 默认徽标、未知 |

规则：状态色只表达状态，不用于装饰；同一屏内最多一个高饱和状态面。危险确认弹窗的最终按钮允许实心红，列表里的危险动作仍用描边/幽灵样式。

## 3. Token 三层结构

实现文件：`src/styles-tokens.css`，声明在 `@layer tokens`，加载顺序在 `styles.css` / `styles-themes.css` / `styles-flat.css` 之后、页面 CSS 之前。

1. **Primitive**：`--ds-slate-*`、`--ds-indigo-*`、`--ds-red-*` 等原始色阶与尺寸，不直接被业务引用。
2. **Semantic**：`--color-*`、`--radius-*`、`--elev-*`、`--space-*`、`--font-size-*`。业务只读这一层。
3. **Component**：`--btn-*`、`--input-*`、`--card-*`、`--rail-*`、`--menu-*`、`--badge-*`。组件层只读这一层，或从 Semantic 派生。

旧 Token（`--surface-*` / `--text-*` / `--accent-*` / `--card-*` / `--rail-*` / `--menu-*` / `--status-*`）全部保留为**别名**，指向新语义 Token。这样未迁移页面不需要一次性重写，也不会出现两套取值。

## 4. 字体与字号层级

| 层级 | 字号/字重 | 行高 | 使用 |
|---|---|---|---|
| Page title | 24px / 650 | 1.28 | 页面标题，每屏唯一 |
| Section title | 18px / 600 | 1.4 | 大区块/面板标题 |
| Card title | 15px / 600 | 1.4 | 卡片标题 |
| Group title（分区/分组标题） | 13px / 700 | 1.4 | 紧凑面板内承载一组内容的标题：速览分区、目录分区、路线图分组、网址分组；必须比下属条目主文更醒目 |
| Body | 14px / 400-500 | 1.55 | 正文、列表主信息 |
| Secondary | 13px / 400 | 1.5 | 说明、副标题 |
| Caption | 12px / 400-500 | 1.45 | 时间、计数、辅助标签 |
| Micro | 11px / 500 | 1.4 | 极小徽标、快捷键提示 |

**层级规则（所有页面与面板通用）**

- 视觉强度必须按「页面/面板标题 → 区块标题 → 卡片标题 → 分区/分组标题 → 条目主文 → 说明/计数」递减；同级元素保持一致。
- **任何带下属内容的标题至少要比它归属的内容更显眼**：字重更高、颜色更实或字号更大，三者至少占其一；分区/分组标题统一用 `Group title`（13px/700/主文字 `--text-primary`），不得退到 `Micro/Caption` 后用灰色小字充当标题。
- 计数、时间、状态等附属信息用 `Caption/Micro` 与次要文字色，不能和标题同字重同颜色。
- 新页面/组件优先挂全局角色类 `.ui-heading .ui-heading--page|section|card|group`（`src/styles-ui/primitives.css`），或直接引用 `styles-tokens.css` 的 `--font-size-* / --line-height-* / --font-weight-*` 语义 Token；禁止在局部另造字号/字重组合。守卫：`src/lib/typographyHierarchy.test.ts`、`src/lib/capsuleUiSpec.test.ts`。

字体栈保持系统 UI 字体：`"Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif`。中文回退到系统字体，不引入网络字体。数字/构建号使用 `tabular-nums`，避免跳动。

存量补档（2026-11-28）：`--font-size-10 / 10-5 / 11-5 / 12-5` 对应 10 / 10.5 / 11.5 / 12.5px，只用于收敛历史紧凑标签和半像素字号，不属于语义层级；新界面仍只从 Page title…Group title / Micro 选档，不得再新增数值档。

## 5. 间距

基础刻度 4px：`--space-1:4px`、`2:8px`、`3:12px`、`4:16px`、`5:20px`、`6:24px`、`7:28px`、`8:32px`。

- 半档 `--space-1-5:6px`、`--space-2-5:10px`、`--space-3-5:14px` 只用于收敛存量 6/10/14px（2026-11-28 补档）；新布局只用整档 1…8，避免 4px 节奏被稀释。

- 页面左右安全边距：桌面 24px，窄窗 16px。
- 卡片内边距：`16px 18px`；紧凑列表卡 `12px 14px`。
- 卡片之间：14px（网格 gap），不低于 12px。
- 标题与内容：12px；内容与操作：10–12px。
- 表单行：12px；按钮组：8px。

> **2026-12-05 实现落点**：全局 `--page-pad-x` 为 24（窄窗 16）、`--card-gap`/`--layout-gap` 为 14、卡片内距 16/18；共享 `DataCard`、项目概览统计卡、首页上下留白和按钮/芯片横向内距已按本表收口。历史页面里的 2/3/5/7px 属于图标内衬、描边或既有微调，不等同于内容块间距。

## 6. 圆角与阴影

| Token | 值 | 用途 |
|---|---|---|
| `--radius-xs` | 6px | 小标签、图标底 |
| `--radius-sm` | 8px | 输入、按钮、菜单项 |
| `--radius-md` | 10px | 弹层、浮层 |
| `--radius-lg` | 12px | 卡片、区块 |
| `--radius-4 / 5 / 7 / 9` | 4 / 5 / 7 / 9px | 存量补档（2026-11-28）：只用于收敛历史微圆角，新组件仍从 xs 起选档 |
| `--radius-card` | 12px | 卡片默认 |
| `--radius-dialog` | 12px | 模态弹窗（与卡片同档，模态不单独放大） |
| `--radius-pill` | 999px | 胶囊标签 |

阴影只做层次提示，不做装饰：

- `--elev-1`: `0 1px 2px rgba(15,23,42,.04)` — 卡片 hover/浮层静置。
- `--elev-2`: `0 4px 12px rgba(15,23,42,.10)` — 菜单、popover。
- `--elev-3`: `0 12px 32px rgba(15,23,42,.18)` — 模态。
- `--elev-4`: `0 24px 64px rgba(15,23,42,.24)` — 顶层浮层/命令面板。
- 卡片默认只用 1px 边框，不叠重阴影；禁止「每张卡都浮起来」。

## 7. 按钮

实现：`src/styles-components.css` 的 `.btn` / `.icon-btn`。

| 类型 | 高度 | 视觉 | 使用 |
|---|---|---|---|
| Primary | 32px（sm 28 / lg 36） | 品牌实心、白字、8px 圆角 | 每屏一个主动作 |
| Secondary | 32px | 白底、1px 边框、次级文字 | 常规动作 |
| Ghost | 32px | 透明、hover 浅底 | 卡片内轻动作 |
| Danger | 32px | 白底红边红字 | 列表内删除/停止 |
| Danger solid | 32px | 实心红、白字 | 确认弹窗最终确认 |
| Icon | 28/24px | 透明方块、hover 浅底 | 工具栏、卡片操作 |

规则：同一操作区不超过一个 Primary；图标按钮必须有 `aria-label` 与 `data-tip`；禁用态用显式颜色，不用 `opacity` 整体变灰；按钮文字不换行，窄窗用图标或收纳到菜单。

### 7.1 按钮原语与状态（R2）

普通页面使用 `src/styles-components.css` 的 `.btn` 族；已有工作区控件使用 `src/workspace/workspace.css` 的 `.ws-btn` 族。两族共用公共状态 Token 和可见键盘焦点，不合并现有原语，不另建第三套，也不在页面局部 CSS 重写按钮表面。

| 语义 | 普通页面 | 工作区 | 选择依据 |
|---|---|---|---|
| Secondary | `.btn` | `.ws-btn` | 常规次操作，如刷新、清除；保持中性表面和边框。 |
| Primary | `.btn.primary` | `.ws-btn.ws-btn-primary` | 同一操作区的唯一主动作；不因需要更醒目就提升辅助操作。 |
| Ghost / Quiet | `.btn.ghost` | `.ws-btn.ws-btn-quiet` | 非主动作的轻量入口；普通静止态透明，悬停与实际按下仍有反馈。 |

- Ghost / Quiet 只弱化普通操作，不抹掉真实切换选中、菜单展开或危险操作的反馈。切换和展开由控件的真实状态驱动，按适用语义保留 `aria-pressed`、`aria-expanded` 等属性；持续选中或打开不是 CSS 瞬时 `:active`。危险操作继续使用已登记的危险变体，不借普通淡色隐藏风险。
- 所有按钮保持共享的 `:focus-visible` 焦点环；透明底、悬停、按下或已选状态不能盖住键盘焦点。禁用反馈与实际禁用同步，不能只改颜色。调用方只管布局、尺寸变体和业务状态，不为单页添加第二条焦点环。

## 8. 输入与选择器

- 文本输入统一 32px 高、8px 圆角、1px 边框、12px 左右内边距；textarea 8/10px。
- 聚焦：`0 0 0 1px var(--color-brand), 0 0 0 3px rgba(79,70,229,.14)`，不使用外发光。
- 错误：边框 `--color-error-border`，下方 12px 错误文案，禁止只靠红色。
- Select / Combobox / DatePicker 共用 `.ui-select-trigger` 高度与边框；禁用态保留文字对比。
- 搜索框统一放大镜图标 + 占位文案；全局搜索使用命令面板，不在页面里重复造搜索。

## 9. 卡片

- 白/深色实心面，1px 中性边框，12px 圆角，`padding:16px 18px`。
- 卡片标题 15px/600，右侧最多一个次级动作或计数；标题与内容间距 12px。
- 一张页面里允许三种层次：页面底（app）、工作区面（surface）、卡中卡（surface-secondary）。不允许第四种近似白。
- 禁止所有卡片同阴影、同强调色；状态卡用左侧 2px 色条或小徽标，不整卡染色。

## 10. 导航

- 工作台导航默认 200px，可拖拽 72–320；低于名称所需宽度收成 72px 图标轨；选中项用 `--color-brand-subtle` 底 + `--color-brand-text` 字，不使用整行紫色实心。
- 行高 40px；图标 18px，文字 13px；分组标题 11px/500，颜色 `--color-text-muted`。
- 图标轨宽 72px（2026-11-20 从 96 收紧）：图标水平垂直居中，手柄与 × 为行内浮层、悬停才显现；分组标题压成 1px 分隔线；名称由 tooltip 补足。
- 窄窗 ≤560px 固定 72px 图标轨，隐藏拖拽热区；名称由 tooltip 补足。
- 页面内筛选栏使用 `--color-bg-sidebar`，与主内容用 1px 边框分隔；不铺渐变。

## 11. 顶部工具栏

- 高度 48px，实色 `--color-bg-surface`，底部 1px 边框；不使用半透明+模糊。
- 左侧品牌/项目选择，中央全局搜索，右侧主动作 + 工具图标 + 窗口控制。
- 主要动作用 Primary，工具图标 Ghost；同一行不超过一个高饱和块。
- 窄窗隐藏非必要工具，项目选择折到第二行；不允许横向滚动。

## 12. 弹窗与浮层

模态弹窗是**2D 平面卡片**，不是漂浮的立体物体。层级只由「1px 描边 + 两层小范围投影」表达：

| 维度 | Token / 取值 | 说明 |
|---|---|---|
| 表面 | `--dialog-face` | 实色（浅色 `#ffffff` / 深色 `--color-bg-elevated`），不用渐变、不用内高光 |
| 描边 | `--dialog-border` + `1px` | 浅色 `--color-border-default`，深色 `--color-border-strong`（暗底上细边看不见，需上一档） |
| 圆角 | `--radius-dialog`（12px） | 与卡片同档；更大的圆角会把平面容器读成悬浮卡片 |
| 投影 | `--dialog-shadow` | 浅色 `0 6px 20px rgba(20,30,50,.10)` + `0 2px 4px rgba(20,30,50,.05)`；深色换黑底同结构，不复制浅色阴影 |
| 遮罩 | `--dialog-scrim` | 浅色 `rgba(15,23,42,.30)` / 深色 `rgba(2,6,23,.52)`；不用 `backdrop-filter` |

硬性约束：

- **描边只画一次**：`border` 已经是完整描边，`box-shadow` 里不得再带 `0 0 0 1px` 外环——两条同心线读成「双层壳」，浅色下外环还比遮罩更亮，就是那圈「白色边框」。
- **阴影只服务层级**：禁止 30–60px 级环境光晕，禁止 inset 内阴影，禁止多层不同角度叠加伪造凸起；需要更「重」的层级时先看是不是重复阴影，而不是继续调高透明度。
- **遮罩与阴影是两件事**：遮罩负责压暗背景，阴影负责区分层级；不允许用遮罩的加深来代替阴影，也不允许删掉遮罩。
- **面板不画焦点环**：`.ui-dialog` / `.modal` 是 `tabIndex=-1` 的焦点容器，全局 `:focus-visible` 的 2px 品牌描边会在 border 之外叠出第三层同心边；焦点可见性由弹窗内真实控件承担。
- **大弹窗的宽度写在面板上**：给遮罩（`.ui-dialog-mask`）写 `width` 会让背景只暗掉窗口的一条，遮罩必须铺满视口（`inset: 0`）。
- 危险操作靠 `--color-error` 的文字与实心红按钮表达，**不靠加重阴影**；危险确认框默认焦点在「取消」，`dismissOnScrim=false`。
- 统一由 `Dialog` / `ConfirmDialog`（`src/components/ui/Dialog.tsx`）承载；旧族 `.modal`（AppPicker / WorkspaceLauncher）消费同一套 `--dialog-*`，不另写表面与阴影。
- 菜单/popover：`--radius-md`、`--menu-shadow`、1px 边框；菜单项 32px 高、8px 圆角；危险项红色文字 + 红色图标。
- 所有弹层接入 `overlayStack`，一次 Escape 只关一层；焦点进入弹层、关闭后回到触发控件。
- 位置统一由 `Popover` / `PointerMenu` 计算，禁止页面自己写 `getBoundingClientRect` 修边。

回归守卫：`src/styles-dialog.test.ts`（阴影层数/模糊上限/无外环、`.ui-dialog` 与 `.modal` 同源、面板无焦点环、大弹窗宽度落点）。

### 12.1 一个任务只保留一个主弹层

遵循[页面内编辑优先 §2.5](08-interaction-spec.md)：简单确认或短信息确需阻断交互时用单层 `Dialog`，已有弹层内的简单提示就地展示。详情中的补充信息、长文和 AI 提示词在原容器内切换视图；简单属性优先就地编辑；新增与来源相关的批注、证据和迭代操作优先复用右侧检查器，保持原对象可见，窄窗才用响应式抽屉。复杂编辑、长时间或多步骤任务进入独立页面或工作区。不要在弹窗里再开弹窗、从抽屉叠加第二层模态，或用多个遮罩和关闭按钮模拟返回。

- **返回与关闭不同。** 保持同一外框、标题栏和操作栏，返回恢复原对象、输入、选项、滚动和触发控件焦点，不重复请求已加载内容；关闭退出整个容器，焦点交还页面入口。加载、失败和重试在当前视图内处理。
- **一次只处理一层。** 复用公共弹层栈与焦点管理。打开或切换后焦点落在可见控件，Tab / Shift+Tab 只在当前模态内循环；隐藏内容不得抢焦点。Escape 先关闭活动子菜单，否则只执行顶层既定的返回或关闭动作；输入法组合期间不得连带退出。遮罩是否允许关闭要明确，不得丢失未保存内容。
- **危险操作是窄例外。** 优先在原上下文内确认。抽屉内仍用就地确认；其他场景只有确需防误触的短暂、单一危险决定才可经评估使用轻量二次确认；默认聚焦取消，遮罩不可关闭，Escape 只撤销本次确认，退出恢复原状态和焦点。按钮遵循[弹层使用规范 §6 第 9 项](21-style-component-governance.md)：执行在前、取消在同组最右，DOM、视觉和 Tab 顺序一致。
- **滚动与窄窗。** 模态打开时背景不可滚动；锁定由宿主统一管理，最末层关闭后恢复。正文在剩余高度内独立滚动，标题和操作栏始终可达。检查窄窗、宽窗及跨断点缩放，确保长文不裁切、外框不跳变、无重复遮罩或双滚动。

## 13. 状态标签、徽标与优先级

- Badge 默认中性：`--color-neutral-bg` 底、`--color-neutral-text` 字、1px 边框；语义变体 success/warning/error/info 只换色，不换尺寸。
- 高度 20px，12px 字，6px 圆角；计数徽标可用 pill。
- 优先级 P0/P1/P2 使用 `priority-tag`：P0 红、P1 橙、P2 蓝；只标记文字，不做整行底色。
- 状态必须同时有文字或图标，不能只靠颜色区分。

## 14. 表格与列表

- 列表行高 44–52px；主信息 14px，次信息 12px muted；行间用 1px 分隔，不用斑马纹。
- 行 hover 用 `--color-bg-hover`；选中用 `--color-bg-selected` + 左侧 2px 品牌条；不要整行品牌色。
- 业务行的交互态统一走 `styles-components.css` 的 `.ui-list-row`（hover / active / selected / focus-visible / disabled 一套），页面只挂类，几何用 `--ui-row-min-height`、`--ui-row-gap`、`--ui-row-pad-x` 覆盖；不再逐页复制行状态声明。
- 列头 12px/600，`--color-text-muted`；数字右对齐、`tabular-nums`。
- 空列表给出「下一步动作」，不是只写“暂无数据”。

## 15. 交互状态

- Hover：背景提升一阶，150ms；不缩放、不位移。
- Active/Pressed：颜色再深一阶，允许 1px 内阴影；不用弹跳。
- Focus-visible：品牌色 1px + 3px 外环，键盘可达。
- Loading：按钮内 13px spinner，保留原宽度；列表用骨架或明确进度，不无限 shimmer。
- Disabled：显式 `--color-text-disabled` + `--color-bg-disabled`，鼠标 `not-allowed`。
- 动效尊重 `prefers-reduced-motion`；弹层 120–160ms，不做大面积视差。

### 15.1 骨架屏几何与数据切换（2026-12-02）

骨架屏只替换内容，不改变几何；从骨架切到真实数据时页面不得跳动。

- **占位与真实同构**：占位块的数量、列数、宽高、外边距、内边距、圆角与真实卡片/行一致；行高、卡高引用真实组件同一套 Token，不写「看起来差不多」的近似值。
- **零跳动**：切换后首屏首块的 y 坐标、可见区块的 x/y/w/h、容器高度与滚动位置都不变；后到内容只能向下生长，不能把已显示内容顶走。
- **文本按上限预留**：标题按单行，说明按允许的最多行数（`-webkit-line-clamp` 与 `overflow:hidden` 同声明）预留固定行高，数据到位只换文字，不撑高或缩矮卡片。
- **不足一屏不收缩**：数据少于一屏时容器保持骨架已占的最低高度；空态、错误态复用同一几何，避免状态切换时下方元素上移。
- **验收**：同一窗口尺寸与主题下分别截取骨架态、数据态，逐区块测量外框 x/y/w/h，偏差必须为 0，并确认滚动条与首屏首行位置不变；不以「肉眼接近」代替测量。

已知差距（2026-12-02 复核）：`DataCard` 加载态的 `.ui-data-card__skeleton` 高 `--space-4`（16px）、宽 40%，而真实数值行是 `--font-size-section-title` 18px × `line-height` 1.25 = 22.5px、满宽；切换时卡片高度变化 6.5px。该组件在修复前不满足本节。

## 16. 亮暗主题

- 主题由 `html[data-theme="light|dark"]` 驱动；两套 Semantic Token 必须同名、同层级。
- 深色不是简单反色：页面底 `#0F172A`、侧栏 `#0B1220`、卡面 `#162032`，边框 `#2A3648`；品牌色提亮到 `#818CF8`，按钮主色 `#6366F1`。
- 暗色下禁止使用固定白纸色（如预设预览内部的小卡片）；预览、缩略图也必须走语义面。
- 主题切换后所有页面、弹窗、菜单、空态必须同步，不允许残留浅色块。

## 17. 空态与错误态

- 空态：一个 40–56px 中性图标/插画，标题 15px/600，说明 13px muted，最多一个主行动。
- 空态原语（`.empty-state / .empty-icon / .empty-title / .empty-hint / .empty-action`）只在 `styles.css`「空状态」段定义一次，组件入口是 `src/components/ui/EmptyState.tsx`；`styles-themes.css` 不得再写同名副本（层序差异会让实际值取决于加载顺序）。
- 需要多段说明、次操作或错误块时，用 `EmptyState` 的 `children`（追加在标准插槽之后），`role`/`testId` 落到根节点；不要为多一个按钮另写一套空态 DOM。
- 错误态：左侧 2px 错误条或 `role=alert` 行，标题说清“发生了什么”，正文说清“下一步”；提供重试/返回，不暴露内部路径与堆栈。
- 破坏性确认：标题明确对象与后果，正文说明不可逆影响；默认焦点在“取消”，最终按钮实心红。

## 18. 响应式

断点以窗口内容宽度为准，优先容器查询：

| 宽度 | 行为 |
|---|---|
| ≥1280 | 导航 200–320px，详情栏 304px，卡片 2–3 列 |
| 1024–1279 | 收起详情栏，导航保留文字，卡片 2 列 |
| 561–1023 | 导航可缩，卡片 1–2 列，工具栏收纳次要图标 |
| ≤560 | 导航固定 72px 图标轨，详情栏隐藏，卡片单列 |
| ≤420 | 任务候选行改为标题一行、按钮下一行；表单全宽；页面边距 16px |
| 320 | 不出现横向滚动；标题不逐字换行；关键动作仍可点 |

已实现：`WorkbenchShell` 在 `window.innerWidth <= 560` 时使用 `WORKBENCH_NAV_WIDTH_RAIL` 渲染宽度，不写回用户偏好；任务页窄窗单列由**命名容器查询** `@container wb-content (max-width:560px)` 触发（同块内所有规则共用一个尺寸依据；无名查询会因 `.tab-content` 的 10px padding 让自身与后代规则切换点错位 20px，2026-11-21 修复）；主窗无 wb-content 容器，由 `@media 640` 按视口兜底；开发工作台候选任务行在 ≤420px 换行。

## 19. 无障碍

- 文字对比：主文字 ≥ 7:1，次级 ≥ 4.5:1，muted ≥ 4.5:1（暗色同样校验）。
- 图标按钮必须有 `aria-label`；装饰图标 `aria-hidden`。
- 键盘：Tab 顺序与视觉顺序一致；Escape 关一层；菜单支持方向键；焦点环不可被 `outline:none` 清除。
- 状态变化用 `role=status` / `role=alert`；错误文案与控件通过 `aria-describedby` 关联。
- 触控目标 ≥ 28×28（桌面）/ 44×44（移动端胶囊）；不依赖 hover 才能完成操作。

## 20. 页面落地矩阵

| 区域 | 本轮落地 | 说明 |
|---|---|---|
| 工作台外壳 | 完成 | 顶栏实白、页面标题 24、卡片 15、侧栏/详情栏、窄窗图标轨 |
| 开发工作台 | 完成 | 双列卡面、任务候选行、交接表单、空态 |
| 工作台首页 | 完成 | 今日重点、Agent 状态、资源概览、快捷操作 |
| 工作空间 | 完成 | 项目卡、进度、活动列表、按钮/输入对齐 |
| 任务 | 完成 | 左栏整列卡面、筛选、列表、优先级、窄窗单列 |
| Agent | 完成 | 左栏统计/导航、树行中性化、关注态 2px 色条 |
| 应用 | 完成 | 工作区分栏卡面、分类栏、组合场景、卡片菜单 |
| 文件工作区 | 完成 | 顶栏标签、空态、侧栏、深色表面 |
| 剪贴板 | Token 对齐 | 卡片/筛选/类型徽标继承新语义；页面结构未重排 |
| 设置 | 完成 | 设置导航卡、内容卡、分组、预设预览暗色适配 |
| 其他页面 | Token 对齐 | 资源、收集、工作流、历史、项目中枢、能力中心、保险箱等继承 Token/组件；未逐页重排 |

## 21. 旧 Token 映射与迁移

| 旧名 | 新语义 | 备注 |
|---|---|---|
| `--surface` / `--surface-2` | `--color-bg-surface` / `--color-bg-surface-secondary` | 保留别名 |
| `--text-primary/secondary/tertiary` | `--color-text-primary/secondary/muted` | 保留别名 |
| `--accent` / `--accent-soft` | `--color-brand` / `--color-brand-subtle` | 保留别名 |
| `--border` / `--border-subtle` | `--color-border-default` / `--color-border-subtle` | 保留别名 |
| `--card-radius` / `--card-shadow` | `--radius-card` / `--elev-1` | 旧页面继续可用 |
| `--status-success/error/waiting/running` | 同名新状态色 | 值已校准 |

迁移顺序：

1. 新页面/改版页面只写 Semantic/Component Token，不写 hex。
2. 旧页面保持别名，优先替换 `background: linear-gradient(...)`、固定 `rgba(255,255,255,...)`、`opacity` 禁用态。
3. 删除旧 Token 定义前，必须确认 `styles-themes.css` 四预设、`styles-flat.css`、页面 CSS 中无直接引用；本轮不删除，避免破坏历史预设。

## 22. 验收标准

- `npm run build` 通过（含 `tsc --noEmit`）。
- 亮/暗 × 工作台首页、开发工作台、工作空间、任务、Agent、应用、文件、设置均有真实运行截图。
- 1440 / 1024 / 400 / 320 宽度无横向滚动；窄窗导航不挤压内容。
- 菜单、命令面板、确认弹窗在亮/暗中均使用统一圆角/阴影/边框；危险确认按钮实心红。
- 主题切换在设置页真实操作完成，刷新后保持。
- 状态色只出现在状态元素；卡片不一视同仁；无整屏紫色/紫色渐变。
- 文案与按钮不溢出、不逐字换行；长标题有 tooltip 或换行策略。

## 23. 已知限制与后续

- `styles.css` 仍有 134 处硬编码 hex、`files.css` 63 处；本轮以别名和组件层覆盖为主，未逐条替换。
- `styles-flat.css` 的旧 Token 仍保留；删除需要单独兼容性评审。
- 剪贴板、资源、工作流等页面完成 Token 对齐，但未逐页做结构重排；后续按第 20 节矩阵与第 25 节清单继续。
- ~~`styles-flat.test.ts` 的 `@container (max-width:520px)` 断言与 HEAD 实现（560px）不一致~~
  2026-11-21 已修复：任务页窄窗阈值随 WorkspaceSplit 分栏统一为 560（2026-11-16 e771295 有意变更，
  测试漏更）；断言更新为 560 并补边界契约测试（559/560/561 布局由浏览器验收覆盖）。
- 真实安装包、安装/升级/卸载、Release 性能不在本轮 Dev 功能验收范围。

## 24. 窗口入口样式契约（2026-11-21）

每个 Tauri WebView 入口独立组装 CSS 层；缺层不报构建错误，只会让该窗口的
Token 取值与主窗分叉（微件窗口曾缺 `styles-tokens.css`，旧语义名停留在
flat 层旧值，2026-11-21 补齐）。加载矩阵由 `src/styles-entry-contract.test.ts`
锁死，新增窗口必须在该测试登记：

| 入口 | base | themes | flat | tokens | ui | components | pages | 专用样式 |
|---|---|---|---|---|---|---|---|---|
| 主窗 `src/main.tsx` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | workbench / global-search / resource |
| 工作台 `src/workspace/workspaceEntry.tsx` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | workspace / workbench / global-search / resource |
| 捕获 `src/capture/main.tsx` | – | ✓ | ✓ | ✓ | ✓ | – | – | styles-capture |
| 通知 `src/notifications/main.tsx` | – | ✓ | ✓ | ✓ | ✓ | – | – | styles-notifications |
| 投屏工具栏 `src/toolbar/main.tsx` | – | ✓ | ✓ | ✓ | ✓ | – | – | projection-controls |
| 桌面微件 `src/widgets/main.tsx` | – | ✓ | ✓ | ✓ | ✓ | – | – | widgets + widgets-desktop |

- 小窗口不加载 base/components/pages 是有意保留：透明 WebView 只需要 Token
  与控件基元；专用样式自带所需视觉。**themes × flat × tokens 三层全窗口一致**，
  这是「主题与颜色语义一致」的最低要求。
- CSS 加载顺序（全窗口统一）：`styles.css` → `styles-themes.css` →
  `styles-flat.css` → `styles-tokens.css` → `styles-ui.css` → 窗口/页面样式 →
  `styles-components.css` → `styles-pages.css`（后两者仅主窗/工作台）。

### 24.1 动态页面 CSS 与适配层的层叠规则（重要教训）

FeatureRegistry 的页面代码是动态 import，页面 CSS 随 chunk 在运行时**后插入
head 尾部**——晚于入口静态导入的一切 CSS。同特异性下「晚插入者生效」，因此：

1. 页面组件的**最终视觉规则必须写在页面自己的 CSS**（workspaceSplit.css /
   tasks-workspace.css / tasks-layout.css / settings-page.css 等），顺序确定。
2. `styles-pages.css` 只承载对**静态层**的适配（目标在 styles.css / themes /
   ui / components / workbench.css，未分层规则压过 `@layer`，顺序稳定）。
   2026-11-21 起由 `src/styles-pages.test.ts` 守卫：适配层出现动态页面选择器
   即为死规则，禁止。
3. 禁止为修复层叠问题把所有页面 CSS 静态导入——破坏按需加载契约。

## 25. 旧页面迁移清单（Semantic Token）

以下页面已完成 Token 对齐（旧名经 tokens 层别名生效），尚未逐页重排；
新代码必须优先使用 Semantic Token，不得叠加硬编码颜色解决视觉问题：

| 页面 | 现状 | 主要遗留 |
|---|---|---|
| 剪贴板 | Token 对齐 | 页面私有 Token 与 v1.0 命名并存 |
| 资源管理 | Token 对齐 | 未逐页重排 |
| 收集与暂存 | Token 对齐 | 未逐页重排 |
| 工作流 | Token 对齐 | 未逐页重排 |
| 历史 | Token 对齐 | 未逐页重排 |
| 项目中枢 | Token 对齐 | 未逐页重排 |
| 能力中心 | Token 对齐 | 未逐页重排 |
| 保险箱 | Token 对齐 | 未逐页重排 |

迁移按第 21 节顺序执行；每页迁移是独立任务，需单独验收明暗两主题。

## 26. 样式字面值门禁（2026-11-28）

Token 覆盖靠人记不住，必须有机械棘轮。`npm run styles:guard` 以 **HEAD 提交内容**为基线、以 **暂存区内容**为待检对象，按文件统计五类 CSS 偏离 + 一类 TSX 内联偏离，任何一类比基线多即退出码 1：

| 指标 | 命中条件 |
|---|---|
| 间距 | `margin`/`padding`/`gap` 的 px 字面值（0px 不计） |
| 字号 | `font-size` 的 px 字面值 |
| 圆角 | `border-radius`（含四角）的 px 字面值 |
| 层级 | 非 0 的裸 `z-index`（应使用 `--z-content/sticky/drawer/modal/menu/dialog/toast`） |
| 按钮 | 页面 CSS 里对 `.btn` 的覆写声明（`styles-components.css` 除外） |
| 内联颜色 | TSX `style={{}}` 对象字面量里写死的 hex（`var(--x, #hex)` 兜底、`hsl(${hue})` 等动态值不计） |

CSS 与 TSX 都参与扫描（非测试 `.tsx`；`style={someVar}` 这类变量对象不解析）。规则是单向的：变少通过，变多阻断；提交后新 HEAD 自动成为下一轮基线，不需要维护基线文件。自定义属性（`--wb-gap: 10px`）不计入，局部布局变量另由局部 Token 治理专项处理。

用法：`npm run styles:guard`（提交前）、`npm run styles:guard:all`（工作树全量审计）、`node scripts/styles-guard.mjs --files a.css --json`（也可传 `.tsx`）。新增文件按零字面值要求；确实需要新增字面值时，先用 Token 或先提交等量削减，不允许绕过。

本轮已把 26 处 `z-index: 1` 收敛到 `--z-content`（值不变，只换命名）；剩余 42 处多为组件内局部层叠（-1/0/2/3…）或 boot splash 独立入口（该入口不加载 Token），按文件级棘轮冻结，不做跨层替换——改数值会改变堆叠顺序，必须按页面单独验收。

## 27. 局部 Token 分类口径（2026-11-28 试点）

页面自建变量（`--ws-*`、`--ntf-*`、`--wb-*`）不入门禁，按三类处理，避免「一刀切删变量」破坏窗口差异：

1. **纯别名**：值只是 `var(--语义Token)` 且只在一个窗口/文件内使用 —— 删除别名，直接引用语义 Token（本轮 `--ntf-*` 6 个 → `--status-*`/`--icon-violet`）。
2. **窗口唯一来源**：同名变量在另一个入口 CSS 也有一份（如 `workspace.css` 的 `--ws-*` 与 `workbench.css` 的 `--ws-*`），且主窗不加载前者 —— 保留，并在两处注明「必须等值、改 Token 时一起改」；删除会主窗掉色。
3. **结构性尺寸**：列宽/最小宽/行内微调（如 `--wb-nav-row-columns`、`--wb-nav-row-padding`、`--ui-card-min`）—— 保留原名；其中落在 Token 刻度上的值改用 `var(--space-*)`（本轮 `--ui-grid-gap: 14px` → `--space-3-5`）。

判定顺序：先看是否只引用语义 Token，再看是否跨窗口有第二份定义，最后看是否承载布局结构。三问都过不了的，才允许作为「页面私有尺度」存在，并在定义处写清用途。

## 28. 代码高亮受控色板（2026-11-28）

文件预览的语法高亮是**独立语义域**，不映射 UI 语义 Token，也不能按页面主题随手改：

- 命名空间：`.fw-preview-text` 下的 `--code-*`（keyword/string/number/comment/function/type/property/boolean/key/tag/attr/selector/operator/markup/link，共 15 类）。
- 两套值：暗色为默认块，`html[data-theme="light"] .fw-preview-text` 整组覆盖；两套必须成对维护，禁止只改一侧。
- 归属：`src/components/files/preview/preview.css`（文件工作区模块）。改色以代码可读性对比度为准，不追求与 UI 主色一致。
- 审计口径：这 30 个色值是受控色板，不计入「页面字面色值」偏离；新增语法类别需在此登记后再加。

## 29. 页面与 `.btn` 的边界（2026-11-28）

页面可以控制按钮的**位置**，不能重定义按钮的**外观**：

| 允许（不视作覆写） | 禁止（必须用组件既有变体） |
|---|---|
| `flex-*`、`order`、`align-self`、`justify-self`、`grid-column/row`、`width/max-width/min-width`、`margin-*`、`white-space`、`word-break`、`overflow-wrap`、`text-align`、`position/inset` | `height`、`min-height`、`padding`、`font-size/weight`、`background`、`color`、`border-*`、`border-radius`、`box-shadow`、`gap`、`opacity` |

需要更紧凑的按钮时，优先用 `.btn.sm`、`.btn.primary/danger` 等既有修饰；确需新尺寸应加到 `styles-components.css` 的组件层并登记，而不是在页面里逐页覆写。`styles:guard` 只统计上表右列（外观）声明，左列排版属性不计，避免把正常布局当成偏离。
