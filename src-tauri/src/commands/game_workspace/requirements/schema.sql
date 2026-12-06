-- Player needs are independent of production items; links keep source identities only.
CREATE TABLE game_requirements (
    id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    problem TEXT NOT NULL,
    goal TEXT NOT NULL,
    acceptance_criteria_json TEXT NOT NULL
        CHECK (json_valid(acceptance_criteria_json) AND json_type(acceptance_criteria_json) = 'array'),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, id)
);
CREATE INDEX idx_game_requirements_project ON game_requirements(project_id, created_at DESC, id);

-- Weak source references preserve the relation when source records disappear.
CREATE TABLE game_requirement_links (
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    requirement_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('design_version', 'workspace_item', 'test', 'release_receipt')),
    target_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (requirement_id, kind, target_id),
    FOREIGN KEY (project_id, requirement_id)
        REFERENCES game_requirements(project_id, id) ON DELETE CASCADE
);
CREATE INDEX idx_game_requirement_links_target
    ON game_requirement_links(project_id, kind, target_id);
