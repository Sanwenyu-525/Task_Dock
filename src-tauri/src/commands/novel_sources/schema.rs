//! 外部资料接入迁移 v127（Phase 1）：来源根 / 扫描 / 文件 / 分节 / 来源溯源 / 冲突。
//!
//! 归属：小说线。`part_04.rs` 只引用本常量，避免改动并行任务正在编辑的 `part_03.rs`。
//! 除 `novel_chapter_source_provenance` 与 `novel_import_conflicts` 外，其余四张表
//! 都含本机绝对路径或文件身份，按本机瞬时状态处理（备份写空 section）。

pub const MIGRATION_127: (i64, &'static str) = (
    127,
    r#"
-- 来源根：用户显式登记的本机目录。folder_path 是授权快照，解除绑定只删本表，
-- 不删除已导入章节；跨机恢复时本表为空，需要重新授权目录。
CREATE TABLE novel_source_root_settings (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  folder_path TEXT NOT NULL COLLATE NOCASE,
  source_kind TEXT NOT NULL DEFAULT 'project_folder'
    CHECK (source_kind IN ('project_root','project_folder')),
  role TEXT NOT NULL DEFAULT 'source'
    CHECK (role IN ('source','reference','documents')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  recursive INTEGER NOT NULL DEFAULT 1 CHECK (recursive IN (0,1)),
  max_depth INTEGER NOT NULL DEFAULT 8 CHECK (max_depth BETWEEN 1 AND 32),
  include_hidden INTEGER NOT NULL DEFAULT 0 CHECK (include_hidden IN (0,1)),
  include_extensions_json TEXT NOT NULL DEFAULT '["txt","md"]',
  exclude_patterns_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'unbound'
    CHECK (status IN ('unbound','disabled','ready','missing','permission_denied')),
  last_scan_at TEXT,
  last_scan_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_novel_source_root_path
  ON novel_source_root_settings(project_id, folder_path);
CREATE INDEX idx_novel_source_root_status
  ON novel_source_root_settings(project_id, status);

-- 扫描任务：本机过程状态。崩溃后残留 running 由下次扫描按超时收敛为 failed。
CREATE TABLE novel_source_scan_runs (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  root_id TEXT NOT NULL REFERENCES novel_source_root_settings(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('full','incremental','verify')),
  status TEXT NOT NULL
    CHECK (status IN ('queued','running','succeeded','partial','failed','cancelled')),
  started_at TEXT NOT NULL,
  finished_at TEXT,
  files_seen INTEGER NOT NULL DEFAULT 0,
  files_parsed INTEGER NOT NULL DEFAULT 0,
  files_skipped INTEGER NOT NULL DEFAULT 0,
  files_failed INTEGER NOT NULL DEFAULT 0,
  files_new INTEGER NOT NULL DEFAULT 0,
  files_changed INTEGER NOT NULL DEFAULT 0,
  files_unchanged INTEGER NOT NULL DEFAULT 0,
  files_missing INTEGER NOT NULL DEFAULT 0,
  files_duplicate INTEGER NOT NULL DEFAULT 0,
  bytes_read INTEGER NOT NULL DEFAULT 0,
  budget_exceeded INTEGER NOT NULL DEFAULT 0 CHECK (budget_exceeded IN (0,1)),
  error_code TEXT,
  error_message TEXT
);
CREATE INDEX idx_novel_source_scan_project
  ON novel_source_scan_runs(project_id, started_at DESC);

-- 文件状态：relative_path 用 NOCASE 唯一；content_hash 为空表示未读取/读取失败。
CREATE TABLE novel_source_files (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  root_id TEXT NOT NULL REFERENCES novel_source_root_settings(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL COLLATE NOCASE,
  absolute_path TEXT NOT NULL,
  file_name TEXT NOT NULL,
  ext TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  modified_ms INTEGER,
  file_identity TEXT,
  content_hash TEXT,
  quick_signature TEXT,
  parse_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (parse_status IN
      ('pending','parsed','unsupported','too_large','unreadable','missing','duplicate')),
  section_count INTEGER NOT NULL DEFAULT 0,
  imported_chapter_count INTEGER NOT NULL DEFAULT 0,
  last_scan_id TEXT,
  last_seen_at TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error_code TEXT
);
CREATE UNIQUE INDEX uq_novel_source_file_path
  ON novel_source_files(root_id, relative_path);
CREATE INDEX idx_novel_source_file_status
  ON novel_source_files(project_id, parse_status);
CREATE INDEX idx_novel_source_file_hash
  ON novel_source_files(project_id, content_hash);

-- 解析片段：start_scalar/end_scalar 是解码后文本的 Unicode 标量下标（左闭右开），
-- 与前端 UTF-16 偏移的换算由 DTO 额外给出，数据库只存标量口径。
CREATE TABLE novel_source_file_sections (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES novel_source_files(id) ON DELETE CASCADE,
  section_key TEXT NOT NULL,
  title TEXT NOT NULL,
  start_scalar INTEGER NOT NULL CHECK (start_scalar >= 0),
  end_scalar INTEGER NOT NULL CHECK (end_scalar >= start_scalar),
  start_line INTEGER NOT NULL DEFAULT 0,
  end_line INTEGER NOT NULL DEFAULT 0,
  content_hash TEXT NOT NULL,
  split_method TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.5,
  section_index INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_novel_source_section
  ON novel_source_file_sections(file_id, section_key);
CREATE INDEX idx_novel_source_section_order
  ON novel_source_file_sections(file_id, section_index);

-- 来源溯源：路径无关（relative_path 保留相对路径，source_file_id 只作本机便捷索引，
-- 不设外键，避免跨机恢复时指向本机瞬时文件表）。每章只允许一个权威同步源。
CREATE TABLE novel_chapter_source_provenance (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES novel_chapters(id) ON DELETE CASCADE,
  provenance_kind TEXT NOT NULL DEFAULT 'source_section'
    CHECK (provenance_kind IN ('source_section')),
  source_label TEXT NOT NULL DEFAULT '',
  source_file_id TEXT,
  relative_path TEXT NOT NULL COLLATE NOCASE,
  source_file_name TEXT NOT NULL DEFAULT '',
  section_key TEXT NOT NULL,
  parser_id TEXT NOT NULL DEFAULT 'novel_source_v1',
  parser_version TEXT NOT NULL DEFAULT '1',
  last_imported_source_hash TEXT NOT NULL,
  last_synced_chapter_hash TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  sync_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sync_enabled IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(chapter_id, provenance_kind)
);
CREATE INDEX idx_novel_provenance_project
  ON novel_chapter_source_provenance(project_id, relative_path, section_key);
CREATE INDEX idx_novel_provenance_file
  ON novel_chapter_source_provenance(source_file_id);
CREATE INDEX idx_novel_provenance_hash
  ON novel_chapter_source_provenance(project_id, last_imported_source_hash);

-- 冲突：三方哈希。源变本地未变走安全更新，不产生冲突；双方都变才进入本表。
CREATE TABLE novel_import_conflicts (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES workspace_projects(id) ON DELETE CASCADE,
  provenance_id TEXT REFERENCES novel_chapter_source_provenance(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES novel_chapters(id) ON DELETE CASCADE,
  source_file_id TEXT,
  source_hash TEXT,
  local_hash TEXT,
  base_source_hash TEXT,
  base_local_hash TEXT,
  kind TEXT NOT NULL
    CHECK (kind IN ('source_changed_local_changed','source_missing','source_moved','chapter_missing')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolution TEXT CHECK (resolution IN ('keep_local','use_source','merge','unlink')),
  detail TEXT NOT NULL DEFAULT '',
  operation_id TEXT,
  detected_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX idx_novel_import_conflict_open
  ON novel_import_conflicts(project_id, status, detected_at);
"#,
);

/// 资料类型候选与人工改判（本机瞬时来源表，不进备份内容）。
///
/// candidate_kind 为 NULL 表示旧行尚未按正文结构分类；增量扫描会补扫一次。
/// manual_kind 为 NULL 表示沿用候选；候选与手动类型都只影响导入前默认勾选，
/// 不改变已有章节正文或导入匹配规则。
pub const MIGRATION_169: (i64, &'static str) = (
    169,
    r#"
ALTER TABLE novel_source_files ADD COLUMN candidate_kind TEXT
  CHECK (candidate_kind IS NULL OR candidate_kind IN ('chapter','setting','outline','other','unknown'));
ALTER TABLE novel_source_files ADD COLUMN candidate_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE novel_source_files ADD COLUMN manual_kind TEXT
  CHECK (manual_kind IS NULL OR manual_kind IN ('chapter','setting','outline','other'));

ALTER TABLE novel_source_file_sections ADD COLUMN candidate_kind TEXT NOT NULL DEFAULT 'unknown'
  CHECK (candidate_kind IN ('chapter','setting','outline','other','unknown'));
ALTER TABLE novel_source_file_sections ADD COLUMN candidate_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE novel_source_file_sections ADD COLUMN manual_kind TEXT
  CHECK (manual_kind IS NULL OR manual_kind IN ('chapter','setting','outline','other'));
"#,
);
