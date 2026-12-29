-- v182: author-owned verified external analysis, not canonical novel objects.
CREATE TABLE novel_material_proposal_imports (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE CHECK(length(id)=36),
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    chapter_id TEXT NOT NULL CHECK(length(chapter_id) BETWEEN 1 AND 200),
    revision_id TEXT NOT NULL CHECK(length(revision_id) BETWEEN 1 AND 200),
    revision_no INTEGER NOT NULL CHECK(revision_no>=1),
    content_sha256 TEXT NOT NULL CHECK(length(content_sha256)=64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'),
    package_id TEXT NOT NULL CHECK(length(package_id)=64 AND package_id NOT GLOB '*[^0-9a-f]*'),
    payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256)=64 AND payload_sha256 NOT GLOB '*[^0-9a-f]*'),
    request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^0-9a-f]*'),
    epoch_sha256 TEXT NOT NULL CHECK(length(epoch_sha256)=64 AND epoch_sha256 NOT GLOB '*[^0-9a-f]*'),
    return_json TEXT NOT NULL CHECK(length(CAST(return_json AS BLOB)) BETWEEN 1 AND 65536 AND json_valid(return_json)),
    received_at TEXT NOT NULL,
    UNIQUE(id,project_id,chapter_id), UNIQUE(project_id,package_id,payload_sha256)
);
CREATE INDEX idx_novel_material_proposal_imports_scope ON novel_material_proposal_imports(project_id,chapter_id,seq DESC);
CREATE TRIGGER novel_material_proposal_imports_immutable BEFORE UPDATE ON novel_material_proposal_imports
BEGIN SELECT RAISE(ABORT,'资料建议记录不可覆盖'); END;
CREATE TABLE novel_material_proposal_reviews (
    id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=36),
    import_id TEXT NOT NULL, project_id TEXT NOT NULL, chapter_id TEXT NOT NULL,
    candidate_id TEXT NOT NULL CHECK(length(candidate_id)=64 AND candidate_id NOT GLOB '*[^0-9a-f]*'),
    decision TEXT NOT NULL CHECK(decision IN ('accepted_proposal','dismissed')),
    reason TEXT NOT NULL CHECK(length(CAST(reason AS BLOB))<=500),
    created_at TEXT NOT NULL,
    request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64 AND request_sha256 NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(import_id,candidate_id),
    FOREIGN KEY(import_id,project_id,chapter_id) REFERENCES novel_material_proposal_imports(id,project_id,chapter_id) ON DELETE CASCADE
);
CREATE TRIGGER novel_material_proposal_reviews_immutable BEFORE UPDATE ON novel_material_proposal_reviews
BEGIN SELECT RAISE(ABORT,'资料建议审阅不可覆盖'); END;
