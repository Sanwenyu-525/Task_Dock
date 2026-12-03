//! 小说 v59 迁移 SQL（数据文件，集成后不可改）。

pub const MIGRATION_59: (i64, &'static str) = (
    59,
    r#"
-- 人物档案：姓名 / 别名 / 简介 / 外貌性格 / 背景经历 / 目标动机 / 阵营身份组织 /
-- 人物状态 / 备注 / 自定义标签；标签以 JSON 数组文本存储，类型与名称列可查询筛选。
CREATE TABLE novel_characters (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '',
  intro TEXT NOT NULL DEFAULT '',
  appearance TEXT NOT NULL DEFAULT '',
  background TEXT NOT NULL DEFAULT '',
  motivation TEXT NOT NULL DEFAULT '',
  faction TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unknown',
  notes TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_novel_characters_project
  ON novel_characters(project_id, sort_order, created_at);
CREATE INDEX idx_novel_characters_name
  ON novel_characters(project_id, name);

-- 人物关系：有向记录（A → B），双向可查由读侧同时匹配 from/to；
-- 同一项目内同一对人物 + 同一关系类型只保留一条。
CREATE TABLE novel_character_relations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  from_character_id TEXT NOT NULL REFERENCES novel_characters(id) ON DELETE CASCADE,
  to_character_id TEXT NOT NULL REFERENCES novel_characters(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (from_character_id <> to_character_id)
);
CREATE INDEX idx_novel_rel_from
  ON novel_character_relations(project_id, from_character_id);
CREATE INDEX idx_novel_rel_to
  ON novel_character_relations(project_id, to_character_id);
CREATE UNIQUE INDEX uq_novel_rel_pair
  ON novel_character_relations(project_id, from_character_id, to_character_id, relation_type);

-- 世界观设定：地点 / 国家组织势力 / 历史事件 / 物品道具 / 能力规则体系 / 自定义；
-- 类型、名称、标签列独立建列，禁止把全部设定塞进一个不可检索的大 JSON。
CREATE TABLE novel_worldview_entries (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_novel_worldview_project
  ON novel_worldview_entries(project_id, kind, sort_order, created_at);
CREATE INDEX idx_novel_worldview_name
  ON novel_worldview_entries(project_id, name);

-- 章节引用：人物 / 设定 关联到真实 novel_chapters；解绑只删引用行，
-- 不删除人物、设定或章节。entity_id 多态，归属由命令层校验。
CREATE TABLE novel_entity_refs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('character', 'worldview')),
  entity_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL REFERENCES novel_chapters(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, entity_type, entity_id, chapter_id)
);
CREATE INDEX idx_novel_refs_entity
  ON novel_entity_refs(project_id, entity_type, entity_id);
CREATE INDEX idx_novel_refs_chapter
  ON novel_entity_refs(chapter_id);
"#,
);

/// v95（小说章节资料，2026-11-23）：`novel_entity_refs` 追加出现类型与章节内排序。
///
/// 为什么仍用同一张表：人物/设定 → 章节的关联只有一份事实（多态引用），
/// 出现类型与排序是「这条关联」的属性，不是人物档案属性；再建一张
/// `novel_chapter_characters` 会与唯一约束重复，且删除/备份要维护两套级联。
///
/// 兼容性：
/// - 纯追加列，不重建表、不改已发布迁移 v59；
/// - 历史人物引用由列默认值回填为 `on_stage`（实际出场），世界观引用显式回填为空串
///   （世界观不参与人物出现类型，CHECK 白名单显式接受空串）；
/// - 唯一约束 `(project_id, entity_type, entity_id, chapter_id)` 保持不变。
pub const MIGRATION_95: (i64, &'static str) = (
    95,
    r#"
-- 人物在章节中的出现类型：实际出场 / 仅提及 / 画外 / 声音通讯 / 回忆闪回。
-- 世界观引用不使用该列，保留空串，因此白名单包含 ''。
ALTER TABLE novel_entity_refs ADD COLUMN appearance_type TEXT NOT NULL DEFAULT 'on_stage'
  CHECK (appearance_type IN ('', 'on_stage', 'mentioned', 'offscreen', 'voice', 'flashback'));
-- 章节内排序：同一章节内按资料组（人物 / 地点 / 其他设定）升序展示。
ALTER TABLE novel_entity_refs ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

UPDATE novel_entity_refs SET appearance_type = '' WHERE entity_type = 'worldview';

CREATE INDEX idx_novel_refs_chapter_order
  ON novel_entity_refs(chapter_id, entity_type, sort_order, created_at);
"#,
);

/// v97：小说项目级设置（第三轮概览升级）。
///
/// 目前只有「全书目标字数」一个字段，但语义上它属于**整本书**：既不属于某一卷、
/// 也不属于某一章，更不能寄生在章节引用或世界观条目上。放进独立表而不是塞进
/// `workspace_projects`，是为了不把小说专属字段扩散到所有项目类型。
///
/// 空表（或 `target_words = 0` 被清除）表示「未设置目标」，此时概览只显示总字数，
/// 不显示完成率——避免用 0 目标算出一个虚假的 100%。
pub const MIGRATION_97: (i64, &'static str) = (
    97,
    r#"
CREATE TABLE IF NOT EXISTS novel_project_settings (
    project_id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    target_words INTEGER NOT NULL DEFAULT 0 CHECK (target_words >= 0 AND target_words <= 50000000),
    updated_at TEXT NOT NULL
);
"#,
);
