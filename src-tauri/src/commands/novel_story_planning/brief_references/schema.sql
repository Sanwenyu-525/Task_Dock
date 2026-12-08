-- 清除字段后仍保留关系版本，防止旧窗口以版本 0 覆盖。
CREATE TABLE novel_outline_brief_ref_versions (
    node_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES novel_story_briefs(project_id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version >= 1),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (node_id, project_id),
    FOREIGN KEY (node_id, project_id)
        REFERENCES novel_outline_nodes(id, project_id) ON DELETE CASCADE
);
-- 字段是可检索的关系键；只有字段原值保留其 JSON 类型。
CREATE TABLE novel_outline_brief_refs (
    node_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    field TEXT NOT NULL CHECK (field IN (
        'title','genre','audience','premise','logline','theme','synopsis','tone',
        'povStrategy','tense','plannedDeadline','constraints','status'
    )),
    captured_value TEXT NOT NULL CHECK (json_valid(captured_value)),
    captured_brief_revision INTEGER NOT NULL CHECK (captured_brief_revision >= 0),
    PRIMARY KEY (node_id, field),
    FOREIGN KEY (node_id, project_id)
        REFERENCES novel_outline_brief_ref_versions(node_id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_outline_brief_refs_project
    ON novel_outline_brief_refs(project_id, field, node_id);
