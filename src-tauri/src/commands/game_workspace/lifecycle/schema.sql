-- v134: project lifecycle. The latest activity determines stage, iteration and revision.
CREATE TABLE game_lifecycle_evidence (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    stage TEXT NOT NULL CHECK (stage IN ('concept', 'pre_production', 'prototype', 'vertical_slice',
        'production', 'alpha', 'beta', 'release', 'live_ops')),
    iteration INTEGER NOT NULL CHECK (iteration >= 1),
    kind TEXT NOT NULL CHECK (kind IN ('brief', 'design', 'build', 'test', 'release_plan',
        'release_receipt', 'operations', 'feedback')),
    title TEXT NOT NULL,
    details TEXT NOT NULL,
    source TEXT NOT NULL,
    reference_id TEXT,
    reference_revision TEXT,
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    recorded_by TEXT NOT NULL,
    version TEXT,
    channel TEXT,
    rollback_plan TEXT,
    UNIQUE (project_id, id)
);

CREATE INDEX idx_game_lifecycle_evidence_stage
    ON game_lifecycle_evidence (project_id, iteration, stage, kind);

CREATE TABLE game_lifecycle_activity (
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK (revision >= 1),
    type TEXT NOT NULL CHECK (type IN ('evidence_recorded', 'stage_approved',
        'changes_requested', 'release_approved', 'iteration_started')),
    from_stage TEXT NOT NULL,
    to_stage TEXT NOT NULL,
    iteration INTEGER NOT NULL CHECK (iteration >= 1),
    reason TEXT NOT NULL,
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL,
    evidence_id TEXT,
    feedback_id TEXT,
    item_id TEXT,
    gate_json TEXT,
    PRIMARY KEY (project_id, revision),
    FOREIGN KEY (project_id, evidence_id)
        REFERENCES game_lifecycle_evidence(project_id, id) ON DELETE CASCADE,
    FOREIGN KEY (project_id, feedback_id)
        REFERENCES game_lifecycle_evidence(project_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_game_lifecycle_activity_approval
    ON game_lifecycle_activity (project_id, iteration, type, revision DESC);

CREATE INDEX idx_game_lifecycle_activity_evidence
    ON game_lifecycle_activity (project_id, evidence_id, type);
