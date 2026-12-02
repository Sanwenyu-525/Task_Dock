//! db 测试分片 05/07。

use super::*;

#[test]
fn v48_dev_workbench_migration_creates_tables_indexes_and_checks() {
    let db = Db::open_in_memory().unwrap();
    let version: i64 = db
        .with_read(|conn| {
            conn.query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(
        version,
        MIGRATIONS[MIGRATIONS.len() - 1].0,
        "新库必须迁移到最新版（v48 之后追加了 v49/v50）"
    );

    // 三张表 + 五个索引（1 个唯一 + 2 个 handoff + 1 个 acceptance）
    db.with_read(|conn| {
        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN
                     ('dev_projects','dev_handoff_packs','dev_acceptance_records')",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(tables, 3, "三张新表必须存在");
        let indexes: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_dev_projects_root_path','idx_dev_handoff_packs_task',
                      'idx_dev_handoff_packs_recent','idx_dev_acceptance_records_subject')",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(indexes, 4, "四个新索引必须存在");
        Ok::<_, AppError>(())
    })
    .unwrap();

    let now = chrono::Utc::now().to_rfc3339();
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                 VALUES ('p1', '项目', 'C:/repo', '', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            // root_path 唯一索引必须生效
            let dup = conn.execute(
                "INSERT INTO dev_projects (id, name, root_path, note, created_at, updated_at)
                 VALUES ('p2', '重复', 'C:/repo', '', ?1, ?1)",
                [&now],
            );
            assert!(dup.is_err(), "root_path 唯一约束必须生效");

            conn.execute(
                "INSERT INTO dev_handoff_packs (id, task_id, title, version, content_md, created_at)
                 VALUES ('h1', NULL, '交接', 1, '# 内容', ?1)",
                [&now],
            )
            .map_err(AppError::from)?;

            conn.execute(
                "INSERT INTO dev_acceptance_records (id, subject_kind, subject_id, verdict, summary, created_at)
                 VALUES ('a1', 'task', 't1', 'pass', '通过', ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            // CHECK 约束：非法 verdict / subject_kind 必须被拦截
            let bad_verdict = conn.execute(
                "INSERT INTO dev_acceptance_records (id, subject_kind, subject_id, verdict, summary, created_at)
                 VALUES ('a2', 'task', 't1', 'maybe', '', ?1)",
                [&now],
            );
            assert!(bad_verdict.is_err(), "verdict CHECK 必须生效");
            let bad_kind = conn.execute(
                "INSERT INTO dev_acceptance_records (id, subject_kind, subject_id, verdict, summary, created_at)
                 VALUES ('a3', 'note', 't1', 'pass', '', ?1)",
                [&now],
            );
            assert!(bad_kind.is_err(), "subject_kind CHECK 必须生效");
            Ok::<_, AppError>(())
        })
        .unwrap();
}

/// v49（项目工作空间）：版本号、四张表、索引、CHECK 约束与级联删除。
#[test]
fn v49_workspace_projects_migration_creates_tables_indexes_and_checks() {
    let db = Db::open_in_memory().unwrap();
    let version: i64 = db
        .with_read(|conn| {
            conn.query_row("PRAGMA user_version", [], |r| r.get(0))
                .map_err(AppError::from)
        })
        .unwrap();
    assert_eq!(
        version,
        MIGRATIONS[MIGRATIONS.len() - 1].0,
        "新库必须迁移到最新版（v49 之后继续追加了 v50+）"
    );

    db.with_read(|conn| {
        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN
                     ('workspace_projects','workspace_instances','workspace_items',
                      'workspace_task_links')",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(tables, 4, "四张新表必须存在");
        let indexes: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN
                     ('idx_workspace_projects_status','idx_workspace_projects_dev',
                      'idx_workspace_items_project','idx_workspace_items_parent',
                      'idx_workspace_task_links_task')",
                [],
                |r| r.get(0),
            )
            .map_err(AppError::from)?;
        assert_eq!(indexes, 5, "五个新索引必须存在");
        Ok::<_, AppError>(())
    })
    .unwrap();

    let now = chrono::Utc::now().to_rfc3339();
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO workspace_projects
                 (id, name, kind, status, root_path, dev_project_id, note, created_at, updated_at)
                 VALUES ('w1', '项目', 'development', 'active', 'C:/repo', NULL, '', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            // 非法 kind / status 必须被拦截
            assert!(conn
                .execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, created_at, updated_at)
                     VALUES ('w2', '非法', 'music', 'active', ?1, ?1)",
                    [&now],
                )
                .is_err());
            assert!(conn
                .execute(
                    "INSERT INTO workspace_projects
                     (id, name, kind, status, created_at, updated_at)
                     VALUES ('w3', '非法', 'general', 'paused', ?1, ?1)",
                    [&now],
                )
                .is_err());

            conn.execute(
                "INSERT INTO workspace_instances (project_id, active_module, layout_json, last_opened_at)
                 VALUES ('w1', 'overview', '{}', ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO workspace_items
                 (id, project_id, parent_id, title, stage, status, sort_order, metadata_json, created_at, updated_at)
                 VALUES ('i1', 'w1', NULL, '第一集', 'storyboard', 'todo', 0, '{}', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO workspace_items
                 (id, project_id, parent_id, title, stage, status, sort_order, metadata_json, created_at, updated_at)
                 VALUES ('i2', 'w1', 'i1', '镜头 1', '', 'doing', 0, '{}', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            assert!(conn
                .execute(
                    "INSERT INTO workspace_items
                     (id, project_id, title, status, created_at, updated_at)
                     VALUES ('i3', 'w1', '非法状态', 'unknown', ?1, ?1)",
                    [&now],
                )
                .is_err());

            conn.execute(
                "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t1', '任务', ?1, ?1)",
                [&now],
            )
            .map_err(AppError::from)?;
            conn.execute(
                "INSERT INTO workspace_task_links (project_id, task_id, created_at)
                 VALUES ('w1', 't1', ?1)",
                [&now],
            )
            .map_err(AppError::from)?;

            // 项目删除级联到实例/事项/关联
            conn.execute("DELETE FROM workspace_projects WHERE id = 'w1'", [])
                .map_err(AppError::from)?;
            for table in [
                "workspace_instances",
                "workspace_items",
                "workspace_task_links",
            ] {
                let left: i64 = conn
                    .query_row(&format!("SELECT COUNT(*) FROM {}", table), [], |r| r.get(0))
                    .map_err(AppError::from)?;
                assert_eq!(left, 0, "{} 必须随项目级联删除", table);
            }
            Ok::<_, AppError>(())
        })
        .unwrap();
}
