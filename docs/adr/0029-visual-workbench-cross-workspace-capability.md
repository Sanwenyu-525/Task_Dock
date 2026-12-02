# ADR-0029：可视化工作台作为跨工作空间公共能力

| 项目 | 内容 |
|---|---|
| 状态 | Proposed（等待用户确认） |
| 日期 | 2026-12-02 |
| 范围 | 可视化归属、工作空间入口、协作中心职责、资源目录、Agent 接入 |
| 关联 | ADR-0010、ADR-0011、ADR-0027、ADR-0028 |
| 替代关系 | 不替代 ADR-0027；补充其公共工作空间能力边界 |
| 实现状态 | 现有引擎 partial；公共模块 planned |
| 验收状态 | NOT_ASSESSED |

## 1. 背景

`collab` 已实现可视化文档、图表/原型编辑、版本、资产和 MCP 创建。当前可视化仍嵌入 `CollabPanel`，而 CollabPanel 有自己的规划项目选择器。

ADR-0027 已确认项目生命周期入口收敛到工作空间，roadmap 保留系统级内置路线图和协作中心。项目中枢 UI 退役不应导致可视化能力退役。

用户还需要外部 Agent 复用 Task Dock 内置样式、模板和提示词配方。

## 2. 决策

### 2.1 建立 Visual Workbench
可视化作为所有 Profile 共用的 `visuals` 公共模块。复用现有 VisualDocument、版本、资产、Renderer 和 Core，不建立第二套文档事实源。

### 2.2 协作中心保留，但不拥有独立可视化编辑器
协作中心负责需求、Bug、方案、审批、任务拆解和证据；Visual Workbench 负责画布、图表、原型、标注、模板、样式、提示词、版本和导出。协作中心通过对象链接打开工作台。

### 2.3 明确三种身份
- workspaceProjectId = workspace_projects.id；
- planningProjectId = planning_projects.id（旧 collab `project_id` 兼容语义）；
- collabPlanId = collab_plans.id（解决方案对象）。

新接口必须显式命名；旧接口保留原语义并标记 legacy。

### 2.4 多对象关联
新增 Visual Link 服务，首批支持 Issue/Bug、Collab Plan、Task、Planning Feature、Workspace Item。现有 VisualDocument.planId 继续兼容，但不代替多对象关联。

### 2.5 Resource Catalog
资源分为 Style Preset、Template、Prompt Recipe、Component Pack。资源具有稳定 ID、版本、Schema 版本和 hash；文档保存使用过的版本；Built-in 不可被项目覆盖。

### 2.6 Agent 创作
Agent 用自己的模型生成结构化 DSL；Task Dock 负责资源查询、项目权限、Schema、Renderer、版本和审计。默认不执行 Agent HTML/JS；原始 SVG 必须独立 Sanitizer 后才能作为静态资产。

## 3. 备选方案

A. 只保留 CollabPanel 可视化：拒绝，工作空间无法自然复用且保留独立项目选择器。  
B. 整个 CollabPanel 迁入工作空间：拒绝，与 ADR-0027 系统级协作入口冲突。  
C. 新建独立 Canvas 表和引擎：拒绝，复制已有文档、版本、资产和 Renderer。  
D. 只靠 Prompt 统一风格：拒绝，无法保证 Token 执行和历史复现。

## 4. 后果

优点：复用已有投资、五种 Profile 共享、Agent/人工统一、资源版本可追溯、业务关联清晰。

代价：新增 root scope、旧 planningProjectId 兼容、CollabPanel 导航迁移、资源版本与 Renderer Token 适配、安全测试增加。

## 5. 迁移原则

先审计数据和 FK；追加迁移；保留旧 MCP；新旧 ID 同时传入必须校验一致；新 UI 功能等价前不删旧入口；历史版本和资产不丢失；不批准任意 HTML/JS 或未清洗 SVG 执行。

## 6. 验收

五种 Profile 可打开；distinct-ID 测试通过；多 planning project 聚合正确；Issue/Bug/Plan/Task 直接关联；旧 MCP 兼容；跨项目授权通过；资源版本可复现；SVG/原型安全测试通过。

## 7. 回滚

若旧文档不可读、作用域错误、跨项目泄漏、版本/资产丢失、旧 MCP 不兼容或出现脚本执行风险，暂停新入口。优先关闭新 UI 并保留追加迁移，不删除历史数据。
