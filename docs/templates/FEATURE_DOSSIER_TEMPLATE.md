# <功能/专题名称> — 功能设计档案

> 文档状态：Draft
> 文档类型：Feature Dossier
> 责任模块：<模块名称>
> 维护角色：<模块维护角色>
> 最后更新：YYYY-MM-DD
> 最后源码核对：未核对 / YYYY-MM-DD
> 核对基准：<commit> / 未核对
> 适用范围：Desktop / Mobile / Shared / Agent
> 事实依据：<源码路径、测试、Accepted ADR 或用户确认>
> 替代关系：无 / Supersedes <文档路径>；Superseded by <文档路径>
> 模板扩展字段：相关文档：<链接>
> 模板扩展字段：关联 ADR：<编号或无>

> 使用说明：适用于跨模块、跨端、数据库/接口/权限变化和复杂工作空间。小型局部修改不要求填写完整档案。不得用设计稿或旧验收报告冒充当前源码事实。

---

## 0. 文档控制

| 项目 | 内容 |
|---|---|
| 文档负责人 | <角色/模块> |
| 产品决策人 | <角色；未确认则写待确认> |
| 技术负责人 | <角色/Agent> |
| 当前工作阶段（过程描述，不属于任何状态维度） | Discovery / Designing / Implementing / Verifying / Delivered |
| 本轮基准 | <分支、commit、工作区状态> |
| 文档状态（A 维） | Draft / Proposed / Active / Deprecated / Superseded / Archived |

> 「当前工作阶段」只是过程描述，禁止在此处使用 `Proposed` / `Approved` / `Accepted` / `Active` 等生命周期或 ADR 决策状态词；生命周期与决策状态分别归入 A、B 维，定义见 [DOCUMENTATION_GOVERNANCE.md](../engineering/DOCUMENTATION_GOVERNANCE.md) §4。

## 1. 一页摘要

### 1.1 用户问题

<用户目前遇到什么问题，在哪个操作路径中发生？>

### 1.2 目标结果

<完成后用户能够观察到什么变化？尽量使用可验证行为描述。>

### 1.3 核心方案

<用 3–5 条说明方案，不展开实现细节。>

### 1.4 成功标准

- [ ] <可观察、可验证的结果>
- [ ] <数据正确性或兼容性要求>
- [ ] <用户体验/性能要求>

## 2. 用户场景与业务边界

| 场景 ID | 用户角色/入口 | 前置条件 | 用户操作 | 期望结果 | 异常/边界 |
|---|---|---|---|---|---|
| UC-01 | <入口> | <条件> | <操作> | <结果> | <异常> |

### 2.1 主要用户路径

```mermaid
flowchart TD
    A[进入功能] --> B{前置条件满足?}
    B -- 是 --> C[执行主要操作]
    B -- 否 --> D[展示可理解的阻塞原因]
    C --> E{操作成功?}
    E -- 是 --> F[展示结果并持久化]
    E -- 否 --> G[错误反馈与恢复路径]
```

根据真实业务修改图示，不保留不适用的示例节点。

## 3. 范围与非目标

### 3.1 本次范围

- <必须完成的功能>
- <需要调整的数据/接口/页面>

### 3.2 明确非目标

- <本轮不做的功能>
- <明确不改变的既有行为>
- <留待后续阶段的事项>

### 3.3 兼容约束

- 旧数据：
- 旧接口/旧客户端：
- 已有项目：
- 桌面端/移动端：
- Agent CLI/MCP/REST/文件入口：

## 4. 需求与验收追溯

需求 ID 在本专题内保持稳定，不建立重复的全局需求编号库。

| 需求 ID | 需求描述 | 优先级 | 可观察验收标准 | 责任模块 | 测试/证据 | 实现状态（C） | 验证证据（D，可叠加） | 验收结论（E） |
|---|---|---|---|---|---|---|---|---|
| REQ-<DOMAIN>-001 | <需求> | P0/P1/P2/P3 | <明确判定条件> | <模块> | <测试路径/证据> | planned | test_covered | NOT_ASSESSED |

- 实现状态（C 维，互斥单值）：planned / in_progress / partial / implemented / blocked / unavailable / not_applicable。
- 验证证据（D 维，非互斥可叠加）：test_covered / test_executed / runtime_verified / release_verified；每类必须记录适用版本、时间、证据路径，`release_verified` 必须关联真实 buildId。
- 验收结论（E 维，互斥单值，由主 Agent 独立填写，子 Agent 自报不算）：PASS / CONDITIONAL_PASS / FAIL / BLOCKED / NOT_ASSESSED，绑定具体需求、任务轮次或 buildId。
- 五维相互独立：`C=implemented` 不得推出 `E=PASS`；verified 类弱证据不得推出 `test_executed` / `release_verified`。

## 5. 当前实现审计（必须以源码为依据）

> 设计阶段尚未调查时写“未审计”，不要用推测填充。

### 5.1 工程基线

- 仓库/工作区：
- 分支与 commit：
- Git dirty 状态：
- 相关未提交修改：
- 本轮调查时间：

### 5.2 用户入口与完整调用链

| 层次 | 文件/符号 | 当前职责 | 证据/问题 |
|---|---|---|---|
| UI 入口 | <path:symbol> | <职责> | <事实> |
| 前端状态/Service | <path:symbol> | <职责> | <事实> |
| IPC/API/事件 | <path:symbol> | <契约> | <事实> |
| 后端 Command | <path:symbol> | <职责> | <事实> |
| Domain/Service | <path:symbol> | <规则> | <事实> |
| Repository/DB | <path:symbol> | <持久化> | <事实> |

### 5.3 现有能力与可复用基础设施

- 可直接复用：
- 需要扩展：
- 不应重复实现：
- 当前缺口：
- 已知问题/技术债：

### 5.4 当前测试与证据

| 测试/验收 | 文件/命令 | 最近执行时间 | 证据类别（D） | 本轮是否执行（test_executed） | 结果/限制 | 验收结论（E） |
|---|---|---|---|---|---|---|
| 单元测试 | <path/command> | <date> | test_covered / test_executed | Yes/No | <PASS / FAIL / BLOCKED / NOT_RUN / ENVIRONMENT BLOCKED> | <由主 Agent 填写> |
| 契约测试 | <path/command> | <date> | test_covered / test_executed | Yes/No | <result> | <由主 Agent 填写> |
| 集成测试 | <path/command> | <date> | test_executed / runtime_verified | Yes/No | <result> | <由主 Agent 填写> |
| Dev/真机/Release | <证据路径> | <date> | runtime_verified / release_verified | Yes/No | <result> | <由主 Agent 填写> |

- 「本轮是否执行」对应 D 维 `test_executed`；「结果/限制」填写逐项证据结果：PASS / FAIL / BLOCKED / NOT_RUN / ENVIRONMENT BLOCKED。
- 验收结论（E 维）由主 Agent 独立填写：PASS / CONDITIONAL_PASS / FAIL / BLOCKED / NOT_ASSESSED；子 Agent 自报不算。`release_verified` 须关联真实 buildId。

## 6. 目标架构与设计

### 6.1 架构原则

- 单一事实来源：
- 模块职责：
- 依赖方向：
- 状态与数据所有权：
- 异常与取消语义：
- 兼容策略：

### 6.2 架构图

```mermaid
flowchart LR
    UI[UI / User Entry] --> APP[Application / Service]
    APP --> DOMAIN[Domain Rules]
    APP --> REPO[Repository]
    REPO --> DB[(SQLite / External Storage)]
```

替换为本功能真实模块，不要为了画图而引入不存在的分层。

### 6.3 模块边界

| 模块 | 负责什么 | 不负责什么 | 对外接口 | 依赖 |
|---|---|---|---|---|
| <模块 A> | <职责> | <非职责> | <接口> | <依赖> |

## 7. 数据模型、作用域与生命周期

### 7.1 数据实体

| 实体/表 | 唯一事实来源 | 关键字段 | 主键/唯一约束 | 生命周期 |
|---|---|---|---|---|
| <entity/table> | <source> | <fields> | <constraints> | <lifecycle> |

### 7.2 数据作用域

明确每类数据属于：

- Global（全局）
- Project（项目）
- Workspace（工作空间）
- Plan/Task（规划或任务）
- Chapter/Episode（章节或集）
- Device/User（设备或用户）

说明切换项目、切换工作空间、切换章节/集、删除项目、归档和恢复时的行为。

### 7.3 持久化与迁移

- 读写入口：
- 事务边界：
- 并发/乐观锁/Revision：
- 幂等键：
- 迁移策略：
- 旧数据兼容：
- 备份登记与恢复顺序：
- 删除/归档/回收策略：

### 7.4 生命周期与异常恢复

说明创建、更新、取消、关闭、重启、失败、超时、恢复、删除的状态变化，以及哪些副作用不能自动重放。

## 8. 接口与事件契约

| 契约 ID | 类型 | 名称 | 输入 | 输出 | 权限/作用域 | 错误/兼容 |
|---|---|---|---|---|---|---|
| API-001 | IPC/REST/MCP/CLI/Event | <name> | <schema> | <schema> | <permission> | <error/version> |

必须说明：

- 输入校验和服务端二次校验。
- 错误码、用户提示与技术日志边界。
- 幂等性、并发冲突和 Revision。
- 超时、取消、重试和部分成功。
- 版本兼容、废弃和迁移窗口。
- CLI/MCP/REST/文件入口是否复用同一业务服务；不允许入口复制业务规则。

## 9. UI/UX 与效率设计

### 9.1 页面与导航

- 入口与返回路径：
- Tab/分区职责：
- 项目/工作空间切换行为：
- 沉浸模式/普通模式行为：
- 全局召回入口：

### 9.2 状态与反馈

| 状态 | 展示 | 用户操作 | 恢复路径 |
|---|---|---|---|
| Loading | <展示> | <可否取消> | <恢复> |
| Empty | <展示> | <下一步> | <恢复> |
| Success | <展示> | <下一步> | <恢复> |
| Error | <展示> | <操作> | <恢复> |
| Read-only/Archived | <展示> | <允许/禁止> | <恢复> |

### 9.3 效率与可访问性

- 高频操作是否减少跳转：
- 键盘/快捷键：
- 搜索、批量操作和撤销：
- 响应式/窄窗口：
- 焦点管理、ARIA 和 reduced-motion：
- 视觉规范与 Token：

## 10. 安全、隐私与权限

- 身份认证：
- 资源授权与项目作用域：
- 输入校验：
- 文件路径与文件访问边界：
- 敏感数据存储与日志脱敏：
- 网络传输与证书校验：
- 审计事件：
- 失败时是否 fail-closed：
- 威胁场景与测试：

## 11. 性能、稳定性与可观测性

- 数据规模与预期增长：
- 大列表/大文件/大项目：
- 缓存与失效策略：
- 并发与背压：
- 任务取消与资源释放：
- 日志、指标、追踪：
- 性能目标及测量方法：
- 不能用 Debug/Mock 证明的指标：

## 12. 实施计划与 Agent 分工

| 阶段 | 任务 | 负责角色/Agent | 可修改文件 | 依赖/契约 | 完成标准 |
|---|---|---|---|---|---|
| P0 | <任务> | <owner> | <paths> | <dependency> | <DoD> |

### 12.1 文件所有权

- 唯一写入者：
- 共享文件：
- 只读范围：
- 禁止修改范围：
- 冲突协调方式：

### 12.2 交付定义（Definition of Done）

- [ ] 功能与需求矩阵一致。
- [ ] 数据/接口/权限契约完整。
- [ ] 异常、取消、超时、并发和兼容路径已处理。
- [ ] 对应测试已补充并实际执行。
- [ ] 按风险完成 Dev/真机/Release 验证。
- [ ] 文档、索引、ADR 和已知问题已同步。

## 13. 测试与验收方案

| 需求 ID | 测试层 | 测试场景 | 失败判据 | 命令/步骤 | 证据路径 |
|---|---|---|---|---|---|
| REQ-XXX-001 | Unit/Contract/Integration/Dev/Release | <场景> | <失败条件> | <命令> | <本轮路径或未执行> |

覆盖至少考虑：

- 正常路径、空状态和边界输入。
- 权限拒绝、越权访问和跨项目隔离。
- 并发写入、重复请求和幂等。
- 网络/磁盘/数据库故障。
- 取消、超时、重启和恢复。
- 旧数据、旧客户端和迁移回滚。
- UI 窄窗口、长文本、键盘和可访问性。
- Agent 各入口与桌面 UI 的数据一致性。

严格按 `docs/ACCEPTANCE_ROUTING.md` 选择验收通道；未执行的项目必须写明，不得借用历史结果。

## 14. 发布、迁移与回滚

- Feature Flag/灰度策略：
- 数据迁移前置条件：
- 备份与恢复：
- 兼容窗口：
- 回滚触发条件：
- 回滚步骤：
- 回滚后数据处理：
- 不可逆操作及审批：

## 15. 文档影响清单

- [ ] `docs/README.md` 或专题 README
- [ ] `docs/ARCHITECTURE.md` / 专题架构
- [ ] `docs/adr/`
- [ ] 数据模型/迁移/备份
- [ ] IPC/API/MCP/CLI/Event 契约
- [ ] 安全/权限/数据作用域
- [ ] 测试策略/测试计划
- [ ] 验收报告/历史证据
- [ ] Agent Skill/执行提示词
- [ ] ROADMAP/功能矩阵

只勾选实际受影响项；不为了勾满清单创建空文档。

## 16. 未决问题与风险

| ID | 问题/风险 | 影响 | 级别 | 负责人 | 决策期限/退出条件 |
|---|---|---|---|---|---|
| R-001 | <问题> | <影响> | P0–P3 | <owner> | <条件> |

## 17. 变更记录

| 日期 | 变更 | 作者/角色 | 依据 |
|---|---|---|---|
| YYYY-MM-DD | 初稿 | <role> | <source> |
