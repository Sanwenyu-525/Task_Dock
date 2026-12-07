-- 调研记录不复制整章正文；项目是唯一强引用，章/笔记/原关联为历史弱 ID。
CREATE TABLE novel_chapter_research (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    chapter_id TEXT NOT NULL,
    chapter_title TEXT NOT NULL,
    content_sha256 TEXT NOT NULL CHECK (
        length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
    anchor_start INTEGER,
    anchor_end INTEGER,
    anchor_text TEXT,
    link_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    note_title TEXT NOT NULL,
    note_revision INTEGER NOT NULL CHECK (note_revision>=1),
    source_excerpts TEXT NOT NULL DEFAULT '[]' CHECK (
        json_valid(source_excerpts) AND json_type(source_excerpts)='array'
        AND json_array_length(source_excerpts)<=30),
    applied_text TEXT NOT NULL CHECK (length(applied_text) BETWEEN 1 AND 4000),
    created_at TEXT NOT NULL,
    CHECK ((anchor_start IS NULL AND anchor_end IS NULL AND anchor_text IS NULL) OR
        (anchor_start IS NOT NULL AND anchor_end IS NOT NULL AND anchor_text IS NOT NULL
         AND typeof(anchor_start)='integer' AND typeof(anchor_end)='integer'
         AND anchor_start>=0 AND anchor_end>anchor_start AND anchor_end<=4294967295
         AND length(anchor_text) BETWEEN 1 AND 20000))
);
CREATE INDEX idx_novel_chapter_research_project
    ON novel_chapter_research(project_id,created_at DESC,id DESC);
CREATE INDEX idx_novel_chapter_research_chapter
    ON novel_chapter_research(project_id,chapter_id,created_at DESC,id DESC);
CREATE TRIGGER novel_chapter_research_block_update
BEFORE UPDATE ON novel_chapter_research
BEGIN
    SELECT RAISE(ABORT, 'novel chapter research is append-only');
END;
