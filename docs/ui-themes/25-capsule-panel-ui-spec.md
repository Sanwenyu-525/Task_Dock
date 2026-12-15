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
| Card | 「一格一实体」：应用磁贴、投递目标、文件组 | `--cap-radius-card`（14） | 无（1px ring） | `--cap-card-face` |
| Control | 输入框、分段、图标按钮、行内 mini | `--cap-radius-control`（10） | `--cap-shadow-soft`（仅控件） | `--cap-chip-face` |
| Pill | tag / pill / badge / 链接 / 进度条 | `--radius-pill` | 无 | `--cap-accent-soft` / `--cap-chip-face` |

**长列表不用 Card**：行数 > 3 的列表一律「扁平行 + 1px 发丝线 + hover 底色」。卡片只留给"一个格子里塞了一张缩略图/一组信息"的场景。

### 2.2 字号（四档）

| 档 | token | 用途 | 字重 |
|---|---|---|---|
| 18 | `--cap-font-title`（=`--font-size-section-title`） | 面板标题 | 650 |
| 13 | `--cap-font-body`（=`--font-size-secondary`） | 行主文、按钮文字、输入文字 | 600 / 500 |
| 11 | `--cap-font-meta`（=`--font-size-micro`） | 副行、说明、底栏、分区标题、mini 按钮 | 600 / 500 |
| 10 | `--cap-font-num`（=`--font-size-10`） | **仅**数字徽标、角标、优先级 | 650 |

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
| 头部 | `.cap-head` / `.cap-title` / `.cap-sub` | 标题 18/650；sub 11/`--cap-text-3`；动作 32 |
| 关闭 | `.cap-close` | 32×32，透明底，hover 7% 中性底，焦点 outline |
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
- **横向滚动分段 + 计数徽标**（任务 7 段）：`.cap-seg--scroll` 允许按钮按文字宽度排布并横向滚动，计数徽标 10px/650 用 `aria-hidden` 不进入可访问名称；统计未加载/失败时不渲染数字。切换选中项后将其滚入可见范围。
- **文件只读浏览**（首页/位置/目录）：首页保留收藏/最近并加「位置与驱动器」入口；目录页复用 `PanelHead`（返回/刷新在非拖拽 `actions` 区），行结构为「主按钮 + 28px 行尾动作」，不使用完整文件工作区的虚拟列表、树或拖拽。
- **文件首页精修（2026-12-15 第二轮）**：顶部 28px 快速访问 chip（桌面/下载/文档/图片，读不到整条隐藏）；收藏/最近同时存在时才出现 11px 分区标题；首页副文显示父目录（完整路径在 title 与复制按钮），行尾复制/显示按钮为中性幽灵样式，不逐行铺强调底。
- **文件位置视图**：系统目录与磁盘都有时按 `常用位置`/`磁盘` 分区；可用卷副文写「可用 X / 共 Y」并在行内加 3px 容量条（`aria-hidden`），不可用卷仍禁用。
- **文件目录工具栏**：32px 紧凑搜索框 + 28px 排序 pill（名称/时间/大小，点击循环，目录始终优先）+ 28px 隐藏文件开关（`aria-pressed`）；筛选只作用于已载入条目，还有下一页时页脚显示「匹配 / 已载入」。
- **统计与可点控件不得放进 `PanelHead` 的拖拽文字容器**：`sub` 保持纯文本或既有重试按钮语义；新的可点摘要（任务计数等）放分段控件或独立行。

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