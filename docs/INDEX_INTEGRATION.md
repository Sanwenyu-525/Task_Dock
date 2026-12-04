# 文档索引接入说明（不覆盖现有文档）

> 文档状态：Proposed
> 文档类型：Documentation Integration
> 责任模块：Architecture Governance
> 最后更新：2026-12-03
> 核对基准：`82ca810` + 当前未提交工作树（任务期间并发 checkpoint 至 `696480f`）
> 实现状态：implemented（P1–P6 已实现并有定向自动化；P7 运行态未验收）
> 验证证据：`docs/acceptance/collection-notes-v2-2026-12-03/report.md`（第二轮修复与独立验收；运行态未执行）
> 验收结论：CONDITIONAL_PASS（自动化层通过；运行态未验证）

## 1. 接入原则

当前 `docs/README.md`、`docs/collection/README.md`、`docs/notes/README.md`、`docs/shelf/README.md` 均存在未提交修改或长期内容。

本包不提供整文件替换版本。合并时必须先读目标文件最新内容、查看该文件 `git diff`、保留其他 Agent 已有修改，只追加链接和必要摘要，运行 docs check，并由主 Agent 独立检查链接与状态。

## 2. 建议接入位置

### `docs/README.md`

在“收集与暂存”行后追加：
- `collection/CONTENT_FLOW_V2.md`
- `shelf/GROUPS_AND_DRAG.md`
- `shelf/GROUP_DELIVERY.md`
- `collection/FOCUS_MODE.md`
- `collection/BATCH_OPERATIONS.md`
- `collection/CAPTURE_TO_NOTE_APPEND.md`
- `notes/CATEGORIES_AND_TAGS.md`
- `notes/SHELF_REFERENCES.md`

说明这些文档为 Proposed 目标设计，不改变现有模块当前实现状态。

### `docs/collection/README.md`

新增“V2 Proposed 目标设计”小节，链接总体架构、Focus Mode、Batch Operations、Capture → Note append、Data migration、UI spec、Implementation plan、Testing acceptance。

不要把现有“批量操作未实现”改写成已实现。

### `docs/shelf/README.md`

新增“目标设计（Proposed）”入口：
- `GROUPS_AND_DRAG.md`
- `GROUP_DELIVERY.md`

不要把现有分组筛选、拖拽垃圾桶、文件操作报告改写为新分区系统已完成。

### `docs/notes/README.md`

新增“目标设计（Proposed）”入口：
- `CATEGORIES_AND_TAGS.md`
- `SHELF_REFERENCES.md`
- `../collection/CAPTURE_TO_NOTE_APPEND.md`

不要删除现有“标签/分类/附件/笔记链接尚未实施”的事实说明。

## 3. ADR

本包不分配 ADR 编号。

用户批准后：
1. 检查 `docs/adr/README.md` 当前最大编号；
2. 检查是否已有并行 Agent 新增 ADR；
3. 只为重大、长期架构取舍建立 ADR；
4. 记录替代方案、代价、迁移、回滚和兼容；
5. Proposed 设计转为 Accepted 前必须有用户/产品决策。

## 4. 不应修改的全局载体

本轮不修改根 `AGENTS.md`、`docs/engineering/DOCUMENTATION_GOVERNANCE.md`、全局 ROADMAP、其他 Agent 正在维护的模块索引。
