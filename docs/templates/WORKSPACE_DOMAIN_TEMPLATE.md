# <工作空间名称> — 领域设计与实现基线

> 文档状态：Draft
> 文档类型：Workspace Domain Specification
> 责任模块：<模块>
> 维护角色：<模块维护角色>
> 最后更新：YYYY-MM-DD
> 最后源码核对：未核对 / YYYY-MM-DD
> 核对基准：<commit> / 未核对
> 适用范围：Desktop / Mobile / Shared / Agent
> 事实依据：<源码路径、测试、Accepted ADR 或用户确认>
> 替代关系：无 / Supersedes <文档路径>；Superseded by <文档路径>
> 模板扩展字段：工作空间类型：<development / game / ai_comic / novel / general 等实际 Profile key>
> 模板扩展字段：关联文档：<Project Hub / Immersive Workspace / Agent Workspace 等>

> 本模板用于五类专业工作空间。先核对当前 `workspaceProfiles`、导航注册、工作空间入口和实际业务模块，再填写；不得把规划中的 Tab、Agent 工具或数据表写成已实现能力。

---

## 1. 领域定位

### 1.1 服务对象与核心任务

- 目标用户：
- 主要工作目标：
- 用户进入该工作空间的典型时机：
- 最重要的 3 个高频任务：
- 本工作空间不负责的事情：

### 1.2 领域边界

| 边界 | 归属 | 说明 |
|---|---|---|
| 项目身份、创建与生命周期 | 公共项目中枢 / 其他 | <实际职责> |
| 计划、目标、任务 | 公共规划系统 / 其他 | <实际职责> |
| 专业领域数据 | 本工作空间 | <实体> |
| 文件、剪贴板、知识库 | 全局/项目共享服务 | <引用方式> |
| Agent 接入 | 公共 Agent Access Layer + 领域适配器 | <领域能力> |
| 导航与沉浸模式 | 公共工作台 | <呈现职责> |

## 2. 真实入口与调用链

| 层次 | 文件/符号 | 责任 | 实现状态（C） |
|---|---|---|---|
| Profile 注册 | <path:symbol> | 类型/能力声明 | implemented |
| 工作空间入口 | <path:symbol> | 页面装配 | planned |
| 专属导航 | <path:symbol> | Tab/导航 | ... |
| 领域 UI | <path:symbol> | 用户操作 | ... |
| IPC/Service | <path:symbol> | 业务调用 | ... |
| Rust Domain | <path:symbol> | 领域规则 | ... |
| Repository/DB | <path:symbol> | 持久化 | ... |
| Agent Access | <path:symbol> | 外部 Agent 访问 | ... |

「实现状态（C）」只能填：implemented / partial / planned / in_progress / blocked / unavailable / not_applicable；核对情况与验证证据在 §11 实现矩阵与证据表体现，不在此列填「未核对」。

必须画出至少一条完整主路径：

```mermaid
flowchart TD
    U[用户入口] --> UI[领域 UI]
    UI --> IPC[统一 IPC / Service]
    IPC --> D[领域规则]
    D --> R[Repository]
    R --> DB[(数据存储)]
```

## 3. 工作空间导航与页面职责

| Tab/页面 | 核心任务 | 主要数据 | 主要动作 | 是否高频 | 实现状态（C） |
|---|---|---|---|---|---|
| 概览 | <任务> | <数据> | <动作> | Yes/No | planned |
| <Tab> | <任务> | <数据> | <动作> | Yes/No | ... |

约束：

- 每个 Tab 必须有明确且不重复的职责。
- 不为了“功能看起来丰富”增加低频、无数据来源或没有真实操作的 Tab。
- 概览优先展示下一步工作、阻塞和关键上下文，不复制所有管理列表。
- 高频任务应尽量减少页面跳转和重复录入。
- 普通模式与沉浸模式只改变呈现和导航组织，不应复制业务状态或数据写入逻辑。

## 4. 领域实体与数据所有权

| 实体 | 业务含义 | 唯一事实来源 | 作用域 | 生命周期 | 删除/归档 |
|---|---|---|---|---|---|
| <entity> | <meaning> | <table/service> | Global/Project/Workspace/Chapter/Episode | <lifecycle> | <policy> |

明确区分：

- 全局档案与当前项目实例。
- 项目级实体与章节/集级引用。
- 实体本身与某个章节/集中的出场、提及、使用或排序关系。
- 领域数据与公共任务/规划数据。
- 用户上传文件、文件引用和真实文件本体。

## 5. 关键业务模型

### 5.1 核心流程

<描述从创建到完成/归档的业务生命周期。>

### 5.2 状态机

```mermaid
stateDiagram-v2
    [*] --> <初始业务状态>
    <初始业务状态> --> <处理中/启用状态>
    <处理中/启用状态> --> <终态/归档状态>
```

替换成实际业务状态；不要直接套用文档生命周期 `Draft / Proposed / Active / Archived`，两者语义不同。

### 5.3 领域规则

- 唯一性：
- 排序：
- 引用完整性：
- 跨项目隔离：
- 章节/集切换：
- 归档只读：
- 删除和恢复：
- 并发编辑：

## 6. 数据作用域与切换语义

| 数据 | 全局 | 项目 | 工作空间 | 章节/集 | 切换时行为 |
|---|---|---|---|---|---|
| <data> | Yes/No | Yes/No | Yes/No | Yes/No | <行为> |

必须验证：

- 切换项目后，项目级数据是否正确刷新。
- 全局档案是否仍可搜索和复用。
- 切换章节/集时，局部引用、备注和排序是否隔离。
- 旧请求是否可能覆盖新项目/新章节状态。
- 归档数据是否误开放写入。
- Agent 与 UI 是否读取同一事实来源。

## 7. 公共能力与领域能力

| 能力 | 公共服务 | 领域扩展 | 是否复用既有服务 |
|---|---|---|---|
| 项目身份/创建 | <service> | <profile> | Yes/No |
| 任务/规划 | <service> | <domain relation> | Yes/No |
| 文件/素材 | <service> | <domain metadata> | Yes/No |
| 知识库/上下文 | <service> | <domain retrieval> | Yes/No |
| Agent 权限/审计 | Agent Access Layer | Domain Adapter | Yes/No |
| 搜索 | Global Search | Domain Search | Yes/No |

不要在工作空间内复制公共能力的业务规则。领域扩展只负责领域语义、验证和编排。

## 8. Agent 专业领域接入

| 操作 | UI | CLI | MCP | REST | 受控文件 | 权限/审计 |
|---|---|---|---|---|---|---|
| 读取领域实体 | <status> | <status> | <status> | <status> | <status> | <scope> |
| 创建/修改 | <status> | <status> | <status> | <status> | <status> | <scope> |
| 归档/删除 | <status> | <status> | <status> | <status> | <status> | <scope> |

逐项说明：

- Agent 身份如何确定。
- 项目/资源作用域如何授权。
- 是否要求 `expectedRevision` / 幂等键。
- 写入是否复用统一领域服务。
- 是否产生审计和资源 revision。
- 哪些操作必须人工确认。
- 未注册的入口必须标记 unsupported，不展示假按钮。

## 9. UI/UX 与效率指标

- 首屏应回答什么问题：
- 高频任务的最短路径：
- 搜索、筛选和批量操作：
- 快捷键：
- 空状态和新手引导：
- 加载/保存/失败反馈：
- 长文本、窄窗口和响应式布局：
- 键盘可访问性：
- 需要避免的重复信息：
- 可量化效率指标（如完成任务所需步骤/耗时）：

## 10. 安全、可靠性与性能

- 项目权限隔离：
- 领域引用校验：
- 文件访问安全：
- 敏感数据处理：
- 并发与过期响应：
- 自动保存/事务：
- 取消和资源释放：
- 大规模数据分页：
- 故障恢复：
- 日志与审计：

## 11. 实现矩阵与验证证据

| 能力 | 实现文件 | 实现状态（C） | test_covered | test_executed | runtime_verified | 验收结论（E） | 未覆盖 |
|---|---|---|---|---|---|---|---|
| <能力> | <path> | planned | Yes/No | Yes/No | Yes/No | NOT_ASSESSED | <说明> |

- 实现状态（C 维，互斥单值）：implemented / partial / planned / in_progress / blocked / unavailable / not_applicable。
- test_covered / test_executed / runtime_verified 为 D 维可叠加证据；`release_verified` 证据记入「未覆盖/备注」并关联真实 buildId。
- 验收结论（E 维）由主 Agent 独立填写：PASS / CONDITIONAL_PASS / FAIL / BLOCKED / NOT_ASSESSED。
- 所有状态必须有对应源码或证据，不允许仅凭功能规划、截图或 Agent 自述填写“已完成”。

## 12. 已知缺口与路线图

| ID | 缺口 | 用户影响 | 优先级 | 依赖 | 完成条件 |
|---|---|---|---|---|---|
| GAP-001 | <缺口> | <影响> | P0–P3 | <依赖> | <标准> |

区分必须修复、近期完善、未来扩展和不建议开发的内容。

## 13. 相关文档与变更记录

- 公共项目中枢：
- 规划与任务：
- 沉浸模式：
- 文件/知识库/剪贴板：
- Agent Access：
- 数据库与备份：
- 测试/验收：

| 日期 | 变化 | 依据 |
|---|---|---|
| YYYY-MM-DD | 初稿 | <源码/需求/ADR> |
