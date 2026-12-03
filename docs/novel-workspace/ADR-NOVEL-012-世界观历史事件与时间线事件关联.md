# ADR-NOVEL-012｜世界观历史事件与时间线事件的双语义关联

- 状态：Proposed（**2026-11-28 修订第 1 版**：通用关联 + `role` 条件约束；`worldview_history` 的写入校验已在代码落地，**迁移仍不实施**）
- 日期：2026-11-28
- 关联：[ADR-NOVEL-008](ADR-NOVEL-008-故事时间线、叙事呈现与场景规划模型.md)、`docs/novel-workspace/06-世界观设定与章节引用.md`、`08-导航沉浸与跨模块协作.md`、`09-UIUX与响应式规范.md`

## 修订记录

| 版本 | 日期 | 变更 | 原因 |
|---|---|---|---|
| v0 | 2026-11-28 | 初稿：把 `entity_type='worldview'` 与「历史事件」绑定，要求目标必须是 `kind='event'` | 只考虑了「历史事件 ↔ 时间线事件」这一种用法 |
| **v1（当前）** | 2026-11-28 | 改为**通用关联 + role 条件约束**：任何 kind 都可被事件关联；仅 `role='worldview_history'` 才要求 `kind='event'`；写入时按 role 校验，旧行只读兼容 | 初稿与 `TimelinePanel` 的真实行为冲突——时间线事件一直允许关联地点/势力/物品/能力；按初稿实施会突然禁止既有合法用法 |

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
2. **最小关联：复用现有表，不新增迁移**。`novel_timeline_event_links` 的 `entity_type` 已含 `worldview`，且已有 `UNIQUE (project_id, event_id, entity_type, entity_id)`。v1 的约定分两层：
   - **通用层（任何 kind 都允许）**：`entity_type = 'worldview'` + `entity_id = novel_worldview_entries.id`，`role` 为任意值（含空串与历史旧值如 `location` / `faction`），语义是「时间线事件牵涉到这条世界观资料」，与 `TimelinePanel` 现有能力一致。命令层只校验**条目存在且同项目**。
   - **历史语义层（受限）**：仅当 `role = 'worldview_history'` 时，才要求目标条目 `kind = 'event'`，语义是「这条世界观历史事件与本时间线事件指同一段历史」。不合规时命令层返回 `Validation` 错误，错误信息区分「条目不存在」与「kind 不匹配」。
   - `role` 比较按 **trim 后精确匹配、区分大小写**；`'WORLDVIEW_HISTORY'` 不视为历史 role，按通用层处理。
   - `role` 无 CHECK 约束、本轮**不新增**约束（SQLite 加 CHECK 需重建表，代价与收益不匹配）。
3. **稳定 ID 与作用域**：link 行沿用现有 `id`（UUID）+ `project_id`；`project_id` 必须与事件、世界观条目同项目，由命令层校验；唯一约束保证「一个事件对同一条世界观条目只挂一条 link」，不因多次点击产生重复。
4. **删除与解绑语义**：
   - 删除时间线事件：`novel_timeline_event_links` 已有 `(event_id, project_id)` 复合外键 `ON DELETE CASCADE`，关联自动消失。
   - 删除世界观条目：`entity_id` 是多态列、**无外键**，不会级联——**本轮已在 `novel_worldview_delete_impl` 同一事务内清理**（`WHERE project_id = ? AND entity_type = 'worldview' AND entity_id = ?`）。同名清理义务同步适用于 `novel_character_delete_impl` 对 `novel_timeline_event_links` / `novel_scene_links` 的显式清理。
   - 解绑（用户在 UI 取消关联）走现有 `novel_timeline_event_links_set` 的「先清后插」语义；单条解绑等价于「set 时不带该 link」。
5. **旧数据兼容**：既有 `entity_type='worldview'` 的 link 行（`role` 为空串、`location`、`faction` 等历史值）保持可读、可解绑，**不批量回填、不改写 `role`、不做数据迁移**。写入校验只作用于新写入；读取路径不因 role 变化而新增过滤。因此旧备份仍可原样恢复（`novel_timeline_event_links` 已在 `BACKUP_TABLES` 内，结构不变）。
6. **连续性消费方式（下一阶段）**：`novel_continuity.rs` 已读取 `novel_event_presentations`。加入关联后可扩展两类检查，且都是「可核对」而非猜测：
   - 「世界观历史事件有条目、时间线里没有对应事件」→ info 级提示（资料未接入时间线）；
   - 「时间线事件声称是历史延续，但从未在任何章节呈现」→ 与现有 `presentation` 缺失检查合并，不重复造规则。
   任何检查都不得用 `novel_entity_refs.sort_order` 推断发生时间（见本轮 P1-A 修复）。
7. **UI 口径（下一阶段）**：世界观历史事件详情的「故事发生时间」一格继续保持「暂未提供」，**只有**在存在 `role='worldview_history'` 关联且关联事件有可判定 `time_kind` 时才显示「见时间线：<事件名>」，并明确标注来源是时间线事件；届时改成「暂无时间表达」而不是伪造区间。

## 落地形态

| 项 | 状态 | 说明 |
|---|---|---|
| 迁移 | **无**（复用 v103 的 `novel_timeline_event_links`） | 结构不变，`entity_type='worldview'`、`role` 列早已存在 |
| 写入校验 | **已实现**（本轮 P1-2） | `novel_timeline_event_links_set_impl`：同项目校验永远生效；仅 `role` trim 后等于 `worldview_history` 时追加 `kind='event'` 校验 |
| 删除清理 | **已实现**（本轮 P1-1） | `novel_worldview_delete_impl` 同事务清理 `entity_type='worldview'` 的 timeline link；`novel_character_delete_impl` 同事务清理 character 的 timeline link 与 scene link |
| 接口 | 不新增 Tauri command；读取复用事件快照 | 无兼容性变化 |
| 测试 | 已补 | 通用 link 到 location/faction/item/ability 通过；`worldview_history` 指向非 event 拒绝、指向 event 通过；旧空 role 行仍可读可解绑；项目隔离；角色值大小写/空白口径 |
| 连续性消费 | **下一阶段** | 见决策 6，不得用 `sort_order` 推断时间 |
| UI 时间格 | **下一阶段** | 见决策 7，「暂未提供」保持 |

## 后果

正面：

- 历史资料与故事时间各自保持原语义，不为了「看起来关联」而塞假日期。
- 复用已有表与唯一约束，零迁移、零备份格式变化。
- `entity_type='worldview'` 的通用关联能力与 `TimelinePanel` 现有交互一致，不因 ADR 落地而回退用户已有用法。
- 删除语义明确：事件侧外键级联自动，条目侧由命令层同事务显式清理（本轮已实现并有回滚测试）。

代价：

- `entity_id` 是无外键多态列，清理义务靠命令层实现与测试兜底；新增「可被 link 的实体类型」时必须同步补删除清理，否则会留下悬空 link。
- `role='worldview_history'` 仍是约定值而非约束值，靠命令层校验与文档共同守护；若将来要强约束，只能追加新的 CHECK（SQLite 需重建表），本 ADR 明确**暂不**这么做。
- 「历史事件 ↔ 时间线事件」这一层语义只在新写入时成立，历史行中可能存在「本该是 worldview_history 但 role 为空」的关联；本轮选择**不回填**（避免静默改写用户数据），因此连续性消费上线前需要一次只读盘点。

## 不变量

1. 时间事实只有一个来源：`novel_timeline_events`（含 `time_kind='unknown'` 也算事实：明确「未知」）。
2. 世界观历史事件详情不得把章节引用区间当作故事发生时间。
3. 同一 `(project_id, event_id, 'worldview', entity_id)` 只允许一条 link。
4. 跨项目关联一律拒绝。
5. 删除世界观条目必须清理其 `entity_type='worldview'` 的 link；删除人物必须清理其 `entity_type='character'` 的 timeline link 与 scene link（同一事务内）。
6. `entity_type='worldview'` 允许关联任意 kind 的条目；只有 `role='worldview_history'` 要求目标 `kind='event'`。
7. 既有 role 值（空串、`location`、`faction` 等）不因本 ADR 而失效，只读与解绑保持可用，不做回填。
8. 本轮与后续实现都不得为此新增数据库迁移或改变已发布表结构。


## 类型变更与删除的实现补充（2026-12-03）

已被场景/时间线作为地点使用的location，在解除绑定前不能改成其他kind；已被trim后role精确匹配worldview_history使用的event，同样须先解绑再改kind。普通改名、历史不合法关联的读取与解绑仍可进行，不借类型编辑批量清空关联。使用Rust trim匹配已有规则，包含Unicode空白，大小写语义不变。

实体删除在同一事务清理已有强关联并推进场景、时间线和章节资料的受影响聚合版本；完整关联内容参与删除预览指纹，不能仅凭数量和主行更新时间确认。kind变化还推进相关章节资料聚合版本，使旧分组排序失效。既有表与外键保持不变，无迁移；自动化已验证，CLI真实进程与原生联动的最终结论见接入规范。
