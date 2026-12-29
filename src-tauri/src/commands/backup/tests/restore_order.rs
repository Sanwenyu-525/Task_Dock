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

#[test]
fn v176_annotation_full_quick_restore_rebases_and_preserves_tombstones_not_receipts() {
    use crate::mobile_sync::sync::{apply_push, pull, pull_with_entities, SyncOp};

    const ALIVE: &str = "00000000-0000-4000-8000-000000000101";
    const DELETED: &str = "00000000-0000-4000-8000-000000000102";
    const LOCAL: &str = "00000000-0000-4000-8000-000000000103";
    const DEVICE: &str = "ANNOTATION_RECEIPT_LOCAL_OWNER_ONLY";
    fn seed(db: &Db) {
        db.with_conn(|c| {
            c.execute("INSERT INTO workspace_projects(id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at) VALUES ('annotation-p','Novel','novel','active','',NULL,'',?1,?1)", [WHEN])?;
            c.execute("INSERT INTO novel_chapters(id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at) VALUES ('annotation-c','annotation-p',NULL,'Chapter','正文不变',4,0,?1,?1)", [WHEN])?;
            Ok(())
        }).unwrap();
    }
    fn revision(db: &Db, id: &str) -> i64 {
        db.with_conn(|c| Ok(c.query_row("SELECT revision FROM novel_annotations WHERE id=?1", [id], |r| r.get(0))?)).unwrap()
    }
    fn save(db: &Db, id: &str, base_rev: i64, note: &str, deleted: bool) {
        let op = SyncOp {
            id: id.into(), op_id: uuid::Uuid::new_v4().to_string(), entity: "novel_annotation".into(), base_rev, deleted,
            patch: serde_json::json!({"projectId":"annotation-p","chapterId":"annotation-c","paragraphIndex":0,
                "excerpt":"正文","note":note,"anchorHash":null,"chapterHash":null,"timestamp":1766830000000i64
            }).as_object().unwrap().clone(),
            base_fields: Default::default(),
        };
        let result = apply_push(db, DEVICE, &[op]).unwrap();
        assert_eq!(result.ack.len(), 1);
        assert!(result.conflicts.is_empty());
    }
    let source = memdb();
    seed(&source);
    save(&source, ALIVE, 0, "保留批注", false);
    save(&source, DELETED, 0, "已删除", false);
    save(&source, DELETED, revision(&source, DELETED), "已删除", true);
    let source_rev = revision(&source, DELETED).max(revision(&source, ALIVE));
    let root = ScratchDir::new();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let bundle = root.path().join(format!("annotation-{}.jsonl", kind.as_str()));
        let written = write_bundle(&source, BackupSources::default(), &bundle, kind).unwrap();
        assert_eq!(written.counts["novel_annotations"].as_u64(), Some(2));
        assert_eq!(written.counts["novel_annotation_receipts"].as_u64(), Some(0));
        assert!(!std::fs::read_to_string(&bundle).unwrap().contains(DEVICE));
        let dir = root.path().join(kind.as_str());
        std::fs::create_dir(&dir).unwrap();
        let target = Db::open(&dir.join("target.db")).unwrap();
        seed(&target);
        save(&target, LOCAL, 0, "本地旧批注", false);
        for n in 0..8 {
            save(&target, LOCAL, revision(&target, LOCAL), &format!("本地{n}"), false);
        }
        let previous_rev = revision(&target, LOCAL);
        let result = restore_bundle(&dir, &target, &bundle, &RestoreOptions {
            allow_partial: kind == BackupKind::Quick, ..Default::default()
        }).unwrap();
        assert_eq!(result.state, RestoreState::Completed);
        let page = pull_with_entities(&target, 0, 500, None, &["novel_annotation".into()]).unwrap();
        for (id, deleted, note) in [(ALIVE,false,"保留批注"),(DELETED,true,"已删除"),(LOCAL,true,"本地7")] {
            let rows: Vec<_> = page.changes.iter().filter(|row| row.entity=="novel_annotation" && row.id==id).collect();
            assert!(!rows.is_empty());
            for row in rows {
                assert_eq!(row.deleted, deleted);
                assert_eq!(row.fields["note"], note);
                assert_eq!(row.fields["projectId"], "annotation-p");
                assert_eq!(row.fields["chapterId"], "annotation-c");
                assert_eq!(row.rev, revision(&target, id));
                assert!(row.rev > previous_rev && row.rev > source_rev);
            }
        }
        assert!(pull(&target,0,500).unwrap().changes.iter().all(|row|row.entity!="novel_annotation"));
        target.with_conn(|c| {
            assert_eq!(c.query_row("SELECT COUNT(*) FROM novel_annotation_receipts", [], |r|r.get::<_,i64>(0))?, 0);
            assert_eq!(c.query_row("SELECT content FROM novel_chapters WHERE id='annotation-c'", [], |r|r.get::<_,String>(0))?, "正文不变");
            assert_eq!(c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r|r.get::<_,i64>(0))?, 0);
            Ok(())
        }).unwrap();
    }
}

#[test]
fn v177_material_review_history_full_quick_and_legacy_restore() {
    const TABLE: &str = "novel_material_evidence_reviews";
    const SOURCE_REVIEW: &str = "00000000-0000-4000-8000-000000000177";
    const LOCAL_REVIEW: &str = "00000000-0000-4000-8000-000000000178";
    fn seed(db: &Db, id: &str) {
        db.with_conn(|c| {
            c.execute("INSERT OR IGNORE INTO workspace_projects(id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
                       VALUES ('review-p','Novel','novel','active','',NULL,'',?1,?1)", [WHEN])?;
            // Weak chapter/snapshot/target references deliberately do not exist.
            c.execute("INSERT INTO novel_material_evidence_reviews(id,project_id,chapter_id,revision_id,revision_no,
                       content_sha256,candidate_id,target_type,target_id,target_name,target_revision,target_updated_at,
                       quote,byte_start,byte_end,evidence_status,decision,reason,created_at,request_sha256)
                       VALUES (?1,'review-p','old-chapter','old-revision',1,?2,?3,'character','old-target','杜衡',0,?4,
                       '杜衡',0,6,'candidate','reviewed','证据审阅并非采纳',?4,?5)",
                       rusqlite::params![id,"a".repeat(64),"b".repeat(64),WHEN,"c".repeat(64)])?;
            Ok(())
        }).unwrap();
    }
    fn assert_history(db: &Db, id: &str) {
        db.with_conn(|c| {
            let rows: i64=c.query_row("SELECT COUNT(*) FROM novel_material_evidence_reviews",[],|row|row.get(0))?;
            assert_eq!(rows,1);
            let (stored, chapter, revision, quote, decision, reason): (String,String,String,String,String,String) = c.query_row(
                "SELECT id,chapter_id,revision_id,quote,decision,reason FROM novel_material_evidence_reviews",
                [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))
            )?;
            assert_eq!((stored.as_str(),chapter.as_str(),revision.as_str(),quote.as_str(),decision.as_str(),reason.as_str()),
                       (id,"old-chapter","old-revision","杜衡","reviewed","证据审阅并非采纳"));
            assert!(c.execute("UPDATE novel_material_evidence_reviews SET reason='覆盖' WHERE id=?1",[id]).is_err());
            assert_eq!(c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0))?,0);
            Ok(())
        }).unwrap();
    }

    let source=memdb();seed(&source,SOURCE_REVIEW);
    let root=ScratchDir::new();
    for kind in [BackupKind::Full,BackupKind::Quick] {
        let path=root.path().join(format!("review-{}.jsonl",kind.as_str()));
        let written=write_bundle(&source,BackupSources::default(),&path,kind).unwrap();
        assert_eq!(written.counts[TABLE].as_u64(),Some(1));
        let dir=root.path().join(kind.as_str());
        std::fs::create_dir(&dir).unwrap();
        let target=Db::open(&dir.join("target.db")).unwrap();
        seed(&target,LOCAL_REVIEW);
        let result=restore_bundle(&dir,&target,&path,&RestoreOptions{allow_partial:kind==BackupKind::Quick,..Default::default()}).unwrap();
        assert_eq!(result.state,RestoreState::Completed);
        assert_history(&target,SOURCE_REVIEW);
    }
    let full=root.path().join("review-full.jsonl");
    let legacy=root.path().join("review-legacy.jsonl");
    common::rewrite_lines(&full,&legacy,|lines| {
        let header=lines.first_mut().unwrap();
        header["registry"].as_array_mut().unwrap().retain(|rule| rule["table"].as_str()!=Some(TABLE));
        header["totals"].as_object_mut().unwrap().remove(TABLE);
        lines.last_mut().unwrap()["counts"].as_object_mut().unwrap().remove(TABLE);
        lines.retain(|record| record["table"].as_str()!=Some(TABLE));
    });
    let dir=root.path().join("legacy");
    std::fs::create_dir(&dir).unwrap();
    let target=Db::open(&dir.join("target.db")).unwrap();
    seed(&target,LOCAL_REVIEW);
    let result=restore_bundle(&dir,&target,&legacy,&RestoreOptions::default()).unwrap();
    assert_eq!(result.state,RestoreState::Completed);
    assert_history(&target,LOCAL_REVIEW);
}

#[test]
fn v178_private_annotation_request_history_restores_as_pointer_only() {
    const TABLE: &str = "novel_annotation_revision_requests";
    const SOURCE: &str = "00000000-0000-4000-8000-000000000179";
    const LOCAL: &str = "00000000-0000-4000-8000-000000000180";
    const REMOVED: &str = "00000000-0000-4000-8000-000000000181";
    fn seed(db: &Db, project: &str, id: &str) {
        db.with_conn(|c| {
            c.execute("INSERT OR IGNORE INTO workspace_projects(id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
                       VALUES (?1,'Novel','novel','active','',NULL,'',?2,?2)", rusqlite::params![project,WHEN])?;
            // Only durable pointer identity. Missing historical handoff/source/agent is deliberately legal.
            c.execute("INSERT INTO novel_annotation_revision_requests(id,request_sha256,project_id,chapter_id,annotation_id,
                       annotation_revision,package_id,chapter_revision,chapter_sha256,target_agent_row_id,target_agent_id,handoff_id,created_at)
                       VALUES (?1,?2,?3,'old-chapter','00000000-0000-4000-8000-000000000182',9,?4,2,?5,
                       'old-agent-row','old-agent',?6,?7)",rusqlite::params![id,"a".repeat(64),project,"b".repeat(64),"c".repeat(64),format!("historical-handoff-{id}"),WHEN])?;
            c.execute("INSERT INTO application_settings(key,value,updated_at) VALUES (?1,?2,?3)
                       ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
                       rusqlite::params![crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,"\"epoch-before\"",WHEN])?;
            Ok(())
        }).unwrap();
    }
    fn assert_history(db: &Db, expected: &str) {
        db.with_conn(|c| {
            let rows:i64=c.query_row("SELECT COUNT(*) FROM novel_annotation_revision_requests",[],|r|r.get(0))?;
            assert_eq!(rows,1,"other project history must not cross a legacy restore");
            let (id,project,agent,handoff,hash):(String,String,String,String,String)=c.query_row(
                "SELECT id,project_id,target_agent_row_id,handoff_id,request_sha256 FROM novel_annotation_revision_requests",[],
                |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)))?;
            assert_eq!((id.as_str(),project.as_str(),agent.as_str()),(expected,"request-p","old-agent-row"));
            assert_eq!(handoff,format!("historical-handoff-{expected}")); assert_eq!(hash,"a".repeat(64));
            assert!(c.execute("UPDATE novel_annotation_revision_requests SET target_agent_id='forged' WHERE id=?1",[expected]).is_err());
            let epoch:String=c.query_row("SELECT value FROM application_settings WHERE key=?1",[crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY],|r|r.get(0))?;
            assert_ne!(epoch,"\"epoch-before\"","restore must rotate evidence authority even for identical source bytes");
            assert_eq!(c.query_row("SELECT COUNT(*) FROM agent_handoffs WHERE id=?1",[handoff],|r|r.get::<_,i64>(0))?,0);
            assert_eq!(c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0))?,0);
            Ok(())
        }).unwrap();
    }
    let source=memdb(); seed(&source,"request-p",SOURCE);
    let root=ScratchDir::new();
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let path=root.path().join(format!("request-{}.jsonl",kind.as_str()));
        let written=write_bundle(&source,BackupSources::default(),&path,kind).unwrap();
        assert_eq!(written.counts[TABLE].as_u64(),Some(1));
        let dir=root.path().join(kind.as_str()); std::fs::create_dir(&dir).unwrap();
        let target=Db::open(&dir.join("target.db")).unwrap(); seed(&target,"request-p",LOCAL); seed(&target,"removed-p",REMOVED);
        let result=restore_bundle(&dir,&target,&path,&RestoreOptions{allow_partial:kind==BackupKind::Quick,..Default::default()}).unwrap();
        assert_eq!(result.state,RestoreState::Completed); assert_history(&target,SOURCE);
    }
    let full=root.path().join("request-full.jsonl"); let legacy=root.path().join("request-legacy.jsonl");
    common::rewrite_lines(&full,&legacy,|lines| {
        let header=lines.first_mut().unwrap();
        header["registry"].as_array_mut().unwrap().retain(|rule|rule["table"].as_str()!=Some(TABLE));
        header["totals"].as_object_mut().unwrap().remove(TABLE);
        lines.last_mut().unwrap()["counts"].as_object_mut().unwrap().remove(TABLE);
        lines.retain(|record|record["table"].as_str()!=Some(TABLE));
    });
    let dir=root.path().join("legacy"); std::fs::create_dir(&dir).unwrap();
    let target=Db::open(&dir.join("target.db")).unwrap(); seed(&target,"request-p",LOCAL); seed(&target,"removed-p",REMOVED);
    let result=restore_bundle(&dir,&target,&legacy,&RestoreOptions::default()).unwrap();
    assert_eq!(result.state,RestoreState::Completed); assert_history(&target,LOCAL);
}


#[test]
fn v181_author_apply_receipt_full_quick_legacy_and_failed_import_preserve_exact_source(){
    use crate::commands::{novel_annotation_revision_apply::{tests::applied_backup_fixture,snapshot_protected,ApplyReceipt},novel_revisions::content_hash};
    const TABLE:&str="novel_annotation_revision_applies";
    let (source,receipt)=applied_backup_fixture(memdb());
    let assert_receipt=|db:&Db,receipt:&ApplyReceipt|{
        db.with_read(|c|{
            let (op,package,chapter,old,new,epoch):(String,String,String,String,String,String)=c.query_row(
                "SELECT operation_id,package_id,chapter_id,chapter_sha256_before,chapter_sha256_after,epoch_sha256 FROM novel_annotation_revision_applies",[],
                |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)))?;
            assert_eq!((op,package,chapter),(receipt.operation_id.clone(),receipt.package_id.clone(),receipt.chapter_id.clone()));
            let (snapshot,hash):(String,String)=c.query_row("SELECT content,content_sha256 FROM novel_manuscript_revisions WHERE id=?1",[&receipt.pre_snapshot_id],|r|Ok((r.get(0)?,r.get(1)?)))?;
            assert_eq!(old,receipt.chapter_sha256_before);assert_eq!(hash,old);assert_eq!(content_hash(&snapshot),old);
            assert_eq!(new,receipt.chapter_sha256_after);
            let body:String=c.query_row("SELECT content FROM novel_chapters WHERE id=?1",[&receipt.chapter_id],|r|r.get(0))?;assert_eq!(content_hash(&body),new);
            assert!(snapshot_protected(c,&receipt.project_id,&receipt.pre_snapshot_id)?);
            let current_epoch:String=c.query_row("SELECT value FROM application_settings WHERE key=?1",[crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY],|r|r.get(0))?;
            assert_ne!(content_hash(&current_epoch),epoch,"restore must invalidate old receipt authority");
            assert_eq!(c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0))?,0);
            Ok(())
        }).unwrap();
    };
    let root=ScratchDir::new();
    for kind in [BackupKind::Full,BackupKind::Quick]{
        let bundle=root.path().join(format!("apply-{}.jsonl",kind.as_str()));
        let written=write_bundle(&source,BackupSources::default(),&bundle,kind).unwrap();assert_eq!(written.counts[TABLE].as_u64(),Some(1));
        let stage=root.path().join(format!("rows-{}",kind.as_str()));let read=read_bundle(&bundle,&stage).unwrap();
        let rows=common::spilled_rows(&read,TABLE);assert_eq!(rows.len(),1);
        assert_eq!(rows[0]["operation_id"],receipt.operation_id);assert_eq!(rows[0]["pre_snapshot_id"],receipt.pre_snapshot_id);
        for private in ["before","after","reason","proposal_json","content","note","token"]{assert!(rows[0].get(private).is_none(),"private field {private}");}
        let dir=root.path().join(kind.as_str());std::fs::create_dir(&dir).unwrap();let target=Db::open(&dir.join("target.db")).unwrap();
        let restored=restore_bundle(&dir,&target,&bundle,&RestoreOptions{allow_partial:kind==BackupKind::Quick,..Default::default()}).unwrap();
        assert_eq!(restored.state,RestoreState::Completed);assert_receipt(&target,&receipt);
    }
    let full=root.path().join("apply-full.jsonl");let legacy=root.path().join("apply-legacy.jsonl");
    common::rewrite_lines(&full,&legacy,|lines|{
        let header=lines.first_mut().unwrap();header["registry"].as_array_mut().unwrap().retain(|rule|rule["table"].as_str()!=Some(TABLE));
        header["totals"].as_object_mut().unwrap().remove(TABLE);lines.last_mut().unwrap()["counts"].as_object_mut().unwrap().remove(TABLE);
        lines.retain(|record|record["table"].as_str()!=Some(TABLE));
    });
    let dir=root.path().join("legacy");std::fs::create_dir(&dir).unwrap();let target=Db::open(&dir.join("target.db")).unwrap();
    assert_eq!(restore_bundle(&dir,&target,&full,&RestoreOptions::default()).unwrap().state,RestoreState::Completed);
    assert_eq!(restore_bundle(&dir,&target,&legacy,&RestoreOptions::default()).unwrap().state,RestoreState::Completed);assert_receipt(&target,&receipt);
    // Fail at actual insert after replacement starts: transaction must keep original receipt and epoch.
    let (old_epoch,old_op):(String,String)=target.with_read(|c|Ok((
        c.query_row("SELECT value FROM application_settings WHERE key=?1",[crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY],|r|r.get(0))?,
        c.query_row("SELECT operation_id FROM novel_annotation_revision_applies",[],|r|r.get(0))?))).unwrap();
    target.with_conn(|c|{c.execute_batch("CREATE TRIGGER synthetic_apply_import_failure BEFORE INSERT ON novel_annotation_revision_applies BEGIN SELECT RAISE(ABORT,'synthetic_apply_import_failure'); END;")?;Ok(())}).unwrap();
    let read=read_bundle(&full,&root.path().join("failed-import-rows")).unwrap();
    assert!(common::import_read(&target,&read).is_err());assert_receipt(&target,&receipt);
    target.with_conn(|c|{
        assert_eq!(c.query_row("SELECT value FROM application_settings WHERE key=?1",[crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY],|r|r.get::<_,String>(0))?,old_epoch);
        assert_eq!(c.query_row("SELECT operation_id FROM novel_annotation_revision_applies",[],|r|r.get::<_,String>(0))?,old_op);
        c.execute_batch("DROP TRIGGER synthetic_apply_import_failure;")?;Ok(())
    }).unwrap();
    // Explicit empty section is authoritative (ordinary snapshot still retained).
    source.with_conn(|c|{c.execute("DELETE FROM novel_annotation_revision_applies",[])?;Ok(())}).unwrap();
    let empty=root.path().join("apply-explicit-empty.jsonl");write_bundle(&source,BackupSources::default(),&empty,BackupKind::Full).unwrap();
    assert_eq!(restore_bundle(&dir,&target,&empty,&RestoreOptions::default()).unwrap().state,RestoreState::Completed);
    assert_eq!(target.with_read(|c|Ok(c.query_row("SELECT COUNT(*) FROM novel_annotation_revision_applies",[],|r|r.get::<_,i64>(0))?)).unwrap(),0);
    // Missing snapshot in old bundle cannot resurrect its historical association.
    source.with_conn(|c|{c.execute("DELETE FROM novel_manuscript_revisions WHERE id=?1",[&receipt.pre_snapshot_id])?;Ok(())}).unwrap();
    let no_snapshot_full=root.path().join("apply-no-snapshot-full.jsonl");write_bundle(&source,BackupSources::default(),&no_snapshot_full,BackupKind::Full).unwrap();
    let no_snapshot_legacy=root.path().join("apply-no-snapshot-legacy.jsonl");
    common::rewrite_lines(&no_snapshot_full,&no_snapshot_legacy,|lines|{
        let header=lines.first_mut().unwrap();header["registry"].as_array_mut().unwrap().retain(|rule|rule["table"].as_str()!=Some(TABLE));
        header["totals"].as_object_mut().unwrap().remove(TABLE);lines.last_mut().unwrap()["counts"].as_object_mut().unwrap().remove(TABLE);
        lines.retain(|record|record["table"].as_str()!=Some(TABLE));
    });
    assert_eq!(restore_bundle(&dir,&target,&full,&RestoreOptions::default()).unwrap().state,RestoreState::Completed);
    assert_eq!(restore_bundle(&dir,&target,&no_snapshot_legacy,&RestoreOptions::default()).unwrap().state,RestoreState::Completed);
    assert_eq!(target.with_read(|c|Ok(c.query_row("SELECT COUNT(*) FROM novel_annotation_revision_applies",[],|r|r.get::<_,i64>(0))?)).unwrap(),0);
}

#[test]
fn v182_material_proposal_history_full_quick_legacy_and_explicit_empty(){
    use crate::commands::novel_material_proposals as material;
    const IMPORT:&str="novel_material_proposal_imports";
    const REVIEW:&str="novel_material_proposal_reviews";
    const SOURCE:&str="18200000-0000-4000-8000-000000000001";
    const LOCAL:&str="18200000-0000-4000-8000-000000000002";
    const SOURCE_REVIEW:&str="18200000-0000-4000-8000-000000000003";
    const LOCAL_REVIEW:&str="18200000-0000-4000-8000-000000000004";
    fn seed(db:&Db,op:&str,review:&str,body:&str){
        db.with_transaction(|c|{
            c.execute("INSERT INTO workspace_projects(id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at) VALUES ('material-p','Novel','novel','active','',NULL,'',?1,?1)",[WHEN])?;
            c.execute("INSERT INTO novel_chapters(id,project_id,title,content,word_count,sort_order,created_at,updated_at) VALUES ('material-c','material-p','Chapter',?1,1,0,?2,?2)",rusqlite::params![body,WHEN])?;
            c.execute("INSERT INTO novel_manuscript_revisions(id,project_id,chapter_id,revision_no,content,word_count,char_count,content_sha256,source,created_at) VALUES ('material-r','material-p','material-c',1,?1,1,1,?2,'milestone',?3)",rusqlite::params![body,crate::commands::novel_revisions::content_hash(body),WHEN])?;
            let p=material::analysis_package_in_conn(c,"material-p","material-c","material-r")?;
            let raw=serde_json::json!({"schemaVersion":1,"packageId":p.package_id,"source":p.source,"proposals":[{"kind":"event","target":{"mode":"unbound"},"title":"example","explanation":"author review only","byteStart":0,"byteEnd":body.len(),"quote":body}]}).to_string();
            let saved=material::material_proposal_import_in_conn(c,"material-p","material-c","material-r",op,&raw)?;
            material::material_proposal_review_in_conn(c,"material-p","material-c",op,&saved.candidates[0].id,review,material::MaterialProposalDecision::AcceptedProposal,"")?;
            Ok(())
        }).unwrap();
    }
    fn check(db:&Db,expected:Option<(&str,&str)>){
        db.with_read(|c|{
            let result=material::material_proposal_history_in_conn(c,"material-p","material-c",None)?;
            if let Some((import,review))=expected{assert_eq!(result.items.len(),1);assert_eq!(result.items[0].imported.id,import);assert_eq!(result.items[0].reviews[0].id,review);assert!(result.items[0].imported.stale);}
            else{assert!(result.items.is_empty());}
            assert_eq!(c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0))?,0);Ok(())
        }).unwrap();
    }
    fn strip(path:&Path,out:&Path){common::rewrite_lines(path,out,|lines|{
        let header=lines.first_mut().unwrap();
        header["registry"].as_array_mut().unwrap().retain(|r|!matches!(r["table"].as_str(),Some(IMPORT|REVIEW)));
        for table in [IMPORT,REVIEW]{header["totals"].as_object_mut().unwrap().remove(table);}
        for table in [IMPORT,REVIEW]{lines.last_mut().unwrap()["counts"].as_object_mut().unwrap().remove(table);}
        lines.retain(|record|!matches!(record["table"].as_str(),Some(IMPORT|REVIEW)));
    });}
    let source=memdb();seed(&source,SOURCE,SOURCE_REVIEW,"甲");let root=ScratchDir::new();
    for kind in [BackupKind::Full,BackupKind::Quick]{
        let path=root.path().join(format!("material-{}.jsonl",kind.as_str()));
        let result=write_bundle(&source,BackupSources::default(),&path,kind).unwrap();assert_eq!(result.counts[IMPORT].as_u64(),Some(1));assert_eq!(result.counts[REVIEW].as_u64(),Some(1));
        let dir=root.path().join(format!("restore-{}",kind.as_str()));std::fs::create_dir(&dir).unwrap();let target=Db::open(&dir.join("target.db")).unwrap();seed(&target,LOCAL,LOCAL_REVIEW,"甲");
        let result=restore_bundle(&dir,&target,&path,&RestoreOptions{allow_partial:kind==BackupKind::Quick,..Default::default()}).unwrap();assert_eq!(result.state,RestoreState::Completed);check(&target,Some((SOURCE,SOURCE_REVIEW)));
    }
    let full=root.path().join("material-full.jsonl");let legacy=root.path().join("legacy.jsonl");strip(&full,&legacy);
    let dir=root.path().join("legacy-restore");std::fs::create_dir(&dir).unwrap();let target=Db::open(&dir.join("target.db")).unwrap();seed(&target,LOCAL,LOCAL_REVIEW,"甲");
    assert_eq!(restore_bundle(&dir,&target,&legacy,&RestoreOptions::default()).unwrap().state,RestoreState::Completed);check(&target,Some((LOCAL,LOCAL_REVIEW)));
    let mismatch=memdb();seed(&mismatch,SOURCE,SOURCE_REVIEW,"乙");let path=root.path().join("mismatch.jsonl");write_bundle(&mismatch,BackupSources::default(),&path,BackupKind::Full).unwrap();let old=root.path().join("mismatch-legacy.jsonl");strip(&path,&old);
    assert_eq!(restore_bundle(&dir,&target,&old,&RestoreOptions::default()).unwrap().state,RestoreState::Completed);check(&target,None);
    source.with_conn(|c|{c.execute("DELETE FROM novel_material_proposal_imports",[])?;Ok(())}).unwrap();let empty=root.path().join("empty.jsonl");write_bundle(&source,BackupSources::default(),&empty,BackupKind::Full).unwrap();
    assert_eq!(restore_bundle(&dir,&target,&full,&RestoreOptions::default()).unwrap().state,RestoreState::Completed);check(&target,Some((SOURCE,SOURCE_REVIEW)));
    assert_eq!(restore_bundle(&dir,&target,&empty,&RestoreOptions::default()).unwrap().state,RestoreState::Completed);check(&target,None);
}

#[test]
fn v185_annotation_kind_full_and_quick_restore_exact_typed_and_legacy_snapshots(){
    use crate::mobile_sync::sync::{apply_push,annotation_kind_version,pull_with_entities,SyncOp};
    const EXCERPT:&str="00000000-0000-4000-8000-000000000185";
    const LEGACY:&str="00000000-0000-4000-8000-000000000186";
    const DEAD:&str="00000000-0000-4000-8000-000000000187";
    const DEVICE:&str="typed-receipts-are-local-only";
    fn seed(db:&Db){
        db.with_conn(|c|{
            c.execute("INSERT INTO workspace_projects(id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
                VALUES ('typed-p','Novel','novel','active','',NULL,'',?1,?1)",[WHEN])?;
            c.execute("INSERT INTO novel_chapters(id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at)
                VALUES ('typed-c','typed-p',NULL,'Chapter','正文原样',4,0,?1,?1)",[WHEN])?;
            Ok(())
        }).unwrap();
    }
    fn stored(db:&Db,id:&str)->(String,bool,i64){
        db.with_read(|conn|Ok(conn.query_row("SELECT fields_json,deleted,revision FROM novel_annotations WHERE id=?1",
            [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?)).unwrap()
    }
    fn save(db:&Db,id:&str,rev:i64,kind:Option<&str>,note:&str,deleted:bool){
        let mut fields=serde_json::json!({"projectId":"typed-p","chapterId":"typed-c","paragraphIndex":0,"excerpt":"正文",
            "note":note,"anchorHash":null,"chapterHash":null,"timestamp":1766830000000i64});
        if let Some(kind)=kind{fields["kind"]=serde_json::json!(kind);}
        let op=SyncOp{id:id.into(),op_id:uuid::Uuid::new_v4().to_string(),entity:"novel_annotation".into(),base_rev:rev,deleted,
            patch:fields.as_object().unwrap().clone(),base_fields:Default::default()};
        let result=apply_push(db,DEVICE,&[op]).unwrap();
        assert_eq!(result.ack.len(),1);
        assert!(result.conflicts.is_empty());
    }

    let source=memdb();seed(&source);
    save(&source,EXCERPT,0,Some("excerpt"),"原摘录感想",false);
    save(&source,LEGACY,0,None,"原旧记录无法推断类型",false);
    save(&source,DEAD,0,Some("annotation"),"已删除的原批注",false);
    save(&source,DEAD,stored(&source,DEAD).2,Some("annotation"),"已删除的原批注",true);
    let before=[(EXCERPT,stored(&source,EXCERPT)),(LEGACY,stored(&source,LEGACY)),(DEAD,stored(&source,DEAD))];
    let root=ScratchDir::new();
    for kind in [BackupKind::Full,BackupKind::Quick]{
        let bundle=root.path().join(format!("typed-{}.jsonl",kind.as_str()));
        let written=write_bundle(&source,BackupSources::default(),&bundle,kind).unwrap();
        assert_eq!(written.counts["novel_annotations"].as_u64(),Some(3));
        assert_eq!(written.counts["novel_annotation_receipts"].as_u64(),Some(0));
        assert!(!std::fs::read_to_string(&bundle).unwrap().contains(DEVICE));
        let dir=root.path().join(format!("typed-{}",kind.as_str()));
        std::fs::create_dir(&dir).unwrap();
        let target=Db::open(&dir.join("target.db")).unwrap();seed(&target);
        save(&target,EXCERPT,0,Some("annotation"),"目标已有不同明确类型",false);
        save(&target,LEGACY,0,Some("excerpt"),"目标后来明确类型",false);
        let target_before=stored(&target,EXCERPT).2.max(stored(&target,LEGACY).2);
        let outcome=restore_bundle(&dir,&target,&bundle,&RestoreOptions{
            allow_partial:kind==BackupKind::Quick,..Default::default()
        }).unwrap();
        assert_eq!(outcome.state,RestoreState::Completed);
        assert_eq!(target.with_read(annotation_kind_version).unwrap(),Some(2));
        let page=pull_with_entities(&target,0,500,None,&["novel_annotation".into()]).unwrap();
        assert_eq!(page.annotation_kind_version,Some(2));
        for (id,original) in &before{
            let actual=stored(&target,id);
            assert_eq!((&actual.0,actual.1),(&original.0,original.1));
            assert!(actual.2>target_before&&actual.2>original.2);
            let raw:serde_json::Value=serde_json::from_str(&original.0).unwrap();
            let rows:Vec<_>=page.changes.iter().filter(|row|row.id==*id&&row.entity=="novel_annotation").collect();
            assert!(!rows.is_empty());
            assert!(rows.iter().all(|row|row.fields==raw&&row.deleted==original.1&&row.rev==actual.2));
        }
        target.with_conn(|c|{
            assert_eq!(c.query_row("SELECT COUNT(*) FROM novel_annotation_receipts",[],|r|r.get::<_,i64>(0))?,0);
            assert_eq!(c.query_row("SELECT content FROM novel_chapters WHERE id='typed-c'",[],|r|r.get::<_,String>(0))?,"正文原样");
            assert_eq!(c.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check",[],|r|r.get::<_,i64>(0))?,0);
            Ok(())
        }).unwrap();
        assert!(target.with_transaction(|c|{
            c.execute("UPDATE novel_annotations SET fields_json=?1 WHERE id=?2",params![before[1].1.0,EXCERPT])?;Ok(())
        }).is_err(),"restoring legacy cannot leave the guard disabled");
        save(&target,EXCERPT,stored(&target,EXCERPT).2,Some("excerpt"),"原摘录感想",true);
        let tomb=stored(&target,EXCERPT);assert!(tomb.1);
        assert_eq!(serde_json::from_str::<serde_json::Value>(&tomb.0).unwrap()["kind"],"excerpt");
    }
}
