# ADR-NOVEL-007｜大纲节点模型与章节弱引用

- 状态：Accepted（Phase 1 已按本结构落地，v102）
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

### v155 企划采用关系

2026-12-08 新增节点对企划字段的显式采用。当前企划仍由 `novel_story_briefs` 管理。采用记录只冻结选定字段的原值与当时企划版本，逐字段比较当前值生成待复核状态。字段关系以独立行保存，关系版本由节点的独立版本行维护，以便查询下游、清空后拒绝旧写入，以及按依赖恢复。企划更新不自动重写大纲或正文。章节依据按节点的当前章节关联读取，变更关联也不会改写审校的历史证据。

## 落地表结构（v102）

> 迁移号已分配为 v102，落地于 `src-tauri/src/commands/novel_story_planning.rs`。以下为实际结构，与候选阶段的差异是父链改为 `(parent_id, project_id)` 复合外键，确保父子必定同项目。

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
parent_id TEXT,
node_kind TEXT NOT NULL CHECK (node_kind IN ('act','arc','plotline_ref','beat','chapter_ref','scene_ref','note')),
title TEXT NOT NULL,
summary TEXT NOT NULL DEFAULT '',
status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','drafting','written','revised','dropped')),
target_chapter_id TEXT REFERENCES novel_chapters(id) ON DELETE SET NULL,
sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
created_at TEXT NOT NULL,
updated_at TEXT NOT NULL,
UNIQUE (id, project_id),
CHECK (parent_id IS NULL OR parent_id <> id),
FOREIGN KEY (parent_id, project_id)
  REFERENCES novel_outline_nodes(id, project_id)
  ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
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
node_id TEXT NOT NULL,
plotline_id TEXT NOT NULL,
created_at TEXT NOT NULL,
UNIQUE (project_id, node_id, plotline_id),
FOREIGN KEY (node_id, project_id)
  REFERENCES novel_outline_nodes(id, project_id) ON DELETE CASCADE,
FOREIGN KEY (plotline_id, project_id)
  REFERENCES novel_plotlines(id, project_id) ON DELETE CASCADE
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

## 实施与验证（v102）

- 后端：`src-tauri/src/commands/novel_story_planning.rs`（迁移 + 10 个命令 + 10 个测试）；注册于 `commands/mod.rs`、`db/mod.rs`、`lib.rs`。
- 前端：`StoryPlanningPanel.tsx` 单模块三页签；`storyPlanning.ts` 纯领域校验；`ipc.ts` 类型化包装；Profile 新增 `storyPlanning` 模块与 `novel.storyPlanning` 可用能力。
- 备份：四表登记 `BACKUP_TABLES`（620–623）与 `EXTENDED_TABLES`；novel 全量/快速备份测试覆盖企划、两层大纲、剧情线、节点关联及章节弱引用往返。
- 验证：`cargo test novel_story_planning` 10/10；Profile/导航定向测试 68/68；`npm run typecheck` 通过。真机 Dev 验收记录见 `tmp/acceptance/novel-phase1-foundation-20261126/`。

## 已确认的评审结论

- UI 采用一个「故事规划」模块内含企划/大纲/剧情线三个页签，不拆成两个一级模块。
- 删除带子节点的大纲节点必须显式确认；确认后在同一事务内级联删除子节点，正文与人物不受影响。
- `node_kind=chapter_ref` Phase 1 允许承载子节点，后续按真实使用情况再收紧。
- Phase 1 不注册 Agent operation；AI 辅助写企划/大纲延后。

## 企划 CLI 与共享版本（2026-12-02）

Phase 1 的“不注册 Agent operation”是当时的接入边界。当前为企划新增 CLI-only `novel.story_brief.get/save`，复用公共 Agent Access 身份、授权、幂等与审计；其余规划写入仍按接入清单推进，不默认开放 MCP/REST/import。

企划与项目一对一，以项目ID和资源类型 `novel.story_brief` 复用现有版本表，不新增聚合表。创建和覆盖都要求客户端明确提交读取版本；规划快照始终给出 `briefRevision`，空企划为0。UI/CLI 共享连接内保存核心，业务、版本和CLI完整响应同事务。旧内部impl保留兼容，当前UI提交编辑起始版本，避免旧稿覆盖外部新企划；版本逐次推进，不依赖时间戳精度。

选择完整替换以保持既有企划表单语义，不另造局部更新协议；代价是CLI调用方须先读取并完整构造draft，省略字段会清空。已有大纲、剧情线、章节正文和目标字数不随企划保存改变。UI外部刷新保留本地草稿，冲突需显式读取、核对、取消后重编；不自动合并或强制覆盖。未保存企划先保存或取消再切内部页签，沿用只有当前页签生效的离开守卫，避免引入另一套全局草稿管理。

接口与实际验证由[接入规范](10-Agent与外部接口接入规范.md)和[开发记录](../development/novel-story-planning-cli.md)维护，本决策不代表全规划或原生链路验收完成。Breaking Change: No，无迁移。

## 剧情线聚合版本与删除预览（2026-12-02）

剧情线新增CLI-only get/save/delete_impact/delete/reorder，复用现有Agent Access身份、权限、幂等与完整响应事务；不改变大纲单树、章节弱引用与剧情线多对多模型。

选择项目级 `novel.plotlines` 版本，同时覆盖剧情线完整内容、完整列表排序与节点关联。独立单条版本不能保护整组重排/删除影响，而为每个关联分组再建版本会增加协调成本；代价是同项目不同剧情线也会互相冲突，需要显式重读。企划保持独立版本；大纲仅在关联被级联删除时推进剧情线版本。后续大纲CLI仍须补自身的版本与跨模块删除影响，不把本次关联联动当作整个大纲已接通。

删除预览同时记录会移除的节点关联和会保留的伏笔多态弱引用；确认指纹绑定完整持久化字段，避免同时间戳修改漏检。伏笔关联沿用原证据保留语义，目标删除后invalid，不静默删除关联、伏笔状态历史或正文。弱引用的创建/修改仍由伏笔服务维护自己的版本；剧情线删除通过指纹校验其最新集合，不引入跨域自动改写。

UI与CLI复用连接内核心；旧内部impl可省略版本，当前UI显式传入起始版本和预览指纹。UI快照原分多条SQL读取，可能组合旧内容与新版本，故规划快照和删除预览采用单SQLite读事务。默认IPC形状保持兼容，只读快照接口增加可选plotlineDeleteId定向预览，旧后端即使忽略新参数也只返回普通快照，UI校验失败后禁止删除；真实原生IPC验收仍独立记录。无表、迁移或依赖变化，Breaking Change: No。

Operation也使用同一个项目聚合资源与提交版本，避免仅推进聚合版本却把单条Operation误记为revision=0；具体剧情线ID保留在保存/删除结果与幂等冻结响应。UI规划/伏笔面板订阅聚合操作更新，后者仅重新读取弱引用有效性，不自动编辑证据或状态。

## 大纲聚合版本、原子关联与弧光引用（2026-12-02）

本批实现此前大纲CLI待办：新增七个CLI-only操作，对应保存、删除、移动、重排、关联替换五类业务。沿用既有表、父链约束、每组最多500节点与章节弱引用语义，不新增版本表或第二棵树。

选择项目级 `novel.outline/<projectId>` 版本，覆盖节点内容、父链、同级顺序与剧情线关联。单节点版本不足以保护完整分组重排及父链变化；细分分组版本会增加移动前后分组的协调成本。代价是同项目不同节点可能互相冲突，需要显式重读。UI将节点与关联集合合并为一个事务，避免原两次IPC造成内容提交后关联失败；省略关联保持原集合，提供数组完整替换。旧impl与IPC可选参数保留兼容，当前UI要求起始版本。

删除确认绑定子树、剧情线关联、弧光引用及其版本。子树哈希逐行加入固定长度摘要，避免把所有长摘要正文同时复制到指纹输入；预览只列节点简要信息与影响数量。确认后级联删除节点和关联，弧光引用由既有FK置空，连接内同步推进受影响节点和父弧光版本，同一父弧光只推进一次；文字、正文与其他弱引用保留。章节/卷删除造成目标章节置空、剧情线删除移除关联，同样推进大纲版本，阻止旧表单复活失效引用。

移动与重排的连接内核心只执行变更，CLI响应分别为单节点和ID顺序，不缓存整树；旧IPC仍返回节点列表。只读快照可选outlineDeleteId返回删除预览，复用同一SQLite读事务，并拒绝同时请求两类预览；避免新前端误用旧后端破坏性接口。UI编辑会话由独立Hook维护，快照刷新/删除保留草稿、关联修改参与离开保护、重复提交与卸载晚到结果受门闩及代次约束。界面样式沿用现有实现，验证分层单独记录。

无迁移、依赖与接口破坏性变化。后端与前端自动化结果、真实CLI及原生证据边界由[开发记录](../development/novel-story-planning-cli.md)维护，不因实现完成而宣称所有小说链路验收完成。

## 删除对场景和时间线的影响（2026-12-08）

删除大纲子树或剧情线的预览列出受影响的场景、时间事件、现行引用和聚合版本。确认指纹包含这些读数，预览后的联接、备注或版本变化需要重新确认。删除事务解除现行关联，按项目各推进一次实际受影响的场景和时间线版本。场景、时间事件、正文及历史证据仍保留。新增返回字段沿用既有删除接口和事务，无数据库迁移。
