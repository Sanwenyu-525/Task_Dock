# Agent 执行任务 03 · P1 Visual Resource Catalog

你负责 Visual Resource Catalog 后端资源解析与版本服务。资源类型为 Style Preset、Template、Prompt Recipe、Component Pack。

## 一、前置

阅读根 `AGENTS.md`、05/03/04/06/07。检查 Git 状态、数据库迁移和 Agent A 的接口。保护其他 Agent 的文件。

## 二、文件边界

拥有：
- 新增 `src-tauri/src/collab/visual_resources.rs`
- 资源服务单测
- 内置资源 JSON/manifest（先确认仓库资源目录规范）

不拥有：
- `schema.rs`（Agent A）
- `mcp_tools.rs`（Agent D）
- 前端 UI
- 现有 `visual.rs` 主文档持久化

共享 `mod.rs` 需协调串行修改，不得并行覆盖。

## 三、资源契约

每个资源有稳定 id、kind、name/description、version、schemaVersion、contentSha256、compatibleKinds、scope、status、content。

实现 list、get exact version、validate、resolve refs、hash 校验、compatibility check、scope filtering。

解析优先级：显式资源版本 → 项目资源 → 全局资源 → Built-in → 明确默认值。显式版本不存在必须报错，不能静默换最新。

## 四、Built-in 第一批

Styles：
- taskdock-default
- taskdock-blueprint
- minimal-monochrome
- dark-technical
- product-design

Templates：
- feature-delivery-flow
- bug-diagnosis
- system-architecture
- c4-container
- data-flow-basic
- agent-call-chain
- user-journey
- product-dashboard-wireframe
- form-workflow-prototype

Prompt Recipes：
- feature-visualization
- bug-diagnosis-visual
- system-architecture-visual
- dataflow-visual
- agent-call-chain-visual
- product-prototype-visual

每个资源必须有真实内容、可预览和 Schema 校验，不只提供名字。

## 五、约束

Style Preset 只能定义白名单 Token，不接受任意 CSS/HTML/JS。旧文档无样式引用时保持旧默认行为。模板必须提供真实 sourceContent，生成后调用现有 normalize_content。Prompt Recipe 只提供静态指令，不执行工具、不运行 MCP、不写业务数据，不得复用 capability_recipes 执行器。

## 六、版本

发布版本不可变；自定义修改生成新版本；每版 SHA-256；Built-in 随应用发布；历史文档按原版本渲染；deprecated 历史可读但新建受限；disabled 不可新引用。

## 七、测试

覆盖 hash、ID 唯一、版本不可覆盖、scope 隔离、不存在版本、不兼容 kind、malformed JSON、非法 CSS/URL/script、模板 DSL normalize、Prompt Recipe 无副作用、Built-in 不可覆盖。

交付资源位置、服务 API、版本规则、测试命令和结果。不要改 MCP 和前端 UI。
