# 19 · 公共组件库（分层、导出契约与使用规范）

> 状态：当前规范（2026-11-28 建立，2026-11-29 复核） · 适用：所有页面、工作空间、桌面窗口与微件
> 事实基线：当前工作树源码（HEAD `7be3e5e`），2026-11-29 重新逐个读取组件文件与测试确认；未修改任何 React 组件。
> 标注：**[源码]** 直接读源码确认；**[测试]** 有对应测试；**[待验证]** 本轮未运行验证。

## 1. 组件分层与边界

```mermaid
flowchart TD
    subgraph L1["基元层 src/components/ui"]
        A1["输入与表单<br/>Select / Combobox / NumberInput / SearchField / DatePicker / DateTimePicker / Checkbox / Switch"]
        A2["弹层与菜单<br/>Popover / DropdownMenu / SplitButton / Dialog / ConfirmDialog / Tooltip / PointerMenu / CalendarGrid"]
        A3["导航与状态<br/>SectionTabs / SectionNavigation / StatusBadge / EmptyState / WorkspaceState / CollapsibleSection"]
        A4["图标<br/>AgentIcon / NavIcons（6） / PointerClickIcon / AppIcon"]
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
| | `SplitButton` | ✓ | `SplitButtonProps` + `SplitButtonVariant` + `SplitButtonSize` | 主操作 + 菜单，内部复用 `DropdownMenu` |
| | `Dialog` / `ConfirmDialog` | ✓ | `DialogProps` / `ConfirmDialogProps` | — |
| | `Tooltip` | ✓ | `TooltipProps` | 非全局提示层，见 §3 |
| | `TooltipLayer` | ✗ | — | 按路径引入，窗口入口挂一次 |
| | `PointerMenu` | ✗ | `PointerMenuProps` | 右键菜单，按路径引入 |
| | `CalendarGrid` | ✗ | `CalendarGridProps` | 日期族内部共用 |
| 导航 | `SectionTabs` | ✓ | `SectionTabsProps` + `SectionTabItem` | — |
| | `SectionNavigation` | ✓ | `SectionNavigationProps` + `SectionNavItem` | — |
| | `useTabStrip` | ✓ | `TabStripHandle` / `TabStripOptions` / `TabStripPillProps` / `TabStripVariant` | Hook |
| 状态/结构 | `StatusBadge` | ✓ | `StatusBadgeProps` + `StatusTone` | — |
| | `EmptyState` | ✓ | `EmptyStateProps` | 页面级空态，见 §3.D |
| | `WorkspaceState` | ✓ | `WorkspaceStateProps` + `WorkspaceStateKind` | 状态分类 + 行内密度，见 §3.D |
| | `CollapsibleSection` | ✓ | `CollapsibleSectionProps` | — |
| | `InlineDisclosure` | ✓ | `InlineDisclosureProps` | — |
| 页面结构 | `PageHeader` | ✓ | `PageHeaderProps` | 页面唯一主标题 + 主/次操作 |
| | `WorkspacePanel` | ✓ | `WorkspacePanelProps` + `WorkspacePanelState` | 业务页面面板壳：标题/工具栏/三态 |
| | `DataCard` | ✓ | `DataCardProps` + `DataCardTone` | 指标卡，见 §3.D |
| 图标 | `AgentIcon` | ✓ | `AgentIconProps` + `IconComponent` | 六边形 + 四角星芒；全局 Agent 唯一图标 |
| | `NavIcons`（6 枚具名图标） | ✓ | `NavIconProps` | 七枚导航图标中的六枚，见 §3.E |
| | `PointerClickIcon` | ✓ | `PointerClickIconProps` | 仅导航注册表使用 |
| | `AppIcon` | ✗ | `AppIconProps` | 按路径引入 |
| Hook/基础设施 | `overlay.ts` | ✓（3 个 Hook） | — | `scrollIntoViewIfNeeded` 未进 index |
| | `radioGroup.ts` | ✓ | `useRovingRadioGroup` / `radioTabIndex` / `RovingRadioGroup` | roving tabindex + 方向键选中 |
| | `positioning.ts` | ✗ | 全部类型导出自模块 | 供 `Popover`/`PointerMenu` 使用 |

事实核查（2026-11-29 以 `ui/index.ts` 为唯一公开出口重新统计）**[源码]**：

| 口径 | 数量 | 明细 |
|---|---|---|
| 值导出（可运行时引用） | **37** | 31 个 React 组件 + 5 个 Hook + 1 个纯函数 |
| 类型导出 | **44** | 各组件 `XxxProps`、枚举/联合类型与 Hook 类型（含 `NavIconProps`） |
| 源码模块 | **34** | 含 `index.ts`；28 个 `.tsx`，其中 24 个公开组件模块（`Dialog.tsx` 含 2 个、`Toggle.tsx` 含 2 个、`NavIcons.tsx` 含 6 个）、4 个未进统一出口 |
| React 组件名 | **35** | 公开 31 + 内部 4（`AppIcon` / `CalendarGrid` / `PointerMenu` / `TooltipLayer`） |
| Hook | **5** | `useOverlayLayer` / `useFocusTrap` / `useFocusRestore` / `useTabStrip` / `useRovingRadioGroup` |
| 纯函数 | **1（公开）** | `radioTabIndex`；`positioning.ts`、`sectionNavKeyboard.ts` 的函数只在模块内导出，属内部契约 |
| 历史实现未进统一出口 | **4 个组件 + 3 个模块级工具** | 组件见上行；`positioning.ts`、`overlay.ts` 的 `scrollIntoViewIfNeeded` / `focusableWithin` / `findOverlayPortal`、`sectionNavKeyboard.ts` 按路径引入 |

`PointerMenu`、`CalendarGrid`、`AppIcon`、`TooltipLayer` 未进入统一出口，属于「已实现但未统一导出」的现状，不等于不推荐使用。`EmptyStateProps` 已导出（`src/components/ui/EmptyState.tsx` L13 + `index.ts` L5）。

## 3. 组件明细

### A. 输入与表单

#### Select
- 路径/导出：`src/components/ui/Select.tsx` · index ✓
- 职责：单选下拉，Select-Only Combobox 模式，焦点始终留在触发按钮，`aria-activedescendant` 指向高亮项。
- Props：`value: T | "" | null | undefined`、`options: readonly SelectOption<T>[]`（`value/label/disabled/icon/hint/group`）、`onChange(value: T)`、`placeholder`、`disabled`、`ariaLabel`、`id`、`className`、`triggerClassName`、`size: "sm" | "md"`、`appearance: "classic" | "island" | "chips"`（默认 `classic`，2026-12-18 视觉选型四案，见 [26](26-visual-variant-decisions-20261218.md)）、`align: "start" | "center" | "end" | "auto"`（默认 `start`；`chips` 未显式指定时居中于触发器下方）、`placement?: Placement`、`block?: boolean`、`menuMinWidth?: number`。
- 依赖：`Popover`、`overlayStack`、`positioning`。
- 适用：所有单选枚举（筛选、排序、设置项）。不适用：需要输入过滤（用 `Combobox`）、多选（无对应基元，需业务组合）。
- 重复实现：全仓 JSX 使用文件约 77 个；原生 `<select>` 现存 **0 处**（最后 3 处随 `ProjectHubPanel.tsx` 于 [ADR-0027](../adr/0027-project-workspace-single-lifecycle-entry.md) 退役删除，2026-12-01）。**[源码]**

#### Combobox
- 路径/导出：`src/components/ui/Combobox.tsx` · index ✓
- 职责：可搜索下拉，与 `Select` 共享 `SelectOption` 与键盘契约。
- Props：`value`、`options`、`onChange`、`searchPlaceholder`、`emptyText`、`ariaLabel`、`id`、`disabled`、`className`、`size`、`filter(option, query)`、`placeholder`、`browse`（默认 `true`；`false` = 纯搜索模式）、`clearLabel`、`align`、`placement`、`pageSize`、`appearance: "classic" | "command"`（默认 `classic`；`command` = 搜索分组：按 `SelectOption.group` 分组小标题 + 高亮强调条 + 底部计数栏）。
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
- Props：`trigger(props: DropdownMenuTriggerProps)` 渲染函数（必须挂 `ref`）、`items: readonly DropdownMenuItem[]`、`menuLabel`、`placement`（旧接口）、`side` / `alignment`（默认 `bottom` + `end`）、`collisionPadding`、`maxHeight`、`flipToSide`、`widthMode`（默认 `content`）、`matchWidth?`（@deprecated）、`menuMinWidth`、`appearance: "classic" | "island" | "grid"`（默认 `classic`；2026-12-18 视觉选型：`island` 浮岛双行、`grid` 图标磁贴面板，见 [26](26-visual-variant-decisions-20261218.md)）、`className`、`disabled`、`onOpenChange`。
- 适用：行内操作、排序/筛选菜单。不适用：右键坐标菜单（`PointerMenu`）、超过 2 级层级（自建子树需评估）。
- 使用：约 25 个文件。

#### SplitButton
- 路径/导出：`src/components/ui/SplitButton.tsx` · index ✓（`SplitButtonProps` / `SplitButtonVariant` / `SplitButtonSize`）
- 职责：全局「快捷 + 更多菜单」分裂按钮——左段执行主操作，右段独立展开菜单。两段共享一个外轮廓（左段去右圆角、右段去左圆角 + 1px 分隔线），避免页面拼两个飘开的按钮。
- Props（真实，2026-11-29 核对）：`label: string`（左段文案）、`icon?`、`onQuickAction(): void`、`quickAriaLabel?`（缺省用 `label`）、`quickTip?`、`disabled?`、`busy?`（busy 时替换为 `Loader2` 且主按钮禁用）、`menuItems: readonly DropdownMenuItem[]`、`menuAriaLabel: string`（必填）、`menuLabel?`、`menuTip?`、`menuPlacement?`（默认 `"bottom-start"`）、`menuSide?` / `menuAlignment?` / `menuMinWidth?`（透传 `DropdownMenu`）、`variant?: "primary" | "secondary"`（默认 `secondary`）、`size?: "sm" | "md"`（默认 `sm`）、`className?`（外层容器附加类）、`labelClassName?`（左段文案类，窄容器可只留图标）。
- 依赖：`DropdownMenu`（菜单语义、定位、键盘、Escape 全由它负责）+ `positioning.ts` 的 `PopupSide` / `PopupAlignment` 类型；`lucide-react` 的 `ChevronDown` / `Loader2`。
- ARIA：外层 `role="group"`，`aria-label="{label}：快捷操作与更多方式"`；左段 `aria-label={quickAriaLabel ?? label}`；右段 `aria-haspopup="menu"` + `aria-expanded` + `aria-label={menuAriaLabel}`。
- 样式归属：结构类 `.split-btn` / `.split-btn__main` / `.split-btn__caret` 与 `primary` 分隔线在 `src/styles-components.css` 的 `@layer components`；两段复用 `.btn` / `sm` / `primary` 基类，不新造按钮皮肤。页面只允许通过 `className` / `labelClassName` 做宽度与隐藏策略（如 `ShelfToolbar`），不得改分割外观。
- 适用：工具栏「添加 / 新建」这类主操作 + 变体菜单（文件工作区「新建文件夹」、暂存架「添加」）。不适用：只有单一动作（用 `.btn`）、纯菜单触发器（用 `DropdownMenu`）、危险操作确认（用 `ConfirmDialog`）。
- 真实使用（2 个文件 / 5 处 JSX）：`src/components/files/FilesWorkspacePanel.tsx`（按路径 `../ui/SplitButton` 引入，属未迁移的直接路径引用）、`src/components/shelf/ShelfToolbar.tsx`（从 `../ui` 统一出口引入）。测试：`src/components/ui/SplitButton.test.tsx`（3 例：两段互不替代、`disabled` 时菜单仍可开、`primary`/`md` 类落在外轮廓）。**[源码][测试]**

#### Dialog / ConfirmDialog
- 路径/导出：`src/components/ui/Dialog.tsx` · index ✓
- 职责：模态弹窗与危险确认；遮罩吞点击，`useFocusTrap` 关焦点，关闭后焦点归还。
- Props：`open`、`onClose`、`title`、`children`、`footer`、`size: "sm"|"md"|"lg"`、`className`、`ariaLabel`、`dismissOnScrim`（默认 true，危险确认应关）、`panelClassName`、`header`（自定义头部内容，替换默认标题文本；关闭按钮、焦点陷阱、Escape 仍由 Dialog 负责）、`headerAside`（关闭按钮左侧的头部附加信息，如文件序号）。`ConfirmDialog`：`open`、`title`、`detail`、`confirmLabel`、`cancelLabel`、`danger`、`busy`、`onConfirm`、`onCancel`。`PromptDialog`（2026-12-18 视觉选型 D 命令输入对话框，A 经典居中确认即 Dialog / ConfirmDialog 默认样式）：`open`、`title`、`description?`、`icon?`、`defaultValue?`、`placeholder?`、`maxLength?`、`confirmLabel?`、`cancelLabel?`、`inputLabel?`、`onConfirm(value)`、`onCancel`；打开即全选默认值，Enter 提交、Esc 取消，聚焦环只由外层 `.ui-prompt-field` 画一次。
- 头部插槽为向后兼容扩展（2026-12-05）：未传 `header` / `headerAside` 时 DOM 与样式保持旧版；调用方不得复制 Dialog 只为实现自定义头部，也不得移除 `aria-label`（视觉标题被替换时仍要显式传入）。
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
- Props：`open`、`x`、`y`、`label`、`onClose`、`className`（业务视觉类名）、`appearance: "classic" | "context"`（默认 `classic` 沿用业务类名；`context` 内置右键上下文外观：白底 1px 描边 + 单行项 + 危险项，2026-12-18 视觉选型 C）、`minWidth`、`maxWidth`、`maxHeight`、`trapFocus`（右键菜单默认 true；比例菜单必须 false）、`onKeyDown`、`children`。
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
- 职责：页面内容面板切换（WAI-ARIA Tabs，自动激活），选中线由全局 `useTabStrip` 绘制，见 [横向页签规范](15-section-navigation.md#31-横向页签选中样式)。
- Props：`items: readonly SectionTabItem<T>[]`（`id/label/icon?/disabled?`）、`activeId`、`onChange`、`"aria-label"`、`idPrefix`（稳定 ID 基：`${idPrefix}-tab-${id}` / `${idPrefix}-panel-${id}`）、`size`、`className`。
- 适用：页面内同层内容面板。不适用：模块/页面导航（`SectionNavigation`）、分段控件（筛选器语义）。
- 使用：能力中心、Agent 接入、项目工作空间的「项目管理」等已迁移页面。

#### SectionNavigation
- 路径/导出：`src/components/ui/SectionNavigation.tsx` · index ✓
- 职责：模块/页面级导航（`<nav>` + `aria-current="page"`），支持 `orientation: "horizontal" | "vertical"`。
- Props：`items: readonly SectionNavItem<T>[]`、`activeId`、`onSelect`、`"aria-label"`、`size`、`orientation`（默认横向）、`className`。
- 适用：工作空间一级导航、沉浸模式侧栏。不适用：内容面板切换（`SectionTabs`）。

#### useTabStrip
- 路径/导出：`src/components/ui/useTabStrip.ts` · index ✓
- 职责：计算横向页签指示条尺寸与位置，供 `SectionTabs` 等轨道绘制滑动选中线。

### D. 状态与结构

#### StatusBadge
- 路径/导出：`src/components/ui/StatusBadge.tsx` · index ✓
- 职责：状态徽标，只负责语义色/尺寸/图标，不负责业务状态映射。
- Props：`tone: "neutral" | "info" | "success" | "warning" | "danger"`、`size: "sm" | "md"`、`icon`、`children`、`className`、`dataTip`。
- 适用：Agent 健康、规划状态、收集箱状态。状态 → tone 的映射必须留在业务组件。

#### EmptyState
- 路径/导出：`src/components/ui/EmptyState.tsx` · index ✓；`export interface EmptyStateProps` 已公开导出。
- 职责：页面级空态基元：图标圆 + 标题 + 说明 + 可选动作；`framed` 区分「添加类空态」（虚线框 + 近白底）与「筛选为空」；`children` 只按顺序追加在动作之后（多段说明、次操作、错误块），不引入第二套空态视觉。
- Props（真实，2026-11-29 核对）：`title?: string`、`hint?: ReactNode`、`icon?: ReactNode`、`action?: ReactNode`、`children?: ReactNode`、`framed?: boolean`（默认 `false`）、`role?: "alert" | "status"`、`titleAs?: "div" | "h3"`（默认 `div`，需要进文档大纲才用 `h3`）、`className?`、`testId?`（渲染到根节点，替换手写 `.empty-state` 时保持测试锚点）。
- 渲染顺序：`icon → title → hint → action → children`；图标容器固定 `aria-hidden="true"`。
- 样式归属：`.empty-state / .empty-icon / .empty-title / .empty-hint / .empty-action` 定义在 `src/styles.css`（base 段，随静态入口加载），不写组件内联样式。零数据 + 品牌插画（任务页气泡）仍由 `TasksPanel` 自己维护，不属于通用空态。
- 使用：**49 个文件**含 `<EmptyState`（2026-11-29 统计；此前文档写 45）。
- 不适用：需要区分「无数据 / 无结果 / 未接入 / 加载失败 / 只读」等**状态语义**时用 `WorkspaceState`；错误态若要 `role=alert`，两个组件都支持，但状态分类仍归 `WorkspaceState`。

#### WorkspaceState
- 路径/导出：`src/components/ui/WorkspaceState.tsx` · index ✓（`WorkspaceStateProps` / `WorkspaceStateKind`）。
- 职责：工作空间状态渲染统一入口（2026-11-28 引入）。把**状态语义**与视觉解耦：`kind` 决定语义、角色与徽标，不决定业务文案；文案和动作由调用方传入（公共组件不持有领域状态、不调领域 IPC）。
- `WorkspaceStateKind` 全部状态（11 个）与内部映射（`KIND_META`）：

| kind | tone | role | 徽标 | aria-busy | 语义 |
|---|---|---|---|---|---|
| `no-data` | muted | status | — | — | 初始无数据 |
| `no-results` | muted | status | — | — | 筛选/搜索无结果 |
| `no-selection` | muted | status | — | — | 有数据但未选中 |
| `loading` | muted | status | — | ✓ | 首载中 |
| `refreshing` | info | status | — | ✓ | 后台刷新（保留旧数据） |
| `error` | error | alert | — | — | 读取/操作失败 |
| `stale-error` | warn | status | — | — | 刷新失败，展示旧数据 |
| `unavailable` | muted | status | 未接入 | — | 模块未接入 |
| `permission` | warn | status | 无权限 | — | 无权限 |
| `archived` | info | status | 只读 | — | 归档只读 |
| `prerequisite` | warn | status | 缺少前置 | — | 缺少前置条件 |

- Props（真实）：`kind: WorkspaceStateKind`（必填）、`title: string`（必填，禁止用「暂无内容」兜底所有状态）、`hint?: ReactNode`、`action?: ReactNode`（没有可执行动作时不要传无效按钮）、`density?: "block" | "inline"`（默认 `block`；`inline` 用于工具栏/页头/详情槽位单行提示）、`icon?: ReactNode`、`className?`、`testId?`。
- ARIA：根节点 `role` 由 kind 决定（`error` → `alert`，其余 → `status`）；`role="status"` 显式声明 `aria-live="polite"`（`alert` 自带 assertive，不重复声明）；`loading` / `refreshing` 输出 `aria-busy="true"`；同时输出 `data-state={kind}`、`data-tone={tone}` 供样式与测试定位。
- 结构：可选徽标 `span.ws-badge.ws-state__badge` → 可选图标 `span.ws-state__icon[aria-hidden]` → 标题 `span.ws-state__title` → 说明 `span.ws-state__hint` → 动作 `span.ws-state__action`。
- 样式归属：组件共置于 `src/components/ui/workspace-state.css`（由组件自身 `import`，不进入 `styles-ui.css`，随使用页面 chunk 加载）。颜色走语义 Token（`--text-primary/secondary/tertiary`、`--accent`、`--surface-raised`、`--radius-card`、`--color-warning`、`--space-*`、`--font-size-*`）；`inline` 复用同一套结构只改排版。**已知缺陷：`error` 态标题引用 `var(--color-danger)`，全仓无定义（正确语义是 `--color-error`），当前该声明被静默丢弃、标题继承主文字色**——登记见 [18 §9.6](18-theme-token-and-webview-contract.md)，本轮不擅自改业务 CSS。
- 与 `EmptyState` 的边界：页面级大空态（图标圆 + 标题 + 说明 + 动作 + `framed`）用 `EmptyState`；需要**状态分类 + 行内密度 + 语义徽标**时用 `WorkspaceState`。两者共用同一套视觉语言，不新建第二套皮肤；`WorkspaceState` 不替代 `EmptyState` 的 `framed` / `children` 插槽。
- 真实业务使用（6 个文件 / 14 处 JSX，2026-11-29 统计）：
  - `src/workbench/creative/ModuleBoundary.tsx`：`error`（模块渲染失败 + 重试）
  - `src/workbench/creative/CreativeModuleHost.tsx`：`unavailable`
  - `src/workbench/ProjectWorkspacePanel.tsx`：`error`
  - `src/workbench/creative/novel/WorldviewPanel.tsx`：`no-selection` / `refreshing` / `stale-error`
  - `src/workbench/creative/novel/CharactersPanel.tsx`：`no-selection` / `refreshing` / `stale-error`
  - `src/workbench/creative/novel/TimelinePanel.tsx`：`loading` / `error` / `refreshing` / `stale-error` ×2
  - 尚未在业务中使用：`no-data`、`no-results`、`permission`、`archived`、`prerequisite`（组件已实现并有测试覆盖，业务接入待页面迁移）。
- 测试：`src/components/ui/WorkspaceState.test.tsx`（8 例：块级空数据只给创建动作、`no-results` 与 `no-data` 语义区分、`error` 用 `alert` + `error` tone、`stale-error` 保留旧数据且不 busy、`loading` 标记 `aria-busy`、`unavailable` 不渲染业务按钮、`archived` 文字徽标、`inline` 不改变 role）。**[源码][测试]**

#### CollapsibleSection
- 路径/导出：`src/components/ui/CollapsibleSection.tsx` · index ✓
- 职责：可折叠分组外壳（标题行 + 描述 + 徽标 + 右侧操作区 + 内容）。
- Props：`title`、`icon`、`description`、`badge`、`actions`、`expanded`（受控优先）、`defaultExpanded`、`onExpandedChange`、`disabled`、`id`、`className`、`children`。
- 持久化约定：组件不写 localStorage；跨会话记忆由调用方用 `src/lib/collapsibleState.ts`，键用稳定英文 ID。
- 适用：设置分组、低频大区块渐进披露。不适用：单条列表项内联展开。

#### InlineDisclosure
- 从 `src/components/ui` 导入。单条记录的来源、说明、证据明细使用 `<InlineDisclosure title="查看来源">…</InlineDisclosure>`。整个功能分区仍用 `CollapsibleSection`。
- `title` 放在按钮内，只传文本或非交互内容。按钮用 `aria-expanded` 和 `aria-controls` 关联正文，Enter 和空格均可切换。箭头使用公共 Chevron 动效与焦点样式。
- 默认收起，可传 `defaultExpanded` 和 `className`。收起时正文保留挂载，隐藏的子控件退出 Tab 顺序。切换业务对象时由调用方按稳定对象 ID 设置 `key` 重置展开状态。见 `InlineDisclosure.test.tsx`。

#### BootSplash
- 路径/导出：`src/components/ui/BootSplash.tsx` · index ✓（样式共置 `boot-splash.css`，组件自身 import）。
- 职责：整窗启动占位的「品牌呼吸」视觉——居中 Task Dock 软件图标（默认 `assets/branding/icons/01-flat-2d/128x128@2x.png`，64px）+ 双层呼吸光晕 + 「Task Dock」名称 + 三点波浪 + 状态文案。
- Props：`phase?: "boot" | "slow"`（默认 `boot`；`slow` 文案为「正在加载界面组件，首次启动可能需要稍久…」）、`label?`（覆盖状态文案）、`iconSrc?`（覆盖图标）、`className?`。
- ARIA：根 `role="status"`、`aria-live="polite"`、`aria-busy="true"`，同时输出 `data-phase`；图标 `alt=""` 与光晕/三点为装饰（`aria-hidden`）。
- 动效：`ui-boot-splash-halo`（2.6s 双层错峰扩散）、`ui-boot-splash-breath`（图标 1.05 倍呼吸）、`ui-boot-splash-dot`（1.3s 三点错峰上浮）；`prefers-reduced-motion: reduce` 下全部停用，光晕隐藏、三点保留 0.55 透明度静态可见。颜色只走 `--accent` / `--color-text-*` 语义 Token，规则内无硬编码 hex。
- 边界：只用于**整窗启动占位**（主窗胶囊宿主首启/慢启动）；页面、面板、按钮内的内容加载仍用 `LoadingState` / `Spinner`（见 [24 加载状态规范](24-loading-states.md)）。
- 业务同构：预 React 首帧不能等 React 与业务样式，由 `index.html` + `src/boot/bootSplashCss.css` 的 `.boot-intro` 做同一套视觉的静态镜像；两处动画名称、尺寸与减少动效口径同步维护（守卫 `bootSplash.test.ts`、`BootSplash.test.tsx`）。
- 测试：`src/components/ui/BootSplash.test.tsx`（3 例：默认结构/ARIA/软件图标、slow 与覆盖、样式关键帧与 reduce 降级且无 hex）。

#### PageHeader / WorkspacePanel / DataCard
- 路径/导出：`src/components/ui/PageHeader.tsx`、`WorkspacePanel.tsx`、`DataCard.tsx` · 均 index ✓
- `PageHeader`：页面唯一主标题区。Props：`title`、`subtitle`、`context`（面包屑/计数）、`primary`（最多一个主操作）、`secondary`、`titleAs`（默认 `h2`）、`className`、`testId`。使用：2 个业务文件（不含测试）。页面不得再自绘标题层级。
- `WorkspacePanel`：业务页面面板壳（标题栏 + 工具栏 + 可滚动内容区 + `loading|error|empty` 三态）。Props：`title`、`subtitle`、`actions`、`toolbar`、`children`、`state`、`stateContent`、`titleAs`（默认 `h3`）、`className`、`bodyClassName`、`testId`。不持有业务状态、不调 IPC；三态文案由调用方经 `stateContent` 传入（推荐 `WorkspaceState`/`EmptyState`）。使用：8 个业务文件。与 `PanelKit`（胶囊窗口专用）分工，不复用其 `cap-*` 结构。
- `DataCard`：单个指标卡（标题 + 数值 + 口径说明 + 可选下钻）。Props：`label`、`value`（缺省渲染 `—`）、`description`、`tone`、`action`、`loading`、`loadingLabel`、`className`、`testId`。使用：4 个业务文件。指标卡只表达单值，不要塞多列明细。
- 测试：`PageHeader.test.tsx` / `WorkspacePanel.test.tsx` / `DataCard.test.tsx`。**[源码][测试]**

### E. 图标

| 组件 | 路径/导出 | Props | 约束 |
|---|---|---|---|
| `AgentIcon` | `AgentIcon.tsx` · index ✓ | `size`（默认 18）、`strokeWidth`（默认 1.75）、`className`、`style`、`aria-hidden`（默认 true） | 六边形 + 四角星芒；表示 Agent 的位置只用它，禁止复制 SVG |
| `NavIcons`（`HomeChartIcon` / `WorkbenchWindowIcon` / `AppsBoxIcon` / `ComponentHiveIcon` / `WidgetCardsIcon` / `WorkflowRouteIcon`） | `NavIcons.tsx` · index ✓ | `NavIconProps`：`size`（默认 18）、`strokeWidth`（默认 1.75）、`className`、`style`、`aria-hidden`（默认 true） | 七枚导航核心图标中的六枚；入口映射只由 `navigationRegistry` 声明 |
| `PointerClickIcon` | `PointerClickIcon.tsx` · index ✓ | 同上 | 仅用于「行动」导航入口；由 `navigationRegistry` 引用 |
| `AppIcon` | `AppIcon.tsx` · index ✗ | `targetId?`、`appKey?`、`exePath?`、`name`（必填）、`size?`、`enabled?`、`className?` | 统一应用图标解析，不要在页面里自取 exe 图标 |

**导航核心图标映射（2026-12-05 更新）**

| 入口 | 图标组件 | 视觉结构 | 局部强调 |
|---|---|---|---|
| 工作台首页 | `HomeChartIcon` | 房屋轮廓 + 3 根数据柱 | 最高柱 |
| 工作台 | `WorkbenchWindowIcon` | 窗口 + 标题栏 + 双工作区 | 右侧工作区 |
| 应用 | `AppsBoxIcon` | 圆角容器 + 提手 | 提手 |
| 组件库 | `ComponentHiveIcon` | 3 个独立的圆角模块，左侧模块纵跨两格 | 右上模块 |
| Agent | `AgentIcon` | 六边形 + 四角星芒 | 实心星芒 |
| 微件 | `WidgetCardsIcon` | 前后双卡片 + 迷你图表 | 较高数据柱 |
| 工作流 | `WorkflowRouteIcon` | S 形路径 + 2 个节点 | 起点节点 |

实现约束：

- 24×24 viewBox，主体 `fill="none"` + `stroke="currentColor"`，圆角线帽/线接；
- 局部强调只使用主题 Token `--icon-accent`，不新增颜色变量，深浅主题自动切换；
- 无背景底板、渐变、固定品牌色；不使用 Emoji / PNG；
- 组件默认 18px / stroke 1.75，工作台侧栏按 20px 图标槽呈现；Agent 另有 10–14px 行内用法；
- 组件库的模块间保留空隙，Agent 用实心星芒表达核心，两者按等比缩放呈现；
- 工作台左侧导航未选中的图标使用 `--text-secondary`，选中的图标和名称一起使用 `--accent`。槽内的 `--icon-accent` 跟随图标颜色，收起为图标轨时同时用浅底色标识当前页；
- 2026-12-01 提案的历史视觉证据见 `evidence/2026-12-01-nav-icons/`。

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
| `Select` | 85 | `Popover` | 6 |
| `EmptyState` | 49 | `SectionTabs` | 4 |
| `ConfirmDialog` | 44 | `CollapsibleSection` | 4 |
| `Dialog` | 37 | `AppIcon` | 4 |
| `SearchField` | 29 | `PointerMenu` | 3 |
| `Switch` | 27 | `DateTimePicker` | 3 |
| `DropdownMenu` | 26 | `SplitButton` | 2 |
| `StatusBadge` | 19 | `DatePicker` | 2 |
| `Checkbox` | 14 | `SectionNavigation` | 2 |
| `NumberInput` | 11 | `Tooltip` | 0（走 `data-tip`） |
| `AgentIcon` | 12 | `CalendarGrid` | 0（日期族内部） |
| `Combobox` | 7 | `WorkspaceState` | 6 |

**重复/遗留实现清单（2026-11-29 重新统计）**：

1. 原生 `<select>` **0 处**：`ProjectHubPanel.tsx`（L1017）随 [ADR-0027](../adr/0027-project-workspace-single-lifecycle-entry.md) 删除后曾记为清零，但 2026-12-14 复核发现 10 个文件 14 处回归（笔记分类、收集箱投递、重名冲突、MCP 枚举字段、样式预览、会话状态、来源目录/状态、图谱路径深度），当日全部迁移到 `ui/Select` 后真正清零，并由 `src/native-select-guard.test.ts` 阻止新增。
2. 旧族 `.modal` 2 处（`AppPicker`、`WorkspaceLauncher`），共用 `--dialog-*` 但未走 `Dialog`，属兼容现状；新代码不得再新增 `.modal` 变体。
3. 自建 `role="menu"` **3 处 / 3 文件**：`ProjectionMoreMenu`（贴边工具栏保留特殊实现）、`TargetMenu`（自建菜单键盘索引）、`context-menu/ContextMenuApp`（独立右键窗口宿主）。`FilesWorkspacePanel` / `RecycleWorkspaceView` / `ShelfContextMenu` 已改用 `PointerMenu`，不再计入重复实现。
4. 提示：`data-tip` 约 **754 处 / 204 文件**，`Tooltip` 组件 0 处直接使用，说明统一提示层策略已落地；原生 `title` 属性约 **260 处**，其中大部分是截断文案提示（允许），抽查时需区分「控件提示」与「截断说明」。
5. 直接路径引用：`FilesWorkspacePanel` 仍按 `../ui/SplitButton` 引入，是 `UI-IMPORT-001` 守卫下的存量（见 §5.1）。

## 5. 组件开发与接入规范

### 5.1 统一导出

1. 新公共组件必须从 `src/components/ui/index.ts` 导出（具名或 default as），调用方只从 `../components/ui` 引入；**不允许页面跨目录直接引 `ui/内部文件`**。
   - 2026-11-28 起由架构守卫 `UI-IMPORT-001`（report 模式）扫描；首次扫描发现 **152 处 / 104 个文件**直接路径引用（含 `../ui/...` 相对路径，不只是 `components/ui/...` 字面串）；两批迁移 20 个调用方后为 **99 处 / 84 个文件**（2026-11-28 基线，当前值以重跑守卫为准），按文件批次继续迁移，存量清零前不升级 stage。
2. 仅在「基元的使用者只有另一个基元」时才可不导出（如 `CalendarGrid` 只服务日期族）；`PointerMenu` / `AppIcon` / `TooltipLayer` 属于历史现状，新代码优先走统一出口，若必须按路径引入需在 PR 说明。
3. 目录内文件名与组件名一致；同族组件放同一文件（`Toggle.tsx`、`Dialog.tsx`）。

### 5.2 Props 类型

1. 公共组件必须导出 `XxxProps`（31 个公开组件的 Props 类型均已从 `ui/index.ts` 导出，`EmptyStateProps` 亦在其中）；调用方只依赖统一出口。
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
4. 现有 **24 个测试文件**（2026-12-01 实点，旧文档写 23 个）；**缺口**：`Dialog/ConfirmDialog`、`NumberInput`、`Checkbox/Switch`（`Toggle.tsx`）、`Tooltip`、`CalendarGrid` 没有独立测试文件（部分行为被 `Popover.dialog.test.tsx` / `Popover.edge.test.tsx` / `overlayEscape.test.tsx` 间接覆盖）。`EmptyState` **已有** `EmptyState.test.tsx`，不再列为缺口；`Popover` 由 `Popover.edge/dialog` 两个专项文件覆盖；`PointerClickIcon` 为纯图标（无交互），随 `navigationRegistry` 页面回归。**[源码]**

当前 24 个测试文件与覆盖对象：

| 测试文件 | 覆盖 |
|---|---|
| `AgentIcon.test.tsx` / `NavIcons.test.tsx` / `AppIcon.test.tsx` | 图标几何、统一契约、强调色 Token 与回退 |
| `Combobox.test.tsx` / `Select.test.tsx` | 键盘、禁用项、过滤 |
| `DatePicker.test.tsx` / `DateTimePicker.test.tsx` | 日期语义与清空 |
| `DropdownMenu.test.tsx` | `menu` 语义、分隔线、单选组 |
| `EmptyState.test.tsx` / `WorkspaceState.test.tsx` | 槽位顺序、role/testId、状态分类 |
| `SplitButton.test.tsx` | 两段互不替代、禁用态、变体类名 |
| `Popover.edge.test.tsx` / `Popover.dialog.test.tsx` | 定位边界、对话框内 portal |
| `PointerMenu.test.tsx` | 指针定位与键盘 |
| `SearchField.test.tsx` / `StatusBadge.test.tsx` / `CollapsibleSection.test.tsx` | 单项基元 |
| `SectionTabs.test.tsx` / `SectionNavigation.test.tsx` | ARIA 与键盘 |
| `TooltipLayer.test.tsx` | 提示层事件委托 |
| `overlayEscape.test.tsx` | Escape 分层关闭与焦点归还 |
| `positioning.test.ts` / `radioGroup.test.tsx` / `useTabStrip.test.tsx` | 纯函数与 Hook |

### 5.5 新组件注册与接入

1. 先查 `ui/index.ts` 与本节分组表：能扩展 Props 就不复制新组件。
2. 需要新基元时，同时提交：组件文件 + Props 导出 + index 导出 + 最小测试 + 本文 §3 条目 + 使用示例。
3. 需要新业务外壳时，放对应业务目录，不进 `ui/`；外壳不得复制 `WorkbenchShell` 的窗口结构。
4. 组件引入的样式分三档：跨组件共用的控件结构写 `src/styles-ui/` 对应功能域文件（`@layer ui`），并入现有功能文件、不另开单组件 CSS；公共组件默认视觉写 `styles-components.css`（`@layer components`）；**组件独占且带独立交互语义**的视觉（`tab-strip.css` 动画层、`section-navigation.css` 轨道、`workspace-state.css` 状态排版）可与组件共置并由组件自身 `import`，条件与禁止项见 [17 §3.2](17-css-layer-and-style-architecture.md)。任何位置都不写内联 hex。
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
| `08` §1：`EmptyState` 不在基元清单 | 实际已导出且使用 **49** 个文件 | 以本文清单为准 |
| 旧文本：`EmptyStateProps` 未导出 | 源码 L13 `export interface EmptyStateProps`，`index.ts` L5 导出 | **该说法已删除**；所有 Props 均已导出 |

## 7. 变更记录

- 2026-11-28：建立本文；核实 22 个组件文件 / 20 个统一导出 + 5 个 Hook、Props 实际字段、使用热度、4 类重复/遗留实现与 6 个测试缺口；登记 4 处旧文档与源码差异。
- 2026-11-28（后续）：补导出 `EmptyStateProps`，§2 矩阵与 §5.2 同步。
- 2026-11-29（第二轮复核）：按当前源码新增 `WorkspaceState`（11 状态、真实 Props、ARIA、共置 CSS、6 个业务文件）与 `SplitButton`（真实 Props、变体/尺寸、`DropdownMenu` 依赖、2 个业务文件）条目；修正 `EmptyState` 真实 Props 并删除「`EmptyStateProps` 未导出」；以 `ui/index.ts` 为唯一出口重统计为 28 个值导出（22 组件 + 5 Hook + 1 纯函数）/ 37 个类型 / 30 个模块 / 26 个组件名；测试清单更新为 23 个文件并移除 EmptyState 缺口；使用热度与重复实现按当日源码重算（原生 `<select>` 1 处、自建 `role=menu` 3 处/3 文件）。
- 2026-11-29（统计复核 + 补漏）：AST 复核为 31 个值导出（25 组件 + 5 Hook + 1 纯函数）/ 43 个类型 / 33 个模块 / 29 个组件名；补 `PageHeader`、`WorkspacePanel`、`DataCard` 的矩阵行与明细（旧版矩阵漏记，导致 22/37 的旧计数偏低）。上一轮数字作废。
- 2026-12-01：新增 `NavIcons.tsx`（6 枚导航核心图标）并由 `ui/index.ts` 统一导出；`AgentIcon` 改为「六边形 + AI 字标」并以 `--icon-accent` 作核心强调；§3.E 增补七入口映射、SVG/主题约束与验收证据路径。计数更新为 37 个值导出（31 组件 + 5 Hook + 1 纯函数）/ 44 个类型 / 34 个模块 / 35 个组件名；测试文件 24 个。
- 2026-12-05：简化组件库的模块轮廓，并将 Agent 的「AI」字标改为实心星芒，改善导航与行内小尺寸的辨识度。
- 2026-12-17：新增公开组件 `BootSplash`（启动加载画面·品牌呼吸，软件图标 + 呼吸光晕 + 三点波浪）并登记组件库预览（`boot` / `slow` 两场景，`display` 能力）与用途；主窗 `index.html` 预 React 启动占位同步改为同构视觉并按胶囊面板矩形居中（见 [boot/README.md](../boot/README.md) §2.3）。
- 2026-12-21：组件库新增「风格库」页签与三套视觉风格（铅印纸感 / 极光玻璃 / 终端蓝图），规则、Token 依据与实现落点见 [27 风格库](27-style-library.md)；属组件库内的风格对比预览，不属于本篇公共基元 Props 清单。
