-- Device-local journal, never a synchronized entity. An intent is not a receipt.
CREATE TABLE novel_pending_origin (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), origin TEXT NOT NULL CHECK(length(origin)=32)
);
INSERT INTO novel_pending_origin VALUES(1,lower(hex(randomblob(16))));
CREATE TABLE novel_pending_operations (
 project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
 target_kind TEXT NOT NULL CHECK(target_kind IN ('chapter','worldview','scene','timeline_event','annotation')),
 target_id TEXT NOT NULL, parent_id TEXT NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('chapter_research','object_research','annotation_handoff','annotation_apply')),
 request_id TEXT NOT NULL CHECK(length(request_id)=36),
 generation TEXT NOT NULL CHECK(length(generation)=64),
 digest TEXT NOT NULL CHECK(length(digest)=64),
 input TEXT NOT NULL CHECK(length(CAST(input AS BLOB))<=524288),
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','dismissed','confirmed')),
 created_at TEXT NOT NULL, confirmed_at TEXT,
 CHECK((state='confirmed' AND confirmed_at IS NOT NULL AND input='null') OR (state<>'confirmed' AND confirmed_at IS NULL)),
 PRIMARY KEY(action,request_id)
);
CREATE UNIQUE INDEX novel_pending_scope ON novel_pending_operations
(project_id,target_kind,target_id,parent_id,generation,action,
 CASE action WHEN 'annotation_handoff' THEN json_extract(input,'$.expectedPackageId')
             WHEN 'annotation_apply' THEN json_extract(input,'$.packageId') ELSE '' END) WHERE state='pending';
CREATE INDEX novel_pending_history_scope ON novel_pending_operations(project_id,target_kind,target_id,parent_id,created_at);
