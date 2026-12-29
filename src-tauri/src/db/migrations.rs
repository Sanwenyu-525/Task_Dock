//! SQLite 迁移表与原子应用：版本号 = PRAGMA user_version。
//!
//! 本文件只承载迁移 SQL 事实与按序应用逻辑；连接池、设置读写与备份分别见
//! `db/mod.rs`、`db/settings.rs`、`commands/backup`。

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

/// v121：收集与暂存 V2 的持久化结构。
///
/// 只追加表 / 列并回填既有来源关系，不删除、不改写用户正文：
/// - 暂存分区外观（图标 / 颜色），分区名唯一性由应用层校验（历史库可能已有重名，
///   迁移期不能因唯一索引让整库启动失败）；
/// - 笔记分类（单选）、标签（多选，`NOCASE`）、收集来源关系与暂存引用（弱引用）；
/// - 收集箱 → 分区投递的幂等记录。
const MIGRATION_121: &str = r#"
ALTER TABLE shelf_groups ADD COLUMN icon_key TEXT NOT NULL DEFAULT 'folder';
ALTER TABLE shelf_groups ADD COLUMN color_token TEXT NOT NULL DEFAULT 'neutral';
CREATE INDEX idx_shelf_groups_name ON shelf_groups(name COLLATE NOCASE);

CREATE TABLE note_categories (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  color_token TEXT NOT NULL DEFAULT 'neutral',
  icon_key TEXT NOT NULL DEFAULT 'tag',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_note_categories_name ON note_categories(name COLLATE NOCASE);

ALTER TABLE notes ADD COLUMN category_id TEXT
  REFERENCES note_categories(id) ON DELETE SET NULL;
CREATE INDEX idx_notes_category ON notes(category_id, updated_at DESC)
  WHERE category_id IS NOT NULL;

CREATE TABLE note_tags (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  tag TEXT NOT NULL COLLATE NOCASE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (note_id, tag)
);
CREATE INDEX idx_note_tags_tag ON note_tags(tag COLLATE NOCASE, note_id);

CREATE TABLE note_capture_sources (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  capture_id TEXT NOT NULL,
  relation_kind TEXT NOT NULL
    CHECK (relation_kind IN ('converted_from','appended')),
  position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0),
  created_at TEXT NOT NULL,
  PRIMARY KEY (note_id, capture_id)
);
CREATE UNIQUE INDEX idx_note_capture_sources_position
  ON note_capture_sources(note_id, position);
CREATE INDEX idx_note_capture_sources_capture
  ON note_capture_sources(capture_id);

INSERT INTO note_capture_sources
  (note_id, capture_id, relation_kind, position, created_at)
SELECT id, source_capture_id, 'converted_from', 0, created_at
FROM notes
WHERE source_capture_id IS NOT NULL AND source_capture_id <> '';

CREATE TABLE note_shelf_links (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  shelf_item_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (note_id, shelf_item_id)
);
CREATE INDEX idx_note_shelf_links_shelf ON note_shelf_links(shelf_item_id);

CREATE TABLE capture_shelf_deliveries (
  capture_id TEXT NOT NULL REFERENCES quick_capture_items(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES shelf_groups(id) ON DELETE CASCADE,
  shelf_item_id TEXT REFERENCES shelf_items(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivery_count INTEGER NOT NULL DEFAULT 1 CHECK (delivery_count >= 1),
  PRIMARY KEY (capture_id, group_id)
);
CREATE INDEX idx_capture_shelf_deliveries_group
  ON capture_shelf_deliveries(group_id, updated_at DESC);
"#;

/// v123：收集箱会话快照改用不可复用的入库序号。
///
/// `rowid` 会在「删除当前最大 rowid 行」后被下一次插入复用，用它当专注会话
/// 的高水位，会让新捕获落进旧会话。这里引入独立单调序号：
///
/// - 历史行按 `rowid` 顺序回填 `ingest_seq`；
/// - `capture_ingest_counter` 只增不减，删除记录不会导致序号复用；
/// - AFTER INSERT 触发器在插入语句所在事务内分配下一个序号，
///   覆盖快速捕获、笔记转换夹具、移动端同步等全部写入路径，
///   不依赖调用方自觉传值；
/// - `ingest_seq` 唯一索引保证同一序号不会出现两次。
///
/// 纯追加，不删、不改写用户正文与时间戳。
const MIGRATION_123: &str = r#"
ALTER TABLE quick_capture_items ADD COLUMN ingest_seq INTEGER;
UPDATE quick_capture_items SET ingest_seq = rowid;
CREATE UNIQUE INDEX idx_quick_capture_ingest_seq ON quick_capture_items(ingest_seq);

CREATE TABLE capture_ingest_counter (
  id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
  next_seq INTEGER NOT NULL CHECK (next_seq >= 1)
);
INSERT INTO capture_ingest_counter (id, next_seq)
SELECT 1, COALESCE(MAX(ingest_seq), 0) + 1 FROM quick_capture_items;

CREATE TRIGGER trg_quick_capture_ingest_seq
AFTER INSERT ON quick_capture_items
WHEN NEW.ingest_seq IS NULL
BEGIN
  UPDATE quick_capture_items
     SET ingest_seq = (SELECT next_seq FROM capture_ingest_counter WHERE id = 1)
   WHERE id = NEW.id;
  UPDATE capture_ingest_counter
     SET next_seq = next_seq + 1
   WHERE id = 1;
END;
"#;

/// 迁移列表：按顺序应用，版本号 = PRAGMA user_version。
mod part_01;
mod part_02;
mod part_03;
mod part_04;
mod part_05;
#[path = "../mobile_sync/files/upload_schema_compat.rs"]
mod upload_schema_compat;
pub(crate) use part_01::MIGRATIONS_PART_01;
pub(crate) use part_02::MIGRATIONS_PART_02;
pub(crate) use part_03::MIGRATIONS_PART_03;
pub(crate) use part_04::MIGRATIONS_PART_04;
pub(crate) use part_05::MIGRATIONS_PART_05;

pub(crate) const MIGRATIONS: MigrationTable = MigrationTable;

pub(crate) struct MigrationTable;

impl MigrationTable {
    pub(crate) fn as_slice(&self) -> &'static [(i64, &'static str)] {
        static TABLE: std::sync::LazyLock<Vec<(i64, &'static str)>> =
            std::sync::LazyLock::new(|| {
                let mut table = Vec::new();
                table.extend_from_slice(MIGRATIONS_PART_01);
                table.extend_from_slice(MIGRATIONS_PART_02);
                table.extend_from_slice(MIGRATIONS_PART_03);
                table.extend_from_slice(MIGRATIONS_PART_04);
                table.extend_from_slice(MIGRATIONS_PART_05);
                table.push((129, include_str!("../development_lifecycle/relations_schema.sql")));
                table.push((130, include_str!("../development_lifecycle/delivery_schema.sql")));
                table.push((131, include_str!("../component_library/schema.sql")));
                table.push((132, include_str!("../mobile_sync/files/upload_schema.sql")));
                table.push((133, include_str!("../commands/novel_sources/cli_requests.sql")));
                table.push((134, include_str!("../commands/game_workspace/lifecycle/schema.sql")));
                table.push((135, include_str!("../commands/game_workspace/lifecycle/artifact.sql")));
                table.push((136, include_str!("../agent_access/domains/game/local_cli_replay.sql")));
                table.push((137, include_str!("../commands/novel_exports/schema.sql")));
                table.push((138, include_str!("../commands/novel_candidates/schema.sql")));
                table.push((139, include_str!("../commands/game_workspace/requirements/schema.sql")));
                table.push((140, crate::capability::knowledge::MIGRATION_140));
                table.push((141, crate::commands::novel_beta_read::MIGRATION_SQL));
                table.push((
                    142,
                    include_str!("../commands/novel_exports/scope_migration.sql"),
                ));
                table.push((
                    143,
                    include_str!("../commands/novel_story_planning/brief_adoptions_migration.sql"),
                ));
                table.push((
                    144,
                    include_str!("../commands/novel_workspace/character_adoptions/migration.sql"),
                ));
                table.push((
                    145,
                    include_str!("../commands/novel_chapter_research/migration.sql"),
                ));
                table.push((
                    146,
                    include_str!("../commands/novel_object_research/migration.sql"),
                ));
                table.push((
                    147,
                    include_str!("../commands/novel_writing_activity/migration.sql"),
                ));
                table.push((148, crate::commands::workspace_resources::file_research::SCHEMA));
                table.push((149, include_str!("../commands/game_workspace/release_scope/schema.sql")));
                table.push((150, include_str!("../commands/game_content/schema_execution.sql")));
                table.push((151, include_str!("../commands/game_content/schema_character.sql")));
                table.push((152, include_str!("../commands/novel_continuity/review_bridge/migration.sql")));
                table.push((153, include_str!("../commands/novel_revisions/review_workflow/migration.sql")));
                table.push((154, crate::commands::novel_continuity::CONTINUITY_OBSERVATIONS_SCHEMA));
                table.push((155, crate::commands::novel_story_planning::brief_references::SCHEMA));
                table.push((156, crate::commands::project_workspace::chapter_merge::CHAPTER_MERGE_SCHEMA));
                table.push((157, include_str!("migrations/knowledge_pages.sql")));
                table.push((158, crate::commands::project_workspace::novel_chapter_goal::MIGRATION_SQL));
                table.push((159, crate::commands::novel_manuscript_recovery::MIGRATION_SQL));
                table.push((160, include_str!("migrations/novel_faction_membership.sql")));
                table.push((161, include_str!("../commands/game_content/test_execution/schema_case_history.sql")));
                table.push((162, include_str!("migrations/novel_scene_preconditions.sql")));
                table.push((163, include_str!("migrations/novel_scene_worldview_links.sql")));
table.push((164, crate::project_hub::schema::MIGRATION_164.1));
                table.push((165, crate::project_hub::schema::MIGRATION_165.1));
                table.push((
                    166,
                    include_str!("migrations/collab_issue_item_links.sql"),
                ));
                table.push((
                    167,
                    include_str!("migrations/collab_issue_capability_links.sql"),
                ));
                table.push((
                    168,
                    include_str!("migrations/development_item_reviews.sql"),
                ));
                table.push(crate::commands::novel_sources::MIGRATION_169);
                // v170：小说空间（只读）同步 —— 触发器 + 基线回填（mobile_sync/novel_sync.rs）。
                table.push(crate::mobile_sync::novel_sync::MIGRATION_170);
                // v171：手机小说草稿待接收收件箱（mobile_sync/novel_draft_sync.rs）。
                table.push(crate::mobile_sync::sync::MIGRATION_171);
                // v172：草稿基线/审校关联/处理原因/合并标记 + 手机设定快照表。
                table.push(crate::mobile_sync::sync::MIGRATION_172);
                // v173：阅读接力、手机进度、每日目标与每日写作字数。
                table.push(crate::mobile_sync::sync::MIGRATION_173);
                table.push((174, include_str!("migrations/development_schedule.sql")));
                // v175：手机小说批注待处理收件表 + 提交所有权映射（mobile_sync/novel_intake_sync.rs）。
                table.push(crate::mobile_sync::sync::MIGRATION_175);
                table.push(crate::mobile_sync::sync::MIGRATION_176);
                table.push(crate::commands::novel_material_reviews::MIGRATION_177);
                table.push(crate::commands::novel_annotation_revision_request::MIGRATION_178);
                table.push((179, include_str!("migrations/novel_draft_pre_apply.sql")));
                table.push(crate::commands::novel_annotation_revision_response::MIGRATION_180);
                table.push(crate::commands::novel_annotation_revision_apply::MIGRATION_181);
                table.push(crate::commands::novel_material_proposals::MIGRATION_182);
                table.push(crate::commands::novel_creative_rules::MIGRATION_183);
                table.push((184, include_str!("migrations/novel_research_ui_requests.sql")));
                table.push(crate::mobile_sync::sync::MIGRATION_185);
                table.push((186, include_str!("migrations/novel_pending_operations.sql")));
                table.push((187, include_str!("migrations/novel_pending_retain.sql")));
                // v188：漫剧工作流画布（comic_workflows；仅本地项目元数据，不触发生产或素材变更）。
                table.push((188, include_str!("migrations/comic_workflows.sql")));
                table
            });
        TABLE.as_slice()
    }
}

impl std::ops::Deref for MigrationTable {
    type Target = [(i64, &'static str)];

    fn deref(&self) -> &'static Self::Target {
        self.as_slice()
    }
}

/// 测试专用：迁移列表只读访问（用于构造历史 schema 夹具，生产代码不暴露迁移文本）。
#[cfg(debug_assertions)]
#[doc(hidden)]
pub fn migrations_for_test() -> &'static [(i64, &'static str)] {
    MIGRATIONS.as_slice()
}

/// Reject a database from a newer application rather than opening it for writes.
pub(super) fn ensure_schema_supported(current: i64, migrations: &[(i64, &str)]) -> AppResult<()> {
    if let Some(latest) = migrations.iter().map(|(version, _)| *version).max() {
        if current > latest {
            return Err(AppError::Unavailable(format!(
                "数据库版本 v{current} 高于本程序支持的 v{latest}，请使用更新版本的 Task Dock。"
            )));
        }
    }
    Ok(())
}

/// 按序应用迁移：每一步迁移 SQL 与 user_version 更新在同一个事务内原子提交。
///
/// 修复缺陷：此前 execute_batch 与 pragma_update 是两条独立语句，迁移中途失败
/// （磁盘满/进程被杀）会留下「半套 DDL + 旧 user_version」，下次启动重放迁移
/// 必然撞「table already exists」，数据库永久打不开。原子化后失败整体回滚，
/// user_version 不变，可安全重试。
pub fn apply_migrations(
    conn: &Connection,
    current: i64,
    migrations: &[(i64, &str)],
) -> AppResult<()> {
    if migrations.is_empty() {
        return Ok(());
    }
    ensure_schema_supported(current, migrations)?;
    let mut observed: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    ensure_schema_supported(observed, migrations)?;
    if observed < current {
        return Err(AppError::Conflict("数据库版本在迁移前发生变化，请重新打开数据库。".into()));
    }
    for (version, sql) in migrations {
        if *version <= observed {
            continue;
        }
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let applied = (|| -> AppResult<(i64, bool)> {
            // Read again with the writer lock: another process may already have migrated.
            let actual: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
            ensure_schema_supported(actual, migrations)?;
            if actual < observed {
                return Err(AppError::Conflict("数据库版本在迁移过程中发生变化，请重新打开数据库。".into()));
            }
            if *version <= actual {
                return Ok((actual, false));
            }
            if *version == 132 && *sql == include_str!("../mobile_sync/files/upload_schema.sql") {
                upload_schema_compat::migrate(conn)?;
            } else {
                conn.execute_batch(sql)?;
            }
            conn.pragma_update(None, "user_version", *version)?;
            Ok((*version, true))
        })();
        match applied {
            Ok((actual, changed)) => {
                if let Err(error) = conn.execute_batch("COMMIT") {
                    let _ = conn.execute_batch("ROLLBACK");
                    return Err(error.into());
                }
                observed = actual;
                if changed {
                    tracing::info!("数据库迁移至 v{}", version);
                }
            }
            Err(error) => {
                // A failed migration or incompatible version leaves schema and version intact.
                let _ = conn.execute_batch("ROLLBACK");
                return Err(error);
            }
        }
    }
    let actual: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    ensure_schema_supported(actual, migrations)?;
    if actual < observed {
        return Err(AppError::Conflict("数据库版本在迁移后发生变化，请重新打开数据库。".into()));
    }
    Ok(())
}

#[cfg(test)]
mod version_guard_tests {
    use super::*;

    const FIXTURE: &[(i64, &str)] = &[(1, "CREATE TABLE one(id INTEGER);"), (2, "CREATE TABLE two(id INTEGER);")];

    #[test]
    fn future_schema_is_rejected_before_any_ddl_even_with_stale_caller_version() {
        let conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "user_version", 3_i64).unwrap();
        assert!(matches!(apply_migrations(&conn, 0, FIXTURE), Err(AppError::Unavailable(_))));
        assert_eq!(conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0)).unwrap(), 3);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table'", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    }

    #[test]
    fn stale_caller_does_not_replay_applied_ddl_or_lower_version() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE one(id INTEGER); PRAGMA user_version=1;").unwrap();
        assert!(matches!(apply_migrations(&conn, 2, FIXTURE), Err(AppError::Conflict(_))));
        apply_migrations(&conn, 0, FIXTURE).unwrap();
        assert_eq!(conn.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0)).unwrap(), 2);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table'", [], |row| row.get::<_, i64>(0)).unwrap(), 2);
    }
}
