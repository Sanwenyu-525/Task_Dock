# Task Dock 工程任务分配单

> 文档状态：Draft
> 文档类型：Task Sheet
> 责任模块：<模块名称>
> 维护角色：<角色或模块维护者，不写 Agent 实例名>
> 最后更新：YYYY-MM-DD
> 最后源码核对：未核对 / YYYY-MM-DD
> 核对基准：<commit> / 未核对
> 适用范围：Desktop / Mobile / Shared / Agent
> 事实依据：<源码路径、测试、Accepted ADR 或用户确认>
> 替代关系：无 / Supersedes <文档路径>；Superseded by <文档路径>
> 模板扩展字段：用途：主 Agent 向开发 Agent 分配一个边界明确、可独立验证的任务。
> 模板扩展字段：任务类型：Implementation / Bugfix / Refactor / Security / Performance / Documentation
> 模板扩展字段：执行模式：Review Only / Plan Only / Authorized Implementation
> 模板扩展字段：优先级：P0 / P1 / P2 / P3

---

## 1. 任务目标

### 1.1 用户问题/工程问题

<描述真实问题、触发条件和影响，不只写期望改动。>

### 1.2 期望结果

<描述用户或系统能够观察到的结果。>

### 1.3 成功标准

- [ ] <可验证标准 1>
- [ ] <可验证标准 2>
- [ ] <可验证标准 3>

## 2. 权限与执行边界

- 当前授权：Review Only / Plan Only / Authorized Implementation
- 是否允许修改代码：Yes / No
- 是否允许修改数据库迁移：Yes / No；具体范围：
- 是否允许修改公共接口：Yes / No；具体范围：
- 是否允许新增依赖：Yes / No
- 是否允许执行真机/Release/安装/部署：明确列出授权范围
- 是否涉及删除数据、破坏性迁移、密钥或远程部署：Yes / No

没有明确授权的事项不得自行扩大范围。重大重构、破坏性迁移、远程部署、密钥操作和用户数据删除必须先说明影响并取得授权。

## 3. 调查范围与必读资料

### 3.1 必须先调查

- [ ] 仓库目录、相关源码和测试。
- [ ] Git 分支、commit、暂存区、未提交与未跟踪修改。
- [ ] 用户入口到数据库/外部系统的完整调用链。
- [ ] 相关数据结构、迁移、备份和作用域。
- [ ] 相关 IPC/API/Event/CLI/MCP 契约。
- [ ] 权限、安全、异常、并发和资源生命周期。
- [ ] 现有测试及本轮真实执行结果。

### 3.2 必读文档

- [ ] 根 `AGENTS.md`
- [ ] `docs/README.md` 对应模块入口
- [ ] 当前架构/专题文档：
- [ ] 相关 ADR：
- [ ] 接口/数据/安全文档：
- [ ] 测试/验收文档：
- [ ] 相关 Skill：

只读与本任务相关的章节；不要机械通读全仓库文档。文档和源码冲突时记录差异并以可复现事实核对。

## 4. 当前实现与根因分析

### 4.1 入口与调用链

```text
用户入口
  → UI / Route
  → Store / Frontend Service
  → IPC / API / Event
  → Command / Application Service
  → Domain
  → Repository / Database / External System
```

填写真实文件路径、方法名和关键参数，不得编造模块或接口。

### 4.2 根因与影响

- 直接原因：
- 根本原因：
- 触发条件：
- 影响模块：
- 数据/兼容影响：
- 安全/性能/用户体验影响：
- 为什么现有实现未能阻止问题：

### 4.3 可复用能力

- 可复用服务/组件：
- 必须扩展的现有实现：
- 明确禁止的重复实现：

## 5. 修改范围与文件所有权

### 5.1 允许修改

| 文件/目录 | 修改目的 | 唯一写入者 | 备注 |
|---|---|---|---|
| <path> | <purpose> | <agent/role> | <notes> |

### 5.2 禁止或只读范围

- 禁止修改：
- 只读参考：
- 用户已有未提交修改：
- 共享枢纽文件：
- 需要协调的其他 Agent：

### 5.3 Git 与工作区安全

- 开始前检查 Git 状态。
- 不覆盖、不还原、不删除其他任务的未提交/未跟踪修改。
- 不执行 `git clean`、`reset --hard`、无路径限制 stash 或其他破坏性操作。
- 不擅自切换分支、合并、rebase、push 或打标签。
- 遵循根 `AGENTS.md` 的提交政策；只处理明确属于本任务的路径。

## 6. 公共契约与技术约束

### 6.1 本任务必须保持的契约

- 数据库/迁移：
- IPC/API/事件：
- 跨端 DTO/同步：
- 错误码：
- 权限/作用域：
- 文件/Agent 入口：
- UI/导航/主题：

### 6.2 不可破坏的约束

- 单一事实来源：
- 模块依赖方向：
- 幂等与并发：
- 事务与数据一致性：
- 取消/超时/资源释放：
- 安全 fail-closed：
- 旧数据/旧客户端兼容：

### 6.3 方案取舍

| 方案 | 优点 | 缺点/风险 | 结论 |
|---|---|---|---|
| A | <...> | <...> | 采用/不采用 |
| B | <...> | <...> | 采用/不采用 |

## 7. 实施步骤

| 阶段 | 工作内容 | 产出 | 完成判据 |
|---|---|---|---|
| 1. 调查 | <...> | 当前状态与根因 | 源码/测试依据齐全 |
| 2. 设计 | <...> | 最小技术方案 | 契约、边界和回滚明确 |
| 3. 实施 | <...> | 代码/文档 | 不超出授权范围 |
| 4. 测试 | <...> | 测试结果 | 真实命令和退出码 |
| 5. 验证 | <...> | Dev/真机/Release 证据 | 结论不超出实际覆盖 |
| 6. 交付 | <...> | 报告/文档同步 | 主 Agent 可独立复核 |

复杂任务先提交方案和影响面，等待批准后实施；用户已明确授权直接实施时，可在调查后按授权范围执行。

## 8. 测试与验收要求

| 层级 | 测试/验收内容 | 命令/步骤 | 必须执行 | 逐项证据结果 |
|---|---|---|---|---|
| Unit | <规则/边界> | <command> | Yes/No | NOT_RUN |
| Contract | <接口/DTO> | <command> | Yes/No | NOT_RUN |
| Integration | <完整调用链> | <command> | Yes/No | NOT_RUN |
| Dev Runtime | <真实桌面行为> | <步骤> | Yes/No | NOT_RUN |
| Device/Release | <专项行为> | <步骤> | Yes/No | NOT_RUN |

「逐项证据结果」列为每条证据的单项结果，取值：PASS / FAIL / BLOCKED / NOT_RUN / ENVIRONMENT BLOCKED。

要求：

- 先定失败判据，再选测试通道。
- 只执行与风险和影响范围匹配的测试；不得为了形式重复构建。
- 每条验证记录命令、工作目录、时间、退出码、证据路径和未覆盖边界。
- 未执行写 `NOT_RUN`；环境阻塞写 `ENVIRONMENT BLOCKED`。
- Dev 通过不代表 Release 通过；测试文件存在不代表本轮已执行。
- 不跳过失败测试来制造通过结论。
- 验收通道与证据标准以 [ACCEPTANCE_ROUTING.md](../ACCEPTANCE_ROUTING.md) 为准，本模板不另立口径。

### 8.1 验收结论（E 维，由主 Agent 填写）

> 子 Agent 自报不算最终结论；以下结论由主 Agent 独立核对代码、接口与测试证据后填写。

- 验收结论：PASS / CONDITIONAL_PASS / FAIL / BLOCKED / NOT_ASSESSED
- 绑定对象：<具体功能 / 任务轮次 / buildId>
- 结论依据：<证据路径与复核步骤>

E 维结论独立于 C 维实现状态：实现状态为 `implemented` 不直接推出 `PASS`；verified 类弱证据不推出 `test_executed` / `release_verified`。

## 9. 文档影响

本任务是否影响：

- [ ] 产品需求/用户流程
- [ ] 当前架构/目标架构
- [ ] ADR
- [ ] 数据模型/迁移/备份
- [ ] IPC/API/Event/CLI/MCP/同步协议
- [ ] 安全/权限/数据作用域
- [ ] UI/交互/设计系统
- [ ] 测试策略/验收标准
- [ ] Agent Skill/提示词/工作流
- [ ] ROADMAP/功能矩阵/专题 README

实际受影响文档路径：

## 10. 风险、回滚与阻塞

- 主要风险：
- 数据兼容：
- 回滚方案：
- 回滚限制：
- 未解决问题：
- 阻塞原因与需要谁决策：

## 11. Agent 交付报告（必须填写）

### 11.1 结果

- 实现状态（C 维，子 Agent 自报）：planned / in_progress / partial / implemented / blocked / unavailable / not_applicable
- 验收结论（E 维，由主 Agent 独立填写，子 Agent 自报不算）：PASS / CONDITIONAL_PASS / FAIL / BLOCKED / NOT_ASSESSED
- 实际修改文件：
- 实际新增接口/数据结构：
- 与任务范围不一致的变化及原因：

### 11.2 验证证据

| 命令/步骤 | 工作目录 | 时间 | 适用版本 | 证据类别（D 维） | 退出码/结果 | 证据路径 | 未覆盖 |
|---|---|---|---|---|---|---|---|
| <command> | <cwd> | <time> | <version> | test_covered / test_executed / runtime_verified / release_verified | <result> | <path> | <gap> |

每条证据必须标注适用版本、时间与证据路径；`release_verified` 必须关联真实 buildId，无 buildId 不得填该类别。

### 11.3 遗留事项

- 未完成：
- 未验证：
- 风险：
- 需要主 Agent 决策：

### 11.4 主 Agent 独立验收入口

- 关键代码路径：
- 关键测试路径：
- 关键数据/接口：
- 建议复核步骤：

> 子 Agent 的自我验收不是最终验收。主 Agent 必须独立核对代码、接口和测试证据，并确认没有覆盖其他 Agent 的修改。
