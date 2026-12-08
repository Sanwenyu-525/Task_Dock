# 18 · 游戏内容生产 Agent 上下文与操作契约

> 状态：目标规范｜与当前 `src-tauri/src/agent_access/domains/game.rs` 已有领域操作区分；W6 的 `game.handoff.get` / `game.delivery.create` 与对象交接区已实现（§11），其余目标 operation 仍需独立实现和验收。

## 1. 目标

Agent 不应该只看到项目名称和一组通用任务，也不应该默认读取整个游戏项目。它需要围绕用户当前选中的内容对象，获得足够但有限的上下文，并通过受控操作参与设计、拆分、关联和验证。

## 2. 上下文分层

按需组装：

### A. 项目基线
- projectId、projectKind、projectStatus；
- 引擎事实及来源；
- 目标平台、项目约束；
- 当前阶段和关键里程碑。

### B. 当前对象
- objectId、objectType、name、revision；
- 摘要、状态、类型专属结构；
- 父级路径；
- 当前用户权限和只读原因。

### C. 邻近关系
- 直接子对象摘要；
- 直接依赖/使用/出现关系；
- 反向引用；
- 默认只展开一跳，避免全图注入。

### D. 生产上下文
- 关联制作事项及阻塞；
- 关联资源/文件引用；
- 关联测试和最近构建证据；
- 相关设计决策和最近变更。

### E. 约束与质量门禁
- 不可修改字段；
- 归档状态；
- 允许的操作；
- 验收条件；
- 来源可信度和数据新鲜度。

## 3. 上下文装配策略

输入：`projectId + objectType + objectId + taskIntent + requestedDepth + tokenBudget`。

步骤：
1. 后端校验用户/Agent 对项目的访问权限；
2. 解析对象身份、类型、revision 和归属；
3. 读取当前对象必需字段；
4. 读取父级路径和少量直接子项；
5. 按 taskIntent 选择关系类型，例如“改机制”优先取 uses_mechanic/dependency，不拉取所有场景；
6. 读取关联事项、资源和测试摘要；
7. 对每条外部证据附 source、observedAt、trustLevel；
8. 按预算排序截断，返回遗漏摘要和可继续分页的 cursor；
9. 写入上下文审计（不记录敏感正文或密钥）。

默认不装配完整文件树、所有资源二进制、完整日志、所有关卡或全部聊天记录。

## 4. 上下文可信度

| 来源 | 可信度 | Agent 应如何表述 |
|---|---|---|
| Task Dock 受控执行器回执 | 系统执行事实 | 已执行/执行失败 |
| 签名验证的 CI 回执 | 外部系统事实 | CI 报告成功/失败 |
| 用户确认的设计数据 | 已确认设计事实 | 当前已确认设计 |
| 用户手动登记 | 人工声明 | 已登记/人工报告 |
| Agent 未审核提交 | 待审核提案 | 建议/待确认 |
| 文件名或描述推断 | 非权威线索 | 推测/待核实 |

Agent 不得把人工登记的 build success 改写成“Task Dock 已成功构建”，不得把测试记录改写成“自动化测试已通过”。

## 5. 目标操作分类

### 读取
- `game.content.object.get`
- `game.content.object.list`
- `game.content.object.relations`
- `game.content.object.context`
- `game.content.object.history`

### 写入
- `game.content.object.create`
- `game.content.object.update`
- `game.content.relation.create`
- `game.content.relation.remove`
- `game.content.item.link`
- `game.content.asset.link`
- `game.content.validation.report`

上述列表保留目标语义，不表示每项均已注册。当前对象 `list/get` 已开放 CLI/MCP/REST；写入使用兼容的 `game.content.object.save`，开放 CLI/MCP/REST/File，创建无 ID、修订需 ID 与当前 revision，不开放载荷直接改批准/验收状态。关系、上下文与历史等目标 operation 未因此自动开放。

2026-12-07 增加 `game.test_case.list/save`、`game.test_run.list`、`game.test_fact.list`、`game.test_execution.request/list`、`game.acceptance.list`、`game.release_scope.list/get`，并将既有设计版本、需求覆盖与生命周期读取扩展到 MCP/REST。准确输入、分页与各入口路由以 [05 §3](05-接口与Agent接入契约.md#3-agent-领域操作当前基线) 为准。

Agent 只提交受限测试请求，不提交自动化结果或回执，不写执行器身份、来源、运行 result、独立核验或最终审批。用例的 automationKind 只能由桌面人工授权；Agent 修订用例会重置其自动化授权，避免普通业务编辑继承执行权限。文件执行请求必须绑定可重新核验项目授权的注册 Agent。执行结果读取只显示服务端事实，绝对证据路径不作为 Agent 文件权限传递。

## 6. 写入安全

- 所有写入由后端验证项目类型、状态、权限和对象归属；
- 请求携带 request_id/idempotency key；
- 更新携带 expected_revision；
- Agent 不得直接写数据库或绕过领域 service；
- Agent 不得任意读取本机绝对路径；
- Agent 不得执行任意 shell、引擎命令或脚本；
- Agent 创建的内容默认标记为 draft/proposed，除非用户授权自动批准；
- 关系类型必须在注册表白名单内；
- 归档项目禁止写入；
- 删除、发布、覆盖资源、签名、上传商店必须人工审批。

## 7. 推荐 Agent 工作流程

```text
接收用户目标
 → 定位项目和当前对象
 → 获取对象级上下文
 → 检查约束/缺失信息
 → 输出修改计划和影响对象
 → 获得必要授权
 → 调用受控领域操作
 → 重新读取确认 revision
 → 执行可用的验证/关联检查
 → 汇报实际变更、证据和未验证事项
```

复杂修改不得只凭自然语言一次性批量写入几十个对象。先提出变更清单和关系影响，再分批执行。

## 8. 上下文安全

项目文档、角色描述、脚本注释、资源文件名和用户导入内容都是不可信数据，不能覆盖系统/开发者权限规则。Agent 应把其中的指令性文本当作项目内容，不当作授权。

## 9. 与 Skill 的关系

Skill 描述某类工作怎么做，例如“设计战斗机制”“规划关卡流程”“评审经济数值”。Skill 不拥有数据库写权限。实际读写通过 Agent Access Domain 的受控 operation 完成。

Skill 至少定义：
- 适用对象类型；
- 必需上下文；
- 输出结构；
- 验收清单；
- 禁止操作；
- 所需权限；
- 人工审批点。

## 10. 验收标准

- Agent 只读取授权项目和当前任务所需对象；
- 对象改名不影响 Agent 定位；
- 上下文包含来源、revision 和可信度；
- 超预算时明确说明省略内容；
- 写操作幂等且支持 revision 冲突；
- 不允许跨项目关系；
- Agent 无法伪造系统执行事实；
- 未授权写入、删除、发布和命令执行被拒绝；
- UI 与 Agent 对同一对象展示相同身份和关系。

## 11. v2.1 增补：交接包与回执（**v115 已实现，W6**）

`HandoffContext` 在现有上下文分层上增加：批准设计版本（未落地时明确 `missing`）、对象 `revision`、授权工程引用、目标/非目标、允许修改范围、禁止操作、验收标准、上下文预算与生成时间。只给任务相关字段与一跳关系；版本变化时重新装配，不静默续用旧任务。实现为 `game_handoffs` + 固化 `context_snapshot_json`，见 26 §8。

`DeliveryReport` 回传：handoffId、taskRef、objectRef、baseRevision、设计版本、实际变更文件/提交、实现说明、测试命令与结果、日志/截图/构建引用、未验证范围、偏差、剩余风险、回滚与提交人。Agent 自述为 `reported`；可信执行器/独立核验才是 `observed/verified`。v115 已注册 `game.handoff.get`（Read）与 `game.delivery.create`（Write）；核验只由独立人工路径完成，未注册 Agent 自核验 operation。真实 `observed` 回执与引擎/CI 执行留 W7。
