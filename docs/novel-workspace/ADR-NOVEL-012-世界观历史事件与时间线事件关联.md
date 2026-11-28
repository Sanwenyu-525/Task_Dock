# ADR-NOVEL-012｜世界观历史事件与时间线事件的双语义关联

- 状态：Proposed（本轮只定方案，**不实施迁移、不改代码**）
- 日期：2026-11-28
- 关联：[ADR-NOVEL-008](ADR-NOVEL-008-故事时间线、叙事呈现与场景规划模型.md)、`docs/novel-workspace/06-…事件与时间线…`、`08-导航沉浸与跨模块协作.md`、`09-UIUX与响应式规范.md`

## 背景

小说工作空间里存在两个都叫「事件」的对象，语义完全不同却常指向同一段历史：

| 对象 | 存哪 | 回答的问题 | 现有字段 |
|---|---|---|---|
| 世界观历史事件 | `novel_worldview_entries`（`kind = 'event'`） | 「世界上发生过什么」——背景设定、年表、势力沿革 | `name / description / tags / sort_order`，无时间字段 |
| 时间线事件 | `novel_timeline_events` | 「故事里何时、谁参与、与其它事件的先后/因果」 | `time_kind`（四值）、`time_precision`（八值）、`start/end_value`、`relative_anchor_event_id`、状态 |
| 叙事呈现 | `novel_event_presentations` | 「读者在第几章/第几场、以何种方式得知」 | `chapter_id / scene_id / presentation_order / presentation_mode / disclosure_level` |
| 事件关联 | `novel_timeline_event_links` | 「这个事件牵涉哪些人物/世界观条目/剧情线/大纲节点」 | `entity_type`（`character / worldview / plotline / outline_node`）、`entity_id`、`role`、`note` |

P2 导航收敛后，世界观历史事件不再有独立一级入口，而由「世界观资料」按 `kind = 'event'` 分派只读详情。于是用户在同一个页面里同时看到「历史事件（背景资料）」与「时间线（故事发生顺序）」，两者目前**互不引用**：一个「篮球队重组」的历史事件条目与时间线里同名事件是两条孤立记录，连续性检查也无法判断「这段历史是否被正文明示/暗示过」。

直接把两者合并成一张表是最省事的错解：世界观条目没有时间表达，时间线事件有 `time_kind = unknown` 与相对锚点，合并会强迫「大概在王朝中期」这类背景资料填日期，违反 ADR-NOVEL-008 的第一条不变量。

## 决策

1. **双语义、单事实**：世界观历史事件是「世界背景/历史资料」，时间线事件是「故事内实际发生的时间、参与方、时间关系、叙事呈现」。同一段历史可以**同时**存在于两处，但**事实只写一份**：
   - 时间事实只写在 `novel_timeline_events`（世界观条目永不承载日期，避免两处日期不一致）；
   - 背景叙述（发生了什么、影响、传说口径）只写在 `novel_worldview_entries.description`；
   - 关联只记录「这两条指的是同一段历史」，不复制对方字段。
2. **最小关联：复用现有表，不新增迁移**。`novel_timeline_event_links` 的 `entity_type` 已含 `worldview`，且已有 `UNIQUE (project_id, event_id, entity_type, entity_id)`。约定：
   - `entity_type = 'worldview'`
   - `entity_id = novel_worldview_entries.id`（且该条目 `kind = 'event'`，由命令层校验）
   - `role = 'worldview_history'`（新约定值；`role` 无 CHECK 约束，旧行的 `''` 与 `'location'` 等历史值继续合法）
   - `note` 记录人工说明，如「同一事件的背景口径」
3. **稳定 ID 与作用域**：link 行沿用现有 `id`（UUID）+ `project_id`；`project_id` 必须与事件、世界观条目同项目，由命令层校验；唯一约束保证「一个事件对同一条世界观历史事件只挂一条 link」，不因多次点击产生重复。
4. **删除与解绑语义**：
   - 删除时间线事件：`novel_timeline_event_links` 已有 `(event_id, project_id)` 复合外键 `ON DELETE CASCADE`，关联自动消失，**无需额外实现**。
   - 删除世界观条目：`entity_id` 是多态列，**没有外键**，因此不会级联——必须在 `novel_worldview_delete_impl` 内删除对应 link（`WHERE project_id = ? AND entity_type = 'worldview' AND entity_id = ?`）。本 ADR 只定义该义务，**实现排到下一阶段**。
   - 解绑（用户在 UI 取消关联）走现有 `novel_timeline_event_links_set` 的「先清后插」语义；单条解绑等价于「set 时不带该 link」。
5. **旧数据兼容**：现有 `entity_type='worldview'` 的 link 行（`role` 为空串或其它值）保持可读、可解绑，不做回填、不改写 `role`；新语义只在写入时按约定产生 `role='worldview_history'`。**不做数据迁移**，因此不存在旧备份不兼容问题（`novel_timeline_event_links` 已在 `BACKUP_TABLES` 内，结构不变）。
6. **连续性消费方式（下一阶段）**：`novel_continuity.rs` 已读取 `novel_event_presentations`。加入关联后可扩展两类检查，且都是「可核对」而非猜测：
   - 「世界观历史事件有条目、时间线里没有对应事件」→ info 级提示（资料未接入时间线）；
   - 「时间线事件声称是历史延续，但从未在任何章节呈现」→ 与现有 `presentation` 缺失检查合并，不重复造规则。
   任何检查都不得用 `novel_entity_refs.sort_order` 推断发生时间（见本轮 P1-A 修复）。
7. **UI 口径（下一阶段）**：世界观历史事件详情的「故事发生时间」一格继续保持「暂未提供」，**只有**在存在 `role='worldview_history'` 关联且关联事件有可判定 `time_kind` 时才显示「见时间线：<事件名>」，并明确标注来源是时间线事件；届时改成「暂无时间表达」而不是伪造区间。

## 落地形态（下一阶段，本轮不实施）

| 项 | 计划 |
|---|---|
| 迁移 | **无**（复用 v103 的 `novel_timeline_event_links`） |
| 写入 | 扩展现有 `novel_timeline_event_links_set` 的可选校验：`entity_type='worldview'` 时校验条目 `kind='event'` 且同项目 |
| 删除清理 | `novel_worldview_delete_impl` 内追加一条 DELETE（幂等） |
| 接口 | 不新增 Tauri command；读取复用事件快照 |
| 测试 | 关联往返、重复 set 幂等、删条目后 link 消失、项目隔离、旧 `role=''` 行仍可读 |

## 后果

正面：

- 历史资料与故事时间各自保持原语义，不为了「看起来关联」而塞假日期。
- 复用已有表与唯一约束，零迁移、零备份格式变化。
- 删除语义明确：事件侧级联自动，条目侧由命令层显式清理。

代价：

- `entity_id` 无外键保护，清理义务靠命令层实现与测试兜底（一致性风险点，必须在实现阶段补测试）。
- `role='worldview_history'` 是约定值而非约束值，需要命令层与文档共同守护；若将来要强约束，只能追加新的 CHECK（SQLite 需重建表），本 ADR 明确**暂不**这么做。

## 不变量

1. 时间事实只有一个来源：`novel_timeline_events`（含 `time_kind='unknown'` 也算事实：明确「未知」）。
2. 世界观历史事件详情不得把章节引用区间当作故事发生时间。
3. 同一 `(project_id, event_id, 'worldview', entity_id)` 只允许一条 link。
4. 跨项目关联一律拒绝。
5. 删除世界观条目必须清理其 `entity_type='worldview'` 的 link。
6. 本轮与后续实现都不得为此新增数据库迁移或改变已发布表结构。
