# ADR-NOVEL-009｜人物弧光、关系阶段历史与 Story Thread 模型

- 状态：**Accepted**（2026-11-27，v106、11 个命令、前端两模块与真实桌面 Dev 验收已完成）
- 日期：2026-11-27
- 依据：[08 人物弧光与关系演变](target-v1.1/08-人物弧光与关系演变.md)、[09 主线支线、伏笔与悬念管理](target-v1.1/09-主线支线、伏笔与悬念管理.md)、[03 领域架构](target-v1.1/03-目标领域架构与模块边界.md)、[18 UI/UX 规范](target-v1.1/18-UIUX、导航与效率规范.md)
- 关联：[ADR-NOVEL-008](ADR-NOVEL-008-故事时间线、叙事呈现与场景规划模型.md)、[ADR-NOVEL-007](ADR-NOVEL-007-大纲节点模型与章节弱引用.md)

## 1. 背景与复用调查

Phase 3 需要在不破坏人物档案、关系主表和章节出场模型的前提下，补齐三类叙事事实：

| 事实 | 现有实现 | Phase 3 缺口 |
|---|---|---|
| 人物身份/背景/全局状态 | `novel_characters`（v59） | 不能把“变化轨迹”塞进一个全局状态字段 |
| 人物关系与方向 | `novel_character_relations`（v59） | 只有当前关系，没有阶段历史、有效区间与唯一当前阶段 |
| 人物出场 | `novel_entity_refs`（章节 × 人物、仅提及/实际出场） | 弧光/阶段不是出场记录，不能复用或改写它 |
| 章节/场景/事件/大纲 | v58、v102、v103 | 可作为弱引用目标；删除目标不能删掉弧光文字或 Thread 证据 |
| 剧情线 | `novel_plotlines`（v102） | Thread 需与剧情线、人物、事件、章节、场景多态关联 |

复用结论：弧光挂在人物档案上，关系阶段挂在关系主表上，Thread 挂在项目上；三者都只引用既有对象 ID，不复制对象本体，不改正文与章节出场 API。

## 2. 决策

### D1 人物弧光独立成表，同一人物允许多条

`novel_character_arcs`：

- 身份：`id`、`project_id`、`character_id`；`(character_id, project_id)` 复合外键指向人物，人物或项目删除时级联删弧光。
- 轨迹字段：`title`、`premise`、`initial_belief`、`initial_goal`、`inner_flaw`、`key_challenge`、`final_state`。
- 状态：`planned / in_progress / completed / reversed / abandoned`；状态是作者判断，不由正文或章节完成度推导。
- 同一人物可有多条并行或互斥弧光；上限 50 条/人物。

`novel_character_arc_nodes`：

- 节点类型：`setup / turn / crisis / choice / resolution / other`。
- 可空弱引用：`chapter_id`、`scene_id`、`timeline_event_id`、`outline_node_id`。
- 目标删除时只把对应列置空，**不删除节点文字**；项目归属由命令层校验，不能靠复合外键把 `project_id` 一并置空。
- 节点上限 200 条/弧光。

### D2 关系阶段保留历史，方向仍由关系主表决定

`novel_relation_stages`：

- 身份：`id`、`project_id`、`relation_id`；`(relation_id, project_id)` 复合外键指向关系主表，关系删除时级联删阶段。
- 阶段事实：`label`、`relation_type`、`change_reason`、`chapter_id`、`scene_id`、`start_event_id`、`end_event_id`、`effective_from`、`effective_to`、`is_current`、`sort_order`。
- 方向不在阶段表重复存储：`fromName → toName` 由关系主表提供，阶段只记录该方向下的阶段变化。
- `is_current=1` 的部分唯一索引保证同一关系最多一个当前阶段；保存新当前阶段时，旧当前阶段在同一事务内降为 0。
- 阶段上限 100 条/关系；有效区间是自由文本，不伪造日期解析。

### D3 Story Thread 区分四类，位置/预期/实际回收分角色

`novel_story_threads`：

- `thread_kind`：`foreshadow / clue / mystery / unresolved`，对应伏笔、线索、悬念、未收束剧情。
- `status`：`planned / planted / active / partially_resolved / resolved / abandoned`。
- 字段：`title`、`description`、`importance`（1–5）、`expected_payoff`、`actual_payoff`。
- 上限 1000 条/项目。

`novel_story_thread_links`：

- `role`：`setup / expected_payoff / actual_payoff / related / evidence`。
- 角色 → 目标类型：
  - 设置位置、预期回收、实际回收：只允许 `chapter / scene`；
  - 相关对象：只允许 `character / plotline / timeline_event`；
  - 证据：允许 `chapter / scene / timeline_event`。
- 多态关联不做无校验 JSON；每次写入校验目标属于当前项目。目标删除后保留 link 行，快照标记 `invalid` 并提示“关联目标缺失”。
- 上限 100 条/Thread。

`novel_story_thread_status_history`：

- 只在状态实际变化时追加：`from_status`、`to_status`、`reason`、章节/场景/事件快照、`changed_at`。
- 新建时记录首条 `→ planned/planted/...`；同状态重复保存不追加。
- 状态历史是作者操作的审计事实，不作为自动推断依据。

### D4 提醒只提示，不自动改状态

快照按以下规则生成 warning：

1. `invalid_link`：关联目标已不存在；保留证据，要求作者重新定位或解除关联。
2. `expected_position_reached`：预期回收位置已有正文（章节字数 > 0）或场景已写出，但 Thread 仍是未收束状态；只提示检查。
3. `resolved_without_actual`：状态为 `resolved` 但无有效 `actual_payoff` 关联；提示补证据或确认无需定位。

**章节写完、场景写出、正文保存都不会自动把 Thread 改成 `resolved`。** 实际回收必须由作者在表单中显式保存状态并确认。

### D5 v106 纯追加迁移，六表登记备份

- 新增 **v106**（v105 游戏内容之后追加）：六张表、关系 `(id, project_id)` 唯一索引、阶段当前唯一部分索引、反查索引。
- 不改 v58/v59/v95/v102/v103 已发布迁移；旧库启动自动建表。
- `EXTENDED_TABLES` 登记六表；`restore_order` 670–675：arcs → arc_nodes → relation_stages → threads → links → status_history。
- 目标删除的弱引用采用单列 `ON DELETE SET NULL`，避免 SQLite 复合外键把 NOT NULL 的 `project_id` 置空导致约束失败；项目归属由 `ensure_chapter/scene/event/outline` 校验。

### D6 UI 与 Profile

- `CharacterArcPanel`：人物选择、弧光 CRUD、节点 CRUD（章节/场景/事件/大纲四类关联）、关系阶段 CRUD 与唯一当前阶段开关。
- `StoryThreadPanel`：类型/状态/搜索筛选、Thread CRUD、五类关联选择、warnings、状态历史、设置/预期/实际回收分区。
- Profile 模块由 10 个增为 12 个：`characterArcs` 归「设定」，`threads` 归「故事规划」；一级分组仍为 6 个。
- 新增能力 `novel.characterArcs`、`novel.storyThreads`（available，provider v106）。
- 归档项目所有写入口禁用；旧布局无需迁移，缺失模块由 Profile 自动补齐。

## 3. 备选方案

| 方案 | 结论 |
|---|---|
| 把弧光塞进人物档案一个“成长”文本字段 | 否决：无法多弧光、无法关联节点、无法检索状态 |
| 关系历史全部压进关系主表描述 | 否决：丢失阶段、有效区间与唯一当前阶段 |
| 弧光节点用 `(chapter_id, project_id) ON DELETE SET NULL` 复合外键 | 否决：SQLite 会尝试置空 NOT NULL 的 `project_id`，目标删除时约束失败 |
| Thread 用一个 JSON 存多态关联 | 否决：无法校验目标归属、删除后无法定位失效证据 |
| 章节写完自动标记 Thread resolved | 否决：违背“作者确认”，会把未解释的伏笔误报为已回收 |
| **六表 + 11 命令 + 两个专业模块** | **采纳** |

## 4. 影响模块与文件

| 文件 | 变更 |
|---|---|
| `src-tauri/src/commands/novel_arcs_threads.rs` | v106 六表、六组枚举、11 命令、校验/快照/warnings/10 测试 |
| `src-tauri/src/db/mod.rs` | 注册 `MIGRATION_106` |
| `src-tauri/src/commands/mod.rs`、`src-tauri/src/lib.rs` | 模块声明与 11 命令注册 |
| `src-tauri/src/commands/backup.rs` | 六表 `EXTENDED_TABLES`、restore_order 670–675、中央往返用例 |
| `src/workbench/creative/novel/arcsThreads.ts` | 类型、枚举标签、草稿、即时校验、筛选/warnings/历史/目标标签 |
| `src/workbench/creative/novel/CharacterArcPanel.tsx` | 弧光/关系阶段双页签 |
| `src/workbench/creative/novel/StoryThreadPanel.tsx` | 伏笔/线索/悬念/未收束剧情面板 |
| `src/workbench/creative/novel/ipc.ts` | 11 个类型化 IPC 包装 |
| `src/workbench/creative/novel/modules.tsx`、`novel.css` | 模块注册与样式 |
| `src/workbench/creative/types.ts`、`src/workspace/workspaceProfiles.ts` | 模块 ID、能力、12 模块 6 分组 |
| `docs/novel-workspace/16`、`00`、`14`、`target-v1.1/20/21` | 执行记录、索引与路线状态 |

## 5. 验证

- Rust：`novel_arcs_threads::tests` **10/10 passed**，覆盖 v106 建表/空快照、弧光与节点四类弱引用、删章后节点保留且引用置空、关系阶段当前唯一、Thread 四类/角色目标校验/失效 target/warnings/状态历史、归档只读、上限与跨项目拒绝。
- 备份：`novel_workspace_project_roundtrips_in_full_and_quick_backup` **1/1 passed**，Full/Quick 都恢复六表、节点四类引用、当前阶段标记、Thread 三/四类关联与状态历史。
- 前端：`arcsThreads.test.ts` **9/9**、`Phase3Panels.test.tsx` **5/5**、Profile **24/24**、导航契约 **44/44**、布局编辑器 **5/5**；本任务定向 **158 + 49** 项通过，最终合并复跑 **207/207（14 文件）**；`npm run typecheck` exit 0，`docs:check` 0 broken links，架构守卫无本任务文件。
- 真机 Dev：隔离库 v104 → v106，真实桌面与 SQLite 验证：2 条同人物弧光、节点同时关联章节/场景/事件/大纲、3 个关系阶段且仅 1 个当前、Thread 悬念+线索两类、设置位置（场景）/预期回收（章节）/实际回收（章节）分开、章节 99 字已写完时 Thread 仍 `planned` 并只提示、显式改 `resolved` 后缺实际位置提示、补实际位置后提示消失、两条状态历史、重启持久化、人物 2/关系 1/章节出场引用 1 与正文 99 字未变。证据见 `tmp/acceptance/novel-phase3-20261127/`。
- 未做：归档只读的 Phase 3 真机矩阵（Rust/组件测试覆盖）；窄窗/DPI/主题矩阵；Agent operation；知情状态；版本历史与连续性检查。

## 6. 回滚与兼容

- 回滚 UI/命令：停止注册与调用 11 个命令，保留 v106 表数据；旧人物/关系/正文 API 不变。
- 回滚迁移：SQLite 删表/删索引需重建；本工作包不做破坏性回滚，恢复使用包含六表的备份。
- 兼容：v105 旧库启动自动建 v106；旧布局缺少 `characterArcs`/`threads` 时由 Profile 追加；人物档案、关系主表、章节出场与正文保存路径未改。
- 删除影响：章节 / 卷删除时弧光节点、关系阶段、状态历史的章节引用置空并保留文字；Thread 章节 / 场景弱引用 link 行保留并标 `invalid`；删除前影响可经 `novel_chapter_delete_impact` / `novel_volume_delete_impact` 预读。本能力零迁移。
- 公开契约：新表、命令名、能力 ID 与备份恢复序号是新增契约，不改既有命令签名。

## 7. 未做 / 边界

- 知情状态（谁知道什么、信息来源、误解）未建表，按 08 §4 留待后续。
- 弧光节点/关系阶段不提供拖拽排序与批量移动，排序靠 `sort_order` 表单值。
- Thread 关联 `role` 已固定五类，但 link 级备注 `note` 未在 UI 暴露输入。
- 连续性检查不读取 Thread/warnings 生成 Finding，仍归 Phase 5。
- 初始阶段只读先行；当前弧光/节点/阶段/Thread的CLI写入已接通，具体操作和验证边界见[接入规范](10-Agent与外部接口接入规范.md)。


## 卷章级联的版本一致性补充（2026-12-03）

章节/卷删除会经外键解除节点、阶段和线索状态历史定位，原路径没有推进这些资源的版本。现于删除前按项目捕获受影响子资源及去重父资源，删除后在原事务各推进一次，文字和状态历史保持原语义。卷内多章、多节点同时影响同一弧光时，父版本仍只推进一次；不按每个子行重复触发版本。场景已有捕获/收尾模块扩展到章节/卷，不引入第二套版本表或后台补偿任务。事务失败必须同时撤销定位与所有版本；定向自动化已验证，原生联动待验。

## 当前人物关系与伏笔证据身份（2026-12-08）

保存当前关系阶段时，在同一事务同步主关系的类型，人物和图谱读取相同事实。取消或删除当前阶段时沿用最后确认的关系类型，历史不会被用来猜测现状。已有阶段的关系编辑禁止换人或反转方向。当前阶段仍存在时，由该阶段修改其类型。若同方向同类型的关系已存在，整次写入回滚并要求先处理重复关系。

伏笔的完整关联集合仍可一次保存。角色、目标种类和目标 ID 均相同的关联复用原行 ID，备注可原位更新。移除后重新添加获得新 ID。已存连续性证据继续引用当时的关联，删除的关联在历史证据里仍可识别。两项变更复用现有表、主键和外部接口。
