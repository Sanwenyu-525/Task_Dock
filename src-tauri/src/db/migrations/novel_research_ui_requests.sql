-- Existing research history has no request identity. Only explicit local UI
-- requests gain an immutable, project/operation-scoped retry receipt.
ALTER TABLE novel_chapter_research ADD COLUMN request_id TEXT
    CHECK (request_id IS NULL OR (length(request_id) BETWEEN 1 AND 128));
ALTER TABLE novel_chapter_research ADD COLUMN request_fingerprint TEXT
    CHECK ((request_id IS NULL AND request_fingerprint IS NULL) OR
        (request_id IS NOT NULL AND request_fingerprint IS NOT NULL
         AND length(request_fingerprint)=64 AND request_fingerprint NOT GLOB '*[^0-9a-f]*'));
CREATE UNIQUE INDEX idx_novel_chapter_research_ui_request
    ON novel_chapter_research(project_id,request_id) WHERE request_id IS NOT NULL;

ALTER TABLE novel_object_research ADD COLUMN request_id TEXT
    CHECK (request_id IS NULL OR (length(request_id) BETWEEN 1 AND 128));
ALTER TABLE novel_object_research ADD COLUMN request_fingerprint TEXT
    CHECK ((request_id IS NULL AND request_fingerprint IS NULL) OR
        (request_id IS NOT NULL AND request_fingerprint IS NOT NULL
         AND length(request_fingerprint)=64 AND request_fingerprint NOT GLOB '*[^0-9a-f]*'));
CREATE UNIQUE INDEX idx_novel_object_research_ui_request
    ON novel_object_research(project_id,request_id) WHERE request_id IS NOT NULL;
