# ADR-NOVEL-007｜大纲节点模型与章节弱引用

- 状态：Proposed（Phase 1 实施前评审）
- 日期：2026-11-26
- 关联：`target-v1.1/05-故事结构与大纲系统.md`、`16-领域数据模型与迁移策略.md`、`ADR-NOVEL-004`

## 背景

Phase 1 需要 Story Brief、Outline、Plotline、Beat，同时保持“正文只存 `novel_chapters.content`”和“旧项目可直接写正文”。若为每种节点建独立表，会产生大量相似 CRUD；若全部塞进无类型 JSON，则无法约束节点类型、循环和排序。

## 决策

1. **单一树表**：`novel_outline_nodes` 用 `parent_id` 表达层级，用 `node_kind` 强类型区分 `act/arc/plotline_ref/beat/chapter_ref/scene_ref/note`，不为 Outline/Beat 各建一套树。
2. **Project 即 Outline 根**：不建单独的 `novel_outlines` 表；一个小说项目只有一棵大纲树。
3. **Beat 是节点类型**：Phase 1 的 Beat 复用 `title/summary/status/target_chapter_id`；变化前后、参与者、事件等结构化字段在 Phase 1 不展开，避免提前造宽表。
4. **章节弱引用**：`target_chapter_id` 可空，`ON DELETE SET NULL`；删除章节不删除大纲节点，节点保留并显示“目标章节已删除”。
5. **Plotline 独立且多对多**：`novel_plotlines` 保存主线/支线；`novel_outline_node_plotlines` 连接节点与剧情线。一个节点可属于多条 Plotline，不把 Plotline 固定成树分支。
6. **Story Brief 一对一**：`novel_story_briefs.project_id` 主键；作品名与项目名分离；目标字数仍只存 `novel_project_settings.target_words`，Brief 不再建第二个目标字段。
7. **循环与排序在命令层校验**：数据库只能阻止直接自指；祖先链循环、跨项目父节点、排序越界和批量移动由 Rust 命令在事务内校验。`sort_order` 限制 `0..1_000_000`，单组上限 500。
8. **归档只读**：读取允许，任何 Brief/Outline/Plotline 写入必须校验 `kind=novel` 且 `status=active`。
9. **不暴露 Agent 工具**：Phase 1 只做 UI/IPC 最小闭环；目标 operation 在权限、并发和测试齐备前不注册。

## 候选表结构

> 迁移号尚未分配：当前工作区最新为他人未提交的 v101，本 ADR 不占用号码。以下为评审用结构，不是已应用迁移。

### `novel_story_briefs`

```sql
project_id TEXT PRIMARY KEY REFERENCES workspace_projects(id) ON DELETE CASCADE,
title TEXT NOT NULL DEFAULT '',
genre TEXT NOT NULL DEFAULT '[]',        -- JSON 字符串数组
audience TEXT NOT NULL DEFAULT '',
premise TEXT NOT NULL DEFAULT '',
logline TEXT NOT NULL DEFAULT '',
theme TEXT NOT NULL DEFAULT '',
synopsis TEXT NOT NULL DEFAULT '',
tone TEXT NOT NULL DEFAULT '',
pov_strategy TEXT NOT NULL DEFAULT '',
tense TEXT NOT NULL DEFAULT '',
planned_deadline TEXT,                   -- YYYY-MM-DD，可空
constraints TEXT NOT NULL DEFAULT '[]',  -- JSON 字符串数组
status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','locked')),
created_at TEXT NOT NULL,
updated_at TEXT NOT NULL
```

### `novel_outline_nodes`

```sql
id TEXT PRIMARY KEY NOT NULL,
project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
parent_id TEXT REFERENCES novel_outline_nodes(id) ON DELETE CASCADE,
node_kind TEXT NOT NULL CHECK (node_kind IN ('act','arc','plotline_ref','beat','chapter_ref','scene_ref','note')),
title TEXT NOT NULL,
summary TEXT NOT NULL DEFAULT '',
status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','drafting','written','revised','dropped')),
target_chapter_id TEXT REFERENCES novel_chapters(id) ON DELETE SET NULL,
sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
created_at TEXT NOT NULL,
updated_at TEXT NOT NULL,
CHECK (parent_id IS NULL OR parent_id <> id)
```

索引：`(project_id, parent_id, sort_order, created_at)`、`(project_id, node_kind, status)`、`(target_chapter_id)`。

### `novel_plotlines`

```sql
id TEXT PRIMARY KEY NOT NULL,
project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
name TEXT NOT NULL,
kind TEXT NOT NULL DEFAULT 'main' CHECK (kind IN ('main','sub','romance','mystery','character','other')),
core_question TEXT NOT NULL DEFAULT '',
summary TEXT NOT NULL DEFAULT '',
status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','resolved','abandoned')),
sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
created_at TEXT NOT NULL,
updated_at TEXT NOT NULL
```

索引：`(project_id, status, sort_order, created_at)`、`(project_id, kind)`。

### `novel_outline_node_plotlines`

```sql
id TEXT PRIMARY KEY NOT NULL,
project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
node_id TEXT NOT NULL REFERENCES novel_outline_nodes(id) ON DELETE CASCADE,
plotline_id TEXT NOT NULL REFERENCES novel_plotlines(id) ON DELETE CASCADE,
created_at TEXT NOT NULL,
UNIQUE (project_id, node_id, plotline_id)
```

索引：`(project_id, plotline_id, node_id)`。

## 后果

正面：
- 旧项目无需填 Brief 或 Outline；没有大纲节点也可继续写正文。
- 节点类型、目标和排序可查询，不依赖不可校验的大 JSON。
- 删除章节不会破坏大纲计划；删除节点时子节点按显式确认级联。
- 目标字数只有一个来源。

代价：
- 所有写入必须经过命令层校验，尤其是父链循环和跨项目引用。
- 单一节点表需要 `node_kind` 白名单与前端类型同步。
- Beat 的高级字段延后，Phase 1 只提供标题/摘要/状态/目标章节。

## 不变量

1. Chapter 正文唯一来源；Outline 节点不保存正文。
2. 大纲调整不自动改正文，正文修改不自动改大纲摘要。
3. 节点父链不得形成循环；父节点必须属于同一项目。
4. `target_chapter_id` 必须属于同一项目；章节删除后置空。
5. Plotline 关联节点必须同项目；解除关联不删除任一实体。
6. 归档项目写入拒绝；读取保留。
7. 新增表必须登记 `BACKUP_TABLES`，并覆盖迁移升级/备份往返测试。

## 待评审问题

- UI 采用一个“故事规划”模块内含企划/大纲/剧情线三个页签，还是拆成两个模块？本 ADR 建议单模块三页签，减少一级导航。
- Phase 1 是否允许删除带子节点的 Outline 节点？建议弹窗展示影响后级联删除，事务提交。
- `node_kind=chapter_ref` 是否只作为快捷引用而不承载子节点？建议 Phase 1 允许子节点，避免额外限制；后续按真实使用收紧。
