-- 本机游戏 CLI 成功回执，和游戏业务修改同事务提交。
CREATE TABLE game_cli_local_requests (
    request_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    request_hash TEXT NOT NULL,
    response_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE INDEX idx_game_cli_local_requests_expiry ON game_cli_local_requests(expires_at);
CREATE INDEX idx_game_cli_local_requests_project ON game_cli_local_requests(project_id);
