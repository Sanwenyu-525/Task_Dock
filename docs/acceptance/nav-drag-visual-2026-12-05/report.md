# 全局侧边栏拖拽交互修复与视觉规范落地（2026-12-05）

> 文档状态：Active（当次任务验收报告，长期规范见 [22 可排序导航拖拽视觉与状态规范](../../ui-themes/22-navigation-drag-visual-spec.md)）
> 文档类型：Feature Dossier（验收报告）
> 责任模块：Workbench Shell / 全局导航
> 维护角色：Workbench Shell Maintainer
> 最后更新：2026-12-05
> 最后源码核对：2026-05-12 → 2026-12-05
> 核对基准：提交 `e3c8096`（本任务源码 + 文档 + 验收脚本）；工作树其余改动属他人进行中任务
> 适用范围：Desktop（大型工作台）
> 事实依据：`src/workbench/WorkbenchShell.tsx`、`src/workbench/workbench.css`、`src/hooks/useNavDragSort.ts`、`src/lib/navReorder.ts`、`src/workbench/WorkbenchShell.dragSort.test.tsx`、`src/lib/navReorder.test.ts`、本目录 `geometry.json` 与 `screenshots/`
> 替代关系：无

---

## 1. 结论先行

| 维度 | 结果 |
|---|---|
| 验收结论 | **CONDITIONAL PASS** |
| 已实现 | 手柄轨道变量化 + 独立插入指示器（内容区 inset / `--z-content` / 2px 无光晕）+ 槽位吸附预览（`--z-sticky` / 指针穿透 / 抬升面 + 轻描边 + `--elev-2`）+ 无效落点降级 + 拖拽期 hover/× 抑制 |
| 已测试 | `vitest` 118 项（50 + 13 + 55）全绿；`tsc` 改动文件 0 错误；`vite build` 通过 |
| 已验证 | C 通道真实浏览器渲染（生产 bundle + IPC mock）：浅色 / 深色 / 1440 / 1920 / 1280 / 图标轨 72px / 3× 放大共 13 张截图、11 组逐项几何测量 |
| 未验证 | 原生 Tauri 窗口（E 通道）真实拖拽；Windows 125%/150% 系统缩放下的原生渲染；真实 SQLite 重启恢复（单测覆盖，未在原生实例验证） |
| 条件 | 吸附式预览改变了「跟手」手感；主观手感与产品确认、以及原生运行态补充验证，是转入 PASS 的前置 |

## 2. 截图问题的真实根因

不是 z-index 数值问题，而是**插入指示器与拖拽预览共用同一段空间**：

1. **指示线全宽**：`.wb-nav-drop-line` 用 `left: 8px; right: 8px` 相对整个列表定位，横跨手柄列与行尾操作列；
   它表达的是「整条侧栏的位置」，而不是「导航内容区的位置」。
2. **层级与几何倒置**：预览 `--z-content`(1)、指示线 `--z-sticky`(5)。预览按指针 1:1 跟手，
   必然停在行间隙（即指示线所在 2px 带）上，于是 1 层的预览被 5 层的线压在下面/上面半像素，
   线直接切过六点手柄与行文字。
3. **光晕放大**：`box-shadow: 0 0 0 2px var(--accent-soft)` 把 2px 线扩成 6px 视觉带，
   手柄轨道与相邻行边缘被一起吞掉，截图里表现为「紫色横线压在图标上」。
4. **预览不像浮层**：被拖行只是平面平移（`background: --surface-raised` + 26% 描边、无阴影），
   与指示线同处一张平面，没有距离感，进一步放大「谁压谁」的歧义。
5. **Hover 与拖拽叠加**：指针捕获让被拖行在拖拽期间仍是 `:hover`，
   行 hover 背景与 `.wb-nav-hide` 的 hover 显形都会盖住拖拽反馈（预览上会跳出一个点不动的 ×）。

## 3. 原有架构与调用链（修复前 → 修复后一致的部分）

```text
pointerdown(整行，排除 [data-nav-hide] / .wb-nav-actions)
→ useNavDragSort.beginDrag          记录源行 / 指针 / 测量 slots / 注册窗口监听
→ pointermove × 阈值               6px 且纵向主导 → active（body.nav-reorder-dragging + Escape 层）
→ rAF loop                         autoScrollStep（边缘自滚）+ compute
→ dropIndexForPoint                → 插入下标
→ moveEntryToIndex                 固定入口钳制 → finalIndex（唯一事实源）
→ reorderShifts                    → 邻居让位
→ publish                          → setState（仅在 finalIndex / valid 变化时）
→ pointerup                        用松手坐标重算 → onDrop → useNavOrderDraft.moveTo（320ms 合并写）
→ navigation_layout（SQLite）       失败回滚 + 就地提示
```

Escape / `pointercancel` / `blur` / 组件卸载 → `cleanup()`：不提交、不写库。

本轮**未改**这条链路：写入协议、意图层、跨组归属（`reconcileLeftGroups`）、点击/× / 键盘（`Alt+↑/↓`）路径、
`navigation_layout` v1 与设置页排序的持久化。

## 4. 设计调整与技术取舍

| 决策 | 取舍理由 | 代价 / 风险 |
|---|---|---|
| 插入指示器独立成层，水平边界只用内容区 inset 变量 | 线与手柄/图标/徽标/× 在**布局上**不可能相交，不依赖层级压制 | 图标轨（72px）需要单独覆盖 inset |
| 指示线 2px、去掉 `box-shadow` 光晕、`--radius-pill` | 恢复「一条线」的语义，不再吞掉行边缘 | 深色主题下需要靠 `--accent` 自身对比度（实测 `rgb(129,140,248)` 可读） |
| 预览**吸附目标槽位**（`positioning: "snap"`） | 跟手平移必然与指示线抢行间隙；吸附后几何上零重叠、松手零跳变、不被滚动容器裁切 | 失去「完全跟手」的手感，改为「跨过中心线滑动一格」 |
| 预览复用行本体（不克隆 DOM） | 避免两套样式漂移、避免出现两个高对比同行项 | 预览是同一个元素，只能通过 `pointer-events: none` + `--z-sticky` 表达浮层 |
| 不引入额外 ghost / spacer 占位 | 让位机制会把行平移进源槽位，额外 ghost 会透出并制造空白（规范 §7 明列禁止） | 「原位置」表现为让位后的空档，而非独立占位块 |
| 无效落点 = 指针横向离开列表 | 纵向离开仍要能落点（边缘自滚依赖它） | 甩出侧栏外松手会取消排序（符合「拖到别处就放弃」的预期） |
| 手柄轨道保留 24px（未取 28–32 建议值） | 项目工作空间侧栏按 26px gutter 对齐全局导航，改宽会扩散到其他模块（本轮明确禁止） | 与任务书「建议 28–32px」不一致，已在此登记为有意偏差；实际热区是整行 40px 高 |
| 拖拽期 × 强制 `opacity: 0` | 指针捕获使预览行长期 `:hover`，`hover .wb-nav-hide` 会盖掉 `:disabled` 的 `opacity:0` | 无（拖拽本就不允许隐藏入口） |

## 5. 实际修改文件与方法

| 文件 | 方法 / 位置 | 改动 |
|---|---|---|
| `src/lib/navReorder.ts` | 新增 `resolveNavDropTarget`、`navDropRelation`、`NavDropTarget`/`NavDropKind`/`NavDropRelation` | 把「落点下标」升级为「插在哪两行之间 + before/after + 锚点」，与 `dropIndexForPoint` 同源（前者调用后者，不允许两套数字） |
| `src/hooks/useNavDragSort.ts` | `NavDragSortOptions`（`positioning`、`requireInsideX`）、`NavDragSortView`（`previewTop`、`relation`、`valid`）、`compute()`、`publish()`、`beginDrag()`、`onMove`/`onEnd` | 预览位移改为「目标槽位 − 源槽位」（`snap`）；横向越界即无效并回自有槽位；会话记录 `lastClientX` 与列表左右边界；`publish` 去重条件加入 `valid`；`follow` 模式保持原行为（设置页排序不受影响） |
| `src/workbench/WorkbenchShell.tsx` | `useNavDragSort({ positioning: "snap", requireInsideX: true })`；`.wb-nav-items` 挂 `data-nav-drag-phase`；指示器改名 `.wb-nav-drop-indicator` 并带 `data-nav-drop-relation/-anchor`；行加 `data-nav-drop-valid` | 只改视觉/状态接线，未改排序提交、点击、×、键盘与持久化调用 |
| `src/workbench/workbench.css` | `.wb-nav`（几何单一事实源 `--wb-nav-handle-track/-actions-track/-col-gap/-pad-inline-*/--wb-nav-indicator-inset-*`）、`.wb-nav-grip`、`.wb-nav-item.is-dragging`、`.wb-nav-drop-indicator`、`[data-nav-drag-phase="active"]` 抑制规则、图标轨 inset | 指示器从「全宽横线 + 光晕 + `--z-sticky`」改为「内容区 2px 线 + `--z-content` + `translateY(-2px)`」；预览从「平面平移 + `--z-content`」改为「吸附浮层 + `--z-sticky` + `pointer-events:none` + `--elev-2`」 |
| `src/workbench/WorkbenchShell.dragSort.test.tsx` | 新增「向上拖拽：指示线 / 横向离开列表」用例、新增「独立插入指示器与浮起预览」CSS 契约、更新旧断言 | 断言改为「指示线 top = 目标槽位顶部、预览位移 = 槽位差、`relation` before/after、无效落点无指示线」 |
| `src/lib/navReorder.test.ts` | 新增 `describe("目标间隙与 before/after 语义")` | 3 项：落点解析（中/首/末）、上下方向的 before/after、落回原位与越界返回 null |
| `docs/ui-themes/22-navigation-drag-visual-spec.md` | 新增 | 长期规范：几何契约、层级、状态表、调用链、响应式/性能、测试与验收标准、禁止项、技术债 |
| `docs/ui-themes/README.md`、`docs/README.md`、`docs/ARCHITECTURE.md` | 索引与架构条目 | 把 22 纳入「当前工程实现规范 17–22」，并在导航排序史里补 2026-12-05 条目 |
| `scripts/acceptance-nav-drag-visual.mjs` | 新增 | 可复现的真实渲染验收脚本（Playwright 驱动 `workbench-preview.html`，输出截图 + `geometry.json`） |

## 6. 修改前后视觉层级对比

| 层 | 修复前 | 修复后 |
|---|---|---|
| 普通行 | `auto`（透明底） | 同左（未改） |
| 行 hover / active | `--surface-hover` / 强调文字 | 同左；**拖拽期对非预览行抑制 hover 底色** |
| 原位置占位 | 无独立表达（被拖行自己平移） | 同左，但行不再离开文档流：让位 + 槽位吸附共同表达，无额外 ghost |
| 插入指示器 | `.wb-nav-drop-line`，`--z-sticky`(5)，`left/right: 8px`，2px + 2px 光晕 | `.wb-nav-drop-indicator`，`--z-content`(1)，`left = inset-start`、`right = inset-end`，2px、无光晕 |
| 拖拽预览 | 被拖行本体，`--z-content`(1)，平面平移，无阴影 | 被拖行本体，`--z-sticky`(5)，**吸附槽位**，抬升面 + 26% 描边 + `--elev-2`，`pointer-events: none` |

实测几何（1440×900，浅色，向下拖拽「文件工作区」越过「Agent」）：

| 量 | 值 |
|---|---|
| 指示线 | `top 307.3 → 309.3`，`left 41`，`right 159`（2px 高） |
| 预览 | `top 309.3 → 349.3`，`left 9`，`right 193` |
| 线底 ↔ 预览顶 | `0.0px`（贴边、不重叠） |
| 手柄轨道 | 行左 9 + 2 + 24 → 线左端 41（起于手柄列之后 6px 呼吸位） |
| 行尾操作列 | × 左 164 → 线右端 159（留 5px） |
| 与手柄/图标/名称/徽标/× 的相交 | **0** 项 |
| 拖拽期 × 不透明度 | `0`（`disabled`） |

## 7. 更新的长期工程文档

- 新增 [22 可排序导航拖拽视觉与状态规范](../../ui-themes/22-navigation-drag-visual-spec.md)（Active Specification）：
  职责分离表、几何契约（含 inset 校验算式）、层级、11 个状态的触发表、调用链、响应式与性能约束、
  测试与验收标准、禁止项、其它可排序列表现状（技术债）。
- `docs/ui-themes/README.md` / `docs/README.md`：工程实现规范范围 17–21 → **17–22**。
- `docs/ARCHITECTURE.md`：导航条新增 2026-12-05「导航拖拽视觉重构」六条要点，指向 22。

## 8. 实际执行的测试与结果

| 命令 | 结果 |
|---|---|
| `npx vitest run src/workbench/WorkbenchShell.dragSort.test.tsx` | **50 passed** |
| `npx vitest run src/lib/navReorder.test.ts` | **13 passed** |
| `npx vitest run src/lib/navVisibility.test.ts src/hooks/useNavOrderDraft.test.tsx src/lib/navOrderIntent.test.ts` | **55 passed** |
| `npx tsc --noEmit` | 4 error，**全部在他人未提交任务的文件**（`FilesWorkspacePanel.previewPane.test.tsx`、`creative/development/GitRiskPanel.tsx`）；本次改动文件 0 error |
| `npx vite build` | 通过（26–37s，仅 chunk 体积提示） |
| `node scripts/styles-guard.mjs` | 通过（暂存后复跑：「2 个样式文件：未新增字面值，通过」） |
| `node scripts/docs-check.mjs --strict` | FAIL（仓库既有 21 error / 63 warning，**本次新增文档 0 error 0 warning**，明细见下） |
| `node scripts/architecture/size-guard.mjs` | FAIL（全仓 20+ 文件超限，**本任务 2 个文件为历史超限**，见 §10 风险 8） |
| `node scripts/acceptance-nav-drag-visual.mjs` | 13 张截图 + 11 组几何测量，全部符合预期 |

`tsc` 剩余 4 项的归属（`git status` 显示这两个文件是他人进行中改动）：

```text
src/components/files/FilesWorkspacePanel.previewPane.test.tsx(108,3) TS2353
src/components/files/FilesWorkspacePanel.previewPane.test.tsx(110,7) TS6133
src/workbench/creative/development/GitRiskPanel.tsx(566,17) TS2367
src/workbench/creative/development/GitRiskPanel.tsx(755,40) TS2304
```

## 9. 真实运行态验证证据（C 通道）

通道：`npx vite build` → `node scripts/make-preview.mjs` → `node scripts/serve-preview.mjs` →
`node scripts/acceptance-nav-drag-visual.mjs`（Playwright + 真实指针事件，驱动 `workbench-preview.html`，
即生产 bundle + IPC mock）。**不是原生 Tauri 窗口**，因此按项目验收路由记为 C 通道。

| 截图 | 场景 | 关键观察 |
|---|---|---|
| [01-nav-normal-light.png](screenshots/01-nav-normal-light.png) | 普通态（1440×900） | 手柄低对比、行宽 184 恒定 |
| [02-nav-drag-down-light.png](screenshots/02-nav-drag-down-light.png) | 向下拖拽 | 线在手柄列之后起、在 × 之前止；预览吸附到 Agent 之后 |
| [03-nav-after-drop-light.png](screenshots/03-nav-after-drop-light.png) | 松手完成 | 无指示线、无残留 transform、顺序已变更 |
| [04-nav-drag-up-light.png](screenshots/04-nav-drag-up-light.png) | 向上拖拽 | `relation=before`，线在首行上方边界 |
| [05-nav-cancelled-light.png](screenshots/05-nav-cancelled-light.png) | Escape 取消 | 顺序不变、无指示线、无浮起 |
| [06-nav-drag-group-boundary-light.png](screenshots/06-nav-drag-group-boundary-light.png) | 分组边界 | 跨组落点线位置正确、分组标题不重复 |
| [07-nav-invalid-drop-light.png](screenshots/07-nav-invalid-drop-light.png) | 无效落点 | 线消失、预览回自有槽位、描边/阴影降级 |
| [08-nav-drag-down-dark.png](screenshots/08-nav-drag-down-dark.png) | 深色（1920×1080，24 寸） | 线 `rgb(129,140,248)` 可读、浮层抬升面可见 |
| [09-nav-drag-1280.png](screenshots/09-nav-drag-1280.png) | 13 寸（1280×800） | 位置随实测矩形变化，无固定屏幕坐标 |
| [11-nav-compact-drag.png](screenshots/11-nav-compact-drag.png) | 图标轨 72px | 线 `left 25 / right 49`（in 5..69），不压手柄与 × |
| [10-nav-drag-zoom.png](screenshots/10-nav-drag-zoom.png) / [12-nav-drag-dark-zoom.png](screenshots/12-nav-drag-dark-zoom.png) | 3× 放大 | 线与手柄、图标、文字、× 的间距可直接目视 |

`geometry.json` 中 11 组记录的关键字段（节选）：

```text
向下拖拽 | line 41..159 / top 307.3 | preview top 309.3 | gap 0 | overlaps 0 | hide 0
向上拖拽 | line 41..159 / top 143.3 | preview top 145.3 | gap 0 | overlaps 0 | relation before
图标轨   | line 25..49  / top 246   | preview top 248   | gap 0 | overlaps 0 | compact true / navWidth 72
无效落点 | indicatorCount 0 | preview 回 227.3（自有槽位） | valid false
松手/取消 | indicatorCount 0 | dragging 0 | transforms 全 none
```

## 10. 未验证的范围与剩余风险

1. **原生 Tauri 窗口（E 通道）**：本轮未启动应用实例做原生拖拽（避免抢占用户桌面与光标）。
   C 通道用的是同一份前端 bundle，但没有原生 WebView2 + 系统层 DPI 参与。
2. **系统缩放 125%/150%**：只在浏览器 `deviceScaleFactor: 2` 下渲染过；Windows 原生缩放的
   亚像素取整（尤其 2px 线的位置）未在原生窗口逐档验证。
3. **真实 SQLite 持久化与重启恢复**：单测覆盖（含失败回滚、连续快速拖拽、重挂载恢复），
   但未在原生实例落库后重启比对。
4. **主观手感**：跟手 → 吸附是可见的行为变化；截图与几何证明「不遮挡、不错位」，
   但「跟手程度」需产品/用户确认。
5. **图标轨拖拽期的名称 tooltip**：指针捕获让预览行保持 hover，compact 下会弹出与拖拽无关的
   名称提示（既有行为，本轮未处理，建议后续在拖拽开始时临时摘除 `data-tip`）。
6. **`docs-check --strict` 全仓 FAIL**：21 项既有错误分布在 `docs/apps/browser/README.md`、
   `docs/V05_ROUND2_ACCEPTANCE.md` 等历史/他人文档；本次新增与修改文档未引入新错误。
7. **样式守卫口径**：`styles-guard` 只检查暂存区；已在暂存后复跑，结果见 §12。
8. **文件规模门禁（`size-guard`）全仓 FAIL**：20+ 文件超基线，其中本任务触及的 `WorkbenchShell.tsx`
   （3909 行 / 基线 3507）与 `workbench.css`（3486 行 / 基线 3311）本就超限，本轮净增 +26 / +58 行
   （加注释与新规则，同时删掉旧 `.wb-nav-drop-line` 全宽线与光晕）。按 AGENTS.md「最小改动、不顺手重构」，
   本轮不做拆分；建议后续按 `CODING_STANDARDS §11` 把导航区与拖拽层从 `WorkbenchShell` 拆出、
   导航样式从 `workbench.css` 分文件。

## 11. 其他模块发现的同类问题（只登记，未修改）

| 模块 | 实现 | 差距 | 处置 |
|---|---|---|---|
| 设置页导航排序（`nav-visibility-list` + `styles.css` 的 `.nav-visibility-drop-line`） | 同一 `useNavDragSort` 的 `follow` 模式 | 指示线 `left/right: 4px` 全宽 + `box-shadow: 0 0 0 2px` 光晕、预览跟手 —— 与本轮修复前的侧栏同源 | 建议下一轮按 22 统一（同 hook 加 `positioning: "snap"` 即可复用） |
| 分组管理（`src/grouping/GroupManager.tsx`） | 原生 HTML5 `draggable` + 自有 grip | 无插入指示线，用行高亮表达落点；口径与本规范不同 | 建议审计后按 22 §5 状态表对齐 |
| 文件工作区 / 剪贴板 / 工作空间内导航 | 无同类排序或另有实现 | 未审计 | 纳入后续可排序列审计清单 |
| 文件暂存内部拖拽（`useShelfInternalDrag`） | 目标级高亮 | 不涉及插入线 | 不适用 |

## 12. 交付核对

- 改动文件：见 §5（源码 4 个 + 测试 2 个 + 文档 4 个 + 验收脚本 1 个 + 本报告与截图目录）。
- 暂存复核：`git diff --cached` 只包含本任务路径（26 个文件，无他人改动）。
- 样式守卫：暂存后复跑通过（`2 个样式文件：未新增字面值`）。
- `docs-check` 定向：错误文件集为 `docs/apps/browser/README.md`、`docs/V05_ROUND2_ACCEPTANCE.md`、
  `docs/component-library/13-V3.1纠偏与验收报告.md`、`docs/acceptance/ui-refine-round2-2026-12-05/report.md`、
  `src-tauri/src/db/migrations.rs`；本任务文档均不在其中。
- 提交：`e3c8096` — `fix(nav): 独立插入指示器 + 固定手柄轨道 + 槽位吸附预览`；本报告补记单独提交。
- 工作树：提交后本任务相关路径 `git status` 干净，剩余 290 项均为他人进行中改动（未触碰）。
