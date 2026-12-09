-- The added worldview target shares the stable IDs and ownership of existing scene links.
CREATE TABLE novel_scene_links_v163 (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    scene_id TEXT NOT NULL,
    entity_type TEXT NOT NULL CHECK (entity_type IN ('character', 'plotline', 'outline_node', 'timeline_event', 'worldview')),
    entity_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (project_id, scene_id, entity_type, entity_id),
    FOREIGN KEY (scene_id, project_id) REFERENCES novel_scene_plans(id, project_id) ON DELETE CASCADE
);
INSERT INTO novel_scene_links_v163 (id, project_id, scene_id, entity_type, entity_id, role, note, created_at)
    SELECT id, project_id, scene_id, entity_type, entity_id, role, note, created_at FROM novel_scene_links;
DROP TABLE novel_scene_links;
ALTER TABLE novel_scene_links_v163 RENAME TO novel_scene_links;
CREATE INDEX idx_novel_scene_links_entity ON novel_scene_links(project_id, entity_type, entity_id);

-- Older clients cannot preview these links. Only a checked delete that has detached them may proceed.
CREATE TRIGGER novel_worldview_require_scene_unlink
BEFORE DELETE ON novel_worldview_entries
WHEN EXISTS (SELECT 1 FROM workspace_projects WHERE id = OLD.project_id)
 AND EXISTS (SELECT 1 FROM novel_scene_links
             WHERE project_id = OLD.project_id AND entity_type = 'worldview' AND entity_id = OLD.id)
BEGIN
    SELECT RAISE(ABORT, '请使用新版 Task Dock 预览场景设定关联后再删除');
END;
