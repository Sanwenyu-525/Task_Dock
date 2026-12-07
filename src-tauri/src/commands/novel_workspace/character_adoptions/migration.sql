-- 人物字段采纳历史：只有项目强引用，删除人物、笔记或原关联均保留当时快照。
CREATE TABLE novel_character_adoptions (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    character_id TEXT NOT NULL,
    character_name TEXT NOT NULL,
    character_revision INTEGER NOT NULL CHECK (character_revision >= 1),
    link_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    note_title TEXT NOT NULL,
    note_revision INTEGER NOT NULL CHECK (note_revision >= 1),
    field TEXT NOT NULL CHECK (field IN ('intro','appearance','background','motivation','faction','notes')),
    source_excerpts TEXT NOT NULL DEFAULT '[]'
        CHECK (json_valid(source_excerpts) AND json_type(source_excerpts) = 'array'
            AND json_array_length(source_excerpts) <= 30),
    applied_text TEXT NOT NULL CHECK (length(applied_text) BETWEEN 1 AND 4000),
    created_at TEXT NOT NULL
);
CREATE INDEX idx_novel_character_adoptions_project
    ON novel_character_adoptions(project_id, created_at DESC, id DESC);
CREATE INDEX idx_novel_character_adoptions_character
    ON novel_character_adoptions(project_id, character_id, created_at DESC, id DESC);
CREATE TRIGGER novel_character_adoptions_block_update
BEFORE UPDATE ON novel_character_adoptions
BEGIN
    SELECT RAISE(ABORT, 'novel character adoption is append-only');
END;
