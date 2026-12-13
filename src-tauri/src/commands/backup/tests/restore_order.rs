//! 已迁移数据库的恢复依赖契约，以及项目内非空关系的端到端备份恢复。

use super::*;

const RELATION_TABLE: &str = "planning_feature_task_links";
const WHEN: &str = "2026-12-04T01:02:03Z";

struct ScratchDir(PathBuf);
impl ScratchDir {
    fn new() -> Self {
        Self(common::temp_dir("v124-restore"))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for ScratchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn backup_restore_orders_respect_migrated_schema() {
    let db = memdb();
    let mut actual = HashMap::new();
    for (index, &table) in EXTENDED_TABLES.iter().enumerate() {
        assert!(actual.insert(table, index).is_none(), "duplicate {table}");
    }
    let mut numeric = HashSet::new();
    let check_parent = |rule: &BackupTableRule, parent: &str| {
        let parent_rule = table_rule(parent).expect("dependency must have a backup rule");
        assert!(
            parent_rule.restore_order < rule.restore_order,
            "metadata restore order: {} must precede {}",
            parent,
            rule.table
        );
        if let Some(parent_idx) = actual.get(parent) {
            let child_idx = actual
                .get(rule.table)
                .expect("base restore cannot reference tables restored during extended restore");
            assert!(
                parent_idx < child_idx,
                "physical restore order: {} must precede {}",
                parent,
                rule.table
            );
        }
    };

    db.with_conn(|conn| {
        assert_eq!(
            conn.query_row("PRAGMA foreign_keys", [], |r| r.get::<_, i64>(0))?,
            1
        );
        for rule in BACKUP_TABLES {
            assert!(
                numeric.insert(rule.restore_order),
                "duplicate restore_order for {}",
                rule.table
            );
            for &parent in rule.depends_on {
                check_parent(rule, parent);
            }
            // Check the migrated schema directly, not just the hand-maintained dependency list.
            let mut stmt =
                conn.prepare("SELECT DISTINCT \"table\" FROM pragma_foreign_key_list(?1)")?;
            for parent in stmt.query_map([rule.table], |row| row.get::<_, String>(0))? {
                let parent = parent?;
                // Self-referential rows have a separate row-order problem, not a table dependency.
                if parent != rule.table {
                    check_parent(rule, &parent);
                }
            }
        }
        Ok::<_, AppError>(())
    })
    .unwrap();
    let relation = table_rule(RELATION_TABLE).unwrap();
    assert_eq!(
        relation.depends_on,
        &["workspace_projects", "planning_features", "tasks"]
    );
}

fn seed_v124(db: &Db) {
    common::seed_minimal(db);
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO workspace_projects(id, name, kind, created_at, updated_at)
             VALUES ('workspace-124', 'v124 Workspace', 'development', ?1, ?1)",
            [WHEN],
        )?;
        conn.execute(
            "INSERT INTO planning_projects(id, name, workspace_project_id, created_at, updated_at)
             VALUES ('plan-124', 'v124 Plan', 'workspace-124', ?1, ?1)",
            [WHEN],
        )?;
        conn.execute(
            "INSERT INTO planning_features(id, project_id, title, created_at, updated_at)
             VALUES ('feature-124', 'plan-124', 'v124 Feature', ?1, ?1)",
            [WHEN],
        )?;
        conn.execute(
            "INSERT INTO workspace_task_links(project_id, task_id, created_at)
             VALUES ('workspace-124', 't1', ?1)",
            [WHEN],
        )?;
        conn.execute(
            "INSERT INTO planning_feature_task_links
               (id, workspace_project_id, feature_id, task_id, relation, created_by, created_at)
             VALUES ('link-124', 'workspace-124', 'feature-124', 't1', 'implements', 'user-124', ?1)",
            [WHEN],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn assert_project_data_and_fk(db: &Db) {
    db.with_conn(|conn| {
        let linked_source: i64 = conn.query_row(
            "SELECT COUNT(*)
             FROM workspace_projects w
             JOIN planning_projects p ON p.workspace_project_id=w.id
             JOIN planning_features f ON f.project_id=p.id
             JOIN workspace_task_links l ON l.project_id=w.id
             JOIN tasks t ON t.id=l.task_id
             WHERE w.id='workspace-124' AND w.name='v124 Workspace'
               AND p.id='plan-124' AND p.name='v124 Plan'
               AND f.id='feature-124' AND f.title='v124 Feature'
               AND t.id='t1' AND l.created_at=?1",
            [WHEN],
            |row| row.get(0),
        )?;
        assert_eq!(linked_source, 1);
        let mut fk = conn.prepare("PRAGMA foreign_key_check")?;
        assert!(
            fk.query([])?.next()?.is_none(),
            "restored FK graph is invalid"
        );
        Ok::<_, AppError>(())
    })
    .unwrap();
}

fn relation_rows(db: &Db) -> Vec<[String; 7]> {
    db.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, workspace_project_id, feature_id, task_id, relation, created_by, created_at
             FROM planning_feature_task_links ORDER BY id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok([
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
            ])
        })?;
        Ok::<_, AppError>(rows.collect::<Result<_, _>>()?)
    })
    .unwrap()
}

#[test]
fn v124_feature_task_links_roundtrip_full_and_quick_backup() {
    let source = memdb();
    seed_v124(&source);
    assert_project_data_and_fk(&source);
    let expected = relation_rows(&source);
    assert_eq!(
        expected,
        vec![[
            "link-124",
            "workspace-124",
            "feature-124",
            "t1",
            "implements",
            "user-124",
            WHEN,
        ]
        .map(str::to_owned)]
    );

    let root = ScratchDir::new();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let path = root.path().join(format!("{}.jsonl", kind.as_str()));
        let written = write_bundle(&source, BackupSources::default(), &path, kind).unwrap();
        assert_eq!(written.counts[RELATION_TABLE].as_u64(), Some(1));
        let target_root = root.path().join(kind.as_str());
        std::fs::create_dir(&target_root).unwrap();
        let target = Db::open(&target_root.join("target.db")).unwrap();
        let outcome = restore_bundle(
            &target_root,
            &target,
            &path,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert_project_data_and_fk(&target);
        assert_eq!(relation_rows(&target), expected, "kind={kind:?}");
    }
}

#[test]
fn project_goal_links_survive_full_and_quick_restore() {
    let source = memdb();
    seed_v124(&source);
    source
        .with_conn(|conn| {
            conn.execute(
                "INSERT INTO project_goals(id, project_id, title, created_at, updated_at)
                 VALUES ('g', 'workspace-124', '目标', ?1, ?1),
                        ('parent', 'workspace-124', '后建父目标', ?1, ?1)",
                [WHEN],
            )?;
            conn.execute(
                "UPDATE project_goals SET parent_id='parent', kind='subgoal' WHERE id='g'",
                [],
            )?;
            // 来源和计划为弱引用，缺失的来源也应原样保留。
            conn.execute(
                "INSERT INTO project_goal_links(project_id, goal_id, target_kind, target_id, created_at)
                 VALUES ('workspace-124', 'g', 'item', 'removed', ?1)",
                [WHEN],
            )?;
            conn.execute(
                "INSERT INTO project_plan_goal_links(project_id, goal_id, plan_id, created_at)
                 VALUES ('workspace-124', 'g', 'plan-124', ?1)",
                [WHEN],
            )?;
            Ok(())
        })
        .unwrap();

    let root = ScratchDir::new();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let dir = root.path().join(kind.as_str());
        std::fs::create_dir(&dir).unwrap();
        let file = root.path().join(format!("{}.jsonl", kind.as_str()));
        let written = write_bundle(&source, BackupSources::default(), &file, kind).unwrap();
        for table in ["project_goal_links", "project_plan_goal_links"] {
            assert_eq!(written.counts[table].as_u64(), Some(1), "{table}");
        }
        let target = Db::open(&dir.join("target.db")).unwrap();
        let options = RestoreOptions {
            allow_partial: kind == BackupKind::Quick,
            ..Default::default()
        };
        let outcome = restore_bundle(&dir, &target, &file, &options).unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        assert_project_data_and_fk(&target);
        let found = target
            .with_conn(|conn| {
                Ok(conn.query_row(
                    "SELECT COUNT(*) FROM project_goal_links a
                     JOIN project_plan_goal_links b USING (project_id, goal_id)
                     JOIN project_goals g ON g.id=a.goal_id AND g.parent_id='parent'
                     WHERE a.project_id='workspace-124' AND a.goal_id='g' AND b.plan_id='plan-124'
                       AND a.target_kind='item' AND a.target_id='removed' AND a.created_at=?1",
                    [WHEN],
                    |row| row.get::<_, i64>(0),
                )?)
            })
            .unwrap();
        assert_eq!(found, 1);
    }
}

#[test]
fn goal_links_must_match_the_project_even_when_both_foreign_keys_exist() {
    let source = memdb();
    seed_v124(&source);
    source
        .with_conn(|conn| {
            conn.execute_batch(
                "INSERT INTO workspace_projects(id, name, kind, created_at, updated_at)
                 VALUES ('other', '另一个项目', 'game', 'now', 'now');
                 INSERT INTO project_goals(id, project_id, title, created_at, updated_at)
                 VALUES ('g', 'workspace-124', '目标', 'now', 'now');
                 INSERT INTO project_goal_links(project_id, goal_id, target_kind, target_id, created_at)
                 VALUES ('other', 'g', 'item', 'removed', 'now');",
            )?;
            Ok(())
        })
        .unwrap();
    let root = ScratchDir::new();
    let file = root.path().join("wrong-project.jsonl");
    write_bundle(&source, BackupSources::default(), &file, BackupKind::Full).unwrap();
    let dir = root.path().join("target");
    std::fs::create_dir(&dir).unwrap();
    let target = Db::open(&dir.join("target.db")).unwrap();
    let result = restore_bundle(&dir, &target, &file, &RestoreOptions::default());
    assert!(result.is_err());
    target
        .with_conn(|conn| {
            let count: i64 =
                conn.query_row("SELECT COUNT(*) FROM project_goals", [], |r| r.get(0))?;
            assert_eq!(count, 0);
            Ok(())
        })
        .unwrap();
}

#[test]
fn v124_feature_task_links_missing_from_legacy_backup_still_restores() {
    let source = memdb();
    seed_v124(&source);
    let root = ScratchDir::new();
    let path = root.path().join("current.jsonl");
    let legacy = root.path().join("pre-v124.jsonl");
    write_bundle(&source, BackupSources::default(), &path, BackupKind::Full).unwrap();
    // Model a writer from before the v124 table existed: absent from the registry,
    // totals, row sections and integrity counts; rewrite helper recomputes SHA-256.
    common::rewrite_lines(&path, &legacy, |lines| {
        let header = lines.first_mut().unwrap();
        let registry = header["registry"].as_array_mut().unwrap();
        let old_len = registry.len();
        registry.retain(|rule| rule["table"].as_str() != Some(RELATION_TABLE));
        assert_eq!(registry.len(), old_len - 1);
        header["totals"]
            .as_object_mut()
            .unwrap()
            .remove(RELATION_TABLE);
        let footer = lines.last_mut().unwrap();
        assert!(footer["counts"]
            .as_object_mut()
            .unwrap()
            .remove(RELATION_TABLE)
            .is_some());
        let old_len = lines.len();
        lines.retain(|record| record["table"].as_str() != Some(RELATION_TABLE));
        assert!(lines.len() < old_len);
    });

    let target_root = root.path().join("legacy");
    std::fs::create_dir(&target_root).unwrap();
    let target = Db::open(&target_root.join("target.db")).unwrap();
    let outcome =
        restore_bundle(&target_root, &target, &legacy, &RestoreOptions::default()).unwrap();
    assert_eq!(outcome.state, RestoreState::Completed);
    assert_project_data_and_fk(&target);
    assert!(relation_rows(&target).is_empty());
}
