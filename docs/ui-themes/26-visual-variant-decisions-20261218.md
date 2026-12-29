# 26 · 视觉方案选型决策（2026-12-18 用户确认）

> 状态：已确认（用户逐组选择，允许同组并存多案） · 适用：全局公共组件、胶囊面板 `.cap-*`、页面级卡片与动效
> 来源：选择板 `output/component-four-options.html`（在线版 `app_17m5qyfkew7`），18 组 × 4 案
> 上游约束：[21 样式治理](21-style-component-governance.md) §3.2/§7 · [25 胶囊面板刻度](25-capsule-panel-ui-spec.md) · [24 加载状态](24-loading-states.md) · [17 CSS 层序](17-css-layer-and-style-architecture.md)
> 守卫：`src/lib/capsuleUiSpec.test.ts`（胶囊刻度）／`panelConsistencyContract.test.ts`（面板一致性）／各组件单测

## 1. 选型结论总表

「选定」是用户勾选的全部方案；「默认」是该组只能出现一种时的取值；多选组按 §3 的场景分配执行。

| 组 | 组件 | 选定 | 默认 | 落地位置 |
|---|---|---|---|---|
| 00 | 面板表面质感 | A 哑光纯白 | A | 表面 Token（`--wing-panel-*` / `--card-face`），不动结构 |
| 01 | 主按钮 | D 悬浮胶囊 | D | `styles-ui/form-controls.css` 主按钮族 |
| 02 | 图标按钮 | A / B / C / D | A | `.cap-iconbtn` + 三个修饰词 |
| 03 | 输入框 | 未选 | 保持现状 | `.cap-input` / `SearchField` 不改造 |
| 04 | 分段控件 | A / C / D | A | `.cap-seg`、`SectionTabs`、筛选 chip |
| 05 | 开关 | A / C / D | A | `Switch`（`Toggle.tsx`） |
| 06 | 勾选 | B / C / D | B | `Checkbox` / `MotionCheck` / 胶囊行勾选 |
| 07 | 卡片 | A / B / C / D | A | `.surface-card`、`.cap-card`、浮层卡 |
| 08 | 列表行 | A / B | A | `.ui-list-row`、`.cap-item` |
| 09 | 标签与徽标 | B 描边胶囊 | B | `.cap-tag` / `.cap-badge` / `StatusBadge` |
| 10 | 应用磁贴 | A / B / C | A | `.cap-aux-chip`、应用面板磁贴 |
| 11 | 提示条 Toast | A / B / C / D | B | `.toast-stack`、面板内 `.cap-file-notice` |
| 12 | 确认交互 | A 面板内联卡 | A | 面板内 `.cap-confirm`；全局仍用 `ConfirmDialog` |
| 13 | 气泡提示 | B / D | B | `TooltipLayer`、`Tooltip` |
| 14 | 进度条 | A / B / C | A | `.cap-progress`、任务/同步进度 |
| 15 | 空状态 | A / B / C / D | A | `EmptyState`、可拖入落区、列表内空态 |
| 16 | 层级切换动效 | A / B | A | `FilesLite.motion.ts`、面板内二级视图 |
| 17 | 悬停 / 按压反馈 | A / C / D | A | 卡片、磁贴、主按钮、引导入口 |

## 2. 不可突破的统一约束

选型只决定「形态方向」，刻度与契约仍以既有规范为准：

- **字号**只有 18 / 13 / 11 / 10 四档（[25 §2.2](25-capsule-panel-ui-spec.md)），不得为贴合造型新增 12 / 12.5 / 9.5。
- **间距**走 4px 节奏；面板左右边界只有 `--cap-pad-inline` 一个来源。
- **1px 线**一律 `outline` / `box-shadow`，不用 `border`（125%/150% DPI 会被亚像素吞掉）。
- **焦点**只有 `outline: 2px solid var(--accent); outline-offset: -2px`；容器型 focus 仍走 1.5px + 4px 淡外扩的既有例外。
- **层级**走 `--z-*` 与 `overlayStack`，不得靠调 `z-index` 或第二套 Escape 监听。
- **动效**必须有 `prefers-reduced-motion: reduce` 降级；新增位移 ≤ 6px、时长 ≤ 260ms，超出需说明理由。
- **深色主题**与两套预设（`dream-gradient` / `liquid-glass`）逐一对照，禁止硬编码 hex 与浅色块残留。
- **同页混用上限**：07 卡片同页最多两种变体；02 图标按钮同一区域只用一种（`A` 或 `C`，不并排混）。

## 3. 逐组落地口径

### 00 面板表面：A 哑光纯白

- 面板与卡片走纯色表面 + 1px 发丝内描边，不再对面板本体叠 `backdrop-filter`；毛玻璃只保留给浮层（07-C）。
- 浅色 `--cap-card-face` 继续按 [25 §2.1](25-capsule-panel-ui-spec.md) 把 `--c-ink` 压进 `--c-paper`（约 7%），保证卡面与面板可见区分。
- 验收：真机像素采样，卡面 ≠ 面板，环线可见。

### 01 主按钮：D 悬浮胶囊

- 形态：全圆角（`--radius-pill`）、`--surface-raised` 底、1px ring + `--shadow-md`；文字/图标用 `--text-primary`，**不用反白**。
- 交互：hover `translateY(-2px)` + `--shadow-lg`；active `translateY(0) scale(.95)`。
- 危险动作不走本变体（仍用实心红），避免「删除」看起来像轻量操作。
- 深色主题用 `--surface-raised` + `rgba(255,255,255,.10)` ring 保证可见。

### 02 图标按钮：四案并存，按场景分配

| 变体 | 类名修饰 | 用在哪 |
|---|---|---|
| A 中性幽灵 | 默认（现状） | 面板头、关闭、行尾常规操作 |
| B 浮起圆底 | `.is-raised` | 需要明确"可点"的独立工具按钮、空态引导 |
| C 描边显现 | `.is-outlined` | 工具栏成组按钮、目录工具栏 |
| D 扩散填充 | `.is-flood` | 首次使用/新手引导、一次性强调 |

- 命中区恒 ≥ 32×32；常态 `background: transparent`（[25 §4](25-capsule-panel-ui-spec.md)），变体只改 hover/active 表达。

### 03 输入框：保持现状（用户未选）

- 不改造 `.cap-input`、`SearchField`、`.input-embedded` 的聚焦环与 `.cap-ws-textarea` 的层叠修正。
- 后续若补选，再单独开一条变更，不与本轮其它批次混提交。

### 04 分段控件：A / C / D

- **A 滑动胶囊**：面板主分段（任务 8 段、应用类型）、`Segmented`。
  - 滑块位置用 `--i` 变量 + `transform: translateX(calc(var(--i) * 100%))`，过渡 260ms `cubic-bezier(.3,1.15,.4,1)`。
- **C 下划线**：页面级横向页签（`SectionTabs`）。整组轨道画一条连续中性底线，选中强调线叠加在同一基线，**不再另画第二层下边线**（[21 §3.2-6](21-style-component-governance.md)）。
- **D 强调胶囊**：chip 式筛选（`.cap-filters`、`.cap-fs-quick`）。
- B 实心填充不采用，避免与主按钮抢强调。

### 05 开关：A / C / D

- **A 经典滑块**：全局默认（`Switch`）。
- **C 状态文字**：需要「开/关」字面可读处（设置页长列表、无障碍要求高的位置）。文字 9px 不可用 → 按 [25 §2.2](25-capsule-panel-ui-spec.md) 用 10px，并保留 `aria-checked`。
- **D 弹性发光**：仅首启引导、一次性开关，不做常态。

### 06 勾选：B / C / D

- **B 圆形勾选**：任务完成、待办勾选（默认）。
- **C 描边勾画**：批量选择、列表多选，选中不填色块，避免整列色块过重。
- **D 卡片勾选**：整行即卡片的候选列表（投递目标、能力缺口等）。
- 命中区 ≥ 32px（`::after` 透明层扩命中，不改布局）。

### 07 卡片：四案分工

| 变体 | 类名/场景 | 规则 |
|---|---|---|
| A 浮雕白卡 | 默认信息卡（`.surface-card`） | 纯色卡面 + 1px ring + `--shadow-sm`，hover 上浮 3px |
| B 发丝描边 | 次级 / 嵌套卡 | 无底无阴影，只留 1px 描边，hover 铺 `--surface-hover` |
| C 柔光玻璃 | 浮层 / 悬浮卡 | 唯一允许 `backdrop-filter` 的卡片，需 1px 高光 |
| D 渐变描边 | 可点跳转、推荐入口 | 每页 ≤ 1 个，`background: linear-gradient(...) padding-box, gradient border-box` |

- 卡片内部不再自带卡面，形状差异只覆盖 `--cap-card-radius`（[25 §2.1·1](25-capsule-panel-ui-spec.md)）。

### 08 列表行：A / B

- **A 发丝线扁平行**：> 3 行的长列表（默认，`.ui-list-row` / `.cap-item`）。
- **B 卡片行**：≤ 6 条的重点列表，行间 6px 卡缝，hover 上浮 1px。
- 长列表**不用卡片**（[25 §2.1](25-capsule-panel-ui-spec.md) 硬规则）。

### 09 标签与徽标：B 描边胶囊

- 标签：透明底 + 1px 描边 + 次要色文字；hover 描边与文字转强调色；选中态才填充 `--accent-soft`。
- 徽标：描边小胶囊，数字保持 10px/650 `tabular-nums`。
- **状态色不靠底色辨认**：`.cap-state` 仍必须有文字（[25 §4](25-capsule-panel-ui-spec.md)）。
- 字号档位不变，仅替换填充策略。

### 10 应用磁贴：A / B / C

- **A 圆角方形**：应用磁贴默认（40px、14 圆角、色相浅底 → hover 实心）。
- **B 圆形描边**：网站 favicon、头像类条目（`WebsiteFavicon` 容器）。
- **C 玻璃发光**：悬浮 dock / 胶囊轨道上的大图标。
- 去掉「首字母圆点」以外的第二种占位表达，失败回退统一走 A 的浅底字形。

### 11 提示条 Toast：四案按位置分配

| 变体 | 位置 | 用途 |
|---|---|---|
| A 底栏内联 | 面板底边 | 面板内结果（替代部分 `.cap-file-notice`），带「撤销」 |
| B 顶部滑入 | 整窗顶部居中 | 全局轻提示（默认） |
| C 悬浮胶囊 | 整窗底部居中 | 成功反馈，2.4s 自动消失 |
| D 浮卡带关闭 | 右下角 | 需停留/可操作的提示，带关闭按钮 |

- 多条提示各自计时、不覆盖前一条（[21 §3.2-7](21-style-component-governance.md)）；层级走 `--z-toast`。

### 12 确认交互：A 面板内联卡

- 面板内（含胶囊被 Win32 裁切的场景）一律用 `.cap-confirm` 内联卡，不弹全局 `Dialog`。
- 按钮顺序沿用 [21 §6-9](21-style-component-governance.md)：确认在前、取消最右；危险确认初始焦点在取消。
- 全局页面仍用 `ConfirmDialog`，不因本决策改造。

### 13 气泡提示：B / D

- **B 浅色卡片 + 箭头**：全局 `Tooltip` 默认，跟随主题（`--surface-raised` + 1px ring + `--shadow-md`）。
- **D 玻璃气泡**：面板内 `TooltipLayer`（`--cap-*` 主题化）。
- 同一标签禁止同时挂 `data-tip` 与 `title`（守卫 `tooltip-guard`）；裁剪容器逻辑不变（[25 §6·6](25-capsule-panel-ui-spec.md)）。

### 14 进度条：A / B / C

- **A 细轨填充**：线性进度默认（6px 轨 + 强调色填充）。
- **B 分段刻度**：多步任务（「x/y 步骤」、复制批次），可数剩余段数。
- **C 流光光带**：时长未知的加载；此时**不显示百分比**（[24 加载规范](24-loading-states.md) 语义一致）。
- 三者都需 `role="progressbar"` 与 `aria-valuenow`（未知时长时省略 `aria-valuenow`）。

### 15 空状态：四案按场景

| 变体 | 场景 |
|---|---|
| A 居中经典 | 页面级 / 整块空态（默认） |
| B 虚线落区 | 可拖入区域（收集箱、文件面板） |
| C 横向内联条 | 列表内单条空态，不撑高度 |
| D 柔光浮标 | 首次引导，仅出现一次 |

- 单一空态提示与主要操作成组居中，复用 `EmptyState`，不新造空态基类。

### 16 层级切换动效：A / B

- **A 横向滑入**：目录层级（列表 ↔ 目录 ↔ 详情），沿用 `FilesLite.motion.ts` 的 `in/out/none` 判定与 `viewKey` 重挂载。
- **B 淡入上浮**：面板内二级视图（速录卡、解析预览、提醒面板）等非目录层级，位移 10px、时长 220ms。
- 两者都保留 `prefers-reduced-motion: reduce` → `animation: none`。

### 17 悬停 / 按压反馈：A / C / D

- **A 上浮投影**：卡片、磁贴、列表卡行（位移 ≤ 4px）。
- **C 光泽扫过**：主按钮 hover 一次扫光，`pointer-events: none`，不做循环。
- **D 描边呼吸**：仅引导入口，`animation-iteration-count: 3` 后停，不做常驻呼吸（避免注意力噪音）。

## 4. 实施批次

| 批次 | 范围 | 涉及文件 | 验收 |
|---|---|---|---|
| 1 基础控件 | 01 主按钮、02 图标按钮、05 开关、06 勾选、09 标签徽标 | `styles-ui/form-controls.css`、`styles-ui/accessibility.css`、`styles.css` 的 `.cap-iconbtn/.cap-tag/.cap-badge`、`Toggle.tsx`、`MotionCheck.tsx` | `capsuleUiSpec`、`Toggle`/`MotionCheck` 单测、960/1280/1600 三档 × 明暗截图 |
| 2 容器与列表 | 00 表面、07 卡片、08 列表行、10 磁贴、15 空状态 | `styles-tokens.css`、`styles-themes.css`、`styles-components.css`、`primitives.css`、`EmptyState` | 像素采样 + 长列表/空数据/长标题走查 |
| 3 反馈层 | 11 Toast、12 确认、13 气泡、14 进度 | `styles.css`（toast/cap-confirm/cap-progress）、`TooltipLayer`、`Dialog` 调用点 | 多条提示并发、裁剪容器内气泡、`role/aria` 断言 |
| 4 动效 | 04 分段、16 层级动效、17 悬停按压 | `.cap-seg`、`FilesLite.motion.ts`、卡片/按钮交互态 | `reduced-motion` 降级、方向与操作一致 |

每批独立提交，产物与证据分开；批次之间不改动上批已验证的选择器契约。

## 5. 落地前置条件与风险

- **工作树现状**：当前分支 `main` 有大量未提交改动（274 文件，含 `src/styles.css` 8331 行变更），归属另一任务。落地前需确认这些改动的提交边界，本决策的改动只按精确路径 `git add`，不夹带他人改动。
- **重型构建**：Windows 本机重型构建按物理内存使用率（低于 85%）准入，可并行；验收优先复用用户手动 Dev 实例（当时的 `AGENTS.md` §5）。
- **未选组**：03 输入框保持现状，待用户补选后单独变更。
- **冲突处理**：本文件与 25 / 21 冲突时，刻度与治理规则以 25、21 为准；本文件只决定形态方向。

## 6. 实施记录

### 2026-12-18 · 批次 1（基础控件）

| 组 | 落地内容 | 文件 |
|---|---|---|
| 01 | `.btn.primary` 改「悬浮胶囊」：全圆角、`--surface-raised` 面、1px 环 + `--elev-1`、文字用 `--accent`；hover 抬 2px 换 `--elev-3`、active 回弹 `scale(.95)`；分裂按钮分隔线改用 accent 22% | `src/styles-components.css` |
| 02 | 新增 `is-raised` / `is-outlined` / `is-flood` 三个 `.cap-iconbtn` 修饰词，常态仍无底无边，只改 hover/active 表达 | `src/styles.css` |
| 05 | `Switch` 增加 `is-labeled`（轨道内 10px「开 / 关」字面，装饰性 content，真实状态仍由 input 提供）与 `is-glow`（首启引导专用回弹 + 泛光）；深色主题字面改深色（深色强调色为 `rgb(165,168,255)`） | `src/styles-ui/form-controls.css` |
| 06 | `Checkbox` 默认改圆形；新增 `is-sketch`（描边勾画，选中不填色块、对勾 0.28s 画入）与 `is-card`（整行卡片式，选中铺柔底 + 强调描边） | `src/styles-ui/form-controls.css` |
| 09 | `.cap-tag` / `.ui-status-badge` / `.cap-badge` 改「描边胶囊」：透明或 chip 底 + 1px 描边，hover 才铺柔底；字号与尺寸档位不变 | `src/styles.css`、`src/styles-ui/form-controls.css` |
| 共性 | 减少动画时取消主按钮位移、`is-flood` 扩散与 `is-glow` 回弹 | `src/styles-ui/accessibility.css` |

验证：

- `capsuleUiSpec` / `styles-flat` / `styles-focus-and-accent` / `styles-entry-contract` / `styles-entry-scope` / `styles-page-scroll` / `styles-horizontal-navigation` / `styles-dialog` / `styles-capsule-selection` / `StatusBadge` / `MotionCheck` / `Toggle`：通过。
- 新增守卫约束：`.cap-badge` 与 `.cap-iconbtn.is-raised` 不得写 `background: var(--cap-card-face)`（Card 级表面只能由 `.cap-card` 提供），改用 `--cap-chip-face` / `--cap-chip-face-hover`。
- 静态夹具截图（`.tmp/batch1-controls-harness.html`、`batch1-zoom.html`，1280 宽 + 3× 放大 + 明暗两主题）：主按钮形态、开关字面对比度、圆形/描边/卡片勾选、描边标签均符合预期。
- **未覆盖**：真机 Windows 原生窗口与 960 / 1600 两档宽度走查未执行（本机同一时间只允许一路重型构建，Dev 实例归属用户）；批次 1 的 02 三个修饰词尚无调用点，只提供可用形态，接入留给使用它们的页面改动。
- **未提交**：`src/styles.css` 的 `.cap-iconbtn` / `.cap-tag` / `.cap-badge` 改动留在工作区——该文件同时包含其它任务的 8000+ 行未提交改动，按当时的 `AGENTS.md` §3 不得与本任务混提交；等该文件归属明确后再单独提交。

### 2026-12-18 · 批次 2（容器与列表）

| 组 | 落地内容 | 文件 |
|---|---|---|
| 00 | 核对结论：面板与卡片本体本就不叠 `backdrop-filter`（只浮层用），浅色卡面已按 25 §2.1 压 ink 一档，**无需改动** | — |
| 07 | 新增 `.cap-card.is-flat`（发丝描边）/ `.is-glass`（柔光玻璃，卡面上唯一可用背景模糊）/ `.is-gradient`（渐变描边，需 1px 透明边才能显示 border-box 渐变）；三个变体写成普通类选择器，不能用 `:where()`（权重 0 会被 `.cap-card` 盖掉） | `src/styles.css` |
| 08 | `.ui-list-row.is-card` 卡片行（`--card-shadow` + `--shadow-raised`、悬停上浮 1px、选中强调描边）；`.cap-item.is-card` 同口径（间距走 `--space-1` 以保持 4px 节奏） | `src/styles-components.css`、`src/styles.css` |
| 10 | `.cap-aux-chip.is-round`（圆形 favicon 条目）/ `.is-glass`（悬浮 dock 大图标） | `src/styles.css` |
| 15 | `EmptyState` 新增 `layout="inline"`（C 横向内联条，grid 三列：图标 / 文字 / 右侧操作）与 `glow`（D 柔光浮标，径向柔光 + 上浮，`reduced-motion` 下停） | `src/components/ui/EmptyState.tsx`、`src/styles-components.css` |

验证：`capsuleUiSpec`、`EmptyState`（新增 1 例，覆盖默认不生成类名与 `is-inline` / `is-glow` 组合）、`styles-flat`、`styles-focus-and-accent`、`styles-entry-contract`、`styles-capsule-selection`、`styles-page-scroll` 共 69 例通过；静态夹具 `.tmp/batch2-harness.html` 明暗两套截图核对卡片三形态、卡片行、磁贴 B/C、空态四形态。

未覆盖与遗留同批次 1：真机 960 / 1600 走查未执行；`src/styles.css` 的 07/08/10 改动仍随该共享文件留在工作区未提交。

### 2026-12-18 · 批次 3（反馈层）

| 组 | 落地内容 | 文件 |
|---|---|---|
| 11 | 默认锚点改窗口顶部居中（B 顶部滑入，`toast-in-top` 0.18s）；`.toast.kind-success` 改品牌实底胶囊（深色主题字面改深色，避免浅紫底压白字）；新增 `placement="corner"` → `data-placement="corner"` 右下角浮卡（矩形圆角、允许两行、保留关闭按钮）。胶囊停靠期仍由更高权重的 `.dock-window.is-capsule .toast-stack` 收进面板底边 | `src/components/Toast.tsx`、`src/styles-components.css` |
| 12 | 核对：`.cap-confirm` 已是「面板内联卡」形态（面板内不弹全局 Dialog），按钮顺序沿用 21 §6-9，**无需改动** | — |
| 13 | 核对：`.ui-tooltip` 已是跟随主题的浅色卡片 + 1px 描边（B）；面板内沿用同一套并按 `.capsule-panel` 收窄可用宽度。差异：**未加箭头**——Popover 不把方位传给样式层，加箭头要改定位契约，留待单独决策 | — |
| 14 | `.cap-progress` 增加 `is-stepped`（分段刻度，调用方渲染多个 `<i>`，`.is-on` 为已完成段）与 `is-sweep`（未知时长流光，`reduced-motion` 下停） | `src/styles.css` |

验证：`Toast`（新增 1 例覆盖 `placement` 默认与 `corner`）9 例、`capsuleUiSpec` 9 例通过；静态夹具 `.tmp/batch3-harness.html` 明暗两套截图核对顶部滑入、成功胶囊、右下浮卡、进度三形态与确认条。

遗留：14 的两个变体与 11 的胶囊侧规则在 `src/styles.css`，随该共享文件暂未提交；13 的箭头未做。

### 2026-12-18 · 共享文件 `src/styles.css` 的提交（用户授权）

用户明确授权将 `src/styles.css` 的整份工作区改动单独提交。该提交同时包含本任务（批次 1–3）的胶囊侧规则与其它任务此前未提交的约 8000 行改动，按用户要求一并落库，提交信息中已注明来源。本任务在 `styles.css` 内的部分：`.cap-iconbtn` 四形态（`is-raised` / `is-outlined` / `is-flood`）、`.cap-tag` / `.cap-badge` 描边胶囊、`.cap-card` 三形态（`is-flat` / `is-glass` / `is-gradient`）、`.cap-item.is-card`、`.cap-aux-chip.is-round` / `.is-glass`、`.cap-progress.is-stepped` / `.is-sweep`。

### 2026-12-18 · 批次 4（动效与按压）

| 组 | 落地内容 | 文件 |
|---|---|---|
| 04 | **A 滑动胶囊**：`PanelKit.Segmented` 渲染 `.cap-seg-thumb`（绝对定位、`aria-hidden`），用 `useLayoutEffect` + `ResizeObserver` 实测选中按钮写入 `--cap-seg-thumb-x / -w`，下一帧置 `data-seg-thumb="ready"` 才打开 220ms 过渡（首帧不滑）；就位后选中药丸底交给滑层、按钮保持透明，未就位时退回旧的按钮选中底色（jsdom / 首帧安全）。**C 下划线**（`chrome.css` 的 `.ui-horizontal-tabs` + `useTabStrip` 滑动指示线）与 **D 强调胶囊**（`.cap-filter-chip[aria-pressed]`、`SectionTabs` segmented 的 `accent` pill）核对为已符合，无需改动 | `src/components/capsule/PanelKit.tsx`、`src/styles.css` |
| 16 | **A 横向滑入**核对为已有（`FilesLite.motion.ts` + `.cap-fs-motion-in/out`）。**B 淡入上浮**：新增 `.cap-view-rise`（translateY(10px) → 0，220ms，`reduced-motion` 停），挂到快速解析预览 `.cap-task-mode`、快速提醒面板 `.cap-task-mode` 与工作区速录卡 `.cap-ws-compose` | `src/styles.css`、`TasksLite.QuickAddPreview.tsx`、`TasksLite.ReminderPanel.tsx`、`WorkspaceLite.DetailCompose.tsx` |
| 17 | **A 上浮投影**：`.cap-card.is-interactive` 悬停上浮 2px（`reduced-motion` 取消）；**C 光泽扫过**：`.btn.primary::after` 悬停一次斜向强调色高光扫过（0.55s、不循环、`pointer-events:none`）；**D 描边呼吸**：`.ui-breathe`（1.4s × 3 次后停，仅引导入口用） | `src/styles.css`、`src/styles-components.css` |

验证：`PanelKit`（新增 1 例：滑层 `aria-hidden`、三项按钮、选中切换后几何变量写入）、`SegScrollRail`、`TasksLite`、`WorkspaceLite.compose`、`capsuleUiSpec`、`styles-capsule-selection`、`styles-entry-contract`、`styles-focus-and-accent` 共 73 例通过；静态夹具 `.tmp/batch4-harness.html`（带 `.capsule-dock` Token 作用域）明暗两套截图核对滑层三态（选中在首、选中在次、未就位兜底）与卡片上浮、主按钮扫光。

提交边界：`src/styles.css`、`src/styles-components.css`、`TasksLite.QuickAddPreview.tsx`、`TasksLite.ReminderPanel.tsx` 只含本任务改动，已提交；`PanelKit.tsx` / `PanelKit.test.tsx` 同时含其它任务未提交的全局搜索入口与返回按钮改动、`WorkspaceLite.DetailCompose.tsx` 仍是其它任务未跟踪的新文件，这三处保留在工作区未提交（功能在本地工作区已生效，提交后 CSS 无滑层元素时自动走旧选中底色兜底）。

## 7. 补充：P0 下拉选择四案（全部并入组件库）

用户在四案选择页 `output/select-component-options.html` 后决定「都加到组件库」，四案全部成为真实组件外观变体，不再二选一：

| 方案 | 落点 | 触发方式 |
|---|---|---|
| A 经典同宽 | 保持默认外观（无额外类） | `Select` 默认 `appearance="classic"` |
| B 浮岛胶囊 | `.ui-select-trigger.appearance-island` + `.ui-select-popover.appearance-island`（柔底双行触发器、图标磁贴、圆形勾选徽章） | `Select appearance="island"` |
| C 搜索分组 | `.ui-combobox.appearance-command` + `.ui-combobox-popover.appearance-command`（按 `SelectOption.group` 分组小标题、高亮项左侧强调条、底部快捷键提示与结果计数） | `Combobox appearance="command"` |
| D 分段胶囊 | `.ui-select-trigger.appearance-chips` + `.ui-select-popover.appearance-chips`（胶囊触发器 + 双列 chip 矩阵，弹层 296px 居中） | `Select appearance="chips"` |

- **Props**：`SelectOption` 新增可选 `group?: string`；`Select` 新增 `appearance?: "classic" | "island" | "chips"`；`Combobox` 新增 `appearance?: "classic" | "command"`。默认值均为 `classic`，既调用点无行为变化。
- **文件**：`src/components/ui/Select.tsx`、`src/components/ui/Combobox.tsx`、`src/styles-ui/dropdown.css`（`@layer ui` 内新增变体段，颜色全部走 Token）。
- **组件库预览**：`preview/scenarios/basic.tsx` 新增 `Select/appearance-island`、`Select/appearance-chips`、`Combobox/appearance-command` 三个场景，组件库工作台「Select / Combobox」详情可见。
- **验证**：`Select.test.tsx`、`Combobox.test.tsx`、`Combobox.pagination.test.tsx` 29 例通过；`previewRegistry` / `previewIdentity` / `previewInteractions` 通过；`previewScenarioSmoke` 中新增场景全部渲染通过（同一轮 `ShelfPanel/filled`、`ShelfPanel/empty` 两项等待超时失败，与本次改动无关）。
- **提交边界**：`preview/scenarios/basic.tsx` 与 `docs/ui-themes/19-ui-component-library.md` 同时含其它任务未提交的 MotionCheck / MotionBackButton / BootSplash 改动，本任务按选择性暂存只提交自己新增的 45 行场景与 2 行 Props 说明，其它任务改动仍留在工作区；`src/lib/componentLibrary/*.generated.ts` 在本轮之前已被其它任务改动且与源码漂移（`manifest --check` 报漂移），未由本任务重新生成。

## 8. 补充：P0 菜单与模态弹窗选型落地

### 下拉选择（已选 B / D）
B 浮岛胶囊、D 分段胶囊已随 §7 全部并入 `Select appearance="island" | "chips"`，本次无需追加代码。

### 菜单（四案全选：A / B / C / D）

| 方案 | 落点 | 触发方式 |
|---|---|---|
| A 经典列表 | 默认外观（`appearance-classic`） | `DropdownMenu` 默认 `appearance="classic"` |
| B 浮岛双行 | `.ui-menu-popover.appearance-island`（大圆角浮岛、图标磁贴、标题 + 副文） | `DropdownMenu appearance="island"` |
| C 右键上下文 | `.ui-pointer-menu.appearance-context`（内置表面 + 单行项 + 危险项，业务未另写类名时直接用） | `PointerMenu appearance="context"` |
| D 图标磁贴面板 | `.ui-menu-popover.appearance-grid`（2 列磁贴网格、隐藏分隔线/副文/快捷键） | `DropdownMenu appearance="grid"`（建议同时传 `menuMinWidth≥320`） |

- **文件**：`src/components/ui/DropdownMenu.tsx`、`src/components/ui/PointerMenu.tsx`、`src/styles-ui/dropdown.css`；预览场景 `preview/scenarios/overlayMenu.tsx` 新增 `appearance-island`、`appearance-grid`（与 A 同一组 6 个动作：打开 / 重命名 / 复制路径 / 移动到… / 收藏 / 删除）。
- **验证**：`DropdownMenu`（含 cascade / geometry）、`PointerMenu`、`Dialog.focus`、`ConfirmDialog.order` 共 42 例通过。

### 模态弹窗（已选 A / D）

| 方案 | 落点 | 触发方式 |
|---|---|---|
| A 经典居中确认 | `Dialog` / `ConfirmDialog` 默认样式（`styles-ui/dialog.css` 原有规则），核对已符合，无需改动 | 原组件默认 |
| D 命令输入对话框 | 新增 `PromptDialog`（`Dialog.tsx` 导出 + `index.ts` 导出）与 `.ui-prompt-*` 样式（`styles-ui/dialog.css`：图标磁贴 + 标题 + 说明 + 外层聚焦环输入框 + Enter/Esc 快捷键提示） | `PromptDialog` |

- **预览**：`componentIds.ts` / `registry.ts` 注册 `PromptDialog`，`preview/scenarios/overlayDialog.tsx` 新增 `open` / `closed` 两个场景（默认值「任务面板」、`maxLength=24`）。
- **2026-12-26 调整**：底部不再显示 Enter / Esc 快捷键提示（快捷键行为不变），操作靠右、保存在前、取消在后；预览默认场景改为 `closed`，避免 `open: true` 作为卡片缩略图时铺出整屏 inert 遮罩、点击穿透到底层卡片。输入法组合中的 Enter（`isComposing` / `keyCode 229`）不再触发提交，仅用于确认候选词。
- **提交边界**：`src/components/ui/index.ts`、`preview/componentIds.ts`、`preview/registry.ts`、`docs/ui-themes/19-ui-component-library.md` 同时含其它任务未提交的改动（BootSplash / 日期时间变体等），按选择性暂存只提交本任务新增行；`src/lib/componentLibrary/*.generated.ts` 已漂移（`manifest --check` 本来即失败），未重新生成，故 `previewIdentity` / `previewSourceProvenance` 对新组件缺清单项的失败属既有清单漂移，待清单统一重建后消除。

## 9. 补充：P0 左侧主导航四案并入组件库

四案已全部收敛为公共组件 `PrimarySideNav`（`src/components/ui/PrimarySideNav.tsx`），用 `appearance` 切换，四种外观共用同一组 `items` 与同一个受控 `value` / `onChange`：

| 方案 | `appearance` | 样式要点 |
|---|---|---|
| A 图标轨 | `"rail"`（默认） | 62px 窄轨、44px 图标按钮、悬停气泡、选中柔底 + 强调色、`pinned` 项沉底 |
| B 展开侧栏 | `"sidebar"` | 232px、工作区身份卡（`workspace`）、可折叠分类（`aria-expanded` / `aria-controls`）、1px 引导线、计数徽标 |
| C 浮岛胶囊轨 | `"island"` | 60px 竖向胶囊 + 阴影、选中药丸弹性滑动、计数徽标、悬停气泡 |
| D 可拖拽侧栏 | `"sortable"` | 232px、拖拽把手 + `.is-dragging` + 2px 插入指示线、`onReorder`、`Alt+↑/↓` 键盘重排 + `aria-live` 播报 |

- **统一约束**：四案选中态只用柔底 + 强调色，不画左侧强调竖线（用户 2026-12-18 要求去掉蓝色竖线）；A/B/C/D 均支持 `↑/↓/←/→` 移动焦点、`Home/End` 跳首尾、`focus-visible` 焦点环、`prefers-reduced-motion` 降级。
- **文件**：`src/components/ui/PrimarySideNav.tsx`、`src/components/ui/primary-side-nav.css`、`src/components/ui/PrimarySideNav.test.tsx`；`ui/index.ts` 导出 `PrimarySideNav` 及相关类型。
- **组件库接入**：`preview/componentIds.ts` 新增 `PrimarySideNav`，`preview/registry.ts` 登记（`interactive`、`playground: false`），`preview/adapters/PrimarySideNavAdapter.tsx` + `preview/scenarios/navigation.tsx` 新增 `rail` / `sidebar` / `island` / `sortable` 四个场景（同一组 6 个入口：任务 / 文件 / 剪贴板 / 应用 / 组件库 / 设置，默认选中「任务」）。已执行 `node scripts/component-manifest.mjs` 重建内置清单（1332 个资产），四场景随清单一起进入组件库目录。
- **验证**：`PrimarySideNav.test.tsx` 4 例通过（rail 选中与方向键、sidebar 折叠 / `aria-controls` / 计数、island 徽标与滑块、sortable 的 `Alt+↓` 重排与拖拽插入线）；`previewRegistry` / `previewScenarioSmoke` / `previewIdentity` / `previewSourceProvenance` 18 例通过；`tsc --noEmit` 仅剩 `desktop-shell` 其它任务既有报错。

## 10. 补充：P1 搜索框选型落地（A 经典描边 / B 柔底胶囊）

用户从 `output/search-component-options.html`（已发布 `app_17m9b5mepkq`）中选定 A、B 两案，并入公共组件 `SearchField`（不改变存量 `.search-box` 调用）：

| 方案 | `SearchField appearance` | 样式要点 |
|---|---|---|
| A 经典描边 | `"outline"` | 40px 白底 + 1px `--border-subtle` 描边 + 10px 圆角；`:focus-within` 强调色边框 + 3px `color-mix` 外环，图标转强调色 |
| B 柔底胶囊 | `"pill"` | 42px 全圆角 999px 胶囊，`--surface-base` 柔底无描边；聚焦抬升白面 + 强调色描边 + 3px 外环；清空按钮为圆形描边键；`trailing` 里的 `.ui-search-count` 变为强调色胶囊徽标 |

- **文件**：`src/components/ui/SearchField.tsx`（新增 `SearchFieldAppearance` 与 `appearance?: "default" | "outline" | "pill"`，默认 `default` 保持原样）、`src/styles-ui/form-controls.css`（追加 `--outline` / `--pill` / `.ui-search-count` 规则）、`src/components/ui/SearchField.test.tsx`。
- **组件库预览**：`preview/scenarios/basic.tsx` 的 `searchFieldScenarios` 新增 `appearance-outline`、`appearance-pill`；已重新执行 `node scripts/component-manifest.mjs` 更新 Props 清单。
- **验证**：`SearchField.test.tsx` 8 例通过；`previewRegistry` / `previewScenarioSmoke` / `previewIdentity` / `previewSourceProvenance` 18 例通过；`tsc --noEmit` 无本任务相关报错。选项页自检：四案输入「任务」均匹配 5 条、无结果均显示空态、清空恢复 12 条、Esc 均生效。

## 11. 补充：P1 数值输入选型落地（B 柔底胶囊 / C 浮岛计数）

用户从 `output/number-component-options.html`（已发布 `app_17m9efnnsh5`）中选定 B、C 两案，并入公共组件 `NumberInput`（不改变存量默认外观）：

| 方案 | `NumberInput appearance` | 样式要点 |
|---|---|---|
| B 柔底胶囊 | `"pill"` | 44px 全圆角胶囊，`--surface-base` 柔底无描边；步进键为 30px 圆形描边键（悬停描边转强调色）；聚焦抬升白面 + 强调色描边 + 3px 外环 |
| C 浮岛计数 | `"island"` | 68px 浮岛卡（`--shadow-overlay`）+ 可选顶部 `caption` 小标题 + 24px 大号数值 + 40px 磁贴按钮（− 描边、+ 强调实底）；聚焦投影转强调色外环 |

- **文件**：`src/components/ui/NumberInput.tsx`（新增 `NumberInputAppearance`、`appearance?: "default" | "pill" | "island"`、`caption?: ReactNode`）、`src/styles-ui/form-controls.css`（追加 `--pill` / `--island` 规则）、`src/components/ui/NumberInput.test.tsx`。
- **组件库预览**：`preview/scenarios/basic.tsx` 的 `numberInputScenarios` 新增 `appearance-pill`、`appearance-island`（value 12、min 0、max 99、单位「个」、小标题「并发上限」）；已重新执行 `node scripts/component-manifest.mjs`。
- **验证**：`NumberInput.test.tsx` 4 例通过（默认步进与边界禁用、输入钳制、pill 类与后缀、island 的 caption / 磁贴语义类 / showSteppers=false）；`taskEditorNumberInput.contract` 1 例、`QuickReminder` 9 例、`previewRegistry` / `previewScenarioSmoke` / `previewIdentity` / `previewSourceProvenance` 18 例通过；`tsc --noEmit` 无报错。选项页自检：四案均初始 12、+2 → 14、减到 0 时 − 禁用、输入 150 失焦钳制 99 且 + 禁用、↓ → 98。
- **2026-12-26 修正**：`@layer components` 全局 `input` 规则会压过 `@layer ui` 里 `.ui-number--island .ui-number-input` 的字号/行高/内边距/最小高度，浮岛计数的 24px 大号数值在组件库预览里实际渲染成 13px 且数字相对 caption 右移 10px；已对该规则补 `!important`（与 `.ui-number-input` 既有的 `border/background/box-shadow` 复位同法）恢复设计值。同时把全局 `input:not(.input-embedded)…` 基线规则排除 `.ui-number-input`，恢复 default（约 27.4px 高、12px 字号、5px 6px 内距，约 33 处生产调用）与 pill 的输入框几何，不改存量默认外观。

## 12. 补充：P1 SplitButton 拆分按钮选型落地（A 经典分段 / C 浮岛渐变）

用户从 `output/split-btn-component-options.html`（已发布 `app_17m9eaxx2sq`）中选定 A、C 两案，并入公共组件 `SplitButton`（默认外观保持存量 `.split-btn` 不变）：

| 方案 | `SplitButton appearance` | 样式要点 |
|---|---|---|
| A 经典分段 | `"default"`（默认，未改动） | 两段共享外轮廓 + 1px 分隔线，白底描边，沿用既有 `.split-btn` 规则 |
| C 浮岛渐变 | `"island"` | 整组 `border-radius: 12px` + `--elev-3` 浮起投影；两段共享 `--accent-gradient` 实底与 `--accent-text-on` 字色，右段半透明分隔线 `color-mix(accent-text-on 28%)`；悬停提亮、按压变暗，`:has(:focus-visible)` 叠加 3px 外环 |

- **文件**：`src/components/ui/SplitButton.tsx`（新增 `SplitButtonAppearance`、`appearance?: "default" | "island"`，根节点追加 `split-btn--island`）、`src/styles-components.css`（追加 `.split-btn--island` 规则）、`src/components/ui/SplitButton.test.tsx`。
- **组件库预览**：`preview/scenarios/overlayMenu.tsx` 的 `SplitButtonAdapter` 透传 `appearance`，`SplitButton` 场景表新增 `appearance-island`；已重新执行 `node scripts/component-manifest.mjs`。
- **验证**：`SplitButton.test.tsx` 4 例通过（含 island 类与主操作 / 菜单互不替代）；`previewRegistry` / `previewScenarioSmoke` / `previewIdentity` / `previewSourceProvenance` 18 例通过；`tsc --noEmit` 无报错。选项页自检：四案主操作计数、菜单展开、菜单项回显、`↑↓` 移动、`Esc` 关闭并归还焦点、`ArrowDown` 键盘打开全部一致。

## 13. 补充：P1 Popover 气泡卡片选型落地（B 大圆角浮岛 / C 柔光玻璃）

用户从 `output/popover-component-options.html`（已发布 `app_17m9ffa8ekp`）中选定 B、C 两案，并入公共组件 `Popover`（默认外观保持既有 `.ui-popover` 不变）：

| 方案 | `Popover appearance` | 样式要点 |
|---|---|---|
| B 大圆角浮岛 | `"island"` | 20px 圆角 + `--menu-shadow` 叠加一层强调投影（`color-mix(text-primary 24%)`） |
| C 柔光玻璃 | `"glass"` | 16px 圆角 + `--glass-tint` 半透明底 + 内高光描边（`inset 0 1px 0 color-mix(surface-raised 70%)`）+ 柔化边框 |

- **文件**：`src/components/ui/Popover.tsx`（新增 `PopoverAppearance`、`appearance?: "default" | "island" | "glass"`，浮层根节点追加 `ui-popover--island` / `ui-popover--glass`）、`src/styles-ui/overlay.css`（追加两条外观规则）、新增 `src/components/ui/Popover.appearance.test.tsx`。
- **组件库预览**：`preview/scenarios/overlayDialog.tsx` 的 `PopoverAdapter` 透传 `appearance`，`Popover` 场景表新增 `appearance-island`、`appearance-glass`；已重新执行 `node scripts/component-manifest.mjs`。
- **验证**：`Popover.appearance.test.tsx` 2 例、`Popover.dialog.test.tsx` 7 例通过；`previewRegistry` / `previewScenarioSmoke` / `previewIdentity` / `previewSourceProvenance` 18 例通过；`tsc --noEmit` 无报错。选项页自检：四案展开 / 外部点击 / Esc 还焦点 / 「知道了」关闭 / `aria-labelledby` 关联全部一致，展开态截图核对浮层完整落在面板内。

## 14. 补充：P1 工作台顶栏选型落地（跳过胶囊轨道；已选 D 极简透明）

用户指出「胶囊轨道」项目已由 `CapsuleRail` / `CapsuleDock` 实现，故该项跳过、不改动任何代码。用户从 `output/topbar-component-options.html`（已发布 `app_17m9eeahx5n`）中选定 **D 极简透明**：

- **落点**：工作台顶栏是 `WorkbenchShell` 内联结构（非独立公共组件），新增外观修饰类 `.wb-topbar--minimal`：**有效沉浸态**（`effectiveImmersive`）时由 `WorkbenchShell` 挂在 `header.wb-topbar` 上；默认态保持现有顶栏不变。
- **样式**（`src/workbench/workbench.css` 末尾）：透明底 + `border-bottom-color: transparent`；项目选择器 `.ui-select-trigger` 透明无描边（悬停 `--surface-hover`）；搜索框 `.wb-search-field` 透明无描边（悬停柔底、展开时恢复强调描边 + 白面）；工具组去掉右分隔线；新建按钮 `.wb-create-btn` 改为透明底 + `--accent` 文字（悬停 `--accent-soft`）。
- **文件**：`src/workbench/WorkbenchShell.tsx`（顶栏 `className` 条件追加）、`src/workbench/workbench.css`、新增 `src/workbench/workbenchTopbarMinimal.contract.test.ts`（守卫条件类名与 CSS 声明契约）。
- **验证**：`workbenchTopbarMinimal.contract.test.ts` 2 例、`WorkbenchShell.test.tsx` 77 例全部通过（拖动语义、`header.wb-topbar` 选择器、视觉主题入口不受影响）；`tsc --noEmit` 无报错。选项页自检：四案项目切换 / 沉浸模式 / 搜索 / 新建 / 窗口按钮一致，沉浸态顶栏无横向溢出、关闭按钮完整可见。
- **2026-12-20 调整（用户反馈）**：用户反馈两态标题栏看起来不一致，选择「沉浸态恢复成和普通态一致的顶栏，只保留退出沉浸 / 全局功能按钮差异」。已移除 `header.wb-topbar` 的 `.wb-topbar--minimal` 条件类与 `workbench.css` 中整段极简透明覆写，两态共享同一套顶栏基础样式；「退出沉浸」高亮与「全局功能」菜单作为功能入口差异保留，沉浸态的项目范围搜索占位文案属于搜索语义差异，保持不变。原 `workbenchTopbarMinimal.contract.test.ts` 替换为 `workbenchTopbarConsistency.contract.test.ts`，守卫基础类名固定且不再出现 `wb-topbar--minimal`。

## 15. 补充：P1 加载状态四案落地（A / B / C / D 全选）

用户从 `output/loading-component-options.html`（已发布 `app_17m9gpve61c`）中全选四案，并入公共组件 `LoadingState`（`appearance?: "default" | "pill" | "skeleton" | "dots"`）：

| 方案 | `LoadingState appearance` | 样式要点 |
|---|---|---|
| A 经典加载环 | `"default"`（默认，未改动） | 既有 `Spinner` 环 + 主文案 + 说明 |
| B 柔底胶囊条 | `"pill"` | 横向 `--radius-pill` 白底胶囊 + 1px 描边 + `--shadow-raised`；左侧 26px 柔底小环（`::after` 旋转），右侧左对齐双行文案 |
| C 骨架屏 | `"skeleton"` | 三行 `.ui-loading-sk-row`（30px 头像块 + 56% / 78% 条形），1.3s shimmer 扫光；下方保留主文案与说明 |
| D 脉冲光点 | `"dots"` | 三颗 8px 强调色圆点错峰跳动（0.14s / 0.28s，位移 7px，1s 循环）+ 双行文案 |

- **文件**：`src/components/ui/LoadingState.tsx`（新增 `LoadingAppearance`、`appearance` 与 `data-appearance`，`pill` / `skeleton` / `dots` 分支；四案共享 `role=status` / `aria-live=polite` / `aria-busy=true` 与 `aria-label` 兜底）、`src/styles-components.css`（追加外观规则与 `prefers-reduced-motion` 降级）、新增 `LoadingState.appearance.test.tsx`。
- **组件库预览**：`preview/scenarios/uiExtras.tsx` 的 `LoadingState` 场景表新增 `appearance-pill`、`appearance-skeleton`、`appearance-dots`；已重新执行 `node scripts/component-manifest.mjs`。
- **验证**：`LoadingState.appearance.test.tsx` 5 例、`LoadingState.test.tsx` 4 例、`LoadingStates.styles.test.tsx` 4 例通过；`previewRegistry` / `previewScenarioSmoke` 9 例通过。选项页自检：四案 `aria-busy` / `role=status` / 标题 / 结构元素数（环 1、胶囊环 1、骨架 3 行、光点 3 颗）与「加载中 ↔ 加载完成 · 12 项」切换全部一致。

## 16. 补充：P1 WorkspaceState 状态块四案落地（A / B / C / D 全选）

用户从 `output/workspace-state-component-options.html`（已发布 `app_17m9g4hct5y`）中全选四案，并入公共组件 `WorkspaceState`（`appearance?: "default" | "bar" | "floating" | "dashed"`）：

| 方案 | `WorkspaceState appearance` | 样式要点 |
|---|---|---|
| A 经典居中 | `"default"`（默认，未改动） | 既有 `.ws-state--block` 居中排版；标题/说明包进 `.ws-state__body`（默认 `display: contents`，不改变既有布局） |
| B 横向内联条 | `"bar"` | 横向：左 40px 白底图标块 + 中间双行文案（`__body` 恢复纵向列）+ 右侧 action；`--surface-sunken` 柔底 + 1px 内描边 |
| C 柔光浮卡 | `"floating"` | 18px 圆角 + `--shadow-overlay` 浮卡；48px 强调色渐变图标磁贴（`--accent-gradient` / `--accent-text-on`）；标题 15px |
| D 虚线落区 | `"dashed"` | 1.5px 虚线 `--border-strong` 描边透明落区 + 44px 圆形虚线图标（`--text-tertiary`） |

- **文件**：`src/components/ui/WorkspaceState.tsx`（新增 `WorkspaceStateAppearance`、`appearance`、`data-appearance`，标题/说明加 `__body` 包裹）、`src/components/ui/workspace-state.css`（追加三条外观规则，无硬编码色值）、新增 `WorkspaceState.appearance.test.tsx`。
- **组件库预览**：`preview/scenarios/display.tsx` 的 `WorkspaceStateAdapter` 透传 `appearance`，`WorkspaceState` 场景表新增 `appearance-bar`、`appearance-floating`、`appearance-dashed`（kind=no-results + 操作按钮）；已重新执行 `node scripts/component-manifest.mjs`。
- **验证**：`WorkspaceState.appearance.test.tsx` 4 例、`WorkspaceState.test.tsx` 8 例通过；`previewRegistry` / `previewScenarioSmoke` 9 例通过；`tsc --noEmit` 无报错。选项页自检：四案 `data-state` / `role=status` / 标题 / 结构元素数与「清除筛选 ↔ 恢复筛选（12 项）」切换全部一致。

## 17. P2 折叠分组 CollapsibleSection 四案落地（A / C / D，B 未选）

用户从 `output/collapsible-component-options.html`（已发布 `app_17m9fhfatr7`）中选定 **A 经典卡片、C 分隔线极简、D 浮岛分段**（不选 B 柔底胶囊），并入公共组件 `CollapsibleSection`（`appearance?: "default" | "divided" | "island"`，默认 `default`）：

| 方案 | `CollapsibleSection appearance` | 样式要点 |
|---|---|---|
| A 经典卡片 | `"default"`（默认，未改动） | 既有 `.collapsible-section` 白底 + 1px 描边 + `--radius-card`；标题按钮铺满整行、箭头在右 |
| C 分隔线极简 | `"divided"` | 去卡片边框/背板，仅上下 1px `--border-subtle` 分隔线；`row-reverse` 把箭头移到标题左侧，展开旋转 90°；悬停标题与箭头转 `--accent`；描述与内容缩进 24px |
| D 浮岛分段 | `"island"` | 18px 圆角浮卡 + `--shadow-overlay`、外内边距 `--space-2`；38px 强调色渐变图标磁贴（`--accent-gradient` / `--accent-text-on`）；箭头加 `--surface-sunken` 圆角底座；展开内容为内嵌柔底块（`--surface-sunken` + 1px 内描边） |

- **文件**：`src/components/ui/CollapsibleSection.tsx`（新增 `CollapsibleSectionAppearance`、`appearance`、根节点 `data-appearance` 与 `collapsible-section--*` 类）、`src/styles.css`（追加外观规则，只用语义 Token）、新增 `CollapsibleSection.appearance.test.tsx`。
- **组件库预览**：`preview/scenarios/navigation.tsx` 的 `CollapsibleAdapter` 透传 `appearance` / `icon`，`CollapsibleSection` 场景表新增 `appearance-divided`、`appearance-island`（island 带 `Layers` 图标）；已重新执行 `node scripts/component-manifest.mjs`。
- **验证**：`CollapsibleSection.appearance.test.tsx` 6 例、`CollapsibleSection.test.tsx` 11 例、`previewRegistry` 8 例、`previewScenarioSmoke` 1 例全部通过；`tsc --noEmit` 本任务文件无报错。选项页自检：四案展开→折叠→再展开、内容行 3/0/3、`aria-expanded`、焦点回收与「重置不折叠」全部一致。

## 18. P2 卷章行 ChapterRow 外观并入组件库（C / D 全选，小说概览用 C）

用户从 `output/novel-chapter-row-component-options.html` 中选定 **C 描边胶囊、D 当前章徽标**（不选 B 左侧强调条；A 柔底基线保留为默认），并入公共组件 `ChapterRow`（`appearance?: "default" | "outline" | "badge"`，默认 `default`），**小说概览的卷章结构改用 C `outline`**：

| 方案 | `ChapterRow appearance` | 样式要点 |
|---|---|---|
| A 基础基线 | `"default"`（默认） | 柔底 + 强调圆点：悬停 `--surface-hover`，当前章 `--accent-soft` + 强调圆点 + 标题 600（原小说概览写法） |
| C 描边胶囊 | `"outline"`（**小说概览在用**） | 9px 圆角；悬停 30% 强调内描边 + 5% 强调轻染 + 标题转主文字色；当前章 `--accent-soft` + 100% 强调内描边 + 强调圆点 + 标题 600；选中后再悬停底色加深到 16% |
| D 当前章徽标 | `"badge"` | 悬停 5% 强调轻染；当前章渐变柔底（14% → 5% → 透明）+ 22% 内描边 + 光环圆点 + 字数前「当前」徽标（`aria-hidden`，读屏走 `aria-current`） |

- **文件**：`src/components/ui/ChapterRow.tsx`（`ChapterRowAppearance`、`data-current` / `aria-current` / `data-appearance`、`ui-chapter-row*` 类，组件内 `import "./chapter-row.css"`）、`src/components/ui/chapter-row.css`（默认与 `--outline` / `--badge` 外观，只用语义 Token + `color-mix`，无硬编码色值；**独立未分层文件**——`desktop-shell.css` 的未分层 `button { background: none }` 重置优先级高于 `@layer components`，会把组件层里的按钮背景压成透明，与 PrimarySideNav 的独立 css 同法）、`src/components/ui/index.ts` 导出、新增 `ChapterRow.appearance.test.tsx`。
- **组件库预览**：`preview/componentIds.ts` 新增 `ChapterRow`，`preview/registry.ts` 注册（interactive），`preview/scenarios/navigation.tsx` 新增 `ChapterRowAdapter`（三行章节，点击切当前章并写事件日志）与 `default` / `outline` / `badge` 三个场景，`preview/PreviewStage.tsx` 内容宽度 560，`styles/preview.css` 夹具类 `.cl-demo-chapter-row*`；`previewInteractions.test.tsx` 补 `ChapterRow` 交互用例；已重新执行 `node scripts/component-manifest.mjs`。
- **小说概览**：`src/workbench/creative/novel/NovelOverviewSummary.tsx` 的章节行改为 `<ChapterRow appearance="outline" className="novel-ov-chapter" …>`；`src/workbench/creative/novel/css/overview-outline.css` 删除原 `.novel-ov-chapter*` 私有视觉规则（只留列表容器布局）。
- **验证**：`ChapterRow.appearance.test.tsx` 8 例、`previewInteractions` 21 例、`previewRegistry` / `previewIdentity` / `previewScenarioSmoke` / `previewSourceProvenance`、小说概览 4 个单测文件全部通过；`vite build` + 预览页实测：章节行类名 `ui-chapter-row ui-chapter-row--outline novel-ov-chapter`、圆角 9px，悬停为 30% 强调内描边 + 5% 轻染，当前章为 `--accent-soft` 底 + 100% 强调内描边 + 强调圆点 + 标题 600，叠加态底色 16%，深色主题 （`#818cf8`）一致。

## 19. P2 卷章结构 · 卷行（折叠箭头）并入组件库（用户选定 D 箭头圆底座）

需求来自用户对同一张截图的追问「折叠箭头那里的悬停和选中效果也给我，当然你觉得这个折叠那一块有必要有这两个效果吗？」。候选预览在 `output/novel-volume-row-component-options.html`；用户在四案（A 轻量基线 / B 箭头药丸 / C 描边胶囊 / D 箭头圆底座）中**选定 D 箭头圆底座**。

结论与选型（D）：

- **悬停有必要**：整行可点，必须有反馈；但不铺整行底色，只点亮 20px 圆形箭头底座（5% 强调柔底 + 30% 强调内描边 + 强调色图标）并把卷名转 `--accent`，避免与下方章节行的悬停 / 选中态抢层级。
- **选中不常驻**：卷行是折叠开关不是选择项，「当前章在哪一卷」由章节行选中态承担；只在**含当前章的卷被折叠**（`data-active="true"` + `data-open="false"`）时给弱提示——箭头底座常驻 `--accent-soft` + 20% 强调内描边 + 强调色图标，卷名前出现 5px 强调圆点，并附读屏可见的「（含当前章）」补充说明；展开后自动消失。折叠 + 选中再悬停：底座加深到 16%，描边升到 100% 强调。
- 被否决的候选：A 轻量基线（整行柔底 + 常驻圆点，选中过于显眼）、B 箭头药丸（选中底座常驻）、C 描边胶囊（选中卷名 + 「当前」徽标，重复编码当前章信息）。

落地记录：

- **文件**：新增公共组件 `src/components/ui/VolumeRow.tsx`（Props：`title / meta? / expanded?（默认 true）/ active? / controlsId? / disabled? / className? / onToggle?`；根为 `<button type="button" class="ui-volume-row">`，带 `data-open`、`data-active`、`aria-expanded`、`aria-controls`；子节点 `.ui-volume-row-chevron`（lucide `ChevronDown` 14px）/ `-dot` / `-title` / `-meta`（折叠态选中时含 `.ui-volume-row-hint` 读屏说明））、`src/components/ui/volume-row.css`（**独立未分层文件**，原因同 §18：`desktop-shell.css` 的未分层 `button { background: none }` 会压掉 `@layer components` 里按钮背景；只用语义 Token + `color-mix`，含 `prefers-reduced-motion` 降级）、`src/components/ui/index.ts` 导出（紧跟 ChapterRow）、新增 `VolumeRow.appearance.test.tsx`（5 例）。
- **组件库预览**：`preview/componentIds.ts` 新增 `VolumeRow`，`preview/registry.ts` 注册（interactive），`preview/scenarios/navigation.tsx` 新增 `VolumeRowAdapter`（两卷：「第二卷 雾港迷局」不含当前章 / 「未分卷 / 分卷未知」含当前章；点击折叠展开并写事件日志）与 `round-base`（外观 D · 箭头圆底座，展开初始）/ `collapsed-hint`（折叠态弱提示，折叠初始）两个场景，`preview/PreviewStage.tsx` 内容宽度 560，`styles/preview.css` 夹具类 `.cl-demo-volume-row*`；`previewInteractions.test.tsx` 补 `VolumeRow` 交互用例（折叠含当前章的卷行后出现弱提示，再展开提示消失）；已重新执行 `node scripts/component-manifest.mjs`。
- **小说概览**：`src/workbench/creative/novel/NovelOverviewSummary.tsx` 卷头按钮改为 `<VolumeRow className="novel-ov-volume" … expanded={expanded} active={currentVolume?.id === volume.id} controlsId={…} onToggle={() => toggleVolume(volume.id)} />`；`src/workbench/creative/novel/css/overview-outline.css` 删除原 `.novel-ov-volume*` / `.novel-ov-chevron` 私有视觉规则（只留卷章结构容器布局），`overview-responsive.css` 的 reduced-motion 列表移除已不存在的 `.novel-ov-chevron`。
- **验证**：`VolumeRow.appearance.test.tsx` 5 例、`ChapterRow` 8 例、`previewInteractions` 22 例、预览注册 / 溯源 / 冒烟全部通过，小说概览 `NovelOverviewSummary[.boundary]` 单测通过（12 文件 104 例）；`vite build` + 预览页（1920×1040，immersive）实测：页面原生渲染 3 个 `ui-volume-row novel-ov-volume`，旧 `.novel-ov-chevron` 0 个；展开态无底座；悬停普通卷仅箭头底座 5% 强调柔底 + 30% 内描边 + 强调色图标、卷名转强调色、整行底色透明；折叠 + 含当前章（`data-active="true" data-open="false"`）箭头底座 `--accent-soft`（`rgb(238,242,255)`）+ 20% 内描边 + 卷名前强调圆点；折叠 + 选中再悬停底座 16% + 100% 强调内描边；展开后常驻提示消失；深色主题箭头底座 `rgba(99,102,241,.16)`、圆点与图标 `#818cf8`；`overflowX=0`。
