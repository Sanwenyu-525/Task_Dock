# 开发工作空间（D1）验收基线

| 字段 | 值 |
|---|---|
| 文档状态 | Current（含研发生命周期分层验收） |
| 文档类型 | Acceptance / Current Findings |
| 责任模块 | Development Workspace（D1）+ Workbench Integration |
| 最后更新 | 2026-12-19 |
| 最后源码核对 | 2026-12-19（12-14～12-16 链路断点与能力需求来源已合入；12-19 概览 Git 错误态修复） |
| 核对基准 | 2026-12-19 共享工作树 `main@b71277d`；九模块和 L2–L4 的历史基线为 `0e83188`、`439f941` |

## 2026-12-19 概览 Git 错误态、事项逐条验收与发布提示

**概览 Git 错误态**（`OverviewPanel`，不改后端命令/数据口径）：

- 刷新失败保留上次探测结果，卡片内提示「Git 探测失败：…。下方保留上次探测结果。」并可重试；首次失败保留字段骨架（显示「未读取」），不再整卡替换为空态；卡片标题栏新增「刷新仓库状态」。
- 验证：`projectSwitchIsolation.test.tsx` 17 项通过（新增刷新失败保留旧结果与重试恢复用例）；`styles-guard` 对 `overview.css` 通过。

**事项纳入逐条验收（v168，产品确认）**：

- 迁移 v168 新建 `development_item_reviews`（备份规则 822）；新增命令 `development_lifecycle_item_quality` / `development_lifecycle_accept_item`；`development_lifecycle_quality_queue` 增加项目级 `items / itemsTotal / itemsTruncated`；版本候选与清单快照支持 `item`；发布对话框只展示事项验收提示、不阻断发布。
- 前端：质量页新增「开发事项验收」区与 `LifecycleItemQualityPanel`（登记逐条验收、历史、过期提示）；版本范围搜索新增「事项」类型；发布对话框新增 `ItemReviewHints`。
- 验证：见本节末尾「验证记录」。
- 未覆盖：旧库 v167→v168 升级回放与备份包往返未在运行时执行；版本范围选择事项、发布对话框事项验收提示、概览 Git 刷新失败只有组件级证据（未在 Dev 原生点击）。

**验证记录（2026-12-19）**：

- 前端：`npx vitest run src/workbench/creative/development src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx --maxWorkers=2` → 46 文件 / 691 项：690 通过；唯一失败 `ProjectManagementPanel.test.tsx` 的「本机待处理记录写入失败时不调用计划创建」为并行抖动，单独复跑 62/62 通过。原生验收中发现的缺陷修复后，`LifecycleDelivery.test.tsx` 32 项通过（含新增的「质量页包装层保留选中的开发事项并打开事项验收面板」）、`projectSwitchIsolation.test.tsx` 17 项通过。`styles-guard overview.css` 通过。本轮末 `npx tsc --noEmit` 退出码 2，仅有两个其它任务在途文件错误（`CapsuleDock.tsx` 缺少 `./DesktopLite`、`navEntryKeywords.ts` 缺少 `desktop` 键），本任务文件无类型错误。
- 文档：`node scripts/docs-check.mjs` 的数据库事实只剩 `备份规则 HEAD/工作区数量` 与 `备份规则 HEAD/工作区名称` 两项预期差异（v168 与规则 822 尚在工作树，未单独提交）；开发空间文档无断链/事实错误。
- Rust 编译与集成测试：首次 `cargo test --test development_lifecycle item_quality` 发现 `quality_queue.rs` 对 `limit` 的 `i64 → usize` 类型错误并已修复；再次编译时 Cargo 重建 bin 因运行中的 Dev 实例占用 `src-tauri/target/debug/task-dock.exe` 报 `拒绝访问 (os error 5)`，未生成测试结果。**4 项新增集成测试未执行**（ENVIRONMENT BLOCKED：目标文件被运行实例占用；当日本机物理内存使用率 94% 高于 85% 准入线，未切换独立 target 重编译）。
- Dev 原生验收（C 通道：真实 WebView2 + 真实 SQLite + 隔离数据目录，证据在 `tmp/acceptance/dev-workspace-20261219/out/`，11 张截图 + `result.json`；命令：`python scripts/acceptance/isolated_desktop.py -- node tmp/acceptance/dev-workspace-20261219/drive.mjs src-tauri/target/debug/task-dock.exe tmp/acceptance/dev-workspace-20261219/out`）：
  - 走通：首页项目卡进入开发项目工作区 → 研发管理 → 质量与验收 → 「开发事项验收」列出事项（`item-queue-visible`）→ 进入事项验收面板 → 登记人工验收（验收条目「接口联调完成」、结论「通过」、快照 `accept-commit-1`）→ 面板显示「对应当前事项快照」与历史 → 回读 `development_lifecycle_item_quality` 得 1 条 `current=true` 记录与原始结论 → 返回待办 → 改动事项状态与更新时间 → 重开面板显示「待复验」。
  - 过程中发现并修复：`LifecycleQualityPage` 包装层只保留 `kind === "feature"` 的选中对象，导致点击事项后无法打开事项验收面板；已放宽为保留 `item` 并补组件测试。
  - 未覆盖：版本范围选择事项、发布对话框事项验收提示、只读/归档界面点击、概览 Git 刷新失败的真机走查。

## 2026-12-19 全流程走查与 UI/交互修复

**走查范围**（Dev 功能验收 C 通道：真实 WebView2 + 隔离 SQLite + 隔离数据目录；驱动 `tmp/acceptance/dev-flow-20261219/flow.mjs`，证据 `tmp/acceptance/dev-flow-20261219/out-flow7/`，29 张截图 + `result.json`，21 个步骤全部通过，无 console/page error）：

- 首页 → 开发项目工作区；逐一进入概览、研发管理（工作项 / 目标与计划 / 能力与资源 / 交付与验收 / 质量与验收 / 版本与发布）、设计画布、开发事项、仓库与风险、Agent 接续、构建与验收、任务关联、设置。
- 研发生命周期主链路：工作项「新建需求」（查重预览「未发现相似需求」→ 确认创建 → 详情）→「采纳并标记已分诊」→「规划为功能」（新建功能、功能目标/描述/验收标准/P1 → 回执「功能规划已保存」→「查看功能详情」）→ 质量与验收出现「验收记录 PDF 导出」并可进入功能质量面板；目标与计划中功能计数 0 / 1。
- 开发事项：新建事项（标题 + 阶段）成功，看板待办栏 +1。
- 仓库与风险：登记开发仓库「链路演示仓库」（临时真实 Git 仓库 `demo-repo`，分支 main、HEAD 0d377d7、工作区干净）→ 概览「去设置关联仓库」跳到设置模块并自动进入项目信息编辑 → 选择「关联开发项目」保存 → 概览「仓库概览」显示分支 main / HEAD 0d377d7 / 改动 0 / 风险 0，点击「刷新仓库状态」后保持并正常回读；仓库与风险页显示仓库状态、工作区变更 0、当前分支、风险待处理 0；构建与验收提示仓库缺少 `tmp/integration` 台账。
- 未覆盖：设计画布新建/编辑，导入清单，关系图/路线图，任务执行，Git 未提交变更与非干净工作区展示，存在 `tmp/integration` 台账时的构建追溯，窄屏窗口下的同流程复走。

**走查发现并修复的 UI/交互问题**：

- 一级模块导航在默认窗口宽度（右侧上下文栏常驻，内容列 622px）把「设置」挤出可视区，需横向滚动才能发现九模块中的最后一个：`developmentShell.css` 在 `@container ui-page (max-width: 40rem)` 下把 `.ws-tabs` 导航项间距收为 0、内边距收为 `--space-1`（只影响开发空间一级模块导航，更窄时仍横向滚动）。实测 `clientWidth 555 = scrollWidth 555`，无裁切项。
- 研发管理二级页签「版本与发布」被右缘裁切，且快照页的裸文字「刷新」被挤到页签下一行单独右对齐：`ProjectManagementPanel.css` 收窄开发空间视图页签内边距（6px）与图标间距（`--space-1`，4px）；`ProjectManagementPanel.tsx` 把开发空间的快照刷新改为与「工作项」一致的图标按钮（`aria-label="刷新项目快照"`，悬停提示同文），非开发项目保留「刷新」文字按钮。实测六个子页签 238–802px 单行完整，刷新图标与页签同排。
- Agent 接续四张统计卡在默认宽度下每张仅约 143px，「Agent 轮次候选」「待人工验收任务」被折成「候/选」「任/务」两行：`d1.css` 增加 `@container d1-metrics (max-width: 46rem)` 时该页统计改两列（≤20rem 回落单列）。实测每卡 303px、标签高度 17px（单行）。
- 开发事项顶部统计卡缺少「待办」，总数 5 与可见分项 1+1+1+0 不等、与看板「待办（2）」不一致：`ItemsPanel.tsx` 补上「待办」卡并改为 6 卡；`d1.css` 为 `data-count="6"` 增加响应列数（>50rem 六列、≤50rem 三列、≤32rem 两列、≤20rem 单列）。实测 3×2 排列，全部事项 5 = 待办 2 + 进行中 1 + 受阻 1 + 已完成 1 + 归档 0。
- 工作项为空的全新项目仍提示「没有匹配的工作项，可调整筛选条件。」，无筛选时无法指出下一步：`LifecycleWorkspace.tsx` 区分空项目与筛选无结果，无筛选且零工作项时显示「还没有工作项。点击上方「新建需求」或「新建 Bug」登记第一条。」（列表与看板；有搜索/筛选时保留原提示）。

**验证记录（2026-12-19 本轮）**：

- 前端：`npx vitest run src/workbench/creative/development src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx --maxWorkers=2` → 46 文件 / 694 项全部通过（新增 `LifecycleWorkspace.test.tsx` 空项目提示用例、`ItemsPanel.test.tsx` 待办统计卡用例）；`npx tsc --noEmit` 0 错误；`styles-guard` 对 `developmentShell.css`、`d1.css`、`ProjectManagementPanel.css` 通过。
- Dev 原生：`python scripts/acceptance/isolated_desktop.py -- node tmp/acceptance/dev-flow-20261219/flow.mjs src-tauri/target/debug/task-dock.exe tmp/acceptance/dev-flow-20261219/out-flow7`，隔离数据目录 `tmp/acceptance/dev-flow-20261219/data-flow6` 与独立 WebView2 目录 `webview2-flow6`；21 步 ok、29 张截图；`result.json` 中 `metrics.nav` / `metrics.rdTabs` / `metrics.agentStats` 记录修复前后布局度量。驱动需 Vite Dev（1420）在线；运行时 1420 的 Vite 已停止，由本次验收临时启动同工作区 `npx vite --port 1420 --strictPort`，并在首次冷启动依赖预构建完成后再运行驱动。
- 本轮未改 Rust；上一轮的 Rust 4 项集成测试仍未执行（原因同上：运行实例占用 `task-dock.exe`，本机物理内存使用率在 90% 以上波动）。

## 2026-12-08 重复任务与统一详情

实现、测试和桌面证据分别记在 第三轮专项。未执行的完整测试与 Windows 原生矩阵不计入通过；以下历史记录保留原口径。

## 2026-12-07 统一详情专项复核

当前轮次实际源码为 `main@5411519`；归档导航、写权限和新增/未执行测试分开记录于 专项复核。以下旧报告保留原始核对基准，不能当作本轮结果。

## 2026-12-12 九模块界面复核

合入主工作区后额外核对两项兼容行为。新旧录入协议按不同顺序重用同一请求编号时，确认流程只允许建立一个工作项和一条创建事件。质量与版本已移至研发管理上层，恢复旧偏好后，质量页的实际计划范围须与可见选择一致。独立检出的截图仅作为合入前的证据。

见本轮实施与验收记录。开发项目从正常导航进入，核对以下易回归操作。

1. 展开规划对话框中的下拉菜单，按一次 Esc 只关闭菜单，检查原输入与焦点。连续点击新增目标、能力和交付物，已有草稿保持不变。
2. 使用同名计划、同名任务、长标题和含相似项的导入清单。选择与解除前可辨认对象，疑似重复项默认不勾选，查看已有项再返回可继续操作。
3. 在事项、质量、Agent 接续和构建历史中切换过滤条件，核对列表、详情和可执行操作。未关联仓库和非 Git 目录不得显示健康或已验收。
4. 明暗主题、窄屏和宽屏检查任务操作列、设置危险操作、画布与路线图首屏。切换关系图到路线图时不继承旧详情，主动选择后可读回对应工作项。

## 2026-12-12 版本与交付制品

见 P1-12 操作与复验。选择功能，核对最新验收的修订、提交、仓库、制品、执行和逐条断言。取消、移除、重新绑定后保存并重开。分别替换同名等长交付副本、台账制品和测试报告，检查旧确认被拦截且没有写入发布事实。验证同号不同构建关联、跨项目、过期、非通过、缺项、重复项、重放与事务回滚。登记后移走原件，回查冻结的快照、登记撤回并核对归档只读。

## 2026-12-12 功能修订、制品与逐条人工验收

见 P1-11 操作与复验。给同一制品导入通过和失败两份真实报告，核对通过必须逐条明确选择，失败报告中的通过项也无法登记通过。改动功能、验收标准、步骤顺序、构建关联及等长文件内容后，队列和详情须撤下当前结论。复验后保留旧修订的原始断言、摘要和人工说明。检查跨项目、同号跨仓、未保存报告、并发版本冲突、重放、写入回滚、归档和多任务共享构建。旧版人工验收不得自动回填制品。

## 2026-12-12 失败用例与 Bug

参见 P1-10 实施与验收。导入混合结果，确认只有已保存失败项提供关联。按计划查找已有 Bug、取消与确认，再尝试同名查重、打开候选、返回和确认新建。回读两个不同 Bug 的 ID、来源和操作记录。核对同名跨执行、跨项目、归档、候选变化、签名混用、重放与事务末端失败。移除隔离库中的计划或仓库登记，其他有效关联必须可读。记录修复并选择回归证据完成人工验证，重开检查原失败保持不变，重新打开 Bug 后不沿用旧验证。

## 2026-12-12 测试执行与构建制品

参见 P1-09 操作及协议。准备两个隔离 Git 仓库、同号构建及两个文件制品，实际执行一次通过和一次失败的 Vitest 测试，另加一项清单未点名的测试。核对预览只读、确认后重开、跨仓同号隔离、归档只读、重复请求、同名等长文件替换、报告与快照变化及事务回滚。读取真实结果和项目事件，验证测试导入没有自动创建 Bug、验收或发布记录。

## 2026-12-12 构建与 Git 提交

参见 P1-08 实施与验收。选定历史构建后，分别核对构建记录、原始快照、本地提交和当前 HEAD。以同号跨仓、同一提交不同结果、多个提交共享前缀为对照，核实切换和过滤不会串用结论。修改隔离快照再重新核验，必须撤下旧的成功状态。继续检查短号、缺失、读取失败、未完成、工作区有改动、归档只读及原记录回查。记录本地 Git、台账和 SQLite 在操作前后的变化。

## 2026-12-12 任务与工作报告核对代码变更

参见 P1-07 实施与验收。准备一个含中文文件的 Git 范围，让台账路径、报告材料、未提交修改和真实两端差异互不相同。确认界面展示真实差异。分别从任务和报告进入，记录用户选择的范围，关闭并重新打开后回读。核对项目、仓库和报告隔离、只读、台账变化、重试与回滚。对照任务状态、交接版本、报告内容和人工验收记录，确认不会被这次核对改写。

## 2026-12-12 研发任务领取与 Agent 执行接续

从三个入口核对同一任务的指派、真实目标身份、人工代领、跨交接互斥、报告来源、终态与重派历史。验证失联交接按 ID 取消、旧计划归属、权限撤销、冲突与幂等。对照任务和验收原始记录，确保交接状态没有替代业务状态。P1-06 实施与验收

## 2026-12-12 从功能拆分研发任务

分别从规划功能卡片和需求所关联的统一功能详情进入「拆分任务」。核对来源计划、角色、优先级和真实任务 ID，返回功能确认关联。检查同名任务、非当前计划、归档与跨项目拒绝、版本冲突后二次确认、回执丢失后重试、断链后重放及事务回滚。各通道实测结果见 P1-05 实施与验收。

## 2026-12-09 从规划功能开始设计

从正式规划和统一功能详情查看「关联设计」。验收覆盖新建与复用、文档与功能归属、版本与修订、事务回滚、归档只读，以及在画布编辑保存后重新打开真实文档。P1-04 实施与验收

## 2026-12-09 从已采纳需求规划功能

从真实采纳后的需求详情分别新建和复用 Feature，核对目标计划、功能字段、保存回执和双向来源关系。核对同名目标、修订冲突、草稿保留、失去采纳资格及重试，并从结果进入正式规划。P1-03 实施与验收

## 2026-12-09 需求与 Bug 分诊

从「研发管理 → 工作项 → 待分诊」核对项目范围、计划选择、分页和空态。打开真实需求或 Bug，明确填写采纳依据、影响范围和优先级。确认后核对队列更新、统一详情的分诊记录及关闭重开后的持久状态。回归人工拒绝、明确重复、旧版本冲突和归档只读。P1-02 实施与验收

## 2026-12-08 手动需求与 Bug 录入

通过「研发管理 → 工作项」开始验收。检查编辑、查重结果、查看候选、返回编辑与确认创建。零候选和有候选均需明确确认。以真实 SQLite 比对预览前后的工作项、审计与操作回执，检查范围隔离、归档拒绝、输入和候选变更、凭据过期及幂等重试。完整契约、运行结果和证据见第四轮 P1-01 实施与验收记录。

## 2026-12-05 研发生命周期

入口为「开发项目 → 研发管理 → 工作项」。验证路径包含清单导入、需求与功能关联、方案拆任务、缺陷修复与举证、逐条人工验收、交付签收、版本登记及复盘回流。实现契约见[开发工作空间架构](ARCHITECTURE.md)。

| 通道 | 本轮实测 |
| --- | --- |
| SQLite 迁移与快照查询 | 将上一轮的隔离 Dev 库只读复制到内存后执行 v129、v130。功能清单能查到源需求、任务和人工验收记录。其他项目结果为空，外键检查结果为零。 |
| 受控浏览器 | 真实 React 组件与合成 IPC。详情慢读取时，首帧占位耗时 51.6 毫秒。80 节点图挂载耗时 730.5 毫秒，从打开至完成键盘缩放耗时 1,243.6 毫秒。节点选择用时 1,263.7 毫秒，包含自动化输入、滚动定位和重新居中。合法拖动弹出确认，确认前写入次数为零。非法拖动写入次数为零。窄窗深色长标题未导致页面横向溢出，Escape 关闭弹层后焦点回到触发控件。 |
| 工作项组件与交互 | 5 个测试文件、32 项通过。覆盖导入与重放、具备双端修订的关联、归档和非法状态限制、验收依据变更后保留输入、版本历史翻页和复盘反馈往返。 |
| 文档工具与样式 | 文档事实检查器 41 项测试通过；显式检查的 13 个生命周期样式与组件文件通过字面值守卫。 |

本轮证据目录为 `tmp/acceptance/visual-lifecycle-full-20261205/`。受控浏览器耗时来自单次采样，后端查询性能另行测量。

### 2026-12-06 复验

| 通道 | 范围与结果 |
| --- | --- |
| 隔离桌面业务 IPC | 使用正常启动的 Dev 程序、真实 WebView2 IPC 和独立 SQLite 数据目录。从清单导入追溯到功能与任务，记录 Bug 证据和人工验收，签收交付物，登记发布与撤回并从复盘生成反馈。验证了过期 revision、跨项目和归档写入拒绝。记录为 `native-journey-2026-12-06T01-47-03-322Z.json` 的 `coreStatus`。 |
| 普通工作台 | `native-journey-2026-12-06T02-00-12-894Z.json` 的 IPC 与工作台均为 PASS。顶栏选项目后进入研发管理，真实控件保存需求、建立任务关系，打开设计画布再回到原图中心，逐条复验并保存，建立版本草稿、登记发布、创建复盘反馈再返回精确来源版本。关键写入均通过独立 IPC 重读。A/B 往返无旧项目残留。在 120 DPI（125%）下测量了 1440×800、1280×720 和 960×720 的窗口，明暗截图无文档横向溢出。输入来自隔离桌面 WebView 自动化，未操作用户的物理鼠标或键盘。 |
| 受控浏览器 | 独立桌面上的私有 Vite、真实 React 与合成 IPC。慢读取下详情占位 73.3 毫秒，80 节点挂载 646.9 毫秒，点击另一个节点并完成选中耗时 135.7 毫秒。520 CSS 像素的组件区默认折叠筛选，可展开各项条件，搜索始终可用。记录在 `browser-dec06/report.json`。 |
| Rust 性能 | Windows Debug、磁盘 SQLite WAL、每项预热 5 次。1,000 项首屏 50 项查询的 30 次样本 p95 为 29.46 毫秒；80 节点一跳图的 20 次样本 p95 为 10.90 毫秒。缩小图上限后返回 26 个节点、25 条边及截断标记。记录在 `rust-performance.log`。 |
| 备份与并发 | 有内容的新增表通过正式全量备份、快速备份、旧包恢复与外键检查。双连接磁盘测试覆盖归档根项目和归档计划期间，等待写锁的关系写入在归档提交后被拒。 |
| 多选导出与图谱分支 | 受控浏览器实际下载两个已选工作项的 JSON，核对条数与对象引用。分支组件测试覆盖键盘展开/收起、共享节点去重、80 节点与 160 条边上限及失败重试。记录在 `browser-final/report.json` 和 `graph-branches-tests.log`。 |
| 工作台与组件回归 | `frontend-delivery.log` 记录 18 个文件、296 项通过。覆盖跨项目选中与迟到读取、解绑阻塞定位、回归失败后重开、来源版本往返，以及多选导出和图谱的键盘操作。同期全仓 TypeScript 检查退出码为 0。 |
| 最终 Rust 服务 | `rust-final.log` 记录生命周期集成 49 项通过，失败 0 项。按需运行的两项性能测试在同一测试程序另行执行并通过。该批 1,000 项首屏查询 p95 为 10.12 毫秒，80 节点图 p95 为 10.77 毫秒。测试输出见 `rust-perf-delivery.log`。 |
| 折叠看板与在途保存 | 两个组件测试文件共 28 项通过。可按项目、类型收起列，只有独立的合法落区才会打开领域确认表单。跨项目同名需求按引用打开，迟到保存不会在用户已切换的工作区重新弹出。记录在 `board-collapse-tests.log`。 |
| 最新隔离桌面补测 | `native-journey-2026-12-06T02-20-52-886Z.json` 的处置、窄窗往返和看板分段全部通过。真实控件重新打开 Bug 后，修订号增加，旧修复说明与证据保留。960 宽窗口从摘要或完整详情查看来源版本，再返回会恢复对应入口。WebView 拖动到折叠列标题或非法状态时均无写入；合法放置区打开确认，取消后状态和修订号保持原值。启动回执记录运行期间相关源码无变化。 |
| 冻结后前端回归 | `frontend-frozen.log` 中 18 个文件、301 项全部通过。本模块及工作台宿主按仓库严格设置执行类型检查，退出码为 0，见 `typecheck-lifecycle-final.log` 和同目录配置。 |

交付时全仓 TypeScript 检查仍有 3 个组件库测试定位参数错误，详见 `typecheck-repo-last.log`。文档检查报告还包含其他文档的断链、ADR 状态缺失，以及未提交迁移与备份表和 HEAD 的差异。本次研发工作空间归属文档在该报告中没有断链。真实桌面共保留 33 张截图，覆盖 125% DPI；安装、生产部署和其他系统 DPI 未执行。

### v126–v130 合入验证（2026-12-06）

从验收用 v125 数据库只读复制到内存，按登记顺序执行五个迁移。旧库 230 张表、350 行数据的逐表计数与升级前一致；新增 15 张表，SQLite 完整性检查通过，外键错误为零。v126 的修订和交付字段、v127 的章节来源、v128 的网址分组、v129–v130 的关系与交付记录均纳入验证范围。

在独立检出中执行全仓 TypeScript 检查通过。17 个前端测试文件共 280 项通过，包含从普通项目管理入口打开需求、查看实现功能及影响 Bug、返回原需求和切换看板。三份相关样式通过项目守卫，文档检查工具的 41 项测试通过。该次合入验证的原始输出位于 `tmp/acceptance/lifecycle-merge-20261206/`。

迁移与兼容备份已在 `5d9b72b` 合入。生产前端在包含并行备份修复的检出中构建通过。生命周期 Rust 首轮运行通过 57 项，包含全量、快速和旧包恢复，以及从 v125 升级后再次启动。1 项跨项目 IPC 用例的预期码写为 `FORBIDDEN`，运行时按公开契约返回 `PERMISSION_DENIED`；已将断言修正为实际契约。另有 2 项按测试配置忽略。原始输出分别见本轮证据目录的 `backend-vite-merged01.log` 与 `backend-rust-02.log`。

### 证据回看、版本溯源与历史产物查找（2026-12-06）

定向前端回归通过 11 个文件、96 项用例。证据回看覆盖从回归验证和逐条验收表打开所选原记录、保留未提交的结论与备注、图片和文件失效反馈。版本覆盖从已展开的快照定位当前对象、已删除或归档对象的处理，以及返回原条目和键盘焦点。候选范围覆盖翻页、切换类型、选中和反选同 ID 不同类型的记录，及最后提交的稳定 ID。结果在 `tmp/acceptance/lifecycle-repair-20261206/lifecycle-final.log`。

同轮真实 Dev 验收通过。用户 Dev 的 Vite 本体位于 1422，本轮隔离 WebView2 经本机 1421 转发复用该服务。通过普通工作台打开 Bug 回归正文、人工验收原结果与嵌套证据，返回后表单草稿保留。逐项打开版本中的原对象和证据，再读原快照确认内容一致。两类合成夹具各 205 条，第 5 页可选到旧交付物和旧构建；跨查询、跨类型保留原 4 项及新增 2 项，重开草稿再次保存。应用退出后重新打开隔离 SQLite，6 个类型与 ID 配对、原版本快照、证据与验收 ID 均核对通过，完整性检查为 `ok`。从清单导入至发布、撤回、复盘反馈的真实 IPC 主链也通过。现场回执为 `tmp/acceptance/lifecycle-repair-20261206/native/shared-dev/run-2026-12-06T10-31-23-806342Z/{smoke,launch,persistence}.json`。

### 研发管理页签布局与交互（2026-12-06）

在独立 Windows 桌面用隔离验收项目复用现有 1422 Dev 服务。1440 和 1000 CSS 像素两种视口下，逐一打开工作项、目标与计划、能力与资源、交付与验收，以及工作项的列表、看板、关系图、路线图、质量、版本六个视图。1200 像素下同时展开两侧栏，检查长计划名、状态列和详情入口，切换深色主题后复查了列表。

有数据的场景覆盖工作项搜索及空结果、关系图选中心和缩放、质量验收详情、版本草稿、计划阶段选择、能力与交付登记表单的打开和取消。定向前端回归 16 个文件、169 项通过，本模块类型检查和样式守卫通过。原生窗口截图与逐项结果位于 `tmp/acceptance/development-tabs-ui-20261206/` 下的 `final-2026-12-06T10-46-26-196593Z` 和 `supplement-2026-12-06T10-52-40-034342Z`。

用同一阶段的一项已完成功能和一项未完成任务复验，阶段行显示「功能已完成」和「功能 1/1 · 任务 0/1」。截图和可访问名称保存在同一证据目录的 `stage-2026-12-06T10-56-38-362078Z`。

## 0. 2026-12-03 项目切换隔离验收

**结论：D1 的 Overview / Items 项目切换隔离已定点修复并通过专项自动化与原生窗口验收；仓库级门禁因其他并行模块的类型检查与 Rust 编译错误保持 CONDITIONAL，D1 本轮改动本身未引入这些错误。**

本轮范围只包含：

1. 项目切换时 `OverviewPanel` 的异步快照与 handoff 状态隔离。
2. 项目切换时 `ItemsPanel` 的本地选择、筛选与编辑/创建草稿隔离。
3. 补齐项目切换专项测试。
4. 将 D1 文档从七模块升级为真实九模块，并明确公共模块边界。
5. 本轮真实 Tauri 窗口的双模式、九模块、切项目、归档与窄窗验收。

不重构工作空间壳层、导航系统、事项模型、项目管理系统，不重新设计页面。

### 0.1 实际根因

- `ProjectWorkspacePanel` 在切项目时把同一个 `OverviewPanel` / `ItemsPanel` 组件实例复用于新项目。项目 ID 变化只触发 props 更新，不会销毁两个组件内部的 `useState` / `useRef`。
- `OverviewPanel` 的风险、Git、构建快照与 handoff 都持有本地状态；旧项目的异步请求可以在新项目的首帧之后继续回填。原实现只有请求代次保护，没有项目身份边界。
- handoff 的 effect 在 `firstTaskId` 为空时直接 `return`，旧交接包、loading 和 error 不会被清除。
- `ItemsPanel` 的 `selectedId`、`query`、`stageFilter`、`statusFilter`、`sort`、`drawerClosed`、`composer`、`editing`、`editTitle`、`editStage`、`editStatus` 全部是组件本地状态，切项目后仍可能指向旧项目事项。
- 导航实际已包含九个入口，但文档仍以七个 D1 专业模块描述，未区分公共项目管理/可视化与 D1 专业模块。

### 0.2 修复后的隔离机制

**组件身份隔离**

- `ProjectWorkspacePanel` 以项目 ID 作为 React `key`：
  - `dev-overview:${projectId}`
  - `dev-items:${projectId}`
- 项目 ID 变化时旧组件实例被卸载，旧项目的选中事项、编辑草稿、筛选、加载态与错误态随实例销毁。

**Overview 数据源隔离**

- 风险、Git、构建等快照继续以 `projectId` 为归属校验；旧请求晚到时，`plan.project.id !== projectId` 与 `seqRef` 代次保护共同丢弃结果。
- handoff 无 `firstTaskId` 时显式清空 `handoff / loadingHandoff / errorHandoff`，不保留旧交接包。
- 有关联任务时，先在当前代次内置空旧 handoff 并进入 loading，再加载新任务交接。
- `mountedRef` 防止卸载后的异步 `setState`。
- 每个数据源独立维护 `loading / error / data`，失败态不伪装成空数据。
- 重试只重载当前项目的对应数据源，不复用旧项目请求。
- 没有新增全局缓存。

**Items 状态隔离**

- 以 `dev-items:${projectId}` 作为实例身份，项目切换即清空旧选择、搜索、筛选、排序、抽屉、创建表单和编辑表单。
- 不改变事项模型、revision、父子关系、保存/删除/归档服务；切项目后的默认选择仍由新项目自身的首条事项或真实空态决定。

### 0.3 项目切换专项矩阵

专项文件：`src/workbench/creative/development/projectSwitchIsolation.test.tsx`。

| 场景 | 期望 | 结果 |
|---|---|---|
| A 有 Git / 构建 / 交接，切换到 B（无任务关联） | B 首帧不显示 A 的风险、构建、交接；B 不请求旧任务 handoff | 通过 |
| A 请求未完成时快速切换 B | 旧请求结果不得覆盖 B | 通过 |
| A → B → C 连续切换 | C 稳定显示自己的数据，不残留 A/B 状态 | 通过 |
| B 查询失败 | 显示真实错误态与重试，不用空数据或 A 数据兜底 | 通过 |
| 关联任务被移除 | 旧 handoff 立即清空，不展示已失效交接 | 通过 |
| A 选中并搜索后切换 B（B 无事项） | B 搜索为空、无旧选择、显示 B 自己的真实空态 | 通过 |
| A 打开创建/编辑草稿后切换 B | B 不出现 A 的草稿，不发生跨项目写入；B 默认首条事项或空态 | 通过 |

首帧、旧请求晚到、失败态与 B 空态还通过错位 ID/延迟 Promise 做确定性断言；没有只依赖 `waitFor` 的时序偶然性。

### 0.4 九模块双模式矩阵（真实原生窗口）

窗口：工作台 WebView 物理 `1800×1000`，页面 CSS 视口 `1440×800`，系统 DPI 120（125%）。截图目录：`evidence/2026-12-03-project-isolation/curated/`。

| 模块 | Global 亮色 | Immersive 深色 | 横向溢出 | 归属 |
|---|---|---|---|---|
| 概览 | 通过 | 通过 | 无 | D1 |
| 项目管理 | 通过 | 通过 | 无 | 公共模块（壳层直接装配） |
| 可视化 | 通过 | 通过 | 无 | 公共模块（壳层直接装配） |
| 开发事项 | 通过 | 通过 | 无 | D1 |
| 仓库与风险 | 通过 | 通过 | 无 | D1 |
| Agent 接续 | 通过 | 通过 | 无 | D1 |
| 构建与验收 | 通过 | 通过 | 无 | D1 |
| 任务关联 | 通过 | 通过 | 无 | D1 |
| 设置 | 通过 | 通过 | 无 | D1 |

- Global 亮色九页：`01`–`09`；Immersive 深色九页：`10`–`18`。
- 另采 Global 深色 `19` 一张模式×主题交叉对照；Immersive 亮色首采为空白窗口，已剔除，不作为证据。
- 窄窗物理 `1200×750`、页面 CSS `960×600`：Global 亮色九页 `27`–`35`、Immersive 深色九页 `36`–`44`；18 个模块页均 `overflowX=false`。
- 九个模块均通过真实导航按钮切换；每次记录 `active`、九项 `navs`、`overflowX=false`。
- A 项目旧 `layout_json` 缺少 `visuals`，运行时把「可视化」补在末尾；B/C/D 新一轮布局按九模块 canonical 顺序。两种顺序都保留在证据中，不擅自改写用户主库。

### 0.5 项目切换与归档原生验收

| 场景 | 证据 | 结果 |
|---|---|---|
| A 项目搜索「调度器」并进入编辑态 | `21-a-items-search-edit-before-switch.png` | 旧查询与编辑表单可见 |
| A → B（空项目） | `22-b-empty-overview.png` | B 首帧无 A 的 HEAD `a9ab13e`、`50 处`、风险或交接数据 |
| B 开发事项 | `23-b-empty-items.png` | 搜索框为空、无编辑/保存表单、0 事项真实空态 |
| B → C（多事项） | `24-c-items-first.png` | 默认选中 C 首条事项「C 项目首条事项」，无 A/B 残留 |
| 归档 D 概览 | `25-d-archived-overview.png` | 已归档徽标与只读横幅 |
| 归档 D 事项 | `26-d-archived-items.png` | 新建、添加、编辑、删除按钮全部 `disabled`，事项仍可读 |

- B/C/D 均使用 canonical 九模块 `layout_json`；A 使用既有旧布局，运行时补齐可视化。
- 公开模块「项目管理」「可视化」在 A/B/C/D 的 D1 开发工作空间中均可正常进入；未归入 `DEV_CREATIVE_MODULES`。

### 0.6 本轮自动化命令与退出码

见 §6.1；日志与 `vitest-exit-codes.json` 位于本轮证据目录，以日志末行 `EXITCODE=` 为准。

### 0.7 文档同步

- `README.md`：九模块定位、概念表、源码核对范围与当前验证声明。
- `ARCHITECTURE.md`：九模块装配、公共/D1 模块边界、项目切换隔离章节。
- `DOMAIN.md`：九模块职责表、公共模块边界、项目切换规则。
- `phase2/README.md`：P2-A 已实施、P2-B/P2-C 后续；保留 P2-A 历史报告与 2026-12-02 证据。
- 本轮新增 `evidence/2026-12-03-project-isolation/`，不覆盖历史 P2-A 报告与证据。

### 0.8 剩余风险与未验证

- 100% / 150% 系统 DPI 未覆盖；当前只有 125%。
- 窄窗 Global 横向导航在 960 CSS 宽下只显示首屏入口，其余入口位于导航横向滚动区；文档级无横向溢出，9 个入口通过程序化点击逐个验证，未做滚轮/触屏逐项走查。
- A 项目旧 `layout_json` 与 canonical 九模块顺序不同，属于既有项目布局迁移问题；本轮未改主库数据。
- 全仓 `typecheck` 与 `cargo test` 被其他并行模块阻断；D1 前端专项用例通过，D1 Rust 定向用例未执行，不能据此宣称仓库整体通过。
- 多仓库、Worktree、真实构建执行仍为后续阶段，未在本轮标记可用。

## 1. 历史结论：第三轮

**第三轮两个业务问题均已修复并通过自动化验证；正式结论仍为 CONDITIONAL PASS。**

保留 CONDITIONAL PASS 的原因：

- 100% / 150% 系统 DPI 仍未覆盖。当前设备为 125%（`GetDpiForWindow=120`），不得用 WebView 视口仿真替代。
- 第三轮修改了概览错误态 UI，但未重新采集该状态的真实运行截图；自动化已覆盖，视觉状态标记 **NOT VERIFIED**。

第二轮已完成的双模式、归档只读、最小窗口、最大化/还原、工作篮等桌面证据继续有效，不因第三轮降级。

## 2. 第三轮验收范围

本轮不重构 D1，不修改 Global / Immersive 架构，只处理：

1. 人工验收记录在单任务内被 20 条上限二次截断，却仍可能报告「未截断」。
2. 开发概览在项目上下文读取失败时，把「读取失败」显示成「暂无事项 / 暂无关联任务」。
3. D1 五份文档与沉浸模式阶段文档的口径治理。

## 3. 第三轮缺陷与修复

### P1-1：单任务验收记录二次截断（已修复，test_executed）

**文件**

- `src-tauri/src/commands/development_workspace.rs`
- `src-tauri/src/commands/dev_workbench.rs`
- `src/workbench/creative/development/types.ts`
- `src/workbench/creative/development/BuildTracePanel.tsx`

**根因**

`dws_build_trace_impl` 原先对每个关联任务调用：

```rust
dev_acceptance_record_list_impl(
    db,
    Some("task".to_string()),
    Some(tid.clone()),
    Some(20),
)
```

单任务最多只读取 20 条；之后才用合并结果判断是否超过 `TRACE_ACCEPTANCE_CAP = 100`。因此：

- 单任务有 21–100 条时，21 条以后已经在读取层丢失；
- 合并结果没有超过 100 条，`acceptanceRecordsTruncated` 仍为 false；
- 前端会显示「覆盖完整」，但实际数据并不完整。

**修复**

- 保留 `TRACE_TASK_CAP = 20`。
- 保留 `TRACE_ACCEPTANCE_CAP = 100`。
- 每个任务按 `TRACE_ACCEPTANCE_CAP + 1 = 101` 条读取，作为单任务溢出哨兵。
- 单任务读取结果超过 100 条时，置 `per_task_acceptance_truncated = true`。
- 全局聚合超过 100 条时，置 `global_acceptance_truncated = true`。
- 最终 `acceptanceRecordsTruncated = 单任务溢出 || 全局溢出`。
- 聚合规模有界：最多 20 个任务 × 101 条，随后排序并截断为 100 条。
- `acceptanceTasksCovered` 仍只统计成功读取的任务；`acceptanceTasksTotal` 仍是识别出的总任务数。
- 单任务失败仍只进入 `acceptanceError`，不影响其他任务已读取记录。
- 前端截断提示改为「单任务最多读取 100 条，整体只展示最近 100 条」，不再把截断误导为仅总量问题。

**排序修复**

`dev_acceptance_record_list_impl` 的 SQL 从：

```sql
ORDER BY created_at DESC
```

改为：

```sql
ORDER BY created_at DESC, id ASC
```

同一秒内追加多条验收记录时，LIMIT 边界不再依赖 SQLite 查询计划。调用方已核对：

- 公共命令 `dev_acceptance_record_list`；
- D1 单任务接续 `dws_task_handoff_impl`；
- D1 构建追溯 `dws_build_trace_impl`。

没有为 D1 复制第二套验收 Repository。

**修复前后对比**

| 场景 | 修复前 | 修复后 |
|---|---|---|
| 单任务 21 条 | 只返回 20 条，截断标志 false | 返回 21 条，截断标志 false |
| 单任务 100 条 | 只返回 20 条，截断标志 false | 返回 100 条，截断标志 false |
| 单任务 101 条 | 只返回 20 条，截断标志 false | 返回 100 条，截断标志 true |
| 两任务共 120 条 | 每任务 20 条，共 40 条，截断标志 false | 返回 100 条，截断标志 true |
| 同时间戳 LIMIT | 边界行可能漂移 | 按 `created_at DESC, id ASC` 稳定 |

**测试**

- 单任务 21 条、100 条不误报截断。
- 单任务 101 条必须报截断。
- 多任务合计 120 条必须报截断。
- 超过 20 个关联任务的既有上限测试继续通过。
- 一个任务读取失败、其他任务仍正常返回的既有测试继续通过。
- 同时间戳按 id 升序稳定，含 LIMIT 边界。
- 归档项目只读、项目隔离的既有测试继续通过。

### P2-1：概览错误态与空状态混淆（已修复，test_executed；真机截图 NOT VERIFIED）

**文件**

- `src/workbench/ProjectWorkspacePanel.tsx`
- `src/workbench/ProjectWorkspacePanel.nav.test.tsx`

**根因**

`cardBody` 的 `items` / `links` 分支只判断 `ctx.items.length === 0` 和 `ctx.links.length === 0`，不判断 `ctx.status`。项目上下文首次读取失败时，`status=error`、数组为空，卡片仍显示：

- 暂无事项
- 暂无关联任务

这把「读取失败」错误地表达成「真实空集合」。刷新失败但保留旧数据时，也没有任何陈旧数据标记。

**修复**

- loading / idle：显示加载状态，不显示 0 或空态。
- ready + 空集合：显示真实空态。
- ready + 有数据：正常显示。
- error + 无历史数据：显示「开发事项/关联任务读取失败：原因」和重试按钮。
- error + 保留上次成功数据：展示旧数据，同时显示「上次成功数据；本次刷新失败：原因」。
- 卡片标题徽标在 error + 有数据时改为「上次成功 N 项 / 个」。
- 开发统计在 error 时继续使用 `—`，不把旧数据或空数组显示成当前 0。
- 重试只调用 `context.reload()`，不新增读取流程。
- 非开发 Profile 的通用项目卡计数也改为仅在 ready 时显示数字，其余状态显示 `—`。

**测试**

- 首次失败时事项卡、关联卡均不显示「暂无」。
- 失败原因正确展示。
- 重试调用 `context.reload()` 后恢复真实数据。
- 已加载数据刷新失败时显示旧数据并标记陈旧。
- ready 且确实为空时仍显示真实空态。
- loading 不显示零值或空态。

## 4. 历史记录：第二轮缺陷清单（已关闭，不是本轮待办）

以下条目保留第二轮修复范围和证据，供追溯。它们均已在第二轮或归档只读收口时关闭，不再作为第三轮任务重新执行。

| 编号 | 历史缺陷 | 历史状态 | 证据/提交 |
|---|---|---|---|
| P0-1 | `success` 构建状态别名没有退出码冲突保护 | 已修复，test_executed + runtime_verified | 第二轮 `8b72a21` |
| P0-2 | 人工验收记录读取错误被静默忽略 | 已修复，故障注入 runtime_verified | `05c-builds-acceptance-error-global.png` |
| P1-1（历史） | 验收记录有界查询没有完整性提示 | 已修复；第三轮继续修正单任务二次截断 | `8b72a21` |
| P1-2 | Git risk `warn/info` 被错误显示为中/高风险 | 已修复，runtime_verified | `03b-git-risk-immersive.png` |
| P1-3 | Git 探测 `persisted` 未被 UI 消费 | 已修复，失败态未强制注入 | 第二轮测试 |
| P1-4 | 开发工作空间残留写作业务文案 | 已修复，runtime_verified | 第二轮 7×2 截图 |
| P1-5 | 开发概览 loading 可能显示真实零值 | 已修复；第三轮扩展到 error/stale 语义 | 第三轮前端测试 |
| P1-6 | 设置页视觉顺序与 DOM 顺序不一致 | 已修复，runtime_verified | `07b-settings-order-immersive.png`、`2b7d512` |
| P2-1（历史） | 归档项目前端写入口未只读 | 已修复，runtime_verified | `0ca22ca`、截图 12–14 |

历史证据目录保持原样，不迁移、不覆盖：

- `tmp/acceptance/development-workspace-round2/evidence/`
- `tmp/acceptance/development-workspace-round2/D1-round2-evidence.zip`

## 5. 历史：第二轮 Global / Immersive 七模块矩阵

第二轮真实窗口结果继续有效：

| 模块 | Global 横向导航 | Immersive 纵向导航 | 关键结果 |
|---|---|---|---|
| 概览 | 通过 | 通过 | 四格统计加载/错误占位、真实空态、卡片与快捷入口 |
| 开发事项 | 通过 | 通过 | 开发文案、空态、快速添加与阶段分组 |
| 仓库与风险 | 通过 | 通过 | Git 只读事实、`警告`/`提示`、5 条本机快照、失效目录降级 |
| Agent 接续 | 通过 | 通过 | 真实任务芯片、Agent 0 / 验收记录 1、旧请求失效 |
| 构建与验收 | 通过 | 通过 | 构建记录、台账任务、快照、覆盖 1/1、读取失败注入与重试 |
| 任务关联 | 通过 | 通过 | 开发事项 banner、已关联 1、可关联 0、弱引用说明 |
| 设置 | 通过 | 通过 | 信息 → 能力 → 资源 → 管理；DOM/CSS/焦点顺序一致 |

截图：`screenshots/01-*` 至 `07-*`，两个呈现各 7 张，共 14 张；视口 1280×820，DPR 1。

### 5.1 模式切换不变量

- 切换模式不改变 `projectId`。
- 不改变 `activeModule`。
- 不改变 `moduleOrder` / `hiddenModules`。
- 不重建或复制 D1 业务状态。
- 导航点击仍经过 `switchModule` / `switchGroup`。
- 正文 flush 守卫保持不变。
- 临时访问全局功能不清除 immersive 偏好。
- 返回 workspace 后按偏好恢复沉浸模式。
- 显式退出才持久化 global。
- 全局召回菜单复用现有 `navigationRegistry` / `navigation_layout`。
- 不留空白 Grid 列，右栏和工作篮正常。

## 6. 自动化验证

### 6.1 2026-12-03 实际命令与结果

```powershell
npx vitest run src/workbench/creative/development/development.test.tsx
# 1 file / 41 tests passed, exit 0

npx vitest run src/workbench/creative/development/projectSwitchIsolation.test.tsx
# 1 file / 7 tests passed, exit 0

npx vitest run src/workbench/ProjectWorkspacePanel.nav.test.tsx
# 1 file / 79 tests passed, exit 0

npx vitest run src/workbench/ProjectManagementPanel.test.tsx
# 1 file / 14 tests passed, exit 0

npx vitest run src/components/visual-workbench/VisualWorkbenchPanel.test.tsx
# 1 file / 12 tests passed, exit 0

npm run typecheck
# tsc --noEmit, exit 2；2 个非 D1 错误：
#   src/components/shelf/ShelfGroupDeliveryDialog.test.tsx(112,15) TS2322
#   src/components/ui/NavIcons.test.tsx(49,46) TS6133

npm run cargo -- test commands::development_workspace --lib
# exit 101；首次编译被非 D1 文件阻断：
#   src/collab/visual_resources/style_tokens.rs:164 — missing field `template_origin`
# 后续重跑 rustc 以 0xc0000409（STATUS_STACK_BUFFER_OVERRUN）崩溃；均未执行到 D1 测试

npm run arch:boundary
# features 文件 0 / 违规 0；报告模式，exit 0

npm run arch:dupes
# 2 组既有平行目录仅报告，exit 0

npm run docs:check
# report mode exit 0；20 条既有错误均在其他文档/迁移文件，D1 五份文档无新增错误
```

日志：`docs/workspaces/development/evidence/2026-12-03-project-isolation/`。前端计数以 `vitest-exit-codes.json` 为准；类型检查、Rust、架构和文档分别见 `typecheck.log`、`cargo-development-workspace-test.log`、`cargo-development-workspace-test-final.log`、`arch-boundary.log`、`arch-dupes.log`、`docs-check-final.log`，以日志末行 `EXITCODE=` 为准。

### 6.2 第三轮历史命令

```powershell
npx vitest run `
  src/workbench/creative/development/development.test.tsx `
  src/workbench/ProjectWorkspacePanel.nav.test.tsx
# 2 files / 83 tests passed, exit 0

npm run typecheck
# tsc --noEmit, exit 0

npm run cargo -- test --lib development_workspace
# 19 passed / 0 failed / 0 ignored, exit 0

npm run cargo -- test --lib commands::dev_workbench
# 19 passed / 0 failed / 0 ignored, exit 0

npm run cargo -- check --lib
# Finished dev profile, exit 0

npm run cargo -- check --bins --tests
# Finished dev profile, exit 0
```

日志：`tmp/acceptance/development-workspace-round3/evidence/`。

### 6.3 第二轮历史基线

- 前端完整回归：6 文件 / 170 项通过。
- Rust D1：16 项通过。
- `typecheck`、`cargo check --lib`、`cargo check --bins --tests` 均通过。
- 历史日志位于 `tmp/acceptance/development-workspace-round2/evidence/`。

## 7. 历史：第二轮真实桌面验收

必须使用真实 Tauri 窗口；浏览器 mock、Storybook 或效果图不能替代。

第二轮已完成并继续有效：

- Global / Immersive 两种模式、7 个模块：14 张正式截图。
- 1280×820：CDP 固定视口，真实 Tauri 页面。
- 960×640：Global / Immersive 各一张。
- 实际最小窗口：`WM_GETMINMAXINFO` 声明最小轨道 1200×750（DPI 120）；Global / Immersive 均无页面级横向溢出，`docScrollWidth == innerWidth == 1200`。
- 最大化 / 还原：原生窗口 2062×1118、客户区 2048×1104；`SW_RESTORE` 精确回到 1200×750。
- 最小窗口七模块扫描：Global / Immersive 七模块逐页检查，页面与正文均无横向溢出。
- 工作篮：最小窗口下 Global / Immersive 空态、筛选与发送目标正常。
- 无项目空态：最小窗口 Global 正常；无项目时无沉浸模式入口。
- 归档项目只读：事项/关联/设置写入口全部 `disabled`，恢复入口可用；临时夹具已清理。
- 纵向导航键盘、顶栏几何、栏宽与模式不变量：真实窗口断言通过。

第三轮未重复生成 14 张历史截图。错误态 UI 有变化，因此标记：

| 项 | 状态 | 说明 |
|---|---|---|
| 错误态 UI 自动化 | 通过 | 首次失败、原因、重试、陈旧数据、真实空态均有 jsdom 测试 |
| 错误态 UI 真实运行截图 | **NOT VERIFIED** | 未在真实 Tauri 窗口重新注入读取失败 |
| 100% / 150% 系统 DPI | **NOT VERIFIED** | 当前环境 DPI 120（125%） |

## 8. 历史：第三轮 PASS 条件与判定

只有同时满足以下条件才可 PASS：

1. P0/P1 业务缺陷已修复并有执行证据。
2. 人工验收记录读取失败不再静默。
3. 单任务与全局任一层截断都能向前端报告。
4. 验收排序在同时间戳下有稳定契约。
5. 概览 loading / empty / data / error / stale 可区分。
6. Global / Immersive 七模块无回归。
7. 项目切换、模块切换、正文 flush 和布局保存无回归。
8. TypeScript、定向 Vitest、Rust 定向测试与编译检查按实际执行通过。
9. 真实桌面验收完成，或明确标记未覆盖并按规则降级。
10. 文档同步，截图和执行日志可追溯。

本轮判定：

- 条件 1–8、10 已满足。
- 条件 9 的真实桌面矩阵沿用第二轮有效证据；第三轮错误态截图未重采，100% / 150% DPI 未覆盖。
- 因此第三轮两个业务问题判为**已修复**，整体结论保持 **CONDITIONAL PASS**，降级原因只剩两项未覆盖运行时证据。

## 9. 第四轮：七页按效果图重构（2026-11-28）

**范围**：`docs/design-refs/workspaces/开发工作空间/` 下 7 张原型图对应的 7 个 tab（概览 / 开发事项 / 仓库与风险 / Agent 接续 / 构建与验收 / 任务关联 / 设置）。

**实现方式**（不改 Rust、不改数据契约）：

| Tab | 实现 |
|---|---|
| 概览 | 新增 `OverviewPanel.tsx`：4 指标 + 最近事项表 + 仓库概览 + 下一步 + Agent 接续 / 构建验收摘要 |
| 开发事项 | 新增 `ItemsPanel.tsx`：5 指标 + 看板/列表/统计三视图 + 5 泳道 + 380px 事项详情栏 |
| 仓库与风险 | 重写 `GitRiskPanel.tsx`：4 富信息卡 + 分组改动清单 + 提交历史（未接入说明）+ 分支/Worktree + 风险清单/详情 + 安全检查 + 本机探测快照 |
| Agent 接续 | 重写 `AgentsPanel.tsx`：4 指标 + 四步流程 + Agent 轮次表 + 待接续/需关注 + 交接包正文 + 人工验收记录 |
| 构建与验收 | 重写 `BuildTracePanel.tsx`：4 指标 + 构建流水线 + 历史筛选 + 构建详情 + 检查记录 + 人工验收 + 台账来源 + 任务↔构建关联 |
| 任务关联 | 按原型重构 DOM：说明条 + 双指标条（已关联 / 可关联当前结果）+ 双列表格（任务名称 / 优先级 / 状态 / 截止·更新 / 操作）+ 关联规则页脚；优先级按 `priority` 1/2/3 映射高/中/低 |
| 设置 | 两列独立堆叠（左：项目信息 / 能力与实现说明 / 成员与权限；右：仓库与目录配置 / 数据与安全 / 项目资源 / 项目管理），补三张卡：成员与权限（单用户事实）、仓库与目录配置（按 `dev_project_list` 渲染）、数据与安全（2×2 边界说明） |

共用视觉层：`d1.css` + `ui.tsx`（`D1Stat`/`D1Card`/`D1Chip`/`D1Note`/`D1Empty` 与状态、标签、时间格式化）+ `pageProps.ts`（页面契约）。所有颜色只用语义 Token，淡染统一 `color-mix(in srgb, var(--tone) N%, var(--color-bg-surface))`。

**与原型的口径差异**（原型有、模型没有的字段一律显示「未接入 / 未读取」，不用演示数据补）：

1. 事项只有 `todo/doing/blocked/done/archived` 五态，**没有「待验证」**：泳道按真实状态建，不新增状态。
2. 提交历史、`git diff` 文本、upstream 领先/落后、worktree 清单需要新的只读接口：页面显式标注未接入，不生成假 diff、不猜领先落后数字。
3. Agent 没有角色 / 负责范围 / 工作分支 / 心跳字段：列改为「会话 / 轮次任务 / 状态 / 最近更新 / 人工验收」。
4. 「测试通过率」按台账 `task check` 记录的**退出码口径**计算，标题写作「检查通过率」，不冒充测试通过率。
5. 视觉走查所需的 `scripts/make-preview.mjs` fixture 仍缺 development 项目与 `dws_*` mock，本轮**未**做预览截图比对。

**实际验证（本机，2026-11-28）**：

```
npm run typecheck                 # tsc --noEmit, exit 0
npx vitest run src/workbench/creative/development/development.test.tsx
                                  # 39 tests passed / 0 failed, exit 0
npm run build                     # vite build, ✓ built in 17.98s, exit 0（既有 >500kB chunk 警告）
```

第三轮（事项右栏详情 / 设置两列补卡 / 任务关联重排）复核：`npm run typecheck` exit 0（仅他人未跟踪文件
`creative/game/GameHandoffSection.tsx` 的 TS6133 报错，非本轮改动）、`development.test.tsx` 39/39 通过、
`npm run build ✓ built in 10.94s`，七页截图以 `v=7/8` 批次重出。

**NOT VERIFIED**：未启动 `npm run tauri dev` 做真机视觉走查（深浅色、两套预设、320/400 窄窗、DPI、长文本）；未做 Dev 功能验收取证；未出安装包。

### 9.1 预览走查（2026-11-28，临时证据）

**方法**：`node scripts/make-preview.mjs` → `PREVIEW_PORT=4174 node scripts/serve-preview.mjs` → Chrome headless
`--window-size=1653,952 --virtual-time-budget=9000`，逐页打开 `workbench-preview.html?dev=1&module=<tab>`。

**harness 新增**（仅走查，不参与发布包）：`DEV_PROJECT / DEV_ITEMS / DEV_SUMMARY / DEV_TRACE / DEV_GIT / DEV_LINKS`，
并补 `dev_project_list`、`dev_project_probe`、`workspace_instance_get` 的 `layoutJson.activeModule`、
`workspace_task_link_list`（`WorkspaceTaskLink` 扁平形状）、`list_tasks` 开发任务分支。
夹具数值全部构造，不代表真实项目状态。

**截图**：`tmp/acceptance/dev-workspace-prototypes/shots/{overview,items,git,agents,builds,links,settings}.png`（未入库）。

**走查发现并已修**：

1. 概览「风险项 0 项」与仓库页 3 项不一致 —— 夹具顶层 `risks` 为空导致，已补；页面本身按真实字段计数。
2. 概览「构建与验收」5 列在 5/12 卡片里把「来源仓库」挤成竖排 —— 列宽改为 `96/84/60/minmax(88px,1fr)/96`。
3. 下一步文案「推进 N 项待办 / 进行中事项」把受阻也计入 —— 改为「未收口事项」。
4. 事项页默认无选中项、详情为空 → 默认选中首条（关闭详情后不再自动选中）；详情改由 `D1DetailPane` 投送到外壳右栏（右栏不可用时回退页内 aside），看板恢复五泳道满宽，不再被 380px 侧栏挤掉后两列。
5. 风险页默认无选中风险、详情为空 → 默认选中首条风险。
6. 设置页缺「成员与权限 / 仓库与目录配置 / 数据与安全」三张卡 → 已补（只写真实边界：单用户、已登记开发项目、SQLite/只读探测/剪贴板过滤/全局设置归属），并改两列独立堆叠，行高互不牵连。
7. 任务关联页旧 DOM 套皮、行高偏松、缺优先级列与关联规则 → 按原型重排双列 + 双指标条 + 5 列表格 + 页脚规则；半栏内五列列宽收窄到 `minmax(0,1fr)/44/68/104/84`。

**仍存差距（未修）**：

- 设置页原型「工作空间配置」卡（自动关联 Git 分支、产物/报告目录、构建记录保留、任务联动）没有对应设置键，未新增 Rust/SQLite 设置项（新增会动公开契约），当前只在「数据与安全」卡说明归属全局设置。
- 项目信息缺少原型的「项目编码 / 所属分组 / 项目周期 / 项目描述计数器」：模型只有 `id/createdAt/updatedAt/devProjectName/note`，未用演示值顶替。
- 事项卡片没有负责人头像、仓库行没有分支字段、Agent 行没有角色/分支/心跳 —— 均由模型缺字段导致。
- 只覆盖深色主题、1653×1100 桌面宽；未验浅色 / 另一套预设 / 320–400 窄窗 / DPI / 长文本，也未跑 `npm run tauri dev` 真机。

### 9.2 浅色主题走查（2026-11-28）

**方法**：预览 harness 自带 `?theme=light|dark|system`，逐页取
`workbench-preview.html?dev=1&module=<tab>&theme=light`，窗口 1653×1100，Chrome headless 截图到
`tmp/acceptance/dev-workspace-prototypes/shots-light/`（临时证据，未入库）。

**结论**：七页在浅色主题下均按语义 Token 渲染，没有发现「只在深色成立」的硬编码配色——卡片、表头、
泳道淡染、状态芯片、右栏详情、流水线节点、交接包正文都随 `--color-*` / `--status-*` 自动换色；
`d1.css` 全文件 0 处 hex / rgba 颜色。原型本来就是浅色稿，浅色下与原型的一致性反而比深色更高。

**走查发现并已修**：仓库与风险页「风险待处理 / 风险清单」显示 6 项，概览却是 3 项 ——
探测结果 `risks` 与 `repo.risks` 各带一份同样 3 条标记，`allRisks` 直接拼接导致翻倍。
改为按 `code|level|message|files` 去重后计数，两页统一为 3 项（高 2 / 提示 1）。

**新增守卫**：`development.test.tsx` 增 2 例「D1 视觉层主题契约」——`d1.css` 不得出现
hex/rgba 硬编码颜色，也不得为 `html[data-theme|data-material|data-preset]` 写分支覆盖；
本轮 41/41 通过。

**环境说明**：`npm run build` 的 `tsc --noEmit` 当前被他人未完成改动阻塞
（`creative/novel/ScenePlanningPanel.tsx`、`WorldviewPanel.test.tsx`、`TimelinePanel.tsx` 的 TS6133/TS2739），
本轮视觉走查改用 `npx vite build` 出图；开发工作空间相关文件自身无类型报错。

**未覆盖**：另一套视觉预设、材质切换、320–400 窄窗、DPI 缩放、真机 `tauri dev`。

### 9.3 配色与布局口径（2026-11-28）

**口径**：颜色一律取项目 Design System 语义 Token（`--color-*` / `--status-*`，深浅两套自动切换、不带原型稿的具体色值）；
版式、区块顺序、列数、行高与留白按效果图。`d1.css` 保持 0 处 hex/rgba，设置页新增样式同样只用 `color-mix(... , var(--color-*))`。

**按原型稿重排（设置页）**：

| 区块 | 原型布局 | 本轮实现 |
|---|---|---|
| 项目信息 | 左侧 88px 图标块 + 右列标签/值 | 新增 `ws-settings-info-body` + `ws-settings-info-icon`，字段仍是真实值（无编码/分组/周期字段） |
| 能力与范围 | 多列勾选 chips + 虚线「自定义能力(0)」 | 改为 `ws-settings-cap-grid` 芯片组，状态色按 available/limited/planned/unavailable 派生，虚线项如实标 0 |
| 项目成员与权限 | 成员 / 角色 / 主要职责 / 权限范围 四列表 | 改为 `ws-settings-member-table`，仅「我（项目负责人）」真实，其余一行标「未接入」 |
| 仓库与目录配置 | 图标 + 名称(主/文档) + 路径 + 分支 + 已连接 + 操作 | 行内补「分支未读取」位（无分支接口，不猜）；主/文档仓库区分无数据 |
| 工作空间配置 | 5 行配置（开关/目录/保留天数/联动） | 补只读卡：5 行标签 + 归属说明 + 「未接入 / 全局设置」徽标，不摆假开关 |
| 数据与安全 | 4 行（自动备份/频率/保留/敏感信息） | 改为行式清单 `ws-settings-security-row`，说明真实边界与归属 |

**顺带修正**：事项详情状态按钮的圆点原来固定 `--status-success`（任何状态都绿），改为由 `data-tone` 驱动 `--d1-tone`；删除按钮改用 `--color-error`。

**验证**：`development.test.tsx` 41/41 通过；`npx vite build ✓ 19.71s`（`npm run build` 仍被他人 novel 改动阻塞）；设置页 / 事项页深浅两套截图复核于
`tmp/acceptance/dev-workspace-prototypes/{shots,shots-light}/`。

**未覆盖**：另一套视觉预设、材质、320–400 窄窗、DPI、真机 `tauri dev`。

## 9.4 任务关联 / 设置页拆分为独立组件（2026-11-28 续）

动机：`ProjectWorkspacePanel.tsx` 2578 行、`ProjectWorkspacePanel.css` 2053 行，继续在单文件堆代码会放大冲突与回归成本。本轮只做**结构拆分**，不改页面行为与文案。

- 新增 `src/workbench/projectPanelText.ts`（44 行）：`KIND_OPTIONS` / `TASK_LINK_SUBJECT` / `SETTINGS_COOP_PROCESS` / `formatTaskDay` / `taskPriorityLabel`，父面板与两个子面板共用。
- 新增 `ProjectTaskLinksPanel.tsx`（286 行）+ `ProjectTaskLinksPanel.css`（388 行）：关联页搜索/状态筛选移入组件，父级注入 `links / picker / archived / subjectLabel / onAddLink / onRemoveLink`。
- 新增 `ProjectSettingsPanel.tsx`（598 行）+ `ProjectSettingsPanel.css`（437 行）：编辑表单、归档/删除的本地状态与写调用移入组件；父级注入项目、能力声明、保存后刷新与切换守卫；归档时收起编辑态由组件内 `useEffect` 接管（原父级同名 effect 删除）。
- 父面板 2578 → 1784 行，CSS 2053 → 1241 行；只保留壳层导航、概览/事项/正文分支与共享卡片样式。

**验证**：
- `npx tsc --noEmit`：本轮四个文件 0 报错（全局仍被他人 novel 改动阻塞）。
- `npx vitest run src/workbench/creative/development/development.test.tsx`：41/41。
- `npx vite build ✓ 20.38s`；`workbench-preview.html?dev=1&module=settings|links` 浅/深截图复核（`tmp/acceptance/dev-workspace-prototypes/shots-split/{wb-settings-light,wb-settings-dark,wb-links-light}.png`）。拆分中曾因重复的 `.ws-settings` 包裹导致两列塌缩，已修正并复验。
- `ProjectWorkspacePanel.nav.test.tsx` 更新前 34/44：10 个失败都在「开发工作空间（D1）」段，且该测试文件在共享工作区里有他人未提交改动（小说导航收敛）。失败断言仍指向 e7e9001 之前的旧 DOM（如 `getByLabelText("开发事项")`、`.ws-settings` 直接子节点）。基线对照：把父面板换回 HEAD 版跑同一 describe 仍是 10 失败 / 3 通过，可确认与拆分无关。随后按现状更新 D1 段：概览改查「最近开发事项 / Agent 接续」卡、事项空态改用看板泳道文案、归档用例切列表视图验状态/删除禁用、设置改查两列内部顺序；同时补齐概览在 error 且无缓存时的事项/关联失败文案（未知不退化成空态）。更新后 `ProjectWorkspacePanel.nav.test.tsx` 44/44（含他人未提交的小说导航改动一起跑）、`development.test.tsx` 41/41。

**未覆盖**：真机 `tauri dev`、320–400 窄窗、另一套视觉预设/材质、DPI。

## 9.5 通用事项页拆分为独立组件（2026-11-28 续）

动机：父面板仍把「开发事项」与「通用/小说事项」两套页面揉在同一分支里，继续修改会同时牵动两种项目类型的回归面。本轮只做**结构拆分**，通用事项页的 DOM、文案与样式类名保持不变。

- 新增 `src/workbench/GenericItemsPanel.tsx`（470 行）：快速添加、阶段筛选/分组、事项概览右栏整体移入组件；`newItemTitle / newItemStage / itemQuery / itemStatusFilter / itemStageFilter` 与 `itemStageOptions / itemGroups / itemAllGroups / itemMetrics / goalPercent` 由组件自持，不再占用父级状态。
- 父级只保留写操作与守卫：`addItem(title, stage)` 改为接收参数并返回 `"ok" | "failed" | "stale" | undefined`，标题校验、归档拦截、切项目代次守卫与错误提示仍在壳层；`cycleItemStatus / removeItem / switchModule("overview") / novelStats` 以 props 注入。开发类型仍走 `ItemsPanel`，其余类型走 `GenericItemsPanel`。
- `ITEM_STATUS_LABEL` 与 `formatWordCount` 迁到 `projectPanelText.ts`（44 → 57 行），父级留存的遗留卡片渲染与新组件共用同一份标签，避免两处漂移。
- 父面板 1784 → 1384 行；CSS 未改动（组件继续复用 `.ws-items-page` 等既有样式）。

**验证**：
- `npx tsc --noEmit`：本轮文件 0 报错（当时全局已恢复干净）。
- `npx vitest run src/workbench/creative/development/development.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx`：41/41 + 44/44 = **85/85**。
- `npx vite build ✓ 16.15s`；`workbench-preview.html?theme=light|dark` 切到通用项目的「事项」页截图复核（`tmp/acceptance/dev-workspace-prototypes/shots-split/wb-generic-items-{light,dark}.png`）：快速添加、按阶段分组清单、阶段工作量环形图与待推进栏均正常渲染；父级拆分时曾因删除区间与插入顺序错位导致文件语法损坏，已改按降序处理区间并从 HEAD 重做后通过类型检查。

**未覆盖**：真机 `tauri dev`、小说项目的右栏写作节奏卡（无预览夹具）、320–400 窄窗、另一套视觉预设/材质、DPI。
## 9.6 概览通用卡片拆分为独立组件（2026-11-28 续）

动机：父面板内联的 `cardBody` 用一个 295 行闭包同时渲染项目信息、事项、关联任务、开发项目、Git、Agent、验收入口、剧集进度与未接入能力，读改都要翻过整个壳层。

- 新增 `src/workbench/ProjectOverviewCards.tsx`（374 行）：按 `WorkspaceCard` 逐张渲染，`ctx / project / profile / devContext / gitSummary / agents` 与四个动作回调全部由父级注入；只展示壳层已持有的事实，不新增 IPC。`itemCounts` 改为组件内按 `ctx.items` 计算，`AgentSummary` 类型随组件导出。
- 父面板删除 `cardBody` 闭包、`itemCounts` memo 与本地 `AgentSummary`，调用点改为 `<ProjectOverviewCards … />`；父面板 1384 → 1088 行。
- 样式类名、DOM 结构、加载/错误分支完全不变，CSS 零改动。

**验证**：
- `npx tsc --noEmit`：0 报错。
- `npx vitest run src/workbench/creative/development/development.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx`：41/41 + 44/44 = **85/85**。
- `npx vite build ✓ 17.17s`；通用项目概览浅/深截图（`tmp/acceptance/dev-workspace-prototypes/shots-split/wb-general-overview-{light,dark}.png`）4 张卡片齐全，项目信息/事项进度/关联任务的行高与徽标与拆分前一致。

**未覆盖**：真机 `tauri dev`、320–400 窄窗、另一套视觉预设/材质、DPI。
## 9.7 页头与空态抽成纯展示组件（2026-11-28 续）

动机：父面板还剩「页头 + 归档/读取失败提示」与「无项目空态」两段纯 JSX。为避免把壳层状态机拆散，本轮只抽展示层：状态、IPC、切项目守卫、导航与布局编辑器全部留在 `ProjectWorkspacePanel`。

- 新增 `src/workbench/ProjectWorkspaceHeader.tsx`（100 行）：渲染项目名、类型/状态徽标、开发目标与工作目录、开发工作台入口，以及「已归档」「读取项目数据失败」两条提示；`onReload` 仍由父级注入 `context.reload()`。
- 新增 `src/workbench/ProjectWorkspaceEmpty.tsx`（36 行）：仅渲染空态图标、说明与「新建项目」按钮，创建流程仍在 shell。
- 父面板删除对应两段 JSX 与不再使用的图标/页头导入，1088 → 1010 行；沉浸导航、`SectionNavigation`、`ProjectLayoutEditor`、模块分支和 `WorkbenchPageDetail` 均未移动。
- 两个组件都不持有状态、不发 IPC、不注册监听，架构上仍是「壳层持有事实，展示组件只读渲染」。

**验证**：
- `npx tsc --noEmit`：0 报错。
- `npx vitest run src/workbench/creative/development/development.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx`：41/41 + 44/44 = **85/85**（导航语义、归档只读、设置/关联页均未回归）。
- `npx vite build ✓ 14.43s`；通用项目概览、`?projects=empty` 空态、`?dev=1&module=overview` 开发页头三张截图复核（`shots-split/wb-{general-overview-after-header,project-empty-light,dev-overview-after-header}.png`）：页头副标题、徽标、目标/工作目录、导航与布局入口位置一致。

**未覆盖**：真机 `tauri dev`、320–400 窄窗、另一套视觉预设/材质、DPI。

## 9.8 400/320 窄窗响应式修复与真机复验（2026-11-28 续）

范围：开发工作空间七个模块页（概览 / 开发事项 / 仓库与风险 / Agent 接续 / 构建与验收 / 任务关联 / 设置）。只改 `src/workbench/creative/development/d1.css` 的响应式与溢出规则，不移动组件、不改状态/IPC/导航/数据语义。

**改动**
- 980px 以下：`.d1-cols-12` 的 6/3/3 分栏统一跨满 12 列，避免概览三张卡被压到 57–90px、标题逐字竖排；事项详情抽屉由 `align-self: flex-start` 改为占满内容宽。
- 480px 以下：五指标卡改单列、视图切换允许换行且按钮不断字；页头标题与状态徽标改纵向排列，目标/工作目录允许换行；说明条、卡片底部操作区与表格各自换行/横向滚动，避免把整页撑宽。
- 设置页沿用的旧网格在 480px 以下重排：仓库行由五列改为「图标 + 内容」两列，分支/状态/打开目录落到内容列；成员行两列并隐藏桌面表头；配置/安全行单列；仓库卡标题与操作区分行。相关规则放在基础桌面网格之后，避免同优先级被后续声明覆盖。
- 长 Windows 路径、台账根与不可断标识符按需 `overflow-wrap: anywhere`；`.d1-table` 自身横向滚动，不产生页面级横向滚动条。

**验证**
- `npx tsc --noEmit`：0 报错。
- `npx vitest run src/workbench/creative/development/development.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx`：41/41 + 44/44 = **85/85**。
- `npx vite build`：通过（最后一次 12.51s，仅既有 chunk 体积提示）。
- 预览 400/320 浅色七页：修复后 `mainSW == mainW`（400 为 286，320 为 206），`tab-content-workspace.scrollWidth == clientWidth`，无页面级横向滚动。修复前 400 概览 507、Agent 397、构建 597、设置 377，320 概览 282、事项 258、设置 225。证据：`tmp/acceptance/dev-workspace-prototypes/narrow/d1-{module}-{400,320}-final.png`、`d1-settings-{400,320}-repo-final.png`、`d1-settings-{400,320}-dark-final.png`。
- 真机 Dev 实例（新提交 `b13bf99`，构建标识 `b13bf99 · debug`，数据目录 `tmp/debug/dev-head`）：把工作空间窗口分别缩到 400×760 与 320×760（Win32 / CDP 窗口尺寸，DPR 1.25），七页均为 `mainSW == mainW`；主内容 400 宽为 276/286，320 宽为 196/206，无页面级横向滚动条；项目「D1 真机验收」、已关联仓库与事项「真机验收事项 A」在重启后保留。证据：`native-narrow-{overview,items,git,agents,builds,links,settings}-{400,320}-fixed.png`、`native-narrow-settings-repo-320-fixed.png`、`native-narrow-items-toolbar-320-fixed.png`。
- 真机交互复核：400 宽项目名完整显示、徽标横向；320 宽指标单列、视图切换 2×2、筛选纵排、设置仓库行与操作按钮按内容列排布。320 项目名因可用标题宽约 127px 仍按原规则省略号截断（`D1 真机…`），不是竖排。

**未覆盖**：480–980 中间档逐像素走查；320/400 以外的 DPI；深色主题真机截图（预览已验）；另一套视觉预设/材质；Release 安装包与性能。

## 10. 研发链路梳理与首页流程入口（2026-12-14）

范围：按软件开发生命周期梳理开发空间的十二环节，并补齐「概览 → 研发管理子视图」这条缺失的横向入口。只改前端导航接线与概览展示，不改后端命令、数据库、IPC 契约或既有状态机。

**改动**

- 壳层 `ProjectWorkspacePanel` 新增 `openManagementView(view)`：统一走 `switchModule("projectManagement")` 事务，成功且项目未变才下发一次性视图请求；切项目清空。
- `DevPageProps` 增加可选 `onOpenManagementView`；研发管理已有的 `viewRequest` 接线，消费规则不变（只认 token 变化）。
- 概览「研发计划」卡新增「继续研发流程」入口（目标与计划 / 工作项 / 质量与验收 / 版本与发布）；「构建与验收」卡新增「构建完成后」入口（核对功能验收 / 登记版本发布）。宿主未注入回调时不渲染。
- 交付物详情新增「带入版本草稿」：点击后切到「版本与发布」并以该交付物预选新建表单；预选按 `kind + id` 去重、不持久化，关闭编辑器或切项目即清空。只在前端接线条，未改版本候选与发布契约。
- 构建详情新增只读「引用此构建的功能验收」：后端命令 `development_lifecycle_build_reviews` 按 `devProjectId + buildId` 反查 `development_feature_reviews.results_json` 的 `$[0].artifact`，每个功能只取最新一次并统计次数；列表只陈述记录时点事实（版本、判定、制品），`revisionMatches` / `criteriaMatches` 只作漂移提示。仓库不唯一时不发请求，超过 20 个功能标记 `truncated`，缺完整快照标记 `unreadable`。
- 列表项「在质量与验收中核对」把功能 ID 交给壳层 `openManagementView("quality", featureId)`；研发管理解析为 `qualityTarget` 打开该功能，只要求进质量页时清掉旧定位回到待办队列。非开发项目与其他宿主不注入回调，不出现该按钮。

**验证**

- `npx vitest run src/workbench/creative/development/BuildTraceOverview.test.tsx src/workbench/creative/development/lifecycle/LifecycleWorkspace.test.tsx`：2 个文件、46 项通过。
- `npx vitest run src/workbench/ProjectWorkspacePanel.nav.test.tsx`：92 项通过；新增用例为「概览的流程入口切到研发管理并定位对应视图」。
- `npx vitest run src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx`：2 个文件、65 项通过。
- `npm run typecheck`：退出码 2；唯一错误为 `src/components/files/RecycleWorkspaceView.tsx:254` 的 `submitJob` 未声明，属工作区其它未提交改动，本任务未触碰该文件。
- `node scripts/styles-guard.mjs --files src/workbench/creative/development/overview.css`：退出码 0。
- 代码规模报告：`ProjectWorkspacePanel.tsx`、`OverviewPanel.tsx` 为既有超限文件（本轮新增约 17 / 20 行接线）；强制门禁仍未启用。
- 第二轮（FLOW-05）：`npx vitest run src/workbench/creative/development/lifecycle/LifecycleWorkspace.test.tsx`：39 项通过；新增用例「交付物可带入版本草稿：交付与验收 → 版本与发布，新建表单已预选该项」「普通项目仍仅有三个通用业务入口，交付物不出现版本入口」。
- 第二轮回归：`npx vitest run src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx src/workbench/creative/development/lifecycle/LifecycleReleaseCandidates.test.tsx src/workbench/creative/development/BuildTraceOverview.test.tsx`：4 个文件、76 项通过；第一轮入口回归 `BuildTraceOverview + ProjectWorkspacePanel.nav` 100 项通过。
- 第二轮 `npm run typecheck`：退出码 0（第一轮记录的 `RecycleWorkspaceView.tsx:254` 已由工作区其它改动修复）。
- 第三轮（FLOW-04）：`npx vitest run src/workbench/creative/development/BuildFeatureReviews.test.tsx`：7 项通过；`npx vitest run src/workbench/creative/development/lifecycle/LifecycleWorkspace.test.tsx`：40 项通过（新增「外部定位带功能 ID 时直接打开该功能的质量详情，不带 ID 则回到验收待办」）。
- 第三轮回归：`npx vitest run src/workbench/creative/development/BuildTraceOverview.test.tsx src/workbench/ProjectManagementPanel.test.tsx src/workbench/creative/development/lifecycle/LifecycleWorkspace.test.tsx`：109 项通过；`ProjectWorkspacePanel.nav.test.tsx`：92 项通过；`npm run typecheck`：退出码 0。
- 第三轮后端：`cargo +stable-x86_64-pc-windows-msvc check --lib --test development_lifecycle` 退出码 0；`cargo +stable-x86_64-pc-windows-msvc test --test development_lifecycle build_reviews`：5 项通过。共享重型构建名额被运行中的 Dev 占用，`npm run cargo -- …` 会排队，故用 msvc 工具链直连并保持全局 `-j1`。

**提交状态**：未提交。工作区存在大量其它任务的未提交改动，且本任务与它们落在同一文件内，无法安全分离暂存。

**第四轮（2026-12-14，方案 A + D）**

用户选定「事项挂到 Issue」（A）与「能力缺口只读提示」（D），补齐两条模型级断点：

- 迁移 v166 新建 `collab_issue_item_links`（镜像 `collab_issue_feature_links` / `collab_issue_task_links`，`relation` CHECK 只允许 `tracked_by`）并加两条索引；备份登记 `EXTENDED_TABLES` 与规则 820（依赖 `workspace_projects`、`collab_issues`、`workspace_items`）。
- 关系白名单：`links/guard.rs::relation` 对 `(_, "item")` 恒为 `tracked_by`；`target()` 加 item 分支，校验项目归属、归档拒写，修订号用 `workspace_items.updated_at`。`links.rs` 的写入分发与 `links/read.rs` 的关系清单同步支持 item，`detail.rs` 的标题查询对 item 取 `workspace_items.title`。
- 新只读命令 `development_lifecycle_item_links`：事项详情直接拿到关联需求/Bug 的标题、状态与当前 revision，默认 50 条、多取一行判截断。
- 新只读命令 `development_lifecycle_capability_gaps`：只统计 `necessity='required' AND status='open'`，`total` 不受 `limit` 影响；不生成 Issue、不改能力状态。
- 前端：事项详情新增「关联需求 / Bug」区块（候选选择、关联、解除、归档禁用、截断提示）；质量页顶部新增能力缺口提示（无缺口不占位，读取失败显示「暂未读取」，点击切到能力与资源）。
- 口径：事项只作跟进容器，不参与功能验收、不进追溯图；`EntityRef.kind` 增加 `item`，`LifecycleRelation` 增加 `tracked_by`。

**第四轮验证**

- `npx tsc --noEmit`：本轮代码写完时为退出码 0；中途因并行改动（`useShelfDropDelivery.ts` 等两个未跟踪文件）变成 2；收尾复跑回到 **0**。提交快照（独立 worktree + `--incremental false`）同样为 0。
- `npx vitest run …ItemIssueLinks.test.tsx …CapabilityGapsHint.test.tsx`：9 项通过（5 + 4），收尾复跑同样 9 项通过。
- `cargo +stable-x86_64-pc-windows-msvc check --manifest-path src-tauri\Cargo.toml --lib --test development_lifecycle`：退出码 0。
- **后端全量**：`cargo test --test development_lifecycle`（独立 `CARGO_TARGET_DIR`，默认目录被运行中的 Dev 实例锁住）→ **198 通过 / 0 失败 / 2 ignored**，861s。
- **前端全量两轮**：715 项（711 通过，4 失败）与 623 项（620 通过，3 失败）失败集合不同，涉及的 5 个文件单独复跑 47 / 30 项全绿；改用 `npm run test:stable`（`--maxWorkers=2`）后 623 项**全通过**，122s。判定为默认并发下 jsdom + 浮层用例的抖动，与业务代码无关，故新增稳定跑法脚本而不改默认行为。
- **备份注册表层**：`cargo test --lib` 在本机无法启动（退出码 `0xC0000139`，lib 单测二进制的 DLL 入口缺失，历史环境问题），改为静态核对：新表在 `EXTENDED_TABLES` 与 `BACKUP_TABLES` 各 +1，`docs:check` 的 281 条与源码一致。
- `npm run docs:check`：0 个 `database_fact_mismatch`。`arch:guard` 报告模式退出码 0，`styles-guard` 通过。

**结论**：test_executed。十二环节的页面与数据在既有专项记录中保持有效；本轮补的是外围入口与两条模型级断点，未改变任何回执或审计。运行时真机未走查。

**未覆盖**：真实桌面窗口 / 预览的视觉走查；960 / 1100 / 1280 宽度与深浅色主题下新增入口行的换行；沉浸模式页签切换的动效与焦点；交付物带入版本草稿、构建引用功能验收、事项关联需求、能力缺口提示四处的运行时点击（均只有组件级与集成级证据）。FLOW-02 按方案 A（事项挂需求/Bug，只作跟进容器）与 FLOW-03 按方案 D（能力缺口只读提示）实施；「事项参与验收」「发布前强制核对验收状态」两项仍待产品确认。「能力需求作为需求来源」已由产品确认，按「显式来源关系」落地（v167 `sourced_from`，不合并状态机），验证见下一节。

**第五轮验证（能力需求作为研发需求来源）**

- 后端独立构建目录 `cargo +stable-x86_64-pc-windows-msvc test --manifest-path src-tauri\Cargo.toml --test development_lifecycle --no-run`（`CARGO_TARGET_DIR=src-tauri\target-acc`，默认 target 被运行中的 Dev 实例锁占用）退出码 0，生成测试二进制；首次依赖编译 18m11s。
- 测试二进制定向结果：`capability_links` 4 项、`item_link` 4 项、`capability_gaps` 2 项、`relations::` 18 项（另 2 项历史 ignored）全部通过，0 失败。覆盖能力需求来源关系只写 `sourced_from`、双向反查与解除、不改任一状态、跨项目/错误关系/过期 revision 拒绝、转需求单事务原子创建与幂等重放、拒绝 Bug 与 `resolved/waived` 能力需求、预览后能力需求版本变化返回冲突且不落库。
- 前端定向：`CapabilityIssueLinks.test.tsx` 6 项、`LifecycleIssueDialog.test.tsx` 36 项、`FailureBugs.test.tsx` 9 项、`ProjectManagementPanel.test.tsx` 62 项、`CapabilityGapsHint.test.tsx` 4 项全部通过；`styles-guard` 对本次 5 个样式相关文件通过；`npm run typecheck` 仅剩仓库既有 4 个无关错误，本轮文件无类型错误。
- `npm run docs:check`：文档事实字段已对齐（工作区迁移 v167 / 165 条 / 备份规则 282 条）；提交前仅剩 `备份规则 HEAD/工作区数量/名称` 两项预期差异，来源于本轮备份规则尚未进入 HEAD，提交后复检。
- **未覆盖**：能力需求详情「来源需求」区块的真实桌面窗口/浏览器视觉走查（960/1100/1280 宽度与深浅主题）、旧库 v166 → v167 升级回放、备份归档往返的运行时用例；当前证据为组件级、集成级与静态核对。

## 11. 2026-12-20 深走查（剩余项覆盖、v168 展示修复与迁移/备份运行时验证）

范围：接续 2026-12-19「验收」未覆盖项，在隔离数据目录（`tmp/acceptance/dev-deep-20261220/data-deep`，复制自 `data-flow6`）与临时 Git 仓库 `tmp/acceptance/dev-flow-20261219/demo-repo` 上真实 WebView2 走查：事项人工验收、版本与发布（纳入已验收事项与未验收事项两个版本）、发布前提示不阻断、归档事项排除、Git 脏工作区、Git 仓库目录缺失与恢复、`tmp/integration` 构建台账追溯、关系图/路线图、导入清单、功能拆分任务→任务详情→研发任务执行交接、设计画布新建/编辑保存、项目归档只读、1024×768 窄屏；另做 v167→v168 迁移回放与备份/恢复往返运行时验证。

**发现与修复**

- 版本候选详情直接显示英文状态与原始 ISO 时间（如 `todo · 文档 · 更新 2026-12-19T15:57:29.571584500+00:00`）：`lifecycleStatus.ts` 新增 `ITEM_STATUS_LABELS`（待办/进行中/受阻/已完成/归档）与 `formatItemReleaseDetail`，`LifecycleReleaseForms.tsx` 候选列表使用本地化文本（已选清单仍保留原始 detail 供快照写入）。
- 版本快照与追溯信息展示：事项快照标题此前显示 `undefined · 事项标题`；追溯记录 `item_review` 缺类型标签（显示「来源记录」），标题和明细中的事项修订/验收时间保留原始 ISO。`LifecycleReleasesView.tsx` 的 `KINDS` 补 `item: "事项快照"`、`item_review: "事项人工验收"`，未知类型回退「来源快照」；新增 `formatIsoTimestampsInText`、`formatSnapshotRecordTitle`，对 `item_review` 与 `review` 的标题和明细中的 ISO 时间做本地化，明细结论行保持原样；发布页抬头与空态说明补上「开发事项」，避免只列功能/Bug/构建/交付物。
- 事项快照「打开原记录」此前落入「暂不支持打开这类来源对象」通用弹窗：`LifecycleSnapshotSource.tsx` 新增 `SnapshotItem` 只读弹窗，用 `workspace_item_list` 读取并展示事项当前状态/阶段/最近更新时间；事项已删除或不在当前项目时说明版本快照仍保留，读取失败可重试。
- 概览仓库状态在仓库目录不存在/失效时的表现：此前卡片显示「未读取」分支与改动，但 HEAD 回退到此前缓存的 `devProbe` 旧值，且卡片内没有原因提示。`OverviewPanel.tsx` 新增 `repoMissing` 警示条「仓库目录不存在或已失效，Git 状态暂未读取。请检查开发项目的仓库路径后重试。」+ 重试按钮；HEAD 在已有风险探测结果但不可用时显示「未读取」，不再回退过期 `devProbe`。`projectSwitchIsolation.test.tsx` 新增对应用例（路径失效提示、不展示过期 HEAD、恢复后重读分支）。
- 驱动走查另确认（无需再改）：发布对话框展示事项验收提示（已验收通过 / 未登记验收）且确认按钮可点，发布后状态为「已登记发布」；两个事项版本均可登记发布；归档事项从版本候选与质量验收队列排除；仓库与风险页显示 `README.md` 改动；`tmp/integration` 台账解析出构建 `b-demo-r1`、快照 `snap-1`、任务 `task-demo`、检查记录 1/1 通过；关系图/路线图、导入清单（预览 2 项并创建）、设计画布新建并保存、项目归档只读、1024 窄屏无裁切均通过。

**验证记录**

- 深走查驱动 `tmp/acceptance/dev-deep-20261220/deep.mjs`：17 项步骤全部通过，`result.screenshots` 46 张，`result.errors` 0 个。关键断言：候选/快照/来源弹窗均无英文状态或原始 ISO 时间；`releaseSnapshot` 显示「事项快照 · 接口联调验收事项」「进行中 · 联调 · 更新 2026年12月19日 23:57」「事项人工验收：事项验收 · 更新 2026年12月19日 23:57」「接口联调完成：通过」；「打开原记录」弹出「开发事项当前详情」并显示当前状态「进行中」、阶段「联调」；`publishHintPass` 含「已验收通过」、`publishHintUnreviewed` 含「未登记验收」且两次发布确认按钮均可用；`archivedReadonly` 中 `canPublish=0`、`canCreate=0`、事项面板只读且无「登记人工验收」；`gitFailure` 卡片内出现目录失效提示，字段均为「未读取」；`taskExecution` 打开「研发任务执行交接」显示任务状态「待办」、`尚无执行交接` 与「暂无可接手的 Agent」空态；1024×768 关键页 `docOverflow=0`、导航/页签无裁切、Agent 标签单行。
- 迁移/备份运行验证 `tmp/acceptance/dev-deep-20261220/migrate-backup.mjs`（隔离数据目录，使用现有 debug exe 启动真实应用）：把 `data-flow6` 的库降为 v167（删除 `development_item_reviews` 并 `PRAGMA user_version=167`，旧项目 1 / 事项 5 保留）后启动，应用自动迁移到 v168（`user_version=168`、表存在、旧数据完整）；通过 `development_lifecycle_accept_item` 写入 1 条事项验收（`pass`，快照 `migrate-168`），`backup_now {full:true}` 生成全量备份，`inspect_backup` 显示 `kind=full`、`partial=false`、`counts.development_item_reviews=1`；在空数据目录实例执行 `import_data` 恢复完成（`state=completed`、`warnings=[]`），回读项目 1、事项 5、事项验收历史 1 条（`pass / migrate-168 / 迁移后登记验收`）；两个数据目录最终 `user_version=168`、表存在。
- 前端回归：`npx vitest run src/workbench/creative/development src/workbench/ProjectManagementPanel.test.tsx src/workbench/ProjectManagementFeaturePlanning.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx --maxWorkers=2` → **47 文件 / 699 项全部通过**（新增 `lifecycleStatus.test.ts` 4 项；`projectSwitchIsolation.test.tsx` 增至 18 项）；`npx tsc --noEmit` 退出码 0。
- `node scripts/docs-check.mjs`：退出码 0（report mode）；仅剩 2 条预期的备份规则 HEAD/工作区数量/名称差异（v168/规则 822 尚未进入 HEAD）。
- **Rust 集成测试未执行（ENVIRONMENT BLOCKED）**：`src-tauri/tests/development_lifecycle/item_quality.rs` 4 项与 `cargo test --test development_lifecycle item_quality` 未执行；本机物理内存使用率 89% 高于 85% 构建准入线，且 `target/debug/task-dock.exe` 被运行中的 Dev 实例（22:19 启动）占用，重建 bin 会被拒绝访问。本轮已通过真实应用 IPC/界面走通对应后端命令（事项验收读写、v168 迁移、备份/恢复），但没有 Rust 测试执行结果，不能记为已执行。

**未覆盖**：`item_quality.rs` Rust 集成测试 4 项（环境阻塞，待内存与 exe 占用解除后补跑）；存在可接手 Agent 时的执行交接指派/提交（当前夹具显示「暂无可接手的 Agent」空态）；版本撤回与复盘回流按钮的点击（本轮未触发，已有单测覆盖）；400/320 窄屏与深色主题本轮未复走（1024×768 已复走，12-19 已有 400/320 浅色七页证据）；`dws_git_risk_probe` IPC 拒绝分支仅有组件单测，真机以外无法在文件系统层复现。

**证据位置**：`tmp/acceptance/dev-deep-20261220/`（`deep.mjs`、`migrate-backup.mjs`、`out/result.json`、`out/migrate-result.json`、46 张截图、`data-deep/`、`data-v167/`、`data-restore/`；均为临时验收证据，未入库）。

## 12. 2026-12-24 开发概览加载性能与加载态修复

范围：真实 Dev 大仓库项目 `taskdock`（`D:\Develop\task_dock`，未关联开发仓库）上的概览加载慢、加载影响操作与同页加载状态问题。隔离数据 `tmp/acceptance/loading-audit-20261224/data`。

**根因与修复**

- 加载慢：`OverviewPanel` 挂载无条件调用 `dws_git_risk_probe`，后端在未关联开发项目时回退到工作目录根，对 `D:\Develop\task_dock` 执行 `git status --porcelain -z -uall`（实测 3.04s、11.2MB，超过 Rust 单步 2s 超时并截断）；重复进概览、并发切换会叠加。现仅当关联开发项目且 `devStatus === "ready"` 才触发 Git 风险探测；未关联项目不再执行 Git。
- 风险探测口径：`devwork/git.rs` 新增 `probe_detailed_fast` / `probe_detailed_exact_fast`，以 `--untracked-files=normal` 将未跟踪目录折叠为一个目录条目（实测同仓库 `git status --porcelain -z --untracked-files=normal` 约 213ms、约 11KB）；`development_workspace/risk.rs` 的 `path_overlaps` 先去掉路径尾斜杠，保证目录条目与台账文件路径仍能前缀匹配。
- 状态矛盾与闪烁：`OverviewPanel` 的下一步不再在无关联仓库时显示「正在读取仓库状态」，而是直接提示「关联开发仓库」；计划、台账、Agent 接续、仓库状态首帧统一保持加载态，避免先闪「未读取/未完整读取/暂无接续记录/未找到台账」；仓库「改动」在加载中显示「读取中…」。加载期间导航、新建事项、查看全部事项与最近事项表体占位保持可点击。

**验证记录**

- 真实 WebView2（隔离桌面，`tmp/acceptance/loading-audit-20261224/run-fixed2.log`）：未关联仓库项目加载时 `initialNextSteps` 首帧即「01 关联开发仓库」，无「正在读取仓库状态」；加载稳定后 `settledNextSteps` 为「关联开发仓库 / 构建台账不可用 / 推进未收口事项」；切走再回概览 134ms 稳定；加载期间点击侧栏「研发管理」约 167ms 完成切换；本次 IPC 无耗时超过 100ms 的调用。截图：`out/loading-real.png`、`out/loaded-real.png`。
- 前端回归：`npx vitest run src/workbench/creative/development/BuildTraceOverview.test.tsx src/workbench/ProjectWorkspacePanel.nav.test.tsx` → 2 文件 / 103 项全部通过（新增「未关联开发仓库时不探测 Git」「首帧显示加载态不闪空态」）；`npm run typecheck` 通过。
- `projectSwitchIsolation.test.tsx` 的 Overview 用例全部通过；同文件 ItemsPanel「完整阶段和分拆标签都正确筛选」1 项失败（`d1-ranking-row` 未找到，属于同工作树其他开发事项并行改动，未修改该模块）。
- **Rust 单元测试未执行（ENVIRONMENT BLOCKED）**：`cargo test --lib devwork::git::tests` 因同工作树其他模块既有测试编译错误失败（`src/navigation/target_resolver/tests/part_3.rs` 找不到 `NavigationResult`/`save_window_shortcut_for_window`，`src/desktop_layer/commands.rs` 的 `enable_only.contains` 类型不匹配），与本任务改动无关；新增的 `probe_detailed_fast_collapses_untracked_directory` 与 `path_overlaps_handles_collapsed_untracked_directories` 尚未取得执行结果。
- **调试可执行文件未更新（ENVIRONMENT BLOCKED）**：`cargo build --bin task-dock` 已成功编译 `task-dock` 库（144 条既有警告，无错误），但覆盖 `target/debug/task-dock.exe` 时因其他会话运行的 Dev 实例占用返回 `os error 5`；因此本轮真机证据使用旧调试二进制加载当前前端，验证了未关联仓库不再触发 Git 探测与首帧状态；关联仓库的快速风险探测后端改动仅完成编译级验证，待可执行文件解除占用后复测。
- `npm run docs:check`：本轮文档链接有效；仍有既有 `src-tauri/src/db/migrations.rs` 迁移装配解析错误与其他文档警告，未由本轮引入。

**未覆盖**：关联开发项目（含大仓库）下真实 Dev 的快速风险探测耗时/目录条目重叠判定、Rust 新增 2 项单测执行、深浅色/多视口视觉复核（本轮无样式改动，沿用上一轮证据）。

**证据位置**：`tmp/acceptance/loading-audit-20261224/`（`probe-timing.mjs`、`run-fixed.log`、`run-fixed2.log`、`out/probe.json`、`out/loading-real.png`、`out/loaded-real.png`、隔离 `data/`；均为临时证据，未入库）。


