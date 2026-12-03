//! v112 迁移 SQL。

pub const MIGRATION_112: (i64, &'static str) = (
    112,
    r#"
-- 连续性检查运行记录：范围、规则、耗时、计数；不保存正文。
CREATE TABLE novel_continuity_runs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('book', 'chapter', 'scene')),
  scope_id TEXT,
  scope_name TEXT NOT NULL DEFAULT '',
  rule_ids_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'deterministic'
    CHECK (source IN ('deterministic', 'heuristic', 'mixed', 'ai_suggestion')),
  status TEXT NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed', 'cancelled', 'failed')),
  findings_total INTEGER NOT NULL DEFAULT 0 CHECK (findings_total >= 0),
  new_count INTEGER NOT NULL DEFAULT 0 CHECK (new_count >= 0),
  stale_count INTEGER NOT NULL DEFAULT 0 CHECK (stale_count >= 0),
  error TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  CHECK ((scope_kind = 'book' AND scope_id IS NULL)
         OR (scope_kind IN ('chapter', 'scene') AND scope_id IS NOT NULL))
);
CREATE INDEX idx_novel_continuity_runs_project
  ON novel_continuity_runs(project_id, started_at DESC);

-- 连续性 Finding：规则/版本/来源/严重度/置信度/目标与状态。
CREATE TABLE novel_continuity_findings (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  rule_id TEXT NOT NULL,
  rule_version INTEGER NOT NULL DEFAULT 1 CHECK (rule_version >= 1 AND rule_version <= 9),
  rule_title TEXT NOT NULL,
  source TEXT NOT NULL
    CHECK (source IN ('deterministic', 'heuristic', 'ai_suggestion')),
  severity TEXT NOT NULL CHECK (severity IN ('high', 'medium', 'low')),
  confidence REAL NOT NULL DEFAULT 0.5 CHECK (confidence >= 0.0 AND confidence <= 1.0),
  title TEXT NOT NULL,
  explanation TEXT NOT NULL,
  target_type TEXT NOT NULL
    CHECK (target_type IN ('thread', 'timeline_event', 'scene', 'presentation', 'chapter')),
  target_id TEXT NOT NULL,
  target_label TEXT NOT NULL DEFAULT '',
  scope_chapter_id TEXT REFERENCES novel_chapters(id) ON DELETE SET NULL,
  scope_scene_id TEXT REFERENCES novel_scene_plans(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'accepted', 'dismissed', 'fixed', 'stale')),
  fingerprint TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  status_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, fingerprint),
  UNIQUE (id, project_id)
);
CREATE INDEX idx_novel_continuity_findings_project
  ON novel_continuity_findings(project_id, status, updated_at DESC);
CREATE INDEX idx_novel_continuity_findings_rule
  ON novel_continuity_findings(project_id, rule_id, last_seen_at DESC);

-- 证据引用：不复制正文，只保存稳定 ID、角色与短摘录。
CREATE TABLE novel_continuity_finding_evidence (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  ref_type TEXT NOT NULL
    CHECK (ref_type IN ('thread', 'thread_link', 'chapter', 'scene', 'timeline_event',
                        'timeline_relation', 'presentation', 'worldview')),
  ref_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '',
  label TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, finding_id, ref_type, ref_id, role),
  FOREIGN KEY (finding_id, project_id)
    REFERENCES novel_continuity_findings(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_continuity_evidence_finding
  ON novel_continuity_finding_evidence(project_id, finding_id);

-- Finding 状态历史：只记录真实状态变化，原因必填。
CREATE TABLE novel_continuity_finding_history (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  from_status TEXT NOT NULL,
  to_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  FOREIGN KEY (finding_id, project_id)
    REFERENCES novel_continuity_findings(id, project_id) ON DELETE CASCADE
);
CREATE INDEX idx_novel_continuity_history_finding
  ON novel_continuity_finding_history(project_id, finding_id, changed_at);
"#,
);
