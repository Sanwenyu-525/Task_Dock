//! 迁移 SQL、枚举与上限常量。

use super::*;

pub const MIGRATION_103: (i64, &'static str) = (
    103,
    r#"
-- 复合外键前置索引：让场景/呈现引用章节时同时锁定 project_id。
CREATE UNIQUE INDEX IF NOT EXISTS uq_novel_chapters_id_project
  ON novel_chapters(id, project_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_novel_characters_id_project
  ON novel_characters(id, project_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_novel_worldview_id_project
  ON novel_worldview_entries(id, project_id);

-- 场景规划：章节内的计划单位；正文仍在 novel_chapters.content。
-- chapter_id + project_id 复合外键保证场景不能挂到其他项目的章节。
CREATE TABLE novel_scene_plans (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0 AND sort_order <= 1000000),
  scene_goal TEXT NOT NULL DEFAULT '',
  conflict TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL DEFAULT '',
  pov_character_id TEXT REFERENCES novel_characters(id) ON DELETE SET NULL,
  location_id TEXT REFERENCES novel_worldview_entries(id) ON DELETE SET NULL,
  story_time_ref TEXT NOT NULL DEFAULT '',
  target_word_count INTEGER NOT NULL DEFAULT 0 CHECK (target_word_count >= 0 AND target_word_count <= 100000),
  emotional_start TEXT NOT NULL DEFAULT '',
  emotional_end TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'drafting', 'written', 'revised', 'cut')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  FOREIGN KEY (chapter_id, project_id)
    REFERENCES novel_chapters(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_scene_plans_chapter
  ON novel_scene_plans(project_id, chapter_id, sort_order, created_at);
CREATE INDEX idx_novel_scene_plans_character
  ON novel_scene_plans(project_id, pov_character_id);
CREATE INDEX idx_novel_scene_plans_location
  ON novel_scene_plans(project_id, location_id);

-- 故事时间线事件：四种 time_kind；不强制精确日期。
-- 相对锚点使用延迟外键，备份恢复时整表插入后再统一校验；命令层阻止删除仍有
-- 依赖锚点的事件，因此不会静默把相对时间变成未知。
CREATE TABLE novel_timeline_events (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  time_kind TEXT NOT NULL DEFAULT 'unknown'
    CHECK (time_kind IN ('absolute', 'relative', 'interval', 'unknown')),
  start_value TEXT NOT NULL DEFAULT '',
  end_value TEXT NOT NULL DEFAULT '',
  time_precision TEXT NOT NULL DEFAULT 'unknown'
    CHECK (time_precision IN ('instant', 'minute', 'hour', 'day', 'month', 'year', 'era', 'unknown')),
  calendar_ref TEXT NOT NULL DEFAULT '',
  relative_anchor_event_id TEXT,
  relative_offset TEXT NOT NULL DEFAULT '',
  location_id TEXT REFERENCES novel_worldview_entries(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'confirmed', 'disputed', 'cancelled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (id, project_id),
  FOREIGN KEY (relative_anchor_event_id)
    REFERENCES novel_timeline_events(id)
    ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX idx_novel_timeline_events_project
  ON novel_timeline_events(project_id, updated_at DESC);
CREATE INDEX idx_novel_timeline_events_kind
  ON novel_timeline_events(project_id, time_kind, time_precision);
CREATE INDEX idx_novel_timeline_events_anchor
  ON novel_timeline_events(relative_anchor_event_id);

-- 事件参与者/地点/势力/物品/剧情线/大纲节点关联；entity_id 多态，归属命令层校验。
CREATE TABLE novel_timeline_event_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('character', 'worldview', 'plotline', 'outline_node')),
  entity_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, event_id, entity_type, entity_id),
  FOREIGN KEY (event_id, project_id)
    REFERENCES novel_timeline_events(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_event_links_entity
  ON novel_timeline_event_links(project_id, entity_type, entity_id);

-- 事件关系：时间顺序与因果关系分离；hard_constraint 参与顺序环校验。
CREATE TABLE novel_timeline_event_relations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  from_event_id TEXT NOT NULL,
  to_event_id TEXT NOT NULL,
  relation_type TEXT NOT NULL
    CHECK (relation_type IN ('before', 'after', 'overlaps', 'starts_with', 'ends_with',
                             'causes', 'caused_by', 'depends_on', 'same_period')),
  hard_constraint INTEGER NOT NULL DEFAULT 0 CHECK (hard_constraint IN (0, 1)),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (from_event_id <> to_event_id),
  UNIQUE (project_id, from_event_id, to_event_id, relation_type),
  FOREIGN KEY (from_event_id, project_id)
    REFERENCES novel_timeline_events(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (to_event_id, project_id)
    REFERENCES novel_timeline_events(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_event_relations_from
  ON novel_timeline_event_relations(project_id, from_event_id, relation_type);
CREATE INDEX idx_novel_event_relations_to
  ON novel_timeline_event_relations(project_id, to_event_id, relation_type);

-- 叙事呈现：读者接触顺序与故事时间完全独立；scene 可空（章节级呈现）。
CREATE TABLE novel_event_presentations (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  scene_id TEXT REFERENCES novel_scene_plans(id) ON DELETE SET NULL,
  presentation_order INTEGER NOT NULL DEFAULT 0
    CHECK (presentation_order >= 0 AND presentation_order <= 1000000),
  presentation_mode TEXT NOT NULL DEFAULT 'present'
    CHECK (presentation_mode IN ('present', 'flashback', 'foreshadow', 'report', 'dream', 'retelling')),
  disclosure_level TEXT NOT NULL DEFAULT 'full'
    CHECK (disclosure_level IN ('hint', 'partial', 'full')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (event_id, project_id)
    REFERENCES novel_timeline_events(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id, project_id)
    REFERENCES novel_chapters(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_event_presentations_chapter
  ON novel_event_presentations(project_id, chapter_id, presentation_order, created_at);
CREATE INDEX idx_novel_event_presentations_event
  ON novel_event_presentations(project_id, event_id, presentation_order);

-- 场景关联：参与人物 / 剧情线 / 大纲 Beat / 时间事件；地点用主表 location_id。
CREATE TABLE novel_scene_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  scene_id TEXT NOT NULL,
  entity_type TEXT NOT NULL
    CHECK (entity_type IN ('character', 'plotline', 'outline_node', 'timeline_event')),
  entity_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, scene_id, entity_type, entity_id),
  FOREIGN KEY (scene_id, project_id)
    REFERENCES novel_scene_plans(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_scene_links_entity
  ON novel_scene_links(project_id, entity_type, entity_id);
"#,
);

pub const TIME_KINDS: &[&str] = &["absolute", "relative", "interval", "unknown"];
pub const TIME_PRECISIONS: &[&str] = &[
    "instant", "minute", "hour", "day", "month", "year", "era", "unknown",
];
pub const EVENT_STATUSES: &[&str] = &["planned", "confirmed", "disputed", "cancelled"];
pub const RELATION_TYPES: &[&str] = &[
    "before",
    "after",
    "overlaps",
    "starts_with",
    "ends_with",
    "causes",
    "caused_by",
    "depends_on",
    "same_period",
];
pub const PRESENTATION_MODES: &[&str] = &[
    "present",
    "flashback",
    "foreshadow",
    "report",
    "dream",
    "retelling",
];
pub const DISCLOSURE_LEVELS: &[&str] = &["hint", "partial", "full"];
pub const SCENE_STATUSES: &[&str] = &["planned", "drafting", "written", "revised", "cut"];
pub const EVENT_LINK_ENTITY_TYPES: &[&str] =
    &["character", "worldview", "plotline", "outline_node"];
pub const SCENE_LINK_ENTITY_TYPES: &[&str] =
    &["character", "plotline", "outline_node", "timeline_event", "worldview"];

pub(crate) const MAX_TITLE_CHARS: usize = 160;
pub(crate) const MAX_SHORT_CHARS: usize = 160;
pub(crate) const MAX_SUMMARY_CHARS: usize = 4000;
pub(crate) const MAX_LONG_TEXT_CHARS: usize = 2000;
pub(crate) const MAX_NOTE_CHARS: usize = 1000;
pub(crate) const MAX_CALENDAR_CHARS: usize = 120;
pub(crate) const MAX_EMOTION_CHARS: usize = 160;
pub(crate) const MAX_LINKS: usize = 50;
pub(crate) const MAX_SCENES_PER_CHAPTER: usize = 300;
pub(crate) const MAX_SORT_ORDER: i64 = 1_000_000;
