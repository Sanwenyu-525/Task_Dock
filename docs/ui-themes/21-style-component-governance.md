# 21 · 样式与组件工程治理（新增、评审、守卫与协作）

> 状态：当前规范（2026-11-28 建立，2026-11-29 复核） · 适用：所有改 UI、改 CSS、加组件、加窗口、加 Token 的任务
> 事实基线：当前工作树源码（HEAD `7be3e5e`）；本文只定义流程与红线，不替代 [17](17-css-layer-and-style-architecture.md) / [18](18-theme-token-and-webview-contract.md) / [19](19-ui-component-library.md) / [20](20-overlay-and-interaction-infrastructure.md) 的事实描述。
> 标注：**[源码]** 已确认；**[测试]** 有守卫；**[待验证]** 未运行。

## 1. 治理目标与分工

四条目标：**不重复造组件、不新建第二套颜色事实源、不把样式写错层、不让六个 WebView 分叉**。

| 角色 | 职责 |
|---|---|
| 设计系统架构师 | 维护 Token 三层与 `styles-tokens.css`；审批新 Token / 新预设 / 新全局层 |
| 前端架构师 | 维护组件分层与 `ui/index.ts` 出口；审批新基元、Props 破坏性变更 |
| 工程治理负责人 | 维护守卫测试、验收口径、文档归属与多 Agent 写域 |
| 业务开发者 / Agent | 按本文流程接入；只在授权写域内改动 |

## 2. 治理流程

```mermaid
flowchart TD
    A["需求：新页面 / 新组件 / 新样式 / 新窗口"] --> B{"能否复用既有组件或样式基元？"}
    B -->|能| C["扩展 Props 或复用 .ui-* / .surface-card<br/>不复制第二版"]
    B -->|不能| D{"属于哪一层？"}
    D -->|单页视觉| E["写页面自己的 CSS（随 chunk 动态加载）"]
    D -->|跨页公共视觉| F["styles-components.css @layer components"]
    D -->|控件结构| G["styles-ui/*.css<br/>ui + 未分层"]
    D -->|颜色/尺寸事实| H["styles-tokens.css 同时写浅色+深色"]
    D -->|窗口骨架| I["styles.css @layer base（谨慎）"]
    E --> J["补测试 + 更新文档归属章节"]
    F --> J
    G --> J
    H --> J
    I --> J
    J --> K["运行守卫测试 + 视觉走查"]
    K --> L["Code Review 清单核对"]
    L --> M["精确路径提交，交付说明写清影响范围"]
```

## 3. 新增页面

1. **先读**：[前端架构](../architecture/FRONTEND_ARCHITECTURE.md) 对应章节、[17 §5](17-css-layer-and-style-architecture.md)、[19 §3](19-ui-component-library.md)、[docs/ON_DEMAND_LOADING.md](../ON_DEMAND_LOADING.md) §9。
2. 页面必须经 `featureRegistry` 登记，由 `FeatureView` 首次可见时加载；禁止在导航/外壳里静态 import 页面组件。
3. 页面根节点用 `.ui-page-frame`（或自己声明一个**祖先**查询容器），卡片区用 `.ui-adaptive-grid`，需要页内筛选时用 `WorkspaceSplit`。
4. 页面最终视觉写页面自己的 CSS；`styles-pages.css` 只允许静态层适配。
5. 弹层、菜单、提示、焦点一律走公共基础设施（见 §6）。
6. 交付前：按 [响应式规范 §7](../ui-responsive-layout.md#7-验证方式) 覆盖窗口档位、断点与 DPI，
   同时检查明/暗 × 两套预设、横向溢出与长文案；960 以下按该规范作可选抽查。

### 3.1 页面水平留白与自适应网格（开发工作台基准）

工作台左侧导航使用 20px 图标槽。未选中的图标轮廓与细节统一用 `--text-secondary` 显示为灰色，当前页的图标和名称一起变紫。收起为图标轨时，当前页保留紫色图标与浅底色。其他场景的共享图标继续使用各自的主题强调色。

**全局整改：按边界治理，不按截图堆覆盖。** 普通页面只选一种横向边界模式：由页面承担完整的 `--layout-page-gutter`，或在通用 Tab 外壳已经承担部分留白时使用 `--layout-page-gutter-remainder`。后者由公共外壳根据实际内边距计算，页面不再假定外壳恒为 10px。分栏侧边轨与滚动规则不动；文件工作区、沉浸态内容、虚拟化画布是保留满幅结构的例外，不套普通页面留白。跨列卡按完整网格轨道展开；普通卡同列等宽、同行等高，按行自然定高。独立浮窗或阅读列可保留自身尺寸上限。设置页可展开导航使用全局 `ExpandableSideNavigation`；设置与项目专属沉浸侧栏的展开分组共用 `ui-side-nav-guide`：层级竖线对齐分组图标中心；竖线到子项的第一处可见内容（设置标签、工作空间图标）使用相同留白。既有资源概览选中态不变；图标轨隐藏辅助线。验收既查主题 Token，也测原生视口中标题/内容左右边界和同行像素高度。

- 普通内容区以开发工作台为基准：`--layout-page-gutter` 引用 `--page-pad-x`（20 CSS px）；`wb-content` 内容宽度不超过 620 CSS px 时降为 `--space-4`（16 CSS px）。不按窗口外框或 DPI 单独放大。
- 页面标题、工具栏、内容框、页脚对齐同一左右边界，留白只在一层承担。无留白宿主使用 `.ui-page-gutter` 或等价的 `padding-inline: var(--layout-page-gutter)`；已经有外壳留白的页面只补差额。不额外叠加局部左右留白。导航、分栏轨道、抽屉等整幅结构保持自己的边界，不能全局套二次 padding。
- 采用共享留白的剪贴板、帮助中心、开发工作台、应用和生活页以此规范验收；存量页面逐页消除局部覆盖，不声明已逐个迁移。帮助正文可读行宽受限时必须左右居中；可选文章复用全局选项选中态 Token，不绘制专用左侧选中线；同排按钮和搜索框等高。
- 开发工作台为信息卡使用有上限的等分双列（单列最多 29rem），避免任务文字与行尾按钮被隔开。真实页面容器宽度不超过 720px 时变为单列；720px 以上双列；1160px 起让六张信息卡共用三列。任何列数下，宽度封顶后的余量在左右均分。单卡随可用宽度收缩；同一行卡片等高，同一列卡片等宽。快速继续等确需更多横向空间的卡可以跨列，不同行高由各行内容决定。

自适应卡片行在新增或改造时统一用 `.ui-adaptive-grid`，不要另写新的
`repeat(auto-fill, minmax(…, 1fr))` 卡片网格：

- `auto-fit` 折叠空轨道，行未放满时不会把余量全部落到右侧；
- 单卡由 `--ui-card-max`（默认 `--layout-card-max`）封顶，稀疏行不会出现一张巨卡；
- 卡片在自己的轨道内 `justify-self: center`，两侧外层留白相等；
- 页面只覆盖 `--ui-card-min` / `--ui-card-max` / `--ui-grid-gap`，不新增断点。

已存在的虚拟网格（`FileList` 的 `gridLayout()`、剪贴板列表、暂存架文件网格）保留
各自实现，不在本轮强改；它们继续按「左右余量均分」验收，后续迁移时优先复用
`.ui-adaptive-grid`，不要复制第二套余量分配算法。

- 页头与主体之间的结构分隔线走 `ui-page-boundary`，可扩到当前页面的左右边界；标题、按钮、正文保持原有对称留白。卡片边框、内部分割线、侧栏和弹层不越过所属容器。
- 筛选栏组标题使用真实标题语义，和下方选项在字重、组间分隔及图标上拉开层级；选项各自保留原来的悬停、焦点与选中反馈。
- 卡片的单一空态提示和主要操作成组居中，复用公共 `EmptyState`。有结构的标题、列表、状态和行内操作保持对齐，不因空态调整而一起居中。

### 3.2 用户确认的全局 UI 规范（2026-12-10）

以下规则适用于各工作空间与普通页面的新改动。既有明确冻结的样式和产品特例按对应契约保留；不要把某张图的像素值或某个页面的颜色批量覆写到全局。

1. **先复用，再做变体。** 改页面前先查公共组件、语义 Token 和响应式原语。相同结构、状态与交互用同一个组件或样式变体，保留业务自己的操作和数据。不是把 CSS 复制到多个页面，也不是把某页整套业务组件搬过去。
2. **切页签不移动同一套外框。** 同一工作台的相邻页签，由共同父层管理内容上限、居中和左右留白；页头、导航和主体以同一双边基线度量。普通滚动条从有到无时也不能把页框推移；需要时在同一滚动宿主对称预留。不为每个页签单独补 margin，也不牺牲阅读舒适宽度、图标轨或窄屏抽屉等已登记行为。
3. **页面疏密一致，不为齐高造留白。** 普通内容沿用正文垂直 16、左右 20（可用内容宽度 ≤620 时 16）；标准卡片垂直 16、左右 18，普通间隙 16、密集操作 8、密集工具栏 6，均使用现有 Token。卡片按网格对齐；同一组可比较或共同操作的控件、卡片和表格单元必须同行等高、同列等宽，按外框计；同一行顶边与底边对齐，同一列左右边缘对齐。同行的按钮与输入框共享高度 Token，表头与数据行共享列轨道；不要求不同功能列彼此等宽。按每行实际内容自然定高，但短内容、摘要和继续操作紧贴标题从上开始，不垂直居中，不用固定最小高度撑出空洞。表单内容允许自然增长；宽屏优先在有足够可用宽度的卡片内部并列，窄窗退为单列。
4. **父子不是并排。** 章、子场景等子节点必须从父节点进一步缩进，缩进包含选中背景和操作区，不能只看文字标称 padding；有图标、徽标时仍用实际标题坐标确认。父到子的辅助线用短的层级标记，不能用通栏长线做成同级分隔；同级分组可用正常分隔线。卷章目录优先复用共同的标题行、徽标、字数、缩进和空态，场景业务按钮等只在对应入口显示。
5. **长数据只滚自己的列表。** 卡片中的目录、最近记录、候选和其他可能增长的列表，用有限高度的内容视口。标题、计数、搜索筛选和主要操作放在滚动体外。空态和少量数据自然定高，不设固定最小高度撑空；随内容增长仅到内容区的最大高度，超过后只滚动条目，不继续增高组件。表头固定且用不透明表面；窄窗如确需横滚，交给同一表格区域，不撑宽页面。展开行或加载更多不得把兄弟卡片、页脚和全页往下推；长列表允许内部滚动、分页或虚拟化。保留键盘可达和可见焦点，固定头部必须有不透内容的背景遮罩，不出现滚动内容透过头部、双滚动或底部截断。主正文、正式长表和有明确全页阅读需求的页面仍遵循各自滚动契约。工作台首页这类并列概览列表卡是统一定高变体：外卡使用 `.ui-list-card`，同组共享高度（`--ui-list-card-size`，默认 18rem），仅内部 `.ui-list-card-content` 在超出时滚动；卡头、计数和跳转按钮始终留在滚动区外。 同组展开说明卡亦复用该变体：折叠、展开或增加内容不改变任一卡片的外部高度；仅滚动内容，标题与相邻卡片边线保持对齐。
6. **选中、悬停和键盘焦点分开。** 悬停底色覆盖控件自身交互区域，沿用控件轮廓和圆角，不内缩、不向外拼到容器；需要留边时由布局给控件本体留边。文字跳转入口用公共文字导航按钮，在未悬停时也能通过语义色及方向图标辨认，普通标题不套用。普通内容目录优先共享中性选中变体（无紫色侧条，仍有底色、字重及明确焦点）；不能全局删主题强调色。文件工作区目录标签是独立类型：浅色模式的选中标签与相连工具栏用同一白色表面，保留左右下肩圆弧；不是所有页签都做成白色立体标签，深色及冻结态照原约定。 公共下划线式横向页签由整组轨道绘制一条连续的中性底线，跨过按钮间距；选中使用既有强调线叠加在同一基线上。纵向、分段胶囊和文件夹标签不套用；页面不再另画第二层下边线。
7. **反馈对准真实对象。** 计数或索引可操作时，点击要指向已验证的实际对象/文字，而不是只变按钮状态。正文按当前章实际提及高亮，不能把资料关联数冒充命中数；复用既有道具等类型，不另外建一套对象。外部文件保存成功后再定位并突出成功项，尊重减少动效；多条提示应各自可读、按各自时长退场，不能覆盖前一条。
8. **验收看真实切换与极端数据。** 同一窗口来回切页签，记录标题、导航、工作区左右边界；针对 0 项、少量、大量、超长标题及卷章展开，检查布局、滚动、焦点和下方内容不移位。断点以实际内容容器宽度为准，桌面主验收覆盖宽度 960、1280、1600 三档（窄／中／宽）及主题；记录外窗与内容区尺寸，不按三档外窗宽度写死断点；组件测试、浏览器夹具和 Windows 原生截图分别记录，不能互相代替。改 UI 前先按仓库 UI 技能和本规范核对，变体或例外写回权威文档。

### 3.3 视觉对齐与截图验收（硬性要求）

- **外框对齐只是底线。** 同排控件和卡片量可见边线及有效高度，同列量可见左右边界。再核对标签、正文首行、图标和折叠箭头的视觉轴；多行标题的箭头对准首行，不对整块文字居中。搜索框、按钮、图标工具按钮要校对实际着色边、文字和图标，不能以相同 CSS 高度代替。表头与数据列、工具栏与卡片的内容边界使用同一布局轨道；辅助文字或徽标不得推偏主轴。
- **验收看运行截图。** 改前改后从正常入口按同一内容、状态、主题、缩放和取景截全图，必要时附对齐位置局部图。不只量 DOM（外框差异最多 1 CSS px 舍入误差），也逐张查看截图中的视觉重心、基线、边界、留白与遮挡。窄窗、长文案、折叠、选中和悬停受影响时补截图；测量和截图缺一项就标记待验，设计稿与合成夹具不代替真实桌面。
- **交付说明剩余问题。** 针对每张相关截图记录具体位置、可见现象、影响、能核实的原因和处理状态；区分已修复、仍存在及缺证据。不要只贴图或给「已对齐」的结论。改 UI 时按项目 UI 审查与原生验收技能执行。

## 4. 新增组件

1. 先查 `src/components/ui/index.ts` 与 [19 §3](19-ui-component-library.md)，能扩展 Props 就不复制。
2. 新基元必须：组件文件 + 导出 `XxxProps` + `index.ts` 导出 + 最小测试 + 文档条目 + 使用示例。仅当基元只被另一个基元使用（如 `CalendarGrid` 只服务日期族）时才可不进统一出口，需在 PR 说明；`PointerMenu` / `AppIcon` / `TooltipLayer` 属历史存量，新代码优先走统一出口（与 [19 §5.1](19-ui-component-library.md) 同一规则）。
3. 共享控件结构分布在 `styles-ui/` 的 8 个功能文件（入口 `styles-ui.css` 只做聚合导入）；新增同类控件写入对应功能域文件，默认视觉写 `styles-components.css`（`@layer components`）；组件内不写内联 hex。页面目录内的新组件按功能域归文件：弹窗写 `<page>-dialogs.css`，下拉/筛选写 `<page>-filters.css`，列表写 `<page>-list.css`；同域多个组件共用一个文件，不为单个组件单独开 CSS。
   组件共置 CSS（`src/components/ui/*.css`）是**有限例外**：仅当视觉只服务一个组件族、且与组件运行时几何/语义绑定（如 `tab-strip.css` 的 pill 几何、`workspace-state.css` 的 `data-state`）时才允许；须满足 [17 §3.2](17-css-layer-and-style-architecture.md) 的 5 个条件，不得以「组件独立」为由新增第 4 个共置文件。
4. 业务外壳（页面专属、需要业务 store）不进 `ui/`。
5. 新组件不得改变既有组件的公开契约（导出名、Props、`aria-*`、`.ui-*` 类名）。
6. 反向要求：**不允许为了复用给每个列表项再套一层大卡片或折叠外壳**（`CollapsibleSection` 的适用边界见 [19 §3](19-ui-component-library.md)）。

列表行先复用全局 `.ui-list-row`。默认品牌选中态保持不变；仅当目录或选择列表明确要求中性样式时，使用 `data-selection-variant="neutral"`，由全局处理选中底色、图标色与键盘焦点，不绘制品牌侧线。调用方保留自身的 `aria-current` 或 `aria-selected` 语义，局部 CSS 只负责层级缩进、密度和行内内容。首个接入点是小说场景目录，不批量改动既有默认选中态。

## 5. 新增 CSS 文件

| 情形 | 允许吗 | 做法 |
|---|---|---|
| 页面/工作空间专属样式 | 允许 | 与页面组件同目录，`import "./xxx.css"`，随 chunk 动态加载；选择器带页面作用域 |
| 功能域样式（弹窗 / 下拉 / 表单 / 日期 / 导航 / 列表） | 允许 | 页面内与页面/组件同目录；跨页控件放 `src/styles-ui/`；同域多个组件共用一个文件 |
| 一个 CSS 服务多个不相关功能域 | **不允许** | 按 [17 §3.1](17-css-layer-and-style-architecture.md) 拆；共享部分上移 `components` / `ui` |
| 为单个小组件单独开 CSS | **默认不允许** | 并入所属功能域文件；只有视觉/交互语义独立且 ≥ 80 行才拆 |
| 组件共置 CSS（`components/ui/*.css`） | **有限例外** | 必须同时满足 [17 §3.2](17-css-layer-and-style-architecture.md) 的 5 个条件；现有仅 `section-navigation.css` / `tab-strip.css` / `workspace-state.css` 三个，新增需架构评审 |
| 继续往 > 8KB 页面 CSS 追加新功能样式 | 需评审 | 先评估拆分；确因共享选择器/顺序不能拆，评审记录写明理由 |
| 单页共享骨架 | 允许 | 放组件自己的 CSS，或 `workbench/*.css` 由入口静态导入 |
| 新的全局层 | **默认不允许** | 需架构评审：说明既有层放不下、在层序尾部追加、登记入口契约与守卫 |
| 把某页 CSS 改成全局静态 | 不允许 | 破坏按需加载；性能专项例外须登记 |
| 在 `styles-pages.css` 写动态页面规则 | 不允许 | 死规则（`styles-pages.test.ts`） |

新 CSS 文件必须带**文件头注释**：责任功能域、职责、作用域、与相邻文件的关系、层归属（参考 `styles-resource.css` / `styles-resource/*.css` / `styles-resizer.css` 的写法）。**[源码]**

## 6. 弹层使用规范（强制）

1. 锚定浮层 → `Popover`；右键 → `PointerMenu`；模态 → `Dialog` / `ConfirmDialog`；操作菜单 → `DropdownMenu`。
2. 每个弹层必须 `useOverlayLayer`（`Popover` 默认已做）；`layer={null}` 只用于瞬时提示。
3. 定位只用 `positioning.ts` / `Popover` / `PointerMenu` 的参数；**禁止**页面自己 `getBoundingClientRect` 修边（2026-11-29 复核：`components/ui` 之外仍有 61 处 / 32 个文件的手动测量，属历史与个别真实测量场景，新增代码必须解释理由）。**[源码]**
4. 弹层优先级不得靠调 `z-index` 解决；层级看 `--z-*`，Escape 看 `overlayStack`。
5. 同一弹层只允许一个关闭入口链：`onOpenChange(false)` → 卸载 → 注销栈层。
6. 嵌套弹层必须传 `rootRef`，让 DOM 包含关系参与优先判定。
7. 危险确认：默认焦点在「取消」，`dismissOnScrim=false`，最终按钮实心红。
8. 不允许在抽屉上再叠第二层模态；窗口捕获等改用抽屉内展开区（`08-interaction-spec.md` §2.5）。
9. **取消在同组最右。** 弹窗、抽屉、表单和行内编辑的同一操作组，先放确认、保存、打开等执行操作，最后放取消。直接按此顺序编写 JSX，使 DOM、视觉和 Tab 顺序一致；不得靠 CSS `order`、反向排列、正数 `tabIndex` 或匹配翻译文案重排。公共 `ConfirmDialog` 固定该顺序；自定义 `Dialog.footer` 由调用方保证。危险确认的初始焦点仍在取消，不因位置改变而落在危险操作上。

## 7. 禁止项、原因与例外

| 禁止 | 原因 | 例外/替代 |
|---|---|---|
| 原生 `<select>` | 无法适配两套预设与深色；系统弹层不遵守主题与键盘契约 | `Select` / `Combobox`。**2026-12-14 全量清零**：当日清理 10 个文件 14 处（「收集与暂存 / 笔记」5 处 + 投递对话框、重名冲突、MCP 枚举字段、样式预览、会话状态、来源目录/状态、图谱路径深度 9 处），并新增 `src/native-select-guard.test.ts` 阻止新增（清单为空且必须保持为空） |
| 裸 `z-index` 数字 | 层序分散后浮层会被关进内容面板、被模态遮罩压住 | `--z-*` 刻度；`--z-toast` 低于菜单是有意设计 |
| 用 `title` 做控件提示 | 原生提示是 OS 样式，不适配预设/深色，且会与 `data-tip` 双气泡 | `data-tip` + `aria-label`；**文本截断提示保留 `title` 是允许的** |
| 重复焦点环 | 容器与内层 input 各画一次会出现双层同心边 | 容器 `:focus-within` 单层；内层 `.input-embedded` 不写 outline/shadow |
| 硬编码 hex | 绕过 Token，暗色/预设切换必留浅色块 | 语义 Token；新增值从 Primitive 派生 |
| `!important` | 靠权重掩盖结构问题，后续无法覆盖 | 收敛选择器与层序；全局层现有 14 处历史 `!important`（styles.css 7、themes 1、flat 1、ui 3、resizer 2）**不得增加** |
| 新造页面级卡片基类 | 与 `.surface-card` 重复，视觉分叉 | `.surface-card` + `--interactive` / `--selected` |
| 自建 Escape 监听 | 会双重消费，菜单关了窗口也隐藏 | `overlayStack` 唯一分发器 |
| 自建定位补丁 | 每页边界算法不同，窄窗必坏 | `Popover` / `PointerMenu` |

**「看起来像」不等于「语义相同」**：颜色相同但业务语义不同的状态徽标可以独立实现；视觉相似但交互语义不同的控件不允许合并（例如分段控件 ≠ 页面级 Tab）。

## 8. 守卫测试与本地检查

| 场景 | 必须执行 |
|---|---|
| 改 Token / 主题 | `npx vitest run src/styles-themes.test.ts src/styles-flat.test.ts src/styles-focus-and-accent.test.ts` |
| 改弹窗/弹层 | `npx vitest run src/styles-dialog.test.ts src/components/ui/Popover.dialog.test.tsx src/components/ui/Popover.edge.test.tsx src/components/ui/overlayEscape.test.tsx` |
| 改页面适配层 | `npx vitest run src/styles-pages.test.ts` |
| 改入口 import | `npx vitest run src/styles-entry-contract.test.ts src/styles-entry-scope.test.ts` |
| 改滚动骨架 | `npx vitest run src/styles-page-scroll.test.ts` |
| 改组件 | 对应 `src/components/ui/*.test.tsx` + 该组件被使用页面的回归 |
| 改横向页面导航或业务选中规则 | `npx vitest run src/styles-horizontal-navigation.test.ts` 检查接入标记、边框、选中颜色、阴影与指示线覆盖。例外登记见 [导航规范](15-section-navigation.md#9-当前迁移清单2026-12-06) |
| 改文档 | `npm run docs:check`（本地链接 + `npm run` 脚本存在性）；改动规范时加 `docs:check:strict` |
| 构建产物检查 | `npm run build` 后由 `scripts/check-entry-css.mjs` 复查裸根规则 |

**多 WebView 专用样式测试约束（2026-11-29 明确）**：

1. 新增或调整窗口专用 CSS 时，在 `src/styles-entry-contract.test.ts` 登记该窗口的完整样式顺序。测试读取 TypeScript 静态导入并检查文件存在性。
2. 专用样式同时要进入 `scripts/entryCssScope.mjs` 的 `ENTRY_CSS_FILES`，由 `styles-entry-scope.test.ts` 检查裸根布局规则。
3. 专用样式只属于本窗口：不得被其他入口导入；跨窗口共享的视觉必须上移 `styles-components.css` / `styles-ui/`。同一窗口的多个专用文件按加载顺序登记（如微件 `shell → card → elements → content → library → config → desktop`）。
4. 组件共置 CSS 不在入口契约范围（随组件 chunk 加载）：新增/修改时由组件测试覆盖结构、ARIA、`data-*` 状态与 Token 取值；发现未定义 Token 时按 [18 §9.6](18-theme-token-and-webview-contract.md) 登记，不得用「测试没报错」当作已定义。
5. 新窗口若暂不加载核心四层（如 `context-menu` / `tab-hint` 现状），必须在 [18 §10.4](18-theme-token-and-webview-contract.md) 登记为待决策，不得静默绕过契约。

说明：`docs:check` **不检查**外链、纯锚点、标题锚点、源码符号与版本推断；Mermaid 语法不在其范围，需人工或单独校验。**[源码]**

## 9. 待处置项与已完成项（2026-11-29 复核）

### 9.1 待处置（按级别，均未在源码中修改）

| 级别 | 事项 | 处置 |
|---|---|---|
| P1 | 静态扫描仍有 54 个无定义名字（含运行时变量和 fallback，须逐项确认） | 批 2 的 54 处三级文字/危险色引用已修；其余按 [18 §9.4](18-theme-token-and-webview-contract.md) 分批核对 |
| P2 | 组件共置 CSS 的旧缺陷记录已与当前源码不符 | 两个旧名当前均已移除，不再列为待修复；组件级 Token 回归断言仍可补齐，见 [18 §9.6](18-theme-token-and-webview-contract.md) |
| P2 | 文件粒度：114 个 CSS 中 69 个 > 8KB（占 91%）；`files.css` 106KB、`workbench.css` 95KB 等承载多个功能域 | 已完成：微件 6 文件、`styles-ui` 8 文件、`files.css` 23 域文件（2026-12-13）、`novel.css` 12 域文件与 `novelOverview.css` 9 域文件（2026-12-20）、`comic.css` 14 域文件、`clipboard-page.css` 8 域文件、`settings-page.css` 10 域文件、`game-content.css` 10 域文件、`virtual-display.css` 8 域文件、`shelf-ui.css` 10 域文件、`notes.css` 7 域文件、`styles-resource.css` 18 域文件（2026-12-20）；仅建议：`workbench.css` / `d1.css` / `ProjectWorkspacePanel.css`；不建议：`preview.css`（见 [17 §3.1.4](17-css-layer-and-style-architecture.md)） |
| P2 | `styles-resource.css` 入口及其 18 个域文件（合计约 96.5KB）静态导入 | 立项评估改动态导入的首屏收益与层叠影响（改后为未分层且晚于 pages） |
| P2 | 带 fallback 的 `--danger`（47）/`--warning`（40）/`--success`（7）不随主题变化 | 替换为 `--color-error/warning/success` 并删除 fallback |
| P2 | 别名覆盖不完整：`--border` / `--card-radius` / `--surface` | 逐页迁移到 `--color-border-*` / `--radius-card` / `--color-bg-*`，再删旧名；`--surface-2` 已完成 |
| P2 | 全仓 CSS 1,165 处 hex（全局层 845 / 页面 CSS 320）、40 处裸数字 `z-index` | 迁移清单按页面拆分；新代码禁止增加 |
| P2 | ~~`ProjectHubPanel.tsx` 1 处原生 `<select>`（L1017）~~ | 该组件已随 [ADR-0027](../adr/0027-project-workspace-single-lifecycle-entry.md) 删除（2026-12-01）；「清零」当时不成立（2026-12-14 复核仍有 8 个文件 9 处），当日全部迁移到 `ui/Select` 后真正清零，并由 `src/native-select-guard.test.ts` 长期守住 |
| P2 | 5 个基元缺独立测试：`Dialog/ConfirmDialog`、`NumberInput`、`Checkbox/Switch`、`Tooltip`、`CalendarGrid` | 按 [19 §5.4](19-ui-component-library.md) 逐个补齐，优先 Dialog 与 Toggle；`EmptyState` 已有测试 |
| P2 | `context-menu` / `tab-hint` 沿用仅含 themes / flat 的轻量链，已纳入入口契约 | 评估是否补齐核心四层；补齐会改变观感，需单独立项（[18 §10.4](18-theme-token-and-webview-contract.md)） |
| P3 | `14-enterprise-design-system.md` 的 `--elev-*` 取值、`08/09` 的 Escape 优先级过期 | 在各自归属章节更正，并在 17/18/20 保留「源码为准」的说明 |
| P3 | 页面私有颜色 Token 与 v1.0 并存（`--clip-detail-face` 等） | 按 [14 §25](14-enterprise-design-system.md) 清单迁移 |

### 9.2 已完成（不再列为待处理）

| 日期 | 事项 | 结果 |
|---|---|---|
| 2026-11-28 | 入口契约未锁 `styles-resource.css` / `styles-resizer.css` | 已补 required + 顺序断言（`ui → resource → components → pages → resizer`） |
| 2026-11-28 | `EmptyStateProps` 未导出 | 已 `export interface` 并从 `ui/index.ts` 导出（当前源码已生效） |
| 2026-11-28 | `widgets.css` 拆 6 个功能文件；`styles-ui.css` 拆 8 个功能文件 | 规则文本只移动、入口顺序不变 |
| 2026-11-29 | 桌面微件的 6 个功能 CSS 未纳入入口契约 | 契约改为真实静态 import 解析，6 个文件与 `widgets-desktop.css` 的存在/顺序全部锁定 |

处理原则：**先登记、再立项、最后改代码**；不允许在「只写文档」的任务里顺手改源码（本轮即如此，仅修改文档与入口契约测试）。

## 10. Code Review 清单

样式：

- [ ] 颜色/圆角/阴影来自语义或组件 Token，没有新增 hex
- [ ] 新增/修改样式落在对应功能域文件，没有追加进无关的巨型 CSS
- [ ] 拆分按功能域（弹窗 / 下拉 / 表单 / 日期），不是每个组件一个文件
- [ ] 超过 8KB / 300 行的文件本次未继续变胖，或评审已记录不拆理由
- [ ] 规则写在对的层（页面 CSS / components / ui / tokens），没有往 `styles-pages.css` 塞动态页面选择器
- [ ] 没有新增 `!important`、裸 `z-index`、第二条焦点环
- [ ] 窄窗（320/400/560）无横向滚动，长文案有换行或 tooltip 策略
- [ ] 同组同行控件/卡片外框等高、同列等宽；按桌面三档测实际边界，容忍至多 1 CSS px 舍入误差。聚焦、加载、换行和空态不破坏对齐；断点换行后按新网格验收。
- [ ] 文字插入光标共用 --input-caret-color；原生输入保持浏览器绘制，第三方编辑器如自行绘制，只适配公共 Token。焦点环和拖拽光标仍独立，页面不写私有光标色。
- [ ] 明暗 × 两套预设下没有残留浅色块

组件：

- [ ] 复用了 `ui/index.ts` 既有基元；新基元有 `XxxProps` 导出、index 导出、测试、文档条目
- [ ] ARIA 名来自 `aria-label`，装饰图标 `aria-hidden`
- [ ] 禁用态对比度保留，加载态不改变宽度；骨架与真实内容同构，切到数据态无布局跳动（[14 §15.1](14-enterprise-design-system.md)）
- [ ] Props 变更向后兼容（旧字段 `@deprecated` 双写一版）

弹层：

- [ ] 走 `Popover` / `PointerMenu` / `Dialog`，没有自算边界、没有自建 Escape
- [ ] `useOverlayLayer` 注册，嵌套弹层传 `rootRef`
- [ ] 关闭后焦点归还，提示条不抢焦点
- [ ] 危险确认默认焦点在取消

工程：

- [ ] 精确路径 `git add`，未提交他人改动、产物、DB、证据日志
- [ ] 相关守卫测试实跑并记录命令/退出码
- [ ] 文档归属章节已更新（不是新增重复手册）

## 11. 多 Agent 协作约束

1. **写域即所有权**：共享文件（`styles.css` / `styles-tokens.css` / `styles-themes.css` / `styles-ui/`（含 `styles-ui.css` 聚合入口） / `styles-components.css` / `ui/index.ts` / `featureRegistry` / `navigationRegistry` / `useUiStore` / 依赖与构建配置）同时只能有一个所有者串行写；交集出现立即协调。
2. **不覆盖未提交改动**：开工 `git status --short`，未提交/未跟踪属于其他任务；不 `git add .`、不 `git clean`、不 `reset --hard`、不 `stash` 他人路径。
3. **文档同理**：`docs/ui-themes/README.md`、`docs/README.md` 是共享索引；同一轮只能一个任务改索引，其他任务用独立文档 + 交付说明请求登记。
4. **并行拆分按文件不按章节**：同一文档不允许多 Agent 同时编辑；拆分时先定好出口与术语（本套文档统一用「层 / Token / 基元 / 外壳 / 保留特殊实现」）。
5. **术语与事实只有一个来源**：Token 事实源 = `styles-tokens.css`；组件清单 = `ui/index.ts` + [19](19-ui-component-library.md)；弹层优先级 = `overlayStack.ts` + [20](20-overlay-and-interaction-infrastructure.md)；其他文档只能引用，不复制第二份事实表。
6. **交付说明必含**：任务/模块、写入范围、改动、实际检查（命令+退出码）、遗留问题、公共接口变化、提交哈希。

## 12. 版本兼容与废弃策略

| 对象 | 兼容要求 | 废弃流程 |
|---|---|---|
| Token | 旧名在过渡期保留（映射到新语义或继续由旧层赋值） | 先完成引用清零（含页面 CSS），再删除；删除前跑三套主题测试 |
| 组件 Props | 公开字段不静默改名 | `@deprecated` + 新字段双写 ≥1 个版本 → 移除旧字段（示例 `matchWidth` → `widthMode`） |
| 组件出口 | `ui/index.ts` 导出名稳定 | 新增出口优先；移除需迁移全部调用点并跑受影响页面回归 |
| CSS 层 | 层名与顺序是公开契约 | 新层只能追加到尾部；重排属架构变更，需 ADR |
| WebView 入口 | 各窗口的静态样式顺序稳定 | 新增窗口必须登记契约测试，不允许「只在自己窗口里引一半」 |
| 页面 CSS | 动态加载契约不变 | 改静态需性能评估与层叠影响说明 |

「视觉精修不改契约」：精修不得改业务逻辑、状态语义、测试选择器或 API；原生行为（贴边吸附、DPI、剪贴板）按 [ACCEPTANCE_ROUTING](../ACCEPTANCE_ROUTING.md) 验收。**[源码]**

## 13. 文档变更自检（本套文档同样适用）

1. 每个关键结论有源码路径或测试文件；没有证据的写「待验证」。
2. 不与源码冲突：发现旧文档与源码不一致时，**记录差异并指向源码**，不悄悄改写旧文档的历史结论。
3. 不重复复制事实表：Token 表只在 [18](18-theme-token-and-webview-contract.md)，组件 Props 只在 [19](19-ui-component-library.md)，优先级只在 [20](20-overlay-and-interaction-infrastructure.md)。
4. 新增文档进 `docs/ui-themes/README.md` 索引；总览与阅读顺序先指向 [16](16-style-and-component-inventory.md)；`docs/README.md` 的模块入口已指向该索引。
5. 跑 `npm run docs:check`，链接必须全部可解析；Mermaid 图人工检查节点/箭头/引号配对。

## 14. 变更记录

- 2026-11-28：建立本文；固化新增页面/组件/CSS/Token/WebView 流程、九条禁止项与例外、守卫命令、评审清单、多 Agent 写域与废弃策略；登记 9 项待处置事项（均未在源码中修改）。
- 2026-11-28（后续）：完成其中两项低成本项——入口契约补锁 resource/resizer、`EmptyStateProps` 导出；其余待立项。
- 2026-11-28（批 1）：18 个页面 CSS 完成 50 处无定义 Token 映射；批 2/3 待执行，视觉走查未做。
- 2026-11-28（功能域口径）：§4/§5/§10/§9 同步「按功能域一个 CSS（弹窗 / 下拉 / 表单 / 日期等）」规则、拆分阈值与评审项。
- 2026-11-28（粒度试点）：`widgets.css` 按责任域拆为 6 个文件（仅移动规则文本，导入顺序不变），WidgetsPanel 33 + WidgetWindow 11 用例通过；视觉走查未做。
- 2026-11-28（styles-ui 拆分）：`styles-ui.css` 按功能域拆为 `styles-ui/` 下 8 个文件，`styles-ui.css` 保留聚合入口；245 条规则条目一致，173 个样式/拖拽用例通过；视觉走查未做。
- 2026-11-29（第二轮复核）：§4/§5 补组件共置 CSS 的有限例外与适用条件；§8 新增「多 WebView 专用样式测试约束」5 条；§9 拆为待处置/已完成两表，删除重复的 `EmptyStateProps` 事项，更新为当前 58 个无定义 Token、69 个 >8KB 文件、1 处原生 `<select>`、5 个基元测试缺口，并登记 `context-menu` / `tab-hint` 未加载核心层；§13 指向 16 总览。


### 资源管理「概览」选中态：用户确认冻结

2026-12-04 用户确认：资源管理左侧「资源分类 → 概览」的已选视觉是受保护样式。保留当前语义强调底、细边框、1px 柔和内描边、650 字重和现有圆角。样式来源为资源工作区的 `.resource-rail .resource-segment.active` 与 `styles-resource.css` 的叠加规则。冻结的是该入口的实际呈现，不能借共享 Token 或覆盖规则间接改变；布局、间距、取数和其他控件不在冻结范围内。只是参考，不要求所有选中控件照搬。改动必须经用户明确授权，并同步契约测试。
