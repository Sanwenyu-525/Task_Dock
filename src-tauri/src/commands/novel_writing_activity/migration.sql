-- 不回填历史章节更新时间；只记录本迁移后发生的桌面正文变化。
CREATE TABLE novel_writing_activity_settings (
    project_id TEXT PRIMARY KEY NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
    timezone TEXT NOT NULL DEFAULT 'system' CHECK (
        timezone='system' OR (timezone GLOB '[+-][0-2][0-9]:[0-5][0-9]'
                             AND CAST(substr(timezone,2,2) AS INTEGER)<=23))
);
CREATE TABLE novel_writing_activity_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    -- 章节为历史弱 ID：删章/删卷不撤销已经发生的作者活动。
    chapter_id TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    local_date TEXT NOT NULL CHECK (local_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    timezone TEXT NOT NULL,
    utc_offset_seconds INTEGER NOT NULL CHECK (utc_offset_seconds BETWEEN -86399 AND 86399),
    start_word_count INTEGER NOT NULL CHECK (start_word_count>=0),
    end_word_count INTEGER NOT NULL CHECK (end_word_count>=0),
    net_word_delta INTEGER NOT NULL CHECK (net_word_delta=end_word_count-start_word_count),
    source TEXT NOT NULL DEFAULT 'desktop_autosave' CHECK (source='desktop_autosave')
);
CREATE INDEX idx_novel_writing_activity_date
    ON novel_writing_activity_events(project_id,local_date,id);
CREATE TRIGGER novel_writing_activity_events_block_update
BEFORE UPDATE ON novel_writing_activity_events
BEGIN
    SELECT RAISE(ABORT, 'novel writing activity is append-only');
END;
-- 独立本机 CLI 的幂等回执，不跨设备备份；不包含正文。
CREATE TABLE novel_writing_activity_cli_requests (
    request_id TEXT PRIMARY KEY NOT NULL,
    project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
    request_hash TEXT NOT NULL,
    response_json TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);
CREATE INDEX idx_novel_writing_activity_cli_requests_expires
    ON novel_writing_activity_cli_requests(expires_at);
