# 09 · 开发路线与 Agent 执行提示词

> 文档状态：Proposed｜文档类型：Plan / Runbook｜责任模块：漫剧工作空间｜维护角色：漫剧领域负责人｜最后更新：2026-11-26｜最后源码核对：未核对（沿用 UI-R2 与 P2-2 既有记录）｜核对基准：未核对｜适用范围：Desktop｜事实依据：UI-R2 验收记录、P2-2 实施记录｜替代关系：无
>
> 本文同时保留长期路线与一次性历史提示词。历史提示词不得直接执行；新的开发任务必须单独生成任务分配单。

## 1. UI-R2 阶段范围（Historical）

以下内容是 UI-R2 当时的范围定义，保留用于追溯，不再代表当前允许/禁止事项：

UI-R2 的重点是：

- 正确接入沉浸工作台（外层导航由 `WorkspaceNavigation` 负责，漫剧只做内部工作区）；
- 精修六个专业模块的信息密度、检查器和响应式；
- 用真实聚合统计和错误隔离提升概览可靠性；
- 建长期文档与验收证据。

当时明确不做（Historical）：

- 重写工作台；
- 重写沉浸模式；
- 新增模型调用；
- 改数据库/Rust/IPC 契约；
- 做对象级跨模块导航协议。

其中最后一项已被后续任务 P2-2 改变：P2-2 的剧集/角色/分镜/素材/提示词跨模块导航基础版已经实施并记录，不能再把“禁止对象级导航”当作当前约束。

## 2. UI-R2 已完成记录（Historical）

- 六模块三栏/多栏布局和统一布局基元；
- 960px 两栏 + 检查器/详情置底、600px 单列；分镜 8 列百分比宽度，消除 1280/1440 横向滚动；
- 概览两列时六面板统一由工作区滚动，不再每个面板内部挤压滚动；
- 概览 8 项真实统计、剧集进度、镜头分布、最近活动、资源入口；
- 概览移除全量素材列表读取，改用 `comicOverviewStats`；
- `Promise.allSettled` 区域错误隔离 + 项目切换请求序号；
- 概览指标可点击进入模块；
- AI 创作工具条移出资源面板，固定在控制台底部；
- `ComicOverviewPanel.test.tsx` 4 项与 `comicResponsive.contract.test.ts` 4 项；
- 漫剧 65 tests / 沉浸架构 103 tests 通过；typecheck、arch、build 通过；
- R2 双模式五尺寸 50 张真实 Tauri WebView2 截图。

### 2.1 P1 首批（2026-11-27）

- P1-1 审计：剧集/分镜检查器已分别由 `.comic-panel-body` / `.comic-shots-inspector-body`
  单一滚动承载；未发现必须新增 Tab 的空间问题，本轮不做分区 Tab 化。
- P1-2：`CreativeNavigationTarget` 增加 `characters.sceneId`；分镜检查器提供角色/场景档案入口，
  剧集本集速览提供角色「档案」入口，仍走一次性 `navigateTo`。
- P1-5：素材缺失时保留旧记录，提供「导入替代版本」，新文件作为新版本登记。
- P1-6：分镜检查器增加只读「质量检查」提示（缺描述/场景/角色、无关联素材、已完成但无采用
  素材）；不写 Gate 数据库、不阻断保存或采用。
- 验证：漫剧 7 files / 85 tests、typecheck、arch:guard、arch:boundary、build 通过；
  三条后端定向测试（归档只读、采用作用域、真实夹具/缺失路径）通过。
- 未执行：真实桌面点击、原生文件选择器完整往返、Release。

## 3. 未完成/后续路线

### P2-1 剧集/分镜检查器内部分区

- 目标：基础信息 / 角色 / 素材 / 进度分区，减少滚动。
- 前置：调整现有字段可见性测试，保证保存/键盘路径不丢。
- 风险：过度 Tab 化会让高频编辑多一次点击；先做“滚动分区 + 可折叠”而不是全部 Tab。
- 2026-11-27 审计：当前分镜检查器已是固定 head + 单一滚动 body，剧集速览也是单一滚动；
  未发现需要新增 Tab 的真实空间问题，暂不改造。若加入更多检查项，再按业务分区评估。

### P2-2 对象级跨模块定位（2026-11-26 已完成基础版）

- 已实现：剧集 → 该集分镜；角色出现剧集 → 剧集；分镜 → 所属镜头素材；素材 → 所属镜头；
  提示词预览 → 本集/该镜头分镜；提示词请求 → 模板+剧集+镜头；P1-2 补充分镜检查器 → 角色/场景、
  剧集本集速览 → 角色档案。
- 协议：`CreativeModuleProps` 的 `navigationRequest` / `onNavigationConsumed` / `navigateTo`，
  由 `ProjectWorkspacePanel` 内存持有，20 秒过期、项目切换清空、切换失败撤回。
- 验证：单测与 5 条对象级路径的真实 WebView2 验证见 [08 测试与验收规范](08-测试与验收规范.md) §3.3.1 / §4.5；P1-2 新增入口目前只有单测，未做真实桌面点击。
- 禁止：模块内维护全局 `activeModule`、新增 `ComicNavigationContext`、持久化 selectedShot 到设置表。

### P2-3 概览最近活动专用查询

- 目标：只查最近 5 条，不加载 200 行。
- 前置：提案新 command 或可选 limit 参数，说明索引 `idx_comic_generation_runs_project` 范围与收益。
- 当前不做：不改 IPC 契约。

### P2-4 真实填充态任务关联截图

- 隔离库需要真实任务，才能验证已关联/可关联表格和解除关联。
- 不复制任务数据，不伪造关联。

### P2-5 完整原生回归

- 已覆盖：六模块 × 双模式 × 五尺寸的几何审计；1660/1440 六模块截图；1280/1024/800 四模块截图；800 底部滚动截图。
- 未覆盖：每尺寸六模块全量截图、归档项目写阻断、文件导入/生成登记完整往返、正式 Release `buildId`。
- 右栏与工作篮按现有设计互斥，不能同时打开；压力测试仅覆盖右栏打开。

## 4. UI-R2 Agent 执行提示词（Historical / Do Not Re-run）

> **状态：Historical / Do Not Re-run。** 这段提示词只记录 UI-R2 当时的执行边界，其中“做对象级跨模块导航协议”的禁止项已被 P2-2 覆盖。不得把它直接交给新 Agent，也不得据此阻止已完成的对象级导航能力。

```text
你在 Task Dock 仓库 D:\Develop\task_dock 工作，当前任务是漫剧 UI-R2 精修。

开工：
1. git rev-parse --abbrev-ref HEAD; git rev-parse --short HEAD; git status --short
2. 读取 AGENTS.md 与 docs/comic-workspace/00、02、04、05、06、07。
3. 读取目标组件当前源码和对应测试，不按历史摘要假设文件结构。
4. 确认 ProjectWorkspacePanel.tsx / WorkbenchShell.tsx / WorkspaceNavigation.tsx 是否同时被其他任务修改；有冲突先报告。

禁止：
- reset / clean / stash / 覆盖他人改动；
- 新建第二套 WorkspaceNavigation；
- 在漫剧组件里管理 activeModule 或直接 saveModule；
- 改数据库结构、Rust 命令、IPC 契约、Prompt 版本/Skill 快照/生成记录持久化；
- 用假数据、假生成按钮、假完成率补齐 UI；
- 用 CSS 隐藏内容伪装响应式；
- 把静态网页截图称为 Tauri 真实运行。

允许：
- src/workbench/creative/comic/ 下的组件、局部 CSS、UI 测试；
- docs/comic-workspace/ 与 docs/immersive-workspace/ 文档；
- 必要的纯展示/布局组件；
- 概览数据加载的错误隔离与请求竞态保护。

验收：
- npm run typecheck
- npm test -- src/workbench/creative/comic
- npm run arch:guard
- npm run arch:boundary
- 真实 Tauri 桌面，Global/Immersive，1660/1440/1280/1024/800；
- 记录命令、时间、退出码、截图路径、未验证项。
```

## 4.1 长期 Agent 执行规范（Current）

新的漫剧开发任务必须遵守 [工程任务模板](../templates/ENGINEERING_TASK_TEMPLATE.md) 与根 [AGENTS.md](../../AGENTS.md)，并由任务发起方单独生成任务分配单。本文件不再追加新的一次性执行提示词。

最低要求：

1. 开工先核对真实 Git 分支、HEAD 和未提交修改，保护其他任务文件。
2. 读取 `00`、`02`、`04`、`05`、`06`、`07` 的对应章节和当前源码/测试，不按历史摘要假设结构。
3. 明确写入范围、文件所有权、公共契约影响和验收通道；涉及共享文件先协调。
4. 区分目标设计与已实现能力；P2-2 的对象级导航记录是已完成事实，不能再被旧提示词的禁止项覆盖。
5. 历史提示词、历史验收截图和历史测试结果不得当作当前通过证据；新任务必须重新执行对应检查。
6. 治理文档修改不得改变漫剧业务实现；业务实现变更必须另立任务并走对应测试/验收。

## 5. 历史提示词状态

`docs/immersive-workspace/12-开发Agent执行提示词.md` 中的 P0 实施提示词已于 2026-11-25 标记为**过期**，不得继续作为实施依据；历史内容保留在“过期归档”一节，仅用于追溯 ADR-0013 的实施过程。
