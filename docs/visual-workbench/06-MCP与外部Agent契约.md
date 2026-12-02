# 06 · MCP 与外部 Agent 契约

> 文档生命周期：Proposed；Agent 负责理解和创作，Task Dock 负责上下文、规范、校验、持久化、渲染和审计。

## 1. 当前 MCP

当前 `src-tauri/src/collab/mcp_tools.rs` 已有：
- `taskdock_collab_create_visualization`
- `taskdock_collab_generate_visualization`
- `taskdock_collab_create_prototype`
- `taskdock_collab_modify_visualization`
- `taskdock_collab_patch_prototype`
- `taskdock_collab_get_visualization`
- `taskdock_collab_list_visualizations`
- `taskdock_collab_visual_versions`
- `taskdock_collab_compare_visual_versions`

旧工具 `project_id` 语义为 `planning_projects.id`，不是 workspace root。

## 2. 向后兼容

- 旧工具继续工作；
- 旧 `project_id` 明确为 legacy `planningProjectId`；
- 新工具/参数使用 `workspace_project_id`；
- 同时提供时后端验证映射一致；
- 不允许只改参数说明而不改服务端校验。

## 3. 资源查询工具

建议：
- `taskdock_collab_list_visual_resources`
- `taskdock_collab_get_visual_resource`

List 输入示例：

```json
{
  "workspace_project_id":"wp_...",
  "kind":"style_preset",
  "compatible_kind":"architecture",
  "scope":"all",
  "search":"blueprint",
  "page":1,
  "page_size":50
}
```

Get 输入：

```json
{"resource_id":"taskdock-blueprint","version":"1.0.0"}
```

返回完整资源内容、Schema 版本、hash 和兼容范围。项目资源必须按 grant 隔离；不返回密钥、绝对路径或内部文件系统结构。

## 4. 创建工具扩展

建议扩展现有工具或在无法保持 Schema 兼容时增加 v2：

```json
{
  "workspace_project_id":"wp_...",
  "kind":"architecture",
  "title":"登录功能调用链",
  "description":"从 UI 到服务层的数据流",
  "source_format":"json",
  "source_content":"{\"nodes\":[],\"edges\":[],\"layout\":{\"direction\":\"LR\"}}",
  "resource_refs":{
    "template":{"id":"agent-call-chain","version":"1.0.0"},
    "style_preset":{"id":"taskdock-blueprint","version":"1.0.0"},
    "prompt_recipe":{"id":"agent-call-chain-visual","version":"1.0.0"}
  },
  "related_entities":[
    {"kind":"issue","id":"ci_...","relation":"illustrates"}
  ],
  "change_summary":"首次生成"
}
```

服务端返回 documentId、workspaceProjectId、legacyPlanningProjectId、version、revision、resourceRefs、links 和 warnings。

## 5. 关联对象白名单

首批：
- issue
- collab_plan
- task
- planning_feature
- workspace_item

服务端按 kind 走固定适配器，验证存在、同一 workspace root、权限和关系类型。禁止任意表名、SQL 或 target_kind。

## 6. 受控资产导入

当前 IPC 有 `collab_visual_asset_import`，当前 MCP 工具列表未发现同等导入工具。建议新增 `taskdock_collab_import_visual_asset`，仅允许已授权项目根内的相对路径：
- 拒绝绝对路径、`..`、符号链接逃逸；
- 校验扩展名、MIME 和大小；
- 复制到应用管理目录；
- SHA-256 去重；
- 不接受任意 URL；
- 日志不写 base64 或绝对路径；
- 返回 assetId 和元数据。

项目根外文件必须通过单独授权，不得默认开放 Downloads/Desktop。

## 7. Agent 推荐流程

```text
get_project_context(workspaceProjectId)
→ list_visual_resources
→ get_visual_resource(id, version)
→ inspect issue/plan/task
→ own model generates structured DSL
→ validate payload
→ create_visualization(workspaceProjectId, payload)
→ get_visualization(documentId)
→ report documentId/version/revision/warnings
```

Agent 不应把当前本地 `generate_visualization` 规则生成器描述成真实模型。

## 8. 修改

先 get_visualization 读取 revision；提交 expectedRevision；原型优先 Patch；每次提供 change_summary；冲突时重读后再决定，不自动覆盖用户修改。

## 9. 权限

沿用 Actor/Capability/grant：读要求 VisualRead，写要求 VisualWrite 或现有对应写权限；Agent 必须有项目 grant；审批仍只允许 UI Actor。请求体 actor/source 不可信。

## 10. 错误码建议

`PROJECT_SCOPE_INVALID`、`PROJECT_FORBIDDEN`、`PLAN_SCOPE_MISMATCH`、`RELATED_ENTITY_NOT_FOUND`、`RELATED_ENTITY_SCOPE_MISMATCH`、`RESOURCE_NOT_FOUND`、`RESOURCE_VERSION_NOT_FOUND`、`RESOURCE_INCOMPATIBLE`、`VISUAL_SCHEMA_INVALID`、`ASSET_TYPE_UNSUPPORTED`、`ASSET_TOO_LARGE`、`REVISION_CONFLICT`、`PROVIDER_UNAVAILABLE`。

错误不得泄露其他项目是否存在、绝对路径、密钥或内部堆栈。
