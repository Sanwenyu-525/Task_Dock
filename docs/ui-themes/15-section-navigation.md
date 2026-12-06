# 15 · 全局页面级导航规范（SectionTabs / SectionNavigation）

> 状态：Accepted（2026-11-22 引入，2026-12-06 统一桌面端横向页签选中样式）。
> 事实源：[全局控件样式](../../src/styles-ui/chrome.css)与
> [导航轨道](../../src/components/ui/section-navigation.css)。迁移与动画层沿革见 §9、§10。

## 1. 设计目标

页面级（以及页面内内容面板级）的切换入口此前由三个页面各自实现（`planning-source-switch`、
`ws-tabs`、`cap-tabs`），视觉、语义、键盘行为各不相同。本规范收敛为：

1. **统一视觉**：桌面端横向页签沿用能力中心「Skill → 来源与风险」的选中样式，使用透明选中面、主文字与主题色底部指示线。纵向导航按自身样式契约绘制。
2. **统一语义**：内容面板切换用 Tab 语义（`SectionTabs`）；模块/页面导航用导航语义
   （`SectionNavigation`）。两个组件的横向选中态由共享样式根据各自的 ARIA 状态绘制。
3. **统一键盘**：不再各页面自写一套焦点管理；键盘契约内置于组件。
4. **Token 驱动**：颜色、圆角、阴影全部走语义 Token，禁止业务页面硬编码导航配色。

## 2. 两种语义，两个组件（不可互换）

| | `SectionTabs` | `SectionNavigation` |
|---|---|---|
| 语义 | 同一页面内**内容面板**互斥切换 | **模块 / 页面**之间的导航 |
| 结构 | `role="tablist"` / `role="tab"` / `aria-selected` / `aria-controls`，面板用 `role="tabpanel"` + `aria-labelledby` | `<nav>` + `aria-label`，选中项 `aria-current="page"` |
| 键盘 | roving tabindex（焦点 = 选中）；←/→、Home/End 移动焦点并自动激活 | Tab 逐项停靠；←/→/↑/↓、Home/End **只移焦点**，Enter/Space 原生激活 |
| 适用 | 能力中心五页签、项目中枢数据来源、项目中枢内部视图、Agent 接入页签 | 工作空间一级模块、二级子模块、后续其他页面模块导航 |
| 不适用 | 筛选器、排序器、视图模式（保留 `.seg-group` 分段控件）、工具栏操作按钮 | 同左 |

判断口诀：**切的是「内容面板」→ Tabs；切的是「去哪里」→ Navigation；切的是「数据怎么过滤/显示」→ 分段控件或按钮，不用本规范。**

两个组件分别维护自己的语义与键盘操作。二级导航使用 `size="sm"` 表达层级。

## 3. 视觉规范

### 3.1 横向页签选中样式

| 用途 | Token |
|---|---|
| 公共导航轨道分隔线 | `--border-subtle` |
| 选中指示线 | 紧贴页签底边的 2 CSS px 实线，颜色为 `--color-brand`，系统强制色使用 `Highlight` |
| 选中面 | 透明，边框透明 |
| 选中文字 | `--color-text-primary`，字重 `--font-weight-semibold` |
| 未选中文字 | `--text-secondary` |
| Hover | `--surface-hover` + `--text-primary` |
| 焦点 | `:focus-visible` 使用 `--color-border-focus` 内收轮廓，横向滚动时可见 |
| 禁用 | `--text-disabled`，无底色、`cursor: not-allowed` |

原生横向 `role="tablist"` 下的直接子项用 `role="tab"` 与 `aria-selected` 接入。
项目模块导航及既有视图按钮组在轨道加 `.ui-horizontal-tabs`，直接子项通过 `aria-current="page"`
或 `aria-pressed` 表达状态。已有 Git 工作区页签可使用轨道内的 `data-active` 标记。
轨道、计数、关闭按钮与拖放等布局由原组件负责。

文件工作区的「当前项目 / 全局文件」以 `data-tab-appearance="segmented"` 采用分段选中底色。
相邻的「文件 / 回收站」使用共享指示线。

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

默认由共享 CSS 给选中项画静态指示线。能力中心和其他 `SectionTabs` 用例、剪贴板「历史 / 分组」
以及开发事项视图通过 `useTabStrip` 在原有轨道上滑动指示线（180ms）。两种画法共用线宽与颜色。

在既有滑动轨道复用以下实现。

| 层 | 文件 | 职责 |
|---|---|---|
| 动画层（全局） | `src/components/ui/tab-strip.css` | `.ui-tab-pill[data-variant="underline"]` 的绘制、位移/尺寸过渡、`prefers-reduced-motion` 关闭过渡 |
| 测量层（全局） | `src/components/ui/useTabStrip.ts` | 量选中项几何 → 写 `--ui-tab-pill-{x,y,w,h}` → 挂 `data-tab-pill="ready"` |

静态指示线在完成测量前显示。轨道接入方式如下。

```tsx
const { stripRef, pillProps } = useTabStrip(activeId, { variant: "underline" });
<div ref={stripRef} role="tablist" aria-label="…"><span {...pillProps} /> …</div>
```

约束：

- **不假设等宽**：几何取自选中项真实 `offsetLeft/offsetWidth`，文字长短、图标有无、
  计数变化都不会错位；容器或项尺寸变化由 `ResizeObserver` 重测。
- 首帧在 `useLayoutEffect` 里同步定位（`visibility: hidden` 直到测量完成），不会有
  「从左上角滑入」的入场动画。
- 指示条在页签下层，使用 `pointer-events: none` 与 `aria-hidden`，由页签处理点击和焦点。
- 横向页签采用 `underline` 变体。既有 `raised`、`accent`、`seg` 参数继续兼容。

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
- `SectionTabs` 通过 `useTabStrip` 滑动指示线。`SectionNavigation` 在横向使用静态指示线，纵向使用侧栏选中面。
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

**今后新增页面必须优先使用 `SectionTabs` / `SectionNavigation`；无登记理由不得自行定义
页面级 Tab 样式。** 例外（分段控件、筛选器、工具栏按钮）按 §2 口诀判定并在
`docs/ui-themes/15-section-navigation.md` §9 登记审计结论。新增导航用例先读本规范与组件
测试（`SectionTabs.test.tsx` / `SectionNavigation.test.tsx`）确认键盘与 ARIA 契约。

## 8. 迁移记录（2026-11-22）

| 页面 | 迁移前 | 迁移后 |
|---|---|---|
| 能力中心 `CapabilityCenterPanel` | `.cap-tabs`/`.cap-tab`（白叠白） | `SectionTabs`（idPrefix `cap`） |
| Agent 接入 `AgentAccessSection`（复用同一 CSS 块） | `.cap-tabs`/`.cap-tab` | `SectionTabs`（idPrefix `agent-access`） |
| 项目中枢数据来源 `PlanningCenterPanel` | `seg-group.subtle` + `aria-pressed`（无面板关联） | `SectionTabs`（idPrefix `planning-source`，保留「数据来源」标签） |
| 项目中枢内部视图 `ProjectHubPanel` `.ph-tabs` | `role="tablist"` 但 panel 无关联 | `SectionTabs`（idPrefix `ph`，六个 `ph-view` 补 tabpanel 关联） |
| 工作空间一级 `ProjectWorkspacePanel` | `.ws-tab` 独立按钮样式 | `SectionNavigation`（保留 `navGroups`/`switchGroup`/布局按钮/加载指示） |
| 工作空间二级 `.ws-subtabs` | 自绘轨道 | `SectionNavigation size="sm"` |

## 9. 全局审计结论（2026-11-22）

以下为组件迁移的历史记录。当前桌面横向页签的选中样式见 §3。

审计范围：agents / clipboard / diagnostics / files / resource / tasks / vault / apps / collection /
history / collab / workbench。判定依据 §2 口诀；下表只列命中页面级或内容面板结构的条目，
纯筛选器 / 排序器 / 编辑器内部 Tab / 列表选中态不在此列（保持现状，不算碎片）。

### 9.1 已迁移（本次）

| 文件 | 迁移后 | 说明 |
|---|---|---|
| `capability/CapabilityCenterPanel.tsx` | SectionTabs | 五页签内容面板，ID 前缀 `cap` |
| `capability/AgentAccessSection.tsx` | SectionTabs | 复用同一 CSS 块，顺带收编，ID 前缀 `agent-access` |
| `roadmap/PlanningCenterPanel.tsx` | SectionTabs | 数据来源四面板（原 aria-pressed 分段），ID 前缀 `planning-source` |
| `roadmap/ProjectHubPanel.tsx` | SectionTabs | 六视图（原 ph-tabs），六个 ph-view 补 tabpanel 关联，ID 前缀 `ph` |
| `workbench/ProjectWorkspacePanel.tsx` | SectionNavigation | 一级模块 + 二级子模块（`size="sm"`），行为与既有 nav 测试完全兼容 |

### 9.2 待迁移（已登记，按优先级，后续任务各自带验收执行）

| 优先级 | 文件 | 现状 | 建议 |
|---|---|---|---|
| P1 | `agents/AgentPanel.tsx` 1037-1068 | `agents-rail-nav`，tablist+aria-selected 切 monitor/stats/onboard/access | 迁移 SectionTabs |
| P1 | `diagnostics/DiagnosticsCenterPanel.tsx` 1095-1125 | `diag-tabs`（seg-group）切 runtime/security/performance | 迁移 SectionTabs（与能力中心同型） |
| P1 | `collection/CollectionPanel.tsx` 42-70 | seg-group 切 inbox/shelf/notes 子页 | 迁移 SectionTabs |
| P2 | `collab/CollabPanel.tsx` 468-487 | seg-group subtle 切需求/Bug/方案/可视化（aria-pressed 语义不符） | 迁移 SectionTabs 并修正语义 |
| P2 | `clipboard/ClipboardWorkspace.tsx` 1608-1631 | `clip-side-sections` 侧栏切历史/分组 | 迁移 SectionTabs；2026-11-24 已接入全局指示条（§3.4），轨道仍是侧栏两列 + 计数徽标，迁移前需让 SectionTabs 支持尾部计数 |
| P2 | `resource/ResourceManagementPanel.tsx` 288-313 | 垂直栏 + 完整 roving 键盘 | 迁移 SectionTabs 前需评估垂直布局支持（当前组件为横向轨道） |
| P3 | `files/FilesWorkspacePanel.tsx` 2032-2050 | `fw-source-switch` 文件/回收站整页切换 | 可迁移；也可按「源切换」保留 |

### 9.3 必须保持现状（含理由）

- `workbench/WorkbenchShell.tsx` `wb-nav`：nav + aria-current 已符合导航语义，但含拖拽排序、
  固定入口、计数与操作区，结构特殊，不收编通用组件。
- `PlanningWorkspace` 视图条（`planning-view-bar`）：内容级工具栏，刻意与一级目录切换区分层级。
- `ProjectHubPanel` 内 `summary/edit`、`intent/template/manual` 模式切换：分段控件语义。
- 全部 `seg-group` 筛选/排序/分段（AgentStatsView、TasksPanel、TaskItem 编辑器、TaskAnalyticsPanel、
  HistoryPanel、AppsPanel、PerformanceSection、ProcessDiagnostics、CollectionRail 等）：筛选器语义。
- 编辑器/对话框内部 Tab：FilePane `fw-pane-tabbar`、ClipboardItemDetail `clip-view-tabs`、
  PrototypePageManager、VisualViewer、VaultPanel（解锁模式 + Dialog 页签）。
- 列表选中态（FileList、RecycleWorkspaceView、comic/novel 行、NovelManuscriptPanel 章节、
  TaskItem aria-current）：非导航语义。

迁移任一待迁移项时：先跑该面板既有测试，迁移后按 §7 治理规则登记到 §9.1。

## 10. 横向 tab 动画抽全局（2026-11-24）

以下记录首次落地滑动指示条时的变体。2026-12-06 起横向页签使用 §3.4 的 `underline`。

| 项 | 结果 |
|---|---|
| 新增全局动画层 | `src/components/ui/tab-strip.css`（`.ui-tab-pill`，180ms 位移/尺寸过渡 + reduced-motion 关过渡） |
| 新增全局测量层 | `src/components/ui/useTabStrip.ts`（测量选中项 → 写 `--ui-tab-pill-{x,y,w,h}` → 挂 `data-tab-pill="ready"`；`ResizeObserver` 重测；无选中项时摘标记） |
| 自动获得动画 | `SectionTabs`（variant `raised`）→ 能力中心、Agent 接入、项目中枢数据来源、项目中枢内部视图四个面板全部生效；轨道加 `data-nav-kind="tabs"` 与选中态收口规则 |
| 主动接入 | 剪贴板侧栏「历史 / 分组」（variant `accent`）；页面 CSS 删除私有 `.clip-side-indicator` 与 `--clip-tab-index` |
| 回归 | `useTabStrip.test.tsx`（几何注入验证等宽/不等宽、无选中项、enabled、变体 + CSS 结构守卫）；`SectionTabs.test.tsx` 增加指示条与选中态收口两例；`clipboard-page.nav.test.ts` 守卫「只有一套动画来源」 |
| 未动 | §9.2/§9.3 登记的 `seg-group` 与编辑器内部 Tab：语义不同，按 §2 口诀逐个迁移，本次不批量改 |

ADR 取舍：没有把指示条做成 `SectionTabs` 内部私有实现，而是独立 hook + CSS 双层，
原因是后续 `clip-side-sections` 这类「轨道外观不同但动画要一致」的用例必须能复用，
否则会重新长出第二套私有动画（本次之前的 `.clip-side-indicator` 就是例子）。


