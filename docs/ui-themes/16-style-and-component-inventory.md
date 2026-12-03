# 16 · 全局 UI 架构总览与阅读导航

> 状态：导航总览（2026-11-29 建立） · 定位：只回答「体系怎么组成、各文档负责什么、先读哪一篇」，不复制 17–21 的细节事实。
> 事实基线：当前工作树源码（HEAD `7be3e5e` 之后的只读调查）；组件数与 CSS 体量以本轮源码统计为准，不沿用 `f416657` 历史快照。
> 标注：**[源码]** 本轮直接读取确认；**[测试]** 有对应守卫；**[待验证]** 本轮未运行或未截图。

## 1. 这套文档解决什么问题

Task Dock 的 UI 由两条正交的体系组成，但日常改动经常同时踩到两边：

| 体系 | 事实源 | 回答的问题 | 归属文档 |
|---|---|---|---|
| **样式体系** | `src/styles-tokens.css` + 层文件 | 颜色/圆角/阴影从哪来、规则落在哪一层、哪个入口加载了哪些文件 | [17](17-css-layer-and-style-architecture.md) / [18](18-theme-token-and-webview-contract.md) |
| **组件体系** | `src/components/ui/index.ts` | 有哪些可复用基元、Props 是什么、该用哪个、怎样接入与治理 | [19](19-ui-component-library.md) / [20](20-overlay-and-interaction-infrastructure.md) / [21](21-style-component-governance.md) |

两条体系在三个位置交汇，**改任何一边都要同时确认另一边**：

1. 组件共置 CSS（`src/components/ui/*.css`，由组件自身 `import`）；
2. 全局控件结构层（`src/styles-ui/` 8 个功能文件，由 `styles-ui.css` 聚合）；
3. 公共组件默认视觉（`src/styles-components.css`，`@layer components`）。

## 2. 样式体系与组件体系的关系

```mermaid
flowchart TD
    subgraph TOKENS["Token 事实源（单文件）"]
        T["styles-tokens.css<br/>@layer tokens<br/>Primitive → Semantic → Component"]
    end
    subgraph LAYERS["全局层文件（入口静态导入）"]
        B["styles.css<br/>@layer base"]
        TH["styles-themes.css<br/>@layer theme"]
        FL["styles-flat.css<br/>@layer flat"]
        UI["styles-ui.css → styles-ui/*.css<br/>@layer ui + 少量未分层"]
        CP["styles-components.css<br/>@layer components"]
        PG["styles-pages.css<br/>未分层"]
        RZ["styles-resizer.css<br/>未分层"]
        RS["styles-resource.css<br/>@layer base + ui"]
    end
    subgraph COMP["React 组件体系"]
        PRIM["ui 基元（34 个源码模块 / 35 个组件名）"]
        LOCAL["组件共置 CSS<br/>section-navigation / tab-strip / workspace-state"]
        SHELL["workbench 外壳 / navigation / widgets"]
    end
    T --> LAYERS
    UI --> PRIM
    CP --> PRIM
    LOCAL --> PRIM
    LAYERS --> SHELL
```

关键结论 **[源码]**：

- 主题只改 Token 赋值，不复制组件结构；两套预设共用同一套 `styles-ui/` 与组件。
- 组件不持有颜色事实：语义 Token 由 `@layer tokens` 提供，组件默认视觉由 `@layer components` 提供。
- 组件共置 CSS 是「动画层/组件独占视觉」的例外通道，不是第二套全局层（适用条件见 [17 §3.2](17-css-layer-and-style-architecture.md)）。

## 3. CSS Layer 与加载顺序（速查）

层序由 `styles.css` 首次声明后逐文件追加，**加载晚的层更高**：**[源码]**

```text
base → theme → ui → menu → flat → tokens → components →（未分层：pages / resizer / 页面 CSS / 动态 chunk）
```

| 入口 | 静态导入链（按源码顺序） |
|---|---|
| 主窗 `src/main.tsx` | styles → themes → flat → tokens → styles-ui → resource → workbench → global-search → components → pages → resizer |
| 统一工作台 `src/workspace/workspaceEntry.tsx` | styles → themes → flat → tokens → styles-ui → resource → workspace → workbench → global-search → components → pages → resizer |
| 快速捕获 / 通知 / 投屏工具栏 | themes → flat → tokens → styles-ui → 本窗口专用 CSS |
| 桌面微件 | themes → flat → tokens → styles-ui → `widgets-shell/card/elements/content/library/config`（6 个）→ `widgets-desktop.css` |

- 六个入口的「必须加载 + 先后顺序」由 [`src/styles-entry-contract.test.ts`](../../src/styles-entry-contract.test.ts) 锁定；裸根布局规则由 [`src/styles-entry-scope.test.ts`](../../src/styles-entry-scope.test.ts) 与 `scripts/entryCssScope.mjs` 锁定。**[测试]**
- 另有 `context-menu`、`tab-hint` 两个独立 WebView 入口，目前只加载 themes + flat + 自有 CSS，未加载 tokens/styles-ui；未纳入六入口契约，登记为待决策项（见 [18 §10.4](18-theme-token-and-webview-contract.md)）。**[源码]**

## 4. 组件库层次（按公开出口统计）

`src/components/ui/` 共 **34 个源码模块**（含 `index.ts`；28 个 `.tsx` + 6 个 `.ts`），共 **35 个组件名**（31 个公开 + 4 个内部）；`ui/index.ts` 公开 **31 个组件 + 5 个 Hook + 1 个纯函数**（37 个值导出），另有 **44 个类型导出**。**[源码]**

| 层次 | 内容 | 是否经 `ui/index.ts` |
|---|---|---|
| 基元（公开） | Select / Combobox / NumberInput / SearchField / DatePicker / DateTimePicker / Checkbox / Switch / Popover / DropdownMenu / SplitButton / Dialog / ConfirmDialog / Tooltip / SectionTabs / SectionNavigation / StatusBadge / EmptyState / WorkspaceState / WorkspacePanel / CollapsibleSection / PageHeader / DataCard / AgentIcon / NavIcons（6 枚导航图标） / PointerClickIcon | ✓ |
| 基元（内部/历史） | AppIcon、CalendarGrid、PointerMenu、TooltipLayer | ✗，按路径引入 |
| Hook / 纯函数 | `useOverlayLayer` / `useFocusTrap` / `useFocusRestore` / `useTabStrip` / `useRovingRadioGroup`；`radioTabIndex` | ✓ |
| 未进 barrel 的模块级导出 | `positioning.ts` 全部类型与函数、`overlay.ts` 的 `scrollIntoViewIfNeeded` / `focusableWithin` / `findOverlayPortal`、`sectionNavKeyboard.ts` | ✗，模块内部契约 |
| 外壳层 | `src/workbench/`（WorkbenchShell、WorkspaceSplit…） | 不适用，按业务目录引入 |
| 业务装配层 | `src/components/navigation/`、`src/components/widgets/` | 不适用 |

完整 Props、适用/不适用边界与使用热度见 [19](19-ui-component-library.md)；本节只作导航。

## 5. Overlay 基础设施依赖关系

任何弹层都必须复用同一条链路，不得自建定位或 Escape：**[源码]**

```mermaid
flowchart LR
    PURE["positioning.ts<br/>纯函数：placement / flip / shift / constrain"] --> POP["Popover"]
    PURE --> PM["PointerMenu"]
    OS["lib/overlayStack.ts<br/>唯一 Escape 分发器"] --> POP
    OS --> PM
    OS --> DLG["Dialog / ConfirmDialog"]
    OV["overlay.ts<br/>useOverlayLayer / useFocusTrap / useFocusRestore"] --> POP
    OV --> PM
    OV --> DLG
    POP --> MENU["DropdownMenu / Select / Combobox / DatePicker / DateTimePicker / Tooltip"]
    POP --> SB["SplitButton（右侧菜单触发）"]
```

- 弹层注册、优先级、portal、焦点归还与键盘契约见 [20](20-overlay-and-interaction-infrastructure.md)。
- 业务侧定位参数规范见 [global-popup-positioning-standard](../architecture/ui/global-popup-positioning-standard.md)，新增/修改弹层必须遵守其中 §12。

## 6. 六个 WebView 的样式契约（总表）

| 窗口 | 核心层（themes/flat/tokens/ui） | 骨架与公共层 | 专用样式 | 契约测试 |
|---|---|---|---|---|
| 主窗 | ✓ | base + components + pages + resizer + resource | workbench / global-search | ✓ |
| 统一工作台 | ✓ | 同主窗 + workspace.css | workspace / workbench / global-search | ✓ |
| 快速捕获 | ✓ | — | styles-capture.css | ✓ |
| 通知 | ✓ | — | styles-notifications.css | ✓ |
| 投屏工具栏 | ✓ | — | projection-controls.css（+ 自有提示层） | ✓ |
| 桌面微件 | ✓ | — | widgets 6 个功能 CSS + widgets-desktop.css | ✓ |

「核心四层缺一即分叉」的成因、矩阵细节与新增窗口流程见 [18 §10](18-theme-token-and-webview-contract.md)；层文件职责与未分层边界见 [17 §3–§4](17-css-layer-and-style-architecture.md)。

## 7. 17–21 阅读顺序

按「先空间、再取值、再组件、再交互、最后流程」读，避免把治理流程当事实表：

| 顺序 | 文档 | 什么时候读 | 不负责什么 |
|---|---|---|---|
| 1 | [17 CSS Layer 与样式架构](17-css-layer-and-style-architecture.md) | 新增/搬迁 CSS、判断规则该写哪、排查「写了不生效」 | 不定义 Token 取值，不定义组件 Props |
| 2 | [18 主题、Token 与多 WebView 契约](18-theme-token-and-webview-contract.md) | 改颜色/圆角/阴影、加主题、加窗口、查未定义 Token | 不描述组件行为 |
| 3 | [19 公共组件库](19-ui-component-library.md) | 选组件、改 Props、加基元、查导出与测试缺口 | 不描述层序 |
| 4 | [20 弹层与交互基础设施](20-overlay-and-interaction-infrastructure.md) | 写弹层/菜单/右键/模态、排查 Escape 与焦点 | 不描述页面样式 |
| 5 | [21 样式与组件工程治理](21-style-component-governance.md) | 提交前自查、评审、多 Agent 写域与废弃策略 | 不复制 17–20 的事实表 |

当前规范入口为 17–21；01/08/09 是 v0.6 设计意图与历史 API，14 是 Design System v1.0 的命名与设计原则，15 是导航专项；**与源码冲突时以源码和 17–21 为准**（差异登记在各篇「源码与旧文档差异」）。

## 8. 源码、测试与文档的权威边界

| 层 | 权威范围 | 冲突处理 |
|---|---|---|
| 源码 | Token 实际取值、层声明、组件 Props/ARIA、入口 import 链 | 最高优先级 |
| 测试 | 被守卫锁死的契约（入口矩阵、层序、作用域、主题不透明面、键盘） | 源码行为的可执行证据；测试未覆盖不等于允许 |
| 17–21 | 当前工程实现规范与边界解释 | 与源码冲突时改文档 |
| 01/08/09/14/15 | 设计意图、历史 API、专项规范 | 只作参考，不复制其事实表 |
| 06/07/10–13 | 历史验收记录 | 只用于追溯，不代表当前版本通过 |

## 9. 快速定位表

| 我要找… | 去这里 |
|---|---|
| 颜色/圆角/阴影的真实值 | `src/styles-tokens.css`；文档 [18 §4](18-theme-token-and-webview-contract.md) |
| 某条规则为什么被覆盖 | [17 §2](17-css-layer-and-style-architecture.md)、`styles-entry-scope.test.ts` |
| 某个组件有哪些 Props | `src/components/ui/<Name>.tsx`；文档 [19 §3](19-ui-component-library.md) |
| 该用 EmptyState 还是 WorkspaceState | [19 §3.D](19-ui-component-library.md)（两者边界） |
| 弹层 Escape/焦点/portal 规则 | [20 §3–§7](20-overlay-and-interaction-infrastructure.md) |
| 新增组件/页面/CSS/窗口的流程 | [21 §2–§6](21-style-component-governance.md) |
| 六入口加载矩阵 | `src/styles-entry-contract.test.ts`；[18 §10.2](18-theme-token-and-webview-contract.md) |
| 历史验收结论 | [ui-themes/README.md](README.md) 的历史段 |

## 10. 变更记录

- 2026-11-29：建立本文；按当前源码重新统计 30 个 ui 模块 / 26 个组件名 / 22 个公开组件 + 5 Hook + 1 纯函数，六入口矩阵与 17–21 阅读顺序；登记 context-menu / tab-hint 两入口未加载 tokens/ui 的现状。
- 2026-11-29（统计复核）：以 `ui/index.ts` 的 AST 重新统计为 33 个模块 / 29 个组件名 / 25 个公开组件 + 5 Hook + 1 纯函数 / 43 个类型导出；公开基元表补 `WorkspacePanel`、`PageHeader`、`DataCard`。上一版把 `SectionTabs`/`SectionNavigation` 等已导出组件漏计，旧数 22 作废。**[源码]**
- 2026-12-01：新增 `NavIcons.tsx`（6 枚导航核心图标）并统一导出；统计更新为 34 个模块 / 35 个组件名 / 31 个公开组件 + 5 Hook + 1 纯函数 / 37 个值导出 / 44 个类型导出。图标映射与主题约束见 [19 §3.E](19-ui-component-library.md#e-图标)。
