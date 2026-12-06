# 22 · 可排序导航拖拽视觉与状态规范（全局侧边栏基准）

> 文档状态：Active Specification
> 文档类型：Contract
> 责任模块：Workbench Shell / 全局导航
> 维护角色：Workbench Shell Maintainer
> 最后更新：2026-12-05
> 最后源码核对：2026-12-05
> 核对基准：提交 `e3c8096`（`src/workbench/WorkbenchShell.tsx`、`src/workbench/workbench.css`、`src/hooks/useNavDragSort.ts`、`src/lib/navReorder.ts`）
> 适用范围：Desktop（大型工作台 `WorkbenchShell`）
> 事实依据：`src/components/ui` 无通用可排序组件；`useNavDragSort` + `navReorder` 为唯一点击/指针排序实现；`WorkbenchShell.dragSort.test.tsx`、`navReorder.test.ts` 为契约测试
> 替代关系：无（不替代 [08 交互规范](08-interaction-spec.md) 的状态与键盘契约、[20](20-overlay-and-interaction-infrastructure.md) 的层级刻度、[21](21-style-component-governance.md) 的样式治理，本文只补「可排序导航」这一类控件的拖拽视觉与几何契约）

---

## 1. 目标与边界

本规范约束**左侧全局导航**（`.wb-nav` / `.wb-nav-items`）的拖拽排序视觉，解决
「六点手柄、拖拽预览、紫色插入指示线互相遮挡」这一类结构性缺陷。

适用：

- 全局导航可排序行（`.wb-nav-item.has-grip`）。
- 同一套指针排序 hook 的其它消费者（当前只有设置页 `nav-visibility-list`，
  它仍用「跟手」定位，见 §10）。

不适用、也不得借本条改动：

- 导航宽度、分组标题的常态布局、选中态、徽标、隐藏按钮、排序持久化链路。
- 其它可排序列表（文件工作区、暂存分区、工作空间内导航、剪贴板分组）；
  它们的同类问题只登记，不在本条下顺手修改。

## 2. 三类视觉职责必须分离（本规范的根）

| 职责 | 实现位置 | 允许做什么 | 禁止做什么 |
|---|---|---|---|
| 手柄轨道 | `.wb-nav-grip` + 行网格首列 | 固定占位、低对比度、hover 提亮、拖拽 grabbing | 随 hover/拖拽改变行宽、挤压图标或文字、把 SVG 尺寸当热区 |
| 插入指示器 | `.wb-nav-drop-indicator`（列表内绝对定位层） | 只覆盖内容区、只落在目标槽位顶部、`pointer-events: none` | 依附被拖行、与手柄列或行尾操作列相交、随预览移动、同时出现多条 |
| 拖拽预览 | 被拖行本体（`.wb-nav-item.is-dragging`） | 吸附到目标槽位、浮起（抬升面 + 轻描边 + 轻微阴影）、不放大 | 跟手抖动、遮挡指示器、用大面积高饱和底色、克隆第二份完整行 |

**根因判定（2026-12-05）**：旧实现把指示线画成「列表绝对定位 + `left/right: 8px`」的
全宽横线，层级 `--z-sticky`(5) 高于被拖行 `--z-content`(1)，且被拖行按指针 1:1 跟手、
必然停在指示线所在的行间隙上，于是线压在手柄与文字上；`box-shadow: 0 0 0 2px` 又把
2px 线扩成 6px 光带，手柄轨道与相邻行边缘被一起吞掉。这不是 z-index 数值问题，而是
**职责与几何共用同一空间**的问题。

## 3. 几何契约

### 3.1 行轨道（唯一事实源：`.wb-nav` 上的自定义属性）

| 变量 | 值 | 用途 |
|---|---|---|
| `--wb-nav-handle-track` | 24px | 手柄轨道宽度（行网格第 1 列） |
| `--wb-nav-actions-track` | 24px | 行尾操作轨道（第 5 列） |
| `--wb-nav-col-gap` | `--space-1`（4px） | 列间距 |
| `--wb-nav-pad-inline-start` / `-end` | 2px / 4px | 行内左右内边距 |
| `--wb-nav-row-columns` | `手柄 20px minmax(0,1fr) auto 操作` | 行网格模板，名称实测复用同一份 |
| `--wb-nav-indicator-gutter` | 2px | 指示线相对内容区的呼吸位 |
| `--wb-nav-indicator-inset-start` | `校验位 = 2+24+4+2 = 32px` | 指示线左端（手柄列之后） |
| `--wb-nav-indicator-inset-end` | `校验位 = 4+24+4+2 = 30px` | 指示线右端（行尾操作列之前） |

指示线**只使用上面两个 inset 变量**定位水平边界，不写相对整条侧边栏的固定坐标；
侧边栏改宽、DPI 缩放、图标轨切换都只改变 inset 的结果，不改变规则。

图标轨（`data-nav-compact="true"`，72px 宽）把 inset 覆盖为 20px / 20px：
手柄与 × 都是贴边 18px 浮层，内容区只剩居中的图标。

### 3.2 垂直位置

- 目标槽位顶部 `slotTop = slots[finalIndex].top`（列表内容坐标，含 `scrollTop`）。
- 指示线 `top = slotTop`，再 `translateY(-2px)`：2px 线的下边缘正好贴住目标槽位顶边，
  因此**不会**被吸附在槽位里的预览顶边盖住，也不会压进上一行的文字带。
- 预览 `top = slotTop`（相对自身槽位的 `transform: translateY(slotTop - 源槽位 top)`）。
- 行间距 1px、行高 40px：预览占满槽位后与下一行只会重叠 1px 透明边框，视觉无遮挡。
- 跨过分组标题时，标题也要让位。向上拖时标题跟随其上方紧邻行，向下拖时跟随其下方紧邻行。
  紧邻行没有让位时，标题保留原位。这样行与标题在过渡期间维持原有间隔，标题无需参与落点计算。

### 3.3 插入关系语义

`resolveNavDropTarget()` / `navDropRelation()`（`src/lib/navReorder.ts`）：

| 场景 | `kind` | `anchorId` | 指示线状态 |
|---|---|---|---|
| 向下移动（`finalIndex > fromIndex`） | `after` | 目标槽位上方那一行 | Drop After：该行下方插入线 |
| 向上移动（`finalIndex < fromIndex`） | `before` | 目标槽位下方那一行 | Drop Before：该行上方插入线 |
| 落回原位 / 指针无效 | `null` | — | 不显示指示线 |

判断落点与最终提交**必须**共用同一个 `finalIndex`（由 `moveEntryToIndex` 计算，
`dropIndexForPoint` 只提供插入下标），禁止「线显示在 A、实际插入 B」。

## 4. 视觉层级（沿用全局刻度，不新增数字）

```text
普通行(auto) < 原位置/让位中的行(auto) < 插入指示器(--z-content=1) < 拖拽预览(--z-sticky=5)
```

- 指示器只表达「目标插入位置」，不表达选中态；不得用 `.active` 或行边框充当。
- 预览是浮层，层级最高，但**几何上与指示器互不重叠**，因此不需要再抬高任何一层。
- 禁止用继续加 `z-index` 的方式掩盖空间重叠（层级与布局职责分别处理）。

## 5. 状态表（互斥、可组合，但不得共用一个 class）

| 状态 | 触发 | 视觉 | 实现 |
|---|---|---|---|
| Default | 无 hover/选中/拖拽 | 透明底、`--text-secondary`、手柄 `opacity .72` | `.wb-nav-item` |
| Hover | 指针在行内（非拖拽期） | `--surface-hover` 底 + `--text-primary` | `.wb-nav-item:hover` |
| Active | 当前页 | `--accent` 文字与图标、600 字重。展开时无底色，图标轨使用 `--accent-soft` 底色 | `.wb-nav-item.active` |
| Handle Hover | 指针在行内或行内控件获得焦点 | 六点图标提亮到 `--accent`，手柄背景在所有状态下均为透明 | `.wb-nav-item:hover .wb-nav-grip`、`.wb-nav-item:focus-within .wb-nav-grip` |
| Dragging | 越 6px 纵向阈值 | 独立浮起预览（抬升面 + 26% 强调描边 + `--elev-2`） | `.wb-nav-item.is-dragging` |
| Source Slot | 拖拽中 | 保留布局槽位（`transform` 不脱离文档流），邻居及被跨过的标题同步让位 | `reorderShifts()`、`navGroupDragStyle()` |
| Drop Before / After | 有效落点 | 内容区 2px 强调线，位于目标槽位顶部 | `.wb-nav-drop-indicator` |
| Invalid Drop | 指针离开列表横向范围 | 隐藏指示线；预览回自有槽位并降级描边/阴影 | `data-nav-drop-valid="false"` |
| Cancelled | Escape / `pointercancel` / 窗口失焦 / 卸载 | 预览与让位平滑回位，不提交 | `cleanup()` + `onCancel` |
| Completed | 有效松手 | 视图按新顺序重建，临时状态一次清空 | `onDrop(id, finalIndex)` |

推导铁律：**Active ≠ Dragging ≠ Drop Target**；拖拽期 `Hover` 背景被抑制
（`[data-nav-drag-phase="active"]`），不得盖住拖拽反馈；拖拽全程不切换页面。

## 6. 交互链路（真实实现）

```text
pointerdown(整行，排除 [data-nav-hide] / .wb-nav-actions)
→ useNavDragSort.beginDrag          记录源行、指针、测量 slots、注册窗口监听
→ pointermove × 阈值(6px 且纵向主导) 置 active，body.nav-reorder-dragging，注册 Escape 层
→ rAF loop                          autoScrollStep 边缘滚动 + compute
→ dropIndexForPoint                 指针内容坐标 → others 插入下标
→ moveEntryToIndex                  钳制固定入口 → finalIndex（唯一事实源）
→ reorderShifts + navDropRelation   邻居让位 / before-after 语义
→ publish({ offsetY, dropLineTop, relation, valid })  仅在 finalIndex 变化时 setState
→ pointerup                         用松手坐标重算 finalIndex
→ onDrop → useNavOrderDraft.moveTo  顺序意图层（320ms 合并写）
→ navigation_layout（SQLite）       单份真源；失败回滚并提示
```

取消路径：Escape（`overlayStack` 子层，只取消拖拽）、`pointercancel`、`blur`、
组件卸载（`useEffect` 清理）——全部走同一个 `cleanup()`，不提交排序。

## 7. 预览定位与占位机制（设计取舍）

- **吸附而非跟手**：预览位置取目标槽位，不按指针 1:1 平移。理由：
  1) 跟手必然停在行间隙上，与指示线抢占同一 2px 带（旧缺陷的结构性来源）；
  2) 吸附后预览永远在列表可视范围内，不被滚动容器裁切；
  3) 松手零跳变（预览已在最终位置），取消时按 160ms 平滑回位。
- **不做克隆预览**：预览就是被拖行本体，经 `transform` 浮起，避免两套样式漂移与重复 DOM；
  预览 `pointer-events: none`，不参与命中测试，也不触发自身 hover。
- **不叠加第二套占位**：占位 = 被拖行保留的布局槽位 + 邻居按「行高 + 行距」让位。
  额外的 ghost/spacer 会与让位后的邻居重叠（行背景透明，ghost 会透出来），
  并制造额外空白，因此明确不引入。
- **过渡**：标题、让位行与预览共用 `160ms cubic-bezier(0.2,0,0,1)`，系统启用减少动态效果时一并关闭过渡。

## 8. 响应式、滚动、性能

| 场景 | 要求 | 实现要点 |
|---|---|---|
| 窄窗 / 图标轨 | 指示线不压图标、不压 × | compact inset 20/20；拖拽仍可用 |
| 列表滚动 | 指示线与预览随内容滚动 | 二者都用内容坐标（含 `scrollTop`），绝对/相对定位在滚动容器内 |
| 边缘拖动 | 只滚列表自身，不传递滚动链 | `overscroll-behavior: contain` + `autoScrollStep` |
| DPI / 系统缩放 | 位置随实测矩形变化，不依赖固定屏幕坐标 | 拖拽开始时测量一次 `getBoundingClientRect` |
| 深浅主题 | 同一套语义 Token | `--surface-raised` / `--accent` / `--elev-2` |
| 徽标有无 | 行高稳定 40px，指示线位置不受影响 | 徽标列 `auto`，行 `min-height: 40px` |
| 动效偏好 | 尊重 `prefers-reduced-motion` | `transition/animation: none` |
| 性能 | 指针移动阶段不写库、不做全局重渲染 | 只在 `finalIndex` 变化时发布；每帧只算术，不读布局 |

## 9. 测试与验收标准（强制项）

自动化（`vitest`）：

1. `navReorder.test.ts`：`dropIndexForPoint` 边界、`resolveNavDropTarget` 的 before/after
   与首末位、`reorderShifts` 上下方向与固定入口、`autoScrollStep` 速度上限。
2. `WorkbenchShell.dragSort.test.tsx`：指示线只在有效落点出现、`top` 等于目标槽位顶部、
   指针横向离开列表时消失、预览位移等于槽位差（非指针位移）、松手一次写入、
   Escape/`pointercancel` 清理、连续快速拖拽只落最后一次、重启后顺序恢复。
3. `workbenchNavSections.test.ts`：跨组双向拖动时，只有被跨过的标题与相邻行同步位移。
4. CSS 契约：手柄轨道宽度取 `--wb-nav-handle-track`、`pointer-events: none`、
   指示器 `left/right` 使用 inset 变量且 `pointer-events: none`、预览
   `pointer-events: none` + `--z-sticky`、指示器 `--z-content`。

运行态（真实渲染，C 通道 / WebView2 页面或原生 E 通道）：

- 普通态、向上拖拽、向下拖拽、分组边界、拖拽完成、深色主题六组截图。
- 逐项确认：手柄完整可见、指示线不与图标/文字/徽标/× 重叠、只有一条线、
  预览不遮挡指示线、让位后的导航行与分组标题无重叠、行无横向跳动、松手后无残影。

只通过 `tsc` 或构建不算通过；未执行的真实运行态必须写「未验证」。

## 10. 其它可排序列表现状（仅登记，不在本条下修改）

| 位置 | 实现 | 与本规范差距 | 处置 |
|---|---|---|---|
| 设置页导航排序（`nav-visibility-list`） | 同一 `useNavDragSort`，`follow` 定位 + `nav-visibility-drop-line` | 指示线全宽（`left/right: 4px`）+ `box-shadow: 0 0 0 2px` 光晕、预览跟手，与本规范同源缺陷 | 后续统一，登记技术债 |
| 文件暂存分区（`useShelfInternalDrag`） | 目标级高亮，无排序 | 不涉及 | 不适用 |
| 分组管理（`src/grouping/GroupManager`） | HTML5 `draggable` + 自有 grip | 独立实现，视觉口径不同 | 后续统一，登记技术债 |
| 文件工作区 / 剪贴板 / 工作空间内导航 | 无同类排序或另有实现 | 待审计 | 后续审计 |

## 11. 禁止项（违反即视为未按本规范实施）

1. 只提高指示线 `z-index`、缩小/隐藏手柄、加 `!important`、用固定 px 偏移模拟位置。
2. 用导航项边框/背景充当插入指示器，或在每个行节点内重复维护目标状态。
3. 引入第二套拖拽库、重写排序与持久化、把侧边栏样式无条件套到其它拖拽组件。
4. 为了看得见线而增加列表外边距/内边距，改变行宽或行距。
5. 拖拽过程中写数据库、切换当前页、改变导航选中态。

## 12. 变更记录

| 日期 | 变更 | 证据 |
|---|---|---|
| 2026-12-05 | 建立本规范；指示器独立成层（内容区 inset + `--z-content`）、手柄轨道变量化、预览改为槽位吸附 + `--z-sticky`、无效落点隐藏指示线 | `docs/acceptance/nav-drag-visual-2026-12-05/report.md` |
| 2026-12-05 | 跨分组拖拽时让标题随相邻行同步让位，修复组首或组尾导航项移进标题所占空间的问题 | `src/workbench/workbenchNavSections.test.ts`、`scripts/acceptance-nav-drag-visual.mjs` |
