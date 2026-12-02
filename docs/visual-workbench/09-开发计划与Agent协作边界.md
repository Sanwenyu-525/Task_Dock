# 09 · 开发计划与 Agent 协作边界

> 文档生命周期：Proposed；先 P0 数据与作用域，再 UI，再资源与 MCP。

## 1. 阶段

| 阶段 | 目标 |
|---|---|
| P0-A | workspaceProjectId 映射、视觉文档 root 归属、业务 links |
| P0-B | 五种 Profile 公共 visuals 模块、无第二项目选择器 |
| P0-C | CollabCenter 对象跳转、旧文档和旧 MCP 兼容 |
| P1-A | 样式/模板/提示词配方 Resource Catalog |
| P1-B | MCP list/get resource 与固定版本创建 |
| P1-C | MCP 受控资产导入、SVG 安全增强 |
| P2 | 自由画布、更多图类型、真实 Model Provider（另行决策） |

## 2. P0-A 数据与作用域

先检查最大 migration、planning_projects.workspace_project_id、collab 旧数据孤儿、项目/计划删除级联和备份路径。再增加 root scope 与 visual links。必须使用 distinct-ID 测试。

### 2.1 实施记录（2026-12-02）

已落地：

- **迁移 122**：`collab_visual_assets` 补 `workspace_project_id` 并按 `planning_projects` 回填；新建 `collab_visual_links`，唯一键 `(document_id,target_kind,target_id,relation)`，关系限定 `related/evidence_for/illustrates/implements`。
- **双 ID 模型**：`VisualDocument/VisualAsset` 同时保留计划容器 `project_id` 与项目根 `workspace_project_id`；旧入口 `create_document(project_id)` 自动反查根，新入口 `create_document_in_workspace(workspace, planningHint)` 校验双 ID 同根。
- **作用域**：根解析要求 `active_plan_id` 非空且属于本根；归档项目可读、写操作统一 `Forbidden`；Agent 授权按 `mcp_agent_grants.project_id = 项目根` 判定。
- **业务 links**：`list/add/remove`，目标白名单 `issue/collab_plan/task/planning_feature/workspace_item`，逐类校验存在且同根；重复关联幂等；删除先校验根再写审计。
- **备份**：`collab_visual_links` 已登记 core/all（restore order 788，依赖 `collab_visual_docs`）。
- 服务方法：`resolve_visual_scope`、`create/get/list_visual_in_workspace`、`visual_links/add/remove`；本轮不新增 IPC 命令，留给 P0-B。

验证：

- `cargo check --lib` exit 0（独立 target，仅既有 warning）。
- `cargo test --test visual_workbench_p0` 4/4 通过（真实内存库、distinct workspace/plan ID）：归档只读、双 ID 与跨计划聚合、links 幂等/跨根拒绝、Agent 根授权。
- 全仓 lib 单测仍被并行任务的测试夹具编译错误阻断（`agent_access`、`resource_cleanup` 等模块的私有字段），未能执行；新增的 5 个单元测试与上述集成测试场景一致。

暂缓：`resource_refs_json`（03 要求与集成负责人确认，尚无结论）、`collab_ai_jobs` 新建时补根列、IPC 注册（P0-B）。

## 3. P0-B 工作空间入口

- `visuals` 在五种 Profile 都注册；
- 使用当前 workspace root；
- 复用现有 Graph/Prototype/Annotation 编辑器；
- 主画布是视觉焦点；
- 项目切换、归档、导航门禁正确。

不得把 CollabPanel 整体挂进工作空间，不得复制 VisualDocument 表。

## 4. P0-C 旧入口兼容

协作中心保留 Issue/Bug/Plan/审批/任务拆解。Issue/Plan 详情保留画布链接。新工作台功能等价前不移除旧 visuals 视图；之后改为兼容跳转，不维护第二编辑器。

## 5. P1 资源目录

先冻结 Schema 和资源 ID → 内置 manifest → Catalog service → Renderer Token → 模板输出 DSL → Prompt Recipe → 文档 resource refs → UI → MCP list/get。不要先做页面再补后端版本。

## 6. Agent 文件所有权

### Agent A：Rust 数据模型、项目作用域与关联
拥有：`collab/schema.rs`、`model.rs`、`actor.rs`、`visual.rs`、`service.rs`、`commands.rs`、`tests.rs`，必要时新建 `visual_links.rs`。不改 MCP 和前端。

### Agent B：工作空间入口与 Visual Workbench UI
拥有：`workspaceProfiles.ts`、`ProjectWorkspacePanel.tsx`、`workspaceModuleIcons.ts`、`CollabPanel.tsx`、`components/visual-workbench/**`、`src/lib/collab.ts` 及前端测试。不改 Rust。

### Agent C：Resource Catalog 后端
拥有新 `collab/visual_resources.rs` 和资源单测；不改 schema.rs（Agent A 负责）、MCP 或前端。共享 mod.rs 需协调串行修改。

### Agent D：MCP
独占 `collab/mcp_tools.rs` 和 MCP 专项测试；不改 schema/visual/service/actor 或前端。

### 集成负责人
冻结接口、协调共享文件、独立检查 diff、集中回归、更新文档和证据。

## 7. 顺序

A 完成后，B 与 C 可在接口冻结后并行；D 等 A/C 服务稳定后实施。共享文件不得并行修改。

## 8. Agent 交付要求

每个 Agent 提交修改文件、方法职责、输入输出、迁移说明、测试文件/命令/退出码、未覆盖场景、兼容与回滚说明。子 Agent 自报不等于最终验收。

## 9. 发布门禁

P0 distinct-ID、旧数据、五 Profile、旧协作闭环、旧 MCP、跨项目授权通过；P1 资源版本、Renderer Token、模板、Prompt Recipe、Agent 和 SVG 安全通过。文档落仓后执行 `npm run docs:check` 与 `npm run docs:check:strict`。
