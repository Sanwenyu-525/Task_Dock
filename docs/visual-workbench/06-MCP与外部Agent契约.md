# 06 · MCP 与外部 Agent 契约

> 文档生命周期：Proposed；Agent 负责理解和创作，Task Dock 负责上下文、规范、校验、持久化、渲染和审计。

## 0. 第二轮接口与验证范围

根级通用创建、Visual Link 新增/删除及受控图片导入按独立写工具接入，共用 Core，不直接执行 SQL。具体工具名、请求参数和重放规则见本文件的接口记录及[第二轮整改验收报告](12-第二轮整改验收报告.md)。旧工具继续保留；新增路径不接收 Agent 提供的本机路径。Agent 文档跨根和不存在的响应须不可区分；本机 UI 提示仍按上下文区分。

### 0.1 根级写接口

| Tool | 特有输入 | 返回 |
|---|---|---|
| `taskdock_collab_create_workspace_visualization` | `title, kind, source_content`；可选 `description/source_format`，默认 JSON；可编辑图、原型及受验证的 diff 按服务端白名单 | `VisualDocument` 初始版本/修订 1；默认选根项目的活动规划计划 |
| `taskdock_collab_add_visual_link` | `document_id, expected_revision, target_kind, target_id`；可选 `relation`，默认 `related` | 新增或已存在的 `VisualLink` |
| `taskdock_collab_remove_visual_link` | `document_id, expected_revision, link_id` | 已删除的 `VisualLink` 基础记录，不附加当前目标摘要 |
| `taskdock_collab_import_visual_asset` | `title, kind, filename, content_base64`；可选 `description`；只接受静态图或 Bug 标注 | 文档初始版本/修订 1，源内容含受控 `assetId` 和真实尺寸 |

以上四项均必填 `workspace_project_id` 与 `requestId`（1–128 字符）；重放校验 grant、项目/文档归属与归档状态，不同负载不能复用请求 ID。关联操作比较文档修订号，独立维护关联和审计，不凭空增加文档版本。导入只接受 Base64 图片字节（解码后 ≤160 KiB）及普通文件名，不接受 Agent 本机路径或 URL；不返回本机路径和原图内容。固定模板创建沿用显式版本参数，不添加隐式「最新版」。本机 UI 使用独立的可信路径 IPC。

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

已接入工作空间可视化资源库，桌面和 Agent 共用同一内置 Catalog：
- `taskdock_collab_list_visual_resources`：筛选和分页资源摘要，响应含 `items/total/page/pageSize`。
- `taskdock_collab_get_visual_resource`：读取指定资源的内容、版本和 SHA-256。显式版本不存在不回退。

两个工具均为只读，要求传工作空间项目根 ID 并命中项目授权。当前只有内置资源，`all` 包含内置资源，`global` 和 `project` 返回空列表。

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
{"workspace_project_id":"wp_...","resource_id":"taskdock-blueprint","version":"1.0.0"}
```

返回完整资源内容、固定资源版本、内容哈希和兼容范围。项目根无权访问与不存在采用相同拒绝结果；不返回密钥、绝对路径或内部文件系统结构。

## 4. 创建工具扩展

固定模板路径已接入：`taskdock_collab_create_visual_from_template`（`workspace_project_id`、`template_id`、`version`、可选 `title`、必填 `requestId`）。它只从 Catalog 读取模板内容，不接收调用方提供的画布正文，也不覆盖已有画布。要求项目写入权限与项目根授权；归档不可创建，重试会重新校验权限。响应含 `document` 和 `template`，模板 ID、版本、内容哈希随新画布一并记入审计。桌面资源库使用相同服务。

从模板创建的画布在 `taskdock_collab_get_visualization` 响应中另含 `templateOrigin: { id, version, sha256 }`。该字段是创建来源，不代表画布现有内容仍等于模板；读取仍需原有项目权限。Agent 可用项目根和该 `id`、`version` 调用 `taskdock_collab_get_visual_resource`，将返回的 `contentSha256` 与来源记录比对。版本缺失或哈希不一致都不可回退到最新版。没有模板来源时不返回此字段。

下列单调用组合模板、样式、配方和关联的批量设计仍为历史提案，不等于已实现的独立写工具：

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
