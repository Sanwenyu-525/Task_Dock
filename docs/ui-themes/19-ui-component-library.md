# 19 · 公共组件库（分层、导出契约与使用规范）

> 状态：当前规范（2026-11-28 建立） · 适用：所有页面、工作空间、桌面窗口与微件
> 事实基线：源码 `main` @ `f416657`，本轮逐个读取组件文件确认；未修改任何 React 组件。
> 标注：**[源码]** 直接读源码确认；**[测试]** 有对应测试；**[待验证]** 本轮未运行验证。

## 1. 组件分层与边界

```mermaid
flowchart TD
    subgraph L1["基元层 src/components/ui"]
        A1["输入与表单<br/>Select / Combobox / NumberInput / SearchField / DatePicker / DateTimePicker / Checkbox / Switch"]
        A2["弹层与菜单<br/>Popover / DropdownMenu / Dialog / ConfirmDialog / Tooltip / PointerMenu / CalendarGrid"]
        A3["导航与状态<br/>SectionTabs / SectionNavigation / StatusBadge / EmptyState / CollapsibleSection"]
        A4["图标<br/>AgentIcon / PointerClickIcon / AppIcon"]
    end
    subgraph L2["外壳层 src/workbench"]
        B1["WorkbenchShell（窗口外壳，无 Props）"]
        B2["WorkspaceSplit（可拖分栏）"]
        B3["WorkbenchPageHeader / ThemeMenu / PresetMenu"]
    end
    subgraph L3["导航层 src/components/navigation"]
        C1["AppPicker（modal / page 双形态）"]
        C2["TargetMenu / WorkspaceLauncher"]
    end
    subgraph L4["微件层 src/components/widgets"]
        D1["WidgetCard / WidgetBody / WidgetLibrary / WidgetsPanel"]
    end
    subgraph L5["样式基元层（无 React 外壳）"]
        E1[".btn / .icon-btn / .field / .input-embedded / .search-box"]
        E2[".surface-card / .panel-block / .ui-dialog 族"]
        E3[".ui-page-frame / .ui-adaptive-grid / .ui-toolbar-row / .ui-content-pad"]
    end
    L1 --> L2
    L1 --> L3
    L1 --> L4
    L5 --> L1
    L5 --> L2
```

**边界原则**：基元只承担通用交互与视觉，不认识业务状态；外壳只做布局与窗口级交互；业务状态枚举、取数、持久化、过滤规则留在业务层。**[源码]**

## 2. 导出契约矩阵

| 类别 | 组件 | 统一导出（`ui/index.ts`） | Props 类型导出 | 备注 |
|---|---|---|---|---|
| 输入/表单 | `Select` | ✓ | `SelectProps` + `SelectOption` | — |
| | `Combobox` | ✓ | `ComboboxProps` | 复用 `SelectOption` |
| | `NumberInput` | ✓ | `NumberInputProps` | — |
| | `SearchField` | ✓ | `SearchFieldProps` + `SearchFieldSize` | — |
| | `DatePicker` | ✓ | `DatePickerProps` | — |
| | `DateTimePicker` | ✓ | `DateTimePickerProps` | — |
| | `Checkbox` / `Switch` | ✓ | `CheckboxProps` / `SwitchProps` | 同文件 `Toggle.tsx` |
| 弹层/菜单 | `Popover` | ✓ | `PopoverProps` | — |
| | `DropdownMenu` | ✓ | `DropdownMenuProps` + `DropdownMenuItem` | 含 `DropdownMenuTriggerProps` |
| | `Dialog` / `ConfirmDialog` | ✓ | `DialogProps` / `ConfirmDialogProps` | — |
| | `Tooltip` | ✓ | `TooltipProps` | 非全局提示层，见 §3 |
| | `TooltipLayer` | ✗ | — | 按路径引入，窗口入口挂一次 |
| | `PointerMenu` | ✗ | `PointerMenuProps` | 右键菜单，按路径引入 |
| | `CalendarGrid` | ✗ | `CalendarGridProps` | 日期族内部共用 |
| 导航 | `SectionTabs` | ✓ | `SectionTabsProps` + `SectionTabItem` | — |
| | `SectionNavigation` | ✓ | `SectionNavigationProps` + `SectionNavItem` | — |
| | `useTabStrip` | ✓ | `TabStripHandle` / `TabStripOptions` / `TabStripPillProps` / `TabStripVariant` | Hook |
| 状态/结构 | `StatusBadge` | ✓ | `StatusBadgeProps` + `StatusTone` | — |
| | `EmptyState` | ✓ | ✓ `EmptyStateProps`（2026-11-28 补导出） | 见 §5 规范 |
| | `CollapsibleSection` | ✓ | `CollapsibleSectionProps` | — |
| 图标 | `AgentIcon` | ✓ | `AgentIconProps` + `IconComponent` | — |
| | `PointerClickIcon` | ✓ | `PointerClickIconProps` | 仅导航注册表使用 |
| | `AppIcon` | ✗ | `AppIconProps` | 按路径引入 |
| Hook/基础设施 | `overlay.ts` | ✓（3 个 Hook） | — | `scrollIntoViewIfNeeded` 未进 index |
| | `radioGroup.ts` | ✓ | `useRovingRadioGroup` / `radioTabIndex` / `RovingRadioGroup` | roving tabindex + 方向键选中 |
| | `positioning.ts` | ✗ | 全部类型导出自模块 | 供 `Popover`/`PointerMenu` 使用 |

事实核查 **[源码]**：`index.ts` 共导出 **20 个组件 + 5 个 Hook 导出**（`useOverlayLayer` / `useFocusTrap` / `useFocusRestore` / `useTabStrip` / `useRovingRadioGroup`，另有 `radioTabIndex` 纯函数）；`PointerMenu`、`CalendarGrid`、`AppIcon`、`TooltipLayer` 未进入统一出口，属于「已实现但未统一导出」的现状，不等于不推荐使用。

## 3. 组件明细

### A. 输入与表单

#### Select
- 路径/导出：`src/components/ui/Select.tsx` · index ✓
- 职责：单选下拉，Select-Only Combobox 模式，焦点始终留在触发按钮，`aria-activedescendant` 指向高亮项。
- Props：`value: T | "" | null | undefined`、`options: readonly SelectOption<T>[]`（`value/label/disabled/icon/hint`）、`onChange(value: T)`、`placeholder`、`disabled`、`ariaLabel`、`id`、`className`、`triggerClassName`、`size: "sm" | "md"`、`align: "start" | "center" | "end" | "auto"`（默认 `start`）、`placement?: Placement`、`block?: boolean`、`menuMinWidth?: number`。
- 依赖：`Popover`、`overlayStack`、`positioning`。
- 适用：所有单选枚举（筛选、排序、设置项）。不适用：需要输入过滤（用 `Combobox`）、多选（无对应基元，需业务组合）。
- 重复实现：全仓 JSX 使用文件约 77 个；原生 `<select>` 仅剩 3 处历史残留（`ProjectHubPanel.tsx` L804/L819/L1019），属**待迁移**。**[源码]**

#### Combobox
- 路径/导出：`src/components/ui/Combobox.tsx` · index ✓
- 职责：可搜索下拉，与 `Select` 共享 `SelectOption` 与键盘契约。
- Props：`value`、`options`、`onChange`、`searchPlaceholder`、`emptyText`、`ariaLabel`、`id`、`disabled`、`className`、`size`、`filter(option, query)`、`placeholder`、`browse`（默认 `true`；`false` = 纯搜索模式）、`clearLabel`、`align`、`placement`。
- 适用：目标/应用选择、关联对象选择。不适用：纯文本搜索（用 `SearchField`）。
- 使用：约 7 个文件。

#### NumberInput
- 路径/导出：`src/components/ui/NumberInput.tsx` · index ✓
- 职责：数值输入，基于原生 `input[type=number]` 但隐藏系统步进箭头，自绘步进按钮。
- Props：`value: number`、`onChange(value: number)`、`min`、`max`、`step`、`disabled`、`id`、`className`、`inputClassName`、`ariaLabel`、`size`、`suffix`、`showSteppers`。
- 适用：设置项阈值、时长、容量。不适用：需要格式化展示的金额（无货币基元）。

#### SearchField
- 路径/导出：`src/components/ui/SearchField.tsx` · index ✓
- 职责：搜索输入视觉与交互，**不负责过滤/请求/防抖**。
- Props：`value`、`onChange(value: string)`、`placeholder`、`ariaLabel`（必填）、`clearLabel`、`icon`、`onClear`、`onKeyDown`、`disabled`、`autoFocus`、`size: "compact" | "default"`、`className`、`inputRef`。
- 适用：页面搜索、工具栏搜索；`size="compact"` + `className="ui-search--capsule"` 用于贴边胶囊面板。不适用：需要自动补全（用 `Combobox`）。
- 使用：约 26 个文件。

#### DatePicker / DateTimePicker
- 路径/导出：`src/components/ui/DatePicker.tsx`、`DateTimePicker.tsx` · index ✓
- 职责：纯日期 `YYYY-MM-DD`；日期时间 `YYYY-MM-DDTHH:mm`（本地时间，无秒无时区）。日历面板共用 `CalendarGrid`。
- Props：`DatePicker`：`value`、`onChange`、`placeholder`、`ariaLabel`、`disabled`、`clearable`、`size`、`className`。`DateTimePicker`：上述 + `onClear`、`id`、`minuteStep`。
- 数据语义（不可为美观破坏）：值格式固定；不截断既有秒；未触碰字段保持原值；非法值拒绝提交。纯函数在 `src/lib/datetime.ts`。
- 适用：截止日期、提醒时间。不适用：需要时区换算的业务（当前组件不处理时区）。

#### Checkbox / Switch
- 路径/导出：`src/components/ui/Toggle.tsx` · index ✓
- 职责：真实原生 `input`（视觉隐藏），Checkbox `role=checkbox`、Switch `role=switch`。
- Props：`checked`、`onChange(checked: boolean)`、`label`、`disabled`、`id`、`className`、`ariaLabel`。
- 适用：设置开关、列表多选。不适用：需要三态（无对应基元）。

### B. 弹层与菜单

#### Popover
- 路径/导出：`src/components/ui/Popover.tsx` · index ✓
- 职责：锚定式浮层，负责定位、翻转、边界收敛、外部点击关闭、Escape 交给全局栈；内容由调用方提供。
- Props（关键）：`open`、`onOpenChange`、`anchorRef`、`children`、`placement?`、`side?`、`alignment?`（`auto` 允许 start/end 切换）、`className`、`layer?: OverlayKind | null`（`null` = 不进 Escape 栈）、`widthMode?: PopoverWidthMode`（**新增**）、`matchWidth?`（**@deprecated**，等价 `widthMode="min-match"`）、`offsetPx`（默认 6）、`collisionPadding`（默认 8）、`minWidth/maxWidth/maxHeight`、`allowFlip`（默认 true）、`allowAlignmentFlip`、`role`、`ariaLabel`、`style`、`onKeyDown`、`restoreFocus`（默认 true）、`dismissOnOutsidePress`（默认 true）、`flipToSide`（默认 true）、`positionOverride`、`floatingRef`。
- 依赖：`@floating-ui/react`（只做定位）、`positioning.ts`、`overlay.ts`、`overlayStack`。
- 适用：所有锚定浮层。不适用：指针坐标锚定（用 `PointerMenu`）、模态（用 `Dialog`）。
- **源码与旧文档差异**：`09-component-api.md` §4 未记录 `widthMode`；`matchWidth` 的实际语义是「最小宽度匹配」，不是「严格等宽」。新代码写 `widthMode`。

#### DropdownMenu
- 路径/导出：`src/components/ui/DropdownMenu.tsx` · index ✓
- 职责：操作菜单（`role=menu` / `menuitem` / `menuitemradio`），支持普通项、单选组、分界线（`{ key, separator: true }`）。
- Props：`trigger(props: DropdownMenuTriggerProps)` 渲染函数（必须挂 `ref`）、`items: readonly DropdownMenuItem[]`、`menuLabel`、`placement`（旧接口）、`side` / `alignment`（默认 `bottom` + `end`）、`collisionPadding`、`maxHeight`、`flipToSide`、`widthMode`（默认 `content`）、`matchWidth?`（@deprecated）、`menuMinWidth`、`className`、`disabled`、`onOpenChange`。
- 适用：行内操作、排序/筛选菜单。不适用：右键坐标菜单（`PointerMenu`）、超过 2 级层级（自建子树需评估）。
- 使用：约 25 个文件。

#### Dialog / ConfirmDialog
- 路径/导出：`src/components/ui/Dialog.tsx` · index ✓
- 职责：模态弹窗与危险确认；遮罩吞点击，`useFocusTrap` 关焦点，关闭后焦点归还。
- Props：`open`、`onClose`、`title`、`children`、`footer`、`size: "sm"|"md"|"lg"`、`className`、`ariaLabel`、`dismissOnScrim`（默认 true，危险确认应关）、`panelClassName`。`ConfirmDialog`：`open`、`title`、`detail`、`confirmLabel`、`cancelLabel`、`danger`、`busy`、`onConfirm`、`onCancel`。
- 适用：不可恢复删除、权限授权、严重风险确认、图片预览、命令面板。不适用：可返回的编辑流程（按 `08-interaction-spec.md` §2.5 用页面内二级视图）。
- 重复实现：旧族 `.modal`（`AppPicker` / `WorkspaceLauncher`）仍存在，共用 `--dialog-*` 但未走 `Dialog`，属兼容现状；新代码不得再新增 `.modal` 变体。**[源码][测试]**

#### Tooltip / TooltipLayer
- 路径/导出：`Tooltip.tsx`（index ✓）、`TooltipLayer.tsx`（✗，按路径）
- 职责：`Tooltip` 是包裹式单点提示（内部复用 `Popover`，`layer={null}`）；`TooltipLayer` 是**全局单实例**事件委托层，控件只写 `data-tip`。
- 提示层规则：悬停延迟 `SHOW_DELAY = 350ms`；键盘聚焦立即显示；`data-tip` 优先，缺省回退 `aria-label`；`data-tip-skip` 退出回退；`data-tip-placement`（top/bottom/left/right）、`data-tip-offset`（0–64）、`data-tip-compact`、`data-tip-padding` 可按锚点调整；与原生 `title` 互斥；不抢焦点、不吞外部点击、不进 Escape 栈。
- 挂载点（5 处）：`src/App.tsx`、`src/workbench/WorkbenchShell.tsx`、捕获、通知、微件入口。**投屏工具栏不挂**，使用自带 `ProjectionTooltipLayer`。**[源码]**
- 使用：`<Tooltip>` JSX 直接使用 0 处（说明业务普遍走 `data-tip`）；`data-tip` 约 725 处 / 173 文件。**[源码]**

#### PointerMenu
- 路径/导出：`src/components/ui/PointerMenu.tsx` · index ✗（按路径引入）
- 职责：以指针坐标（`clientX/clientY`）为锚点的右键菜单：首帧同步测量、四边翻转/clamp、resize 重算、`useOverlayLayer`、外部点击关闭、菜单项键盘导航。
- Props：`open`、`x`、`y`、`label`、`onClose`、`className`（业务视觉类名）、`minWidth`、`maxWidth`、`maxHeight`、`trapFocus`（右键菜单默认 true；比例菜单必须 false）、`onKeyDown`、`children`。
- 适用：列表/图表右键菜单。已在 `FilesWorkspacePanel`、`RecycleWorkspaceView`、`ShelfContextMenu` 使用（3 个文件）。
- 不适用：锚定在按钮上的菜单（用 `DropdownMenu`）。

#### CalendarGrid
- 路径/导出：`src/components/ui/CalendarGrid.tsx` · index ✗
- 职责：月份头 + 周标题 + 七列日期 + 键盘导航；只处理 `YYYY-MM` / `YYYY-MM-DD`，不涉及时区与提交语义。
- Props：`viewYM`、`onViewYMChange`、`focusIso`、`onFocusIsoChange`、`selectedIso?`、`onSelect`、`ariaLabel?`。
- 使用：仅 `DatePicker` / `DateTimePicker` 内部复用；业务不应直接使用。

### C. 导航

#### SectionTabs
- 路径/导出：`src/components/ui/SectionTabs.tsx` · index ✓
- 职责：页面内容面板切换（WAI-ARIA Tabs，自动激活），选中块由全局 `useTabStrip` 绘制。
- Props：`items: readonly SectionTabItem<T>[]`（`id/label/icon?/disabled?`）、`activeId`、`onChange`、`"aria-label"`、`idPrefix`（稳定 ID 基：`${idPrefix}-tab-${id}` / `${idPrefix}-panel-${id}`）、`size`、`className`。
- 适用：页面内同层内容面板。不适用：模块/页面导航（`SectionNavigation`）、分段控件（筛选器语义）。
- 使用：4 个文件（能力中心、Agent 接入、项目中枢、项目工作台等已迁移页面）。

#### SectionNavigation
- 路径/导出：`src/components/ui/SectionNavigation.tsx` · index ✓
- 职责：模块/页面级导航（`<nav>` + `aria-current="page"`），支持 `orientation: "horizontal" | "vertical"`。
- Props：`items: readonly SectionNavItem<T>[]`、`activeId`、`onSelect`、`"aria-label"`、`size`、`orientation`（默认横向）、`className`。
- 适用：工作空间一级导航、沉浸模式侧栏。不适用：内容面板切换（`SectionTabs`）。

#### useTabStrip
- 路径/导出：`src/components/ui/useTabStrip.ts` · index ✓
- 职责：横向 tab 选中块的滑动动画与 pill 尺寸计算；`SectionTabs` 内部使用，页面不要自绘滑动选中块。

### D. 状态与结构

#### StatusBadge
- 路径/导出：`src/components/ui/StatusBadge.tsx` · index ✓
- 职责：状态徽标，只负责语义色/尺寸/图标，不负责业务状态映射。
- Props：`tone: "neutral" | "info" | "success" | "warning" | "danger"`、`size: "sm" | "md"`、`icon`、`children`、`className`、`dataTip`。
- 适用：Agent 健康、规划状态、收集箱状态。状态 → tone 的映射必须留在业务组件。

#### EmptyState
- 路径/导出：`src/components/ui/EmptyState.tsx` · index ✓
- 职责：空态基元：图标 + 标题 + 说明 + 可选动作；`framed` 区分「添加类空态」与「筛选为空」。
- Props（未导出的 `EmptyStateProps`）：`title?`、`hint?`、`icon?`、`action?`、`framed?`、`titleAs?: "div" | "h3"`、`className?`。
- 使用：约 45 个文件（使用最广的结构基元之一）。
- 不适用：错误态（错误应有 `role=alert` 与重试动作，不要套空态）。

#### CollapsibleSection
- 路径/导出：`src/components/ui/CollapsibleSection.tsx` · index ✓
- 职责：可折叠分组外壳（标题行 + 描述 + 徽标 + 右侧操作区 + 内容）。
- Props：`title`、`icon`、`description`、`badge`、`actions`、`expanded`（受控优先）、`defaultExpanded`、`onExpandedChange`、`disabled`、`id`、`className`、`children`。
- 持久化约定：组件不写 localStorage；跨会话记忆由调用方用 `src/lib/collapsibleState.ts`，键用稳定英文 ID。
- 适用：设置分组、低频大区块渐进披露。不适用：单条列表项内联展开。

### E. 图标

| 组件 | 路径/导出 | Props | 约束 |
|---|---|---|---|
| `AgentIcon` | `AgentIcon.tsx` · index ✓ | `size`（默认 18）、`strokeWidth`（默认 1.75）、`className`、`style`、`aria-hidden`（默认 true） | 表示 Agent 的位置只用它，禁止复制 SVG |
| `PointerClickIcon` | `PointerClickIcon.tsx` · index ✓ | 同上 | 仅用于「行动」导航入口；由 `navigationRegistry` 引用 |
| `AppIcon` | `AppIcon.tsx` · index ✗ | `targetId?`、`appKey?`、`exePath?`、`name`（必填）、`size?`、`enabled?`、`className?` | 统一应用图标解析，不要在页面里自取 exe 图标 |

### F. 工作台外壳（`src/workbench/`）

| 组件 | 路径/导出 | 职责 | Props | 备注 |
|---|---|---|---|---|
| `WorkbenchShell` | `WorkbenchShell.tsx` · default | 窗口外壳：标题栏、导航轨、路由槽、右侧详情宿主、窗口控制 | **无 Props**，读 store 与路由 | 页面不要复制外壳结构 |
| `WorkspaceSplit` | `WorkspaceSplit.tsx` · 具名 + default | 可拖分栏（左筛选/导航 + 主区），宽度记忆、窄容器上下分区 | `id`（持久化键）、`sidebar: ReactNode \| null`、`sidebarLabel`、`children`、`defaultWidth=236`、`minWidth=200`、`maxWidth=340` | 键 `taskdock.workspace.split.<id>`；拖拽只更新草稿，终止时才写 |
| `WorkbenchPageHeader` | `WorkbenchPageHeader.tsx` · default | 页面标题区（图标 + 标题 + 副标题 + meta + 动作） | 本地 `Props`（未导出）：`icon: IconComponent`、`title`、`subtitle?`、`meta?`、`actions?` | 每页唯一标题 |
| `WorkbenchThemeMenu` | `WorkbenchThemeMenu.tsx` · default | 顶栏明暗/主题入口 | 无 Props | 外壳内部使用 |
| `WorkbenchPresetMenu` | `WorkbenchPresetMenu.tsx` · default | 顶栏预设/材质入口 | 无 Props | 外壳内部使用 |
| `WorkbenchToolbarMore` / `WorkbenchWindowControls` | 同目录 | 顶栏「更多」与窗口控制 | 内部 Props | 外壳内部使用，页面不得自绘 |

### G. 应用导航（`src/components/navigation/`）

| 组件 | 路径/导出 | 职责 | Props（实际） | 备注 |
|---|---|---|---|---|
| `AppPicker` | `AppPicker.tsx` · default | 应用/窗口选择器，支持关联任务、独立配置、`variant: "modal" \| "page"` | 本地 `Props`（未导出）：`taskId?`、`windowLink?`、`onSelect?`、`standalone?`、`variant?`（默认 modal）、`onClose` | page 形态无遮罩、无焦点陷阱，遵循 Modal-free 规则 |
| `TargetMenu` | `TargetMenu.tsx` · default + `TargetTypeIcon` / `TargetAvatar` | 关联目标快捷菜单 | 本地 `Props`：`links`、`onNavigate`、`onClose`、`onOpenAll?` | 自建 `role=menu`，键盘索引必须与 DOM 顺序一致 |
| `WorkspaceLauncher` | `WorkspaceLauncher.tsx` · default | 工作空间快速启动器 | 无 Props | 使用旧族 `.modal`：与 `--dialog-*` 同源 |

### H. 微件（`src/components/widgets/`）

| 组件 | 路径/导出 | 职责 | Props（实际） |
|---|---|---|---|
| `WidgetCard` | `WidgetCard.tsx` · `WidgetCardProps` 导出 | 微件卡片：拖拽排序、桌面开关、尺寸、配置入口 | `item`、`index`、`total`、`sources`、`dragging`、`draggingId`、`desktopRuntime?`、`configInRail?`、`onConfigure?`、`selected?`、`onMoveBy`、`onDisable`、`onDesktop`、`onTopmost`、`onSize`、`onConfig`、`onResetPosition`、`onRetryDesktop`、`onDragStart`、`onDragEnd`、`onDropOn` |
| `WidgetBody` | `WidgetBody.tsx` · default | 微件内容区（按 item 类型渲染） | 内联类型：`{ item: WidgetItem; sources: WidgetSources }`，未导出类型 |
| `WidgetLibrary` | `WidgetLibrary.tsx` · `WidgetLibraryProps` 导出 | 微件库（可添加项） | `widgets`、`sources?`、`onAdd`、`onAddToDesktop` |
| `WidgetsPanel` | `WidgetsPanel.tsx` · `WidgetsPanelProps` 导出 | 微件页容器（store 读写、桌面桥接） | `sources?` |

## 4. 使用热度与重复实现（实测）

> 统计方式：在 `src/` 非测试、非 `components/ui/` 的 TS/TSX 中匹配 `<Component` JSX 标签，一个文件计一次；用于排序复用优先级，不代表精确调用次数。**[源码]**

| 组件 | 使用文件 | 组件 | 使用文件 |
|---|---|---|---|
| `Select` | 77 | `Combobox` | 7 |
| `EmptyState` | 45 | `Popover` | 6 |
| `ConfirmDialog` | 44 | `SectionTabs` | 4 |
| `Dialog` | 35 | `AppIcon` | 4 |
| `SearchField` | 26 | `PointerMenu` | 3 |
| `Switch` | 26 | `DateTimePicker` | 3 |
| `DropdownMenu` | 25 | `CollapsibleSection` | 3 |
| `StatusBadge` | 19 | `DatePicker` | 2 |
| `Checkbox` | 14 | `SectionNavigation` | 2 |
| `NumberInput` | 11 | `Tooltip` | 0（走 `data-tip`） |
| `AgentIcon` | 11 | `CalendarGrid` | 0（日期族内部） |

**重复/遗留实现清单**：

1. 原生 `<select>` 3 处（`components/roadmap/ProjectHubPanel.tsx`），违反「禁止原生 select」条款，待迁移。
2. 旧族 `.modal` 2 处（`AppPicker`、`WorkspaceLauncher`），共用 `--dialog-*` 但未走 `Dialog`。
3. 自建 `role="menu"` 11 处 / 5 文件：`FilesWorkspacePanel`、`RecycleWorkspaceView`、`ProjectionMoreMenu`、`TargetMenu`、`ShelfContextMenu`。其中前两者与 `ShelfContextMenu` 已用 `PointerMenu` 作为定位/交互基元，只是视觉与内容自定义；`ProjectionMoreMenu` 是贴边工具栏的保留特殊实现。
4. 提示：`data-tip` 约 725 处，`Tooltip` 组件 0 处直接使用，说明统一提示层策略已落地；原生 `title` 仍大量存在（632 处），其中大部分是截断文案提示（允许），但不是「控件提示」的合规用法，抽查时需区分。

## 5. 组件开发与接入规范

### 5.1 统一导出

1. 新公共组件必须从 `src/components/ui/index.ts` 导出（具名或 default as），调用方只从 `../components/ui` 引入；**不允许页面跨目录直接引 `ui/内部文件`**。
   - 2026-11-28 起由架构守卫 `UI-IMPORT-001`（report 模式）扫描；首次扫描发现 **152 处 / 104 个文件**直接路径引用（含 `../ui/...` 相对路径，不只是 `components/ui/...` 字面串）；首批迁移 10 个调用方后为 **119 处 / 94 个文件**，按文件批次继续迁移，存量清零前不升级 stage。
2. 仅在「基元的使用者只有另一个基元」时才可不导出（如 `CalendarGrid` 只服务日期族）；`PointerMenu` / `AppIcon` / `TooltipLayer` 属于历史现状，新代码优先走统一出口，若必须按路径引入需在 PR 说明。
3. 目录内文件名与组件名一致；同族组件放同一文件（`Toggle.tsx`、`Dialog.tsx`）。

### 5.2 Props 类型

1. 公共组件必须导出 `XxxProps`；`EmptyStateProps` 已于 2026-11-28 补 `export` 并从 `ui/index.ts` 导出，其余组件维持同级约定。
2. 泛型组件（`Select<T>` / `Combobox<T>` / `SectionTabs<T>`）必须把 `T extends string` 传给 item 类型与回调。
3. 新增 prop 必须有默认值并保持旧调用行为；破坏性改名走「旧 prop 标记 `@deprecated` + 新 prop 双写一个版本」再删除（示例：`matchWidth` → `widthMode`）。
4. 不允许把业务状态枚举塞进基元 Props（如 `tone` 只能取五种语义 tone，业务状态映射在业务层）。

### 5.3 Hook 导出

- 弹层/焦点类 Hook 从 `ui` 出口导出（`useOverlayLayer` / `useFocusTrap` / `useFocusRestore`）；`scrollIntoViewIfNeeded` 目前只在模块内导出，需要时按路径引入并说明。
- 导航键盘 Hook（`useRovingRadioGroup`、`radioTabIndex`）已导出；`sectionNavKeyboard.ts` 是内部纯函数，仅供 `SectionNavigation` 使用。

### 5.4 组件测试规范

1. 新公共组件必须至少覆盖：结构、ARIA、禁用态、`sm/md` 尺寸、明暗或主题 Token 取值。
2. 弹层类必须覆盖：定位（边界/翻转）、Escape 只关一层、焦点进入与归还、外部点击关闭。
3. 导航类必须覆盖键盘契约（方向键、Home/End、Tab 不被劫持）。
4. 现有 20 个测试文件；**缺口**：`Dialog/ConfirmDialog`、`EmptyState`、`NumberInput`、`Checkbox/Switch`、`Tooltip`、`CalendarGrid` 没有独立测试文件（部分行为被 `Popover.dialog.test.tsx` / `overlayEscape.test.tsx` 间接覆盖）。**[源码]**

### 5.5 新组件注册与接入

1. 先查 `ui/index.ts` 与本节分组表：能扩展 Props 就不复制新组件。
2. 需要新基元时，同时提交：组件文件 + Props 导出 + index 导出 + 最小测试 + 本文 §3 条目 + 使用示例。
3. 需要新业务外壳时，放对应业务目录，不进 `ui/`；外壳不得复制 `WorkbenchShell` 的窗口结构。
4. 组件引入的样式：结构写 `src/styles-ui/` 对应功能域文件（`@layer ui`），新增同类组件并入现有功能文件，不另开单组件 CSS；默认视觉写 `styles-components.css`（`@layer components`），不要在组件内写内联 hex。
5. 更新本文「使用热度」与重复实现清单，避免下一轮 Agent 再发现一遍。

### 5.6 向后兼容策略

- 公开契约：`ui/index.ts` 导出名、Props 字段、`role`/`aria-*` 语义、稳定 `className`（`.ui-*`）属于兼容范围。
- 删除/改名必须走两版：先 `@deprecated` 保留旧字段并映射新字段，下一版本再移除；旧页面在迁移前不得因基元升级而改变布局。
- 视觉精修不得改动业务逻辑、状态语义与测试选择器（`AGENT_SKILL_ROUTING.md` §3）。

## 6. 源码与旧文档的差异（必须按源码）

| 旧文档说法 | 源码实际 | 处理 |
|---|---|---|
| `09-component-api.md` §4：`Popover` 用 `matchWidth` | 新增 `widthMode`，`matchWidth` 标记 `@deprecated` | 新代码写 `widthMode` |
| `09` §1：Select 用 `menuMinWidth` 作为宽度策略 | 默认策略是**严格等于触发宽度**（exact-match），`menuMinWidth` 仅特殊场景 | 不要靠 `menuMinWidth` 拉宽菜单 |
| `09` §3：DropdownMenu 未提 `widthMode` | 默认 `content`（按内容自然宽） | 需要等宽时显式 `exact-match` |
| `08` §1：`EmptyState` 不在基元清单 | 实际已导出且使用 45 个文件 | 以本文清单为准 |

## 7. 变更记录

- 2026-11-28：建立本文；核实 22 个组件文件 / 20 个统一导出 + 5 个 Hook、Props 实际字段、使用热度、4 类重复/遗留实现与 6 个测试缺口；登记 4 处旧文档与源码差异。
- 2026-11-28（后续）：补导出 `EmptyStateProps`，§2 矩阵与 §5.2 同步。
