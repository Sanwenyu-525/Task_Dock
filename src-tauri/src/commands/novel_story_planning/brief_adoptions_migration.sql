-- 故事企划采纳历史：来源笔记与资源关联为历史弱引用，只随项目删除级联。
CREATE TABLE novel_brief_adoptions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    link_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    note_title TEXT NOT NULL,
    note_revision INTEGER NOT NULL CHECK (note_revision >= 1),
    field TEXT NOT NULL CHECK (field IN ('audience', 'premise', 'synopsis')),
    source_excerpts TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(source_excerpts) AND json_type(source_excerpts) = 'array'
            AND json_array_length(source_excerpts) <= 30),
    applied_text TEXT NOT NULL CHECK (length(applied_text) BETWEEN 1 AND 100000),
    brief_revision INTEGER NOT NULL CHECK (brief_revision >= 1),
    created_at TEXT NOT NULL
);
CREATE INDEX idx_novel_brief_adoptions_project
    ON novel_brief_adoptions(project_id, brief_revision DESC, created_at DESC, id DESC);

CREATE TRIGGER novel_brief_adoptions_block_update
BEFORE UPDATE ON novel_brief_adoptions
BEGIN
    SELECT RAISE(ABORT, 'novel brief adoption is append-only');
END;
