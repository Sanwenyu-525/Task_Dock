# 开发工作空间 · 生命周期操作与验收

核对基线：2026-12-08 第三轮 `main@66c44f2b1ae8f6af54674416308ad1698c6ae605` 的共享工作树。下文首轮实施历史基线为 2026-12-07 `main@d636ccdb1229845972df58086d316fb5e4d6d904`（启动时 815 条状态记录）。不替其他改动提交，不修改迁移号、备份登记或 ADR-0031 的 Proposed 状态。

第三轮增量与独立证据见 [重复任务与统一详情](evidence/lifecycle-round3-20261208/README.md)：一期完成复用 Task 原事务；归档任务来源缩减为本项目、经验证的 Task 和 Agent 会话投影，旧全局接口保留。

## 源码调用链与阶段边界

- **L1 操作**：`ProjectManagementPanel → LifecycleWorkspace → LifecycleObjectDetail / LifecycleBoard → developmentLifecycle.ts → development_lifecycle::* → SQLite`。源码初查：Feature/Task 已有真实投影，原“打开详情”分别跳 Planning 与全局任务；投影只给 Issue 与协作方案返回命令。Feature 必须经 Planning 的 revision 与历史记录；Task 只有 pending、completed，使用现有 updated_at 并发令牌和任务事务；DWS 手工弱关联不能授予写权限。研发状态不是人工验收结论。
- **L2 排期**：`LifecycleRoadmapView → developmentLifecycleDelivery.ts → development_lifecycle/roadmap.rs`。已有目标（planning_features.target_date）、截止（tasks.due_at）、阶段起止和阶段专用 plan_dependencies；Feature/Task 的开始日期原样缺失，不能用创建日或所属阶段起点替代。没有可用的同类型对象依赖表，组件依赖与 Feature–Task 追溯关系均不适用。
- **L3 Agent**：`collab/mcp_tools.rs → Actor + Collab Core` 与 `development_lifecycle/links` 现有同库服务。桌面追溯写已具备 revision、项目 grant、幂等回执与审计，不重复实现。审批、发布、撤回不向 Agent 开放。读接口必须按调用 Actor 授权，不能借用桌面 IPC 内部的 UI Actor。
- **L4 图**：`LifecycleGraphView → GraphCanvas → developmentLifecycleTrace.ts → development_lifecycle/graph`；当前支持业务关系与设计引用，以及明确标注的派生边。执行证据要从保有记录的领域逐步接入，禁止标题推断或跨项目扫历史。
- **L5 质量**：`LifecycleQualityView / LifecycleReleasesView → developmentLifecycleDelivery.ts → quality_queue / quality / releases` 已有人工验收与版本证据投影。完成时间不是验收时间，没有状态变更历史时不能推断阻塞或返工时长。

## L2 数据方案（待确认，未迁移）

1. 首选在领域原表增加可空 `planning_features.start_date` 与 `tasks.start_at`。Feature 日期沿 Planning 的日历日期规则，Task 时间沿 Task 的 RFC 3339/时区规则；不为旧记录回填猜测日期。只在同时具备日期时验证开始不晚于结束。任务日期变更不得重建无关提醒或重复规则。
2. Feature 依赖需要独立、最小的关系表，不是独立排期事实源。建议基于两个真实 Feature 外键与项目/计划约束，第一版限制为同一计划，禁止自环，事务内以递归可达性检测环并拒绝插入。空图为没有登记依赖。删 Feature 时级联清除，归档保留历史。Task 依赖暂不建，除非确认跨多个项目的全局任务归属/影响范围。
3. Roadmap 读事务按项目和计划返回有界真实前置依赖；延期应提示日期冲突或尚未完成的前置项，不自动移动后继日期。前端仍调用 Planning/Task 服务。依赖查询和编辑版本分别验证可见范围和事务并发。
4. 新字段要做旧库升级和旧快照恢复兼容；新增表在全量/快速备份登记于父表之后，验证 FK 与回执。先批准模型再选择实际空闲迁移号。除新增字段/关系外不处置旧数据。

## 本轮落地范围

| 阶段 | 本轮增量 | 未纳入或待后续 |
|---|---|---|
| L1 | 新增桌面 IPC `development_lifecycle_write_item`，`target` 带项目与类型，`expectedRevision` 对 Feature 是整数、对 Task 是 `updated_at` 字符串。补丁只改提交字段，日期和阶段的省略/清除/设置沿原语义。Task 完成或重开复用提醒、重复期次与完成事件事务。统一详情支持功能/任务写入与权威回读；看板不会乐观移卡，对循环任务只在详情确认完成当期。 | 桌面交互、数据写入及历史错误码须用新 Rust 产物核验。 |
| L2 | 路线图已能打开统一详情编辑现有目标或截止；没有日期的对象从待排程区进入，保存后读回。 | 开始日期、对象依赖、环检测与延期影响待确认迁移方案。 |
| L3 | 五个 Collab MCP 工具：`taskdock_collab_read_requirement_trace`、`taskdock_collab_link_lifecycle`、`taskdock_collab_read_feature_acceptance`、`taskdock_collab_list_feature_evidence`、`taskdock_collab_list_release_facts`。写入仅创建需求→功能和 Bug→修复任务两种，复用回执、双端并发、项目 grant、计划核验和审计。重放重新核对权限，禁止调用方声明人工审批或发布。证据读不返回本机路径；版本查询上限 20 项，只给状态及发布/撤回元信息。 | 真实 MCP 附授权写入仍须本轮 Rust 测试；没有发布或部署。 |
| L4 | 图谱可按需读取中心的功能人工验收、近期版本、需求/Bug 协作证据及复盘、Task 的明确构建与验收挂接和 Agent 操作。最多 20 个证据节点，兼顾原图节点、边上限。保留来源表、真实记录 ID，证据只读，可打开已有证据/版本详情。推导边仍标间接路径，不可编辑。 | 无精确对象来源的 Git 探测、完整测试台账不附到工作项；历史版本只扫描该根最近 20 项并报告可能截断。 |
| L5 | 质量页从范围内已读取功能和 `planning_activity` 同一快照计算首次进入开发至当前完结的平均小时与明确退回事件；显示样本、分母和截断。缺字段或没有历史显示未统计。 | Task 阻塞、Bug 修复/回归、版本验收通过率和构建失败趋势未统计；不能从当前状态、提交日志标题或 Agent 完成状态补造。 |

## 验收口径

按 L1–L5 分别记录代码、定向组件、SQLite、隔离 Windows WebView2 的结果。没有核实历史 Rust 失败断言前，不计入本轮通过数。视口矩阵为 1440×900、1280×720、1000×900、实际最小窗口、Light/Dark、125% DPI，并覆盖键盘、长标题及跨项目切换。禁止用浏览器 mock 代替真实 IPC。不启动额外 Release 或部署。


第四轮手动需求与 Bug 创建前查重、并发和待验项见 [P1-01-R1 独立证据](evidence/p1-01-r1-20261209/README.md)。
