# ADR-0021 · 对象级验收决定、质量门禁、豁免与发布引用（W5b 切片）

- 状态：**Accepted（2026-11-28；后端测试、前端测试与真机闭环已完成，限制见 §5）**
- 日期：2026-11-28
- 依据：`docs/game-workspace/25-游戏内容测试与对象级验收规范.md` §3/§5/§6、`07-研发流程与质量门禁.md` §10、`04-领域模型与数据字典.md` TestCase/TestRun/AcceptanceDecision、`09-分阶段实施路线图.md` W5 行
- 关联：[ADR-0020 对象测试用例与只追加运行](0020-game-object-test-cases.md)

## 1. 背景与切片边界

W5a 已让对象具备带版本的测试用例和只追加运行，但对象详情仍不能回答“当前设计版本在某个构建上是否达到可批准状态”，也没有不可变的审批结论、阻断分级、豁免到期和发布引用。W5 的目标链路是“对象 → 已批准设计版本 → 用例 → 构建 → 运行 → 缺陷/修复 → 复测 → 验收决定 → 发布引用”。

**W5b 实现**：判定当前设计版本 + 成功构建的强制用例结果，生成 pass/fail/blocked/not_tested/stale/waived 门禁；P0/P1/P2/P3 阻断标注层；按用例或阻断登记有时间边界的豁免，P0 不可豁免、P2/P3 不阻断；只追加验收决定并固化门禁快照；approved 决定可追加发布名称/渠道/URL 引用。

**W5b 明确不实现**：自动执行构建/测试、真正发布到商店或渠道、发布产物哈希/签名校验、回滚、按项目统一豁免政策配置、跨对象批量验收、决定撤回/修订、P2/P3 豁免。`game_builds` / `game_tests` 的人工登记语义不变。

## 2. 决策

### D1 四张纯新增表，不改造既有台账

- `game_acceptance_decisions`：对象/设计版本/构建、`conclusion=approved|rejected`、`gate_status`、范围、理由、决策人/时间、完整 `gate_snapshot_json`、创建时间；**无 revision、无更新/删除**。
- `game_acceptance_blockers`：对象、可选设计版本/构建、`severity=P0|P1|P2|P3`、标题/说明、状态 `open|resolved`、解决说明/时间、revision、可选 `item_id` 弱关联。
- `game_acceptance_waivers`：对象、`target_type=test_case|blocker`、`target_id`、理由、批准人、到期时间、撤销时间、创建时间；只取未撤销且未到期的豁免。
- `game_release_refs`：对象、`decision_id` 复合外键、发布名称、渠道、URL、备注、创建时间；只允许绑定同对象 approved 决定。

迁移 **v114** 纯新增四表与索引，不改已发布表；`game_acceptance_decisions` / `game_acceptance_blockers` / `game_acceptance_waivers` / `game_release_refs` 登记 `BACKUP_TABLES`，规则 **691/692/693/694**，恢复顺序 decisions→blockers→waivers→releases。

### D2 门禁是派生事实，决定是不可变快照

- 门禁每次读取时按“最新已批准设计版本 + 最新成功构建”重算，不落可变结果表；决定创建时重算并把完整门禁写入 `gate_snapshot_json`，旧决定不因后续用例/运行/豁免变化而改写。
- 设计版本必须 approved 且属于当前对象；构建必须 `status=success`。没有可用基线或构建时门禁为空，不伪造状态。
- 所有 active 强制用例参与；可选用例只展示，不参与阻断。强制用例绑定其他设计版本、运行 `case_revision` 与当前用例 revision 不符、运行设计版本不符、passed 但证据文件不可读，均记 `stale`，不修改旧运行。
- 单用例：failed→fail，blocked→blocked，skipped/unknown/无运行→not_tested；有效豁免可把非 pass 强制用例或 P1 阻断变 waived。
- 总状态优先级：无强制用例 / 未豁免 P0 / 未豁免 P1 / 强制 blocked → blocked；强制 fail → fail；强制 stale → stale；强制 not_tested → not_tested；存在 waived → waived；否则 pass。
- `approvable` 要求至少 1 个强制用例、无未豁免 P0/P1、无 fail/blocked/stale/not_tested；存在 waived 仍可批准，但 UI 明示“豁免不计为通过”。P0 永不因 waiver 通过；P2/P3 不阻断也不开放豁免。

### D3 豁免有目标、时限与审批人

- 豁免只允许 `test_case`（同对象 active 用例）或 `blocker`（同对象 open 阻断）；P0/P2/P3 拒绝。
- `expires_at` 必须是合法 RFC3339 且晚于当前时间；`revoked_at` 保留撤销事实；同一目标不允许重复生效豁免，返回 Conflict。
- 到期或撤销后门禁立即恢复阻断；历史豁免仍可读，不删除。
- 阻断解决必须填写 `resolution` 并写 `resolved_at`；更新带 `expectedRevision`，冲突返回 Conflict。已解决阻断不再阻断，但仍保留历史。

### D4 发布引用只能指向同对象的 approved 决定

- `decision_id` 使用 `(id, project_id)` 复合外键，服务层再校验决定属于同项目同对象且 `conclusion=approved`，避免跨对象引用。
- 发布名称必填；渠道/URL/备注可空；发布引用只追加，不提供编辑/删除。
- 归档项目拒绝新决定、阻断更新/新建、豁免和发布引用；历史决定/阻断/豁免/发布引用只读可查。

### D5 UI 展示门禁明细，不用单一绿色百分比

对象详情“测试用例与运行”之后、“试玩区”之前增加“验收与发布”：

- 设计基线（默认最新 approved）与构建（默认最新 success）选择；门禁状态、原因和 approvable 明确文本化。
- 强制/可选用例明细显示状态、原因、运行构建/结果/revision/证据可读性与豁免到期；P0/P1 阻断按等级展示，支持解决；豁免列表显示目标、批准人、到期与生效状态。
- 决定区只展示历史不可变决定和快照摘要；批准入口在 `!approvable` 时禁用并解释，默认结论为 rejected；approved 决定卡片提供追加发布引用。
- 归档隐藏全部写入口；760px 单列；尊重 reduced-motion；不显示验收通过百分比。

## 3. 备选方案

| 方案 | 结论 |
|---|---|
| 在 `game_tests` 上加 object/decision 字段 | 否决：整项目测试轮次与对象级审批语义不同，会破坏台账 |
| 门禁结果落一张可变汇总表 | 否决：后续运行/豁免变化会让历史决定失真；决定必须固化快照 |
| 决定允许更新/撤回 | 否决：审批结论应不可变；变更应追加新决定并引用旧决定 |
| 豁免只存在备注文本 | 否决：无法计算到期、撤销与阻断恢复 |
| P0 允许豁免 | 否决：P0 是不可接受的数据/核心功能风险，必须修复或拒绝 |
| P2/P3 也做豁免 | 暂缓：P2/P3 不阻断，增加审批噪音；待项目政策需要时再扩展 |
| 发布引用自由填构建/版本 | 否决：必须绑定 approved 决定，保持“决定→发布”追溯 |
| **四表 + 派生门禁 + 不可变决定 + 限时豁免 + approved 决定发布引用** | **采纳（W5b）** |

## 4. 影响与兼容

- 数据库：v114 纯新增四表与索引；旧库按迁移链升级，不重排 v111–v113。
- 备份：新增四表，规则 691–694；恢复按依赖顺序；旧备份没有四表时按空表处理。
- IPC：新增 `game_content_acceptance_overview`、`game_content_acceptance_decision_create`、`game_content_acceptance_blocker_save`、`game_content_acceptance_waiver_create`、`game_release_ref_create`；参数 camelCase，阻断更新带 revision。
- 前端：新增 `GameAcceptanceSection.tsx`，对象详情插入验收区；`GameContentDialog.test.tsx` 补 5 个 IPC mock，新增独立组件测试。
- 兼容：W5a 用例/运行、W4 设计版本/试玩、`game_builds`/`game_tests` 台账语义不变；门禁只读既有事实，不回写运行或用例。
- 已知限制：尚无自动执行器与真实发布通道，构建 success 与运行 passed 仍是人工/外部登记事实；发布引用只是登记，不代表已发布。

## 5. 验证

- 后端测试：隔离副本 `tmp/experiments/w5b-isolated` 复制 W5b 后端改动，排除共享工作树其他任务的未提交改动；`cargo build --tests` 成功，测试 exe 嵌入 Common Controls v6 清单后执行 `commands::game_content::tests`，**26 passed / 0 failed**，含 v114 四表迁移与备份登记、P0 门禁、阻断 revision/豁免校验、仅 approved 决定可发布引用。
- 前端：`GameAcceptanceSection.test.tsx` 6 passed、`GameContentDialog.test.tsx` 26 passed（合计 32 passed）、`npm run typecheck` exit 0、`npm run docs:check` Result OK。
- 真机（2026-11-28，隔离数据 `tmp/debug/game-content-w5b-acceptance`，v113→v114）：成功构建 + 可读证据通过运行 → 门禁 pass/approvable → P0 阻断变 blocked → 解决 P0 恢复 pass → P1 阻断变 blocked → 限时豁免 P1 变 waived/approvable → 追加 approved 决定并固化 `gate_status=waived` 快照 → 绑定发布引用 → 完整备份含 decisions/blockers/waivers/release_refs=1/2/1/1 → 导入后计数与决定/引用一致 → 正常退出重启读回 → 归档后写入入口隐藏且直接 IPC 追加决定/发布引用/重复豁免均被归档只读拒绝。截图与脚本见 `tmp/acceptance/game-content-w5b/`。
- 400px/760px：WebView2 工作台原生最小宽 960，CDP `Emulation` 设 760 后 `window.innerWidth` 仍为 1200，未取得真实窄视口；CSS 静态检查 760px 单列，不宣称 400px 或 760px 真机通过。
- 结论：W5b 后端、前端与真机主流程通过；自动构建/测试执行、真实发布通道与窄视口真机验收不在本切片范围。
