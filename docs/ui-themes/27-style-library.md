# 27 组件库风格库（Style Library）

> 最后更新：2026-12-21
> 责任模块：Component Library / UI Platform
> 适用范围：Desktop 组件库工作台；明暗主题与四套预设自动继承

## 1. 定位与边界

风格库是组件库页面内的一个**视觉风格对比视图**：在同一份示例上并排选择四套「风格语言」，即时预览字体字重、圆角、边框与分隔、阴影层级、密度与装饰的差异。

与既有概念的边界（避免混淆）：

| 概念 | 位置 | 与风格库的区别 |
|---|---|---|
| 用途分类 `styles`（样式规则） | `catalogPurpose.ts` 的 `PURPOSES` | 是扫描到的散落 CSS 规则资产标签，属于组件目录的一个用途筛选项，**不是**风格库 |
| 内置样式资产 | `builtinStyles.generated.ts` 等，由 `scripts/component-manifest.mjs` 生成 | 生成物清单，不参与页面内风格切换 |
| 风格库（本篇） | 组件库「风格库」页签 + 手写静态注册表 + 作用域隔离 CSS | 只做页面内对比预览；不读源码、不执行组件、不重跑全量 manifest |

## 2. 入口与可达性

- 入口：工作台「组件库」页面顶部 `SectionTabs`，页签顺序为 全部资产 / 工程 / 设计系统 / **风格库** / 方案预览。
- 页签标识：`idPrefix="cl-tabs"`，面板 `id="cl-tabs-panel-styles"`，aria 标签来自 `cl.tab.styles`。
- 风格库与方案预览同为只读视图：不展示扫描源选择、覆盖统计、扫描进度与项目新增操作。
- 选中态：卡片为原生 `button`，`aria-pressed` 标记当前风格；键盘可 Tab 聚焦、Enter 触发。

## 3. 四套风格规则

前三套风格保留原型概念的样式语言（字族、圆角、边框分隔、阴影层级、密度、装饰、排版节奏），颜色全部重定基到现有语义 Token，不引入新配色。第四套「纸墨索引」来自开发空间原型 v2 的编辑式工作台，自带一组只在预览作用域内生效的命名配色变量，不改全局 Token。

### 3.1 铅印纸感 editorial

| 维度 | 规则 |
|---|---|
| 字族 / 字重 | 标题 `--font-sans` 加粗、宽字距、舒展行高；序号与数字用 `--font-mono` |
| 圆角 | 近直角 `--radius-4` |
| 边框 / 分隔 | 标题上下实线刊头分隔（`--color-text-primary` 顶线 + `--color-border-default` 底线）；标签虚线框；去掉左侧色条 |
| 阴影 / 层级 | 弱阴影，层级靠边框表达；卡片 `box-shadow: none` |
| 密度 | 宽松：卡片内边距 `--space-4`，组间距 `--space-3` |
| 装饰 | 序号 `01` 前缀；等宽数字 |

### 3.2 极光玻璃 aurora

| 维度 | 规则 |
|---|---|
| 字族 / 字重 | `--font-sans`，标题加粗、轻微收紧字距 |
| 圆角 | 大圆角 `--radius-2xl`；标签与按钮 `--radius-xl` |
| 边框 / 分隔 | 沿用既有 1px 边框；强调标签去边框，改品牌双色渐变底 |
| 阴影 / 层级 | 柔和浮层投影 `--elev-3`，悬停 `--elev-4` 并轻抬 `translateY(-2px)` |
| 密度 | 适中偏松，内边距 `--space-3` |
| 装饰 | 品牌双色渐变（`--color-brand` → `--color-brand-hover`）用于强调标签与主按钮；玻璃面 `color-mix` 混合 `--color-bg-surface` + `backdrop-filter` 模糊 |

### 3.3 终端蓝图 terminal

| 维度 | 规则 |
|---|---|
| 字族 / 字重 | 全局 `--font-mono`；标题宽字距，`> ` 命令前缀 |
| 圆角 | 极小 `--radius-4` |
| 边框 / 分隔 | 1px 实线 + 左侧 3px 品牌色条；标签虚线框；背景 `--color-border-subtle` 网格线 |
| 阴影 / 层级 | 扁平无阴影，`box-shadow: none` |
| 密度 | 紧凑：卡片内边距 `--space-2 --space-3`，组间距 `--space-2` |
| 装饰 | `//` 注释前缀、卡片标题 `[01]` 编号、等宽标签与数字 |

### 3.4 纸墨索引 paper-index

| 维度 | 规则 |
|---|---|
| 字族 / 字重 | 标题 `--font-sans` 加粗、轻微收紧字距；眉题、序号与数字用 `--font-mono` |
| 圆角 | 预览容器与卡片 `--radius-xl`；色块、标签与按钮 `--radius-4` / `--radius-sm`；指标卡 `--radius-lg` |
| 边框 / 分隔 | 纸墨 1px 实线边框；刊头下实线分隔；标题前 `01`、卡片标题前 `02` 等宽序号；不使用渐变 |
| 阴影 / 层级 | 扁平无阴影，层级靠边框与纸面明度差表达 |
| 密度 | 适中，卡片内边距 `--space-3`，指标组间距 `--space-3` |
| 配色 | 自带 6 个色板槽位：纸底 `--sl-paper-bg`、纸面 `--sl-paper-surface`、墨字 `--sl-paper-ink`、墨蓝主色 `--sl-paper-primary`、墨黑索引轨 `--sl-paper-rail`、柠檬绿高亮 `--sl-paper-lime`（含暗色对应值，见 CSS `palette:paper-index` 标记块） |
| 装饰 | 预览顶部六色色板条；强调标签柠檬绿底墨字；主按钮墨色底纸面字；首项指标值用墨蓝主色 |

## 4. Token 依据

- 颜色族：`--color-bg-surface` / `--color-bg-surface-secondary` / `--color-bg-hover`、`--color-text-primary/secondary/muted/inverse`、`--color-border-subtle/default/strong`、`--color-brand/brand-subtle/brand-text/brand-hover`。
- 结构族：`--font-sans` / `--font-mono`、`--font-size-*`、`--font-weight-*`、`--line-height-body`、`--radius-4/sm/md/lg/xl/2xl`、`--space-*`、`--elev-3/4`、`--control-height`。
- 约束：
  - 前三套风格不新增配色，CSS 内无硬编码 hex（由 `styleLibrary.test.ts` 与 `styles-guard` 双保险）。
  - 第四套「纸墨索引」的配色只允许写在 `/* palette:paper-index:start */ … /* palette:paper-index:end */` 标记块内，以 `--sl-paper-*` 命名并限定在 `.cl-style-preview[data-style="paper-index"]`（暗色在 `:root[data-theme="dark"]` 下给对应值）；标记块外仍禁止任何硬编码 hex，也不写入 `styles-tokens.css` / `styles-themes.css` 全局层。
  - 注册表只登记色板槽位（`palette`）与变量名，不写颜色值；`styleLibrary.test.ts` 校验每个色板变量都在对应风格的 palette 标记块内声明。
  - 颜色随根节点 `data-theme="light"|"dark"` 与 `data-preset=...` 自动继承，风格库不自己造主题切换；带配色的风格在暗色下使用块内的暗色对应值。
  - 预览作用域限定在 `.cl-style-preview[data-style="..."]` 容器内，不污染组件库其他页签或全局。

## 5. 实现落点

| 文件 | 责任 |
|---|---|
| `src/lib/componentLibrary/styleLibrary.ts` | 四套风格注册表：id、文案键、规则标签、引用 Token 清单、可选色板槽位 `palette` |
| `src/components/component-library/StyleLibraryPanel.tsx` | 风格卡片组、选中切换、共用示例预览（带配色的风格在预览顶部渲染色板条）、Token 依据说明 |
| `src/components/component-library/styles/style-library.css` | 共用示例骨架 + 色板条基础样式 + 四套作用域规则（含 `palette:paper-index` 配色变量块）；由 `StyleLibraryPanel.tsx` 导入 |
| `src/locales/{zh-CN,en-US}/component-library.ts` | `cl.styleLibrary.*`（含 `paperIndex.*`、`paletteLabel`、`rule.*`）与 `cl.tab.styles` 文案 |
| `src/lib/componentLibrary/styleLibrary.test.ts` | 注册表契约（四套风格、色板仅纸墨索引）、双端文案齐备、Token 已定义、palette 块外无 hex、palette 变量均有声明 |
| `src/components/component-library/StyleLibraryPanel.test.tsx` | 四卡片渲染、切换生效、`aria-pressed`、键盘聚焦、作用域隔离、色板条只随纸墨索引出现 |
| `src/components/component-library/ComponentLibraryPanel.test.tsx` | 页签接线：从组件库「风格库」页签进入、切换风格、返回全部资产后目录仍可用 |

## 6. 测试与门禁

- 定向：`npx vitest run src/lib/componentLibrary/styleLibrary.test.ts src/components/component-library/StyleLibraryPanel.test.tsx`（11 用例通过：注册表 6 + 面板 5）；`ComponentLibraryPanel.test.tsx`（22 用例通过，含风格库页签接线与纸墨索引色板断言）。
- 类型：`npm run typecheck` 通过。
- 样式守卫：`node scripts/styles-guard.mjs --files <新增 CSS / TSX>`，间距 / 字号 / 圆角 / 裸 z-index / `.btn` 覆写 / 内联 hex 均为 0。
- 视觉验收口径：明/暗主题与 1280 / 1920 等 960px 以上常见宽度；320 / 400px 仅兜底。
- 本次（纸墨索引）验证：上述定向用例 + `ComponentLibraryPanel.test.tsx` 全量通过；`node scripts/styles-guard.mjs --files src/components/component-library/styles/style-library.css src/components/component-library/StyleLibraryPanel.tsx` 通过（未新增字面值）；`tsc --noEmit` 对本任务文件无报错（仓内另有 `desktop-layer` 两处他人改动报错，与风格库无关）；完整主窗内的人工点选走查未执行（未起应用实例），第四套预览的明暗计算样式未在真机 WebView2 截图确认。
- 未覆盖：WebView2 真机合成像素截图 NOT_RUN（现有 debug 实例无远程调试端口，未另起隔离实例）；完整主窗内的人工点选走查未执行，页签接线由 `ComponentLibraryPanel.test.tsx` 与浏览器 harness 计算样式探针覆盖。

## 7. 变更记录

- 2026-12-21：新增风格库页签与三套风格（editorial / aurora / terminal）；手写注册表 + 作用域隔离 CSS，不重跑 manifest 生成物；双语文案、归属文档与定向测试同步落地。
- 2026-12-21：新增第四套风格「纸墨索引 paper-index」：登记六色色板槽位（`palette`），在 `style-library.css` 的 `palette:paper-index` 标记块内自带明暗两套 `--sl-paper-*` 变量，只在预览作用域生效、不写入全局 Token；预览顶部渲染色板条，测试改为校验「palette 块外无硬编码 hex、块内声明的变量只用于对应预览作用域、色板变量均在注册表登记」。
