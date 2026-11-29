# Task Dock 文档模板库

> 文档状态：Proposed
> 文档类型：Template Index
> 责任模块：文档治理 / 模板库
> 维护角色：文档治理维护者
> 最后更新：2026-11-26
> 最后源码核对：未核对
> 核对基准：未核对
> 适用范围：Shared
> 事实依据：`docs/README.md`「工程规则归属」表已登记文档治理规范与本模板索引
> 替代关系：无

本目录存放可复制的文档模板。模板用于统一结构，不意味着每个任务都必须写完整套文档。模板当前为 `Proposed`，随治理规范评审后正式生效。

## 1. 模板清单

| 模板 | 适用场景 | 不适用场景 |
|---|---|---|
| [FEATURE_DOSSIER_TEMPLATE.md](FEATURE_DOSSIER_TEMPLATE.md) | 跨模块、跨端、数据库、权限、安全、复杂业务工作空间、新 Agent 专业能力 | 单个文案、局部样式或低风险小修复 |
| [WORKSPACE_DOMAIN_TEMPLATE.md](WORKSPACE_DOMAIN_TEMPLATE.md) | 开发、游戏、漫剧、小说、通用等专业工作空间的领域文档 | 普通设置页或无独立业务模型的简单页面 |
| [ENGINEERING_TASK_TEMPLATE.md](ENGINEERING_TASK_TEMPLATE.md) | 向开发 Agent 分配明确的实施任务、修复任务或架构治理任务 | 纯讨论、无需执行的知识问答 |

## 2. 使用原则

1. 复制模板到对应专题目录，不直接修改模板原件。
2. 先检查 `docs/README.md` 和目标专题 README，确认文件归属。
3. 只有实际适用的章节才填写；不适用章节写 `N/A` 并简述原因，不要为了填满模板制造内容。
4. 设计阶段没有源码证据时，生命周期标 `Draft` / `Proposed`；实现状态按维度 C 如实填写（`planned` / `in_progress` / `partial` / `implemented` / `blocked` / `unavailable` / `not_applicable`），维度 D 只登记实际存在的证据（未执行就不写 `test_executed`），维度 E 未开展验收写 `NOT_ASSESSED`；不用「待核对」「未验证」「NOT_RUN」等非冻结取值充当状态值。
5. 实施完成后更新同一份专题文档，不为每轮小修复重复创建一套架构文件。
6. 历史验收报告按日期追加，不能覆盖旧报告。
7. ADR 继续使用 `docs/adr/README.md` 中的既有模板，不在本目录复制第二份。
8. 验收报告继续遵循根 `AGENTS.md` 和 `docs/ACCEPTANCE_ROUTING.md`，本目录不再维护一套不同的验收口径。

## 3. 与现有文档的关系

- 全局开发红线、权限、Git 安全和交付规则：根 [AGENTS.md](../../AGENTS.md)。
- 文档目录、按需读取和模块入口：[docs/README.md](../README.md)。
- 文档生命周期、状态定义与质量要求：[DOCUMENTATION_GOVERNANCE.md](../engineering/DOCUMENTATION_GOVERNANCE.md)。
- 架构决策：[docs/adr/](../adr/README.md)。
- 测试策略与证据通道：[TESTING_STRATEGY.md](../engineering/TESTING_STRATEGY.md)、[ACCEPTANCE_ROUTING.md](../ACCEPTANCE_ROUTING.md)。
- 集成构建和正式交付：[INTEGRATION_BUILD.md](../INTEGRATION_BUILD.md)。

## 4. 推荐落地顺序

1. 对重大跨模块功能使用功能档案模板。
2. 对五类专业工作空间逐个使用领域模板，先审计代码再填写。
3. 使用工程任务模板向子 Agent 分配边界清晰的实施任务。
4. 主 Agent 根据源码、测试和运行证据独立验收，并更新专题索引。

## 5. 已登记的总索引入口

- [docs/README.md](../README.md)「工程规则归属」表已经登记「文档治理与模板 → [文档治理规范](../engineering/DOCUMENTATION_GOVERNANCE.md) + [模板索引](README.md)」，模板库不再维护重复的索引待办。
- 模板库自身只登记在本目录与本页，不重复进入 `docs/README.md` 总索引；复制生成的专题文档按治理规范归属各自专题目录。

## 6. 模板统一元数据与状态语义

### 6.1 统一元数据块（10 个核心字段，顺序固定）

三个模板头部必须逐字使用以下字段与顺序；核心字段之后可追加标注为「模板扩展字段」的附加项（如关联文档、关联 ADR、工作空间类型），但不得改动或重排核心字段：

```markdown
> 文档状态：Draft | Proposed | Active | Deprecated | Superseded | Archived
> 文档类型：<Requirement / Architecture / Contract / Plan / Runbook / Feature Dossier / Workspace Domain Specification / Task Sheet / Template Index>
> 责任模块：<模块名称>
> 维护角色：<角色或模块维护者，不写 Agent 实例名>
> 最后更新：YYYY-MM-DD
> 最后源码核对：未核对 / YYYY-MM-DD
> 核对基准：<commit> / 未核对
> 适用范围：Desktop / Mobile / Shared / Agent
> 事实依据：<源码路径、测试、Accepted ADR 或用户确认>
> 替代关系：无 / Supersedes <文档路径>；Superseded by <文档路径>
```

### 6.2 五维状态模型（摘要，定义以治理规范为准）

状态定义的唯一权威是 [DOCUMENTATION_GOVERNANCE.md](../engineering/DOCUMENTATION_GOVERNANCE.md) §4；模板只做摘要，不得自行新增、改名或增删状态值：

| 维度 | 互斥性 | 取值（冻结清单） |
|---|---|---|
| A. 文档生命周期 | 互斥，单值 | Draft / Proposed / Active / Deprecated / Superseded / Archived |
| B. ADR 决策状态 | 互斥，单值 | Proposed / Accepted / Rejected / Superseded（仅属于 `docs/adr/`，本目录不复制第二套 ADR 模板） |
| C. 实现状态 | 互斥，单值 | planned / in_progress / partial / implemented / blocked / unavailable / not_applicable |
| D. 验证证据 | 非互斥，可叠加 | test_covered / test_executed / runtime_verified / release_verified；每类必须记录适用版本、时间、证据路径，`release_verified` 必须关联真实 buildId |
| E. 验收结论 | 互斥，单值 | PASS / CONDITIONAL_PASS / FAIL / BLOCKED / NOT_ASSESSED；必须绑定具体功能、任务轮次或构建版本 |

五维相互独立：`C=implemented` 不得推出 `E=PASS`；verified 类弱证据不得推出 `test_executed` / `release_verified`。

### 6.3 验收权威

- 验收通道与证据标准以 [ACCEPTANCE_ROUTING.md](../ACCEPTANCE_ROUTING.md) 为准：四态结论为通过 / 部分通过 / 不通过 / 证据不足；逐项结果为 PASS / FAIL / BLOCKED / NOT_RUN；`ENVIRONMENT BLOCKED` 单列，不计通过。
- 维度 E 取值与该四态口径的映射**以治理规范 [§4.8](../engineering/DOCUMENTATION_GOVERNANCE.md) 为准**：`PASS` ↔ 通过、`CONDITIONAL_PASS` ↔ 部分通过、`FAIL` ↔ 不通过、`BLOCKED` ↔ 证据不足 / `ENVIRONMENT BLOCKED`、`NOT_ASSESSED` ↔ 尚未开展验收（未执行项 `NOT_RUN`）。`NOT_RUN` 是逐项证据结果，不是维度 E 的取值；模板不另立一套映射。
- 验收报告格式以 [ACCEPTANCE_ROUTING §9](../ACCEPTANCE_ROUTING.md#九验收产物管理) 为准。
- 模板只做摘要并链接上述权威文档，不得重新定义状态值或验收口径；产品目录中的 `implemented / partial / planned / blocked` 与 `verified / unverified` 只是目录展示状态，不作为验收结论。
