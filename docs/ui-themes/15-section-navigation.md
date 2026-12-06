# 15 · 全局页面级导航规范（SectionTabs / SectionNavigation）

> 状态：Accepted（2026-11-22 引入，2026-12-06 按实际用途统一桌面端横向控件）。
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
| 选中指示线 | 紧贴页签底边的 2 CSS px 实线，颜色为 `--color-brand`，系统强制色使用 `Highlight` |
| 选中面 | 透明，边框透明，投影为零 |
| 选中文字 | `--color-text-primary`，字重 `--font-weight-semibold` |
| 未选中文字 | `--text-secondary` |
| Hover | `--surface-hover` + `--text-primary` |
| 焦点 | `:focus-visible` 使用 `--color-border-focus` 内收轮廓，横向滚动时可见 |
| 禁用 | `--text-disabled`，无底色、`cursor: not-allowed` |

只有显式使用 `.ui-horizontal-tabs` 的轨道接入页面导航视觉。公共组件负责默认标记，自定义轨道按 §9 登记。
轨道直接子项从自身的 `aria-selected`、`aria-current` 或 `aria-pressed` 取得当前状态，Git 工作区沿用 `data-active`。
`role="tablist"` 表达可访问性语义。纵向轨道及 `data-tab-appearance="segmented"` 轨道各自绘制状态反馈。

文件工作区范围切换沿用浅色分段底块，文件 / 回收站使用独立的透明轨道。两组共享按钮布局，
尺寸不足时先缩项目名，操作区保留按钮宽度。

### 3.2 尺寸（默认 `size="md"`；`size="sm"` 用于二级导航）

| 属性 | md | sm |
|---|---|---|
| 横向轨道内边距（上 / 两侧 / 下） | 3px / 3px / 0 | 2px / 2px / 0 |
| 项最小高度 | `--btn-height-sm`（28px） | 26px |
| 字号 | `--font-size-secondary`（13px） | 12px |
| 图标 / 间距 | 14px / 6px | 13px / 5px |
| 项水平内边距 | 11px | 10px |
| 项间距 | 2px | 2px |

### 3.3 状态体系（不得仅靠颜色区分）

悬停通过 `--surface-hover` 提示可操作，选中用底部实线定位，键盘焦点用轮廓显示。
禁用项使用灰字，跳过键盘激活。
Loading 属于页面职责（如工作空间 `ws-tab-loading` 指示条），不在导航项内做 spin。

### 3.4 指示线与滑动动画

普通轨道由共享 CSS 画静态指示线。`SectionTabs`、横向 `SectionNavigation` 以及剪贴板「历史 / 分组」
通过 `useTabStrip` 滑动指示线（180ms）。两种画法共用线宽与颜色。开发事项视图沿用浅色滑动选中面。

在既有滑动轨道复用以下实现。

| 层 | 文件 | 职责 |
|---|---|---|
| 动画层（全局） | `src/components/ui/tab-strip.css` | `.ui-tab-pill[data-variant="underline"]` 的绘制、位移/尺寸过渡、`prefers-reduced-motion` 关闭过渡 |
| 测量层（全局） | `src/components/ui/useTabStrip.ts` | 量选中项几何 → 写 `--ui-tab-pill-{x,y,w,h}` → 挂 `data-tab-pill="ready"` |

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
- **C 筛选和视图**。Agent 统计、全局搜索、任务、记录和剪贴板筛选使用既有分段。阅读 / 源码、MCP 表单 / JSON、开发事项看板 / 列表、小说资料分类和图谱显示模式、目录标签、可视化编辑器内部模式沿用各自的选中面。时间轴显示模式保留 `SectionTabs` 的键盘和面板关联，显式使用 `segmented`。
- **纵向导航**。Agent、微件、资源管理和沉浸工作空间用自己的侧栏规则。资源管理「概览」按冻结契约绘制。
- **独立宿主**。主窗口与胶囊的拖动、固定和展开入口沿用宿主管理。Android 的原生 TabBar 由移动端主题管理。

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


