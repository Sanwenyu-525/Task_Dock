# 开发工作空间（D1）第二轮验收基线

> 文档状态：Current（第二轮执行记录已回填，2026-11-26 归档只读与 Rust 复核追加） 文档类型：Acceptance / Current Findings 责任模块：Development Workspace（D1）+ Workbench Integration 最后更新：2026-11-26 最后源码核对：2026-11-26 核对基准：`main@0ca22ca`（D1 修复提交 `8b72a21` + 归档只读提交 `0ca22ca`）

## 1. 验收结论

**当前结论：CONDITIONAL PASS（P0/P1、双模式 7×2、归档只读、最小窗口、最大化/还原、工作篮、模块溢出扫描和自动化验证均已通过；仅 100% / 150% 系统 DPI 未覆盖）。**

已确认：

- 七个 D1 模块已在 Profile 中定义，并在真实 Tauri 窗口中按 Global / Immersive 两种呈现逐一进入。
- P0 构建状态冲突、P0 验收读取静默失败、P1 截断透明度、Git 风险语义与持久化反馈、D1 写作文案残留、概览 loading 零值、设置页 DOM/CSS 顺序均已修复并有执行证据。
- 14 张正式截图已生成；额外响应式、Dark、归档、无项目与错误注入证据同目录可追溯。

## 2. 当前源码发现的缺陷

### P0-1：`success` 构建状态别名没有退出码冲突保护（已修复，test_executed + runtime_verified）

文件：`src/workbench/creative/development/BuildTracePanel.tsx`

当前冲突判断只覆盖 `succeeded + 非零退出码` 和 `failed + 零退出码`，但成功分支同时接受 `succeeded` 与 `success`。因此 `success + exitCode=2` 可能进入绿色成功分支。

修复标准： - `succeeded` / `success` 统一参与成功冲突检查。 - `failed` / `failure` 统一参与失败冲突检查。 - 明确成功且退出码为 0 才能显示绿色。 - 成功缺少退出码显示证据不足。 - 未知状态不得仅凭 exitCode=0 判定成功。

### P0-2：人工验收记录读取错误被静默忽略（已修复，test_executed + 故障注入 runtime_verified）

文件：`src-tauri/src/commands/development_workspace.rs`

当前读取人工验收记录存在 `if let Ok(records)` 静默忽略错误的路径。

修复标准： - 构建台账和构建记录仍可部分展示。 - 人工验收记录读取失败必须返回独立错误字段/状态。 - 前端显示错误原因和重试入口。 - 不能把读取失败伪装成「暂无人工验收记录」。

### P1-1：验收记录有界查询没有完整性提示（已修复，test_executed）

当前后端有 `TRACE_TASK_CAP = 20`，验收记录最终限制 100 条；DwsBuildTrace 类型没有足够的验收记录截断/覆盖元数据。

修复标准： - 返回覆盖任务数和可识别总任务数。 - 返回验收记录截断标志。 - 任务选择顺序稳定。 - 前端明确显示「仅展示部分记录」。 - 补充超过 20 个任务、超过 100 条记录的测试。

### P1-2：Git 风险等级文案语义错误（已修复，test_executed + runtime_verified）

文件：`src/workbench/creative/development/GitRiskPanel.tsx`

当前 `warn` 显示「高」，`info` 显示「中」。后端只有 `info` / `warn`，没有中/高风险分值契约。

修复标准：显示「警告」和「提示」，或先建立经确认的明确等级映射；不得把 info 直接称为中风险。

### P1-3：Git 探测持久化结果没有被 UI 消费（已修复，test_executed；失败态未在真实设备强制注入）

文件：`GitRiskPanel.tsx`、`types.ts`

`DwsGitRisk` 包含 `persisted`，但当前面板未完整消费。

修复标准： - 正常项目快照持久化失败时提示。 - 归档项目不落库属于预期行为，不误报。 - 本次探测成功与快照持久化成功分开表达。 - 旧历史不能冒充本次探测结果。

### P1-4：开发工作空间残留写作业务文案（已修复，test_executed + runtime_verified）

文件：`src/workbench/ProjectWorkspacePanel.tsx`

已确认任务关联说明用 `ai_comic ? "漫剧制作" : "写作"`，development 会落入「写作」；项目设置说明也有「写作流程」残留。

修复标准： - 建立统一 WorkspaceKind → 文案映射。 - 覆盖 development / game / ai_comic / novel / general。 - development 不出现「写作流程」「章节」等小说专属表达。

### P1-5：开发概览加载态可能显示为真实零值（已修复，test_executed）

文件：`src/workbench/ProjectWorkspacePanel.tsx`

开发概览统计直接从 `ctx.items` 计算。需确认 loading 阶段是否把空数组显示为真实 0。

修复标准：loading、loaded-empty、loaded-data、error 四态明确区分；读取失败不得显示为没有事项。

### P1-6：设置页视觉顺序与 DOM 顺序不一致（已修复，test_executed + runtime_verified）

文件：`ProjectWorkspacePanel.tsx`、`ProjectWorkspacePanel.css`

重新核对 JSX 顺序与 CSS `order`。确保视觉、DOM 和键盘焦点顺序一致。建议顺序：项目信息 → 能力说明 → 项目资源 → 项目管理。

### P2-1：归档项目前端写入口未只读（已修复，test_executed + runtime_verified）

文件：`src/workbench/ProjectWorkspacePanel.tsx`、`ProjectWorkspacePanel.nav.test.tsx`

后端已拒绝归档项目写入，但事项新增/状态切换/删除、任务关联新增/解除、项目信息编辑仍可点击，用户只有点击后才收到错误。归档是“可读但禁止写入”，UI 应提前表达。

修复标准： - 归档项目的写控件统一 `disabled`，并提供明确 `data-tip`。 - 打开归档项目时自动退出项目信息编辑表单。 - 回调层保留守卫，防止非点击路径或状态竞态绕过。 - 保留归档/恢复生命周期入口，避免误禁用恢复操作。 - 归档提示明确说明事项、任务关联、项目信息只读。

## 3. Global / Immersive 双模式验收矩阵

  -------------------------------------------------------------------------------------------------------
  模块              Global 横向导航   Immersive 纵向导航   本轮关键结果
  ----------------- ----------------- -------------------- ----------------------------------------------
  概览              通过              通过                 四格统计加载/错误占位、真实空态、卡片与快捷入口

  开发事项          通过              通过                 开发文案、空态、快速添加与阶段分组

  仓库与风险        通过              通过               Git 只读事实、`警告`/`提示`、5 条本机快照、失效目录降级用例

  Agent 接续        通过              通过                 真实任务芯片、Agent 0 / 验收记录 1、旧请求失效测试

  构建与验收        通过              通过                 构建记录、台账任务、快照、覆盖 1/1、读取失败注入与重试

  任务关联          通过              通过                 开发事项 banner、已关联 1、可关联 0、弱引用说明

  设置              通过              通过                 信息 → 能力 → 资源 → 管理；DOM/CSS/焦点顺序一致
  -------------------------------------------------------------------------------------------------------

> 截图：`tmp/acceptance/development-workspace-round2/evidence/screenshots/01-*` 至 `07-*`，两个呈现各 7 张，共 14 张；视口固定 1280×820，DPR 1。另附 `03b` 风险语义、`05b` 验收覆盖、`05c` 故障注入、`07b` 设置下半区、`08` 960×640、`09` Dark、`10` 归档（修复前）、`11` 无项目、`12` 归档事项只读、`13` 归档任务关联只读、`14` 归档设置只读、`15`–`16` 最小窗口 Global/Immersive、`17`–`18` 最大化 Immersive/Global、`19`–`20` 工作篮 Global/Immersive、`21` 最小窗口无项目证据。

### 3.1 模式切换不变量

-   切换模式不改变 projectId。
-   不改变 activeModule。
-   不改变 moduleOrder / hiddenModules。
-   不重建或复制 D1 业务状态。
-   导航点击仍经过 `switchModule` / `switchGroup`。
-   正文 flush 守卫保持不变。
-   临时访问全局功能不清除 immersive 偏好。
-   返回 workspace 后按偏好恢复沉浸模式。
-   显式退出才持久化 global。
-   全局召回菜单复用现有 navigationRegistry / navigation_layout。
-   不留空白 Grid 列，右栏和工作篮正常。

## 4. 自动化测试清单

D1 前端： - `src/workbench/creative/development/development.test.tsx` - 构建状态别名、Git level、persisted、Agent 任务切换、台账来源/截断、归档只读、验收错误/重试。

D1 Rust： - `src-tauri/src/commands/development_workspace.rs` 内真实测试模块。 - 项目类型/归档写入门禁、跨项目隔离、Git 不可用/非仓库/目录失效、多仓库台账、资源预算、验收读取失败、20 任务/100 记录截断、弱引用行为。

公共工作空间与沉浸模式： - `src/workbench/ProjectWorkspacePanel.nav.test.tsx` - `src/workbench/WorkbenchShell.test.tsx` - `src/lib/workbenchLayout.test.ts` - `src/components/ui/SectionNavigation.test.tsx` - `src/workspace/workspaceProfiles.test.ts`

测试执行命令与结果（2026-11-26）：

```powershell
npx vitest run src/workbench/ProjectWorkspacePanel.nav.test.tsx `
  src/workbench/creative/development/development.test.tsx src/workbench/WorkbenchShell.test.tsx `
  src/lib/workbenchLayout.test.ts src/components/ui/SectionNavigation.test.tsx `
  src/workspace/workspaceProfiles.test.ts
# 6 files / 170 tests passed, exit 0（新增归档只读 3 项）
# log: tmp/acceptance/development-workspace-round2/evidence/frontend-tests-after-archive-readonly.log

npm run typecheck
# tsc --noEmit, exit 0
# log: tmp/acceptance/development-workspace-round2/evidence/typecheck-after-archive-readonly.log

npm run cargo -- test --lib development_workspace
# 16 passed / 0 failed / 0 ignored, exit 0
# log: tmp/acceptance/development-workspace-round2/evidence/rust-development-tests-after-fix.log

npm run cargo -- check --lib
# Finished dev profile, exit 0
# log: tmp/acceptance/development-workspace-round2/evidence/rust-check-after-fix.log
npm run cargo -- check --bins --tests
# Finished dev profile, exit 0（覆盖应用 bin 与 tests，不包含 examples）
# log: tmp/acceptance/development-workspace-round2/evidence/rust-check-bins-tests.log
npm run cargo -- check --all-targets
# exit 101：仅 examples/windows_hello_poc.rs 的既存 windows/windows_future API 不兼容
# 该示例不属于 D1 或应用运行目标；本轮未扩大范围修改
# log: tmp/acceptance/development-workspace-round2/evidence/rust-check-all-targets.log

npm run arch:guard   # exit 0，报告模式；仓库级有效违规 10 条均非本轮 D1 引入
npm run arch:boundary # features 文件 0 / 违规 0，exit 0
npm run arch:dupes   # 2 组历史平行目录待人工比对，exit 0
```

D1 前端本轮新增覆盖：构建成功/失败别名 × 退出码矩阵、初始加载文案、验收读取失败原因/重试/不显示「暂无」、验收截断与覆盖比例、Git `info` 必须显示「提示」且不得显示「中」、`persisted=false` 提示、开发概览 loading/error 占位、开发事项/任务关联/设置文案与 DOM 顺序。

## 5. 真实桌面验收

必须使用真实 Tauri 窗口；浏览器 mock、Storybook 或效果图不能替代。

覆盖与结果：

- Global / Immersive 两种模式、7 个 D1 模块：已完成，14 张正式截图。
- 1280×820：已完成（CDP 固定视口，真实 Tauri 页面）。
- 960×640：已完成（Global / Immersive 各一张）。
- 实际最小窗口：已完成。`WM_GETMINMAXINFO` 声明最小轨道 1200×750（DPI 120）；真实窗口调整到该尺寸后，Global / Immersive 均无页面级横向溢出，`docScrollWidth == innerWidth == 1200`。截图 `15-min-window-global.png`、`16-min-window-immersive.png`，几何 `window-matrix.json`。
- 100% / 125% / 150% DPI：当前设备为 125%（`GetDpiForWindow=120`）；100% / 150% 系统 DPI 仍 NOT VERIFIED。
- Light / Dark：已完成（Immersive + Global 概览）。
- 右侧上下文栏：已覆盖模块截图；工作篮已单独完成：最小窗口下 Global / Immersive 打开均显示“工作篮还是空的”、筛选和发送目标，未出现挤压或横向溢出。截图 `19-workbasket-global.png`、`20-workbasket-immersive.png`，记录 `workbasket-check.json`。
- 最大化/还原：已完成。原生 `ShowWindow(SW_MAXIMIZE)` 后窗口 2062×1118、客户区 2048×1104（DPI 120），Global / Immersive 均无横向溢出且顶栏模式/搜索无重叠；`SW_RESTORE` 精确回到 1200×750。截图 `17-maximized-immersive.png`、`18-maximized-global.png`。
- 最小窗口七模块扫描：Global / Immersive 七模块逐页检查，页面与正文均无横向溢出，记录 `min-module-sweep.json`。
- 项目切换：wp-a / wp-e（归档）/ wp-f（空）/ 无项目；已验证归档读取与无项目空态。无项目时无沉浸模式切换入口，仅保留 Global 工作空间外壳，截图 `21-no-project-min-global.png`，记录 `no-project-check.json`。
- 从沉浸模式召回全局功能再返回：由 WorkbenchShell 测试覆盖；真实窗口仅验证模式切换与全局导航显隐。
- 纵向导航键盘：真实窗口 ArrowDown 只移焦、Enter/Space 激活、Home/End 只移焦；日志 `runtime-invariants.json`。
- 顶栏模式开关遮挡回归：960 / 1100 / 1200 / 1280 / 1400 / 1440 六档几何均无重叠，日志 `topbar-geometry.json`。

**归档项目只读（P2，已修复，runtime_verified）**：2026-11-26 在隔离 QA 实例中切到 `wp-e` 归档项目，临时加入 1 个归档事项和 1 个未关联任务后验证：事项标题/阶段输入、添加按钮、状态切换、删除、已关联任务「解除关联」、可关联任务「关联」、项目信息「编辑」全部 `disabled`；「恢复为进行中」保持可用。截图 `12-archived-items-global.png`、`13-archived-links-global.png`、`14-archived-settings-global.png`，断言记录 `archived-readonly-runtime.json`。临时夹具行已在验证后删除，数据库恢复原状。

### 5.1 截图交付

至少生成 14 张真实页面截图：7 个模块 × Global，以及 7 个模块 × Immersive。

命名示例： - `01-overview-global.png` - `01-overview-immersive.png` - `02-items-global.png` - `02-items-immersive.png`

截图来自真实运行页面和真实数据/真实空状态，不得伪造 Git、Agent、构建或验收结果。无法启动真实桌面时标记 `NOT VERIFIED`。

## 6. 当前文档状态漂移

`docs/immersive-workspace/08-分阶段实施计划.md` 将 Profile 专属快速创建、右侧上下文和最近访问等列为 P1；当前 `WorkbenchShell.tsx` 已存在相关源码，`ProjectWorkspacePanel.tsx` 已存在沉浸态 `WorkbenchPageDetail`。

这只证明源码实现存在，不证明测试已执行或桌面运行已验证。D1 修复 Agent 不得擅自把整个 P1 标记完成。

## 7. 本轮验证记录

2026-11-25 至 2026-11-26 实际记录：

| 验证项 | 结果 | 证据 |
|---|---|---|
| D1 定向 Vitest + 工作空间回归 | 6 文件 / 170 项通过，exit 0 | `evidence/frontend-tests-after-archive-readonly.log` |
| TypeScript | `tsc --noEmit` 通过，exit 0 | `evidence/typecheck-after-archive-readonly.log` |
| Rust D1 测试 | 16 项通过，exit 0 | `evidence/rust-development-tests-after-fix.log` |
| Rust 全 lib / bins / tests 编译检查 | `cargo check --lib`、`--bins --tests` 均 exit 0 | `evidence/rust-check-after-fix.log`、`rust-check-bins-tests.log` |
| 架构守卫 | guard / boundary / dupes 均 exit 0（报告模式；既有仓库违规另列） | `evidence/arch-*.log` |
| 真实 Tauri 窗口 | 7 模块 × 2 呈现通过 | `evidence/screenshots/01-*` … `07-*` |
| 14 张正式截图 | 已完成 | `screenshots/`，1280×820 |
| 归档项目 UI 只读 | 事项/关联/设置写入口全部 disabled，恢复入口可用 | `screenshots/12-*` … `14-*`，`evidence/archived-readonly-runtime.json` |
| 模式不变量 / 纵向键盘 | 8 项断言全部通过 | `evidence/runtime-invariants.json` |
| 顶栏几何 | 6 档宽度无重叠 | `evidence/topbar-geometry.json` |
| 故障注入：验收读取失败 | 错误原因、0/1 覆盖、重试可见；恢复后 1/1 | `screenshots/05c-*`，临时数据库已还原 |
| 最小窗口 Global / Immersive | 1200×750 声明最小轨道下通过；无横向溢出 | `screenshots/15-*`、`16-*`，`evidence/window-matrix.json` |
| 最小窗口七模块扫描 | Global / Immersive 各 7 模块，页面零横向溢出 | `evidence/min-module-sweep.json` |
| 最大化 / 还原 | 原生窗口 2062×1118 / 客户区 2048×1104；还原 1200×750 | `screenshots/17-*`、`18-*`，`evidence/window-matrix.json` |
| 工作篮 | Global / Immersive 空态与发送区正常，无挤压 | `screenshots/19-*`、`20-*`，`evidence/workbasket-check.json` |
| 无项目空态 | 最小窗口 Global 空态正常，无模式切换入口 | `screenshots/21-*`，`evidence/no-project-check.json` |
| 100% / 150% 系统 DPI | NOT VERIFIED | 当前环境 DPI 120（125%），未伪造结果 |

Rust 复核说明：此前阻塞的 `src-tauri/src/shelf/url_download.rs` 已由并行任务修复为 `let mut response`；本轮在该文件保持未跟踪状态下重新执行 `cargo check --lib` 与 `cargo check --bins --tests`，均 exit 0，D1 定向测试 16 项通过。`cargo check --all-targets` 仍失败，但错误只落在既存 `examples/windows_hello_poc.rs` 的 `windows::Foundation::IAsyncOperation` / `HRESULT` / `windows_future::Async` API 不兼容，与本轮或应用运行目标无关，未修改。由于共享实例占用 `target/debug/task-dock.exe`，本轮未执行会重新链接该文件的 `cargo build`，以编译检查与真实运行实例作为证据。

## 8. PASS 条件

只有同时满足以下条件才可 PASS： 1. P0 构建状态错误修复。 2. 人工验收记录读取失败不再静默。 3. 有界查询明确提供截断信息。 4. Git 风险等级和持久化反馈准确。 5. 开发项目不再出现小说专属文案。 6. 加载、空态和错误态可区分。 7. Global / Immersive 七模块均通过。 8. 项目切换、模块切换、正文 flush 和布局保存无回归。 9. TypeScript、定向 Vitest、Rust 定向测试和架构守卫按实际执行通过。 10. 真实桌面验收完成，或明确标记未覆盖并按项目验收规则降级结论。 11. 文档同步，截图和执行日志可追溯。

缺少真实桌面证据时最多 CONDITIONAL PASS；缺少自动化测试执行证据时不得 PASS。

### 8.1 本轮判定

- 条件 1–9、11 已满足并有证据。
- 条件 10 的真实桌面验收已完成最小窗口、最大化/还原、工作篮、无项目空态和七模块最小窗口溢出扫描；仅 100% / 150% 系统 DPI 因当前设备限制未覆盖，按“明确标记未覆盖并降级”的规则不判 PASS。
- 归档项目 UI 只读 P2 缺口已修复并在真实窗口验证，不再是降级原因。
- `cargo check --all-targets` 的示例编译失败与本轮无关，登记为仓库级既存问题，不阻塞应用 lib/bins/tests 编译与 D1 结论。
- **最终判定：CONDITIONAL PASS（唯一未覆盖项：100% / 150% 系统 DPI）。**
