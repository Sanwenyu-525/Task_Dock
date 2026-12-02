# Agent 执行任务 01 · P0 Rust 项目作用域与可视化关联

你负责 Visual Workbench 后端 P0 数据与服务改造。必须复用现有 `collab::service::Core`、VisualDocument、版本、资产和审计，不重写协作模块。

## 一、前置调查

先阅读根 `AGENTS.md`、文档包 README、00/02/03/07/08、ADR-0011/0027/0028。开始前检查 git status、目标文件 diff、当前 DB 最大 migration、`planning_projects.workspace_project_id` 数据、项目/计划删除和备份恢复路径。保护用户未提交修改。

本任务只改 Rust 后端数据模型与服务，不改前端和 MCP 注册。

## 二、ID 语义

- `workspaceProjectId` = `workspace_projects.id`
- `planningProjectId` = `planning_projects.id`
- `collabPlanId` = `collab_plans.id`

当前 collab 表 `project_id` 指向 planning_projects；`VisualDocument.planId` 指向 collab_plans。不得混用。

## 三、文件边界

允许：
- `src-tauri/src/collab/schema.rs`
- `model.rs`
- `actor.rs`
- `visual.rs`
- `service.rs`
- `commands.rs`
- `tests.rs`
- 必要时新增 `visual_links.rs`

禁止：
- `mcp_tools.rs`
- `src/workspace/**`
- `src/components/**`

## 四、实现任务

### A. Workspace Scope Resolver
新增明确的 workspace scope resolver，输出 workspace_project_id、planning_project_id、archived。输入只接受 workspace_projects.id。读取 active_plan_id 并验证它是 planning_projects.id，且 `planning_projects.workspace_project_id` 与输入 root 一致。无 active plan 时返回明确错误，不自动取第一个计划。旧接口保留 planningProjectId 兼容，并解析回 root。两个 ID 同时提供必须验证一致。

### B. 数据迁移
读取真实最大 migration version，使用下一编号；不修改旧迁移。为 collab_visual_docs、collab_visual_assets、collab_ai_jobs 增加 workspace_project_id，回填旧数据，报告未映射/孤儿，不伪造归属。增加查询索引。新增 collab_visual_links。FK 删除策略必须先核对级联。resource_refs_json 是否同轮添加按数据模型文档和集成负责人确认。

### C. 关联服务
首批 target_kind：issue、collab_plan、task、planning_feature、workspace_item。每次新增关联必须验证目标存在、同一 workspace root、Actor 权限和关系类型白名单。重复关联幂等。移除 link 不删除目标对象。禁止任意表名和 SQL。

### D. VisualDocument 查询与写入
新工作空间列表按 workspaceProjectId 查询，并聚合同一 root 下所有 planning projects，不能只查询 active plan。单文档读取从文档自身 root 校验。创建时同时保存 legacy planningProjectId 与 workspaceProjectId。collabPlanId 是可选方案关联。

### E. 事务与版本
创建时校验 scope、资源引用、DSL；同事务写文档、v1 快照、links、audit。更新必须 expectedRevision；内容未变化不产生新版本；恢复历史创建新版本；失败整体回滚。

## 五、测试

必须用三个不同 ID 做测试，不得让夹具三者相同。覆盖 root→planning 映射、错误 ID、collabPlan 归属、多 planning project 聚合、跨项目 link 拒绝、重复 link 幂等、Agent grant、归档只读、revision 冲突、事务回滚、迁移孤儿统计、原有 collab 回归。

## 六、交付报告

列出修改文件、migration 编号/DDL、新方法签名、旧接口兼容、测试命令和退出码、未覆盖情况、回滚方案。不得修改 MCP 或 UI 来“顺便完成”其他 Agent 工作。
