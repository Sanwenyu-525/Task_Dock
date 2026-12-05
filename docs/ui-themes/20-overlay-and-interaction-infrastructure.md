# 20 · 弹层与交互基础设施（定位、焦点、Escape 与键盘）

> 状态：当前规范（2026-11-28 建立，2026-11-29 复核） · 适用：所有弹层、菜单、抽屉、模态、右键菜单与键盘导航
> 事实基线：当前工作树源码（HEAD `7be3e5e`），2026-11-29 重新逐个读取 `positioning.ts` / `overlay.ts` / `overlayStack.ts` / `Popover.tsx` / `PointerMenu.tsx` / `Dialog` / 键盘模块；未修改任何实现。
> 标注：**[源码]** 直接读源码确认；**[测试]** 有对应测试；**[待验证]** 本轮未运行验证。

## 1. 基础设施分层

```mermaid
flowchart TD
    subgraph PURE["纯函数层（无 DOM 依赖）"]
        P1["positioning.ts<br/>resolvePopupConfig / parsePlacement"]
        P2["resolvePopupPlacement<br/>flip + shift + constrain"]
        P3["constrainPopupSize<br/>min 收进 max"]
        P4["resolvePointerMenuPosition<br/>四边翻转 + clamp"]
        P5["datetime.ts / radioGroup / sectionNavKeyboard<br/>日期与键盘纯函数"]
    end
    subgraph REACT["React 基础设施"]
        R1["Popover.tsx<br/>useFloating + portal + 外部关闭"]
        R2["overlay.ts<br/>useOverlayLayer / useFocusTrap / useFocusRestore / scrollIntoViewIfNeeded"]
        R3["PointerMenu.tsx<br/>首帧测量 + resize 重算 + 键盘"]
        R4["Dialog / Tooltip / Select / Combobox / DropdownMenu / 日期族"]
    end
    subgraph GLOBAL["全局单例"]
        G1["overlayStack.ts<br/>唯一 Escape 分发器（模块加载即安装）"]
        G2["TooltipLayer<br/>全局提示单实例"]
    end
    PURE --> REACT
    R1 --> G1
    R3 --> G1
    R4 --> G1
    R2 --> G1
```

**分层原则**：能算成纯函数的边界、翻转、夹取都放在 `positioning.ts`，React 层只负责挂载、订阅与生命周期；全局只有一个 Escape 分发器、一个提示层。

## 2. 定位引擎（positioning.ts）

导出函数（全部纯函数）：**[源码]**

| 函数 | 作用 |
|---|---|
| `parsePlacement(placement?)` | 拆解 `bottom-start` 等字符串；缺省 `bottom-start` |
| `toFloatingPlacement(side, alignment)` | 转成 floating-ui `Placement`（`center` 在 floating-ui 里是裸 side） |
| `resolvePopupConfig({placement, side, alignment})` | 显式 `side`/`alignment` 优先，否则用 `placement` 拆解 |
| `calculatePopupAvailableSpace(...)` | 触发器四边净空间：扣掉 `offset` 与 `collisionPadding` |
| `resolvePopupAlignment(...)` | `start/center/end` 夹取；`auto` 在 start/end 间选夹取更少的一侧；宽度未知时退回 start |
| `resolvePopupPlacement(...)` | 主方向翻转、横向平移、尺寸收敛的完整决策 |
| `constrainPopupSize(...)` | `min` 收进 `max`；`exactAnchorWidth` 时严格等于锚点宽；高度受可用高度与 `maxHeight` 双约束 |
| `resolvePointerMenuPosition(...)` | 指针菜单：默认右下展开，右/下放不下时翻到左/上，再 clamp 进视口 |
| `centerPopupInViewport(...)` | 提示条等显式居中场景 |

常量：`DEFAULT_COLLISION_PADDING = 8`、`DEFAULT_POPUP_OFFSET = 6`、`MIN_POPUP_HEIGHT = 72`、`MIN_POPUP_WIDTH = 72`。**[源码]**

### 2.1 Popover 的中间件顺序（实际）

```mermaid
flowchart LR
    A["offset(offsetPx)<br/>默认 6"] --> B["flip(padding=8)<br/>allowFlip 控制；flipAlignment 仅 auto"]
    B --> C["shift(padding=8, crossAxis)<br/>沿交叉轴平移"]
    C --> D["size(padding=8)<br/>constrainPopupSize"]
    D --> E["写入 CSS 变量与 data 属性<br/>--popover-max-w/-max-h/-min-w/-exact-w"]
    E --> F["data-popup-flipped / data-popup-width"]
```

要点 **[源码]**：

- `strategy: "fixed"`，浮层相对视口定位，不受祖先 `overflow` 裁剪。
- `whileElementsMounted(autoUpdate)` 监听窗口尺寸、祖先滚动、元素尺寸、布局位移；**`positionOverride` 路径跳过 autoUpdate**，由调用方随滚动/尺寸自行重算。
- 显式对齐只翻转主方向（`flipAlignment=false`），横向越界交给 `shift`，避免把设计指定的右对齐改成左对齐。
- `flipToSide` 默认 `true`；提示条必须 `false`（翻到侧边会在胶囊 Win32 裁剪区里被裁成碎片）。
- 尺寸三档 `widthMode`：`content`（内容自然宽，DropdownMenu 默认）、`min-match`（不小于锚点，`matchWidth` 的旧语义）、`exact-match`（严格等于锚点宽，Select 默认）。`matchWidth` 已 `@deprecated`。**[源码]**

### 2.2 PointerMenu 的定位与生命周期

- 锚点是**指针坐标**，不是元素：`useLayoutEffect` 首帧同步测量菜单尺寸 → `resolvePointerMenuPosition` 计算 → 写入坐标，避免「先出现在错误位置再跳」。
- `ResizeObserver` + `window.resize` 重新测量；卸载时移除监听与 observer。
- `useOverlayLayer("menu", open, onClose, ref)` 注册 Escape 层；`useFocusTrap(open && trapFocus, ref)` 只在 `trapFocus` 为真时把焦点圈进菜单。
- `trapFocus=false` 用于「分割线比例菜单」：焦点必须留在分割线，方向键继续调比例。
- `onKeyDown` 只透传业务按键；菜单项移动由基元负责。**[源码]**

## 3. Overlay Layer 与 Escape 分发

### 3.1 实际优先级（源码为准）

`src/lib/overlayStack.ts` 的 `KIND_PRIORITY`：**[源码]**

| kind | 优先级数值 | 对应 z | 典型场景 |
|---|---|---|---|
| `dialog` | 5 | `--z-dialog` 940 | 确认框、模态 |
| `menu` | 4 | `--z-menu` 900 | 下拉、右键菜单、Popover 默认层 |
| `modalTop` | 3 | `--z-modal-top` 80 | 图片灯箱等盖在抽屉子视图之上的全屏层 |
| `sublayer` | 2 | `--z-drawer` 60 内 | 抽屉内部子视图 |
| `modal` | 1 | `--z-modal` 70 | 普通模态 |
| `drawer` | 0 | `--z-drawer` 60 | 临时抽屉 |

**旧文档差异**：`08-interaction-spec.md` §2.3 与 `09-component-api.md` §10 仍写「`dialog(3) > sublayer(2) > menu(1) > drawer(0)`」四层四值。源码已扩展为六层六值，且 `menu` 高于 `modalTop/modal/sublayer`。以本文为准，旧文档待后续修订。

### 3.2 栈顶计算不只按种类

1. 先按 **DOM 包含关系**收敛出「最内层」：被其它已注册层的根节点包含 → 属于更内层。
2. 再在最内层集合里按 `KIND_PRIORITY` 比较，同优先级取嵌套更深者，再同深度取最后注册者。
3. 原因：React effect 子先于父执行，只看注册顺序会让外层反超内层（任务编辑器里的关联弹窗会被编辑器抢走 Escape）。`rootRef` 是判定依据，因此**注册弹层时尽量传根节点引用**。**[源码]**

### 3.3 Escape 分发

```mermaid
sequenceDiagram
    participant User as 用户按键
    participant Cap as capture 监听（window）
    participant Stack as overlayStack
    participant Top as 栈顶层
    participant Bub as bubble 监听（window）
    participant Win as 窗口级动作
    User->>Cap: keydown Escape
    alt 输入法组合中（isComposing / keyCode 229）
        Cap-->>User: 忽略，仅取消候选词
    else 栈非空
        Cap->>Stack: topOverlay()
        Stack-->>Cap: 返回栈顶
        Cap->>Stack: 同步 splice 摘除该层
        Cap->>Top: onEscape()
        Cap-->>User: preventDefault + stopPropagation + stopImmediatePropagation
    else 栈为空
        Cap-->>Bub: 不处理
        Bub->>Win: defaultPrevented? 否则 windowEscapeHandler()
    end
```

要点 **[源码][测试]**：

- 分发器在**模块加载时安装**（`ensureEscapeDispatcher`），所以孤立的组件测试也遵守同一套优先级。
- capture 阶段命中即同步摘除，**一次按键只关一层**，不会出现「菜单关了、窗口也藏进托盘」。
- bubble 阶段只在「没有弹层 + 内层没 `preventDefault`」时把 Escape 交给窗口级动作（隐藏到托盘）。
- `blocksAutoHide: false` 的层（胶囊面板自身）仍然占 Escape 栈，但不算「用户正在弹层里交互」，不阻止胶囊光标离开自动收起（`hasAutoHideBlockingOverlay()`）。**[源码]**

## 4. 焦点管理

| Hook | 行为 | 适用 |
|---|---|---|
| `useOverlayLayer(kind, active, onEscape, rootRef?)` | 注册/注销弹层栈；`onEscape` 用 ref 保持最新闭包 | 所有弹层 |
| `useFocusTrap(active, rootRef, opts?)` | 打开时记录当前焦点，`requestAnimationFrame` 后聚焦 `opts.initial` → `[data-autofocus]` → 根节点；`Tab`/`Shift+Tab` 在容器内循环（无可聚焦项时聚焦容器）；卸载时把焦点还给 `restoreTo` 或打开前的元素 | 模态、抽屉、`trapFocus` 的右键菜单 |
| `useFocusRestore(active)` | 只负责「关闭后归还焦点」，不移动初始焦点 | 菜单、Popover 等非模态层 |
| `scrollIntoViewIfNeeded(container, item)` | 在滚动容器内把子项滚到可见区（jsdom 无副作用） | 键盘高亮项的可见性 |

**不要用错**：提示条不抢焦点（`restoreFocus=false`），也不吞外部点击（`dismissOnOutsidePress=false`）；模态必须 `useFocusTrap`，非模态菜单只要 `useFocusRestore`。**[源码]**

## 5. Z-index 体系

刻度集中定义在 `src/styles-ui/primitives.css` `:root`（**全站唯一**）：**[源码]**

| Token | 值 | 用途 |
|---|---|---|
| `--z-content` | 1 | 普通内容 |
| `--z-sticky` | 5 | 吸顶/吸底 |
| `--z-drawer` | 60 | 抽屉 |
| `--z-modal` | 70 | 普通模态 |
| `--z-modal-top` | 80 | 顶层模态（灯箱） |
| `--z-menu` | 900 | 菜单/popover |
| `--z-dialog` | 940 | 确认框 |
| `--z-toast` | 890 | Toast（低于菜单与对话框：反馈不能盖住操作） |

约束：业务 CSS 不写裸 `z-index` 数字；`styles-themes.test.ts` 断言「层级刻度集中定义、标题栏与内容区不建立层叠上下文（`z-index: auto`），否则浮层会被关进内容面板、永远压在模态遮罩之下」。**[测试]**

现状偏差（2026-11-29 复核）：全仓仍有 **40 处裸数字 `z-index`**，其中 `styles.css` 17、`files.css` 6、`bootSplashCss.css` 4、`workbench.css` 3，其余 10 分散在 capture、collab、operations、tasks-workspace、novelOverview、styles-themes、context-menu、tab-strip、projection-controls；属历史遗留，新代码不得继续增加。`tab-strip.css` 的 `z-index: 0` 是动画层内部定位，不是层级刻度。**[源码]**

## 6. 键盘导航

| 组件/模块 | 契约 | 证据 |
|---|---|---|
| `Select` | 焦点留在按钮上，`aria-activedescendant` 指向高亮项。方向键循环，`Home/End` 跳到首尾可用项，输入字母按前缀定位，`Enter/Space` 确认。 | `Select.test.tsx` |
| `Combobox` | 焦点留在文本输入框，键入内容过滤候选。方向键在过滤结果中移动，`Enter` 确认。 | `Combobox.test.tsx` |
| `DropdownMenu` | 焦点进入菜单；`↑↓` 跳过禁用项与分隔线、`Home/End`、`Enter/Space` 触发、`Esc` 回触发器、`Tab` 离开；单选组 `menuitemradio` + `aria-checked` | `DropdownMenu.test.tsx` |
| `useRovingRadioGroup` / `radioTabIndex` | 组内唯一 Tab 停靠点（选中项 0，无选中时第 0 项 0，其余 -1）；方向键移动并**同时选中**（与原生 radio 一致）；`Home/End` | `radioGroup.ts`、`radioGroup.test.tsx` |
| `sectionNavKeyboard` | 横向轨道四个方向键都推进；**纵向只认 `↑/↓` + `Home/End`**，`←/→` 留给宿主；越界环绕；无焦点时 `←/↑` 落末项、`→/↓` 落首项 | `sectionNavKeyboard.ts`、`SectionNavigation.test.tsx` |
| `SectionTabs` | `role=tablist`/`tab`/`tabpanel` 关联（`idPrefix` 生成稳定 ID）、自动激活、焦点即选中 | `SectionTabs.test.tsx`、[15](15-section-navigation.md) |

`Select` 和 `DropdownMenu` 的循环查找与 600ms 前缀缓冲由 `src/components/ui/useListNavigation.ts` 维护。两个控件分别提供可导航项的名称，自行管理焦点、提交和关闭。

键盘契约的共性是「**一次按键只做一件事**」：`Tab` 不劫持、`Esc` 只关一层、方向键在纵向导航里不跨轴。

## 7. 多层弹层与 Portal

```mermaid
flowchart TD
    A["锚点在 document.body"] --> B["Popover 默认 portal 到 body"]
    C["锚点在 Dialog 内"] --> D["findOverlayPortal 命中 .ui-dialog-mask"]
    D --> E["portal 到遮罩内部<br/>z 900 压过 z:auto 的面板"]
    E --> F["之后打开的确认框（同 z、DOM 更靠后）仍盖在菜单上"]
    B --> G["菜单可盖过 --z-modal(70)"]
```

规则 **[源码][测试]**：

1. 浮层一律 `createPortal`，不受内容面板裁剪与层叠上下文限制。
2. 锚点在对话框内时，必须挂进遮罩（`findOverlayPortal`），否则会整块落在遮罩之下，只在面板边缘露出。
3. 遮罩不能带 `transform` / `filter`（会改变 `fixed` 包含块），也没有 `overflow: hidden`（会裁剪浮层）。
4. 嵌套顺序：对话框内的菜单虽然种类优先级低于 `dialog`，但 DOM 上是子层 → 先关菜单；独立 body 级确认框不会被包含关系降级，仍高于菜单。
5. 同一时刻只允许一个 `Escape` 消费链，不允许业务组件自己 `keydown` 里再关一次。

## 8. 弹层关闭与异常

| 场景 | 处理 | 证据 |
|---|---|---|
| 外部点击 | `pointerdown` **capture** 阶段判断是否在浮层/锚点内；`stopPropagation` 的业务处理器不会让文档监听失效 | `Popover.tsx` L263–L265 |
| 外部滚动 | `scroll` capture：浮层内部列表滚动不关闭，外部滚动关闭 | 同上 |
| 点击到 WebView 之外 | 页面收不到指针事件，用 `window.blur` 兜底关闭 | 同上 |
| 输入法 | Escape 在 `isComposing` / `keyCode 229` 时不分发 | `overlayStack.ts` L167 |
| 弹层卸载 | `registerOverlay` 返回注销函数，effect cleanup 自动摘除，不残留栈层 | `overlayStack.ts` L64–L73 |
| 焦点元素被卸载 | `isConnected` 检查后再 `focus()`，避免异常 | `overlay.ts` L81–L83 |
| 定位元素尺寸未知 | `shift/flip` 只在尺寸可用时决策；未知尺寸不猜测 | `positioning.test.ts`「未知尺寸不做翻转」 |

## 9. 必须复用 vs 页面可以自己负责

| 能力 | 必须复用 | 页面可自行负责 |
|---|---|---|
| 锚定弹层定位/翻转/夹取 | `Popover` + `positioning.ts` | — |
| 指针菜单定位 | `PointerMenu` | — |
| Escape 分层关闭 | `useOverlayLayer` + `overlayStack` | — |
| 焦点陷阱/归还 | `useFocusTrap` / `useFocusRestore` | — |
| z 序 | `--z-*` 刻度 | — |
| 提示 | `TooltipLayer` + `data-tip` | 贴边工具栏可自带提示层（投屏工具栏是登记例外） |
| 抽屉内部子视图的注册 | `useOverlayLayer("sublayer" / "modalTop")` | 子视图的视觉与内容 |
| 弹层内部布局与内容 | — | 页面负责 |
| 业务打开/关闭时机 | — | 页面负责（但仍须走 `onOpenChange`） |

**保留特殊实现清单**（不得强行统一）：提示条的 `positionOverride` + `layer={null}` + `flipToSide={false}`；分割线比例菜单的 `trapFocus={false}`；投屏工具栏的 `ProjectionTooltipLayer`；胶囊面板的 Escape 层（`blocksAutoHide: false`）。完整登记见 [global-popup-positioning-standard §11](../architecture/ui/global-popup-positioning-standard.md)。**[源码]**

## 10. 弹层生命周期总图

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> Opening: onOpenChange(true) / 点击触发器
    Opening --> Positioned: useFloating(fixed) + offset/flip/shift/size
    Positioned --> Registered: useOverlayLayer(kind)
    Registered --> Focused: useFocusRestore / useFocusTrap
    Focused --> Open: portal 挂载到 body 或 .ui-dialog-mask
    Open --> Closing: Escape（capture 摘除栈顶）/ 外部 pointerdown / scroll / window blur / 选择项
    Closing --> Restoring: 卸载浮层 + 注销栈层
    Restoring --> Closed: 焦点归还触发元素（isConnected 才聚焦）
    Closed --> [*]
```

## 11. 测试覆盖

| 测试 | 覆盖 | 类型 |
|---|---|---|
| `src/components/ui/positioning.test.ts` | 可用空间、对齐（start/center/end/auto）、翻转、极窄窗口、未知尺寸、`allowFlip=false` | 纯函数断言 |
| `src/components/ui/overlayEscape.test.tsx` | 无弹层才隐藏窗口、抽屉/菜单/确认框/子弹层逐层关闭、连续 Escape、焦点归还 | React 行为 |
| `src/components/ui/Popover.edge.test.tsx` | 边界与翻转、尺寸收敛 | 行为 |
| `src/components/ui/Popover.dialog.test.tsx` | 对话框内 portal 与 Escape 语义 | 行为 |
| `src/components/ui/PointerMenu.test.tsx` | 指针定位、翻转、键盘 | 行为 |
| `src/components/ui/Select.test.tsx` / `Combobox.test.tsx` / `DropdownMenu.test.tsx` | 键盘契约、禁用项、分隔线 | 行为 |
| `src/components/ui/SectionTabs.test.tsx` / `SectionNavigation.test.tsx` | ARIA、ID 关联、键盘推进、纵向限制 | 行为 |
| `src/components/ui/radioGroup.test.tsx` | roving tabindex 与方向键选中 | 行为 |

**缺口（如实记录）**：没有针对 `useFocusTrap` 空可聚焦项、`scrollIntoViewIfNeeded`、`useFocusRestore` 在元素已卸载场景的独立用例；`Popover` 没有单独命名的测试文件（由 `Popover.edge` / `Popover.dialog` / `overlayEscape` 间接覆盖）；`Dialog` / `ConfirmDialog` 无独立测试。这些分支靠阅读源码与既有弹层用例间接覆盖。**[源码][待验证]**

## 12. 变更记录

- 2026-11-28：建立本文；核实六层 Escape 优先级、DOM 嵌套判定、portal 规则、定位中间件与尺寸三档、PointerMenu 首帧测量、焦点 Hook 分支与 8 项测试覆盖；登记旧文档四层优先级过期与 57 处裸 z-index 现状。
- 2026-11-29（第二轮复核）：逐项对照 `positioning.ts` / `overlay.ts` / `overlayStack.ts` / `Popover.tsx` / `PointerMenu.tsx` / `Dialog.tsx`，确认六层优先级、`blocksAutoHide`、中间件顺序与尺寸三档仍一致；裸 z-index 更新为 40 处并按文件拆分；补测缺口 `Popover` / `Dialog` 说明。
