# Task Dock｜全局 UI 产品化治理（第一轮）· 质量与验收页样板 · 交付报告

- 日期：2026-12-09
- 范围：全局 UI 普查报告 + 开发空间「研发管理 → 工作项 → 质量与验收」首个样板页
- 结论：**CONDITIONAL PASS**（页面自身通过；工程级 tsc/全量套件在收尾时被其他 Agent 的在途文件污染，条件见 §6）
- 证据：`screenshots/` 17 张真机窗口截图（1440×900 / 1280×720 / 960×640 / 900×620；明暗主题 × frosted / dream-gradient）；`test-log.txt` 为收尾验证输出

## 1. 工程保护与基线

开工与收尾均执行 `git status --porcelain`。当前 HEAD `821db03`（main），领先 `origin/main` 201 个提交；工作区 1111 条改动（未跟踪 374），包含多个 Agent 的并行改动。

- 未执行 `reset` / `checkout` / `clean` / `stash` / `rebase`，未切换分支，未改写他人文件，未提交任何内容。
- 本轮修改逐个使用精确路径编辑；写入前读过文件当前内容，保留同文件内其他人的 hunk。
- 未改后端 IPC 命令、数据库迁移/表结构、规划与验收数据模型。
- 未为了通过而伪造数据、吞错误或放宽测试；截图使用的演示数据只写入隔离副本（见 §5.4）。
- 收尾时其他 Agent 仍在写入：`src/workbench/projectManagement/GoalsSection.tsx`（23:19）、`PlanPhaseEditor.tsx`（23:20）、`PlanStatusActions.tsx`、`ProjectBasicsEditor.tsx`（23:21），导致全量 tsc 与 `LifecycleWorkspace.test.tsx` 套件在最后一刻被外部破坏，见 §5.3。

### 本轮改动文件

| 文件 | 修改目的 |
| --- | --- |
| `src/workbench/creative/development/lifecycle/LifecycleQualityView.tsx` | 重写质量列表页：页头与操作区、真实指标卡、双维度筛选、五类状态、待办列表、空态分型 |
| `src/workbench/creative/development/lifecycle/LifecycleQualityPanel.tsx` | 重写详情页：返回路径、事实卡、分区层级、唯一登记入口、表单滚动定位；`AcceptanceForm` 业务规则原样保留 |
| `src/workbench/creative/development/lifecycle/LifecycleViews.tsx` | `typeLocked` 时工具栏只保留搜索 + 范围并平铺，不再渲染对象/状态/优先级，也不再折叠成第二行 |
| `src/workbench/creative/development/lifecycle/LifecycleWorkspace.tsx` | 质量详情打开时隐藏列表工具栏与重复刷新；质量模式隐藏「刷新工作项」图标；新增 `onDetailChange` 回调 |
| `src/workbench/creative/development/lifecycle/lifecycleQualityRelease.css` | 新增 `.lq-*` 作用域样式：行网格、窄容器折行、详情分区、表单、空态宽度 |
| `src/workbench/creative/development/lifecycle/lifecycle.css` | 新增 `.dwl-toolbar.is-locked` 两条定宽规则（搜索、范围并排） |
| `src/workbench/creative/development/lifecycle/LifecycleDelivery.test.tsx` | 新增 7 个产品化契约用例（现共 14 项） |
| `docs/ui-governance/GLOBAL_PAGE_AUDIT.md` | 新增全局页面普查（本轮 B 交付） |
| `docs/ui-governance/PAGE_UI_CHECKLIST.md` | 新增页面 UI 验收清单（本轮治理机制） |
| `docs/README.md` | 索引新增「页面产品化治理」入口 |
| `docs/acceptance/ui-productization-quality-2026-12-09/` | 本报告、截图与验证日志 |

> 同文件内的其他改动（如 `LifecycleWorkspace` 的归档任务来源、`LifecycleViews` 的拖拽等）属于其他任务，未在本轮改动范围内，也未回滚。`LifecycleViews.tsx` / `LifecycleWorkspace.tsx` 的 diff 统计包含这些并发 WIP，不能整体算作本轮写入。

## 2. 原始工程调查（A）

调用链：`ProjectWorkspacePanel` → `ProjectManagementPanel`（四视图：目标与计划 / 能力与资源 / 交付与验收 / 工作项）→ `LifecycleWorkspace`（六模式：列表 / 看板 / 关系图 / 路线图 / 质量 / 版本）→ `LifecycleQualityView` → `LifecycleQualityPanel`（+ `AcceptanceForm`、`LifecycleEvidenceDetail`）。

改造前基线（源码实读，非历史文档）：

- `LifecycleQualityView.tsx` 65 行：`<h3>质量与验收待办</h3>`；一个把「原生状态待评审」与「人工验收三态」混在一起的下拉；统计是裸 `<dl>`，另有三项指标直接写「未统计」；加载/错误/空态都是单行 `<p>`；与 `LifecycleToolbar` 的对象/状态/优先级构成两层筛选。
- `LifecycleQualityPanel.tsx` 157 行：标题 + 返回、`<dl>` 三行事实、一排 5 个按钮，然后把标准、证据、表单、历史无差别纵向堆叠；进入登记后页首 CTA 消失，表单在页面底部，点击后视口不动。
- 可复用组件实读 Props：`DataCard`、`EmptyState`、`WorkspaceState`、`StatusBadge`、`Select`、`SectionTabs`。未新建第二套基础组件。

## 3. 全局 UI 普查（B）

见 [GLOBAL_PAGE_AUDIT.md](../../ui-governance/GLOBAL_PAGE_AUDIT.md)。要点：

- 覆盖 20 个全局导航入口、开发空间 9 模块、研发管理 4 视图、工作项 6 模式；分 A–E 五级，标注 E1–E4 证据等级。
- 分级：A = 质量页（改造后）、小说正文；C = 文件工作区、安全保险箱、手机互传、生活、应用、可视化工作台、项目设置、质量页（改造前）；其余为 B；E4 五个入口本轮未核查。
- 重复交互：两套筛选、三套页头、两种返回语义、三种统计表达、四处原始数据直出。
- 整改顺序：本轮质量页 → 第二轮研发管理其余视图与壳层 → 第三轮开发空间剩余模块 → 第四轮专业工作空间 → 第五轮全局模块。
- 真机补充发现：960 宽度下项目模块导航折成两行、「设置」「布局」掉到第二行，属壳层问题，记入第二轮。

## 4. 质量页实施（C）

### 4.1 列表页

- 页头：`质量与验收` + 一行统计范围说明（截断时改成「仅读取到 x / y 项」）+ 只读徽标 + 唯一刷新。
- 质量概览：`DataCard` 三张——平均功能交付周期（数值/样本/来源）、记录的功能返工（口径/样本）、待人工处理（未登记/待复验/已有记录）。三项未核实数据范围的指标只在脚注列出，不给 0 值、不画图。
- 筛选：`原生状态` 选项由真实行去重生成；`人工验收` 四态；显示 x/y 与「清除质量筛选」。工具栏在质量模式只保留搜索 + 范围并平铺，不再有对象/状态/优先级；其他模式行为不变。
- 验收待办：网格列为 功能 / 原生状态 / 人工验收 / 最近记录 / 查看验收；原生状态用中性徽标，人工验收只表达「未登记 / 对应当前快照 / 待复验」，任何状态都不使用 success，不把完成当通过。
- 空态分型：项目确实无功能 → `EmptyState size="lg"` + 前往规划；有功能但筛选无结果 → 独立空态 + 清除筛选；加载 → `WorkspaceState loading`；错误 → 保留真实错误 + 重试（刷新失败用 `stale-error`）；截断 → `role="status"` 横幅；归档 → `archived` 只读态。

### 4.2 详情页

- 顶部：`返回验收待办` + 面包屑「研发管理 · 工作项 · 质量」；标题 + 状态/只读徽标 + 一句「下一步」；次级操作（打开功能与标准 / 刷新证据 / 更新代码快照 / 查看项目全部交接）。
- 事实卡：可读证据 x / y、最近人工验收、代码快照（不再重复徽标）。
- 分区顺序：验收标准（编号列表）→ 代码快照与证据覆盖（折叠正文 + 查看证据）→ 人工验收（规则说明 + 唯一主操作）→ 人工验收历史（折叠，verdict 徽标）。登记态下隐藏静态标准列表（标准以表单 fieldset legend 呈现），表单自动滚入视口。
- `AcceptanceForm` 规则未动：快照必填；pass 必须绑定 available 证据；fail/blocked/waived 必填说明；`expectedRevision` / `criteriaVersion` / `scopeVersion` 校验；范围变化保留草稿并要求重新核对；`operationId` 幂等；`mutation.busy` 防重复；成功/失败反馈与历史 append-only 语义保持。

### 4.3 截图复核后追加的修正

- 列表表头与行错位 85px：最后一列由 `auto` 改为固定 `6.5rem`。
- 页首两条刷新：质量模式隐藏「刷新工作项」图标，详情页隐藏列表工具栏。
- 空项目仍显示三张零值卡：`total === 0` 时整体不渲染统计、口径脚注与筛选条，只留专业空态。
- 详情状态在三处重复：事实卡去掉重复徽标；主 CTA 从页首移到「人工验收」决策点。
- 登记点击后无反馈：表单 `scrollIntoView`，并把 fieldset legend 放回首位。
- 960/900 宽度行布局散乱：窄容器改为「标题 / 徽标 + 查看验收 / 时间」三行。
- 页面级空态说明被挤成 236px 窄条：仅对 `.lq-view` 的 lg 空态放宽到 34rem。

### 4.4 未改动的边界

未重写 `ProjectWorkspacePanel` / `LifecycleWorkspace` 整体；未改九模块边界、四视图/六模式语义；未重新实现质量统计与验收服务；未改数据库；未删除任何既有功能；未把页面改成统计卡 + 表格的统一模板；未动其他专业工作空间。

## 5. 测试与验证（D）

### 5.1 命令与结果

| 命令 | 结果 |
| --- | --- |
| `npx vitest run src/workbench/creative/development/lifecycle --no-file-parallelism` | 22:59 时 14 文件 / **141 项全通过** |
| `npx vitest run .../LifecycleDelivery.test.tsx --no-file-parallelism` | 收尾复跑 **14/14 通过** |
| `npx tsc --noEmit` | 23:16 通过（exit 0）；收尾时因他人新增 `projectManagement/*` 报错 exit 2（我的文件无报错） |
| `node scripts/styles-guard.mjs --files lifecycleQualityRelease.css lifecycle.css` | 「1 个样式文件：未新增字面值，通过」 |
| `npm run docs:check` | 3–5 条既有 `DATABASE_ARCHITECTURE` 迁移差异错误（随其他 Agent 的迁移在途数量变化，与本次改动无关）；新增文档无链接错误 |

新增 7 个用例覆盖：统计卡真实数值/样本/截断、样本不足给「—」、空项目 vs 筛选无结果且完成状态不显示「通过」、加载/错误/重试/stale、工具栏去重（质量模式无对象/状态/优先级）、详情分区层级与唯一登记入口、项目切换不显示旧数据。

### 5.2 真机截图（17 张）

| 截图 | 尺寸 | 说明 |
| --- | --- | --- |
| `quality-1440-light-frosted.png` | 1440×900 | 列表：页头、三张真实指标卡、双筛选、待办表 |
| `quality-1440-rows-light.png` | 1440×900 | 列表滚动：5 条功能、状态与最近记录对齐 |
| `quality-1440-light-dream.png` / `quality-1440-dark-frosted.png` / `quality-1440-dark-dream.png` | 1440×900 | 明暗主题 × 两套视觉预设 |
| `quality-1280-dark-dream.png` | 1280×720 | 13 寸常见宽度 |
| `quality-960-light-frosted.png` / `quality-960-dark-dream.png` | 960×640 | 小窗口页头与卡片 |
| `quality-960-rows-light.png` | 960×640 | 窄容器三行行布局 |
| `quality-min-dark-dream.png` | 900×620 | 实际最小窗口（页面内测 innerWidth=900） |
| `quality-1440-empty-project.png` | 1440×900 | 真实空项目：无零值统计、专业空态 + 创建入口 |
| `quality-1440-filtered-empty.png` | 1440×900 | 筛选无结果：0/5、清除筛选、不引导创建 |
| `detail-1440-light-review.png` | 1440×900 | 待复验详情：状态、事实、标准、证据、唯一登记入口 |
| `detail-1440-light-second.png` | 1440×900 | 第二条功能详情 |
| `detail-history-1440-light.png` | 1440×900 | 历史展开：验收者、快照、逐条结论 |
| `detail-1440-dark-dream.png` | 1440×900 | 暗色详情对比度 |
| `form-1440-light.png` | 1440×900 | 登记表单：快照、逐条结论/证据/说明、禁用提交 |

截图来自真实 Tauri WebView2 窗口（独立数据副本 + CDP 驱动），不是设计稿或浏览器模拟。

### 5.3 工程级验证的污染

收尾时另一 Agent 在 `src/workbench/projectManagement/` 写入新文件，其中 `PlanPhaseEditor.tsx` 从 `../../../components/ui` 引用了不存在的路径，`GoalsSection.tsx` 的 patch 类型缺 `expectedRevision`。结果：

- 全量生命周期套件：13 文件通过 / 1 套件（`LifecycleWorkspace.test.tsx`）因该导入失败，122 项通过。
- `npx tsc --noEmit`：11 条错误，全部落在对方新增/在改文件与 `ProjectManagementPanel.test.tsx` 的 mock 类型，无一条落在本轮文件。
- 该问题在本轮改造完成、全量 141 通过之后才出现，不能记为本轮回归；也不能由本轮去修（会覆盖对方在途工作）。

### 5.4 演示数据说明

真机截图使用**隔离副本** `tmp/ui-quality/data`：

- 为 `ws_seed_dev` 登记 1 个演示计划与 5 条演示功能（含验收标准），并写 2 条演示验收记录（验收者显示为「UI 样板（隔离副本）」，结论中注明「样板数据」）。
- 真实数据库 `%APPDATA%/com.taskdock.desktop/task-dock.db` 未被写入；数据库结构未改。
- 截图中的 96.0 小时、1 次返工由演示功能的 `planning_activity` 状态历史算出，属于该副本真实查询结果，不代表线上项目数据。

## 6. 最终结论（E）

| 维度 | 结论 |
| --- | --- |
| 功能 | 通过：列表/详情/筛选/登记/历史/证据链路沿用原 IPC 与规则；14 项页面测试通过 |
| 信息架构 | 通过：结论与待办在前，标准与证据居中，历史折叠在后；返回路径固定 |
| UI 质量 | 通过：统一组件与语义 Token，表格对齐、卡片与空态达到样板标准 |
| 交互完整 | 通过（真机）：筛选、清除、详情进入/返回、登记滚动、表单校验；键盘/aria 保持 |
| 主题与响应式 | 通过：明暗 × 两套预设、1440/1280/960/900 实测；窄容器行布局重排 |
| 剩余风险 | 见下 |

**CONDITIONAL PASS**，条件：

1. 待其他 Agent 完成 `projectManagement/*` 后，重跑 `npx tsc --noEmit` 与全量生命周期套件，确认工程门禁恢复；本轮文件当前无 TS 错误。
2. `current`（对应当前快照）状态未取得真机截图：真实库没有验收记录，且隔离环境 git 探测不可用时每次打开都会生成新的探测快照，使已存记录变 `stale`。该状态由单测覆盖，建议第二轮复核 scope 版本语义。
3. 归档只读、读取失败、证据截断、部分来源不可用四类状态只有单测覆盖，未在真机注入；归档项目在隔离库不存在。
4. 960 宽度下模块导航折行属壳层问题，本轮未改，已记入普查第二轮。

## 7. 后续

- 第二轮：研发管理列表/看板/关系图/路线图/版本与壳层页头、模块导航响应式；把质量页的页头/工具栏/状态表达抽为可复用结构。
- 把 [PAGE_UI_CHECKLIST.md](../../ui-governance/PAGE_UI_CHECKLIST.md) 作为后续页面的准入清单；`styles:guard` 暂不引入截图比对平台。
- 本轮改动未暂存、未提交，等待用户确认后再按精确路径提交。

## 8. 2026-12-10 独立复验（第一轮收口）

- 起点重读 main@f974906，工作树存在其他代理在途改动，目标文件无暂存改动。保留 LifecycleWorkspace.tsx、LifecycleViews.tsx、lifecycle.css、lifecycleQualityRelease.css、docs/README.md 的差异，并保留 LifecycleDelivery.test.tsx 原有两条版本用例。
- 本轮修复仅为 LifecycleQualityView.tsx 与 LifecycleDelivery.test.tsx：第三卡以「有当前快照记录 / 已读功能」表达覆盖，并展开未登记、待复验及有记录三类，明确不是通过率；只读空态保留可查说明，移除创建指引与创建按钮，可写空态原入口仍可点击。未改后端、数据库和 append-only 人工验收规则；未更新全局审计的五个 E4 入口。
- 历史 141 项通过和后来的 ProjectManagement 阻断保留在上文。**本轮实跑**：`node node_modules/vitest/vitest.mjs run --maxWorkers=1 src/workbench/creative/development/lifecycle/LifecycleDelivery.test.tsx` 18/18，退出 0；同命令改为整个 lifecycle 目录为 14 套 145/145、退出 0，先前不能导入的 LifecycleWorkspace 测试在本次执行通过。
- `npm run typecheck` 退出 0，未再出现前次 ProjectManagement 类型阻断。`node scripts/styles-guard.mjs --files src/workbench/creative/development/lifecycle/lifecycleQualityRelease.css,src/workbench/creative/development/lifecycle/lifecycle.css` 精确检查两个文件，退出 0。
- `npm run docs:check` 报告模式退出 0，实际仍有 3 条移动迁移 HEAD / 工作区版本差异；不将报告退出 0 写作通过，不改移动端。
- 本轮隔离 Windows WebView2：首次样板创建因独立数据库外键错误中止（exit 1）；改用只写当前隔离运行库的最小种子。第二次在真实质量页验证统计名称与范围，在 1440×900、1280×720、960×640、900×620 的 WebView2 视口上完成明暗 × 两套预设共 16 组测量，质量区域无横向溢出，保留新截图。该次随后于 900×620 的人工验收筛选选项定位超时（exit 1），不能整体算原生通过。真实窗口尺寸（DWM 外框）不由视口测量证明。
- 本轮日志、启动回执、截图与测量目录 tmp/acceptance/quality-closeout-20261210；第二次原始运行 native/run-20261210T000905-249736Z。不引用历史截图为本轮结果。

- 第三次仅复验交互（native/run-20261210T001158-695498Z，driver exit 0，源码未变）：1440×900 下键盘打开筛选，确认筛选空态独立、清除后恢复；进入真实功能验收详情隐藏质量筛选并可返回；切换到可写空项目能看到创建入口，切换到归档空项目仍有解释、只读标识且没有创建入口。两次视觉/交互运行合起来不是完整全平台通过。
- **本轮结论：CONDITIONAL PASS。** 两项修复通过本轮组件与真实 WebView2 验证。未证明 900×620 鼠标筛选路径、四个实际 OS 窗体外框、真实库中已有当前快照记录、或各视觉组合下的证据/历史/表单完整重放（已有同轮组件覆盖，不等同真机）。工程类型/样式通过，文档全局门禁仍有范围外 3 项。停止新页面改造，等待独立验收。
