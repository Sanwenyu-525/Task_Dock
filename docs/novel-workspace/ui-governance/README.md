# 小说工作空间 UI 与沉浸式布局治理文档

版本：1.4.1  
日期：2026-12-01  
状态：治理基线；公共骨架、截图可见问题、原生 WebView2 走查与暗色主题/正文宽度切换已过，阶段 B 四模块样板收尾整改已实施。导航状态模型、正文工作台空态与第二轮导航缺陷修复（分组切换回滚、错误来源归属、折叠并发、ARIA/焦点/键盘、216/72px 布局）已落地；2026-12-01 独立复核完成正式文档、测试资产与当前源码门禁。原生 WebView2 使用当前工作树重编译的 Debug 壳完成 21 张截图与 20/20 几何/状态断言；不是发布包验收，OS 级 DPI 矩阵未执行。  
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
| 当前源码门禁（2026-12-01） | implemented | 9 个测试文件 195/195 例通过；`styles:guard` 6 文件通过；`npm run typecheck` 0 错误；`npm run build` 成功；`docs:check` 结果见下文。日志均在 `tmp/acceptance/novel-nav-final-20261201/logs/` |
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
| `src/workspace/useWorkspaceProjectContext.test.tsx` | 29 | passed |
| `src/workbench/NovelManuscriptPanel.layout.test.tsx` | 12 | passed |
| `src/workbench/NovelManuscriptPanel.test.tsx` | 43 | passed |
| `src/workbench/ProjectWorkspacePanel.nav.test.tsx` | 73 | passed |
| **合计** | **195** | **9/9 文件，195/195 用例** |

覆盖 NAV-GUARD-01…05、NAV-ARIA-01、NAV-KBD-01/02、NAV-COLLAPSE 4 例、NAV-ERROR-SOURCE 4 例、项目切换错误隔离、图标覆盖度、布局/焦点契约、正文布局与保存守卫。提交后当前工作树实跑 9/9 文件、195/195 例通过，23.39s；日志 `tmp/acceptance/novel-nav-final-20261201/logs/tests-final.log`。

### 样式与全仓门禁

- `npm run styles:guard -- --files src/workbench/immersiveWorkspace.css,src/workbench/creative/novel/manuscript.css,src/components/ui/section-navigation.css,src/workbench/WorkspaceNavigation.tsx,src/workbench/ProjectWorkspacePanel.tsx,src/components/ui/SectionNavigation.tsx`：6 个文件，未新增字面值，通过。日志 `logs/styles-guard-current2.log`。
- `npm run typecheck`：退出码 0，0 错误。日志 `logs/typecheck-current2.log`。
- `npm run build`：退出码 0，`tsc --noEmit` 通过，Vite 构建成功（38.13s）。日志 `logs/build-current2.log`。
- 小说治理范围严格检查：`node scripts/docs-check.mjs --docs docs/novel-workspace --no-governance --strict` 退出 0，77 个 Markdown、113 条本地链接、0 条断链、0 errors、0 warnings。日志 `logs/docs-check-novel-scope.log`。
- 全仓 `npm run docs:check`：13:14 曾通过 529 个 Markdown、1527 条本地链接、0 errors；13:34 再次执行时并行任务新增 `docs/component-library/13-V3.1纠偏与验收报告.md` / `14-…`，变为 531 个 Markdown、1589 条链接、17 条断链（全部在 `docs/component-library/`，不在本目录），Result ERRORS。因该目录归并行 Agent 且仍在补证据，本轮未修改其文档；全仓门禁当前为 FAIL，不能冒充本目录通过。日志 `logs/docs-check-final6.log`。

### 浏览器视觉回归

18 张截图与 `metrics.json` 位于 `tmp/acceptance/novel-nav-final-20261201/browser-current/`，来自本轮构建的 `dist/workbench-preview.html`（预览服务仅监听本轮使用的隔离端口）。

关键实测：1440×900 展开 216px、72px 轨道 72px；父级收起仍 216px；1024×768 展开底部操作区 `bottom=712 ≤ 768`；正文唯一选中；切组取消恢复原分组；正文 flush 失败恢复写作分组且修订分组不展开；一级/二级首末焦点 `:focus-visible=true`，容器四向 `padding=4px`。浏览器只证明 Web 层，不能替代原生 WebView2。

### 原生复验

当前工作树原生 Debug 壳：2026-12-01 13:14–13:21 执行 `cargo build --manifest-path src-tauri/Cargo.toml`，退出 0，`Finished dev profile ... in 6m 43s`；产物 `src-tauri/target/debug/task-dock.exe` 为 248,060,517 bytes，页脚 `43d880e（构建时未提交） · debug · 12-01 13:18`。首轮尝试曾因并行 Agent 正在写入 `src-tauri/src/component_library/mod.rs` 报未闭合分隔符（exit 101）；未修改他人源码，重试后成功，初错不是当前阻塞。

原生复验：当前工作树 Debug 壳 + Vite 1420 当前前端，隔离数据目录 `tmp/debug/novel-nav-round2-native`，WebView2 目录 `.../webview2-currenthead`，CDP 9223。窗口由 Win32 调整到 1440×900 / 1024×768 CSS，DPR 1.25；本轮实例 PID 156788（验收后仅关闭该实例，未触碰其他实例）。

21 张截图与 `metrics-1440.json`、`metrics-1024.json` 位于 `tmp/acceptance/novel-nav-final-20261201/native-current/`；`native-assert.mjs` 20/20 通过：

- 1440×900 明暗展开 216px、正文唯一选中；72px 轨道；父级收起仍 216px 且无 `aria-controls`；同组切场景、跨组切推进成功；取消返回项目设置；NUL 正文触发真实 Rust 拒绝「正文保存失败：正文含非法控制字符」，正文保持选中、写作分组保持展开、修订分组未展开；
- 一级/二级首末焦点 `:focus-visible=true`、焦点环完整、容器四向 padding 4px；
- 1024×768 六张截图全部底部操作区完整（bottom=712≤768），216/72px 正常；重挂载后折叠偏好仍 72px、主题仍浅色；`aria-controls` 展开存在、收起移除。

边界：这是 Debug 壳 + 当前工作树前端，不是正式发布包；未覆盖 OS 100/150/200% 真实 DPI 矩阵，也未在原生侧重跑导航 loading/error 三态（后者由 9 文件 195 例覆盖）。

## 文档组成

1. [01-目标架构与布局契约](./01-目标架构与布局契约.md)：沉浸模式页面骨架、宽度策略、导航状态模型、滚动/焦点/键盘及第二轮导航事务契约（§12–§14）。
2. [02-公共组件与空态规范](./02-公共组件与空态规范.md)：页面、工具栏、列表、详情、空态、加载态、错误态等公共 UI 契约。
3. [03-小说工作空间改造与验收标准](./03-小说工作空间改造与验收标准.md)：公共规范落到小说模块，并定义逐 Tab 验收矩阵。
4. [04-Agent实施任务书](./04-Agent实施任务书.md)：可直接交给开发 Agent 的执行任务、调查、测试与交付要求。
5. [05-四模块样板设计规范与统一页面契约](./05-四模块样板设计规范与统一页面契约.md)：正文/时间线/人物/世界观四模块职责、信息层级、布局契约与长期验收基线。

以上 5 个文件在本目录真实存在；README 不列出不存在的文档入口。`02` 与 `04` 在当前工作树存在，早期“缺失”是瞬时状态，未复现。

## 长期工程资产

以下文件已随本轮交付 commit 进入 Git 跟踪（仅这 4 个文件；不包含其他并行改动）：

- `src/workbench/creative/novel/manuscriptLayout.contract.test.ts`：正文阅读宽度与窄容器可读高度契约。
- `src/workbench/workspaceNavLayout.contract.test.ts`：导航 216/72px、固定 Grid、独立滚动、焦点留白与禁止伪固定。
- `src/workbench/workspaceModuleIcons.test.ts`：全部 Profile 模块/分组图标覆盖度，防止图标轨出现空白按钮。
- `scripts/acceptance-workspace-nav.mjs`：可复用的真实浏览器导航/滚动验收脚本；生命周期为长期验收工具，不是一次性截图脚本，使用说明见文件头。

9 个第二轮测试文件路径均已存在于 Git HEAD；本轮精确提交 4 个此前未跟踪资产。当前工作树 195/195 还依赖导航实现及 6 个已跟踪测试文件中的并行未提交改动，干净 HEAD 能找到全部测试文件但不能单独复现 195 例，需相关所有者合入后复验。临时截图和日志只保留在 `tmp/acceptance/`，不进入 Git。

## 正式规范与验收报告边界

- 本目录文档是正式规范；`tmp/acceptance/novel-nav-20261130/REPORT-ROUND2.md` 与本轮 `tmp/acceptance/novel-nav-final-20261201/REPORT-FINAL.md` 只是证据报告，不替代 01–05。
- 二轮代码边界：未新增全局导航 Store、未重复实现折叠持久化、未重构正文保存业务；导航实现代码本轮未改动。若后续新增会抛异常的分组切换实现，必须在调用层转为 `false` 并按 NAV-GUARD 回滚，不能留下未处理的 rejection。
- 当前工作区仍有大量其他 Agent 的未提交改动；本轮只精确提交 4 个长期资产与 2 份正式文档（本 README 与 01），没有提交整个工作区，也没有 reset/clean/批量 checkout。9 个测试路径虽已在 HEAD，当前 195 例仍依赖 6 个已跟踪测试文件及导航实现的未提交并行改动；干净 HEAD 可通过路径核对找到文件，但不能据此宣称复现 195 例。

## 剩余风险

- 原生证据来自当前工作树 Debug 壳，不是正式发布包；Release 构建、安装/升级与 OS 级 DPI 矩阵仍未执行。
- 工作区并行修改会继续改变 `git status`、`docs:check` 的跨目录链接结果与构建状态；本轮全仓 `docs:check` 即被并行 `docs/component-library/13-V3.1…` / `14-…` 的未完成证据断链拖为 FAIL，本目录严格检查仍为 0 断链。合入他人改动后需重新执行门禁。
- `docs/ai-capability-center` 下观察到并行任务产生的两个 GBK 乱码**空目录**（Git 不跟踪空目录），正确 UTF-8 目录仍有完整内容；不属于小说治理目录，本轮未删除/重命名。
- 快速连续点击同一分组在极端情况下仍可能发起重复的模块位置保存请求；当前序号保证迟到结果不覆盖最新状态、不丢正文，后续可在导航层合并同一目标的在途事务。

## 版本记录

- 1.4.1（2026-12-01）：独立复核重建正式文档；补齐 01 §14 第二轮导航契约；恢复 README 正式版本、测试资产与当前源码门禁证据；明确原生 Debug 壳边界。
- 1.1.0（2026-11-29）：阶段 B 四模块样板收尾整改与治理基线。
