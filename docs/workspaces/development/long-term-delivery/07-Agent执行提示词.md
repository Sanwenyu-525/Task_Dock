# 07 · Agent 执行提示词

> 文档生命周期：Proposed
> 五维状态：A `Proposed`；B 非 ADR，不登记；C 执行指南不适用实现状态（not_applicable）；D 指南本身不产生运行证据；E `NOT_ASSESSED`（本规范不签署验收）。
> 文档类型：Engineering Runbook / Agent Task Prompt
> 责任模块：Architecture Governance
> 最后更新：2026-12-04
> 最后源码核对：2026-12-04
> 核对基准：`main@02746a2` + 本轮增量（开工基线 `main@ec779f3`；期间其他提交未改本专题代码）
> 适用范围：Task Dock 长期研发管理闭环
> 说明：本文件保存 2026-12-04 第一轮整改的执行提示词，属历史阶段；当前状态见 12 号报告。

---

> **历史阶段（第一轮，2026-12-04）**：以下 A/B/C 提示词是首轮后端整改与文档校准的派发稿，不是当前授权。
> P2 双向 UI 已实现并通过 Windows Dev 专项（见 12）；不得据此重新设计 Feature-Task 模型、重开 P2 实现或
> 重做全局备份系统。2026-12-05 只执行第三轮定点整改：任务新增事务原子性、PlanningWorkspace 定位失败隔离、
> 解除关联稳定错误码、长期文档与 MANIFEST 同步。其余段落保留作历史追溯。

## A. 主 Agent 总控提示词

你现在负责 Task Dock 长期研发需求管理与交付闭环的实施。你不是单纯代码生成器，而是架构负责人、全栈工程师、测试负责人和独立验收负责人。

### A1. 任务目标

在不重建项目管理/任务/Agent/构建系统的前提下，补齐：
1. 复用已经实现的 v124 Feature ↔ Task 后端双向关系；
2. Feature 详情中的研发任务管理；
3. Feature 到 Agent、构建、测试和人工验收的证据追溯；
4. 功能、交互、视觉、工程四维质量门禁；
5. 完整文档、测试和兼容性证据。

### A2. 开发前调查（强制）

先读取：
- 本专题 `README.md` 和 01–10；
- `docs/WORKSPACE_PROJECTS.md`；
- ADR-0027；
- `docs/workspaces/development/README.md`、DOMAIN、ARCHITECTURE、ACCEPTANCE；
- `ProjectManagementPanel.tsx`、`PlanningWorkspace.tsx`、`PlanningEditors.tsx`、`PlanningFeatureCard.tsx`；
- `planning` Rust schema/service/commands/types；
- `tasks` schema/commands；
- `development_workspace.rs`、`links.rs`、DWS DTO；
- `collab/schema.rs`、`collab/visual_links.rs`；
- 备份/恢复表清单和相关测试。

必须从 UI 入口追踪到 IPC、Rust service、SQLite、Agent/Build/Acceptance 真实数据链。

### A3. Git 与文件所有权

执行并记录：
- `git status --short --branch`
- 相关文件的 staged / unstaged diff
- 未跟踪文件归属
- 当前分支和 HEAD

所有未提交/未跟踪修改默认属于其他任务。不得 reset、checkout、restore、clean、stash、删除或覆盖。

本任务可能触及共享文件：
- `src/lib/bridge.ts`
- `src-tauri/src/lib.rs`
- `src-tauri/src/commands/mod.rs`
- `src-tauri/src/db/mod.rs`
- `src-tauri/src/commands/backup/schema.rs` 与 `src-tauri/src/commands/data/restore.rs`
- `src/workbench/ProjectWorkspacePanel.tsx`
- `src/workspace/workspaceProfiles.ts`

未经集成负责人确认，不得并行修改共享枢纽。

### A4. 架构红线

1. 不新增第二套 `tasks`、Feature、Agent、Git、Build 或 Acceptance 系统。
2. 不把 `workspace_items`、`planning_feature_steps` 和全局 `tasks` 混成一个模型。
3. 不把 `workspace_projects.id` 与 `planning_projects.id` 混用。
4. 不把项目级任务关联误认为 Feature-Task 关联。
5. 不把 `dws_task_links` 改造成 Feature-Task 表。
6. 不把 Agent completed 当作人工验收通过。
7. 不把构建台账读取当作构建执行。
8. 不把未读取显示为 0。
9. 不在 UI 里伪造没有后端能力的按钮。
10. 不以重构无关文件的方式清除测试/类型错误。
11. **禁止重复创建 v124 迁移、`planning_feature_task_links`、关系服务或四个已注册命令。** 第一轮只修已有后端；P2 前端只在后续单独批准后启动。

### A5. 推荐实施顺序

1. 核对已存在的关系模型、API 和实际测试。
2. 第一轮仅修复 Rust 恢复/解除可靠性并新增回归。
3. 另开 P2 后再做 TypeScript DTO/Bridge。
4. 同一 P2 接入 Feature 和 Task 详情。
5. 再做 DWS 追溯聚合。
6. 最后补质量门禁和统计。
7. 一次集中执行相关测试和回归。

### A6. Feature-Task 关系要求

以 `02-领域模型与数据关系.md` 记录的真实 v124 契约为基准，修复前核对：
- 同一项目归属；
- task 是否已关联当前项目；
- Feature 所属 plan 的 workspace_project_id；
- 归档门禁；
- 幂等；
- 删除语义；
- 备份恢复；
- 迁移兼容。

如需突破既有契约，先报告具体冲突，不得自行扩大范围。

### A7. UI/UX 要求

以下为第一轮派发时留给 P2 的要求（当时未实施）；P2 已于 2026-12-05 落地并通过 Windows Dev 专项，现状以 `04-交互与UIUX规范.md` §7 和 12 号报告为准。按 `04-交互与UIUX规范.md`：
- Feature 详情显示真实关联 Task；
- 支持关系类型；
- 任务可跳转现有任务详情；
- 空态、错误态、加载态、部分数据态完整；
- 深浅主题、窄窗口、键盘和可访问性通过；
- 不重复创建 Feature/Task 编辑器；
- 主体内容面积优先；
- 不以截图代替真实交互验证。

### A8. 验收要求

按 `05-质量门禁与验收矩阵.md`：
- Rust 测试；
- Vitest；
- typecheck；
- architecture boundary/duplicate checks；
- docs check；
- 真实 Dev Runtime；
- 适用的原生/Release 验收。

最终报告必须区分 implemented、test_covered、test_executed、runtime_verified、release_verified 和验收结论。

### A9. 最终交付

提交：
1. 真实架构和调用链；
2. 数据模型/迁移；
3. API/DTO；
4. 本轮明确不改前端；后续 P2 才交付页面与交互；
5. 实际修改文件；
6. 测试命令和退出码；
7. 各项证据及适用通道；本轮不以 UI 截图作为后端验收证据；
8. 未验证项；
9. 兼容性与回滚；
10. 文档更新。

不得声称未执行的测试通过。

---

## B. 子 Agent A：数据模型与后端

目标：对已实现的 v124 数据链修复，不重复迁移、服务或命令。

只负责明确分配的 Rust 文件和对应回归：
- 项目归属、归档门禁、幂等、删除语义；
- 备份恢复；
- Rust 测试；
- 对外 API 契约说明。

禁止：
- 修改 Feature UI；
- 修改公共导航；
- 创建第二套任务表；
- 改动 Agent/Build/Acceptance 的本体；
- 修改未分配的共享文件。

交付必须说明是否改动迁移、事务边界、API/错误语义、测试命令与退出码。主 Agent 保留集成、协调共享文件、独立执行和签署验收的责任；子 Agent 自测不等于独立验收。

## C. 子 Agent B：Feature 详情与交互 UI

前置条件：后端契约已冻结且用户另行授权 P2。第一轮不得启动本角色。

目标：
- 在现有 Project Management / Planning Feature 详情中展示关联 Task；
- 新增、解除关联；
- 展示 `implements` / `tests` / `supports`；
- 提供跳转现有 Task 详情的入口；
- 显示无关联、读取失败、保存失败和归档只读状态。

禁止：
- 新建平级需求中心；
- 复制 Task 编辑器；
- 在前端猜测 Feature-Task 关系；
- 修改数据库迁移；
- 使用演示数据填充页面。

交付必须提供关键状态截图、窄窗口、深浅主题、键盘和真实交互证据。

## D. 子 Agent C：测试与质量门禁

目标：
- 编写关系模型测试矩阵；
- 补充 Rust/TS 契约测试；
- 验证跨项目、归档、幂等、删除和并发；
- 验证 UI 状态矩阵；
- 验证文档和架构门禁。

禁止：
- 修改业务逻辑让测试通过；
- 删除失败用例；
- 跳过测试；
- 把历史测试结果当作本轮证据。

交付必须记录测试覆盖、实际执行命令、工作目录、退出码、日志和未覆盖范围。

## E. 主 Agent 独立验收提示词

你不是本轮开发者的自我验收代理。请独立检查：
1. 实际 Git diff；
2. SQL 迁移和备份恢复；
3. API 权限与项目作用域；
4. Feature/Task 关系数据是否真实；
5. 任务/Agent/构建/验收链路是否正确；
6. UI 所有控件是否有真实动作；
7. 深浅主题和窗口尺寸；
8. 错误态、空态、并发和项目切换；
9. 实际执行测试；
10. 文档与代码是否一致。

如果开发 Agent 的报告与源码不一致，以源码和本轮执行证据为准。未通过时给出具体文件、方法、根因、复现步骤和修复任务。

### P2 实施分工与验收口径（冻结）

主负责人冻结 DTO/作用域/导航并协调公共文件所有权。A 负责四个 IPC、TypeScript DTO 与查询隔离；B 负责展开 Feature 的独立区块和候选弹层；C 负责现有 Task 详情、精确功能定位与解绑恢复；D 负责自动化和隔离 Dev 证据。共享文件串行修改；没有现成入口时优先接现有导航事务，不建平行路由事实。不得创建第二套关系存储、改原始优先级、从任务进度推导验收或动全局备份策略。
