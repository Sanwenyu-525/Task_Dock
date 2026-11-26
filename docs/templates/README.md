# Task Dock 文档模板库

> 状态：Proposed（模板可试用，治理规范评审后正式生效）
> 最后更新：2026-11-25

本目录存放可复制的文档模板。模板用于统一结构，不意味着每个任务都必须写完整套文档。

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
4. 设计阶段没有源码证据时，明确标注 `Proposed`、`待核对` 或 `未验证`。
5. 实施完成后更新同一份专题文档，不为每轮小修复重复创建一套架构文件。
6. 历史验收报告按日期追加，不能覆盖旧报告。
7. ADR 继续使用 `docs/adr/README.md` 中的既有模板，不在本目录复制第二份。
8. 验收报告继续遵循根 `AGENTS.md` 和 `docs/ACCEPTANCE_ROUTING.md`，本目录不再维护一套不同的验收口径。

## 3. 与现有文档的关系

- 全局开发红线、权限、Git 安全和交付规则：根 `AGENTS.md`。
- 文档目录、按需读取和模块入口：`docs/README.md`。
- 文档生命周期与质量要求：`docs/engineering/DOCUMENTATION_GOVERNANCE.md`。
- 架构决策：`docs/adr/`。
- 测试策略与证据通道：`docs/engineering/TESTING_STRATEGY.md`、`docs/ACCEPTANCE_ROUTING.md`。
- 集成构建和正式交付：`docs/INTEGRATION_BUILD.md`。

## 4. 推荐落地顺序

1. 对重大跨模块功能使用功能档案模板。
2. 对五类专业工作空间逐个使用领域模板，先审计代码再填写。
3. 使用工程任务模板向子 Agent 分配边界清晰的实施任务。
4. 主 Agent 根据源码、测试和运行证据独立验收，并更新专题索引。

## 5. 建议加入文档总索引

在 `docs/README.md` 的“工程规则归属”表格中增加：

```markdown
| 文档治理与模板 | [文档治理规范](engineering/DOCUMENTATION_GOVERNANCE.md)、[模板索引](templates/README.md) |
```

不要覆盖已有 `docs/README.md` 的其他未提交内容；将这一行合并到现有索引即可。
