-- v149: append-only release scope revisions and explicit release-plan bindings.
CREATE TABLE game_release_scopes (
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    iteration INTEGER NOT NULL CHECK (iteration >= 1),
    release_version TEXT NOT NULL,
    build_id TEXT NOT NULL,
    build_fingerprint TEXT NOT NULL,
    items_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    PRIMARY KEY (project_id, id, revision)
);
CREATE INDEX idx_game_release_scopes_version
    ON game_release_scopes(project_id, iteration, release_version, created_at DESC);
CREATE TABLE game_release_scope_plan_bindings (
    project_id TEXT NOT NULL,
    evidence_id TEXT NOT NULL,
    scope_id TEXT NOT NULL,
    scope_revision INTEGER NOT NULL,
    PRIMARY KEY (project_id, evidence_id),
    FOREIGN KEY (project_id, evidence_id)
        REFERENCES game_lifecycle_evidence(project_id, id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, scope_id, scope_revision)
        REFERENCES game_release_scopes(project_id, id, revision) ON DELETE CASCADE
);
