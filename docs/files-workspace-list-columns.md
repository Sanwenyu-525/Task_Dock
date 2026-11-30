# 文件工作区列表列：表头对齐与列宽拖拽

日期：2026-11-22（2026-11-30 修订列边界/行尾线语义）
范围：`src/components/files/FileList.tsx`、`files.css`、
`src/lib/filesWorkspace/columnWidths.ts`、`persist.ts`、`src/store/useFilesWorkspaceStore.ts`

## 1. 对齐契约（更正 R13 结论）

R13（`FileList.headerAlign.test.tsx`）曾约定「表头全部左对齐、数据行时间/大小右对齐」。
2026-11-22 经用户确认改为**全部左对齐**（Windows 11 风格）：数据行时间/大小列不再
`justify-self: end` + `text-align: right`，与表头同起点。列轨道仍由
`.fw-row, .fw-list-head` 共用同一套 `--fw-col-*`（单一事实源不变）。

## 2. 表头列宽拖拽（列边界语义，2026-11-30 修订）

> 2026-11-30 更正：本节旧版写的「拖手柄调整手柄右侧那一列」与现行实现不符。
> 现行手柄骑在三条**列边界**上，拖动同时改边界两侧的两列；旧描述作废。

- 手柄 `.fw-col-handle` 渲染在 **name-time / time-size / size-type** 三条列边界上
  （表头内，骑进 8px 列距），分隔线静止可见（`--border-subtle`），悬停/拖拽/聚焦变强调色。
- 拖动只移动被抓住的那条分隔线：**左列 +delta、右列 -delta** 互补增减（总宽恒定），
  其余列与其他分隔线不动；名称列是前置 `minmax(0, 1fr)` 弹性列，只受保底约束、不落存储。
- 钳制：两侧列各自 `MIN/MAX_COL_WIDTHS` + 名称列保底 96px（`maxForName` 按容器宽换算）。
  任一侧到限后分隔线停在钳制点（与 Windows 一致）。
- 键盘 ←/→ 跟随视觉：→ = 分隔线右移（左列变宽 / 右列变窄），← = 分隔线左移；双击复位受影响列。
- 窄栏断点（560/440px）隐藏列时同步隐藏对应手柄；360px 的时间列缩窄仍由 CSS 兜底。
- 表头列与手柄**列与行双双显式定位**（`grid-column: N; grid-row: 1`）：只定列不定行时，
  auto 布局会跳过被手柄占据的单元格，把时间/大小/类型表头挤到隐式第 2 行（真机回归案例）。

## 2.1 行尾竖线：留白 + 列宽级联（2026-11-30）

- **位置**：`.fw-list-head::after` 画在 `right: var(--fw-trail-ghost)`（默认 16px），与行内
  悬停删除按钮右缘共线；手柄 `.fw-col-handle--trail` 骑在这条线上，拖动改的是
  「行尾纯空白宽度」`trailGhost`（4–120）。
- **向左拖（宽栏 > 560px）**：线左移 → 预留带 `trailPadFor(ghost)` 变宽 → 列区收窄。
  `applyTrailResize` 以表头内容盒宽为几何基准（左侧 chrome 55px），按
  **类型 → 大小 → 修改日期 → 名称** 从右往左逐列压到 `MIN_COL_WIDTHS`（40/48/72）；
  一列到底后不再变窄，剩余位移转给左边一列；名称列只在三列都到底后吸收余量，
  保底 `MIN_NAME_WIDTH=96`。列宽减少量 = 预留带增加量，名称列不会被线整排拖走。
- **向右拖**：按同一顺序回涨到**压缩前基线** `trailBaseWidths`（完整三列），不是 `MAX_COL_WIDTHS`；
  回到默认留白 16px 时清空基线。基线持久化在同一状态，跨手势/重启可恢复；用其他手柄改列宽
  （`setColWidths`）时基线失效，回拖只移动留白、不恢复固定列。
- **窄栏（≤ 560px，类型列被 CSS 隐藏）**：退回 `applyTrailDrag` 只调留白，不压缩不可见列。
- **双击**：留白回 16px，并把行尾线压缩过的列宽回滚到基线（没有基线时只复位留白）。
- **键盘 ←/→**：步进 8px，走同一套级联/恢复；aria 文案「调整行尾留白与列宽」。
- 列宽回涨到默认值时删除对应 `colWidths` 键（「只存定制列」的持久化口径不变）。

## 3. 持久化

列宽存入文件工作区既有设置键 `file_workspace_layouts` 的 `PersistedState.colWidths`
（仅记录用户改过的列，`normalizeColWidths` 丢弃非法/越界值）。旧数据缺失该字段回默认，
版本仍为 1，向后兼容；空列宽不写键（快照与归一形态一致，往返稳定）。全分栏共享一份列宽。

行尾留白 `trailGhost`（4–120，默认 16）与压缩基线 `trailBaseWidths`（完整三列）也写在同一状态；
基线只在 `trailGhost > 默认值` 时有效，归一化时过期基线丢弃；旧数据缺失基线时回拖不恢复固定列，
只移动留白（向后兼容）。

## 4. 表头点击排序（2026-11-28）

- 列名本身是 `<button class="fw-head-sort">`，覆盖整列宽度（`width:100%; align-self:stretch`），
  点击文字或箭头都触发排序；右侧 `ArrowUp`/`ArrowDown` 只是方向指示，不是独立按钮。
- 当前列 `.is-sorted` 用 `--text-primary` 高亮，箭头 opacity 1；非当前列箭头 opacity 0.45，
  悬停到 1。降序显示向下箭头，升序显示向上箭头。
- 同列再点切换方向；换列时名称/类型默认升序，修改日期/大小默认降序。排序状态仍写
  `FolderTab.sortField/sortAsc`，与网格工具栏排序菜单共用，不新增第二套状态。
- 与列宽拖拽共存：`.fw-col-handle` 仍以 `z-index:3` 覆盖列边界，拖拽优先；按钮不画背景/边框，
  避免表头变成一排控件。键盘 Tab 可聚焦按钮，Enter/Space 触发。
- 表头含按钮后不能留在 `role="listbox"` 内：`FileList` 用「表头 + `display:contents` listbox
  包装行」保持滚动几何不变，详见架构文档 §20.4。

