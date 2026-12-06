use super::{MIGRATION_121, MIGRATION_123};

pub(crate) const MIGRATIONS_PART_03: &[(i64, &'static str)] = &[
    (
        55,
        r#"
-- v55（逐项粘贴可靠性）：把「哪一项走到哪一步」变成可查询的持久事实，
-- 并单列「按键可能已发出、结果不可证明」的条目，避免恢复任务时自动重发造成重复粘贴。
-- - uncertain_items：JSON 数组；这些条目不会被 resume 自动重发，必须用户显式确认；
-- - clipboard_paste_items：每个条目的原始顺序、内容 ID、类型、状态、错误原因、
--   起止时间、是否发过按键、是否确认接收、是否可以安全重试。
ALTER TABLE clipboard_paste_jobs ADD COLUMN uncertain_items TEXT NOT NULL DEFAULT '[]';

CREATE TABLE clipboard_paste_items (
  job_id TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  item_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'pending',
  error_message TEXT NOT NULL DEFAULT '',
  started_at TEXT,
  finished_at TEXT,
  key_sent INTEGER NOT NULL DEFAULT 0,
  confirmed INTEGER NOT NULL DEFAULT 0,
  retry_safe INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (job_id, item_id)
);

CREATE INDEX idx_clip_paste_items_job ON clipboard_paste_items(job_id, position);
"#,
    ),
    (
        56,
        r#"
-- v56（逐项粘贴崩溃窗口）：SendInput 前后是唯一「已经产生外部副作用、却可能来不及落库」的窗口。
-- 在调用按键之前先把条目落成 dispatching，并记下投递时刻；进程若在这之后崩溃，
-- 启动/续跑时据此把该条目转成 uncertain（不自动重发），而不是当待处理项再来一遍。
ALTER TABLE clipboard_paste_items ADD COLUMN dispatch_started_at TEXT;

CREATE INDEX idx_clip_paste_items_state ON clipboard_paste_items(job_id, state);
"#,
    ),
    (
        57,
        r#"
-- v57（创作工作台 A 阶段：小说项目类型）：workspace_projects.kind 的 CHECK
-- 由四类扩为五类（development / game / ai_comic / general / novel）。
--
-- SQLite 不能原地修改 CHECK，必须重建表；而 workspace_projects 被四张表通过外键
-- 引用：workspace_instances / workspace_items / workspace_task_links /
-- shelf_project_links，且都是 ON DELETE CASCADE。迁移器在事务内执行，
-- PRAGMA foreign_keys 在连接上已开启、事务内也不能关闭；直接 DROP 父表会触发
-- 级联，把项目实例、事项、任务关联和暂存关联一起删掉。因此本迁移在**同一个事务**
-- 里按下列顺序完成，全程不关闭外键：
--   1. 五张表（父表 + 四张依赖表）整行暂存到 TEMP 表（同连接同事务，失败随事务回滚）；
--   2. 按依赖逆序 DROP 四张依赖表（先删引用方），父表此时已无任何外键引用；
--   3. 新建父表（kind CHECK 五值）并从暂存原样复制全部列，DROP 旧表后 RENAME 回原名；
--   4. 重建父表两个索引 + 四张依赖表（列/CHECK/外键/级联语义与 v49、v51 完全一致）
--      与其索引；
--   5. 回填全部行：项目/实例/任务关联/暂存关联直接复制；事项先以 parent_id=NULL
--      插入（避免任意行序下自引用外键瞬时违例），再一次性回填 parent_id ——
--      所有行都已存在，多级父子关系、sort_order、metadata_json 保持不变；
--   6. 迁移自检：scoped PRAGMA foreign_key_check 必须为 0 行，且五张表与暂存副本
--      逐行一致（EXCEPT 比对）；任一不满足都让 CHECK 约束报错，整个迁移回滚，
--      schema 与 user_version 保持在 v56，不会留下半套表或丢行。
-- 说明：ALTER TABLE RENAME 会同步改写其它对象的引用；此处依赖表已先行删除，
-- 重命名后重建的依赖表显式指向新的 workspace_projects，不存在悬空引用。

DROP TABLE IF EXISTS temp._v57_stage_workspace_projects;
DROP TABLE IF EXISTS temp._v57_stage_workspace_instances;
DROP TABLE IF EXISTS temp._v57_stage_workspace_items;
DROP TABLE IF EXISTS temp._v57_stage_workspace_task_links;
DROP TABLE IF EXISTS temp._v57_stage_shelf_project_links;
DROP TABLE IF EXISTS temp._v57_stage_guard;

CREATE TEMP TABLE _v57_stage_workspace_projects AS
  SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
  FROM workspace_projects;
CREATE TEMP TABLE _v57_stage_workspace_instances AS
  SELECT project_id, active_module, layout_json, last_opened_at
  FROM workspace_instances;
CREATE TEMP TABLE _v57_stage_workspace_items AS
  SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
         created_at, updated_at
  FROM workspace_items;
CREATE TEMP TABLE _v57_stage_workspace_task_links AS
  SELECT project_id, task_id, created_at
  FROM workspace_task_links;
CREATE TEMP TABLE _v57_stage_shelf_project_links AS
  SELECT project_id, item_id, created_at
  FROM shelf_project_links;

-- 先删引用方：父表随后被 DROP 时已没有任何外键指向它，不会触发级联删除。
DROP TABLE workspace_instances;
DROP TABLE workspace_items;
DROP TABLE workspace_task_links;
DROP TABLE shelf_project_links;

CREATE TABLE workspace_projects_v57 (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('development','game','ai_comic','general','novel')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  root_path TEXT NOT NULL DEFAULT '',
  dev_project_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

INSERT INTO workspace_projects_v57
  (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
FROM _v57_stage_workspace_projects;

DROP TABLE workspace_projects;
ALTER TABLE workspace_projects_v57 RENAME TO workspace_projects;

CREATE INDEX idx_workspace_projects_status
  ON workspace_projects(status, updated_at DESC);
CREATE INDEX idx_workspace_projects_dev
  ON workspace_projects(dev_project_id);

-- 依赖表按 v49 / v51 的定义原样重建（列、CHECK、外键、级联与索引不变）。
CREATE TABLE workspace_instances (
  project_id TEXT PRIMARY KEY NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  active_module TEXT NOT NULL DEFAULT 'overview',
  layout_json TEXT NOT NULL DEFAULT '{}',
  last_opened_at TEXT
);

INSERT INTO workspace_instances
  (project_id, active_module, layout_json, last_opened_at)
SELECT project_id, active_module, layout_json, last_opened_at
FROM _v57_stage_workspace_instances;

CREATE TABLE workspace_items (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES workspace_items(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo'
    CHECK (status IN ('todo','doing','blocked','done','archived')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 两段式回填：先只带 id/其余列插入，parent_id 统一置 NULL；再一次性回填父子关系。
-- 这样即便暂存行序是「子在前、父在后」也不会触发自引用外键的瞬时违例。
INSERT INTO workspace_items
  (id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
   created_at, updated_at)
SELECT id, project_id, NULL, title, stage, status, sort_order, metadata_json,
       created_at, updated_at
FROM _v57_stage_workspace_items;

UPDATE workspace_items
SET parent_id = (
  SELECT s.parent_id FROM _v57_stage_workspace_items s
  WHERE s.id = workspace_items.id
)
WHERE id IN (SELECT id FROM _v57_stage_workspace_items WHERE parent_id IS NOT NULL);

CREATE INDEX idx_workspace_items_project
  ON workspace_items(project_id, status, sort_order);
CREATE INDEX idx_workspace_items_parent
  ON workspace_items(parent_id);

CREATE TABLE workspace_task_links (
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, task_id)
);

INSERT INTO workspace_task_links (project_id, task_id, created_at)
SELECT project_id, task_id, created_at
FROM _v57_stage_workspace_task_links;

CREATE INDEX idx_workspace_task_links_task
  ON workspace_task_links(task_id);

CREATE TABLE shelf_project_links (
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL
    REFERENCES shelf_items(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, item_id)
);

INSERT INTO shelf_project_links (project_id, item_id, created_at)
SELECT project_id, item_id, created_at
FROM _v57_stage_shelf_project_links;

CREATE INDEX idx_shelf_project_links_item
  ON shelf_project_links(item_id);

-- 迁移自检（任一不满足即 CHECK 报错并整体回滚，不会提交半套数据）：
-- - 四张依赖表的外键必须无违例；
-- - 五张表必须与暂存副本逐行一致（EXCEPT 双向比对覆盖漏行/改行）。
CREATE TEMP TABLE _v57_stage_guard (
  fk_violations INTEGER NOT NULL CHECK (fk_violations = 0),
  project_rows INTEGER NOT NULL CHECK (project_rows = 0),
  instance_rows INTEGER NOT NULL CHECK (instance_rows = 0),
  item_rows INTEGER NOT NULL CHECK (item_rows = 0),
  task_link_rows INTEGER NOT NULL CHECK (task_link_rows = 0),
  shelf_link_rows INTEGER NOT NULL CHECK (shelf_link_rows = 0)
);

INSERT INTO _v57_stage_guard
SELECT
  (SELECT COUNT(*) FROM pragma_foreign_key_check('workspace_instances'))
  + (SELECT COUNT(*) FROM pragma_foreign_key_check('workspace_items'))
  + (SELECT COUNT(*) FROM pragma_foreign_key_check('workspace_task_links'))
  + (SELECT COUNT(*) FROM pragma_foreign_key_check('shelf_project_links')),
  (SELECT COUNT(*) FROM (
    SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
    FROM _v57_stage_workspace_projects
    EXCEPT
    SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
    FROM workspace_projects))
  + (SELECT COUNT(*) FROM (
    SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
    FROM workspace_projects
    EXCEPT
    SELECT id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at
    FROM _v57_stage_workspace_projects)),
  (SELECT COUNT(*) FROM (
    SELECT project_id, active_module, layout_json, last_opened_at
    FROM _v57_stage_workspace_instances
    EXCEPT
    SELECT project_id, active_module, layout_json, last_opened_at
    FROM workspace_instances))
  + (SELECT COUNT(*) FROM (
    SELECT project_id, active_module, layout_json, last_opened_at
    FROM workspace_instances
    EXCEPT
    SELECT project_id, active_module, layout_json, last_opened_at
    FROM _v57_stage_workspace_instances)),
  (SELECT COUNT(*) FROM (
    SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
           created_at, updated_at
    FROM _v57_stage_workspace_items
    EXCEPT
    SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
           created_at, updated_at
    FROM workspace_items))
  + (SELECT COUNT(*) FROM (
    SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
           created_at, updated_at
    FROM workspace_items
    EXCEPT
    SELECT id, project_id, parent_id, title, stage, status, sort_order, metadata_json,
           created_at, updated_at
    FROM _v57_stage_workspace_items)),
  (SELECT COUNT(*) FROM (
    SELECT project_id, task_id, created_at FROM _v57_stage_workspace_task_links
    EXCEPT
    SELECT project_id, task_id, created_at FROM workspace_task_links))
  + (SELECT COUNT(*) FROM (
    SELECT project_id, task_id, created_at FROM workspace_task_links
    EXCEPT
    SELECT project_id, task_id, created_at FROM _v57_stage_workspace_task_links)),
  (SELECT COUNT(*) FROM (
    SELECT project_id, item_id, created_at FROM _v57_stage_shelf_project_links
    EXCEPT
    SELECT project_id, item_id, created_at FROM shelf_project_links))
  + (SELECT COUNT(*) FROM (
    SELECT project_id, item_id, created_at FROM shelf_project_links
    EXCEPT
    SELECT project_id, item_id, created_at FROM _v57_stage_shelf_project_links));

DROP TABLE temp._v57_stage_workspace_projects;
DROP TABLE temp._v57_stage_workspace_instances;
DROP TABLE temp._v57_stage_workspace_items;
DROP TABLE temp._v57_stage_workspace_task_links;
DROP TABLE temp._v57_stage_shelf_project_links;
DROP TABLE temp._v57_stage_guard;
"#,
    ),
    (
        58,
        r#"
-- 小说卷/章（v58）：卷 → 章两级，正文为纯文本；不引入第二套项目/任务系统。
-- 关系：workspace_projects 删除级联卷/章；删除卷级联其章节；章节允许 volume_id
-- 为 NULL（未分卷草稿）；卷与章的项目归属由命令层校验。
CREATE TABLE novel_volumes (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_novel_volumes_project
  ON novel_volumes(project_id, sort_order, created_at);

CREATE TABLE novel_chapters (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  volume_id TEXT REFERENCES novel_volumes(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0 CHECK (word_count >= 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_novel_chapters_project
  ON novel_chapters(project_id, volume_id, sort_order, created_at);
CREATE INDEX idx_novel_chapters_volume
  ON novel_chapters(volume_id);
"#,
    ),
    // ── 创作工作台五线（2026-11-16）：迁移号由集成负责人独占分配，一领域一号，
    // DDL 常量放在各领域自己的 `commands/*_workspace.rs` 里，避免五线并发改本文件。
    // 顺序即执行顺序：每条只依赖更小的号，互不引用。
    crate::commands::novel_workspace::MIGRATION_59,
    crate::commands::game_workspace::MIGRATION_60,
    crate::commands::comic_workspace::MIGRATION_61,
    crate::commands::general_workspace::MIGRATION_62,
    crate::commands::development_workspace::MIGRATION_63,
    // MCP 资源能力授权（任务 / 笔记 / 工作流 / 文件工作区）。DDL 在 mcp/schema.rs，
    // 本文件只登记迁移号，避免与其他领域并发修改同一段 SQL。
    crate::mcp::schema::MIGRATION_64,
    // 生活效率系统 v1（2026-11-16）：四张 life_* 表 + 同步触发器。
    crate::commands::life::MIGRATION_65,
    // 生活票据：补充桌面端实际收到原图的 remote_ref / remote_source。
    crate::commands::life::MIGRATION_66,
    // 生活金额：记录该行使用的货币小数位，历史行默认 2 位。
    crate::commands::life::MIGRATION_67,
    // 回收站持久化索引（统一文件操作服务）：只存元数据缓存，不触碰真实回收站。
    crate::recycle::index::MIGRATION_68,
    // 五类项目共用的笔记/Agent 会话/产物弱关联；目标内容仍由原模块持有。
    crate::commands::workspace_resources::MIGRATION_69,
    crate::recycle::index::MIGRATION_70,
    crate::recycle::index::MIGRATION_71,
    // 知识与 AI 能力中心（v72）：知识库/Skill/外部 MCP/上下文/配方。
    // DDL 在 capability/schema.rs，本文件只登记迁移号。
    crate::capability::schema::MIGRATION_72,
    // MCP 能力白名单扩展：knowledge.read（重建 mcp_agent_capabilities 的 CHECK）。
    crate::mcp::schema::MIGRATION_73,
    // 能力中心真实绑定（知识库 workspace、Skill workspace/agent）与 MCP 未知工具确认。
    crate::capability::schema::MIGRATION_74,
    // MCP 能力白名单扩展：skills.read（Agent 读取适用 Skill）。
    crate::mcp::schema::MIGRATION_75,
    // Agent 共享工作空间（v76）：身份元数据、能力白名单再扩展、11 张新表。
    // 不新建第二套 Task/Project/Knowledge/Plan；既有实体只读写，不复制。
    crate::agent_access::schema::MIGRATION_76,
    // 协作中心（v77）：需求/Bug/方案/证据/可视化/版本/AI 任务/审计 9 张表。
    // 纯新增，弱关联既有 planning_projects / tasks；不改既有迁移。
    (77, crate::collab::schema::MIGRATION_77),
    // 项目中枢（v78）：项目根收敛、目标/能力/交付物/版本/事件/任务关联。
    crate::project_hub::schema::MIGRATION_78,
    // 全局跨 Tab 联动（v79）：工作篮条目/正文/批次 + 通用实体关联，纯新增表。
    crate::transfer::schema::MIGRATION_79,
    // 快速捕获图片附件（v80）：草稿与收集箱条目共用的图片元数据。
    crate::quick_capture::attachments::MIGRATION_80,
    // 文件导入授权（v81）：目录策略 / 待审核请求 / 导入幂等声明。
    // 默认无策略 = 待审核，文件导入不再等价本机用户。
    crate::agent_access::schema::MIGRATION_81,
    // 安全审计日志（v82，2026-11-20）：配对/鉴权/撤销与 MCP 高风险事件的统一审计落点，
    // schema 与 docs/architecture/unified-observability-design.md §4.3.3 一致。
    // 纯新增表，只追加不更新（应用层不提供 UPDATE）；删除该表即可完整回退。
    // 现有 mcp_audit_log / vault.audit / ph_audit_log 三套审计保留原地，不做数据搬迁。
    (
        82,
        r#"
CREATE TABLE security_audit_log (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,      -- pairing | auth | mcp（后续可扩展 permission/remote/vault/agent）
  event_type TEXT NOT NULL,    -- PAIRING_SUCCEEDED 等稳定枚举
  subject TEXT,                -- 设备库内 UUID / 最小化 peer_ip（/24、/48）
  action TEXT NOT NULL,
  result TEXT NOT NULL,        -- ok | denied | failed
  reason_code TEXT,            -- 明细保留 30 天，到期由显式清理置空
  correlation_id TEXT,         -- request_id / trace_id
  created_at TEXT NOT NULL
);
CREATE INDEX idx_sec_audit_time ON security_audit_log(created_at);
CREATE INDEX idx_sec_audit_cat ON security_audit_log(category, created_at);
"#,
    ),
    // Agent 共享工作空间 v82（稳定性）：导入租约、REST 请求指纹、报告项目归属回填。
    // 只加列 + 一次空值回填，不重建 v81 表；迁移号 83 因 82 已被安全审计表占用。
    crate::agent_access::schema::MIGRATION_83,
    // v82 补齐（迁移 84）：REST 幂等的业务提交指针（operation_kind/operation_id）。
    // 业务事务与「已提交」标记原子写入，重试不会重复创建业务数据。纯新增列。
    crate::agent_access::schema::MIGRATION_84,
    // 协作中心创作工作台（v85）：可视化 authoring_mode + 图片资产表。
    // 纯新增列/新表，不改 v77 既有列语义。
    (85, crate::collab::schema::MIGRATION_85),
    // Agent 操作可视化（v86）：统一操作生命周期表（可变过程状态，非审计历史）。
    crate::agent_access::schema::MIGRATION_86,
    // 项目资源关联项目化（v89）：capability_resource_links 增加归属项目与显式共享作用域，
    // 修复「同一能力被多个项目引用时私有资源互相泄漏」的越权问题。
    // 编号必须大于已落库的最高版本（v88 已被操作状态版本占用），否则老库会跳过本迁移。
    // DDL 在 project_hub/schema.rs，本文件只登记迁移号。
    crate::project_hub::schema::MIGRATION_89,
    // v86.1 可靠性修复（v88）：操作状态版本（前端乱序判定）+ 租约扫描索引。
    // 纯新增列/索引，不改 v86 既有列语义。
    crate::agent_access::schema::MIGRATION_88,
    // 统一项目身份（v90）：能力白名单扩展 projects.create / projects.write。
    // 只重建 mcp_agent_capabilities 的 CHECK 并逐行复制旧授权，不新增默认授权。
    crate::agent_access::schema::MIGRATION_90,
    // 统一项目身份（v91）：授权表外键从计划改到项目根，历史计划先补根再映射。
    crate::agent_access::schema::MIGRATION_91,
    // 统一项目身份第二轮（v92）：幂等请求归属表 + project_kind 收敛为 'project'。
    crate::agent_access::schema::MIGRATION_92,
    // 统一项目身份第三轮（v93）：项目根乐观并发版本列（Project/Plan 双聚合 revision 分离）。
    crate::project_hub::schema::MIGRATION_93,
    crate::collab::schema::MIGRATION_94,
    // 小说章节资料（v95，2026-11-23）：novel_entity_refs 追加人物出现类型与章节内排序，
    // 历史人物引用回填 on_stage、世界观引用回填空串。纯追加列，不改 v59 已发布迁移。
    crate::commands::novel_workspace::MIGRATION_95,
    // 漫剧第三阶段（v96）：每集角色形象覆盖、提示词不可变版本、Skill 内容快照、
    // 外部生成追溯；并在迁移内回填「历史镜头角色 → 剧集出场名单」，避免新校验卡住旧数据。
    // 注意：v95 已被小说章节资料占用（并行任务），此处顺延，不能复用版本号。
    crate::commands::comic_workspace::MIGRATION_96,
    // 小说概览升级（v97，2026-11-23）：novel_project_settings 只存「全书目标字数」，
    // 概览的完成率读取它；空行即未设置，不显示虚假完成率。
    crate::commands::novel_workspace::MIGRATION_97,
    // 剪贴板项目关联（v98，2026-11-23）：条目/分组 ↔ 项目根的多对多关联表。
    // 只是引用关系，不复制正文；删除项目只级联删关联。v97 已被小说概览占用，顺延。
    crate::clipboard::MIGRATION_98,
    // 漫剧第三阶段返工（v99，2026-11-23）：Skill 快照身份改为完整指纹（声明版本/附属清单
    // 变化不再复用旧元数据），生成记录补「实际提示词 Hash + 上下文摘要」与提示词快照
    // 不可变触发器；重建快照表时按原 id 回填，历史生成记录外键不失效。v98 已占用，顺延。
    crate::commands::comic_workspace::MIGRATION_99,
    // 全局/项目数据作用域第二轮（v100，2026-11-26）：capability_contexts 追加
    // scope_kind / orphan_project_id + 项目删除前触发器，让项目 Profile 删除项目后
    // 保留「孤儿」身份，不被静默解释为全局上下文。v99 已占用，顺延。
    crate::capability::schema::MIGRATION_100,
    // 游戏内容对象（v101，2026-11-26）：注册表 + 语义关系 + system/mechanic/level 扩展表。
    // 纯新增表与索引，不改 v60 既有列；不回填 workspace_items（内容对象与事项是两类事实）。
    // v100 已被全局数据作用域占用，顺延。
    crate::commands::game_content::MIGRATION_101,
    // 小说 Phase 1（v102，2026-11-26）：故事企划 + 单树大纲 + 剧情线 + 节点关联。
    // 纯新增表；大纲节点不存正文，章节仅弱引用。v101 已被游戏内容对象占用，顺延。
    crate::commands::novel_story_planning::MIGRATION_102,
    // 小说时间线/场景（v103，2026-11-27）：由小说线并行占用，游戏 W1 顺延到 v104。
    crate::commands::novel_timeline_scene::MIGRATION_103,
    // 游戏内容对象 W1（v104，2026-11-27）：对象↔公共事项 / 对象↔已登记资源。
    // 纯新增两张类型化关联表 + 复合外键所需唯一索引；不做多态边表，不改 v101 表。
    crate::commands::game_content::MIGRATION_104,
    // 游戏内容对象 W2（v105，2026-11-27）：三态分离 + 机制结构化参数表。
    // 三态只加列不改 lifecycle；参数表只存设计值，旧参数文本保留。
    crate::commands::game_content::MIGRATION_105,
    // 小说 Phase 3（v106，2026-11-27）：人物弧光/关系阶段历史/Story Thread。
    // 纯新增六表与关系复合键索引；不自动回收伏笔、不复制人物档案。
    crate::commands::novel_arcs_threads::MIGRATION_106,
    // 小说 Phase 4（v107，2026-11-27）：正文版本快照 + 审校轮次/问题/状态历史。
    // 纯新增四表；快照只追加、UPDATE 触发器拒绝原地改写，不改章节正文表结构。
    crate::commands::novel_revisions::MIGRATION_107,
    // 游戏内容对象 W4a（v108，2026-11-27）：设计版本快照注册表。
    // 纯新增单表；快照内容只读，批准后不可原地改写。
    crate::commands::game_content::MIGRATION_108,
    // 游戏内容对象 W4b（v109，2026-11-27）：试玩会话 / 会话对象 / 观察记录。
    // 纯新增三表与复合外键索引；观察只追加，状态流转只改状态与说明。
    crate::commands::game_content::MIGRATION_109,
    // 文件工作区目录注册表（v111，2026-11-27）：用户级目录与项目级绑定**分表**。
    // - file_workspace_folders：跨项目存活，path 大小写不敏感唯一；
    // - project_folders：项目删除级联清理；folder_id 只做软引用，不建外键；
    // - 两表不共享行、不互相级联，只共享路径规范化。pinnedDirs/recentDirs 暂不迁移。
    (
        111,
        r#"
CREATE TABLE file_workspace_folders (
  id TEXT PRIMARY KEY NOT NULL,
  path TEXT NOT NULL COLLATE NOCASE UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'custom'
    CHECK (role IN ('source','assets','documents','build','export','reference','cache','custom')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_fw_folders_sort
  ON file_workspace_folders(sort_order, created_at);

CREATE TABLE project_folders (
  project_id TEXT NOT NULL
    REFERENCES workspace_projects(id) ON DELETE CASCADE,
  folder_id TEXT,
  path TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'custom'
    CHECK (role IN ('source','assets','documents','build','export','reference','cache','custom')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, path)
);
CREATE INDEX idx_project_folders_project
  ON project_folders(project_id, sort_order);
"#,
    ),
    // 小说 Phase 5（v112，2026-11-27）：连续性检查运行、Finding、证据与状态历史。
    // 为何在 v111 之后：文件工作区已占用 v111；若把小说迁移放在 111 之前，
    // 已升级到 v111 的库会跳过它。纯新增四表，规则只产生 Finding。
    crate::commands::novel_continuity::MIGRATION_112,
    // 游戏内容对象 W5a（v113，2026-11-27）：对象测试用例与只追加运行记录。
    // 纯新增两表；运行保存用例快照，构建/证据/事项为弱引用，不改既有 game_tests 台账。
    crate::commands::game_content::MIGRATION_113,
    // 游戏内容 W5b（v114，2026-11-28）：对象级验收决定、阻断、豁免与发布引用。
    // 纯新增四表；决定保存完整门禁快照，发布引用外键绑定已批准决定。
    crate::commands::game_content::MIGRATION_114,
    // 游戏内容 W6（v115，2026-11-28）：对象 Agent 交接、成果回执与独立核验。
    // 纯新增三表；交接固化对象 revision/设计版本/授权引用/上下文快照，回执与核验只追加。
    crate::commands::game_handoff::MIGRATION_115,
    // 章节正文哈希（v116，2026-11-29）：正文自动保存冲突检测。
    // 只追加可空列，旧行保持 NULL（SQLite 无 SHA-256，读侧惰性计算）；不改 v58 既有列。
    crate::commands::project_workspace::MIGRATION_116,
    // 组件库（v117，2026-11-29）：本地项目组件源、扫描索引、使用/依赖边与设计 Token。
    // 纯新增表；源码仍是唯一事实源，索引不保存源码正文，删除源只清索引。
    // 使用/依赖边先建表（P2/P4 才写入），避免后续迁移与并行会话抢版本号。
    (
        117,
        r#"
CREATE TABLE component_sources (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  source_kind TEXT NOT NULL
    CHECK (source_kind IN ('builtin','local_project','storybook')),
  scope TEXT NOT NULL CHECK (scope IN ('builtin','global','project')),
  project_id TEXT,
  root_path TEXT,
  framework TEXT NOT NULL DEFAULT 'unknown',
  scan_status TEXT NOT NULL DEFAULT 'idle'
    CHECK (scan_status IN ('idle','queued','scanning','succeeded','partial','failed','cancelled')),
  last_scan_id TEXT,
  last_scan_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (scope <> 'project' OR project_id IS NOT NULL),
  CHECK (source_kind <> 'builtin' OR root_path IS NULL)
);
CREATE UNIQUE INDEX idx_component_sources_root
  ON component_sources(root_path) WHERE root_path IS NOT NULL;

CREATE TABLE component_entries (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  stable_key TEXT NOT NULL,
  name TEXT NOT NULL,
  export_name TEXT NOT NULL,
  export_kind TEXT NOT NULL DEFAULT 'unknown'
    CHECK (export_kind IN ('default','named','reexport','unknown')),
  relative_file_path TEXT NOT NULL,
  line_start INTEGER,
  line_end INTEGER,
  category TEXT NOT NULL DEFAULT 'unknown',
  category_origin TEXT NOT NULL DEFAULT 'detected'
    CHECK (category_origin IN ('detected','configured','user')),
  description TEXT NOT NULL DEFAULT '',
  props_type_name TEXT,
  props_json TEXT NOT NULL DEFAULT '[]',
  parse_status TEXT NOT NULL DEFAULT 'unsupported'
    CHECK (parse_status IN ('complete','partial','unsupported','failed')),
  preview_mode TEXT NOT NULL DEFAULT 'metadata_only'
    CHECK (preview_mode IN ('builtin','storybook','static','metadata_only')),
  content_hash TEXT NOT NULL DEFAULT '',
  missing INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (source_id, stable_key)
);
CREATE INDEX idx_component_entries_source_name
  ON component_entries(source_id, name COLLATE NOCASE);
CREATE INDEX idx_component_entries_source_category
  ON component_entries(source_id, category);

CREATE TABLE component_usage_edges (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  component_id TEXT NOT NULL REFERENCES component_entries(id) ON DELETE CASCADE,
  consumer_path TEXT NOT NULL,
  line INTEGER,
  import_source TEXT NOT NULL DEFAULT '',
  usage_kind TEXT NOT NULL DEFAULT 'unknown'
    CHECK (usage_kind IN ('jsx','createElement','unknown')),
  content_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_component_usage_component
  ON component_usage_edges(component_id, consumer_path);

CREATE TABLE component_dependency_edges (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  from_component_id TEXT NOT NULL REFERENCES component_entries(id) ON DELETE CASCADE,
  to_component_id TEXT,
  target_module TEXT NOT NULL,
  relation TEXT NOT NULL DEFAULT 'unknown'
    CHECK (relation IN ('imports','composes','unknown')),
  confidence TEXT NOT NULL DEFAULT 'low'
    CHECK (confidence IN ('high','medium','low'))
);
CREATE INDEX idx_component_dependency_from
  ON component_dependency_edges(from_component_id);

CREATE TABLE component_tokens (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  token_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other'
    CHECK (category IN ('color','typography','spacing','radius','shadow','motion','other')),
  raw_value TEXT NOT NULL DEFAULT '',
  theme_name TEXT,
  relative_file_path TEXT NOT NULL,
  line INTEGER,
  content_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE (source_id, token_name, theme_name)
);
CREATE INDEX idx_component_tokens_source
  ON component_tokens(source_id, category);

CREATE TABLE component_scan_runs (
  id TEXT PRIMARY KEY NOT NULL,
  source_id TEXT NOT NULL REFERENCES component_sources(id) ON DELETE CASCADE,
  status TEXT NOT NULL
    CHECK (status IN ('queued','running','succeeded','partial','failed','cancelled')),
  started_at TEXT,
  finished_at TEXT,
  files_seen INTEGER NOT NULL DEFAULT 0,
  files_parsed INTEGER NOT NULL DEFAULT 0,
  components_found INTEGER NOT NULL DEFAULT 0,
  errors_text TEXT,
  scanner_version TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_component_scan_runs_source
  ON component_scan_runs(source_id, started_at DESC);
"#,
    ),
    // 能力中心 Skill 领域模型与统一授权（v118，2026-11-30）：多 Agent Adapter 扫描、
    // 完整目录索引、MCP 一次性确认令牌、显式默认 Context Profile 与任务级绑定。
    // 只追加列/表；替换旧全局路径唯一索引为 (adapter_id, source_path)；不删用户数据。
    crate::capability::schema::MIGRATION_118,
    // 配方运行状态（v119，2026-11-30）：取消与结果未知是真实状态，重建 CHECK；
    // 逐行保留历史运行，不删数据、不改 steps_json。
    crate::capability::schema::MIGRATION_119,
    // 浏览器应用（v120，2026-12-01）：网址行可指定已登记的 application 目标作为
    // 专属浏览器；纯追加列 + 自引用外键（删除浏览器时置 NULL，回退全局默认）。
    crate::navigation::MIGRATION_120,
    // 收集与暂存 V2（v121，2026-12-02）：分区外观、笔记分类/标签、收集来源、
    // 笔记与暂存弱引用、收集箱分区投递幂等记录；纯追加，不删用户数据。
    (121, MIGRATION_121),
    // 可视化跨工作空间 P0（v122，2026-12-02）：资产补项目根并回填、文档显式业务关联。
    // 纯追加列/表，不删用户数据。
    crate::collab::schema::MIGRATION_122,
    // 收集与暂存 V2 第二轮（v123，2026-12-03）：收集箱入库序号（不可复用会话
    // 快照）与单调计数器；纯追加，历史行按 rowid 回填，不删用户数据。
    (123, MIGRATION_123),
    // 长期研发需求闭环（v124，2026-12-03）：功能需求 ↔ 全局任务最小关系；
    // 三列外键均级联，纯追加建表，不删用户数据。
    (124, crate::commands::planning::schema::MIGRATION_124),
    // 可视化弱关联：实体删除与最后一个任务项目来源解除时事务内清理。
    crate::collab::schema::MIGRATION_125,
    // 项目管理业务闭环（v126，2026-12-04）：目标 / 能力需求 / 交付物的行级乐观并发版本，
    // 以及交付物验收记录四列（提交时间 / 验收意见 / 驳回原因 / 驳回时间）。
    // 纯追加列，不删数据、不改既有迁移文本；审计记录复用 project_events，不新建历史表。
    crate::project_hub::schema::MIGRATION_126,
];
