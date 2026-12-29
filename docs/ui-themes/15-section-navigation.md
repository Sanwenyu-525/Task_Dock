# 15 · 全局页面级导航规范（SectionTabs / SectionNavigation）

> 状态：Accepted（2026-11-22 引入，2026-12-06 按实际用途统一桌面端横向控件，2026-12-26 统一文字到指示线净距）。
> 事实源：[全局控件样式](../../src/styles-ui/chrome.css)与
> [导航轨道](../../src/components/ui/section-navigation.css)。迁移与动画层沿革见 §9、§10。

## 1. 设计目标

页面级（以及页面内内容面板级）的切换入口此前由三个页面各自实现（`planning-source-switch`、
`ws-tabs`、`cap-tabs`），视觉、语义、键盘行为各不相同。本规范收敛为：

1. **统一页面导航**：同级页面与内容面板使用能力中心「Skill → 来源与风险」的选中样式，轨道和选中面透明，主文字半粗，底部以品牌线标出当前项。
2. **统一语义**：内容面板切换用 Tab 语义（`SectionTabs`）；模块/页面导航用导航语义
   （`SectionNavigation`）。两个组件的横向选中态由共享样式根据各自的 ARIA 状态绘制。
3. **统一键盘**：不再各页面自写一套焦点管理；键盘契约内置于组件。
4. **Token 驱动**：颜色、圆角、阴影全部走语义 Token，禁止业务页面硬编码导航配色。

## 2. 控件分类与组件选用

| 类别 | 切换内容 | 选中外观 | 示例 |
|---|---|---|---|
| A 页面导航 | 模块、同级页面或独立内容面板 | 无外围边框的透明轨道，主文字和底边品牌线 | 能力中心主栏、工作空间模块、文件 / 回收站 |
| B 分段选择 | 数据范围、来源或互斥选项 | 浅色圆角选中面，未选项透明 | 当前项目 / 全局文件、知识范围、解锁方式 |
| C 筛选与视图 | 同一批数据的过滤、排序、展示与编辑模式 | 既有分段、胶囊或按钮组的低对比选中面 | Agent 统计筛选、看板 / 列表、阅读 / 源码 |

页面导航优先复用以下两个组件。范围与显示模式在现有控件中保留各自的角色、焦点与业务交互。

| | `SectionTabs` | `SectionNavigation` |
|---|---|---|
| 语义 | 同一页面内**内容面板**互斥切换 | **模块 / 页面**之间的导航 |
| 结构 | `role="tablist"` / `role="tab"` / `aria-selected` / `aria-controls`，面板用 `role="tabpanel"` + `aria-labelledby` | `<nav>` + `aria-label`，选中项 `aria-current="page"` |
| 键盘 | roving tabindex（焦点 = 选中）；←/→、Home/End 移动焦点并自动激活 | Tab 逐项停靠；←/→/↑/↓、Home/End **只移焦点**，Enter/Space 原生激活 |
| 适用 | 能力中心、Agent 接入、诊断中心等同级面板。既有模式页签可指定 `segmented` 外观 | 工作空间一级模块、二级子模块、纵向沉浸侧栏 |

两个组件分别维护自己的语义与键盘操作。二级导航使用 `size="sm"` 表达层级。

## 3. 视觉规范

### 3.1 横向页签选中样式

| 用途 | Token |
|---|---|
| 页面导航轨道 | 透明，外边框和投影均为零 |
| 选中指示线 | 覆盖选中项标签内容（图标 + 文字 + 紧邻计数）的 2px 实线，水平居中；文字底部与指示线顶边之间保留全局净距（`--horizontal-tab-indicator-gap`，默认 `--space-1-5` = 6px），**不得紧贴或压住文字**；轨道允许时贴轨道底边（`--ui-horizontal-tab-label-bottom: 0px`），带 1px 底边框的轨道下沉 1px 与边框重合；仅上方 2px 圆角；颜色为 `--color-brand`，系统强制色使用 `Highlight` |
| 选中面 | 透明，边框透明，投影为零 |
| 选中文字 | `--color-text-primary`，字重 `--font-weight-semibold` |
| 未选中文字 | `--text-secondary` |
| Hover（未选中） | 与选中线**完全同一几何**（同宽、同底边基线、同 2px 高度、同上方圆角），只换颜色为 `--border-strong`；不铺底色，文字转为 `--text-primary`；不把悬停线拉回按钮全宽 |
| 焦点 | `:focus-visible` 使用 `--color-border-focus` 内收轮廓，横向滚动时可见 |
| 禁用 | `--text-disabled`，无底色、`cursor: not-allowed` |

只有显式使用 `.ui-horizontal-tabs` 的轨道接入页面导航视觉。公共组件负责默认标记，自定义轨道按 §9 登记。
轨道直接子项从自身的 `aria-selected`、`aria-current` 或 `aria-pressed` 取得当前状态。
`role="tablist"` 表达可访问性语义。纵向轨道及 `data-tab-appearance="segmented"` 轨道各自绘制状态反馈。
行内横线统一挂在标签内容外壳 `.ui-horizontal-tab-label` 上：宽度取内容自身，随按钮水平居中；选中滑动条（`.ui-tab-pill[data-variant="underline"]`）、静态选中线与未选中悬停线共用同一组线宽、圆角、左右位置和底部基线，三者只允许颜色不同。

**文字到指示线的净距属于全局规范，不允许逐页手调：**

- 轨道 `.ui-horizontal-tabs:not([aria-orientation="vertical"], [data-tab-appearance="segmented"])` 提供 `--horizontal-tab-indicator-gap: var(--space-1-5)`（6px，与文字行盒叠加后实测文字底边到线顶边约 7–10px）。
- 标签外壳 `.ui-horizontal-tab-label` 用 `align-self: flex-end` 沉到轨道底部，并以 `padding-block-end: calc(var(--horizontal-tab-indicator-gap, var(--space-1-5)) + var(--horizontal-tab-indicator-width, 2px))` 预留「净距 + 线高」；指示线 `::after` 以 `inset-block-end: var(--ui-horizontal-tab-label-bottom, 0px)` 落在预留区底部。未挂 `.ui-horizontal-tabs` 的自定义轨道（小说本章资料、小说手机设定与审校弹窗）通过 fallback 自动吃到同一净距。
- 业务样式只允许在带 1px 底边框的轨道上声明 `--ui-horizontal-tab-label-bottom: -1px`（无边框偏移 0，双线叠放偏移 -2px），**不得改写标签外壳的 `padding-block-end` / 底距、`align-self` 或 `--horizontal-tab-indicator-gap`**；`src/styles-horizontal-navigation.test.ts` 守卫此约束。新增页签若视觉上离文字太近，改全局 Token，不改单页。
- 轨道变高来自标签外壳的底部预留（md 约 30px、sm 约 29px），不是额外 `margin`；因此 `hover` 不会出现底色位移或行高抖动。

保留自定义下划线页签结构的轨道（开发事项视图切换、小说本章资料分类、小说手机设定与审校弹窗）使用同一外壳和悬停 / 选中几何，仅颜色沿用局部主题 Token；场景详情页签直接复用 `SectionTabs` 与共享滑动指示条，不再维护局部激活条。

文件工作区范围切换沿用浅色分段底块，文件 / 回收站使用独立的透明轨道。两组共享按钮布局，
尺寸不足时先缩项目名，操作区保留按钮宽度。

### 3.2 尺寸（默认 `size="md"`；`size="sm"` 用于二级导航）

| 属性 | md | sm |
|---|---|---|
| 横向轨道内边距（上 / 两侧 / 下） | 3px / 3px / 0 | 2px / 2px / 0 |
| 项最小高度 | `--btn-height-sm`（28px） | 26px |
| 项实际高度 | 约 30px（最小高度 + 标签底部净距撑开） | 约 29px |
| 字号 | `--font-size-secondary`（13px） | 12px |
| 图标 / 间距 | 14px / 6px | 13px / 5px |
| 项水平内边距 | 11px | 10px |
| 项间距 | 2px | 2px |

### 3.3 状态体系（不得仅靠颜色区分）

悬停与选中都使用标签内容下方 2px 横线，线顶与文字底之间保留与选中态相同的全局净距，长度、左右位置与底边基线一致，仅颜色不同：悬停用 `--border-strong` 且不铺底色，选中用品牌色；键盘焦点用轮廓显示。
禁用项使用灰字，跳过键盘激活。
Loading 属于页面职责（如工作空间 `ws-tab-loading` 指示条），不在导航项内做 spin。

### 3.4 指示线与滑动动画

普通轨道由共享 CSS 画静态选中线。`SectionTabs`、横向 `SectionNavigation` 以及剪贴板「历史 / 分组」
通过 `useTabStrip` 滑动指示线（180ms）。下划线变体按选中项的 `.ui-horizontal-tab-label` 用 `getBoundingClientRect` 亚像素量出 x / 宽度与 y / 高度（无布局环境如 jsdom 高度为 0 时回退 `offsetTop/offsetHeight`），写入 `--ui-tab-pill-{x,y,w,h}`，所以滑动条、静态线与悬停短线三者的左右边缘、底部基线和「文字到线净距」完全重合（实测 15 种横向页签偏差 ≤0.5px）。此前对整项用 `offsetTop/offsetHeight` 取整会让滑动条比静态线高 0.1–0.4px 或基线悬出 1px。

在既有滑动轨道复用以下实现。

| 层 | 文件 | 职责 |
|---|---|---|
| 动画层（全局） | `src/components/ui/tab-strip.css` | `.ui-tab-pill[data-variant="underline"]` 的 ::after 短线绘制、位移/尺寸过渡、`prefers-reduced-motion` 关闭过渡 |
| 测量层（全局） | `src/components/ui/useTabStrip.ts` | 下划线变体对选中项标签外壳 `getBoundingClientRect` 亚像素量 x / y / 宽 / 高（高度 0 时回退 `offsetTop/offsetHeight`）→ 写 `--ui-tab-pill-{x,y,w,h}` → 挂 `data-tab-pill="ready"`；其余变体仍量整项 |

静态指示线在完成测量前显示。轨道接入方式如下。

```tsx
const { stripRef, pillProps } = useTabStrip(activeId, { variant: "underline" });
<div ref={stripRef} className="ui-horizontal-tabs" role="tablist" aria-label="…"><span {...pillProps} /> …</div>
```

约束：

- **不假设等宽**：几何取自选中项真实 `offsetLeft/offsetWidth`，文字长短、图标有无、
  计数变化都不会错位。容器或项尺寸变化由 `ResizeObserver` 重测，动态增删或重排受 `MutationObserver` 观察。
- 首帧在 `useLayoutEffect` 里同步定位（`visibility: hidden` 直到测量完成），不会有
  「从左上角滑入」的入场动画。
- 指示条在页签下层，使用 `pointer-events: none` 与 `aria-hidden`，由页签处理点击和焦点。
- 页面导航采用 `underline` 变体。指定 `segmented` 的 `SectionTabs` 使用 `accent` 变体。
  `useTabStrip` 的既有 `raised`、`accent`、`seg` 参数继续兼容。

## 4. 组件 API

```tsx
// SectionTabs：内容面板切换
interface SectionTabItem { id: string; label: string; icon?: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>; disabled?: boolean; }
interface SectionTabsProps {
  items: readonly SectionTabItem[];
  activeId: string;
  onChange: (id: string) => void;   // 自动激活：方向键移动即触发
  "aria-label": string;
  idPrefix: string;                  // 生成 `${idPrefix}-tab-${id}` / `${idPrefix}-panel-${id}`
  size?: "md" | "sm";
  "data-tab-appearance"?: "navigation" | "segmented";
  className?: string;
}
// 面板由调用方提供：id={`${idPrefix}-panel-${id}`} role="tabpanel" aria-labelledby={`${idPrefix}-tab-${id}`}

// SectionNavigation：模块导航
interface SectionNavItem { id: string; label: string; icon?: …同上; disabled?: boolean; }
interface SectionNavigationProps {
  items: readonly SectionNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  "aria-label": string;
  size?: "md" | "sm";
  className?: string;
}
```

实现约束：

- 两组件共享 `section-navigation.css` 与 `sectionNavKeyboard.ts` 的索引推进函数；键盘行为各自内置。
- 页面导航的两个组件都用 `useTabStrip` 滑动指示线。纵向及仅展开分组的 `SectionNavigation` 沿用侧栏或包含当前项的状态。
- 轨道 `width: fit-content; max-width: 100%`；**不做全宽拉伸**，右侧操作区（如工作空间「布局」
  按钮）由页面容器（flex + spacer）并排放置，不进入导航组件。
- `items` 来自页面既有数据结构（如工作空间 `navGroups`/`modules`），组件不做任何业务排序/过滤。
- 切换 `activeId` 后组件用 `revealWithinScroller` 将选中项带回最近的横向滚动区。

## 5. 响应式

- 窄容器：轨道保持单行，`overflow-x: auto` 滚动消化溢出；`scrollbar-width: none` +
  `::-webkit-scrollbar { display: none }` 隐藏滚动条但保留滚动。
- 导航项 `flex-shrink: 0; white-space: nowrap`：不压缩文字、不换行成两行高。
- 工作空间一级导航行（`ws-tabs` 容器）：左侧导航滚动区 + 加载指示 + spacer + 独立「布局」按钮；
  布局按钮不得进入滚动区。
- 长模块名 / 极窄窗：允许轨道横向滚动，禁止截断后无法辨认。

## 6. 主题适配

- 明暗主题和两套预设从语义 Token 获取选中文字、焦点与指示线颜色。
- 纵向轨道的沉降面与圆角分别由 `--surface-sunken`、`--radius-control` 提供。

## 7. 治理规则（强制）

新增页面导航优先使用 `SectionTabs` 或 `SectionNavigation`。自定义结构的尺寸、计数和操作区由页面负责，
背景、边框、阴影、文字选中色及底部指示线由公共样式维护。页面和分段例外登记在 §9。

交付前运行 `npx vitest run src/styles-horizontal-navigation.test.ts src/components/ui/SectionTabs.test.tsx src/components/ui/SectionNavigation.test.tsx src/components/ui/useTabStrip.test.tsx`，
查验实际主题、焦点和窗口窄化后的单行滚动，以及增删、重排和快速切换时指示线与当前项的对齐。
业务规则守卫依据 CSS 声明和实际接入的轨道识别覆盖，显式分段与沉浸侧栏各用自己的状态样式。

## 8. 迁移记录（2026-11-22）

| 页面 | 迁移前 | 迁移后 |
|---|---|---|
| 能力中心 `CapabilityCenterPanel` | `.cap-tabs`/`.cap-tab`（白叠白） | `SectionTabs`（idPrefix `cap`） |
| Agent 接入 `AgentAccessSection`（复用同一 CSS 块） | `.cap-tabs`/`.cap-tab` | `SectionTabs`（idPrefix `agent-access`） |
| 项目中枢数据来源 `PlanningCenterPanel` | `seg-group.subtle` + `aria-pressed`（无面板关联） | `SectionTabs`（idPrefix `planning-source`，保留「数据来源」标签） |
| 项目中枢内部视图 `ProjectHubPanel` `.ph-tabs` | `role="tablist"` 但 panel 无关联 | `SectionTabs`（idPrefix `ph`，六个 `ph-view` 补 tabpanel 关联） |
| 工作空间一级 `ProjectWorkspacePanel` | `.ws-tab` 独立按钮样式 | `SectionNavigation`（保留 `navGroups`/`switchGroup`/布局按钮/加载指示） |
| 工作空间二级 `.ws-subtabs` | 自绘轨道 | `SectionNavigation size="sm"` |

## 9. 当前迁移清单（2026-12-06）

### 9.1 公共组件和已有轨道

| 页面 | 归属与实现 |
|---|---|
| 能力中心、Agent 接入、MCP 服务详情 | A，沿用 `SectionTabs`，知识文档的预览、诊断、关联已迁入同一组件 |
| 诊断中心、收集与暂存、协作中心 | A，已迁 `SectionTabs` 并关联活动面板，保留原内容挂载方式 |
| 工作空间与开发工作台 | 一级、二级使用 A 型 `SectionNavigation`。开发首层使用公共透明轨道与选中线，Git 工作区子轨道显式接入 |
| 项目管理、组件库、内部路线图 | A，沿用 `SectionTabs`。规划工作区的概览、列表、看板、里程碑在原轨道接入 A |
| 小说、游戏、漫剧工作空间 | 共享 A 型模块栏。小说内容面板和游戏内容对象沿用 `SectionTabs`，游戏阶段档案已迁 |
| 胶囊收集与暂存 | 快速收集 / 文件为 A 型面板，已迁 `SectionTabs`，保留原面板切换与偏好写入 |

### 9.2 显式采用公共外观的自定义布局

| 页面 | 布局或交互依据 |
|---|---|
| Skill 紧凑栏、Skill 详情 | 保留进入详情的焦点定位，以及编辑态离开门禁 |
| 剪贴板历史 / 分组 | 保留等宽双列、独立计数徽标和已有滑动指示线 |
| 文件 / 回收站、属性与预览 | 保留标题栏操作区、预览工具和原按键分发，两组轨道均接入 A |
| 手机互传、暂存盘、保险箱安全设置 | 保留标题结构、数量或提示信息及独立面板，使用 A 型透明轨道 |
| 设置窄窗导航 | 沿用现有分类页路由与选中状态，横向轨道使用 A |

### 9.3 范围、筛选、编辑与纵向例外

- **B 范围和互斥选项**。文件工作区范围、知识范围、设置导航表面、设备模式、保险箱解锁方式使用原有浅色分段响应。
- **C 筛选和视图**。Agent 统计、全局搜索、任务、记录和剪贴板筛选使用既有分段。阅读 / 源码、MCP 表单 / JSON、图谱显示模式、目录标签、可视化编辑器内部模式沿用各自的选中面。时间轴显示模式保留 `SectionTabs` 的键盘和面板关联，显式使用 `segmented`。开发事项视图和小说本章资料分类已统一为横向下划线页签（见 §9.4）。
- **纵向导航**。Agent、微件、资源管理和沉浸工作空间用自己的侧栏规则。资源管理「概览」按冻结契约绘制。
- **独立宿主**。主窗口与胶囊的拖动、固定和展开入口沿用宿主管理。Android 的原生 TabBar 由移动端主题管理。

### 9.4 第二轮源码盘点（2026-12-07，main@6d1e2a6）

用 `git grep --untracked -n -E 'ui-horizontal-tabs|<SectionTabs|<SectionNavigation|role=.tablist'` 核对桌面源码，按渲染入口登记，而不是看到 `role="tablist"` 就套页面样式。Tabs / Nav 指公共组件；共享 CSS 指保留自定义结构、直接接入 `.ui-horizontal-tabs`；局部列记录样式归属，不等同于覆盖选中外观。重复渲染分支共用一行时注明。

| 页面 | 文件 / 组件 | 实际交互 | 外观 | 复用方式 | 局部样式与差异 | 处理 |
|---|---|---|---|---|---|---|
| 能力中心 | `src/components/capability/CapabilityCenterPanel.tsx` | 能力模块内容面板 | A | Tabs | 栏位布局 | 保留 |
| Agent 接入 | `src/components/capability/AgentAccessSection.tsx` | 接入内容面板 | A | Tabs | - | 保留 |
| 知识文档 | `src/components/capability/knowledge/DocDetailColumn.tsx` | 预览 / 诊断 / 关联面板 | A | Tabs | 栏位布局 | 保留 |
| MCP 详情 | `src/components/capability/mcp/McpDetailPanel.tsx` | 服务详情面板 | A | Tabs | - | 保留 |
| MCP 调试 | `src/components/capability/mcp/McpCallDebugger.tsx` | 表单 / JSON 切换 | C | 自定义 | mcp-mode-switch 局部样式 | 保留 |
| Skill 紧凑栏 | `src/components/capability/SkillsSection.tsx` | 窄宽导航及进入详情后的焦点定位，group | A | 共享 CSS | skills.css 可见性；skillGuide.css 布局和状态细节 | 保留 |
| Skill 详情 | `src/components/capability/skills/SkillDetailPane.tsx` | 说明 / 来源与风险等互斥详情；保留编辑离开门禁，group | A | 共享 CSS | skillGuide.css 布局和悬停 | 保留 |
| 诊断中心 | `src/components/diagnostics/DiagnosticsCenterPanel.tsx` | 诊断内容面板 | A | Tabs | diag-tabs 布局 | 保留 |
| 协作中心 | `src/components/collab/CollabPanel.tsx` | 协作内容面板 | A | Tabs | 工具栏布局 | 保留 |
| 原型编辑 | `src/components/collab/editors/PrototypePageManager.tsx` | 编辑文档内部页面，不切工作台 | C | 自定义 | proto-page-tabs 局部选中面 | 保留 |
| 收集与暂存 | `src/components/collection/CollectionPanel.tsx` | 收集箱 / 暂存 / 便笺内容面板 | A | Tabs | collection-tabs 布局 | 保留 |
| 胶囊快速收集 | `src/components/capsule/InboxLite.tsx` | 快速收集 / 文件内容面板 | A | Tabs | 胶囊容器布局 | 保留 |
| 胶囊筛选 | `src/components/capsule/PanelKit.tsx` | 同一面板按范围筛选 | C | 自定义 | cap-seg 局部分段 | 保留 |
| 组件库 | `src/components/component-library/ComponentLibraryPanel.tsx` | 组件 / 工程索引 / 设计系统 | A | Tabs | cl-tabsbar 布局 | 保留 |
| 组件库专注 | `src/components/component-library/FocusWorkbench.tsx` | 专注检查器面板 | A | Tabs | 检查器容器 | 保留 |
| 组件库元数据 | `src/components/component-library/MetadataInspector.tsx` | 目录检查器详情面板 | A | Tabs | 检查器容器 | 保留 |
| 组件库示例 | `src/components/component-library/preview/scenarios/navigation.tsx` | 两个真实公共组件示例，非业务页面 | A | Tabs + Nav | 演示容器 | 保留 |
| 剪贴板侧栏 | `src/components/clipboard/ClipboardWorkspace.Sidebar.tsx` | 历史 / 分组主视图 | A | 共享 CSS + hook | 等宽、计数及滚动 | 保留 |
| 剪贴板富文本详情 | `src/components/clipboard/ClipboardItemDetail.HtmlBlock.tsx` | 同一项目的富文本展示切换 | C | 自定义 | clip-view-tabs 局部选中面 | 保留 |
| 剪贴板文本详情 | `src/components/clipboard/ClipboardItemDetail.TextBlock.tsx` | 同一项目的文本展示切换 | C | 自定义 | clip-view-tabs 局部选中面 | 保留 |
| 文件工具栏：来源 | `src/components/files/FilesWorkspaceToolbar.tsx` | 文件 / 回收站内容面板 | A | 共享 CSS | files.css 不同项目上下文的尺寸 | 保留 |
| 文件工具栏：项目范围 | `src/components/files/FilesWorkspaceToolbar.tsx` | 当前项目 / 全局文件，改变数据范围 | B | 自定义 | files.css 分段面和宽度预算 | 保留 |
| 文件窗格目录 | `src/components/files/FilePane.tsx` | 多目录实例与关闭、拖动、溢出管理 | 文档标签 | 自定义 | files.css 文档标签样式，非页面轨道 | 保留 |
| 文件详情 | `src/components/files/FilePreviewPane.tsx` | 属性 / 预览面板，邻接预览工具 | A | 共享 CSS | files.css 布局与工具容器 | 保留 |
| 文件文本预览 | `src/components/files/preview/FileTextPreview.tsx` | 阅读 / 源码的显示模式 | C | 自定义 | 预览专用布局 | 保留 |
| 传输 / 暂存盘 | `src/components/transfer/TransferPanel.tsx` | 同级传输内容面板 | A | 共享 CSS | transfer.css 轨道布局 | 保留 |
| 手机互传 | `src/components/mobile/MobileTransferPanel.tsx` | 同级传输内容面板 | A | 共享 CSS | mobile-page.css 图文、窄窗和局部焦点声明 | 保留 |
| 设置分类 | `src/components/settings/SettingsNavigation.tsx` | 窄窗为分类路由 group；宽窗为纵向侧栏 | A / 纵向 | 窄窗共享 CSS | settings-page.css 布局及悬停，保留纵向规则 | 保留 |
| 保险箱 / 安全设置 | `src/components/vault/VaultPanel.tsx` | 安全设置下的同级面板 | A | 共享 CSS | vault-ui.css 轨道布局 | 保留 |
| 保险箱 / 解锁 | `src/components/vault/VaultPanel.tsx` | 解锁方法互斥 | B | 自定义 | vault-ui.css 显式 segmented 隔离选中面 | 保留 |
| 内部路线图 | `src/components/roadmap/PlanningCenterPanel.tsx` | 内置路线图 / 协作内容面板 | A | Tabs | 栏位布局 | 保留 |
| 规划工作区 | `src/components/roadmap/PlanningWorkspace.tsx` | 嵌入与完整两条渲染路径的同级视图 | A | 共享 CSS | styles.css 轨道布局，保留外层操作 | 保留 |
| 项目管理 | `src/workbench/ProjectManagementPanel.tsx` | 项目计划内容面板；内部规划视图模式另为分段控件 | A + C | Tabs + 自定义 | 项目管理布局，模式不铺页面底线 | 保留 |
| 工作空间工作台 | `src/workbench/ProjectWorkspacePanel.tsx` | 一级模块与二级子模块 | A | Nav | 工作台布局，布局按钮独立于轨道 | 保留 |
| 沉浸工作空间 | `src/workbench/WorkspaceNavigation.tsx` | 纵向模块列表及展开分组子项 | 纵向 | Nav | 保留展开层级及侧栏选中面 | 保留 |
| Git 工作区 | `src/workbench/creative/development/GitRiskPanel.tsx` | 变更文件 / 分支与 Worktree；使用 SectionTabs | A | Tabs | d1.css 布局 | 保留 |
| 开发事项模式 | `src/workbench/creative/development/ItemsPanel.tsx` | 同一批事项的看板 / 列表 / 统计 | A（局部实现） | 自定义下划线页签 | itemsPanel.css 布局；横线走共享 `.ui-horizontal-tab-label`，选中/悬停同几何 | 保留 |
| 研发管理 | `src/workbench/creative/development/lifecycle/LifecycleWorkspace.tsx` | 工作项视图面板 | A | Tabs | lifecycle.css 宽度布局 | 保留 |
| 游戏内容对象 | `src/workbench/creative/game/GameObjectWorkbench.tsx` | 对象内容、事项、反馈、验收与交接面板 | A | Tabs | 对象工作台容器 | 保留 |
| 游戏阶段档案 | `src/workbench/creative/game/lifecycle/GameLifecyclePanel.tsx` | 阶段证据 / 决策历史 | A | Tabs | 档案容器 | 保留 |
| 小说本章资料 | `src/workbench/creative/novel/ChapterContextPanel.tsx` | 本章资料分类页签 | A（局部实现） | 自定义下划线页签 | manuscript.css 布局；横线走共享 `.ui-horizontal-tab-label`（文字 + 数量同宽居中） | 保留 |
| 小说手机设定与审校 | `src/workbench/creative/novel/NovelMobileCompanionDialog.tsx` | 手机设定快照 / 手机审校弹窗内容面板 | A（局部实现） | 自定义下划线页签 | novelMobileCompanion.css 布局；横线走共享 `.ui-horizontal-tab-label`，选中/悬停同几何 | 保留 |
| 小说人物弧光 | `src/workbench/creative/novel/CharacterArcPanel.tsx` | 人物弧光 / 关系阶段 | A | Tabs | 容器 | 保留 |
| 小说场景详情 | `src/workbench/creative/novel/ScenePlanningPanel.tsx` | 场景信息 / 关联 | A | Tabs | sceneBoardStage.css 仅保留布局；选中与悬停统一由共享标签外壳和滑动条绘制 | 保留 |
| 小说设定图谱 | `src/workbench/creative/novel/SettingsGraphPanel.tsx` | 同一图谱的视图模式 | C | 自定义 | 图谱分段样式 | 保留 |
| 小说故事规划 | `src/workbench/creative/novel/StoryPlanningPanel.tsx` | 规划内容面板，离开门禁与禁用保留 | A | Tabs | 容器 | 保留 |
| 小说时间轴模式 | `src/workbench/creative/novel/TimelinePanel.tsx` | 时间轴的显示方式 | C | Tabs (segmented) | 无页面底线，保留选中块 | 保留 |
| 小说时间轴详情 | `src/workbench/creative/novel/TimelinePanel.tsx` | 事件详情同级面板 | A | Tabs | 编辑离开保护 | 保留 |
| Agent 侧栏 | `src/components/agents/AgentPanel.tsx` | 纵向模块导航 | 纵向 | 自定义 | 局部侧栏 | 保留 |
| Agent 统计 | `src/components/agents/stats/AgentStatsView.tsx` | 时间范围和来源两组筛选 | C | 自定义 | 公共 seg-group | 保留 |
| 全局搜索 | `src/components/global-search/GlobalSearchDialog.tsx` | 按类别过滤查询结果 | C | 自定义 | gs-cats 搜索筛选 | 保留 |
| 便笺编辑器 | `src/components/notes/NoteEditor.tsx` | 查看 / 编辑的正文模式 | C | 自定义 | 公共 seg-group 与本地布局 | 保留 |
| 便笺列表 | `src/components/notes/NotesPanel.tsx` | 过滤便笺集合 | C | 自定义 | 公共 seg-group 与本地布局 | 保留 |
| 资源分类 | `src/components/resource/ResourceManagementPanel.Tabs.tsx` | 纵向资源类别，概览选中态冻结 | 纵向 | 自定义 | 冻结样式，不接横向 Token 覆盖 | 保留 |
| 微件管理 | `src/components/widgets/WidgetsPanel.tsx` | 纵向管理面板 | 纵向 | 自定义 | 独立纵向选中面 | 保留 |

不把 CSS 定义、`useTabStrip` 的使用示意及键盘命中选择器算作页面入口；组件库示例单独记为演示。根目录 `src/` 是当前 Vite 桌面入口；另扫描到的 `src-tauri/components/` 镜像不混入当前页面数量或本轮样式改造。Android 原生 TabBar 不使用该 CSS；保持原作用域。

静态 CSS 守卫负责检查选择器、Token、透明选中面、两种底线实现、分段及焦点；组件测试负责语义、键盘与观察器驱动的重新定位，两者都不验证实际 CSS 计算值或桌面截图。实际运行按主题预设 × 明暗分别检查计算样式；七个入口、窄窗和长标签单独取证。缺少隔离当前 Dev 时明确记为未验证。本轮运行门禁、复现脚本及证据见第二轮验收记录。


## 10. 横向 tab 动画抽全局（2026-11-24）

以下记录首次落地滑动指示条时的变体。当前页面导航和分段外观见 §3.4。

| 项 | 结果 |
|---|---|
| 新增全局动画层 | `src/components/ui/tab-strip.css`（`.ui-tab-pill`，180ms 位移/尺寸过渡 + reduced-motion 关过渡） |
| 新增全局测量层 | `src/components/ui/useTabStrip.ts`（测量选中项 → 写 `--ui-tab-pill-{x,y,w,h}` → 挂 `data-tab-pill="ready"`；`ResizeObserver` 重测；无选中项时摘标记） |
| 自动获得动画 | `SectionTabs`（variant `raised`）→ 能力中心、Agent 接入、项目中枢数据来源、项目中枢内部视图四个面板全部生效；轨道加 `data-nav-kind="tabs"` 与选中态收口规则 |
| 主动接入 | 剪贴板侧栏「历史 / 分组」（variant `accent`）；页面 CSS 删除私有 `.clip-side-indicator` 与 `--clip-tab-index` |
| 回归 | `useTabStrip.test.tsx`（几何注入验证等宽/不等宽、无选中项、enabled、变体 + CSS 结构守卫）；`SectionTabs.test.tsx` 增加指示条与选中态收口两例；`clipboard-page.nav.test.ts` 守卫「只有一套动画来源」 |
| 保留 | 既有 `seg-group` 与编辑器模式按业务语义保留，当前分类见 §2 |

ADR 取舍：没有把指示条做成 `SectionTabs` 内部私有实现，而是独立 hook + CSS 双层，
原因是后续 `clip-side-sections` 这类「轨道外观不同但动画要一致」的用例必须能复用，
否则会重新长出第二套私有动画（本次之前的 `.clip-side-indicator` 就是例子）。

## 11. 全局导航层级治理（2026-12-12）

以[全局导航审计清单](23-global-navigation-audit.md)登记各模块归属、状态边界和待验证项。
本节规定导航职责与整改准入；§9 是历史样式盘点，不作为最新业务层级和验收状态的依据。

| 层级 | 判定 | 默认呈现 |
|---|---|---|
| 全局入口 | 切产品模块，拥有稳定注册 ID | 全局侧栏；不得与项目内导航做成一行同权控件 |
| 业务导航 | 切业务对象、流程或职责边界 | 现有页面导航、工作空间模块条或侧栏；明确当前项目及领域 |
| 局部切换 | 同域数据投影、范围、状态或编辑模式 | 工具栏中的轻量分段/选择器；空间不足时用可达的下拉或横向滚动 |
| 业务操作 | 创建、导入、刷新、排序、搜索等命令 | 操作按钮、输入框、菜单；不使用页签表达命令 |
| 对象详情 | 查看、编辑同一对象的局部内容 | 详情区、抽屉或独立页；允许有明确归属的局部标签，不成为父页面第二条主导航 |

全局导航独立于当前页面计算；页面内原则上最多两层业务导航，不允许叠放三条同权横向轨道。
跨域但同对象的局部面板不应被伪装为同一数据集的视图。同域但不同数据投影可以共用轻量切换入口，
并不意味着接口、缓存、权限或数据依赖相同。不得通过隐藏入口、抹掉当前位置或合并真实业务边界来降层。

- **语义与可达**：页面用 `SectionNavigation`，互斥内容面板用 `SectionTabs`；仅换外观时保持角色、键盘契约及面板关联 ID。分段选择保留其原有 Tab、单选或 pressed 语义，禁用项和焦点保持可辨。按内容优先级收缩；若轨道溢出，最后一项必须能经键盘及指针到达，焦点与选中项不能被裁切，不给页面引入横向溢出。
- **状态与权限**：保持稳定路由、深链接、返回目标、项目及对象作用域、模块显隐顺序、未保存守卫和归档/权限门禁；业务导航和视图切换不要各造一套路由。公开导航与后端访问权限分开，不能以隐藏入口代替门禁。对刷新、返回、切项目分别声明哪些状态持久、哪些状态可重置；测试中验证异步旧响应不会覆盖新范围。
- **视觉作用域**：业务页签选中外观按既有主题规范，保留已有适用的浅色白色选中设计；局部控件视觉弱于业务导航，不把白底或紫色底强制铺给所有轨道。横向下划线样式的**选中线与未选中悬停线**共用同一几何：覆盖标签内容（图标 + 文字 + 紧邻计数）宽度、水平居中沉到页签底边、2px 高、上方 2px 圆角；文字底边到线顶边保留全局净距 `--horizontal-tab-indicator-gap`（`--space-1-5` = 6px），不允许页面局部贴紧文字或压线；选中线用品牌色，未选中悬停线用 `--border-strong` 且不铺底色。作用域仅为该类轨道；不套到纵向导航、segmented 或文件夹/目录选中面。悬停不能替代选中标记、键盘焦点或禁用状态。
- **验收**：组件测试覆盖键盘、ARIA、状态和落点，不能替代 1280×800、1440×900、1920×1080 与紧凑窗口/侧栏折叠的开发态截图及实际布局；覆盖普通和沉浸宿主。未执行的检查明确记为未验证。

## 12. 文字到指示线净距统一（2026-12-26）

手机互传页评审提出两点：横向页签的横线离文字太近，且间距应归全局规范而不是逐页调。本轮处理 15 种横向页签（公共 `SectionTabs` md/sm、`SectionNavigation`、以及手机互传、暂存盘、设置、规划、剪贴板、Skill 紧凑/详情、保险箱、文件工具栏、开发事项、小说本章资料、小说手机审校等自定义轨道）。

| 项 | 结果 |
|---|---|
| 全局 Token | `src/styles-ui/chrome.css` 轨道新增 `--horizontal-tab-indicator-gap: var(--space-1-5)`（6px）；`.ui-horizontal-tab-label` 改 `align-self: flex-end` + `padding-block-end: calc(gap + 线宽)`；默认 `--ui-horizontal-tab-label-bottom: 0px` |
| 业务退让 | 手机互传删掉 `-1px` 覆盖；小说本章资料 `.chapter-context-tab-it` 删除 `align-self: stretch; padding-bottom: 0`，只保留 `--ui-horizontal-tab-label-bottom: -1px`；带 1px 底边框的轨道统一只留 `-1px` 偏移 |
| 测量修正 | `useTabStrip` 下划线变体对标签外壳取亚像素矩形，滑动条与静态/悬停线像素级重合 |
| 守卫 | `src/styles-horizontal-navigation.test.ts` 断言新 Token、`align-self: flex-end`、`padding-block-end` 组合，并禁止业务样式改写标签底距或 gap Token |
| 实测（验收台 `tmp/acceptance/tabs-gap-20261226`） | 改前文字到线净距 4.1 / 3.3 / 0.9 / -0.7 / -0.9 … px（多数贴线或压字）；改后 15 项 7.1–10.2px，有基线的 11 项基线偏移全 0，选中/悬停/滑动线几何完全一致 |
| 遗留风险 | 所有横向轨道项高增加约 2–8px（由标签底部预留撑开而非 margin）；其它页面对齐按验收台覆盖，个别页面若依赖固定像素高度需实测确认 |


