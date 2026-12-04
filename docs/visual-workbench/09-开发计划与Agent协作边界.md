# 09 · 开发计划与 Agent 协作边界

> 文档生命周期：Proposed；先 P0 数据与作用域，再 UI，再资源与 MCP。

## 0. 第二轮执行约定（2026-12-04）

本节覆盖以下历史分工，不重做第一轮。A 负责 Rust 图片事务、项目权限与关联；B 负责工作台图片、属性、资源库和分页交互；C 负责 Graph 共同渲染器；D 独占 `mcp_tools.rs`，冻结 Core 后实施。主负责人负责调用注册、服务端分页查询、共享文件串行协调、独立复查、文档和验收。归属冲突先读 Git diff，不覆盖其它工作；不修改 ADR 状态。

下面的阶段履历含 2026-12-02/03 的首次实施与历史验证，仅供核对，不当作本轮结果。[第二轮报告](12-第二轮整改验收报告.md)单独记载。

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

### 3.1 实施记录（2026-12-02）

已落地：

- **IPC**：新增 `collab_visual_scope`、`collab_visual_workspace_create/get/list`、`collab_visual_links`、`collab_visual_link_add/remove`，并在 `lib.rs` 注册；参数只收当前 `workspaceProjectId`（create 可带 planning 提示，后端校验同根）。
- **前端桥接**：`src/lib/collab.ts` 增加同名函数与 `VisualScope/VisualLink` 类型；`VisualDocument/VisualAsset` 增加可选 `workspaceProjectId`，兼容旧夹具。
- **五 Profile 入口**：`visuals` 进入 `WorkspaceModuleId` 与五套模块表；小说归入「项目管理」分组（一级入口仍为 10 个，模块由 19 增至 20），图标使用 `Workflow`。
- **工作空间壳**：`ProjectWorkspacePanel` 把 `visuals` 列为内置模块，按 `project.id` key 挂载 `VisualWorkbenchPanel`，项目切换即重挂，不进入 `CreativeModuleHost`。
- **VisualWorkbenchPanel**：只接收 `workspaceProjectId/projectName`；先 `collab_visual_scope` 解析 root→active plan，再走工作区列表/读取/关联；generation/select/list 三个序号防止 A→B 迟到覆盖。左侧画布列表 + 类型筛选/搜索，中间复用 `VisualViewer`，右侧类型/状态/版本/来源与业务 links 增删；模板库/样式库/提示词配方保持 P1 禁用。面板拆为 `VisualCanvasSidebar` / `VisualPropertiesPanel` / `VisualCreateDialog` / `visual-workbench-model` 四个子文件，主文件只保留状态与作用域编排，均低于 500 行。
- **归档只读**：`scope.archived` 时禁用新建/导入/关联写操作，显示只读条；`VisualViewer` 新增 `readOnly`，隐藏编辑入口、禁用恢复、tab 固定 preview。
- **窄容器**：1120px 以下自动收起属性栏且不留空列；760px 以下压缩画布栏；520px 以下画布栏让位主区，已折叠时保留 34px 竖轨。

验证：

- `cargo check --lib` exit 0（仅既有 warning）。
- `npx vitest run src/workspace/workspaceProfiles.test.ts src/workbench/workspaceModuleIcons.test.ts src/workbench/ProjectWorkspacePanel.nav.test.tsx src/components/visual-workbench/VisualWorkbenchPanel.test.tsx` → 4 files / 116 tests 全通过（`%TEMP%\td-vwb-vitest6.log`）。新增 5 个组件用例覆盖 scope A→B、列表/详情走工作区 API、A→B 迟到响应、归档只读、新建使用 planning hint、links 增删。
- `npm run typecheck`：P0-B 文件无错误；全仓仍有并行任务 `useOutlineEditor.test.tsx` 1 个类型错误与既有 `NavIcons.test.tsx` 未使用变量 1 个，未计入本轮结论（`%TEMP%\td-vwb-tsc5.log`）。
- `node scripts/architecture/size-guard-staged.mjs`：新增文件均 ≤500 行（主面板 424、测试 245、CSS 415）；6 个历史 >500 行文件因必要接线净增长（`lib.rs` +7、`ProjectWorkspacePanel` +11、`workspaceProfiles` +9、测试 +7、`collab/commands.rs` +96、`collab.ts` +73），无新增/跨阈值文件。仓库未启用 pre-commit hook，本项作为债务报告记录（`%TEMP%\td-vwb-size2.log`）。

遗留（进入 P0-C/P1）：

- 资产导入仍复用旧 planning 入口 `collabVisualAssetImport(scope.planningProjectId, …)` 后再走工作区创建，尚无工作区级资产导入 API。
- CollabPanel Issue/Plan 详情到工作空间 `visuals` 的一次性跳转与 `documentId` 定位已在 P0-C 接通。
- 窄容器下被自动隐藏的左右栏没有浮层/抽屉重开入口；P0 先保证主画布不被挤压。


## 4. P0-C 旧入口兼容

协作中心保留 Issue/Bug/Plan/审批/任务拆解。Issue/Plan 详情保留画布链接。新工作台功能等价前不移除旧 visuals 视图；之后改为兼容跳转，不维护第二编辑器。

### 4.1 实施记录（2026-12-03）

已落地：

- **一次性跳转请求**：`useUiStore` 新增 `requestWorkspaceVisualFocus/consumeWorkspaceVisualFocus`，携带 `workspaceProjectId + documentId`，15s TTL；token 模块级单调递增，消费清空后仍不复用。
- **壳层消费**：`WorkbenchShell` 等待项目列表就绪后消费请求，先 `selectProject(root)` 再切 `workspace` 路由，发 `moduleRequest(visuals)`，并把 `documentId` 作为 `visualDocumentRequest` 传给 `ProjectWorkspacePanel`。
- **工作台定位**：`VisualWorkbenchPanel` 等 scope 与首批列表落定后消费 token；文档不在前 100 条时按 ID 直接读取并插入列表，成功/失败都回调壳层清空请求。`selectSeq/generation` 继续防 A→B 迟到覆盖。
- **CollabPanel 入口**：Plan 详情画布 chip 与 Issue 详情 `targetKind=visual` 链接均改为“在工作空间打开”；旧 visuals 列表保留用于兼容旧文档/AI 生成，点击记录发跳转请求，不再内嵌 `VisualViewer`，第二编辑器已移除。
- **失败策略**：计划没有 `workspace_project_id` 时明确报错；壳层切页被未保存草稿阻塞时清空请求并提示，不静默打开其他项目。

验证：

- `npx vitest run src/components/visual-workbench/VisualWorkbenchPanel.test.tsx src/store/useUiStore.test.ts src/workspace/workspaceProfiles.test.ts src/workbench/ProjectWorkspacePanel.nav.test.tsx src/workbench/WorkbenchShell.test.tsx` → 5 files / 172 tests 全通过（`%TEMP%\td-vwc-vitest-final.log`）。新增壳层用例覆盖“请求切项目根 + workspace 路由 + documentId”，store 用例覆盖单次消费与 token 跨消费递增，工作台用例覆盖列表外文档按 ID 打开。
- `tsc --noEmit`：P0-C 文件无错误；仅剩既有 `NavIcons.test.tsx` 未使用变量 1 个（`%TEMP%\td-vwc-tsc-final.log`）。
- `size-guard-staged`：无新增/跨阈值文件；5 个历史 >500 行文件因必要接线净增长（`WorkbenchShell` +41、`CollabPanel` +26、`ProjectWorkspacePanel` +8、`WorkbenchShell.test` +52、`useUiStore` +42），仓库未启用 pre-commit hook，记录为债务（`%TEMP%\td-vwc-size.log`）。
- **Runtime 桌面窗口跳转未执行**，本轮结论限于类型、store 与组件测试。

遗留：

- 旧 visuals 视图仍保留列表、新建/导入与 AI 生成入口；编辑器已移除，后续可整体收敛为单个“打开工作空间”落地页。
- 工作区级资产导入 API 仍未实现，旧导入仍走 planning 资产入口。

## 5. P1 资源目录

先冻结 Schema 和资源 ID → 内置 manifest → Catalog service → Renderer Token → 模板输出 DSL → Prompt Recipe → 文档 resource refs → UI → MCP list/get。不要先做页面再补后端版本。

### 5.1 实施记录（2026-12-03）

已完成 P1 第一阶段（Schema/ID 冻结 + 内置 manifest + 只读 Catalog）：

- **资源模型**：`VisualResourceSummary` / `VisualResource` 使用 camelCase 序列化，包含 `kind/name/version/contentSha256/scope/workspaceProjectId/compatibleKinds/status/tags`；kind 固定为 `style_preset|template|prompt_recipe|component_pack`，scope 固定为 `builtin|global|project`。
- **Built-in manifest**：20 项冻结资源——5 个样式预设、9 个模板、6 个提示词配方；模板内容为真实 GraphContent/ProtoContent，用后端 `normalize_content` 校验；每个资源计算内容 SHA-256，版本统一 `1.0.0`。
- **Catalog**：`visual_resources::list` 支持 kind / compatibleKind / 关键字 / scope 过滤；`get` 缺省当前版本，显式版本不存在返回 `RESOURCE_VERSION_NOT_FOUND`，未知 ID 返回 `RESOURCE_NOT_FOUND`。P1 只返回 builtin；project/global 请求返回空，不伪造资源。
- **IPC/桥接**：新增 `collab_visual_resources_list`、`collab_visual_resource_get`；前端 `src/lib/collabResources.ts` 提供同名类型与函数，不复制 manifest。
- **测试**：6 个 Rust 单测覆盖数量/ID 唯一、模板 normalize、SHA 格式、过滤、显式版本失败、配方契约。

验证：

- `cargo check --lib` exit 0（`%TEMP%\td-p1-check2.log`）。
- `cargo test --lib collab::visual_resources::tests -- --nocapture` → 6/6 通过（`%TEMP%\td-p1-test1.log`）。
- `tsc --noEmit`：`collabResources.ts` 无错误；当时全仓 9 个错误均来自并行小说任务与既有 `NavIcons.test.tsx`（`%TEMP%\td-p1-tsc1.log`）。

尚未实施：资源持久化（自定义 global/project）、`resource_refs_json` 迁移、Renderer Token 执行、资源库 UI、MCP list/get。下一步按 05 的资源优先级继续，不先做页面。


### 5.2 工作空间资源库与只读 MCP（2026-12-03）

- 「工作空间 → 可视化工作台 → 资源库」浏览内置模板、样式、提示词配方，支持搜索和查看固定版本内容。归档项目仍可浏览，不修改画布。
- MCP 新增 `taskdock_collab_list_visual_resources` 与 `taskdock_collab_get_visual_resource`。两端共用同一 Catalog；Agent 读取必须命中工作空间项目根授权。
- 本轮不新增数据库表、不开放外部 Agent 写入。模板创建、样式应用、资源引用持久化与受控资产导入仍未接通。

### 5.3 使用指定模板版本新建画布

- 工作空间资源库在可写项目展示「使用此版本创建画布」。名称可留空，服务端使用模板名称，不覆盖任何已有画布。
- 外部 Agent 使用 `taskdock_collab_create_visual_from_template`。共享模板解析、同根权限校验、归档限制与审计；MCP 必须提供 `requestId`，重试按当前权限复查。
- 本轮记录模板 ID、版本与哈希到现有创建审计，不新增迁移。样式应用和任意资产导入不在此路径开放。

### 5.4 查看画布创建模板

- 「对象与关联 → 创建模板」显示固定模板 ID 与版本；点开可查看创建记录的 SHA-256 和对应模板内容。缺失版本或哈希不符时保留来源指纹，不展示替代内容。归档项目仍可查看。
- MCP 读取单个画布时返回同一份 `templateOrigin`；复用现有画布授权。来源来自事务内写入的创建审计，无需新增迁移。这里不实现样式或提示词的版本绑定。

### 5.5 Renderer Token 与 SVG 样式执行（2026-12-03）

- 新增 `visual_resources/style_tokens.rs`：读取文档 `stylePreset` 的固定版本，把样式预设的受控 token 转成 SVG 背景、节点、连线、字体与圆角；hex 颜色、字体族、数值范围均白名单/夹取。
- `normalize_graph` 保留并校验 `stylePreset`，显式版本不存在返回 `RESOURCE_VERSION_NOT_FOUND`，不静默换最新。
- `render_svg` 拆到 `collab/visual_render.rs`，`visual.rs` 保持 `pub use` 兼容旧调用；无样式引用时使用旧默认，未知/非法引用直接失败，不白屏。
- 本轮只执行文档内嵌的样式引用；`VisualDocument` 独立资源引用字段与版本快照仍属后续迁移。

验证：

- `cargo check --lib` exit 0（`%TEMP%\td-p1-token-check5.log`，拆分后）。
- `cargo test --lib collab::visual_resources:: -- --nocapture` → 12/12 通过（`%TEMP%\td-p1-token-test-all3.log`，拆分前）。
- `cargo test --test visual_style_tokens -- --nocapture` → 3/3 通过（`%TEMP%\td-p1-token-it3.log`，拆分前）。
- 拆分后单测复跑受共享 `target` 目录锁阻塞，未执行；不以拆分前结果冒充。

本轮未涉及：资源引用落库与版本快照、自定义 global/project 资源、模板输出 DSL、样式应用 UI。
### 5.6 应用固定样式版本（2026-12-03）

- 新增 `style_apply` 服务与 `collab_visual_apply_style` IPC：输入样式 ID、固定版本与 `expectedRevision`，只允许图类画布，且必须与样式 `compatibleKinds` 匹配。
- 应用时把 `{id,version,sha256}` 写入 `sourceContent.stylePreset`，再走统一更新事务；权限、归档、revision 冲突和版本快照沿用 `update_document`，不新增字段或迁移。
- 显式缺失版本返回 `RESOURCE_VERSION_NOT_FOUND`，不会自动替换最新；样式 token 由 `visual_render` 在执行时解析。

验证（共享工作树存在并行未提交编译错误，以下在独立 HEAD 副本执行）：

- `cargo check --lib` exit 0（`%TEMP%\td-style-ipc-check2.log`）。
- `cargo test --test visual_style_apply` → 2/2 通过（`%TEMP%\td-style-current-it2.log`），覆盖固定版本写入与版本快照、错误版本不产生新版本。
- 共享工作树 `cargo check` 被并行 `shelf/group_delivery.rs`、`notes/store.rs` 等未提交代码阻断，未记为本轮失败。

下一步：前端样式选择入口与资源引用落库；本轮不修改现有资源库页面。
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

### 6.1 第三轮：写入串行与验证

主负责人先冻结会话、资产和导航契约。A：Rust 资产/安全；B：真实编辑器会话、守卫、版本及导出；C：渲染样式合同和资源固定哈希；D：业务导航和布局。`GraphEditor`、`VisualViewer`、`VisualWorkbenchPanel`、`visual.rs`、`service.rs` 由明确单一写者按窗口交接，不机械拆分。按 P0 草稿保护和资产安全优先，最后集中执行自动化与 Windows Dev，报告独立于第二轮；ADR-0029 保持 Proposed，不重做第二轮已交付能力。


### 6.2 第三轮遗留：最小修复

导航根因：WorkbenchHost 分支需要项目选择能力，而当前 Visual 路径未提供。复用现有项目管理导航及现有编辑守卫；保持工作空间、规划计划、Feature ID 和返回的原 documentId，错误有反馈。本项目不重复切换。

侧栏根因：按 ID 定位只改变中心 selected；未分页到的目标在侧栏不可见。临时定位行只随当前目标及项目存在，页内去重，不改变服务端 total 或搜索/筛选；过时请求不得覆盖当前选择。

先冻结 03/07/08/09 契约，再按归属修改：导航与列表同一写者，Rust 资产独立写者，集成负责人复核及归档。ADR-0029 保持 Proposed；不重做编辑会话、替换事务、Renderer、分页服务或 Visual Links。

## 7. 顺序

A 完成后，B 与 C 可在接口冻结后并行；D 等 A/C 服务稳定后实施。共享文件不得并行修改。

## 8. Agent 交付要求

每个 Agent 提交修改文件、方法职责、输入输出、迁移说明、测试文件/命令/退出码、未覆盖场景、兼容与回滚说明。子 Agent 自报不等于最终验收。

## 9. 发布门禁

P0 distinct-ID、旧数据、五 Profile、旧协作闭环、旧 MCP、跨项目授权通过；P1 资源版本、Renderer Token、模板、Prompt Recipe、Agent 和 SVG 安全通过。文档落仓后执行 `npm run docs:check` 与 `npm run docs:check:strict`。
