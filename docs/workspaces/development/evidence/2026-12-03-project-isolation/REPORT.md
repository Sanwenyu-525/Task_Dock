# D1 项目切换隔离与九模块架构定点修复验收报告

| 字段 | 值 |
|---|---|
| 日期 | 2026-12-03 |
| 仓库 / 分支 | `D:\Develop\task_dock` / `main` |
| 起始 HEAD | `0e83188`（相对 `origin/main` ahead 83） |
| 范围 | 开发工作空间 D1：Overview / Items 项目切换隔离、专项测试、九模块文档升级、原生窗口验收 |
| 结论 | **定点修复与定向验收 PASS；仓库级门禁 CONDITIONAL**。P1/P2 隔离由专项测试与真实 Tauri 窗口验证；全仓 `typecheck` 与 Rust 定向测试被其他并行任务阻断，D1 本轮未引入这些错误。 |

本报告只记录 2026-12-03 本轮实际执行结果。2026-12-02 的 P2-A 报告、日志和截图保持原样，不作为本轮证据重复引用。

## 1. 开发前调查与工作区边界

已检查分支、HEAD、未提交/未跟踪文件以及任务指定源码。工作树含大量其他任务/Agent 的未提交与未跟踪改动，因此：

- 未执行 `git reset`、`git checkout`、`git restore`；
- 未使用 `git add .` / `git add -A` / `git commit -a`；
- 未整文件覆盖他人改动；
- 未修改 `src/collab/visual_resources/style_tokens.rs`、`src/notes/store.rs`、`src/quick_capture/store.rs` 等被其他任务阻断的文件来制造通过结果；
- 仅在本轮归属文件上增量修改，并新增本轮测试与证据目录。

## 2. 实际根因

### 2.1 OverviewPanel

`ProjectWorkspacePanel` 在项目切换时复用了同一个 `OverviewPanel` 组件实例，只更新 props。`OverviewPanel` 内部持有：

- `risk` / `trace` / `handoff` / `plan` 及各自的 `loading` / `error`；
- `seqRef` 请求代次；
- `mountedRef` 挂载状态。

项目 ID 改变不会自动销毁这些 `useState` / `useRef`，因此：

1. 旧项目风险、Git、构建和交接数据在新项目首帧仍可能可见；
2. 旧项目异步请求可在新项目首帧之后回填；
3. `firstTaskId` 为空时，handoff effect 直接 `return`，旧交接包、loading 和 error 都不会清除；
4. 失败状态可能被旧数据或空数据掩盖。

### 2.2 ItemsPanel

`ItemsPanel` 的以下状态全部是组件本地状态：

`selectedId`、`query`、`stageFilter`、`statusFilter`、`sort`、`drawerClosed`、`composer`、`editing`、`editTitle`、`editStage`、`editStatus`。

项目切换只更新 props 时，这些状态不会重置，可能出现：

- 旧项目选中事项 ID 在新项目形成空白详情；
- 旧项目搜索词/筛选条件残留；
- 旧项目创建或编辑草稿进入新项目；
- 错误地把旧项目选择带入新项目保存流程。

### 2.3 文档

D1 导航实际已有九个入口，旧文档仍用七个 D1 专业模块描述完整架构，未区分：

- 公共模块：项目管理、可视化；
- D1 专业模块：概览、开发事项、仓库与风险、Agent 接续、构建与验收、任务关联、设置；
- 壳层公共入口：`BUILTIN_MODULES` 直接装配项目管理/可视化，`DEV_CREATIVE_MODULES` 只注册 `git`、`agents`、`builds`。

## 3. 实际修改文件

### 3.1 代码

| 文件 | 本轮实际改动 |
|---|---|
| `src/workbench/ProjectWorkspacePanel.tsx` | 为 D1 `OverviewPanel` / `ItemsPanel` 增加项目 ID React `key`，并添加切换语义注释；未改导航壳层、事项模型或项目管理系统 |
| `src/workbench/creative/development/OverviewPanel.tsx` | 无关联任务时清空 `handoff / loadingHandoff / errorHandoff`；有关联任务时先清空旧 handoff 再加载新任务 |
| `src/workbench/creative/development/projectSwitchIsolation.test.tsx` | 新增 7 个项目切换隔离专项测试 |

`ItemsPanel.tsx` 本身未改代码：隔离通过父壳层 `key` 重建实例实现，避免改变事项模型、revision、父子关系和保存服务。

`ProjectWorkspacePanel.tsx` / `OverviewPanel.tsx` 中还存在本轮之前其他任务的未提交改动；本报告只将上述 key 与 handoff 清理归属本轮，不把整文件既有 diff 计为本轮成果。

### 3.2 文档与证据

- `docs/workspaces/development/README.md`
- `docs/workspaces/development/ARCHITECTURE.md`
- `docs/workspaces/development/DOMAIN.md`
- `docs/workspaces/development/ACCEPTANCE.md`
- `docs/workspaces/development/phase2/README.md`
- `docs/workspaces/development/evidence/2026-12-03-project-isolation/`（测试日志、状态 JSON、43 张有效截图、本报告）

历史 `docs/workspaces/development/phase2/P2-A-实施与验收报告.md` 与 `phase2/evidence/2026-12-02/` 未覆盖、未迁移、未改写。

## 4. 修复前后的状态隔离机制

### 4.1 修复前

- Overview / Items 共用同一实例；
- 项目变化只改 props，组件本地状态不销毁；
- handoff 无关联任务时不清空；
- 旧请求仅部分依赖请求代次，无法阻止旧项目首帧展示旧数据；
- Items 的选择、筛选、创建/编辑草稿跟随实例残留。

### 4.2 修复后

**组件身份隔离**

```tsx
<OverviewPanel key={`dev-overview:${devPageProps.projectId}`} {...devPageProps} />
<ItemsPanel key={`dev-items:${devPageProps.projectId}`} {...devPageProps} />
```

项目 ID 变化时 React 卸载旧实例，所有本地状态随实例销毁。这是首帧隔离的主保护，不是唯一保护。

**Overview 数据源隔离**

- 风险、Git、构建、计划、交接分别维护 `loading / error / data`；
- `seqRef` 代次、`mountedRef` 挂载状态、`plan.project.id !== projectId` 归属校验继续保留，拦截同一实例内迟到响应；
- handoff 无 `firstTaskId` 时显式清空 `handoff / loadingHandoff / errorHandoff`，不保留旧记录；
- 有关联任务时先 `handoff=null, loadingHandoff=true, errorHandoff=null`，再加载当前任务；
- 查询失败保留真实错误态，不回退到上一项目数据；
- 重试只重载当前项目当前数据源；
- 未新增全局缓存。

**Items 状态隔离**

- 项目切换即重建 `ItemsPanel`，`selectedId`、`query`、`stageFilter`、`statusFilter`、`sort`、`drawerClosed`、`composer`、`editing`、`editTitle`、`editStage`、`editStatus` 全部回到初始值；
- 新项目默认展示自己的首条事项或真实空态；
- 旧项目事项 ID 不会形成新项目空白详情；
- 旧项目创建/编辑草稿不会进入新项目；
- 事项模型、revision、父子关系、保存/删除/归档服务未改。

## 5. 新增测试场景

专项文件 `src/workbench/creative/development/projectSwitchIsolation.test.tsx`，共 7 个测试：

1. A 已有 Git、构建、交接数据，切 B（B 无任务关联）：B 首帧不出现 A 的风险、构建和交接；
2. A 请求未完成时快速切 B：A 迟到响应不得覆盖 B；
3. A → B → C 连续切换：C 只显示自己的数据；
4. B 查询失败：显示真实错误态与重试，不用空数据或 A 数据冒充；
5. 无关联任务：旧 handoff 立即清空，loading 和 error 同时清空；
6. A 搜索并选中事项后切 B：B 搜索为空、无旧选择，B 无事项时显示真实空态；B 有多个事项时默认选 B 首条；
7. A 打开创建/编辑草稿后切 B：B 无旧草稿，不发生跨项目写入；原有事项保存、删除、归档只读测试不回归。

测试用错位 ID 与延迟 Promise 做确定性断言，没有只依赖 `waitFor` 的时序偶然性。

## 6. 实际测试命令与退出码

所有日志位于 `docs/workspaces/development/evidence/2026-12-03-project-isolation/`。前端用例计数以 `vitest-exit-codes.json` 与对应 `.log` 为准。

| # | 命令 | 实际结果 | 退出码 | 日志 |
|---|---|---|---|---|
| 1 | `npx vitest run src/workbench/creative/development/development.test.tsx` | 1 文件 / 41 用例通过 | 0 | `development-test.log` |
| 2 | `npx vitest run src/workbench/creative/development/projectSwitchIsolation.test.tsx` | 1 文件 / 7 用例通过 | 0 | `project-switch-isolation-test.log` |
| 3 | `npx vitest run src/workbench/ProjectWorkspacePanel.nav.test.tsx` | 1 文件 / 79 用例通过 | 0 | `project-workspace-nav-test.log` |
| 4 | `npx vitest run src/workbench/ProjectManagementPanel.test.tsx` | 1 文件 / 14 用例通过 | 0 | `project-management-test.log` |
| 5 | `npx vitest run src/components/visual-workbench/VisualWorkbenchPanel.test.tsx` | 1 文件 / 12 用例通过 | 0 | `visual-workbench-test.log` |
| 6 | `npm run typecheck` | `tsc --noEmit`，2 个非 D1 错误 | 2 | `typecheck.log` |
| 7 | `npm run cargo -- test commands::development_workspace --lib` | 首次编译被非 D1 文件阻断；末次重跑 rustc 0xc0000409 崩溃；未执行到 D1 测试 | 101 | `cargo-development-workspace-test.log` / `cargo-development-workspace-test-final.log` |
| 8 | `npm run arch:boundary` | features 文件 0 / 违规 0（报告模式） | 0 | `arch-boundary.log` |
| 9 | `npm run arch:dupes` | 2 组既有平行目录只读报告 | 0 | `arch-dupes.log` |
| 10 | `npm run docs:check` | report mode，20 条既有错误均在其他文档/迁移文件 | 0 | `docs-check-final.log` |

类型检查的 2 个非 D1 错误：

- `src/components/shelf/ShelfGroupDeliveryDialog.test.tsx(112,15)` — TS2322，`op_mode` 类型不匹配；
- `src/components/ui/NavIcons.test.tsx(49,46)` — TS6133，`token` 未使用。

D1 相关文件在这些输出中为 0 条错误。未因为这些非 D1 错误修改无关模块。

Rust 阻断的具体错误：

```text
error[E0063]: missing field `template_origin` in initializer of `collab::model::VisualDocument`
   --> src/collab/visual_resources/style_tokens.rs:164:9
```

该文件不属于 D1，本轮未修改。首次编译明确停在该错误；最后一次解除 artifact lock 后重跑，该文件仍在工作树中，rustc 以 `0xc0000409`（STATUS_STACK_BUFFER_OVERRUN）崩溃并 exit 101，日志见 `cargo-development-workspace-test-final.log`。`cargo` 未产出 D1 测试通过结果，不能把本命令记为通过。

`docs:check` 为报告模式，exit 0 不等于仓库文档零错误；本轮只确认 D1 五份文档无新增链接/基准错误。`arch:boundary` 与 `arch:dupes` 同为报告/只读模式，未删除历史目录，也未宣称仓库零违规。

## 7. 原生窗口截图与 UI 验收

### 7.1 环境

- 真实 Tauri debug 实例，隔离数据目录 `tmp/phase2-isolation-20261203/data`；
- 系统 DPI 120（125%）；
- 正常窗：工作台 WebView 物理 `1800×1000`，页面 CSS 视口 `1440×800`；
- 窄窗：物理 `1200×750`，页面 CSS 视口 `960×600`；
- 截图由 DPI-aware 父窗口 `PrintWindow` 采集，WebView 子窗口直接 `PrintWindow` 会得到空白，因此必须显示父窗口并等待绘制。

### 7.2 有效截图清单

`curated/` 共 **43 张有效截图**。另有 2 张空白/重复诊断图已移出证据目录，不作为交付证据。

| 范围 | 张数 | 文件 |
|---|---|---|
| 正常窗 Global 亮色九模块 | 9 | `01`–`09` |
| 正常窗 Immersive 深色九模块 | 9 | `10`–`18` |
| 正常窗 Global 深色交叉对照 | 1 | `19` |
| 项目切换与归档 | 6 | `21`–`26` |
| 窄窗 Global 亮色九模块 | 9 | `27`–`35` |
| 窄窗 Immersive 深色九模块 | 9 | `36`–`44` |

九模块：概览、项目管理、可视化、开发事项、仓库与风险、Agent 接续、构建与验收、任务关联、设置。

### 7.3 关键验收结果

| 验收项 | 证据 | 结果 |
|---|---|---|
| 九模块均可通过真实导航切换 | `states/*.json` 记录 `active` 与九项 `navs`；截图为 `01`–`18`、`27`–`44` | 通过 |
| Global / Immersive 两种模式 | 正常窗 `01`–`18`，窄窗 `27`–`44` | 通过 |
| 亮色 / 暗色 | Global 亮色 18 张（正常+窄窗）、Immersive 深色 18 张；另 Global 深色 `19` | 通过 |
| 公共项目管理模块在 D1 正常渲染 | `02`、`11`、`28`、`37` | 通过 |
| 公共可视化模块在 D1 正常渲染 | `03`、`12`、`29`、`38` | 通过 |
| A 搜索「调度器」并进入编辑态 | `21-a-items-search-edit-before-switch.png` | 切换前旧状态可见 |
| A → B（空项目）概览首帧 | `22-b-empty-overview.png` | 无 A 的 HEAD、`50 处`、风险或交接数据 |
| B 开发事项 | `23-b-empty-items.png` | 搜索为空、无编辑/保存表单、0 事项真实空态 |
| B → C（多事项） | `24-c-items-first.png` | 默认选中「C 项目首条事项」 |
| 归档 D 概览 | `25-d-archived-overview.png` | 已归档徽标与只读横幅 |
| 归档 D 事项 | `26-d-archived-items.png` | 新建/添加/编辑/删除按钮全部 disabled，事项仍可读 |
| 窄窗与正常窗口 | 正常窗 `01`–`19`、`21`–`26`；窄窗 `27`–`44` | 通过 |
| 页面级横向溢出 | 36 个模块页状态均为 `overflowX=false`（`docScrollWidth == bodyScrollWidth == innerWidth`） | 通过 |

### 7.4 截图口径说明

- A 项目旧 `layout_json` 缺少 `visuals`，运行时把「可视化」补在末尾；B/C/D 使用 canonical 九模块顺序。两种顺序都保留在证据中，未改用户主库。
- 窄窗 Global 横向导航在 960 CSS 宽下只显示首屏入口，其余入口位于导航横向滚动区；页面级无横向溢出。九个入口通过程序化导航逐个验证，未做滚轮/触屏逐项走查。
- `20-immersive-light-overview.png` 首采为空白窗口，已剔除；不能用它冒充模式×主题交叉证据。

## 8. 文档变更

| 文档 | 变更 |
|---|---|
| `README.md` | 九模块定位与概念表；真实源码范围补公共项目管理/可视化路径；第 6 节当前验证声明、命令结果、有效截图数量和未覆盖项 |
| `ARCHITECTURE.md` | 九模块组件树；`BUILTIN_MODULES` 与 `DEV_CREATIVE_MODULES` 边界；状态所有权；项目切换隔离章节；原 8/9 节顺延 |
| `DOMAIN.md` | 从“七个模块”改为“九个导航模块”，九行职责表；公共模块边界；新增 §4.5 项目切换隔离 |
| `ACCEPTANCE.md` | 新增 2026-12-03 当前轮 §0：根因、隔离机制、项目切换矩阵、九模块双模式矩阵、真实切项目/归档证据、剩余风险；当前 §6.1 实际命令与退出码；旧章节改名为历史 |
| `phase2/README.md` | P2-A 标记已实施；P2-B/P2-C 标记后续阶段；保留 01–05 设计基线、P2-A 报告与 2026-12-02 证据；多仓库/Worktree/构建执行未标可用 |

文档核对基准保持 `main@0e83188`，并注明工作树含其他并行任务未提交改动。

## 9. 剩余风险

1. **全仓 `typecheck` 仍 exit 2**：2 个非 D1 错误（ShelfGroupDeliveryDialog / NavIcons），本轮未修改，不能宣称仓库整体通过。
2. **Rust 定向测试未执行到**：首次编译在 `src/collab/visual_resources/style_tokens.rs:164` 报缺少 `template_origin`，末次重跑 rustc `0xc0000409` 崩溃；两次均 exit 101，D1 Rust 用例没有运行证据。
3. **窄窗导航可达性**：960 CSS 宽下 Global 横向导航只显示首屏入口，其余入口位于内部横向滚动区；仅做程序化切换，未做人工滚轮/触屏逐项走查。
4. **项目布局顺序差异**：A 旧 `layout_json` 缺 `visuals` 并由运行时补末尾；是否迁移既有项目布局顺序尚未决定，本轮未改主库。
5. **真实错误态截图**：B 查询失败的隔离由 jsdom 专项测试覆盖，未在真实 Tauri 窗口注入失败重采截图。
6. **证据清理**：2 张空白/重复诊断图已移出 `curated/`，总数为 43 张有效截图；不以 44 张或空白图计数。

## 10. 未验证事项

- 100% / 150% 系统 DPI：**NOT VERIFIED**（当前设备 125%）。
- Rust `development_workspace` 定向用例本轮执行：**NOT EXECUTED**（被非 D1 编译错误阻断）。
- 真实窗口中的查询失败/错误态视觉：**NOT VERIFIED**（自动化覆盖，未重采真机）。
- 窄窗导航的滚轮/触屏人工可达性：**NOT VERIFIED**（仅程序化切换）。
- 多仓库、Worktree 清点、真实构建执行：仍为 P2-B/P2-C 后续阶段，未标记可用。

## 11. 证据索引

根目录：`docs/workspaces/development/evidence/2026-12-03-project-isolation/`

- 测试日志：`development-test.log`、`project-switch-isolation-test.log`、`project-workspace-nav-test.log`、`project-management-test.log`、`visual-workbench-test.log`
- 退出码汇总：`vitest-exit-codes.json`
- 静态检查：`typecheck.log`、`cargo-development-workspace-test.log`、`arch-boundary.log`、`arch-dupes.log`、`docs-check-final.log`
- 模块/窗口状态：`global-light-summary.json`、`immersive-dark-summary.json`、`narrow-global-light-summary.json`、`narrow-immersive-dark-summary.json`、`states/`
- 原生截图：`curated/01`–`19`、`21`–`26`、`27`–`44`（共 43 张）
- 完整性清单：`SHA256SUMS.txt`（43 张截图、日志、状态 JSON 与本报告）
- 历史证据：`docs/workspaces/development/phase2/evidence/2026-12-02/`（保持原样，不属于本轮）
