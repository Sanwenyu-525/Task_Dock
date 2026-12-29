# 24 · 加载状态（Loading States）规范

> 2026-12-13 · 源码基线：`src/components/ui/Spinner.tsx`、`src/components/ui/LoadingState.tsx`、`src/styles-components.css`。
> 样式架构与 Token 契约见 [17 · 全局样式架构](17-css-layer-and-style-architecture.md)、[18 · 主题、Token 与多 WebView 契约](18-theme-token-and-webview-contract.md)；组件分层与导出契约见 [19 · 公共组件库](19-ui-component-library.md)；新增/改造守卫见 [21 · 样式与组件工程治理](21-style-component-governance.md)。

## 1. 适用范围与唯一加载语汇

全项目只允许一套加载指示：**带箭头的圆环匀速旋转**（`Spinner` 基元）+ 可选主文案/说明两层文字（`LoadingState` 占位区块）。历史遗留写法（`lucide` 的 `Loader2` / `LoaderCircle`、各页面 `.spin` / `.ws-spin` / `.notes-spin` / `.tp-spin` / `.fw-op-spinner` 等自定义皮肤、纯文字「正在加载…」）不再新增，按第 7 节映射表逐步迁移。

分工：

- `Spinner`：只负责**一个**加载指示的视觉与动效，不含文案、留白与布局；用于按钮徽标、工具栏图标、行内提示等。
- `LoadingState`：负责**占位区块**的排版与语义，页面、面板、卡片、列表行都用它；内部组合 `Spinner` + 两层文字。
- `BootSplash`（2026-12-17，见 [19 §3.D](19-ui-component-library.md)）：**整窗启动占位**的品牌呼吸画面（软件图标 + 呼吸光晕 + 三点波浪），只用于胶囊宿主首启/慢启动；不属于内容区加载，不替代上面两件基元，页面/面板内加载仍只用 `Spinner` / `LoadingState`。预 React 首帧由 `index.html` + `bootSplashCss.css` 静态镜像同一套视觉。

## 2. 三档加载语义

按「等待发生在什么容器里」选档，不按页面新旧区分。公共 `density` 取值为 `page` / `block` / `inline`，与下面三档一一对应。

| 语义档 | `density` | 典型场景 | 布局与间距 | 出现延迟 | 组件与默认尺寸 |
|---|---|---|---|---|---|
| **行内 inline** | `inline` | 工具栏、表单行、列表行、按钮旁的一行提示；加载环跟随宿主行高 | `flex` 横排，`gap: var(--space-1-5)`，无内边距，左对齐；主文案 12px / 400 / `--color-text-muted`，说明 11px / 400 / `--color-text-muted` | 立即出现 | `Spinner` `sm`（`--space-3-5`）；色调 `muted` |
| **区块 section** | `block` | 卡片、面板、详情栏内部的一次性读取；空表格/空列表占位 | 纵向居中，`gap: var(--space-2)`，`padding: var(--space-5) var(--space-4)`，`border-radius: var(--radius-card)`；主文案 13px / 500 / `--color-text-secondary`，说明 12px / 400 / `--color-text-muted` | 立即出现 | `Spinner` `lg`（`--space-5`）；色调 `brand` |
| **整页 overlay** | `page` | 整页代码/数据首次加载，占满内容槽并居中 | 纵向居中，`gap: var(--space-2)`，`padding: var(--space-6)`，占满父容器高度；文字层级同 section | **默认延迟 240ms** 出现，避免本地 chunk 几十毫秒就绪时闪一下加载环 | `Spinner` `xl`（`--space-6`）；色调 `brand` |

档位选择要点：

- 等待只发生在一个按钮、一行、一个徽标里 → inline；不要再包一层 `LoadingState`。
- 等待发生在一张卡片/一个面板内部，且该区域需要占位防止布局跳动 → section。
- 等待发生在整个路由页面/工作台内容槽 → overlay（`page`）。
- 同一界面内可混用：页面骨架用 `page`，卡片内刷新用 `block`，按钮内用 `Spinner`。

## 3. 尺寸与间距 Token

尺寸只从 `--space-*` 派生，保持 4px 节奏，不新增像素档位；颜色只走语义 Token，不允许硬编码配色。

`Spinner` 尺寸档：

| 尺寸档 | Token | 像素 | 适用 |
|---|---|---|---|
| `xs` | `--space-3` | 12px | 按钮徽标、紧凑行内 |
| `sm` | `--space-3-5` | 14px | 行内提示、工具栏 |
| `md` | `--space-4` | 16px | 默认档 |
| `lg` | `--space-5` | 20px | 区块占位 |
| `xl` | `--space-6` | 24px | 整页占位 |

- 数值尺寸（`size={13}`）作为迁移兼容保留，落在局部 CSS 变量 `--spinner-size` 上，不写进样式表；小于 12px 时箭头会糊成一团，不允许再小。
- 描边随尺寸等比缩放：`stroke-width: calc(var(--spinner-size) * 0.105)`；轨道描边透明度 0.18，进度弧端为圆头。
- 色调：`inherit`（默认，跟随宿主文字色，实心按钮内不必再指定白色）/ `brand`（`--color-brand`）/ `muted`（`--color-text-muted`）。
- 旋转周期走 `--spinner-speed`：默认 900ms；表格行内等密集场景可放慢到 1.1–1.4s，不允许加快造成闪烁。
- `LoadingState` 内部间距：区块纵向 `gap: var(--space-2)`；行内横排 `gap: var(--space-1-5)`；层级字号见第 2 节。

## 4. 动效与 prefers-reduced-motion

- 默认：圆环 `linear infinite` 匀速旋转，方向顺时针；不使用弹跳、淡入淡出叠加等额外动效。
- `@media (prefers-reduced-motion: reduce)`：旋转改为**低频呼吸**（1.8s ease-in-out，透明度在 1 与 0.4 之间变化），指示**仍然可见**；不允许把动效关掉后直接消失成空白。
- 延迟出现的 `page` 占位（`.is-delayed`）在 reduced-motion 下直接可见，不保留 240ms 延迟与揭示动画。
- 呼吸只改透明度，不改布局尺寸；轨道/圆弧/箭头三段结构在任何动效模式下都保留。

## 5. 无障碍（ARIA 契约）

| 组件 | `role` | `aria-live` | `aria-busy` | 可访问名称来源 | 装饰处理 |
|---|---|---|---|---|---|
| `Spinner`（不传 `label`） | 无 | 无 | 无 | 无 | `aria-hidden="true"`，不抢读屏焦点；SVG 内部 `aria-hidden` |
| `Spinner`（传 `label`） | `img` | 无 | 无 | `aria-label={label}` | 不设 `aria-hidden` |
| `LoadingState` | `status` | `polite` | `true` | 有主文案时以可见文字为准；无主文案时 `aria-label` 取 `label`，默认「正在加载」 | 内部 `Spinner` 跟随父级语义，不再重复播报 |

规则：

- `LoadingState` 根节点必须带 `role="status"`、`aria-live="polite"`、`aria-busy="true"`；`status` 角色本身隐含 polite，但显式写出以兼容只读实现。
- 可访问名称必须可覆写：`label` prop 优先；不传时行内/区块默认「正在加载」，不允许出现无名称的 busy 区域。
- 按钮内的 `Spinner` 一律装饰处理（不传 `label`）：按钮自身的文字/`aria-label` 就是可访问名称，加载环不重复播报。
- 加载状态出现/消失后，读屏应能播报「正在做什么」；失败/空态切换时 `aria-busy` 随加载节点一并卸载，不要留在已完成的容器上。

## 6. 加载中按钮的禁用与交互约束

- 加载中的提交/保存/刷新按钮必须 `disabled`：避免重复提交、重复请求；按钮光标保持默认，不另设 `cursor: progress`。
- 按钮内只放一个 `Spinner`（`xs`/`sm`）+ 原有文字；文字在加载期间不撤换，不让用户读到「保存」又瞬间变「保存中」造成跳变；需要说明等待原因时，把原因写进区块 `LoadingState` 的 `hint`，不堆在按钮里。
- 加载中按钮的焦点态、描边、配色走既有按钮 Token；`Spinner` 用 `inherit` 色调跟随按钮文字色，不在按钮内单独指定白色或品牌色。
- 整页/区块加载期间，被占位的交互区域不可操作；不要在占位层上叠可点链接、可按按钮。
- 长任务（超过数秒）优先用区块占位 + 可读文案说明在等什么，不允许只转环不说话。

## 6.1 加载占位不得造成页面跳动（2026-12-26）

评审要求：「加载页面的时候，加载信息不要造成页面的跳动」。加载态只是真实内容的同尺寸替身，不是另一套空态。

- **不画假空态**：数据未返回前不得渲染「0 台」「地址未知」「还没有已配对设备」「0 条」这类会立刻被真实内容替换的假数据；计数用占位符（如 `…`），列表区用与真实行同高的骨架或加载占位框。
- **骨架与真实内容同尺寸**：骨架行的行高按正文字号 × 行高 + 间距计算（例：`calc(var(--font-size-caption) * 1.55 + var(--space-1))`），地址条、设备卡、按钮等占位沿用真实控件的最小高度（`--layout-hit-target`、卡片行实测高度）；骨架只替换颜色和文字，不改变外框、边距和圆角结构。
- **异步槽位预留**：加载中 / 有数据 / 空态共用同一稳定高度（如设备列表槽 `.mobile-sync-devices-slot { min-height: 一行设备卡高度 }`，空地址文案也占 `--layout-hit-target`），保证页脚不被顶下去或弹回来。槽位值应由实测真实行高得出，不凭感觉写。
- **切回不闪骨架（快照缓存）**：同一数据源在同一页面内切页签、返回重进时，先用上次成功结果的内存快照同步渲染（`loading = false`，后台静默刷新，stale-while-revalidate），只在冷启动无快照时才显示骨架；缓存为模块级、不持久化，并导出 reset 辅助给单测 `beforeEach` 隔离用例。
- **验收**：在真实组件验收台向 IPC 注入延迟，分别截「加载中」与「加载完成」两帧并比对每个区块的 `y / h`；页签、卡片、页脚等首屏外框位移必须为 0（卡片内部列表随数据增长属正常）。切页签再切回后立即采样，不得出现骨架节点或加载文案。
- 参考实现：手机互传页 `useMobileSyncCore` 快照缓存 + `MobileSyncSection` 骨架分支；量测脚本 `tmp/acceptance/mobile-transfer-opt-20261226/shift.mjs`、`remount.mjs`。验收台须能独立复现「加载中 → 加载完成」两帧，不能只测已加载后的静态状态。

## 7. 旧写法迁移映射表

| 旧写法 | 出现位置形态 | 迁移目标 | 档位 / 参数 | 备注 |
|---|---|---|---|---|
| `Loader2` / `LoaderCircle` 直用，后跟一行文案，在卡片/面板/空列表里 | 区块占位 | `LoadingState` | `density="block"`，`title` = 原文案，必要时 `hint` | 不再手包 `div` 居中；`aria-busy` 由组件补齐 |
| `Loader2` / `LoaderCircle` 直用，后跟一行文案，在工具栏/表单行/列表行/说明段里 | 行内提示 | `LoadingState` | `density="inline"`，`title` = 原文案 | 行距跟随宿主；色调 `muted` |
| `Loader2` / `LoaderCircle` 在按钮内部（保存/移除/刷新/探测等） | 按钮徽标 | `Spinner` | `size="xs"` 或 `sm`，`tone="inherit"`，不传 `label` | 按钮保持 `disabled`；文案不动 |
| `Loader2` 作为状态图标传入 `icon={…}` 类配置（状态条/统计卡） | 状态徽标 | 暂不迁移，登记在遗留清单 | — | 该类组件的 icon 契约绑定 Lucide 组件；迁移需先扩展组件 API，不在本轮范围 |
| `.spin` / `.ws-spin` / `.notes-spin` / `.tp-spin` / `.fw-op-spinner` / `.ntf-spin` / `.wd-spin` / `.gs-spin` / `.fw-spin` / `.fw-refresh-spin` / `.fw-preview-spin` / `projection-spin` 等皮肤类 | 挂在 `RefreshCw` / `Loader2` 等图标上的旋转动画 | 按所在形态对上两行：按钮徽标 → `Spinner`；行内/区块提示 → `LoadingState` | — | 图标类（刷新/撤销）本身不换成加载环；只在其「忙碌」分支用 `Spinner` 替换旧旋转皮肤 |
| 纯文字「正在加载…」「读取中…」「同步中…」，无任何指示 | 裸文本占位 | `LoadingState` | 按容器选 `block` 或 `inline`，`title` = 原文案 | 裸文本不承载 busy 语义，读屏无法区分「在等」与「空」 |
| 页面级首次加载占位 | 整页内容槽 | `LoadingState` | `density="page"`，`title` = 页面/数据名 | 保留 240ms 延迟；reduced-motion 下直接可见 |

## 8. 禁止项

- 不新增硬编码配色（白/黑/品牌色写死在加载组件或其样式里）；颜色只走 `currentColor` + 语义 Token。
- 不在业务页面 CSS 里自造第二套 spinner 背景、边框、旋转动画；加载视觉唯一来源是 `Spinner` / `LoadingState`。
- 不允许用纯文字表示加载，也不允许移除动效后指示直接消失（reduced-motion 下必须保留低频或静态可见指示）。
- 不为加载状态新增依赖、不改包结构；尺寸/间距/转速通过组件 props 与局部 CSS 变量表达。
- 不在占位区块上叠加可交互控件；加载中按钮必须禁用，不允许重复触发。

## 9. 测试与验收

- 组件单测（`src/components/ui`）：`Spinner` 装饰/可读语义、尺寸变量、转速变量；`LoadingState` 三档密度、`role="status"` / `aria-live="polite"` / `aria-busy="true"`、无文案时的默认名称、延迟档位。
- reduced-motion 守卫：`matchMedia` mock 配合 CSS `?raw` 原文断言——样式表存在 `prefers-reduced-motion: reduce` 兜底，呼吸动画保留可见指示，延迟占位直接可见。
- 迁移界面回归：既有测试按文案/角色断言的，迁移后文案与可读角色不变；不伪造截图或视觉验收结论。
- 遗留清点：未迁移的 `Loader2` / `.spin` 等写法在交付报告中按 `文件:行` 列出剩余数量与位置；本轮只迁移代表界面，不要求全量迁移。
