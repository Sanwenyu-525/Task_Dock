# Task Dock · 可视化工作台（Visual Workbench）工程文档体系

> 文档生命周期：Proposed；版本：0.1；最后源码核对：2026-12-02  
> 核对基准：main / ed7affe + 当前工作树（dirty）  
> 落仓核对：main / d3bbf5d + 当前工作树（ed7affe 之后 3 个提交均未触及 `collab`/可视化代码，00 的事实基线仍适用）  
> 实现状态：现有可视化引擎 partial；公共工作空间入口 planned；资源库 planned  
> 验收状态：NOT_ASSESSED（本轮只读调查与文档编制，未执行测试）

## 1. 目标

把已有 `collab` 可视化能力演进为跨工作空间、跨入口、可复用、可审计的 Visual Workbench：

- 用户可以创建、编辑、组织和复用画布；
- 外部 Agent 可以查询 Task Dock 的模板、样式和提示词配方，再用自己的模型生成结构化内容；
- Task Dock 负责项目归属、Schema 校验、Renderer、版本、资源引用、权限和审计；
- 可视化文档可以关联需求、Bug、方案、任务及后续专业领域对象；
- 项目中枢 UI 退役不影响可视化数据和服务。

## 2. 本轮源码事实

- 项目中枢 UI 退役方向已由 ADR-0027 Accepted。
- `PlanningCenterPanel` 当前只保留内置路线图和独立协作中心。
- `CollabPanel` 当前仍包含需求、Bug、方案、可视化四类视图，并自行调用 `planningListProjects()` 维护项目选择器。
- 可视化前端位于 `src/components/collab/`，IPC 类型桥位于 `src/lib/collab.ts`，Rust 领域服务位于 `src-tauri/src/collab/`。
- 数据库已有可视化文档、版本和资产持久化（collab v77/v85 等迁移）。
- 当前 collab 表的 `project_id` 指向 `planning_projects.id`，不是 `workspace_projects.id`。
- `VisualDocument.planId` 指向 `collab_plans.id`，与 ADR-0027 所称的 planning Plan ID 不是同一个概念。
- MCP 已有可视化创建、规则生成、修改、原型 Patch、读取、列表和版本工具。
- 当前本地生成 Provider 是规则生成，不是真正模型 Provider；图片 Provider 不可用时必须明确失败。
- 当前图表可导出 SVG；原始 SVG 并不是当前可确认的可编辑图形源格式。
- 本轮未修改源码，未执行构建、测试或 UI 验收。

## 3. 文档目录

| 文件 | 唯一职责 |
|---|---|
| 00-现状审计与事实基线.md | 当前代码事实、实体 ID、缺口 |
| 01-产品定位与信息架构.md | 产品目标、场景、入口、页面结构 |
| 02-引擎与工作空间集成架构.md | 模块边界、调用链、旧入口迁移 |
| 03-数据模型与迁移契约.md | 数据模型、关系表、迁移和兼容 |
| 04-Visual-DSL-Renderer与SVG规范.md | DSL、Schema、Renderer、SVG |
| 05-资源库模板样式提示词规范.md | 样式、模板、提示词资源与版本 |
| 06-MCP与外部Agent契约.md | MCP 工具、Agent 工作流、权限 |
| 07-安全版本并发与数据生命周期.md | 安全、版本、审计、备份 |
| 08-测试与验收标准.md | 自动化测试和验收矩阵 |
| 09-开发计划与Agent协作边界.md | 阶段、依赖、文件所有权 |
| [ADR-0029](../adr/0029-visual-workbench-cross-workspace-capability.md) | Proposed 架构决策（正文位于 `docs/adr`，不在本目录重复） |
| 11-文档接入与维护说明.md | 如何并入长期文档体系 |
| agent-prompts/ | 四份明确文件边界的执行提示词 |

## 4. 核心架构结论

1. `workspace_projects.id` 是工作空间项目根身份。
2. `planning_projects.id` 是旧协作数据使用的规划项目身份；其 `workspace_project_id` 指向项目根。
3. `collab_plans.id` 是协作中心的解决方案对象身份。
4. 三者不得用模糊的 `projectId` / `planId` 互相传递。
5. Visual Workbench 是工作空间公共模块，不属于某个 Profile 的专业模块，也不属于项目管理模块。
6. 协作中心继续负责需求、Bug、方案、审批和任务拆解；可视化编辑与资源管理由 Visual Workbench 负责。
7. 复用现有 `collab` Core、文档、版本、资产和 MCP；不重写渲染引擎。
8. Agent 生成结构化 DSL，Task Dock 校验并渲染；不执行 Agent 提供的 HTML/JS。
9. 模板、样式和提示词配方必须有稳定 ID、版本和内容哈希。
10. 新 ADR-0029 先保持 Proposed，用户确认后才可转 Accepted。

## 5. 阅读顺序

评审产品：README → 00 → 01 → 10。  
评审架构/数据：00 → 02 → 03 → 04 → 07。  
Agent 接入：03 → 05 → 06 → 07。  
开始实施：09 → 对应 Agent Prompt → 08。

Proposed 文档不能作为已批准实现依据；历史测试报告不能冒充本轮测试。
