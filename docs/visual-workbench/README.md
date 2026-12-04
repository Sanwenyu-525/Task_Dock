# Task Dock · 可视化工作台（Visual Workbench）工程文档体系

> 文档治理：方案与 ADR-0029 仍为 Proposed；实现与验收按专题报告分别记录。
> 第二轮源码起点：2026-12-04，`main / 02746a29171abef08c15fdfe4ff0184316e2537a` + 本机共享工作树。
> 验证状态、原始日志、截图和未验证项见[第二轮整改验收报告](12-第二轮整改验收报告.md)；不沿用历史 PASS。

## 1. 目标

把已有 `collab` 可视化能力演进为跨工作空间、跨入口、可复用、可审计的 Visual Workbench：

- 用户可以创建、编辑、组织和复用画布；
- 外部 Agent 可以查询 Task Dock 的模板、样式和提示词配方，再用自己的模型生成结构化内容；
- Task Dock 负责项目归属、Schema 校验、Renderer、版本、资源引用、权限和审计；
- 可视化文档可以关联需求、Bug、方案、任务及后续专业领域对象；
- 项目中枢 UI 退役不影响可视化数据和服务。

## 2. 当前源码主线

- 五种 Profile 已接入同一个公共 `visuals` 模块；协作中心保留需求、Bug、方案和证据流程，并可跳到对应画布。
- 不新建引擎。工作空间入口持有 `workspaceProjectId`，旧协作数据仍使用 `planningProjectId`；`VisualDocument.planId` 是协作方案 ID。
- Rust `collab` Core 集中处理作用域、文档、版本、资源、关联与审计。桌面与 MCP 不各造一套实现。
- 内置目录包含 20 项模板、样式和提示词资源；Component Pack 无内容，不以占位假装上线。
- [00 事实基线](00-现状审计与事实基线.md)区分只读初稿与当前实现；[03 模型](03-数据模型与迁移契约.md)、[06 MCP 契约](06-MCP与外部Agent契约.md)说明兼容边界。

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
| [12-第二轮整改验收报告.md](12-第二轮整改验收报告.md) | 本轮命令、退出码、证据与遗留事项 |
| [13-第三轮整改验收报告.md](13-第三轮整改验收报告.md) | 第三轮核心整改：编辑会话、图片事务、安全与渲染 |
| [14-第三轮验收遗留问题复验-20261204.md](14-第三轮验收遗留问题复验-20261204.md) | 遗留复验：Feature 导航、外部定位、资产完整性与归档引用；另记预算、样式与索引收尾 |
| agent-prompts/ | 四份明确文件边界的执行提示词 |

第 13 号记录第三轮核心整改，证据见 [`evidence/round3-20261204/`](evidence/round3-20261204/current-native-final-console.log)；第 14 号只补充遗留问题证据，历史复验日志（含首跑失败）见 [`evidence/round3-followup-20261204/`](evidence/round3-followup-20261204/independent-vitest-initial.log)。本次收尾结果在第 14 号中另列，不沿用历史通过结论。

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

评审产品：README → 00 → 01 → [ADR-0029](../adr/0029-visual-workbench-cross-workspace-capability.md)。
评审架构/数据：00 → 02 → 03 → 04 → 07。  
Agent 接入：03 → 05 → 06 → 07。  
开始实施：09 → 对应 Agent Prompt → 08。

Proposed 文档不能作为已批准实现依据；历史测试报告不能冒充本轮测试。

## 公共图谱画布

[ADR-0030 与画布专题](../graph-canvas/README.md)：GraphEditor 复用视口/坐标基础设施；节点和边编辑、撤销、草稿、保存和导出仍归 Visual Workbench。
