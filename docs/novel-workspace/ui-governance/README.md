# 小说工作空间 UI 与沉浸式布局治理文档

版本：1.4.2  
日期：2026-12-01  
状态：治理基线；公共骨架、截图可见问题、原生 WebView2 走查与暗色主题/正文宽度切换已过，阶段 B 四模块样板收尾整改已实施。导航状态模型、正文工作台空态与第二轮导航缺陷修复（分组切换回滚、错误来源归属、折叠并发、ARIA/焦点/键盘、216/72px 布局）已落地；2026-12-01 独立复核完成正式文档、测试资产与当前源码门禁。同日第三轮收口补充分组事务异常兜底、实例重读后的导航恢复，并把错误态「默认入口降级」收敛为 01 §14.3 的正式契约（选择 A）。原生 WebView2 使用当前工作树重编译的 Debug 壳完成 21 张截图与 20/20 几何/状态断言；不是发布包验收，OS 级 DPI 矩阵未执行；第三轮未重跑原生（当前工作树并行 Rust 拆分不可编译）。  
适用范围：Task Dock 五类工作空间的沉浸模式公共框架，首个试点为小说工作空间

## 治理原则

- 本文档是目标架构和实施规范，不代表任何功能天然已实现；结论以当前源码、当前测试和可复现证据为准。
- 实施前必须重新调查当前源码、Git 状态、全局 UI 规范和真实运行效果。
- 默认保留现有业务数据模型、IPC、模块注册与导航事务；UI/布局治理不借机重构业务领域。
- 公共样式或组件改动必须验证五类工作空间对公共骨架的影响，不得只验证小说。
- 临时验收报告只提供证据与过程，不升级为正式规范；正式契约只写在本目录治理文档中。

## 实施状态

| 阶段 | 状态 | 证据与边界 |
|---|---|---|
| 留白根因测量 | implemented | `tmp/acceptance/novel-ui-20261128/measure-before.json`（1920/1600/1280/1024/800 五档） |
| 公共沉浸布局骨架 | implemented | `src/workbench/immersiveWorkspace.css`；`measure-final.json` 与 Global 对照无差异 |
| 状态组件（11 类语义） | implemented | `src/components/ui/WorkspaceState.tsx` + `.test.tsx`（8 例） |
| 阶段 B 四模块样板 | implemented | 05 规范 1.1.0：时间线核心/辅助数据故障隔离、统一后台刷新状态、响应式口径分列；定向 vitest/typecheck/styles:guard/docs:check 见 `tmp/acceptance/novel-phaseb-close-20261129/` |
| 导航图标与固定布局/滚动体系（2026-11-29） | implemented | 9 个一级分组与全量二级模块图标登记；侧栏只有 216/72px 两档；Grid 固定行高、头脚固定、`.ws-nav-groups` 独立滚动；`workspaceNavLayout.contract.test.ts` 与 `workspaceModuleIcons.test.ts` 固化结构契约。真实浏览器度量见本轮 `browser-current/metrics.json` |
| 导航状态模型与正文工作台空态（2026-11-30） | implemented | 01 §12–§14 固化选中/展开分离、导航状态与错误来源、一级键盘与焦点留白；正文工作台空态矩阵与阅读宽度 700/900px 由 05 与 `NovelManuscriptPanel.layout.test.tsx` 覆盖 |
| 第二轮缺陷修复（2026-11-30，独立复核 2026-12-01） | implemented | 01 §14 固化七组契约：`onSelectGroup: Promise<boolean>`、`confirmedExpandedRef` 与乐观展开回滚、`groupSwitchSeqRef` 丢弃迟到结果、导航只由项目实例驱动 `navStatus/navError/errorSource`、折叠草稿序号保护、收起移除 `aria-controls`、一级键盘与 `:focus-visible` 留白。实现文件：`WorkspaceNavigation.tsx`、`ProjectWorkspacePanel.tsx`、`useWorkspaceProjectContext.ts`、`workspaceContextScope.ts`、`immersiveWorkspace.css`、`section-navigation.css`、`SectionNavigation.tsx`。本轮未修改导航实现代码，只做独立复核 |
| 第二轮独立复核门禁（2026-12-01，历史记录） | implemented | 9 个测试文件 195/195 例通过；`styles:guard` 6 文件通过；`npm run typecheck` 0 错误；`npm run build` 成功；`docs:check` 结果见下文。日志均在 `tmp/acceptance/novel-nav-final-20261201/logs/` |
| 第三轮收口（2026-12-01） | implemented | 01 §14.1-8 与 §14.3-4/6/7 固化：分组事务在所有者层（`switchModule`）统一捕获意外异常并转 `false` + 可追踪提示，导航层兜底不产生未处理拒绝；修复 `saveModule` 在实例为空时因 `undefined !== null` 跳过重读的缺陷，重读成功恢复 `navStatus/navError` 且只清理实例归因的读取错误；错误态默认入口确认为真实模块的降级导航（契约选择 A）。新增 7 例：NAV-EXC-01/02、NAV-ERROR-DEGRADE 与导航恢复 4 例。本轮 9 文件 202/202 通过、`styles:guard` 通过、治理目录严格文档检查通过；`npm run typecheck` / `npm run build` 被并行 Agent 的 shelf/component-library 未完成改动阻塞（详见下文），本轮 5 个变更文件 0 诊断 |
| 浏览器视觉回归（2026-12-01） | implemented | 18 张 Edge/Chromium 截图来自本轮 `npm run build` 的 `dist/workbench-preview.html`；1440×900 与 1024×768 的展开/72px、父级展开/收起、同组切场景、切组成功/取消、正文 flush 失败回滚、一级/二级首末焦点环、1024 底部按钮均断言通过；`browser-current/metrics.json` 实测导航 216/72px |
| 当前工作树原生 WebView2（2026-12-01） | implemented / Debug 壳 | 当前工作树 `cargo build` 退出 0（6m43s），Debug 壳页脚 `43d880e（构建时未提交） · debug · 12-01 13:18`；真实 WebView2 + Vite 1420 当前前端完成 21 张截图、20/20 几何/状态断言。不是发布包验收，OS 级 DPI 矩阵未执行 |
| OS 级 DPI 矩阵 | not executed | 未做 OS 100/150/200% 真实 DPI 切换；不得伪造完成状态。当前原生证据只覆盖 DPR 1.25（OS DPI 120） |

未完成项不折算为通过；历史阶段证据保留在原验收目录，不作为本轮当前源码结论。

## 第二轮验收证据（2026-12-01）

### 定向测试

| 测试文件 | 用例数 | 结果 |
|---|---:|---|
| `src/workbench/creative/novel/manuscriptLayout.contract.test.ts` | 2 | passed |
| `src/workbench/workspaceNavLayout.contract.test.ts` | 11 | passed |
| `src/workbench/workspaceModuleIcons.test.ts` | 7 | passed |
| `src/components/ui/SectionNavigation.test.tsx` | 14 | passed |
| `src/workspace/workspaceContextScope.test.tsx` | 4 | passed |
| `src/workspace/useWorkspaceProjectContext.test.tsx` | 33 | passed |
| `src/workbench/NovelManuscriptPanel.layout.test.tsx` | 12 | passed |
| `src/workbench/NovelManuscriptPanel.test.tsx` | 43 | passed |
| `src/workbench/ProjectWorkspacePanel.nav.test.tsx` | 76 | passed |
| **合计** | **202** | **9/9 文件，202/202 用例** |

覆盖 NAV-GUARD-01…05、NAV-EXC-01/02、NAV-ARIA-01、NAV-KBD-01/02、NAV-COLLAPSE 4 例、NAV-ERROR-SOURCE 4 例、NAV-ERROR-DEGRADE、导航恢复 4 例、项目切换错误隔离、图标覆盖度、布局/焦点契约、正文布局与保存守卫。第三轮收口后当前工作树实跑 9/9 文件、202/202 例通过，22.88s；日志 `logs/round3-tests.log`。195/195 的第二轮记录保留在 `logs/tests-final.log`，不作为本轮结果。

### 样式与全仓门禁

- `npm run styles:guard -- --files src/workbench/immersiveWorkspace.css,src/workbench/creative/novel/manuscript.css,src/components/ui/section-navigation.css,src/workbench/WorkspaceNavigation.tsx,src/workbench/ProjectWorkspacePanel.tsx,src/components/ui/SectionNavigation.tsx`：6 个文件，未新增字面值，通过。日志 `logs/round3-styles-guard.log`。
- `npm run typecheck`：退出码 2，165 条错误全部位于并行 Agent 的 `src/components/shelf/*`、`src/components/component-library/preview/adapters/*`、`src/components/files/OperationQueueBar.test.tsx`；本轮 5 个变更文件（`WorkspaceNavigation.tsx`、`ProjectWorkspacePanel.tsx`、两个对应测试、`useWorkspaceProjectContext.ts` 及其测试）无诊断。日志 `logs/round3-typecheck.log`。
- `npm run build`：退出码 2，在 `tsc --noEmit` 阶段被上述并行文件阻断，未进入 Vite 打包；不记为通过。日志 `logs/round3-build.log`。
- 为浏览器复验执行 `npx vite build`（跳过类型检查）成功，35.43s；仅用于生成当前源码的预览产物，不替代构建门禁。日志 `logs/round3-vite-build.log`。
- 小说治理范围严格检查：`node scripts/docs-check.mjs --docs docs/novel-workspace --no-governance --strict` 退出 0，77 个 Markdown、116 条本地链接、0 条断链、0 errors、0 warnings。日志 `logs/round3-docs-check-novel.log`。
- 全仓 `npm run docs:check`：542 个 Markdown、1620 条本地链接、17 条断链（全部在并行 Agent 的 `docs/component-library/13-V3.1纠偏与验收报告.md` / `14-…` 证据目录），Result ERRORS；本目录严格检查仍为 0 断链。日志 `logs/round3-docs-check-global.log`。

### 浏览器视觉回归

18 张截图与 `metrics.json` 位于 `tmp/acceptance/novel-nav-final-20261201/browser-current/`，来自本轮构建的 `dist/workbench-preview.html`（预览服务仅监听本轮使用的隔离端口）。

关键实测：1440×900 展开 216px、72px 轨道 72px；父级收起仍 216px；1024×768 展开底部操作区 `bottom=712 ≤ 768`；正文唯一选中；切组取消恢复原分组；正文 flush 失败恢复写作分组且修订分组不展开；一级/二级首末焦点 `:focus-visible=true`，容器四向 `padding=4px`。浏览器只证明 Web 层，不能替代原生 WebView2。

第三轮收口复验（2026-12-01，当前源码）：`npx vite build` + `make-preview` 后由隔离端口 4175 运行 `round3-browser-check.mjs`，18 张截图与 `metrics.json` 位于 `browser-round3/`，13 个断言快照全部通过：1440×900 明暗展开 216px、72px 轨道、1024×768 底部操作区 `bottom=712`、父级展开/收起与 `aria-controls` 移除、同组切场景、跨组切推进、未保存表单取消回滚、正文 flush 失败回滚、一级/二级焦点环。异常 rejection 与导航错误态降级没有可用的浏览器夹具（会抛异常的事务只存在于防御路径，错误态夹具未在本轮修改共享 `make-preview`），由 Vitest 的 NAV-EXC-01/02 与导航恢复 4 例覆盖。日志 `logs/round3-browser.log`。

### 原生复验

当前工作树原生 Debug 壳：2026-12-01 13:14–13:21 执行 `cargo build --manifest-path src-tauri/Cargo.toml`，退出 0，`Finished dev profile ... in 6m 43s`；产物 `src-tauri/target/debug/task-dock.exe` 为 248,060,517 bytes，页脚 `43d880e（构建时未提交） · debug · 12-01 13:18`。首轮尝试曾因并行 Agent 正在写入 `src-tauri/src/component_library/mod.rs` 报未闭合分隔符（exit 101）；未修改他人源码，重试后成功，初错不是当前阻塞。

原生复验：当前工作树 Debug 壳 + Vite 1420 当前前端，隔离数据目录 `tmp/debug/novel-nav-round2-native`，WebView2 目录 `.../webview2-currenthead`，CDP 9223。窗口由 Win32 调整到 1440×900 / 1024×768 CSS，DPR 1.25；本轮实例 PID 156788（验收后仅关闭该实例，未触碰其他实例）。

21 张截图与 `metrics-1440.json`、`metrics-1024.json` 位于 `tmp/acceptance/novel-nav-final-20261201/native-current/`；`native-assert.mjs` 20/20 通过：

- 1440×900 明暗展开 216px、正文唯一选中；72px 轨道；父级收起仍 216px 且无 `aria-controls`；同组切场景、跨组切推进成功；取消返回项目设置；NUL 正文触发真实 Rust 拒绝「正文保存失败：正文含非法控制字符」，正文保持选中、写作分组保持展开、修订分组未展开；
- 一级/二级首末焦点 `:focus-visible=true`、焦点环完整、容器四向 padding 4px；
- 1024×768 六张截图全部底部操作区完整（bottom=712≤768），216/72px 正常；重挂载后折叠偏好仍 72px、主题仍浅色；`aria-controls` 展开存在、收起移除。

边界：这是 Debug 壳 + 当前工作树前端，不是正式发布包；未覆盖 OS 100/150/200% 真实 DPI 矩阵，也未在原生侧重跑导航 loading/error 三态（后者由 9 文件 195 例覆盖）。

第三轮收口未重跑原生：当前共享工作树存在并行 Agent 的 Rust 模块拆分中间态（`src-tauri/src/agents/tests.rs` 与 `agents/tests/`、`clipboard/platform.rs` 与 `platform/`、`commands/backup.rs` 与 `backup/`、`file_workspace/tests.rs` 与 `tests/`、`window_shape.rs` 与 `window_shape/` 同名模块并存），无法稳定编译；按规范不得清理或覆盖他人改动，故标记 `ENVIRONMENT BLOCKED`，不把 13:18 的历史 Debug 壳结果当作本轮原生结论。

## 文档组成

1. [01-目标架构与布局契约](./01-目标架构与布局契约.md)：沉浸模式页面骨架、宽度策略、导航状态模型、滚动/焦点/键盘及第二轮导航事务契约（§12–§14）。
2. [02-公共组件与空态规范](./02-公共组件与空态规范.md)：页面、工具栏、列表、详情、空态、加载态、错误态等公共 UI 契约。
3. [03-小说工作空间改造与验收标准](./03-小说工作空间改造与验收标准.md)：公共规范落到小说模块，并定义逐 Tab 验收矩阵。
4. [04-Agent实施任务书](./04-Agent实施任务书.md)：可直接交给开发 Agent 的执行任务、调查、测试与交付要求。
5. [05-四模块样板设计规范与统一页面契约](./05-四模块样板设计规范与统一页面契约.md)：正文/时间线/人物/世界观四模块职责、信息层级、布局契约与长期验收基线。
6. [page-prompts/](./page-prompts/README.md)：小说工作空间 17 个页面的 UI 改造任务书正式归档（逐页索引、module ID、组件/CSS/测试路径、共享范围、维护与修订规则）。后续 Agent 要执行单页改造时，从该索引进入，不要另建/复制任务书。

以上 6 个入口在本目录真实存在；README 不列出不存在的文档入口。`02` 与 `04` 在当前工作树存在，早期“缺失”是瞬时状态，未复现。

## 长期工程资产

以下 4 个第二轮长期资产已随当时交付 commit 进入 Git 跟踪（不包含其他并行改动）：

- `src/workbench/creative/novel/manuscriptLayout.contract.test.ts`：正文阅读宽度与窄容器可读高度契约。
- `src/workbench/workspaceNavLayout.contract.test.ts`：导航 216/72px、固定 Grid、独立滚动、焦点留白与禁止伪固定。
- `src/workbench/workspaceModuleIcons.test.ts`：全部 Profile 模块/分组图标覆盖度，防止图标轨出现空白按钮。
- `scripts/acceptance-workspace-nav.mjs`：可复用的真实浏览器导航/滚动验收脚本；生命周期为长期验收工具，不是一次性截图脚本，使用说明见文件头。

9 个第二轮测试文件路径均已存在于 Git HEAD；第二轮复核曾精确提交 4 个长期资产。第三轮收口分两次精确提交（不包含其他并行改动）：第一次纳入导航实现与对应测试 `src/workbench/WorkspaceNavigation.tsx`、`src/workbench/ProjectWorkspacePanel.tsx`、`src/workbench/ProjectWorkspacePanel.nav.test.tsx`、`src/workspace/useWorkspaceProjectContext.ts`、`src/workspace/useWorkspaceProjectContext.test.tsx` 与本 README 和 01；第二次补入导航依赖的公共层 `SectionNavigation.tsx` / 测试 / `section-navigation.css`、`workspaceModuleIcons.tsx`、`immersiveWorkspace.css`、`workbench.css`（`activeRole`、`expanded`、`tip`、`aria-controls` 与 216/72px 两列布局）。当前工作树仍混有大量其他 Agent 改动，干净 HEAD 是否可独立复现 202 例还取决于小说正文面板等并行文件的所有者后续合入，因此标记 PARTIAL，不宣称干净检出环境已建立。

## 正式规范与验收报告边界

- 本目录文档是正式规范；`tmp/acceptance/novel-nav-20261130/REPORT-ROUND2.md` 与本轮 `tmp/acceptance/novel-nav-final-20261201/REPORT-FINAL.md` 只是证据报告，不替代 01–05。
- 二轮代码边界：未新增全局导航 Store、未重复实现折叠持久化、未重构正文保存业务。第三轮只在事务所有者层补异常出口（`switchModule` 捕获 → `false` + 提示）与导航层防御兜底（`selectGroupSafely`），并修复 `saveModule` 实例重读条件（`?? null`）；未改变正常切换、守卫、flush 与串行写链语义。
- 当前工作区仍有大量其他 Agent 的未提交改动；第三轮只精确提交上述 11 个导航实现/测试/样式文件与 2 份正式文档（分两次提交），没有提交整个工作区，也没有 reset/clean/批量 checkout。`npm run typecheck` / `npm run build` 的全仓失败来自并行 shelf/component-library 改动，不是本目录引入；本目录严格文档检查 0 断链。

## 剩余风险

- 第二轮原生证据来自当时的 Debug 壳，不是正式发布包；Release 构建、安装/升级与 OS 级 DPI 矩阵仍未执行。第三轮未重跑原生：当前共享工作树存在并行 Rust 模块拆分中间态（同名 `x.rs` 与 `x/` 并存），无法稳定编译，标记 `ENVIRONMENT BLOCKED`。
- 工作区并行修改会继续改变 `git status`、`docs:check` 的跨目录链接结果与构建状态；本轮全仓 `docs:check` 即被并行 `docs/component-library/13-V3.1…` / `14-…` 的未完成证据断链拖为 17 条 ERRORS，`typecheck` / `build` 被并行 shelf/component-library 未完成改动阻断；本目录严格检查为 0 断链、本轮 5 个源文件 0 诊断。合入他人改动后需重新执行全仓门禁。
- `docs/ai-capability-center` 下观察到并行任务产生的两个 GBK 乱码**空目录**（Git 不跟踪空目录），正确 UTF-8 目录仍有完整内容；不属于小说治理目录，本轮未删除/重命名。
- 快速连续点击同一分组在极端情况下仍可能发起重复的模块位置保存请求；当前序号保证迟到结果不覆盖最新状态、不丢正文，后续可在导航层合并同一目标的在途事务。

## 版本记录

- 1.5.0（2026-12-03）：建立 `page-prompts/` 页面任务书正式归档（17 份），修复全部格式损坏并按当前源码修正 6 份事实错误、补齐 4 页专业契约与 4 个共享页的跨 Profile 约束；新增逐页索引、源码事实核对矩阵、跨 Profile 兼容矩阵、格式与 ZIP 检查报告。只改文档，未动业务代码。
- 1.4.2（2026-12-01）：第三轮收口。01 §14.1-8 新增事务异常兜底契约；§14.3-4 把错误态「默认入口降级」定为契约选择 A，并新增 §14.3-6/7 的模块切换、持久化与恢复边界；README 更新 202/202 测试、门禁现状、浏览器复验与原生阻塞说明。
- 1.4.1（2026-12-01）：独立复核重建正式文档；补齐 01 §14 第二轮导航契约；恢复 README 正式版本、测试资产与当前源码门禁证据；明确原生 Debug 壳边界。
- 1.1.0（2026-11-29）：阶段 B 四模块样板收尾整改与治理基线。

## 正文资料抽屉专项（2026-12-05）

- [08 本章资料响应式整改与验收](08-本章资料响应式整改与验收-20261205.md)：局部遮罩、统一资料头、焦点、跨断点意图与正文状态验证；2026-12-05 收尾补齐 1272×980 原生 WebView2 四态截图、遮罩/抽屉同步退出动画，并纠正 docs:check 结论（19 Errors / 63 Warnings，不等于通过）。桌面工作台最小窗口宽度固定 960 DIP，960 以下不再测试；420 历史记录仅归档。
