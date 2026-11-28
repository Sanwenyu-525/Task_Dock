# ADR-0020 · 对象测试用例与只追加运行（W5a 切片）

- 状态：**Accepted（2026-11-27；W5a 主流程已真机验收，400px 视口未取得，W5b 未开始）**
- 日期：2026-11-27
- 依据：`docs/game-workspace/25-游戏内容测试与对象级验收规范.md`、`04-领域模型与数据字典.md` TestCase/TestRun、`09-分阶段实施路线图.md` W5 行
- 关联：[ADR-0018 设计版本与影响分析](0018-game-design-versions-impact.md)、[ADR-0019 试玩会话与观察](0019-game-playtest-feedback.md)

## 1. 背景与切片边界

W4 已提供对象、已批准设计版本、对象级影响面与试玩证据，但对象详情仍不能登记“这条设计要满足哪些可重复验证的用例”，也没有一条只追加的运行史。W5 的目标链路是“对象 → 设计版本 → 用例 → 构建 → 运行 → 缺陷/修复 → 复测 → 验收 → 发布引用”。本轮只落 **W5a：用例定义 + 运行记录**；验收决定、门禁汇总和发布引用留给 W5b。

**W5a 实现**：对象级测试用例、强制/可选标记、可选已批准设计版本绑定、用例修订；绑定同项目构建的只追加运行、实际结果、证据资源/时间点、执行来源/人/时间/环境、修复事项弱关联；对象详情用例区；运行历史读取用例快照；归档只读；备份登记。

**W5a 明确不实现**：验收结论与门禁（pass/fail/blocked/not_tested/stale/waived）、豁免与到期、发布版本/渠道引用、自动执行器或引擎启动、证据文件复制、缺陷等级/修复状态机、跨对象复制用例、用例删除。`game_builds` / `game_tests` 的人工登记语义不变；本切片不在 `game_tests` 上加对象语义。

## 2. 决策

### D1 新表而非改造现有 `game_tests`

`game_tests` 是“构建与测试”台账：标题/范围/结果/缺陷数/事项，服务于整项目测试轮次，不是对象级验收要求，也没有用例版本、用例快照或对象绑定。把对象用例塞进它的 `title/scope` 会产生两套相互冲突的语义。因此新增：

- `game_test_cases`：project/object、可选 `design_version_id`、标题、前置、步骤、预期、平台/环境、`mandatory`、`active/archived`、revision、备注、时间。
- `game_test_runs`：project/case、`case_revision`、`design_version_id` 快照、`case_snapshot_json`、必填 `build_id`、结果、实际结果、证据资源/时间点、来源、执行人/时间、环境、可选 `item_id`、备注、创建时间。

两表均登记 `BACKUP_TABLES`（规则 689/690）；迁移 **v113** 纯新增，不改 `game_tests`、`game_builds` 或 `game_content_objects`。

### D2 用例可修订，运行必须保存快照

用例是验证要求，允许修订（标题/步骤/预期/平台/强制标记/设计版本）。运行是不可变回执：

- 运行保存创建时的 `case_revision` 与完整 `case_snapshot_json`（标题、前置、步骤、预期、平台、强制、备注、对象、设计版本）。
- 用例编辑后旧运行仍按旧快照读取，不把新预期套到旧结果上；复测应追加新运行。
- 保存修订必须带 `expectedRevision`，过期返回 Conflict；用例不删除，只保留 `active/archived` 状态位。

### D3 用例绑定已批准设计版本，运行绑定现有构建

- 用例的 `design_version_id` 可空；一旦填写，必须是同项目、同对象、`approved` 的设计版本。这样用例不会指向未批准草案。
- 运行必须填写同项目已存在的 `build_id`；运行创建后构建可被删除，读取返回 `buildExists=false` 但保留运行事实。
- 运行创建校验 `expectedCaseRevision`；用例版本已变时返回 Conflict，避免用旧步骤解释新结果。
- 结果仅 `passed/failed/blocked/skipped/unknown`，是执行回执，不等同验收结论。失败/阻塞必须填写实际结果；不强制截图，证据可空。
- 证据只引用同项目已登记 `game_assets`；文件不可读时返回 `missing`，不丢运行。
- `item_id` 只弱关联同项目未归档事项；不新建事项，不复制缺陷状态。
- 归档项目/对象拒绝新用例、修订和新运行；历史用例/运行保留。

### D4 UI 只呈现事实，不伪造验收通过

对象详情在影响分析后、试玩区前增加“测试用例与运行”：

- 用例卡展示强制/可选、设计版本、revision、平台、前置/步骤/预期、最近运行与历史数量。
- 新建/编辑用例使用批准版本选择器；未绑定版本明确显示“未绑定”，不伪装。
- 运行表单选择构建、结果、实际、证据资源/时间点、来源、执行人/时间、环境、修复事项与备注；失败/阻塞前端同样要求实际结果。
- 运行历史按用例查看，显示构建失效、证据文件不可读、事项失效；单次通过只显示运行结果，不显示“验收通过”百分比。
- 归档项目/对象隐藏新建、编辑与运行入口；历史文本仍可读；400px 断点单列。

### D5 迁移编号与并发边界

v111（文件目录，`f2afe74`）与 v112（小说连续性，`41d293a`）已进入历史，W5a 使用 v113；W5a 的 `db/mod.rs`、`lib.rs`、`backup.rs` 只提交本任务 hunk。

## 3. 备选方案

| 方案 | 结论 |
|---|---|
| 扩展 `game_tests` 加 `object_id/case_id` | 否决：整项目测试轮次与对象级用例版本语义不同，会破坏既有台账 |
| 用例与运行合并成一张可变表 | 否决：原地改结果会覆盖历史，无法复测追溯 |
| 用例绑定任意设计版本 | 否决：验收要求必须指向已批准基线；草稿可继续在试玩区讨论 |
| 运行不存快照，读时 join 当前用例 | 否决：用例修订后旧运行会被错误重解释 |
| 运行允许编辑/删除 | 否决：执行回执应只追加；更正应追加新运行 |
| 运行时自动创建缺陷事项 | 否决：缺陷复用公共事项，需用户显式关联，不能由测试记录静默造任务 |
| 在本切片做验收决定/发布引用 | 暂缓：门禁需要 W5b 的用例汇总、证据过期与豁免政策；W5a 先保证运行事实可信 |
| **两表 + 用例修订 + 运行快照 + 弱引用 + 归档只读** | **采纳（W5a）** |

## 4. 影响与兼容

- 数据库：v113 纯新增两表两索引；不改已发布表和列；旧库按迁移链升级。
- 备份：新增 `game_test_cases`、`game_test_runs`，恢复顺序 cases→runs；规则版本 689/690。
- IPC：新增 `game_content_test_case_list/save`、`game_content_test_run_list/create`；参数 camelCase，保存/运行带 revision。
- 前端：新增 `GameQualitySection.tsx`，对象详情新增区；`GameContentDialog.test.tsx` 补 IPC mock；新增独立组件测试。
- 兼容：`game_tests`、`game_builds`、Playtest、设计版本与影响分析的既有语义不变；W5a 的“运行”不会被影响分析误并入既有 `game_tests` 计数（影响分析仍只读事项弱关联的台账）。
- 未回填：旧 `game_tests` 不自动转成对象用例或运行，避免按标题猜测对象归属。

## 5. 验证

- Rust：`commands::game_content::tests` **22 passed**，覆盖用例批准版本绑定、跨对象/跨项目拒绝、revision 冲突、运行快照、失败实际结果必填、构建/事项/证据校验、归档只读、v113 迁移与备份表登记。
- 前端：`GameContentDialog.test.tsx` 26 passed + `GameQualitySection.test.tsx` 6 passed = **32 passed**；`npm run typecheck`、前端构建、隔离 Tauri debug 构建 exit 0。
- 真机（2026-11-27，W4b `user_version=109` 副本升 **113**）：v2 已批准用例 revision 1 → 失败运行绑定构建/证据/修复事项 → 编辑 revision 2 → 通过复测（缺失证据标记）→ 旧运行仍为 revision 1 快照 → 失败运行清空实际结果被拒 → 过期 revision 返回 Conflict → 重启读回 1 用例/2 运行 → 完整备份（cases 1/runs 2）导入后 revision/状态一致 → 归档只读、恢复草稿 revision 9。用例 ID `a6fa32fb-8f63-4638-90d2-57a21825afe3`；运行 `14c907ea…`（failed r1）/`5d167bfd…`（passed r2）。
- 400px：WebView2 工作台原生最小宽 960，CDP 模拟与临时原生缩窗均未取得真实 400 CSS 视口，**不宣称 400px 通过**；CSS 静态检查 `.gc-quality-form` 在 760px 降单列，真实复测留给 W5b/专项。
- 结论：W5a 主流程真机验收通过；W5b 验收决定/门禁/豁免/发布引用未实现。完整证据见 `tmp/acceptance/game-content-w5a/evidence.md`。
