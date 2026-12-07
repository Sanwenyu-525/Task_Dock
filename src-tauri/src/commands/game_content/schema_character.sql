-- v151：首个专业生产对象 character。保持对象 ID、revision、时间及所有弱/强关联。
-- object_type 不参与外键；用受约束的新列替换旧列，不 DROP 父表，避免级联删除。
-- SQLite 添加非空列需要默认值；领域 API 仍强制显式提交并校验 objectType。
CREATE TEMP TABLE _v151_object_types AS SELECT id, project_id, object_type FROM game_content_objects;

ALTER TABLE game_content_objects ADD COLUMN object_type_next TEXT NOT NULL DEFAULT 'system'
  CHECK (object_type_next IN ('system','mechanic','level','character'));
UPDATE game_content_objects SET object_type_next = object_type;
DROP INDEX idx_game_objects_project;
DROP INDEX idx_game_objects_slug;
ALTER TABLE game_content_objects DROP COLUMN object_type;
ALTER TABLE game_content_objects RENAME COLUMN object_type_next TO object_type;
CREATE INDEX idx_game_objects_project ON game_content_objects(project_id, object_type, lifecycle_status);
CREATE INDEX idx_game_objects_slug ON game_content_objects(project_id, object_type, slug);

CREATE TABLE game_characters (
  object_id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  motivation TEXT NOT NULL DEFAULT '',
  background TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (object_id, project_id)
    REFERENCES game_content_objects(id, project_id) ON DELETE CASCADE
);

-- CHECK 失败会回滚整步迁移与 user_version，不留下半套 schema。
CREATE TEMP TABLE _v151_guard (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO _v151_guard
SELECT NOT EXISTS (
  SELECT * FROM _v151_object_types
  EXCEPT SELECT id, project_id, object_type FROM game_content_objects
) AND NOT EXISTS (
  SELECT id, project_id, object_type FROM game_content_objects
  EXCEPT SELECT * FROM _v151_object_types
) AND NOT EXISTS (
  SELECT 1 FROM pragma_foreign_key_check
  WHERE parent = 'game_content_objects' OR "table" = 'game_characters'
);
DROP TABLE _v151_guard;
DROP TABLE _v151_object_types;
