CREATE TABLE novel_source_cli_requests (
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    response_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, request_id)
);

CREATE INDEX novel_source_cli_requests_expiry ON novel_source_cli_requests(expires_at);
