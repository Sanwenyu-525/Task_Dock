//! 对象注册表与跨域关联的历史迁移（v101/v104）。

/// v101：内容对象注册表 + 语义关系 + 三类扩展表。纯新增，不改既有列。
pub const MIGRATION_101: (i64, &'static str) = (
    101,
    r#"
-- v101（游戏 G1-M0）：内容对象注册表 / 语义关系 / system-mechanic-level 扩展表。
-- 与 workspace_items 分表：内容对象有独立类型、生命周期与 revision，不回填既有事项。
-- 扩展表与关系表使用 (id, project_id) 复合外键，数据库层阻止挂错项目。
CREATE TABLE game_content_objects (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_type TEXT NOT NULL CHECK (object_type IN ('system','mechanic','level')),
  name TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  parent_object_id TEXT,
  lifecycle_status TEXT NOT NULL DEFAULT 'draft'
    CHECK (lifecycle_status IN ('draft','active','review','approved','deprecated','archived')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(id, project_id)
);
CREATE INDEX idx_game_objects_project
  ON game_content_objects(project_id, object_type, lifecycle_status);
CREATE INDEX idx_game_objects_parent ON game_content_objects(parent_object_id);
CREATE INDEX idx_game_objects_slug ON game_content_objects(project_id, object_type, slug);

CREATE TABLE game_content_edges (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  source_object_id TEXT NOT NULL,
  target_object_id TEXT NOT NULL,
  relation_type TEXT NOT NULL
    CHECK (relation_type IN ('uses_mechanic','depends_on','uses_scene','appears_in')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (source_object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (target_object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  UNIQUE(project_id, source_object_id, target_object_id, relation_type)
);
CREATE INDEX idx_game_edges_source
  ON game_content_edges(project_id, source_object_id, relation_type);
CREATE INDEX idx_game_edges_target
  ON game_content_edges(project_id, target_object_id, relation_type);

CREATE TABLE game_systems (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  experience TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '',
  dependencies TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);

CREATE TABLE game_mechanics (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT '',
  triggers TEXT NOT NULL DEFAULT '',
  preconditions TEXT NOT NULL DEFAULT '',
  state_rules TEXT NOT NULL DEFAULT '',
  parameters TEXT NOT NULL DEFAULT '',
  failure_cases TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);

CREATE TABLE game_levels (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  objective TEXT NOT NULL DEFAULT '',
  flow TEXT NOT NULL DEFAULT '',
  entry_exit TEXT NOT NULL DEFAULT '',
  gates TEXT NOT NULL DEFAULT '',
  rewards TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);
"#,
);

/// v104（W1）：对象↔公共事项 / 对象↔已登记游戏资源的类型化关联。
///
/// 与 `game_content_edges` 分开：跨域目标各自建表，不做 `target_type/target_id`
/// 万能多态边表。两张表都用 `(object_id, project_id)` 与目标 `(id, project_id)`
/// 复合外键，项目归属和目标存在性由数据库兜底；目标删除只级联删关联，不删对象。
/// 为复合外键补充的 `(id, project_id)` 唯一索引不改变既有主键语义。
pub const MIGRATION_104: (i64, &'static str) = (
    104,
    r#"
CREATE UNIQUE INDEX idx_workspace_items_id_project
  ON workspace_items(id, project_id);
CREATE UNIQUE INDEX idx_game_assets_id_project
  ON game_assets(id, project_id);

CREATE TABLE game_content_item_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (item_id, project_id)
    REFERENCES workspace_items(id, project_id) ON DELETE CASCADE,
  UNIQUE (project_id, object_id, item_id)
);
CREATE INDEX idx_gc_item_links_item
  ON game_content_item_links(project_id, item_id);

CREATE TABLE game_content_asset_links (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  object_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (asset_id, project_id)
    REFERENCES game_assets(id, project_id) ON DELETE CASCADE,
  UNIQUE (project_id, object_id, asset_id)
);
CREATE INDEX idx_gc_asset_links_asset
  ON game_content_asset_links(project_id, asset_id);
"#,
);
