# 25 · 胶囊工具面板 UI 规范（刻度与解剖）

> 状态：当前规范（2026-12-14 建立） · 适用：`src/components/capsule/*`、`src/styles.css` 里 `.cap-*` / `.capsule-*` 的视觉层
> 事实基线：精修前的 `src/styles.css`（7 档字号 / 7 档圆角 / 三套焦点）→ 本规范收敛后的刻度
> 守卫：`src/lib/capsuleUiSpec.test.ts`（字号四档、圆角 token 化、间距节奏、焦点单一、控件高度 token）
> 历史：[13 胶囊重设计](13-capsule-redesign.md)（结构/几何） · [21 样式治理](21-style-component-governance.md)（改哪一层）

## 1. 为什么要有这份规范

精修前的面板不是「丑」，而是**没有刻度**：同一块 340px 面板里同时能出现 19 / 12.5 / 11.5 / 11 / 10.5 / 10 / 9.5 七种字号，24 / 14 / 11 / 10 / 9 / 7 六种圆角，`--focus-ring` / `outline` / 无 三种焦点写法。任何新需求只要"看起来差不多"就能再补一个值，最后没人能说清面板该长什么样。这份文档把刻度写死，守卫测试负责执行。

## 2. 四个刻度（唯一允许的取值）

### 2.1 表面（层级只有 4 级）

| 级 | 用途 | 圆角 | 阴影 | 底色 |
|---|---|---|---|---|
| Panel | 整个工具面板 | `--cap-radius-panel`（24） | `--cap-panel-ring/inner/shadow` | `--wing-panel-base/face` |
| Card | 「一格一实体」：应用磁贴、投递目标、文件组 | `--cap-radius-card`（14） | 无外阴影，只有 1px ring（`--cap-card-shadow` 的 `inset 0 0 0 1px`） | `--cap-card-face` |
| Control | 输入框、分段、图标按钮、行内 mini | `--cap-radius-control`（10） | `--cap-shadow-soft`（仅控件） | `--cap-chip-face` |
| Pill | tag / pill / badge / 链接 / 进度条 | `--radius-pill` | 无 | `--cap-accent-soft` / `--cap-chip-face` |

**Card 必须与 Panel 可见区分**（2026-12-15 用户反馈「卡片和背景的区分度不高」）：浅色面板本身接近纯白，卡面若只用「白色半透明叠层」，真机上卡面与面板像素完全相同（截图像素采样均为 `#FFFFFF`）。因此浅色 `--cap-card-face` 必须把 `--c-ink` 压进 `--c-paper`（约 4%→7%，卡面比面板暗一档），深色继续保持 paper 低透明度叠层；两套主题的 ring 都写在 `--cap-card-shadow` 的第一层。守卫：`src/lib/capsuleUiSpec.test.ts`「Card 级表面必须与 Panel 可见区分」。

**长列表不用 Card**：行数 > 3 的列表一律「扁平行 + 1px 发丝线 + hover 底色」。卡片只留给"一个格子里塞了一张缩略图/一组信息"的场景。

### 2.1·1 Card 级只有一处实现：`.cap-card`

卡片样式已抽象成全局样式（2026-12-15 用户要求「整个胶囊面板都能用」），**任何面板都不再自带卡面**：

```css
.cap-card {                      /* 静态卡片：投递卡 / 结果条 / 文件卡 / 确认条 / 规划功能卡 */
  border-radius: var(--cap-card-radius, var(--cap-radius-card));
  background: var(--cap-card-face);
  box-shadow: var(--cap-card-shadow);
}
:where(.cap-card.is-interactive):hover   { background: var(--cap-card-face-hover); }  /* 可点卡片 */
:where(.cap-card.is-interactive):focus-visible { outline: 2px solid var(--accent); }
```

- **形状差异**用局部 `--cap-card-radius` 覆盖（pill chip / 行内小卡 / 圆角 16 的投递卡），不要重写 `border-radius`；
- **可点卡片**再加 `.is-interactive`，hover／焦点两种状态也只在这里定义一次；
- `:where()` 把 hover 选择器权重压到 0,1,0，组件自己的状态（`.is-over` / `.is-error` / `.is-confirming`）不必提高权重就能压住 hover；
- 状态类可以继续组合 `--cap-card-shadow`（例如拖入时 `inset 0 0 0 1px accent, var(--cap-card-shadow)`）。

守卫：`capsuleUiSpec`「Card 级表面只能由 .cap-card 提供」——`styles.css` 通篇只允许一处 `background: var(--cap-card-face)`。

### 2.2 字号（四档 / 五种角色）

| 档 | token | 用途 | 字重 |
|---|---|---|---|
| 18 | `--cap-font-title`（=`--font-size-section-title`） | 面板标题 | 650 |
| 13 | `--cap-font-group-title`（=`--font-size-group-title`） | 分区/分组标题（速览分区、目录分区、路线图分组、网址分组、最近暂存标题） | 700 |
| 13 | `--cap-font-body`（=`--font-size-secondary`） | 行主文、按钮文字、输入文字 | 600 / 500 |
| 11 | `--cap-font-meta`（=`--font-size-micro`） | 副行、说明、底栏、mini 按钮、计数/操作 | 600 / 500 |
| 10 | `--cap-font-num`（=`--font-size-10`） | **仅**数字徽标、角标、优先级 | 650 |

**层级硬规则**：同容器内有下属内容的分区/分组标题必须使用 `--cap-font-group-title` + `--font-weight-group-title`（700）+ `--cap-text-1`，至少比归属内容的主文更显眼；禁止把分区标题压到 `--cap-font-meta` 灰色小字。计数、操作等附属信息继续用 11/10 档与次要色。全局唯一来源是 `styles-tokens.css` 的 `Group title`（见 [14 §4](14-enterprise-design-system.md#4-字体与字号层级)），组件可挂 `.ui-heading--group`；守卫 `capsuleUiSpec` 会校验分区标题选择器。

禁止：9 / 8.5 / 9.5 / 10.5 / 11.5 / 12 / 12.5 / 17 / 19。中文在 10px 以下不可读，宁可少放信息。

### 2.3 控件高度（三档）

| token | 值 | 用途 |
|---|---|---|
| `--cap-control-h` | 32 | 主控件：搜索、分段、输入、图标按钮、关闭 |
| `--cap-control-h-sm` | 28 | 次级：行内 mini、链接 pill、筛选 chip |
| — | 18 / 20 / 24 | 行内 chip 视觉尺寸（命中区仍 ≥32） |

### 2.4 间距（4px 节奏）

- 面板：`padding: var(--space-4) var(--space-3) var(--space-3)`（16/12/12）
- 头部：下沿 `var(--space-3)`；标题与说明 `var(--space-1)`
- 行：`padding: var(--space-2) var(--space-2-5)`；行内 gap `var(--space-2)`
- 分区标题：上 `var(--space-3)`、下 `var(--space-2)`

**左右边界只有一个来源：`--cap-pad-inline`**（2026-12-15 用户反馈「标题/快捷胶囊/列表卡片左边界不在一条线」）。面板在 `.capsule-panel` 上定义 `--cap-pad-inline: var(--space-3-5)`（14），并保留自身横向 padding 作为兜底；头部 `.cap-head`、列表 `.cap-list`、底栏 `.cap-foot`、`.cap-fs-actions` 的左右内衬一律改成 0 或从该变量派生，由面板统一供边——不再各段写 12/14/18 三个近似值。列表用 `scrollbar-gutter: stable` 把滚动条占位挪到边界之外，否则滚动条出现时右边界会差 6px。带横向滚动的 chip 行（`.cap-fs-quick`、`.cap-filters`）仍按 §5 保留 2px 内衬 + 负外边距抵消，只是抵消两侧改挂 `--cap-pad-inline` 口径。验收：1440×900 与 1920×1080 下 head/chip 行/列表卡片/底栏的左右边界重合（实测差值 0）。

守卫只检查**骨架/行/控件**这一层；300px 卡片内部的 1–7px 光学校正（表格线、角标内衬）见 §5 例外清单。

## 3. 行解剖（所有列表面板共用）

```
┌──────────────────────────────────────────────┐
│ [勾选/图标 18~24]  主文 13/600          动作 28 │   ← 单行 44
│                    副行 11/400          ······ │   ← 双行 56
└──────────────────────────────────────────────┘
   ↳ 行间 1px 发丝线（最后一行不画）；hover 铺 --cap-row-hover
   ↳ 当前项：左侧 2px 强调条 + 6% 强调底（aria-current="true"）
```

- 勾选视觉 18、命中 32（`padding` 或 `::before` 透明层扩命中，不改布局）
- 标题单行省略；副行单行省略；右侧动作与主文垂直居中，不参与换行
- 卡片型（磁贴/投递）保持 40~44 方块 + 14 圆角 + 1px ring，无阴影

## 4. 组件清单

| 组件 | 选择器 | 关键约束 |
|---|---|---|
| 面板 | `.capsule-panel` | 24 圆角、`container-type: inline-size`、padding 16/12/12 |
| 卡片（Card 级唯一入口） | `.cap-card`（+`.is-interactive`） | 卡面/ring/圆角全来自这里；形状用 `--cap-card-radius`；见 §2.1·1 |
| 头部 | `.cap-head` / `.cap-title` / `.cap-sub` | 标题 18/650；sub 11/`--cap-text-3`；动作 32 |
| 关闭 | `.cap-close` | 32×32，透明底，hover 7% 中性底，焦点 outline |
| 图标按钮 | `.cap-iconbtn` | 32×32，**常态完全无底**（background 透明 + `box-shadow: none`），只在 hover/active 叠 `--cap-iconbtn-face-hover` / `--cap-iconbtn-face-active`；disabled 保持透明底、图标降 `--cap-text-3`（不用 opacity 半透明，会有脏底） |
| 分段 | `.cap-seg` / `.cap-seg-btn` | 容器 32、内衬 2、按钮 28；选中 pill 带 1px ring |
| 列表 | `.cap-list` | 顶/底 12px 渐隐、6px 滚动条、gap 0 |
| 行 | `.cap-item` | 透明 + 发丝线；hover 底；`[aria-current]` 左条 |
| 标签 | `.cap-tag` | 18 高、10/600、pill、`--cap-accent-soft` |
| 时间/数值 | `.cap-pill` | 20 高、10/600、tabular-nums |
| 状态 | `.cap-state` | 必须有文字；点 + 文案，色只辅助 |
| 行内动作 | `.cap-mini` | 28 高、11/600、pill |
| 徽标 | `.cap-badge` / `.cap-more-count` | 10、min-width 14、tabular-nums、ring 用 `--cap-badge-ring` |
| 底栏 | `.cap-foot` | 36 高、1px 发丝线、note 11、link 28 pill |
| 空/错/载 | `.cap-empty` / `EmptyState tone` | 图标 28、标题 13、说明 11、动作 28 描边 |
| 进度 | `.cap-progress` | 6 高、两端 pill、填充 accent |

## 5. 例外（不套 4px 节奏的地方）

收集箱投递卡片（`.cap-drop-*`）、暂存架最近（`.cap-shelf-recent-*`）、剪贴板瓦片（`.cap-clip-*`）内部的 1–7px 内衬属于密排卡片的光学校正：字号已提到 10，但 padding 保持原值。新增这类内部微调**不需要**放宽守卫（它们不在 `RHYTHM_SELECTORS` 里）；如果要给它们加新的可见文字，字号仍然只有 10/11 两档可选。

## 6. 焦点

只有一种实现：

```css
outline: 2px solid var(--accent);
outline-offset: -2px;
```

`--focus-ring` 是 box-shadow 渐变，在部分预设主题下解析为空——这正是历史上"键盘用户看不见焦点"的根因。容器型 focus（`.cap-input:focus-within`、`.ui-search--capsule:focus-within`）继续用 1.5px 强调色 + 4px 淡外扩，因为它们要包住整条输入，不走 outline。

## 6·5. 面板内交互收敛（2026-12-15 第一批功能接入）

胶囊仍是被 Win32 区域裁切的小面板，新功能不新增绝对定位浮层或第二套菜单，按以下形态落地：

- **行下内联操作条**（剪贴板行「更多」）：收藏/置顶/删除在该行下方展开，最多 3 个 28px mini 按钮等宽排布；行尾固定按钮保持「复制 + 复制并切换 + 更多」。
- **批量底栏**（收集箱快速收集）：批量模式下底部普通底栏整体替换为两行批量条（已选计数/全选/退出 + 两个等宽动作按钮），行首勾选 18px、命中为整行按钮；确认条仍用面板内 `.cap-confirm`。
- **内容区二级视图**（任务解析预览/快速提醒）：替换列表区（列表以 `display:none` 保留挂载与滚动位置），头部仍用 `PanelHead`；底部输入在预览态保留供修改来源，在提醒态隐藏。
- **横向滚动分段 + 计数徽标**（任务 8 段，含「长期待办」）：`.cap-seg--scroll` 允许按钮按文字宽度排布并横向滚动，计数徽标 10px/650 用 `aria-hidden` 不进入可访问名称；统计未加载/失败时不渲染数字。切换选中项后将其滚入可见范围。
- **分段条细滚动条**（2026-12-18，用户反馈「这里筛选少了横向滚动」）：`.cap-seg--scroll` 的原生滚动条仍按横向可滚行契约隐藏（`styles-capsule-selection.test.ts` 不变），由 `Segmented` 在 `cap-seg--scroll` 变体下自动挂 `SegScrollRail`（`.cap-seg-rail` + `.cap-seg-rail-thumb`）：4px 轨道 + 滑块画在 `.cap-seg` 既有 8px `margin-bottom` 带内（`top: var(--cap-control-h)`，不占布局高度、面板与下方搜索框位置不变）；滑块宽 = 轨道宽 × `clientWidth / scrollWidth`（最小 24px），位置按 `scrollLeft / (scrollWidth - clientWidth)` 实时同步（`scroll` 事件 + `ResizeObserver` + 文案/计数/选中项签名变化）；可按住滑块拖动、点轨道把滑块中心跳过去（可抓区 8px，不侵入下方搜索框）；无横向溢出时 `data-visible="false"` 整条隐藏且不可点。任务 8 段与全局搜索 13 分类共用；测试 `SegScrollRail.test.tsx`。
- **文件只读浏览**（首页/位置/目录）：首页保留收藏/最近并加「位置与驱动器」入口；目录页复用 `PanelHead`（返回/刷新在非拖拽 `actions` 区），行结构为「主按钮 + 28px 行尾动作」，不使用完整文件工作区的虚拟列表、树或目录页内拖拽（首页目录内部拖入分区见下方 2026-12-17 条目）。
- **文件面板外部拖入（2026-12-15 第四轮；2026-12-17 首页扩展见下）**：目录视图注册 `lib/fileDrop` 消费者（位置页无落点不认领；首页另注册外部目录拖入消费者，见下方 2026-12-17 条目）；落点只认目录列表，悬停子文件夹行优先、否则当前目录，悬停时列表/行加 `is-drop-over` 强调描边并在底栏提示「松开即可复制到「{name}」」。复制流程复用完整面板语义：同目录过滤 → 含目录/大批量只读预演（不完整预演需勾选风险确认）→ 同名冲突逐项决策（默认保留两者，仅可复核普通文件可替换，缺少逐项决策版本时禁用确认并说明）→ `fs_copy_job_start` 复制任务与统一结果 Toast；网页图片/文件链接下载、暂存载荷提交同口径。预演与冲突确认使用**面板内二级视图**（`.cap-fs-transfer`，替换目录内容区，不弹全局 `Dialog`，避免被 Win32 区域裁切）。仍不写 store/设置，不做移动/删除/新建/拖出。
- **文件首页精修（2026-12-15 第二轮；2026-12-17 修订）**：顶部 28px 快速访问 chip（桌面/下载/文档/图片，读不到整条隐藏）；收藏/最近同时存在时才出现 14px/600 普通分组小标题（左缘与卡片左边界同线）；首页目录卡片（最近与分区共用 `HomeDirCard`）副文显示目录自身完整路径（`.cap-file-path` 用 `direction: rtl + ellipsis` 优先露出末尾目录段；完整路径仍挂在 `data-tip` 与复制按钮），不再显示父目录；行尾复制/显示按钮为中性幽灵样式，不逐行铺强调底。
- **快捷访问 chip 行内操作面板对齐（2026-12-17）**：操作面板仍是 `.cap-fs-quick-area` 内的普通流式子节点（不弹全局浮层、不覆盖列表卡片）。`.cap-fs-quick-actions` 用 `width: max-content; max-width: 100%` + JS `useLayoutEffect` 测量锚点 `.cap-fs-chip-unit[data-fs-chip-index]`、chips 行可视边界与面板宽度，经纯函数 `computeQuickActionsLeft` 写入 `--cap-fs-quick-actions-left`（锚点中心 `clamp` 到 `[0, 容器宽 - 面板宽]`；锚点被横向滚出时按 chips 行可见边界对齐），面板紧贴 chips 行下方（`.cap-fs-quick.has-actions` 统一底距 `var(--space-1)`）。`.cap-fs-actions` 纵向 padding 改为上下对称 `var(--space-2) var(--space-3)`；按钮 `.cap-fs-actions .cap-mini` 用 `inline-flex + align-items/justify-content/text-align: center`，快捷面板内 `min-height` + 允许 `white-space: normal` / `overflow-wrap: anywhere` 换行收敛，不溢出。契约：`styles-capsule-selection.test.ts`、`FilesLite.quickActionsLayout.test.ts`、`FilesLite.homeDirsSync.test.tsx`（锚点 CSS 变量断言）。
- **自定义目录分区标题层级（2026-12-17；同日再调字号与左对齐）**：在胶囊文件列表内，普通分组标题（「最近」以及位置页的「常用位置 / 磁盘」）用 `.cap-fs-list .cap-file-section`：`font-size: var(--font-size-body)`（14px）、`font-weight: var(--font-weight-semibold)`（600）、`line-height: var(--line-height-card-title)`、`color: var(--cap-text-1)`；自定义分区头用 `.cap-fs-list .cap-file-section.cap-fs-section-head`：`font-size: var(--font-size-card-title)`（15px）、`font-weight: var(--font-weight-group-title)`（700）、`color: var(--cap-text-1)`、`line-height: var(--line-height-card-title)`。两级标题均 `padding: 0 var(--space-3) 0 0`：去掉左内衬后名称文字左缘与 `.cap-fs-item` 卡片左边界同线（右侧 12px 内衬保留，计数/⋮ 位置不动）。自定义分区折叠箭头 `.cap-fs-section-chevron` 14px、`var(--cap-text-2)`，位于 `.cap-fs-section-name` 右侧（名称 `taskdock` 在前、箭头在后），与名称同属 `.cap-fs-section-toggle` 整组可点；计数 `.cap-fs-section-count` 与更多按钮仍为次要色。速览分区、路线图分组、网址分组与最近暂存标题继续使用全局 `Group title` 角色（13px/700，本次不改）；`.cap-fs-list` 内文件分组标题独立升一档。对齐边界、行内重命名/编辑（`HomeSectionEditor` 仍以卡片外框贴列表内容左缘）、折叠/更多菜单、`.cap-fs-section-drop` 拖入分区与 aria 均保留。
- **首页目录拖入分区（2026-12-17，内部 DnD）**：拖拽协议走自定义 MIME `application/x-taskdock-dir`（`src/lib/filesWorkspace/dirDrag.ts` 的 `setDirDragData` / `hasDirDragType` / `getDirDragPath`），只携带目录 path；外部文件拖入只有 `Files` 等类型，不命中内部 MIME；首页另由独立消费者处理系统资源管理器拖入（见下方 2026-12-17「首页外部拖入」条目），内部 drop handler 遇到非内部类型直接 return 且不 `preventDefault`，两者按事件通道隔离、互不吞事件。拖拽源：顶部未分区首页目录 chip（`.cap-fs-chip--home`）与分区内目录卡片（`.cap-fs-item`）；「最近」卡片不在 pinned 首页目录内且 `moveDirToSection` 只接受 pinned 目录，不设拖拽源（保留行尾移入分区按钮的既有路径/后续另议自动收藏，不在 UI 层新造写入口）。放置目标：每个分区包裹为 `.cap-fs-section-drop`（标题 + 卡片整块，折叠态与空分区标题行同样可接），顶部 chips 行 `.cap-fs-quick` 仅在拖拽源属于某分区时可接（移出分区）。落点统一走唯一写入口 `moveDirToSection(path, sectionId | null)`（`useDirHome.onMoveDirToSection/onMoveOutOfSection`，busy 互斥、成功 flash、失败提示），同分区 no-op。视觉：拖动源 `.is-dragging`（opacity .55），分区 drop 目标 `.cap-fs-section-drop.is-drop-over`、chips drop 目标 `.cap-fs-quick.is-drop-over` 复用 accent 5% 底 + 58% inset 描边语言；chips 行左右 28px 边缘在内部拖拽悬停时自动横向滚动（16ms / 12px 步进，离开或放下即停）。拖拽结束抑制补发 click，原「移入分区 / 移出分区」按钮与 aria 均保留。行为测试：`FilesLite.homeDirsSync.test.tsx`（chip→分区、分区→chips、分区互拖、折叠/空分区、外部 Files 不命中/最近卡片不可拖）、`dirDrag.test.ts`；外部拖入回归 `FilesLite.drop.test.tsx`。
- **首页外部拖入（2026-12-17，系统资源管理器 → 胶囊文件首页）**：首页组件挂载时注册独立 `lib/fileDrop` 消费者 `capsule-files-home-drop`（priority 20，与目录视图 `capsule-files-drop` 互斥：目录视图消费者只在 `view.kind === "dir"` 注册，首页只在 `view.kind === "home"` 注册；内部 HTML5 目录拖拽走 `application/x-taskdock-dir`，不经过 fileDrop）。落点由 `elementFromPoint` 命中：`.cap-fs-section-drop` 内（含标题/卡片）→ 目录加入首页并 `moveDirToSection` 归入该分区；`.cap-fs-quick-area` / `.cap-fs-list`（「最近」与非分区空白）→ 仅加入未分区 chips；头部或坐标缺失不写入并内联提示落点。外部路径用 `fsStat` 批量分类：目录经既有 `homeDirs.addPinnedDir`（去重、上限 12）落库；已在首页但位于其它分区/未分区的目录拖到目标分区时走 `moveDirToSection` 移入；非目录文件不复制，首页只接受文件夹，给出「首页仅支持拖入文件夹，请进入目录后拖入文件」内联提示（混合拖入时目录照常处理并按计数真实提示跳过项；无效路径、满 12 个上限、单次失败均有对应提示）。悬停沿用 `.is-drop-over`：分区目标高亮 `.cap-fs-section-drop`，未分区落点高亮 `.cap-fs-quick`（命中列表时同时高亮 `.cap-fs-list`），`leave` / 缺坐标 / drop 后立即清除。原生桥只支持 `local-files` 载荷，其余载荷 `discardOperation` 并提示「首页仅支持拖入本地文件夹」。测试：`FilesLite.homeDrop.test.tsx`；目录视图外部拖入回归 `FilesLite.drop.test.tsx`。
- **文件首页收藏增删（2026-12-15 第七轮）**：头部 `actions` 常驻「加入收藏」图标按钮（0 条目录时也可见），走原生目录选择器 `pickFolder`，校验通过才写入设置键 `file_workspace_layouts` 的全局 `pinnedDirs`；每条首页行尾带「移除」按钮——收藏行取消收藏、仅最近行移出 `recentDirs`。只改设置快照，不调用任何磁盘删除命令；写入后由设置快照 memo 重算刷新列表。
- **文件位置视图**：系统目录与磁盘都有时按 `常用位置`/`磁盘` 分区；可用卷副文写「可用 X / 共 Y」并在行内加 3px 容量条（`aria-hidden`），不可用卷仍禁用。
- **文件目录工具栏**：32px 紧凑搜索框 + 28px 排序 pill（名称/时间/大小，点击循环，目录始终优先）+ 28px 隐藏文件开关（`aria-pressed`）；筛选只作用于已载入条目，还有下一页时页脚显示「匹配 / 已载入」。
- **文件面板卡片与操作条（2026-12-15 第三轮）**：首页/位置/目录列表改为独立卡片（`.cap-fs-item`，`--cap-fs-card` / `--cap-fs-card-ring` 浅深两套 token），不再用透明行 + 底部分隔线；快速访问 chip 容器留 2px 内衬避免横向滚动裁掉 1px 外描边；目录头部 actions 增加「上一级」（盘符根禁用）；行尾「更多」展开 2×2 行下内联操作条（复制路径 / 复制文件名 / 在终端中打开 / 属性），与剪贴板行下操作条同一形态；主文/副文/分区标题/底栏在面板内使用 `--cap-text-1/2` 提高对比。
- **规划中心筛选 chip 修复（2026-12-15，用户反馈「筛选按钮被截断」）**：`.cap-filters` 是横向滚动容器，`overflow-x: auto` 会把 `overflow-y` 一并算成 `auto`，行高与 chip 等高时 28px 胶囊的 1px 外描边上下两段被整条裁掉，只剩左右两段弧——真机上看起来像按钮被切掉了上下边。容器补 2px 内衬并用负外边距抵消（与 `.cap-fs-quick` 同口径）；chip 改 `inline-flex` 居中 + `min-width: 48px` + `padding: 0 var(--space-3)`，因为圆角钳到半高（14px）后，原来的 8px 内边距会让两字标签直接顶到圆弧上。
- **统计与可点控件不得放进 `PanelHead` 的拖拽文字容器**：`sub` 保持纯文本或既有重试按钮语义；新的可点摘要（任务计数等）放分段控件或独立行。
- **应用面板网址/目录/文件分区精修（2026-12-15）**：按类型分区，每区上方一条 `--cap-hairline` 发丝线与「运行中」及相邻分区隔开；分区标题为 11px 类型图标 + 名称，右侧 10px 计数。条目改为两列等宽网格（`--cap-control-h-sm` 高、`--cap-radius-control` 圆角），图标用语义图形（Globe / Folder / FileText）配 `--aux-hue` 稳定色相浅底（深色主题单独提高明度），不再用首字母圆点；名称单行省略、左对齐。
- **工作空间面板两层化（2026-12-15 第五轮）**：列表行改为「主按钮 + 行尾 28px 动作」两段式（`.cap-ws-item`），主按钮进项目速览、行尾按钮开窗；摘要行加 44×4 进度条（任务完成度，无任务不画），窄于 300px 时隐藏进度条只留文字。速览层 `.cap-ws-detail` 替换列表区（整块滚动，卡片统一挂 `.cap-card`），依次是任务进度卡、待我验收、阶段进度、最近动态；验收确认条放在交付物卡片内（`.cap-ws-accept > .cap-confirm` 横跨两列，改用 chip 底 + 发丝内描边做内凹，避免卡面叠卡面没有边界），驳回原因用面板内 `.cap-input`，不弹全局 `Dialog`；空项目（无任务/阶段/交付物/动态）只留一块居中的「去完整面板补计划」，不叠三段空文案。
- **工作空间速览接通真实数据（2026-12-16 第六轮，用户反馈「没什么数据啊」）**：速览不再只显示任务计数与待验收两段，而是把快照与事项表的真实字段全部用上；核心分区固定显示，扩展分区按数据是否非空出现（2026-12-17 调整）：
  - **固定核心分区**（项目非空时始终渲染）：任务、事项、最近动态；需求与 Bug 在有当前计划时同样固定显示。空数据时保留分区标题、计数 `0`、`+ 新建` 入口与一行空态（「还没有任务」「还没有事项」「还没有项目动态」；需求与 Bug 沿用「暂无未完成的需求或 Bug」），不画 `0/0` 进度条、不放空卡片；整个项目完全为空时仍走整块 `EmptyState`。
  - **扩展分区**（无数据整段隐藏）：待我验收、阶段、里程碑、目标、功能、能力缺口、交付物——它们与项目类型/计划配置强相关，空时不逐一占位，避免 340px 面板被「暂无数据」淹没。2026-12-17 用户确认此「核心固定 + 扩展按需」口径（不同空间骨架一致，taskdock 不再看起来缺内容）。
  - **目标/说明卡**（`.cap-ws-about`）：`project.goal`（13/600，两行截断）+ `description`（11px，两行截断）+ `targetDate` 药丸（过期用 `tone-overdue`），完整文本在 `title`；
  - **进度卡**（`.cap-ws-meter` ×2）：任务、事项各一行「标签 + 6px 轨道 + `done / total`」，事项下方 `进行中 2 · 待办 1 · 已完成 1`（只列非零项，`blocked` 同行），归档事项不计入分母；两样都没有才显示一行「还没有任务或事项」；
  - **风险**（`.cap-ws-risk`）：`snapshot.risks` 逐条告警色 + `TriangleAlert` 图标；
  - **任务清单**（`.cap-ws-task` + `.cap-ws-check`）：未完成在前，18px 勾选圆（`::after` 命中区扩到 32px，已完成用 `--status-success` 实心 + 对勾）走 `useTasksStore.toggle` 就地完成/恢复；P0/P1 显示 `.cap-ws-pri` 角标，有 `dueAt` 显示「截止 MM-DD」（过期 `--status-error`）；
  - **事项清单**（`.cap-ws-itemrow` + `.cap-ws-state`）：来自 `workspace_item_list`（与完整工作空间同一张 `workspace_items` 表），按 受阻 → 进行中 → 待办 → 已完成 排序，右侧 `stage` 标签（≤300px 隐藏）；状态词 10px pill，`is-active` / `is-done` / `is-blocked` 三档语义色；
  - **计划与产出**：阶段、里程碑共用 `PlanProgressSection`（`.cap-ws-phase` + 细轨道）；目标（`.cap-ws-row-meta` 数值进度）、功能（状态词 + 优先级）、能力缺口（`基础 → 熟练`）、非待验收交付物（状态词 + 日期）各自非空才出现；「待我验收」仅在有待验收交付物时渲染（不再展示「没有待验收的交付物」占位）；最近动态最多 4 条；
  - **空态判定**：只有「目标/说明/目标日、任务、事项、阶段、里程碑、交付物、目标、功能、能力、风险」全无且动态里只有 `project_created` 时才显示空态；「只有一条导入需求事件」（如 taskdock）仍展示进度卡「还没有任务或事项」+ 动态，不伪装成空项目；
  - 面板宽度 ≤300px 时标题 `.cap-title` 单行省略（`.capsule-panel[data-panel="workspace"] .cap-title`），避免长项目名折成两行挤掉内容。
  - 文件拆分：`WorkspaceLite.Detail.tsx`（容器：加载 + 任务勾选 + 组合）、`WorkspaceLite.DetailAccept.tsx`（待验收区）、`WorkspaceLite.DetailOverview.tsx`（目标/进度/风险/任务/事项）、`WorkspaceLite.DetailPlan.tsx`（阶段/里程碑/目标/功能/缺口/交付物/动态）、`WorkspaceLite.shared.ts`（纯函数）；单测拆为 `WorkspaceLite.test.tsx` / `WorkspaceLite.overview.test.tsx` + `WorkspaceLite.fixtures.ts`。
- **桌面面板（2026-12-19，用户要求「在胶囊里面加上任务栏和桌面壳层」）**：分类胶囊新增「桌面」入口（`DesktopLite.tsx` + `DesktopLite.useDesktop.ts`），以两张 `.cap-card` 卡片承载「任务栏（桌面壳层 · 替换 Windows 任务栏）」与「桌面层（桌面上的胶囊）」：
  - 数据只走既有命令 `desktop_shell_status / desktop_shell_set_enabled / desktop_shell_restore_native / desktop_layer_status / desktop_layer_set_enabled / desktop_layer_set_hidden`（`"main"` 窗口已在白名单中），并监听 `settings-changed`、`desktop-layer://hidden`、`desktop-shell://native-preview` 同步回读，不新增后端状态或轮询。
  - 启用桌面壳层 / 桌面层前先经面板内 `.cap-card.cap-confirm` 条确认（胶囊被 Win32 区域裁剪，不用全局 Dialog）；关闭开关直接调用；失败在底栏 flash 真实原因并显示后端 `last_error`。
  - 卡片状态用 `.cap-state`：运行中 / 未启用 / 已隐身 / 未挂载 / 不支持；运行态下提供 Win 键唤起开关、恢复原生任务栏、桌面层隐身/显示动作；底栏「窗口与快捷键」经 `openWorkbenchPageWithToast("settings")` + 分区定位打开完整设置。
  - 入口默认上轨（`src/lib/desktopNavEntry.ts`，胶囊顺序 7.1）；默认 8 个轨道入口超过 7 槽上限，前 6 个（任务/收集箱/剪贴板/应用/规划中心/桌面）上轨，文件工作区与手机互传收进「更多」(2)。桌面入口无独立逻辑 Tab，命令面板命令落到设置页。
  - 样式只加 `.cap-desk-*` 辅助类（复用 `.cap-card` 卡面、`.cap-mini`/`.cap-link`/`.cap-state` 既有基元）；测试 `DesktopLite.test.tsx`（9 例）+ 导航/轨道契约更新。
- **工作空间速览接入需求 / Bug 区与新建速录卡（2026-12-16 第七轮，用户问「在这个面板能不能新建需求，bug 之类的？」）**：速览从只读升级为可登记，新建不跳完整面板、也不弹全局 `Dialog`，在速览顶部就地展开速录卡：
  - **需求与 Bug 区**（`WorkspaceLite.DetailIssues.tsx`，`.cap-ws-itemrow`）：有当前计划（`snapshot.planId`）就渲染；数据来自协作中心 `collab_issue_list(planId, { page: 1, pageSize: 100 })`，只列未完成状态（open / triaged / in_progress / resolved），P0 → P3、同优先级最近更新在前，最多 4 条 + 「还有 N 条在完整面板」。每行：类型徽标 `.cap-ws-kind`（bug 用 `--status-error` 12% 底，其余 `--cap-accent-soft`）+ 标题省略 + P0/P1 `.cap-ws-pri` + 状态词 `.cap-ws-state`（triaged/in_progress `is-active`、resolved `is-done`、open 中性）。分区头右侧 `.cap-ws-head-right` 放计数与「+ 新建」（`.cap-ws-add`）；读取失败复用 `.cap-error-row` + 重试；空态一行「暂无未完成的需求或 Bug」（不隐藏新建入口）；没有当前计划时不渲染该区，不编造空列表。
  - **入口**：页头 `actions` 在返回与刷新之间加 `+` 图标按钮（`aria-label="新建需求、Bug 或事项"`，`aria-expanded` 表示速录卡开合，再次点击关闭）；有 `planId` 默认开「需求」，没有则只开「事项」。事项区头部「+ 新建」直接预选「事项」；事项区为空时仍显示标题、计数 0、`+ 新建` 与一行空态（任务区同口径），也可从页头 `+` 切到「事项」。
  - **速录卡**（`WorkspaceLite.DetailCompose.tsx`，`.cap-card.cap-ws-compose`，`aria-label="新建"`）：标题 = `Segmented`（需求 / Bug / 事项，没有当前计划时不显示类型切换）；字段用 label 包 `.cap-input`（输入框挂 `.input-embedded`，避免公共组件层再画一层边框）+ `.cap-ws-textarea`（说明，issue 才显示）+ 优先级四选 `.cap-ws-pri-chip`（`aria-pressed`，默认 P2，选中强调色，未选中中性）+ 阶段（仅事项）。需求/Bug 标题 < 2 字符显示提示并禁用主按钮。主按钮按上下文变化：开发项目「查重并创建」→ 预览后「确认创建需求 / 仍然创建需求」（有候选时）；非开发项目「创建需求 / 创建 Bug」；事项「新建事项」。次按钮预览态是「返回修改」，否则「取消」。草案未变重试复用同一 `clientRequestId`，改标题/说明/优先级/类型即换新 ID 并作废预览。
  - **开发工作空间创建规则**（`kind === "development"`）：后端禁止桌面直接 `collab_issue_create`，必须 `previewLifecycleIssue` → 查重预览（`.cap-ws-preview`：草案标题、检查范围、已扫描 / 发现或展示候选数、truncated 提示、候选 `ul.cap-ws-candidates` 标题 + 「类型 · 状态 · 相似度 N%」或无候选说明）→ `createLifecycleIssue(..., { previewToken, confirmed: true })`。预览返回的 `workspaceProjectId` / `planningProjectId` 与当前项目不一致或缺少 `previewToken` 按失败处理、不给确认按钮；确认创建遇 `CONFLICT` / `PERMISSION_DENIED` 清空预览并提示「请重新查重后再创建」，不能拿旧令牌重试。非开发项目（通用/小说/游戏等）直接 `collab_issue_create`。事项一律 `workspace_item_save({ projectId, title, stage })`（不传 id，状态走后端默认 todo）。
  - **反馈与落点**：成功走 `onCreated` → 关闭速录卡、底部提示条（`.cap-ws-detail > .cap-file-notice`，现改为在滚动区底沿 `sticky`，滚动在顶部也能看见创建 / 验收 / 勾选结果）显示「已登记需求 / Bug「标题」」或「已新建事项「标题」」，并重读快照、事项与需求列表；失败在卡片内 `role="alert"` 回显「没创建成功：原因」，不宣称成功。速录卡打开时滚动区回到顶部并换 `key`（换项目 / 换类型重新挂载），在途回包用 Symbol 代次丢弃。
  - **层叠修正**：公共组件层（`@layer components`）的通用 `textarea` / `input` 默认样式晚于 `@layer base` 生效，会盖掉胶囊里输入框的描边重置（出现「框里套框」）。速录卡输入框按约定挂 `.input-embedded`；`.cap-ws-textarea` 的整组规则放到 `@layer base` 结束后的未分层段落里覆盖，保持与 `.cap-input` 同款单层描边 + 1.5px 强调色聚焦环。
  - 文件拆分：新增 `WorkspaceLite.DetailIssues.tsx`（需求 / Bug 区 + `SectionAddButton`）、`WorkspaceLite.DetailCompose.tsx`（速录卡）；`WorkspaceLite.Detail.tsx` 增 `issues` 状态与加载、页头 `+`、速录卡渲染；`WorkspaceLite.shared.ts` 增 `ISSUE_ACTIVE_STATUSES / activeIssuesSorted / issueKindLabel / issueStatusLabel`；文案在 `locales/{zh-CN,en-US}/capsule-shell.ts` 的 `capsule.workspace.issues* / issueKind.* / issueStatus.* / compose*`；单测新增 `WorkspaceLite.compose.test.tsx`（13 例）+ `WorkspaceLite.compose.fixtures.ts`，旧单测补 `collab_issue_list` mock。
- **工作空间速览补全行内动作：事项勾选、任务速录、开发需求 / Bug 主操作（2026-12-16 第八轮，按用户确认的顺序落地）**：三条都只补「就地完成一步」，完整表单仍留工作台；写成功一律读回权威数据，不就地猜新状态。
  - **事项行内勾选完成 / 恢复**（`WorkspaceLite.DetailOverview.tsx` `ItemsSection`）：每行最左加 `.cap-ws-check` 复选框（已完成行 `.is-done` 与任务共用绿底白勾），aria 为「完成事项「title」」/「将事项「title」恢复为待办」；同一时刻只允许一笔在途（`busyId` 非空时全部禁用）。写 `workspace_item_save` 整行带回 `id / projectId / parentId / title / stage / sortOrder / metadataJson / expectedRevision`，只把 `status` 在 `done` 与 `todo` 间切换（恢复统一为待办，不猜之前的进行中 / 受阻）。成功 sticky 提示「已完成事项「title」」/「已恢复事项「title」为待办」并重读事项与快照；失败提示真实原因并重读（版本冲突后拿到最新 revision，可继续操作）。文案 keys：`itemCompleteAria / itemReopenAria / itemDone / itemReopened / itemToggleFailed`。
  - **速录卡新增「任务」并自动关联项目**（`WorkspaceLite.DetailCompose.tsx` + `DetailOverview.tsx` `TasksSection`）：`ComposeTab` 扩为 `requirement | bug | task | item`；`Segmented` 改为始终显示（有当前计划：需求 / Bug / 任务 / 事项；无计划：任务 / 事项），页头 `+` 的 aria 改为「新建需求、Bug、任务或事项」；任务区头部加「+ 新建」（`.cap-ws-head-right` + `SectionAddButton`）直接预选任务。字段：标题（非空即可）+ 可选「截止时间」（`input[type=datetime-local].cap-task-date`，`fromLocalInputValue` 转 ISO 存入 `due_at`）。提交先 `useTasksStore.create({ title, due_at })` 再 `workspace_task_link_add(project.id, task.id)`；**部分失败**（任务已落库但关联失败）时卡片切入 `partialTask` 状态：隐藏类型切换、不可切走，展示任务标题 + 说明 + 红色错误，只留「重试关联任务」（只重调 `workspace_task_link_add`，绝不重复建任务）；重试成功或一次成功都关闭速录卡、提示「已新建任务「title」并关联到项目」并重读快照。创建本身失败提示「没创建成功：原因」，不调用关联。文案 keys：`composeKindTask / composeSubmitTask / composeDueLabel / composeTitlePlaceholderTask / composeBusyTask / composeBusyLinkTask / composeRetryLinkTask / composeTaskLinkFailed / composeTaskPartialTitle / composeTaskPartialNote / composeCreatedTask / taskAddAria`。
  - **开发项目需求 / Bug 行内主操作**（`WorkspaceLite.DetailIssueRow.tsx` 替换原行内联渲染，`.cap-ws-issue > .cap-ws-itemrow` + `.cap-ws-issue-editor`）：仅开发项目且 `issues` 非空时，`Detail.tsx` 追加 `queryLifecycleItems({ workspaceProjectId, planningProjectId, limit: 200 })`，校验 `workspaceProjectId` 一致后只收 `ref.kind === "issue"` 且属于当前项目 / 计划的工作项，按 issue id 建索引；非开发项目不请求；投影读取失败时列表照常展示、只是不出现操作按钮（不报错占位）。行尾 `.cap-ws-act` 是唯一主操作，出现条件完全取 `WorkItem.actions` 中 `enabled` 的动作，不猜状态机：open / triaged 且启用 `start` → 「开始处理」一键提交 `{ kind: "start" }`；in_progress 且启用 `resolve` → 「解决」展开单行必填输入（Bug 文案「填写修复说明（必填）」，非 Bug「填写处理结果（必填）」）提交 `{ kind: "resolve", resolution }`；resolved 非 Bug 且启用 `close` → 「关闭」展开单行必填「填写关闭理由（必填）」提交 `{ kind: "close", reason }`；resolved 的 Bug 且启用 `verify` → 「验证」展开回归证据选择器：调用 `collabEvidenceList(issue.projectId, "issue", issue.id)`，逐条 `.cap-ws-ev`（`aria-pressed`）可选，必须选中一条才允许「确认验证」提交 `{ kind: "verify", evidenceId }`；无证据时提示「这个 Bug 还没有回归证据，请先到工作台补充证据。」且确认按钮禁用。必填文本 / 证据一律用户填写，不代填默认值；提交带投影 `nativeRevision`，`CONFLICT` 时收起旧编辑、提示「操作没成功：原因 已重新读取最新状态，请按新的操作项处理。」并重读，其他失败保留输入在编辑区内回显。打开编辑或发起动作前清掉旧 sticky 提示（`onIssueActionStart`），避免提示条压住行内按钮；成功提示「已开始处理 / 已解决 / 已关闭 / 已验证 Bug「title」」并重读快照 + 需求列表 + 投影。关闭 / 拒绝 / 重复 / 重新打开等需长理由或只读场景仍留工作台。新增 `.cap-ws-issue / .cap-ws-act / .cap-ws-issue-editor / .cap-ws-evidence-list / .cap-ws-ev` 样式（焦点环 `2px solid var(--accent)`）；文案 keys：`issueAct* / issueResolve* / issueClosePlaceholder / issueEvidence*`。
  - **文件拆分与单测**：新增 `WorkspaceLite.DetailIssueRow.tsx`、`WorkspaceLite.useRowWrites.ts`（任务 / 事项行内写与单飞，含切项目清 busy）、`WorkspaceLite.lifecycle.ts`（开发项目 lifecycle 投影读取与范围校验）、`WorkspaceLite.useComposeTask.ts`（速录卡任务创建 → 关联状态机）、`WorkspaceLite.taskCompose.test.tsx`（6 例，含无计划时只给任务 / 事项）、`WorkspaceLite.issueActions.test.tsx`（8 例）；拆分后 `Detail.tsx / DetailCompose.tsx / compose.test.tsx` 均 ≤500 行；`WorkspaceLite.overview.test.tsx` 加 3 例事项勾选（整行字段 / 恢复 / 失败重读）；旧单测 mock 补 `workspaceItemSave / workspaceTaskLinkAdd / createTask / collabEvidenceList / queryLifecycleItems / writeLifecycleIssue`。真实 dev 库走查（命令打桩）截图 `tmp/v4-devacc-top.png`、`v4-devacc-item-notice.png`、`v4-devacc-task-compose.png`、`v4-devacc-280-task-compose.png`、`v4-devacc-dark-task-compose.png`、`v4-devacc-issue-editor.png`（交互态走查桩）。
- **应用面板网址真实图标 + Card 层级（2026-12-15 第五轮，用户反馈「网站没有真实图标 / 卡片和背景区分度不高」）**：
  - 网址条目改为站点**真实 favicon**：复用 `WebsiteFavicon`（与「网址」页、全局搜索同一条 `nav_website_favicon` 抓取/缓存/失败回退链路），16px 图标位、去掉 `--aux-hue` 色相底衬（`.cap-aux-icon.is-site`），抓取中显示地球骨架、失败回退首字母头像；文件夹/文件仍用 Folder / FileText 语义图形，不发网络请求。
  - Card 级表面按 §2.1 补 1px ring，并把浅色卡面从「白色叠层」改为「ink 压进 paper」，让卡面比面板暗一档（真机采样：卡面 `#F0F1F3` / 面板 `#FEFEFE`，ring `#DDDEE1`；修复前两者同为 `#FFFFFF`）。
- **规划中心双来源共用功能卡内核 + 项目行挂卡片（2026-12-16）**：功能卡壳抽到 `PlanningLite.FeatureCard.tsx`（`.cap-card` 壳、展开按钮的 `aria-expanded` / `aria-controls` 语义、详情容器、`PlanningPriorityPill`、`useFeatureExpansion` 单开状态）；「我的计划」（`FeatureRow`）与「内置路线图」（`BuiltinFeatureRow`）只保留各自的数据适配器，不再各自实现一遍卡片壳（守卫：`panelConsistencyContract.test.ts`「规划中心双来源共用功能卡内核」）。项目列表（二级视图）的 `.cap-plan-project` 改挂 `.cap-card.is-interactive`（当前项 `.is-active` 叠强调色 ring），不再挂 `.cap-item` 扁平行——后者的透明底与发丝线在样式表里更靠后，会盖掉卡面；相邻项目卡同样留 4px 卡缝。
- **规划面板对齐完整规划中心（2026-12-16，对照 `PlanningFeatureCard` / `FeatureListView` / `ProjectsView`）**：只补齐胶囊只读面缺的字段，重型区仍留在完整面板。
  - 快速查找与完整面板同一段文本匹配（`matchesQuery`）：标题 / 描述 / 验收标准 / 步骤标题，仍是已加载数据的客户端过滤，不发 IPC；
  - 功能详情补「目标日期」行（`.cap-detail-row`，`target_date` 有值才出现，无值不占位）；验收标准按行拆分（`.cap-plan-acceptance`）：多行渲染紧凑清单，单行仍是一行「验收 · 文本」，不再把多行挤成一段；
  - 计划列表卡在计划名旁显示执行状态药丸（`.cap-pill.cap-plan-state`，17px 同优先级药丸；文案直接复用 `PLANNING_PROJECT_STATUS_LABELS`，进行中 accent / 已完成 success，规划中与已暂停中性）；已归档 `cap-tag` 仍保留；
  - 不搬入胶囊：关联研发任务 / 关联设计 / 关联 Agent、进度历史与开发日志、看板、优先级 / 里程碑筛选、编辑与删除、计划名前的 `#id8` 前缀（胶囊计划列表宽度有限，ID 只在完整面板用于同项目多计划消歧）、步骤进度文案保持胶囊自己的「x/y 步骤」（与完整面板「步骤 x/y」同义）。
- **Card 抽成全局 `.cap-card`（2026-12-15 第六轮，用户要求「卡片样式抽象成全局样式，整个胶囊面板都能用」）**：卡面、1px ring、圆角收敛到 `.cap-card` 一处，可点卡片加 `.is-interactive`（hover 换卡面 + 2px accent 焦点）。已迁移 10 处卡片：投递卡 `.cap-drop-card`、最近暂存行 `.cap-shelf-recent-item`、投递结果条 `.cap-drop-result`、拖拽提示条 `.cap-drop-notice`、剪贴板文件卡 `.cap-clip-file`、删除确认条 `.cap-confirm`、最近 chip `.cap-recent-chip`、网址/目录/文件 chip `.cap-aux-chip`、工作区进度卡 `.cap-ws-card`、验收卡 `.cap-ws-accept`、规划功能卡 `.cap-plan-feature`。新增守卫「Card 级表面只能由 .cap-card 提供」：样式表只允许一处 `background: var(--cap-card-face)`。
- **应用面板与完整应用中心共用动作内核（2026-12-16，用户要求「两个面板不要独立实现相同功能，将内核抽象出来」）**：两面板原本各自实现的同一套逻辑收敛到 `src/hooks/useAppsKernel.ts` + `src/lib/appsKernel.ts`——运行态快照查询（含启动后 2.5s / 6s 有界补查与卸载清理）、启动 / 关窗 / 退出 / 强杀 / 收藏 / 隐藏 / 删除（含 `NOT_FOUND` 等价已删）、目标列表的搜索字段映射。内核只返回结构化结果（`status: "ok" | "failed" | "busy"` + 后端原始报告或归一化错误），不绑定任何文案或反馈渠道：胶囊继续用底部 `flash` + `capsule.apps.*`，完整面板继续用 Toast + `apps.*`。两面板各自只保留自己的展示与局部交互（胶囊：10s 运行态刷新、乐观收藏覆盖、退出不配合时的「强制结束」确认条；完整面板：编辑 / 筛选 / 分类、刷新重试 Toast）。
- **同名网址展示消歧（2026-12-16，方案第 2 条）**：数据库允许两条同名网址（如 `Chatgpt` 首页与 `Chatgpt` 深层链接——去重键是完整 URL，不是显示名）。展示层共用 `targetDisplayLabels`（`src/lib/appsKernel.ts`）：按忽略大小写的显示名分组，只有网址且同组冲突时才追加后缀——默认用路径尾巴（首页 → `Chatgpt · 首页`，深层路径截断为 `Chatgpt · /g/g-p-6af4…`，路径提示上限 11 字符）；路径仍冲突降级为 `host+path`，再冲突降级为完整地址。胶囊网址分区 chip 与完整面板网址卡片（`browserItems` 的 `item.name`）同一份实现；数据库 `display_name` 与复制/打开使用的完整 URL 不变。
- **网址分区接入胶囊应用面板（2026-12-16，用户要求「将分区功能接进来」）**：
  - 数据与完整应用中心「网址」页同源：订阅 `useNavigationStore.browserGroups`，存在网址目标时面板挂载后调用 `loadBrowserGroups()` 重读一次（一次轻量列表请求、不常驻轮询），在工作台新建 / 改名 / 移动分区后重开胶囊即可看到最新分区；分组与排序复用 `browserModel` 纯函数——`browserItems`（含同名消歧后的 name）、`browserGroupCounts`（真实计数）、`buildBrowserGroupSections`（`sort_order` 升序、未分组固定最后、分区内手动位次 `browser_sort_order` → 名称），不在胶囊里另写一套分桶逻辑。
  - 界面：外层「网址 N」类型分区标题与总数不变；有真实分区时，内部按分区渲染子分组——`[语义色图标] 分区名 …… 计数`（`.cap-aux-groups` / `.cap-aux-group` / `.cap-aux-group-head` / `.cap-aux-group-icon.is-*`，图标与颜色走共享 `groupIcon` / `groupColorClass` 映射分区 `icon_key` / `color_token`，深色主题随 token 自适应），其下仍是两列 `.cap-aux-grid` 网址 chip；子分组只做识别不套卡面（卡面仍只由 `.cap-card` 的网址条目提供）。
  - 边界：胶囊是启动器——**空分区不占位、搜索命中 0 的分区不显示**；没有任何分区（`browserGroups.length === 0`）或分区读取失败时退回原来的扁平两列网格，不额外显示「未分组」标题；分区只影响展示，不改任何后端数据。守卫：`panelConsistencyContract.test.ts`「网址分区展示复用 browserModel + browserGroups」；行为用例见 `AppsLite.test.tsx`「AppsLite 网址分区」6 条（sort_order / 未分组最后 / 空分区隐藏 / 同名消歧 / 搜索过滤 / 重开重读 / 读取失败降级 / 语义色样式）。
- **网址分区折叠 + 分区管理（2026-12-17，用户确认「需要」）**：
  - **折叠**：分区子标题改为整行 `<button class="cap-aux-group-head">`（`aria-expanded` / `aria-controls`）——`▾/▸` 箭头 + 语义色分区图标 + 分区名 + 计数；折叠只保留这一行，内容网格 `hidden` 且不渲染 chip（不占空白）。折叠状态用共享 `useGroupCollapseState("browser", ids)`：与完整应用中心「网址」页同一个 `browser` 命名空间、按稳定分区 ID 持久化，两端折叠状态互通；列表未就绪 / 没有分区时不传 ids（`null`，不清偏好）。箭头为 `.cap-aux-group-chevron`，新增 `.cap-aux-manage`、`.cap-gm-*` 样式（沿用 `--cap-*` token，深浅主题自适应）。
  - **入口**：「网址」区头在计数右侧新增 18px 幽灵图标按钮（`Settings2`，`aria-label` / `data-tip` =「管理网址分区」）→ 打开面板内联二级页 `AppsLite.GroupsManager.tsx`（**不用弹窗**：胶囊窗口被 Win32 区域裁剪，Modal 会溢出可见区）。二级页用 `PanelHead`（标题「网址分区」、副文「新建、编辑、排序与删除」、右侧「返回应用列表」图标按钮），替换一级面板正文（搜索框与列表不渲染），底部沿用 `.cap-foot` 与一级面板同一个 `flash` 提示（`notice`）。
  - **管理能力**：新建行（`.cap-input` 输入 +「新建」，Enter 提交、IME 组合中不提交、空名禁用）；分区行 `.cap-card.cap-gm-row`（语义色图标 + 名称 + `item_count` + 编辑 / 上移 / 下移 / 删除 4 个 22px 图标按钮，首行上移与末行下移禁用，排序用 `moveGroupByOffset` 纯函数算新顺序）；行内编辑区（名称 + 6 个颜色点 + 16 个图标网格，`选择颜色 {color}` / `选择图标 {icon}` 语义与完整分词管理一致；空名称不提交；改名与外观按需分别调用内核，部分失败保留编辑区与输入并就地 `role="alert"` 报错，可直接重试）；删除走面板内确认条（`.cap-card.cap-confirm`，`role="alertdialog"`）：写明「删除分区「X」？」与「分区内 N 个网址将移到未分组，不会删除网址。」（N 统计全部 targets 中该分区的网址、含隐藏项），取消不发请求、确认后才调用删除；删除会同时刷新分组与目标列表（网址回到未分组）。
  - **共享内核**：新建 / 重命名 / 外观 / 删除 / 排序与写后刷新全部收敛到 `src/hooks/useBrowserGroupsKernel.ts`（与 `BrowserWorkspace` 同一份实现，返回 `{status:"ok", refresh} | {status:"failed", error}`，不产文案）；`BrowserWorkspace` 改为消费内核并保持原有 Toast 与「刷新失败可重试读取」口径。胶囊把刷新失败统一拼成「{成功文案}，但列表刷新失败」（`capsule.apps.groupRefreshStale`），不谎报完全成功；读取失败显示可重试错误条。守卫：`panelConsistencyContract.test.ts`「网址分区写操作收敛到 useBrowserGroupsKernel」；行为用例见 `AppsLite.test.tsx`「AppsLite 网址分区折叠与管理」8 条。
- **搜索无已配置匹配时自动扫描本机并直接添加（2026-12-17，用户反馈「应用搜索没有添加的应用时可以扫描本机，这样就可以省一步了」；同日按「要自动扫描」改为免点击自动发起）**：
  - **触发与自动扫描**：仅当搜索词非空、已配置的应用与网址/文件夹/文件都没有匹配（且不是读取失败）时，原「没有匹配的应用」空态换成 `AppsLite.SearchScan` 区。**自动扫描**——兜底区一挂载就自动发起，无需先点按钮；口径与 `AppPicker` 搜索自动扫描一致：未扫描（无结果）先调 `loadApps()`（后端缓存命中即时返回、无缓存才真正扫描）；已有扫描结果但当前搜索词无匹配时，防抖 500ms 后 `loadApps(true)` 强制补扫一次（60s 冷却，避免每次按键都全量扫描）；扫描失败或用户取消后**不自动重试**，由「重试扫描 / 重新扫描」按手动触发（`startScan` 恒为 `loadApps(true)`）。「扫描本机应用」按钮仅作为未扫描兜底保留。进入面板 / 清空搜索本身不触发扫描；组件挂载时 `attachScanViewer()` 登记为扫描查看者，清空搜索 / 收起面板 / 切到其它视图时卸载并由 store 自动取消在途扫描。扫描结果按当前搜索词实时过滤（同一份扫描结果换关键词无需重扫）。
  - **扫描中**：状态条 `.cap-scan-status` 显示 spinner +「正在扫描本机应用…」+ 真实进度（`已发现 N 个 · 已扫描来源 x/y`，不编造百分比）+「取消扫描」（只发取消信号，文案随 store 的 `scanning / scanCancelled` 收敛，不前端假装已取消）；渐进批次到达时已匹配的结果可先展示。
  - **结果行**：`searchDiscoveredApps(scan.apps, {query, targets})` 匹配（与 `AppPicker` 共用 `lib/appDiscovery`：`tier === "invalid"` 排除、已配置自定义名也参与搜索、EXE 路径 / appKey 可命中）；默认隐藏高级项（`isAdvancedDiscoveredApp`），有命中时提供「显示高级项（N）/ 隐藏高级项」。行 `.cap-card.cap-scan-row` = `AppIcon(appKey)` + 名称（超长省略）+ 右侧动作：
    - 未添加 →「添加」：`navSaveTarget(discoveredToInput(app))` → `loadTargets(true)`；成功后目标进入已配置列表、搜索命中正常磁贴，扫描区自动让位；底部 flash「已添加「X」」（刷新失败提示「已添加「X」，但列表刷新失败」，不谎报完全成功；保存失败提示真实原因并保留结果行）；
    - 已保存但隐藏（同 app_key）→「恢复显示」：只 `navUpdateTarget(id, { hidden: false })` + `loadTargets(true)`，不新建目标、不覆盖自定义名称/收藏；
    - 已保存且可见 → 只读文案「已添加」。
  - **空结果 / 失败 / 取消**：扫描完成无匹配 →「本机扫描完成，未找到匹配「{query}」的应用」+「重新扫描」；取消或部分来源诊断（`scanDiscoveryIssueText`）导致结果不完整时改为说明结果可能不完整（有结果时顶部状态条提示）；扫描失败（无可用结果）→「应用扫描失败：{error}」+「重试扫描」；首次取消且无结果 →「扫描已取消，可重新扫描」+「重新扫描」。全部状态文案走 `capsule.apps.scan*` 双语文案。
  - **共享内核**：自动扫描（未扫描 `loadApps()`、无匹配防抖补扫 `loadApps(true)`、失败/取消不自动重试）、扫描状态派生 / 进度与完整性判断 / 扫描结果匹配 /「已添加 · 可恢复 · 可添加」判定 / `startScan · cancelCurrent · addDiscovered` 全部收敛到 `src/hooks/useAppDiscoveryScan.ts`，本组件只做胶囊样式与底部 flash 文案；完整应用中心的同名兜底 `apps/AppsPanel.SearchScan.tsx` 消费同一 hook（视图仅样式与提示渠道不同，自动扫描随之生效）。来源诊断文案 `scanDiscoveryIssueText / scanProgressIssueText` 与字段映射、搜索口径统一放在 `lib/appDiscovery.ts`（`AppPickerScanStatus` 保留原导出名）。
  - **守卫**：`panelConsistencyContract.test.ts`「本机扫描结果映射/搜索口径共用 lib/appDiscovery：添加页与胶囊/完整面板搜索扫描同一份内核」；行为用例见 `AppsLite.test.tsx`「AppsLite 搜索无匹配 → 扫描本机并直接添加」5 条（自动首扫·进度·取消、扫描后过滤并直接添加、无匹配与自动补扫·失败后手动重试、已隐藏项恢复显示不新建、高级项折叠与部分来源失败提示）。
- **全局搜索二级视图（2026-12-17，用户要求「胶囊面板加一个全局搜索框 / 胶囊里」）**：胶囊里直接搜，不跳完整工作台。
  - **入口**：一级面板头部统一增加「全局搜索」图标按钮（`PanelSearchProvider` 提供 `open/active`，`PanelHead` 消费；带 `back` 的二级视图与搜索视图自身不显示；「更多」面板同样可见，不占轨道槽位、不改轨道几何）；胶囊窗口内 `Ctrl+F`（兼容工作台同源的 `Ctrl+Shift+F`；按住不放的 key repeat 不来回翻转）打开（折叠态先 `reveal` 再展开），再按一次退出搜索视图回到当前分类面板；切换分类槽位 / 收起面板时清掉搜索视图状态（再展开回到当前分类）。
  - **形态**：复用面板区渲染 `CapsuleSearchLite`（`.cap-gs`），不弹浮层/居中弹窗（胶囊窗口被 Win32 区域裁剪）：`PanelHead`（返回「返回面板」+ 标题 + 副文）+ `SearchField`（`.ui-search--capsule`）+ 13 个分类横向滚动 `Segmented`（分类条拆为 `CapsuleSearchCategories.tsx`，`.cap-seg--scroll`，滚轮横向滚动复用 `attachHorizontalWheelScroll`、两侧可滚渐隐收边与任务分段同一套 `.cap-gs-cats[data-fade-*]` 规则，切分类后选中 chip 滚入可见范围）+ `.cap-gs-body` 内部滚动 + `.cap-foot` 键位提示（↑↓ 选择 · Enter 打开 / Esc 返回）。空查询显示最近搜索（与工作台同一 localStorage key，可清除）；错误态带重试；启动失败 / 导航失败 / 不支持类型用面板内 `.cap-gs-notice`（胶囊里 Toast 会被裁掉）。
  - **交互细节（2026-12-18，用户要求「优化交互」）**：
    - **Esc 逐级返回**：搜索二级视图在场时第一次 Esc 只退回当前分类面板（与「返回面板」同一出口 `exitSearch`），再按一次才由外壳 `closePanel` 收起面板；输入法组合取消候选由弹层栈分发器的 `isComposing` 守卫先行放行（不会顺手退出搜索）。
    - **焦点归还**：退出搜索（返回按钮 / Esc / 快捷键再按）后焦点回到面板头部搜索入口 `[data-cap-search-trigger]`；走轨道切分类 / 收起面板 / 点 X 不抢焦点。
    - **输入法不搜中间态**：组合期间（`useImeComposition`）只更新输入框文本，不发请求、不按 Enter 打开条目；`compositionend` 用最终落字文本以 0ms 调度立即检索（不再多等 220ms 防抖）。Enter 确认候选（`keyCode 229` / `isComposing`）不误触打开。
    - **连续输入不闪空**：输入新关键词时保留上一份结果做淡化占位（`.cap-gs-results[data-stale="true"]`：0.55 透明度 + `pointer-events:none` + `aria-busy`，高亮沿用该份结果自己的 `results.query`），刷新中 Enter 被 `loading` 守卫拦住、不打开旧条目；新结果返回即替换。切分类 / 清空 / 重试 / 点最近搜索仍直接清空并显示「搜索中…」。
    - **分类点击续打**：鼠标点分类 chip 后焦点自动回到输入框（click capture 记录指针来源 `pointerPickRef`），选完分类可直接继续输入；键盘在分段条上用 ←→ 切换时焦点留在 tab 上。
    - **滚动与播报**：新结果 / 切分类 / 重试后 `.cap-gs-body` 滚回顶部；读屏由 `.sr-only role="status"` 播报「共 N 条结果」，无匹配由空态自身 `role="status"` 播报（不重复出声）。
  - **结果**：沿用 `global_search` 只读命令与 `GlobalSearchResults`（分组、图标、命中高亮、键盘选中态同一份），分类含组件库合并（`globalSearchComponents`）；输入防抖 220ms、`seq` 乱序防护与工作台一致。`GlobalSearchResults` 新增可选 `capsule` 变体：胶囊里的结果条目与最近搜索行统一挂 `.cap-card.is-interactive`（卡面 / 1px ring / 圆角 `--cap-radius-control` / hover·焦点走全局卡片），键盘选中项（`.active`）在卡面上叠强调色 ring；组头用 `--cap-font-group-title` + `--font-weight-group-title`（700）+ `--cap-text-1`，组内 6px 卡缝、组间 8px；弹窗形态不受影响，仍是扁平行。`.cap-gs .gs-*` 只在胶囊内把表面/字号收敛到 `--cap-*`，分组头改非 sticky 避免半透明面板上出现实色底块。
  - **跳转**：应用结果在胶囊内 `navNavigate(id, { action: "focus_or_launch" })` 直接启动；Agent 结果走 `agents + sourceId/sessionId/refId` 跨窗；其余分类经 `openWorkbench({ tab, locate })`（`searchResultTab` 映射，工作台路由 `component-library` 同步补进 Rust `WORKBENCH_TABS`），工作台导航提交后调用 `navigateToSearchTarget(..., requestLocate)` 复用现有 `pendingLocate` 定位链路精确落到条目（规划分类走已注册 `planningNavigation`）；`WorkbenchNavTarget` 新增可选 `Locate` 字段（Rust `WorkbenchNavLocate` 归一化校验 + camelCase 序列化）。
  - **测试**：`CapsuleSearchLite.test.tsx`（17 例）、`CapsuleDock.test.tsx`「全局搜索入口」8 例、`capsuleUiSpec.test.ts` 刻度守卫；`WorkbenchShell.test.tsx` 跨窗 locate 写入 / 无效拒绝；Rust `workbench_nav_locate_normalizes_and_serializes_camel_case`。

## 6·6 提示层（tooltip）：气泡永不被面板裁掉

胶囊窗口是 Win32 `SetWindowRgn` 硬裁剪，可见区 = 轨道轮廓 ∪ 面板圆角矩形；面板右/上边缘之外就是窗口外像素。所以提示层的收敛区不能是整窗视口。

- **裁剪容器**：提示层测量时解析锚点最近的 `.capsule-panel` 作为裁剪容器，可用区 = 面板内容盒 ∩ 窗口矩形；请求方向放不下自动换向，两侧都放不下时贴空间更大的一侧，绝不越界。锚点不在面板内（整窗场景）时行为不变：按视口收敛，主方向放不下返回 `null` 交回 Popover 自己 flip。容器矩形为 0/异常时安全退化到整窗，不要 return `null`（会把气泡消掉）。
- **统一入口**：可交互控件一律用 `data-tip`，由 `TooltipLayer` 统一渲染（`--cap-*` 主题化气泡）；只有非交互的文本截断（长路径/文件名 span）保留原生 `title`。同一标签不允许同时挂 `data-tip` 与 `title`（守卫 `tooltip-guard`）。控件若已有独立提示机制，用 `data-tip-skip` 退出回退。
- **模块边界**：定位纯函数在 `src/components/ui/tooltipPosition.ts`（不读 DOM、不依赖 React，直接单测），事件编排/状态机/渲染留在 `TooltipLayer.tsx`；新增定位规则加在纯函数里并补 `tooltipPosition.test.ts` 用例，不要在组件里分叉。
- 收起态的 56px 轨道翼片同样是裁剪区，轨道自己的提示不得被气泡压住。

## 6·7 层级切换动效：方向必须与操作一致

不看内容也要能感到「进去了」还是「退出来了」，只做淡入淡出不成立。

- 过渡实现集中在 `src/components/capsule/FilesLite.motion.ts`：`resolveFilesViewMotion` 判定 `in`/`out`/`none`（首挂与同视图刷新为 `none`；home→places/dir、places→dir、dir→严格子目录为 `in`；反向与父/兄弟目录为 `out`），`useFilesViewMotion` 出 `className` / `dataMotion` / `viewKey`。
- 动画本身：`cap-fs-motion-in`（`translateX(14px) scale(.985)` → 归零）与 `cap-fs-motion-out`（`translateX(-14px)`），160ms、`cubic-bezier(0.22,1,0.36,1)`、`fill both`；容器加 `cap-fs-motion-slot`（`flex: 0 0 auto`）避免动画期间挤压布局。
- `prefers-reduced-motion: reduce` 下 `animation: none`。
- 切换视图要换 `key`（`viewKey`），否则同元素只改数据不会重播动画。

## 7. 响应式

面板 `container-type: inline-size`，三档：

| 宽度 | 变化 |
|---|---|
| ≤300 | 标题 16、sub 只留数字摘要、行内动作收成图标、chip 单行滚动 |
| 301–379 | 基准档（默认 340） |
| ≥380 | 允许两列 chip；文件面板副行显示完整路径 |

1px 线一律用 `outline` / `box-shadow` 画，不用 `border`：125%/150% DPI 下 1px border 会被亚像素吞掉。

## 8. 验收

1. `npx vitest run src/lib/capsuleUiSpec.test.ts`（刻度守卫）
2. `styles-themes` / `styles-flat`（既有样式契约）
3. 六面板 × 四态（列表/空/错误/加载）× 两主题 × 100/125/150% 走查
4. 13 寸与 24 寸真机各一轮（`docs/acceptance/2026-12-capsule-ui-refine/`）