CREATE TABLE novel_file_research_notes (
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    request_sha256 TEXT NOT NULL CHECK (length(request_sha256)=64),
    source_link_id TEXT NOT NULL,
    source_target_sha256 TEXT NOT NULL CHECK (length(source_target_sha256)=64),
    source_label TEXT NOT NULL,
    source_sha256 TEXT NOT NULL CHECK (length(source_sha256)=64),
    note_id TEXT NOT NULL,
    note_link_id TEXT NOT NULL,
    note_title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, request_id),
    UNIQUE (project_id, note_id)
);
CREATE TRIGGER novel_file_research_notes_immutable
BEFORE UPDATE ON novel_file_research_notes
BEGIN
    SELECT RAISE(ABORT, 'file research origin is immutable');
END;
