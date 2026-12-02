# Agent 执行任务 04 · P1 MCP 外部 Agent 接入

你负责将 Visual Workbench 资源目录和新项目作用域契约暴露给外部 Agent，必须复用 `collab::service::Core` 和现有 MCP 授权体系。

## 一、前置

阅读根 `AGENTS.md`、06/03/05/07、ADR-0028。检查 Agent A/C 接口状态、Git Diff、当前工具 Schema 和测试位置。

## 二、文件边界

独占：
- `src-tauri/src/collab/mcp_tools.rs`
- MCP 专项测试文件（先调查，避免与 Agent A 同改 tests.rs）
- 必要的 MCP 注册测试

不修改 schema.rs、visual.rs、service.rs、actor.rs、前端。

## 三、工具

新增：
- `taskdock_collab_list_visual_resources`
- `taskdock_collab_get_visual_resource`

扩展或新增：
- workspaceProjectId 创建 VisualDocument；
- resource refs 固定版本；
- related_entities 多对象关联；
- 受控资产导入（仅后端接口完成后注册）。

旧工具保持兼容，旧 `project_id` 仍为 planningProjectId。

## 四、参数与权限

workspace_project_id 必须是 workspace_projects.id；project_id 只作为 legacy planningProjectId；两者同时传入必须映射同 root。资源 ID/version 精确存在。related_entities kind 白名单且目标同 root。服务端推导 Actor，不接受请求体 actor/source。

每次调用检查 grant。读写 capability 分离；审批工具不得开放给 Agent；跨项目错误不得泄露对象是否存在。

## 五、资产导入

只有后端安全导入接口已完成时才注册。只允许授权项目根下相对路径；拒绝绝对路径、`..`、symlink 逃逸；校验扩展名/MIME/大小；复制到 app-managed 目录；SHA-256 去重；不接受任意 URL；日志不写 base64/绝对路径。

## 六、返回值

返回 workspaceProjectId、legacyPlanningProjectId、documentId、version、revision、resourceRefs、links 和 warnings。禁止返回用户绝对路径、图片 base64、API Key、内部堆栈或其他项目资源。

## 七、测试

旧 Agent 兼容；新 workspaceProjectId 成功；ID 不一致拒绝；未授权 Agent 拒绝；只读 Agent 写入拒绝；资源列表和 exact version；跨项目关联拒绝；revision 冲突；Provider 描述如实说明本地规则生成非模型；审批仍不可调用。

交付每个工具名称、描述、Schema、权限、调用 Core 方法、错误码、测试命令和退出码。不得只报告工具注册成功，必须证明授权和数据隔离。
