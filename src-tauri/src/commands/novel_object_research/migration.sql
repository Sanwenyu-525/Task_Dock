-- 世界观、事件、场景调研历史：项目唯一强引用；所有对象和原笔记身份均为历史弱 ID。
CREATE TABLE novel_object_research (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    target_kind TEXT NOT NULL CHECK (target_kind IN ('worldview','timeline_event','scene')),
    target_id TEXT NOT NULL,
    target_title TEXT NOT NULL,
    link_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    note_title TEXT NOT NULL,
    note_revision INTEGER NOT NULL CHECK (note_revision>=1),
    source_excerpts TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(source_excerpts) AND json_type(source_excerpts)='array'
        AND json_array_length(source_excerpts)<=30),
    applied_text TEXT NOT NULL CHECK (length(applied_text) BETWEEN 1 AND 4000),
    created_at TEXT NOT NULL
);
CREATE INDEX idx_novel_object_research_project
    ON novel_object_research(project_id,created_at DESC,id DESC);
CREATE INDEX idx_novel_object_research_target
    ON novel_object_research(project_id,target_kind,target_id,created_at DESC,id DESC);
CREATE TRIGGER novel_object_research_block_update
BEFORE UPDATE ON novel_object_research
BEGIN
    SELECT RAISE(ABORT, 'novel object research is append-only');
END;
