# 18 · 主题、Token 体系与多 WebView 样式契约

> 状态：当前规范（2026-11-28 建立，2026-11-29 复核） · 适用：全部页面、工作空间与六个 Tauri WebView
> 事实基线：当前工作树源码（HEAD `7be3e5e`），2026-11-29 重新统计 Token 体量、未定义引用与入口矩阵；本文只读调查，未修改 CSS / 组件 / Rust。
> 标注：**[源码]** 直接读源码确认；**[测试]** 有守卫测试；**[待验证]** 本轮未运行验证。

## 1. 主题系统总体架构

主题是四个正交维度的组合，**不是**「两套配色文件」：

| 维度 | 取值 | 落点 |
|---|---|---|
| 明暗主题 | `light` / `dark` | `html[data-theme]` |
| 视觉预设 | `frosted`（液态玻璃）/ `dream-gradient`（梦幻渐变） | `html[data-preset]` |
| 材质 | `solid` / `glass` | `html[data-material]` |
| 玻璃渲染通道 | `native` / `css` / `solid` | `html[data-glass-render]` |

设置值 → 归一化 → DOM 属性 → 层叠赋值的链路如下。**[源码]**

```mermaid
flowchart TD
    A["设置存储 visual_preset / theme / material"] --> B["src/lib/theme.ts 归一化<br/>liquid-glass|clear → frosted；缺失值 → 安全默认"]
    B --> C["html 属性<br/>data-theme / data-preset / data-material / data-glass-render"]
    C --> D["@layer theme<br/>styles-themes.css：四套预设 × 明暗赋值"]
    D --> E["@layer flat<br/>styles-flat.css：二维扁平材质覆写"]
    E --> F["@layer tokens<br/>styles-tokens.css：语义 + 组件 Token 最终值"]
    F --> G["消费方<br/>styles-ui.css / styles-components.css / 页面 CSS"]
```

关键事实：

- `lib/theme.ts` 的 `VisualPreset` 只有 `"frosted" | "dream-gradient"` 两个值，`VISUAL_PRESETS` 顺序即设置页展示顺序，首项为缺省；历史值 `liquid-glass` / `clear` 归一化为 `frosted`。**[源码]**（`src/lib/theme.ts` L20–L27、L70–L72）
- CSS 侧仍保留 `[data-preset="liquid-glass"]` / `[data-preset="clear"]` 选择器作为兼容，正常运行时不会写入这两个值。**[源码]**（`styles-themes.css` L500–L502、L764–L766）
- `GlassRender` 分「原生模糊」与「纯 CSS 玻璃」两条通道，`resolveMaterial` 只回答玻璃是否生效，`resolveGlassRender` 回答哪条通道；把后者当前者会让 CSS 玻璃跳过可读性兜底。**[源码]**（`src/lib/theme.ts` L8–L24）

## 2. Token 三层结构

实现文件 `src/styles-tokens.css`，声明在 `@layer tokens`，加载于 `flat` 之后、`ui` 之前。三层职责：**[源码]**

| 层 | 内容 | 代表 | 是否允许业务直接引用 |
|---|---|---|---|
| 1 Primitive | 原始色阶与尺寸（L26–L163） | `--ds-slate-*`、`--ds-indigo-*`、`--ds-red-*` | **否**，只在 tokens 内派生 |
| 2 Semantic | 语义色、圆角、层级、间距、字号（浅色 L164–L490、深色 L491–L775） | `--color-*`、`--radius-*`、`--elev-*`、`--space-*`、`--font-size-*` | 业务只读这一层 |
| 3 Component | 组件级默认值（与 Semantic 同块声明） | `--btn-*`、`--field-*`、`--control-*`、`--card-*`、`--menu-*`、`--dialog-*`、`--badge-*`、`--rail-*`、`--cap-*`、`--window-*` | 组件层读取，或从 Semantic 派生 |

高对比度覆盖在 L776–L805。实测量（2026-11-29 正则统计，含浅色/深色/高对比度重复声明）：**638 条变量声明、369 个唯一变量名**（旧文档 627 / 358 已过期）。**[源码]**

## 3. Token 依赖关系

```mermaid
flowchart LR
    subgraph PRIM["Primitive（不可直接消费）"]
        P1["--ds-slate-*"]
        P2["--ds-indigo-*"]
        P3["--ds-red-* / --ds-green-* / --ds-amber-*"]
    end
    subgraph SEM["Semantic（业务唯一读取层）"]
        S1["--color-bg-* / --color-border-*"]
        S2["--color-text-* / --color-brand-*"]
        S3["--color-success/warning/error/info/neutral"]
        S4["--radius-* / --elev-*"]
        S5["--space-* / --font-size-*"]
    end
    subgraph COMP["Component（组件层读取）"]
        C1["--btn-* / --field-* / --control-*"]
        C2["--card-* / --menu-* / --dialog-* / --badge-*"]
        C3["--rail-* / --cap-* / --wing-* / --window-* / --clip-* / --snap-*"]
    end
    subgraph USE["消费方"]
        U1["styles-ui.css 控件结构"]
        U2["styles-components.css 公共组件默认视觉"]
        U3["页面 CSS / 页面私有变量"]
        U4["内联样式与 JS 取值"]
    end
    P1 --> S1
    P1 --> S2
    P2 --> S2
    P3 --> S3
    S1 --> C2
    S2 --> C1
    S2 --> C3
    S3 --> C2
    S4 --> C2
    S5 --> C1
    C1 --> U1
    C2 --> U2
    C1 --> U3
    C3 --> U3
    S1 --> U4
```

依赖方向必须单向：**Primitive → Semantic → Component → 消费方**。业务页面反向写 Primitive（例如直接写 `#4f46e5`）等于在体系外新增事实源。

## 4. 核心 Token 与真实取值

浅色默认值（`styles-tokens.css` L145–L360 区间）：**[源码]**

| Token | 浅色 | 深色 | 用途 |
|---|---|---|---|
| `--color-bg-app` | `#f5f7fa` | `#0f172a` | 窗口/页面底 |
| `--color-bg-sidebar` | `#f8fafc` | （见深色块） | 导航/筛选侧栏 |
| `--color-bg-surface` | `#ffffff` | （见深色块） | 卡片、弹窗、工具栏 |
| `--color-bg-surface-secondary` | `#f8fafc` | — | 卡中卡/输入底 |
| `--color-bg-selected` | `#eef2ff` | `rgba(99,102,241,.18)` | 选中底 |
| `--color-bg-disabled` | `#f1f5f9` | `#182231` | 禁用底 |
| `--color-text-primary` | `#111827` | — | 主文字 |
| `--color-text-secondary` | `#475569` | — | 次级文字 |
| `--color-text-muted` | `#64748b` | — | 辅助文字 |
| `--color-text-disabled` | `#94a3b8` | `#5f6d80` | 禁用文字 |
| `--color-border-default` | `#e2e8f0` | — | 1px 分隔/卡片边 |
| `--color-border-strong` | `#cbd5e1` | `#3b4b63`（高对比 `#94a3b8`） | 暗底可见描边 |
| `--color-brand` | `#4f46e5` | `#818cf8` | 选中/链接/焦点 |
| `--radius-card` / `--radius-dialog` | `12px` | 同 | 卡片与模态 |
| `--radius-control` | `8px` | 同 | 输入/按钮 |
| `--space-1…8` | `4/8/12/16/20/24/32px` | 同 | 4px 刻度 |
| `--font-size-page-title` | `24px` | 同 | 页面标题 |
| `--font-size-body` | `14px` | 同 | 正文 |
| `--font-size-caption` | `12px` | 同 | 时间/计数 |
| `--font-size-micro` | `11px` | 同 | 徽标/快捷键 |
| `--elev-1` | `0 1px 2px rgba(15,23,42,.04)` | 同结构 | 卡片 hover/浮层静置 |
| `--elev-2` | `0 2px 8px -5px rgba(15,23,42,.10)` | — | 菜单/popover |
| `--elev-3` | `0 12px 28px -16px rgba(15,23,42,.18)` | — | 模态 |
| `--elev-4` | `0 24px 56px -24px rgba(15,23,42,.24)` | — | 顶层浮层 |

**与旧文档的差异（以源码为准）**：`14-enterprise-design-system.md` §6 写的 `--elev-2/3/4` 为 `0 4px 12px / 0 12px 32px / 0 24px 64px`，源码实际带负扩散（`-5px / -16px / -24px`）。做视觉比对时以 `styles-tokens.css` 为准。**[源码]**

组件 Token 的取值来源分两类：

- **派生自 Semantic**：`--card-face: var(--color-bg-surface)`、`--btn-primary-face: var(--color-brand)`、`--rail-bg: var(--color-bg-sidebar)`、`--dialog-face: var(--color-bg-elevated)`、`--status-success: var(--color-success)`。
- **显式不透明面（有意写死值）**：`--menu-face: #ffffff` / `#161f2e`、`--control-face: #ffffff` / `#1a2537`、`--badge-ring`。原因是菜单/对话框/控件面**不允许半透明**（`styles-themes.test.ts` 断言四上下文均不透明），层级不能靠透出背景获得。**[源码][测试]**

## 5. 明暗主题机制

- 浅色是**默认态**：`:root[data-theme="light"]`、`:root[data-preset="frosted"]`、`:root[data-preset="dream-gradient"]` 合并成同一组浅色值，`styles-tokens.css` L145 起；对**没有 `data-theme` 属性**的旧状态另用 `:not([data-theme])` 兜底（L461 / L467）。**[源码]**
- 深色必须**整组重新赋值**：`styles-tokens.css` L473–L475 同时匹配 `:root[data-theme="dark"]` 与两套预设的深色组合；深色不允许沿用浅色窗口底（`styles-themes.test.ts` 有断言）。**[测试]**
- 高对比度覆盖写在 **tokens 层**（L757–L778），因为 tokens 晚于 theme 的 `prefers-contrast` 规则，才能最终生效；`styles-focus-and-accent.test.ts` 断言 base 层不再声明 `prefers-contrast` 文本/边框覆盖。**[源码][测试]**
- 变量名与层级必须两套一致：`styles-themes.test.ts` 的第一组用例就是「所有预设的浅色/深色提供同一套令牌名」。**[测试]**

## 6. 两套视觉预设、四套上下文

| 上下文 | 选择器 | 文件行号 | 说明 |
|---|---|---|---|
| 梦幻渐变 · 浅 | `:root[data-preset="dream-gradient"]` | `styles-themes.css` L40 | 柔和蓝紫粉 + 轻毛玻璃 |
| 梦幻渐变 · 深 | `:root[data-preset="dream-gradient"][data-theme="dark"]` | L291 | 同结构，深色取值 |
| 液态玻璃族 · 浅 | `:root[data-preset="liquid-glass"]` / `[data-preset="frosted"]` / `[data-preset="clear"]` | L500–L502 | 三个选择器共享一组值 |
| 液态玻璃族 · 深 | 同上 + `[data-theme="dark"]` | L764–L766 | — |
| 清透前景 | `[data-preset="clear"][data-clear-fg="dark|light"]` | L1746 / L1769 | 桌面明暗不确定时按前景配对 |

`dream-gradient` 与 `liquid-glass/frosted/clear` 的差异只落在 Token（颜色/透明度/圆角/阴影/高光/动画），**DOM 结构与 ARIA 语义完全相同**——这是 `08-interaction-spec.md` 的第一条主线，也是两套预设能共用同一套 `styles-ui/` 功能规则的前提。**[源码]**

## 7. Solid / Glass 材质与玻璃渲染通道

| 状态 | 属性 | 约束 |
|---|---|---|
| 不透明 | `data-material="solid"` | 窗口不透桌面；`[data-preset][data-material="solid"]` 有专门变量块 |
| 玻璃已生效 | `data-material="glass"` + `data-glass-render="native"` | 由 Rust 端 Mica/Acrylic/Blur 应用，CSS **不叠加** `backdrop-filter`（避免双重模糊） |
| CSS 玻璃 | `data-glass-render="css"` | Win11 + 窗口区域裁剪的安全路径，只有 CSS 半透明/高光，必须跑可读性兜底 |
| 回退 | `data-glass-render="solid"` | 原生失败或不支持时落到不透明 |

硬约束 **[源码][测试]**：

- 主题层不出现 `backdrop-filter`（`styles-themes.test.ts`「窗口底色近乎透明，且主题层不出现 backdrop-filter」）。
- 弹层表面（`--menu-face` / `--dialog-face`）不透明；卡片面允许半透明，但不得给所有小控件叠玻璃。
- 暗色下禁止固定白纸色（预设预览、缩略图也必须走语义面）。

## 8. Flat 视觉体系（v0.8 二维扁平层）

`styles-flat.css` 只做一件事：用语义 Token 把 v0.7 的立体材质整体替换为二维视觉，**几乎只写 `:root` 变量**，不写组件选择器、不覆盖布局。**[源码]**

- 层序：`@layer base, theme, ui, menu, flat;`——flat 在 menu 之后，因此在正常声明下压过 theme/ui 的旧材质值。
- 体量：456 条变量声明、206 个唯一变量名；仍有 168 处 hex（颜色值本体）。
- 覆盖内容：窗口/卡片表面改为实色或极轻渐变，去掉 inset 高光与内侧厚度，窗口外阴影改为原生伴生阴影（`styles-flat.test.ts` 断言「不再直接写 inset 高光/内侧厚度」）。
- 与 v1.0 的关系：flat 是「材质口径」，tokens 是「色彩与尺寸口径」；二者不重复定义同一个语义，冲突时 tokens 胜出（层序更高）。

## 9. Token 别名与历史兼容（实际覆盖情况）

`14-enterprise-design-system.md` 声称「旧 Token 全部保留为别名」。2026-11-28 首次源码核对结果更复杂：**一部分已映射、一部分只剩旧层赋值、当轮还有 59 个名字在全仓没有任何定义**——最后一类会让整条声明静默失效（不是取默认值，而是该属性被丢弃）。当前数量与分类见 §9.2。**[源码]**

### 9.1 已映射的旧名（可沿用，新代码优先写新名）

| 旧名 | 在 tokens 层的实际状态 | 结论 |
|---|---|---|
| `--accent` | `var(--color-brand)`（L217） | 已映射 |
| `--accent-soft` | `var(--color-brand-subtle)`（L219） | 已映射 |
| `--text-primary/secondary/tertiary` | 映射到 `--color-text-*`（L214–L216） | 已映射 |
| `--border-subtle` / `--border-strong` | 映射到 `--color-border-*`（L209–L210） | 已映射 |
| `--surface-base/raised/overlay` | 映射到 `--color-bg-app/surface/elevated`（L202–L204） | 已映射 |
| `--status-success/waiting/error/...` | 映射到 `--color-*`（L228 起） | 已映射 |

### 9.2 被引用但全仓无定义（2026-11-29 重新扫描）

审计口径：扫描 `src/` 全部非测试 `.css/.ts/.tsx` 的 `var(--x)` 引用，与全仓 CSS 的 `--x:` 定义比对。**当前 58 个名字无任何定义**；其中约 20 个属于「运行时注入 / 前缀拼接 / 带 fallback 的局部变量」（`--popover-*`、`--ui-tab-pill-*`、`--ui-row-*`、`--wb-*`、`--clip-exit-h`、`--cap-panel-w`、`--app-hue`、`--file-tone-` 前缀、`--status-` 前缀等），其余为真实静态缺陷。下表按影响排序（计数为当前工作树；批 1 已修的 `--text-muted` / `--hover-bg` / `--surface-2` / `--shadow-sm` 已不在清单中）。**[源码]**

| 变量 | 引用规模 | 当前实际行为 | 建议替换 |
|---|---|---|---|
| `--danger` | 47 次（全部带 fallback） | 表面对可用，但固定色不随主题/预设变化 | `--color-error`，并删 fallback |
| `--warning` | 40 次（全部带 fallback） | 同上 | `--color-warning`，并删 fallback |
| `--color-text-tertiary` | 3 文件 / 39 次（**全部无 fallback**） | 声明无效 → 文字继承父色 | `--color-text-muted`，或按层级用 `--color-text-secondary` |
| `--color-danger` | 4 文件 / 12 次（多数无 fallback） | 危险色失效；组件共置 CSS 也受影响（见 §9.6） | `--color-error` |
| `--color-accent` | 3 文件 / 10 次（8 无 fallback） | 品牌色失效 | `--color-brand` |
| `--color-bg-subtle` | 1 文件 / 8 次（`game-content.css`） | 弱底失效 | `--color-bg-surface-secondary` |
| `--success` | 7 次（全部带 fallback） | 固定色不随主题变化 | `--color-success`，并删 fallback |
| `--color-danger-border` / `--color-danger-bg` | 各 2 文件 / 2 次 | 危险描边/底失效 | `--color-error-border` / `--color-error-bg` |
| `--radius-base` | 2 次（`ErrorBoundary.tsx`、`styles.css`） | 圆角失效 | `--radius-control`（需确认语义） |
| `--border` | 1 次（`files.css`） | 描边失效 | `--color-border-default` |
| `--text-disabled` | 1 次（`components/ui/section-navigation.css`） | 禁用项文字无效 | `--color-text-disabled` |
| `--c-` | `styles-themes.css` 4 次 | 疑似注释/前缀截断，不是真实引用 | **人工确认后删除误报** |
| `--card-radius` / `--surface` | 0 次引用 | 无影响 | 新代码用 `--radius-card` / `--color-bg-*` |

其余未列入上表的真实缺陷（各 1–3 次）：`--color-accent-soft`、`--color-accent-primary`、`--color-success-subtle`、`--color-bg-surface-hover`、`--surface-1`、`--text-danger`、`--shadow-pop`、`--shadow-menu`、`--fw-range-progress`、`--fw-preview-font-size`、`--fw-json-indent`、`--border-default`、`--accent-contrast`、`--font-reading`、`--font-size-title`、`--d1-lanes`、`--d1-cols`、`--tlx-track-pad`、`--c-mint`、`--status-info`。逐项处置时同样先确认 fallback 与运行时来源。

### 9.3 结构性变量（保留，不是迁移对象）

`--z-content/sticky/drawer/modal/modal-top/menu/dialog/toast`（`styles-ui/primitives.css`）、`--layout-*`（`styles.css`）、`--focus-ring`（`styles-ui/primitives.css`）、`--input-*`（`styles-ui/primitives.css` 根变量 + `tokens/ui` 的 `--input-caret-color`）、`--popover-max-h/min-w/exact-w`（`Popover` 运行时写入）、`--c-paper/--c-night`（材质内部）。这些定义在 tokens 之外是**架构分工**，不要合并进 tokens，也不要当旧名删除。

### 9.4 迁移批次（必须分批，禁止全量正则替换）

1. **批 1（低风险、语义等价）**：`--text-muted`、`--color-text-tertiary`、`--hover-bg`、`--surface-2`、`--color-bg-subtle`、`--border`、`--shadow-sm`。
2. **批 2（工作台创作页，集中 39 处）**：`comic.css` / `novel.css` / `ProjectWorkspacePanel.css` / `createProjectDialog.css` —— 这些文件当前有其他任务的未提交改动，必须由页面所有者执行，避免写域冲突。
3. **批 3（带 fallback 的旧状态色）**：`--danger` / `--warning` / `--success` 替换后**删除 fallback**，否则主题切换仍不生效。
4. **批 4（结构性）**：§9.3 保持不动，仅在文档登记。

**风险提示**：未定义引用一旦补上值，原本「声明被丢弃」的地方会开始显示颜色/边框/阴影，等于视觉变更。每批都必须跑主题测试 + 受影响页面截图对比，不能只靠 `npm test` 通过。

### 9.5 批 1 执行记录（2026-11-28）

已在**无他人未提交改动**的 18 个页面 CSS 上完成批 1，共 **50 处引用（48 行）**：

| 旧引用 | 替换为 | 引用数 |
|---|---|---|
| `--text-muted` | `--color-text-muted` | 19 |
| `--hover-bg` | `--color-bg-hover` | 17 |
| `--surface-2` | `--color-bg-surface-secondary` | 10 |
| `--color-bg-subtle`（仅 `global-search.css`） | `--color-bg-surface-secondary` | 1 |
| `--shadow-sm` | `--elev-1` | 2 |

**跳过（写域或语义原因）**：

- `files.css` 的 `--border`（1 处）：文件带其他任务未提交改动。
- `game-content.css` 的 `--color-bg-subtle`（8 处）：同上。
- `--color-text-tertiary`（39 处，`comic.css` / `novel.css` / `ProjectWorkspacePanel.css` / `createProjectDialog.css`）：批 2，由创作页所有者执行。

**结果**：批 1 完成后全仓「被引用但无定义」的名字由 59 降到 **55**；2026-11-29 复扫为 **58**——差值来自新增引用（组件共置 CSS、页面改动与带 fallback 的局部变量），不是已修项回退。验证：8 个样式守卫测试通过；受影响页面组件测试通过；**未做真机视觉走查**，按批次规则下一步补截图验收。**[源码][测试]**

治理含义：新代码只允许写 Semantic / Component Token；不能假设「旧名还有别名兜底」。**[源码]**

### 9.6 WorkspaceState 的 Token 审核（2026-11-29 新增）

`WorkspaceState` 使用组件共置 CSS `src/components/ui/workspace-state.css`（不在 `styles-tokens.css` 的静态入口链上，随使用页面 chunk 加载）。逐项核对它引用的 Token：

| 引用 Token | 引用位置 | 缺失证据 | 推荐语义 Token | 影响状态 | 处理 |
|---|---|---|---|---|---|
| `--color-danger` | `workspace-state.css` L75（`.ws-state[data-tone="error"] .ws-state__title`） | 全仓 `grep "^\s*--color-danger\s*:"` 0 条；`--color-danger` 仅出现在引用处 | `--color-error` | `error` 态标题颜色声明被静默丢弃，标题继承 `--text-primary`：错误状态不呈现危险色，暗色/两套预设下都不随状态变化 | **登记缺陷**，待组件 owner 修复并补组件级 Token 断言；本轮不改业务 CSS |
| `--color-warning` | 同文件 L79 | 已定义：`styles-tokens.css` L207（浅色）/ L528（深色） | — | 正常 | 无需处理 |
| `--text-primary` / `--text-secondary` / `--text-tertiary` | 标题 / hint / info+muted tone | 均已定义（`--text-tertiary` 为 `--color-text-muted` 别名，L235） | — | 正常 | 无需处理 |
| `--accent` / `--surface-raised` / `--radius-card` / `--space-*` / `--font-size-*` / `--font-weight-medium` | 图标、块级面、圆角、间距、字号 | 均已定义（`styles-tokens.css` 与 `styles-flat.css`） | — | 正常 | 无需处理 |
| `--ui-state-hint-measure` | 同文件 L54（`max-width`） | 全仓无定义，但引用带 fallback `46ch` | 保持组件局部布局变量（可选择在 `.ws-state` 上显式声明） | 无视觉变化；属「未声明但有兜底」 | 可选清理，不列为缺陷 |

同类组件共置 CSS 的横向检查：`section-navigation.css` L81 使用 `var(--text-disabled)`（无定义、无 fallback → 禁用项文字色失效，推荐 `--color-text-disabled`）；`tab-strip.css` 的 `--ui-tab-pill-*` 由 `useTabStrip` 运行时写入，属正常架构。**[源码]**

## 10. 多 WebView 主题一致性

### 10.1 为什么必须一致

六个入口共享同一份打包 CSS（`cssCodeSplit: false`），但**每个 WebView 独立组装 import 链**。缺一层不会构建报错，只会让该窗口的 Token 取值停在旧层：微件窗口曾缺 `styles-tokens.css`，旧语义名停留在 flat 旧值，与主窗颜色不一致。**[源码]**

### 10.2 实际矩阵

| 入口 | base | themes | flat | tokens | ui | components | pages | 专用样式 |
|---|---|---|---|---|---|---|---|---|
| 主窗 `src/main.tsx` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | workbench / global-search / resource / resizer |
| 工作台 `src/workspace/workspaceEntry.tsx` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | workspace + 同上 |
| 捕获 `src/capture/main.tsx` | – | ✓ | ✓ | ✓ | ✓ | – | – | styles-capture |
| 通知 `src/notifications/main.tsx` | – | ✓ | ✓ | ✓ | ✓ | – | – | styles-notifications |
| 投屏工具栏 `src/toolbar/main.tsx` | – | ✓ | ✓ | ✓ | ✓ | – | – | projection-controls |
| 桌面微件 `src/widgets/main.tsx` | – | ✓ | ✓ | ✓ | ✓ | – | – | widgets-*.css（6）+ widgets-desktop |

小窗口不加载 base / components / pages 是有意设计：透明 WebView 只需要 Token 与控件基元，页面骨架与公共组件默认视觉由专用样式自带。**themes × flat × tokens × ui 四层必须全窗口一致**。**[源码][测试]**

2026-11-29 起，桌面微件的专用样式不再是「只登记 widgets-desktop.css」：`src/styles-entry-contract.test.ts` 锁定了 `widgets-shell → widgets-card → widgets-elements → widgets-content → widgets-library → widgets-config → widgets-desktop` 的完整顺序与文件存在性（6 个功能 CSS 必须恰好齐全），并用真实静态 import 解析替代字符串匹配。**[测试]**

```mermaid
flowchart TD
    subgraph CORE["全窗口共享核心（缺一即分叉）"]
        T["styles-themes.css"]
        F["styles-flat.css"]
        K["styles-tokens.css"]
        U["styles-ui.css"]
    end
    M["主窗"] --> CORE
    W["统一工作台"] --> CORE
    C["快速捕获"] --> CORE
    N["通知"] --> CORE
    TB["投屏工具栏"] --> CORE
    WD["桌面微件"] --> CORE
    M --> EXT1["styles.css + components + pages + resizer + resource"]
    W --> EXT2["styles.css + components + pages + resizer + resource + workspace.css"]
    C --> EXT3["styles-capture.css"]
    N --> EXT4["styles-notifications.css"]
    TB --> EXT5["projection-controls.css + 自有 Tooltip 实现"]
    WD --> EXT6["widgets-*.css（6）+ widgets-desktop.css"]
```

### 10.3 组件级一致性风险

- 提示层：主窗 `App.tsx`、工作台 `WorkbenchShell.tsx`、捕获、通知、微件各挂一次 `TooltipLayer`；**投屏工具栏不挂**，它自带 `ProjectionTooltipLayer`（`.projection-tooltip`），因为贴边条需要自定义方向与余量。这是「保留特殊实现」，不得强行统一到 `TooltipLayer`。**[源码]**
- 弹窗：`Dialog` / `ConfirmDialog` 与旧族 `.modal`（AppPicker / WorkspaceLauncher）共用 `--dialog-*`；小窗口不加载 `styles-components.css`，因此在小窗口里自建弹窗时必须显式引入 `styles-ui.css` 的 `.ui-dialog` 结构，不能假设公共组件默认视觉存在。**[源码]**

### 10.4 新增 WebView 接入清单

1. 必须 import：`styles-themes.css` → `styles-flat.css` → `styles-tokens.css` → `styles-ui.css`，顺序不可乱。
2. 按需引入：需要窗口骨架才加 `styles.css`；需要公共组件默认视觉才加 `styles-components.css`；需要页面适配才加 `styles-pages.css`。
3. 专用样式只写本窗口视觉，作用域挂在本窗口根类（参考 `.tab-hint-page`）。
4. 在 `src/styles-entry-contract.test.ts` 登记 required + order（按解析后的仓库相对路径）；在 `src/styles-entry-scope.test.ts` 的 `ENTRY_CSS_FILES` 名单里出现（由 `scripts/entryCssScope.mjs` 维护）。
5. 若需要主题化提示，挂一次 `TooltipLayer`；若需要弹层，必须走 `Popover` / `Dialog` / `useOverlayLayer`，不要自建 Escape 监听。
6. 更新本文 §10.2 矩阵与 [17 §4.3](17-css-layer-and-style-architecture.md)。

**已知未登记入口（P2，待决策）**：`context-menu` 与 `tab-hint` 也是独立 WebView（`context-menu.html` / `tab-hint.html`），入口只加载 `styles-themes.css` + `styles-flat.css` + 自有 CSS，未加载 `styles-tokens.css` / `styles-ui.css`，因此不满足「核心四层全窗口一致」。它们是否属于「透明小窗只需要旧主题层」的保留例外，还是应补齐 tokens/ui，需单独评估（补齐会改变现有观感，本轮不修改入口源码）。**[源码]**

## 11. 新增 Token 的流程

1. **先判断层级**：能由既有权重派生（`var(--color-brand)` / `color-mix`）就不新增；纯装饰值优先复用 `--space-*` / `--radius-*` / `--elev-*`。
2. 新增 **Semantic**：在 tokens 层浅色块与深色块**同时**声明同名变量，命名遵循 `--color-<语义>-<角色>`（背景/文字/边框/状态）。
3. 新增 **Component**：只从 Semantic 派生，或在「必须不透明」的场景显式写值并注明原因。
4. 不允许在 `styles.css` / 页面 CSS 里新增同名 Token 的第二套定义；页面私有变量只能是布局/密度（见 [17 §6](17-css-layer-and-style-architecture.md)）。
5. 补守卫：`styles-themes.test.ts`（四上下文同名、深色不沿用浅色底、面不透明）、`styles-focus-and-accent.test.ts`（作为文字时对比度 ≥4.5:1）。
6. 同步文档：本文 §4 取值表 + `14-enterprise-design-system.md` 对应章节（语义归属不变）。

命名与取值规范以 `14` 为准；本文只负责「事实来源、层序、覆盖范围」。

## 12. 新增主题（预设）的流程

新增预设属于产品级设计变更，必须成套交付：

1. 在 `styles-themes.css` 增加「浅色 + 深色」两块**完整**变量组（不能只给浅色）；变量名与既有预设完全一致。
2. 若预设需要不同的材质表现，再补 `[data-material="solid"]` 与 `[data-glass-render="css"]` 覆写块。
3. 更新 `src/lib/theme.ts` 的 `VisualPreset` / `VISUAL_PRESETS`，并同步 Rust 端 `default_visual_preset()` / `normalized_visual_preset()` 的取值与归一化（两端必须一致）。**[源码]**
4. 设置页预设预览必须走语义面，暗色下不得固定白纸色（`styles-flat.test.ts` / `styles-themes.test.ts` 有断言）。
5. 补测试：四上下文同名、深色底色、菜单/弹窗不透明、卡片可半透明、选中态、焦点环、主按钮渐变对白字对比度 ≥5.0:1。
6. 走查：明 × 暗 × 1440/1024/400/320 宽度真实运行截图（见 [ACCEPTANCE_ROUTING](../ACCEPTANCE_ROUTING.md)）。

## 13. 主题回归测试清单

| 测试 | 覆盖 |
|---|---|
| `src/styles-themes.test.ts` | 令牌名一致、四上下文弹层表面、立体层级、深色不沿用浅底、玻璃约束、清透前景 AA、选中态、焦点环、输入光标、组件层不接管内嵌输入 |
| `src/styles-flat.test.ts` | 入口加载、flat 层序、圆角/描边/窗口阴影独立 Token、旧材质选择器不再写 inset 高光、560 窄窗 |
| `src/styles-focus-and-accent.test.ts` | 状态色/三级文字/accent/主按钮渐变的对比度、焦点环 Token、高对比度层位 |
| `src/styles-entry-contract.test.ts` | 六入口层文件存在与顺序 |
| `src/styles-dialog.test.ts` | 弹窗阴影/遮罩/圆角/焦点环/宽度落点 |

**执行方式**：`npx vitest run src/styles-themes.test.ts src/styles-flat.test.ts src/styles-entry-contract.test.ts src/styles-dialog.test.ts src/styles-focus-and-accent.test.ts`（本轮实际执行结果见交付报告）。**[测试]**

## 14. 已知问题与待验证

| 级别 | 问题 | 证据 |
|---|---|---|
| **P1** | **58 个变量名仍被引用但全仓无定义**（批 1 后 55，2026-11-29 复扫 58，差值来自新增引用）；其中 `--danger` 47 次、`--color-text-tertiary` 39 次、`--color-danger` 12 次、`--color-accent` 10 次，多数无 fallback，声明被静默丢弃 | 本文 §9.2 / §9.5 审计表 |
| **P1** | 组件共置 CSS 存在未定义 Token：`workspace-state.css` 的 `--color-danger`（error 态标题不呈危险色）、`section-navigation.css` 的 `--text-disabled`（禁用项文字色失效） | 本文 §9.6 |
| P2 | `14-enterprise-design-system.md` 的 `--elev-*` 取值与源码不一致（多为扩散半径） | 本文 §4 对照 |
| P2 | 别名覆盖不完整：`--border`（1 处，`files.css`）未映射；`--card-radius` 0 引用；`--surface-2` 已于批 1 修复 | 本文 §9.2 / §9.5 |
| P2 | `styles-tokens.css` 仍有 221 处 hex，属于「事实源本体」的必要绝对值，但新增值必须走 Primitive 派生 | 正则统计 |
| P2 | 小窗口不加载 `styles-components.css`：在小窗口自建组件时无法复用公共组件默认视觉 | 本文 §10.3 |
| P2 | 带 fallback 的旧状态色 `--danger`（47 次）/`--warning`（40 次）/`--success`（7 次）不随主题与预设变化 | 本文 §9.2 |
| P2 | `context-menu` / `tab-hint` 两个独立 WebView 未加载 tokens / styles-ui，与「核心四层全窗口一致」存在偏差 | 本文 §10.4 |
| P3 | `styles-themes.css` 仍有 299 处 hex，属预设赋值本体 | 正则统计 |
| 待验证 | 各预设 × 明暗 × 材质的真实观感未在本轮截图复核 | 需视觉走查 |

处置建议见 [21 §9](21-style-component-governance.md)。

## 15. 变更记录

- 2026-11-28：建立本文；确认四维主题模型、358 个唯一 Token、四套上下文、六入口矩阵、别名覆盖真实情况与 6 项已知问题（含 1 项待视觉验证）。
- 2026-11-28（后续审计）：补做「引用 × 定义」全量比对，发现 59 个无定义引用并给出迁移批次（§9.2–§9.4）；§14 新增 P1 项。
- 2026-11-28（批 1 执行）：18 个干净页面 CSS 完成 50 处映射，无定义引用降至 55；`files.css` / `game-content.css` / 创作页按写域跳过（§9.5）。
- 2026-11-29（第二轮复核）：Token 声明/唯一名更新为 638 / 369 并修正三段行号；§9.2 改为当前 58 个无定义引用（区分运行时注入与真实缺陷）；新增 §9.6 `WorkspaceState` Token 审核（`--color-danger` 未定义）；§10.2 补微件 6 个功能 CSS 的契约事实；§10.4 登记 context-menu / tab-hint 未加载核心层；§14 增加组件共置 Token 与未登记入口两项 P2。
