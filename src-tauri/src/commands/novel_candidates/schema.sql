-- v138：候选以原灵感笔记 ID 为身份，弱引用不随笔记/项目删除而丢失原样稿。
CREATE TABLE novel_candidates (
    note_id TEXT PRIMARY KEY NOT NULL,
    sample TEXT NOT NULL DEFAULT '',
    research_note_ids TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL CHECK (status IN ('candidate','shelved','adopted')),
    reason TEXT NOT NULL DEFAULT '',
    project_id TEXT,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    adopt_request_hash TEXT NOT NULL DEFAULT '',
    decisions_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (status NOT IN ('shelved','adopted') OR
           length(trim(reason, char(9)||char(10)||char(11)||char(12)||char(13)||' ')) > 0),
    CHECK ((status = 'adopted' AND project_id IS NOT NULL) OR
           (status != 'adopted' AND project_id IS NULL))
);
CREATE UNIQUE INDEX idx_novel_candidates_project ON novel_candidates(project_id)
WHERE project_id IS NOT NULL;
