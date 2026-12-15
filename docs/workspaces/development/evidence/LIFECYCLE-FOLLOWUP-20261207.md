# 开发空间 · 统一详情与生命周期复核

## 源码和变更范围

核对基线：Windows 本地 `main@5411519cc0481fd691daf52536383c133770698e`，开工时 814 条工作树状态记录，暂存区无文件。原审计 `faf9314` 是当前 HEAD 往前两次提交，不是本次 HEAD。2026-12-07 的前一轮实现/结果见 [生命周期操作与验收](../LIFECYCLE-OPERATIONS.md)。本次没有暂存、提交、构建正式包、终止其他会话的进程或修改 SQLite。

| 文件 | 本轮修改 |
| --- | --- |
| `LifecyclePlanningTask.tsx` | 分开来源导航和写门禁。归档 Feature 使用原 Planning 回调；归档或仅有弱关联的 Task 走只读来源。任务优先级使用 Task 本身的数据。冲突回读校验项目、对象类型、ID 和计划；不同计划不挪用草稿。拒绝夏令时跳时中不存在的新增截止时刻；正常 UTC 转换仍用已有时间工具。 |
| `LifecycleArchivedTaskSource.tsx` | 复用 Dialog 和现有 `task_context` 只读投影；只投影任务来源和关联 Agent 会话，不实例化含写操作的全局抽屉。先核对生命周期作用域，处理加载、失败、重试和卸载后的迟到响应。 |
| `LifecyclePlanningTask.test.tsx` | 增加活跃/归档 Feature 来源、活跃 Task 来源、只读 Task 加载与重试、冲突回读拒绝不同计划的组件检查；保留原有 Feature 冲突与 Task 状态验证。 |

## 已有架构与本次增量

- 操作：`ProjectManagementPanel → LifecycleWorkspace → LifecycleObjectDetail → LifecyclePlanningTask → developmentLifecycle.ts → development_lifecycle_write_item → item_write::write → Planning / Tasks`。列表、看板、图谱、路线图共用选择/打开入口，不凭标题定位。此次核的是源码链路，不把四入口全部算成已实跑。
- 并发与权限：`item_write::write` 在同一事务核项目/计划归档、目标投影、原生 revision 和 Task 真实项目归属，再调用原有领域服务。Feature 为整数，Task 为原生 `updated_at`；可空截止与里程碑采用省略/清空/赋值。Task 补丁拒绝未知字段；Planning 的旧 FeaturePatch DTO 默许未知字段、不写入未知数据。没有修改公共 DTO。Task 始终只有 pending/completed，重复任务仍由原有服务推进期次；Feature completed 不等于人工验收。
- 导航：归档 Feature → 原有 `openPlanningFeature`，由 Planning 保持只读；归档/弱关联 Task → 当前项目/计划确认后读取原 Task 与 Agent 上下文，不交给可写全局抽屉。用户可关闭来源弹层回统一详情。归档规划的真实定位、不同入口返回筛选、工作区 A→B 隔离仍待 Windows 验证。

## 证据与 P1/P2 设计边界

| 环节 | 当前可核对事实源 | 仍缺 |
| --- | --- | --- |
| 需求、Bug、设计方案 | Collab 对象和明确关联；Feature 为 Planning；Task 为全局 Tasks。 | 不可按标题补链；同一 Task 在不同计划可有不同读取上下文。 |
| Agent 与交接 | 按项目过滤的 `agent_operations`，任务关联会话来自 `task_context`。 | 会话及提交不是一回事；没有精确 Git 对象关系时不连线。 |
| Git / Worktree / Build | Git Risk 的仓库探测；DWS 导出 `dws_build_trace`；图中构建来自具名 `dws_task_links` 挂接。 | 不从分支名或最新构建推断任务归属。建议记录明确的仓库、提交对象、构建制品引用，不另建万能关系表。 |
| Test / Acceptance | Collab 回归证据、DWS 人工任务验收、`development_feature_reviews`。 | 自动测试运行并不等于人工通过；需明确测试 run ID、构建快照和被测对象，不由文字补齐。 |
| Release / Feedback | `development_releases` 的冻结快照和 `development_release_retros`；证据查询有 20 条窗口等上限。 | 发布登记不是部署；审批、真实部署、撤回分别取证，必须人工授权。 |

驾驶舱当前复用 `OverviewPanel` 的项目规划、任务交接、Build Trace 和 Git Risk。后续先为每个区定义项目/计划范围、观测时间和未读取/部分/空态，再按进度、待处理、工程健康、最近活动布局；不将未读取声明为 0。尚未改导航配色、驾驶舱或图谱交互，不能声称企业级视觉验收通过。

排期缺字段/依赖时沿用已有 [L2 数据方案](../LIFECYCLE-OPERATIONS.md#l2-数据方案待确认未迁移)。Agent 领取、阻塞、失败与材料提交建议复用现有 Agent Operations 和 MCP/CLI/REST；运行证据由持有记录的领域负责，保留两端正式引用、项目、审计和幂等。新增关系先明确删除/归档规则及父表之后的备份恢复顺序，再单独评审迁移。此次不新增表、不自动批准、不发布/部署。

## 实跑和未验证

见 [本轮日志索引](lifecycle-followup-20261207/README.md)。未执行项不计入通过。既有 `item_operations.rs` 已包含 Feature/Task、追溯图、MCP 等 SQLite 用例，但现有可执行程序早于当前源码。必须重新编译执行，不能拿旧 exe 或历史断言证明本轮通过。Windows WebView2 的 1920×1080 / 1440×900 / 1280×720 / 1000×900 / 实际最小窗口、Light/Dark、125% DPI，以及数据/空/加载/错误/归档未取证。

**结论：部分实施，整体验收未通过。** 统一详情读写已接线；归档访问与并发增量已落代码。端到端覆盖、权限和写入事务需本轮 Rust / 原生证据。追溯只覆盖已有可核对关系，无法全程双向；Agent 现有 scoped 工具不获得桌面或人工审批权。未引入重复模型。

