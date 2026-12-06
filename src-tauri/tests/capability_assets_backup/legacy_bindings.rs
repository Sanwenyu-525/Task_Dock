//! 旧包没有绑定表时，目标绑定必须同时满足恢复前、恢复后的任务与 Profile 归属。
use super::*;

fn without_binding_table(f: &Fixture, kind: BackupKind) -> PathBuf {
    let bundle = f.write(kind, "legacy-binding-source");
    let mut records = records(&bundle);
    let table = "capability_context_task_bindings";
    records.retain(|row| row["table"] != table);
    records[0]["registry"]
        .as_array_mut()
        .unwrap()
        .retain(|rule| rule["table"] != table);
    records[0]["totals"].as_object_mut().unwrap().remove(table);
    records.last_mut().unwrap()["counts"]
        .as_object_mut()
        .unwrap()
        .remove(table);
    let legacy = f.scratch.0.join("legacy-without-bindings.jsonl");
    write_records(&legacy, records);
    legacy
}

fn seed_changed_ownership(db: &Db, restored: bool) {
    db.with_conn(|conn| {
        conn.execute_batch("INSERT INTO tasks(id,title,created_at,updated_at) VALUES
            ('moved-task','项目将改变的任务','2026','2026'),
            ('profile-moved-task','配置将改变归属','2026','2026'),
            ('deleted-profile-task','配置将被旧包移除','2026','2026'),
            ('global-to-project','全局变项目','2026','2026'),
            ('project-to-global','项目变全局','2026','2026');
            INSERT INTO workspace_task_links(project_id,task_id,created_at)
            VALUES ('device-project','profile-moved-task','2026');")?;
        let project = if restored { "other-project" } else { "device-project" };
        conn.execute("INSERT INTO capability_contexts(id,name,project_id,scope_kind,created_at,updated_at)
            VALUES ('moved-profile','同ID配置',?1,'project','2026','2026')", [project])?;
        conn.execute("INSERT INTO workspace_task_links(project_id,task_id,created_at)
            VALUES (?1,'moved-task','2026')", [project])?;
        if restored {
            conn.execute_batch("INSERT INTO workspace_task_links(project_id,task_id,created_at)
                VALUES ('device-project','global-to-project','2026');
                UPDATE workspace_task_links SET project_id='other-project' WHERE task_id='wrong-project';
                UPDATE tasks SET title='旧包恢复的任务内容' WHERE id='project-task';")?;
        } else {
            conn.execute_batch("INSERT INTO workspace_task_links(project_id,task_id,created_at)
                VALUES ('device-project','project-to-global','2026');
                INSERT INTO tasks(id,title,created_at,updated_at)
                VALUES ('deleted-task','旧包没有此任务','2026','2026');
                INSERT INTO capability_contexts(id,name,scope_kind,created_at,updated_at)
                VALUES ('deleted-profile','旧包没有此配置','global','2026','2026');
                INSERT INTO capability_context_task_bindings(task_id,profile_id,project_id,updated_at) VALUES
                ('moved-task','project-profile','device-project','target-binding-time'),
                ('profile-moved-task','moved-profile','device-project','target-binding-time'),
                ('deleted-profile-task','deleted-profile',NULL,'target-binding-time'),
                ('deleted-task','global-profile',NULL,'target-binding-time'),
                ('global-to-project','global-profile',NULL,'target-binding-time'),
                ('project-to-global','project-profile','device-project','target-binding-time');")?;
        }
        Ok(())
    }).unwrap();
}

fn seed_orphans(db: &Db) {
    db.with_conn(|conn| {
        conn.execute_batch("INSERT INTO tasks(id,title,created_at,updated_at) VALUES
            ('orphan-marked','孤儿归属标记','2026','2026'),
            ('orphan-origin','保留原项目ID','2026','2026'),
            ('orphan-project-kind','无项目的项目配置','2026','2026');
            INSERT INTO capability_contexts(id,name,project_id,scope_kind,orphan_project_id,created_at,updated_at) VALUES
            ('orphan-marked-profile','孤儿上下文',NULL,'orphaned','deleted-project','2026','2026'),
            ('orphan-origin-profile','原项目仍有标记',NULL,'global','deleted-project','2026','2026'),
            ('orphan-project-profile','原项目已缺失',NULL,'project',NULL,'2026','2026');
            INSERT INTO capability_context_task_bindings(task_id,profile_id,project_id,updated_at) VALUES
            ('orphan-marked','orphan-marked-profile',NULL,'orphan-binding-time'),
            ('orphan-origin','orphan-origin-profile',NULL,'orphan-binding-time'),
            ('orphan-project-kind','orphan-project-profile',NULL,'orphan-binding-time');")?;
        Ok(())
    }).unwrap();
}

fn assert_orphans_unbound(db: &Db) {
    for task in ["orphan-marked", "orphan-origin", "orphan-project-kind"] {
        assert!(
            context::task_binding_get_impl(db, task).unwrap().is_none(),
            "{task}"
        );
    }
    let profiles = rows(db, "capability_contexts");
    assert!(profiles
        .iter()
        .any(|p| p["id"] == "orphan-marked-profile" && p["scope_kind"] == "orphaned"));
    assert!(
        profiles
            .iter()
            .any(|p| p["id"] == "orphan-origin-profile"
                && p["orphan_project_id"] == "deleted-project")
    );
}

#[test]
fn legacy_full_and_quick_keep_only_target_bindings_valid_before_and_after_restore() {
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let f = Fixture::new();
        seed_scope(&f.db);
        seed_changed_ownership(&f.db, true);
        seed_orphans(&f.db);
        let legacy = without_binding_table(&f, kind);
        let dir = f.scratch.0.join("legacy-binding-target");
        fs::create_dir(&dir).unwrap();
        let db_path = dir.join("restore.db");
        let db = Db::open(&db_path).unwrap();
        seed_scope(&db);
        seed_changed_ownership(&db, false);
        seed_orphans(&db);
        let expected: Vec<_> = rows(&db, "capability_context_task_bindings")
            .into_iter()
            .filter(|row| row["task_id"] == "project-task" || row["task_id"] == "global-task")
            .collect();
        assert_eq!(expected.len(), 2);
        // 这些绑定在目标恢复前有效，不能仅凭它们曾经有效就原样写回。
        for (task, profile, project) in [
            ("moved-task", "project-profile", Some("device-project")),
            (
                "profile-moved-task",
                "moved-profile",
                Some("device-project"),
            ),
            ("deleted-profile-task", "deleted-profile", None),
            ("deleted-task", "global-profile", None),
            ("global-to-project", "global-profile", None),
            (
                "project-to-global",
                "project-profile",
                Some("device-project"),
            ),
        ] {
            context::task_binding_set_impl(&db, task, profile, project).unwrap();
        }
        let outcome = restore_bundle(
            &dir,
            &db,
            &legacy,
            &RestoreOptions {
                allow_partial: kind == BackupKind::Quick,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(outcome.state, RestoreState::Completed);
        drop(db);
        let db = Db::open(&db_path).unwrap();
        assert_eq!(
            rows(&db, "capability_context_task_bindings"),
            expected,
            "{kind:?}: 保留同ID仍有效的绑定，过滤归属变化与缺失对象"
        );
        assert_bindings(&db);
        assert_orphans_unbound(&db);
        for task in [
            "moved-task",
            "profile-moved-task",
            "deleted-profile-task",
            "deleted-task",
            "global-to-project",
            "project-to-global",
        ] {
            assert!(
                context::task_binding_get_impl(&db, task).unwrap().is_none(),
                "{task}"
            );
        }
        assert!(rows(&db, "tasks")
            .iter()
            .any(|row| row["id"] == "project-task" && row["title"] == "旧包恢复的任务内容"));
        // wrong-project 在目标原本无效，源包改变关联后恰好可用，也不能复活它。
        assert!(rows(&db, "workspace_task_links")
            .iter()
            .any(|row| row["task_id"] == "wrong-project" && row["project_id"] == "other-project"));
    }
}

#[test]
fn orphan_profiles_never_export_or_import_as_global_task_bindings() {
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let f = Fixture::new();
        seed_scope(&f.db);
        seed_orphans(&f.db);
        let bundle = f.write(kind, "orphan-binding-source");
        let mut exported = records(&bundle);
        let section = exported
            .iter_mut()
            .find(|row| row["table"] == "capability_context_task_bindings")
            .unwrap();
        let bindings = section["rows"].as_array_mut().unwrap();
        assert_eq!(
            bindings.len(),
            2,
            "{kind:?}: 孤儿配置不能当作全局配置写入包"
        );
        assert!(bindings
            .iter()
            .all(|row| !row["profile_id"].as_str().unwrap().starts_with("orphan-")));
        // 绕过导出过滤，模拟历史包已有坏行：导入端也必须拒绝，而不只依赖写包端。
        bindings.extend(
            rows(&f.db, "capability_context_task_bindings")
                .into_iter()
                .filter(|row| row["profile_id"].as_str().unwrap().starts_with("orphan-")),
        );
        assert_eq!(bindings.len(), 5);
        exported.last_mut().unwrap()["counts"]["capability_context_task_bindings"] = Value::from(5);
        let old = f.scratch.0.join("orphan-bindings-in-old-package.jsonl");
        write_records(&old, exported);
        let (_, db, _) = f.restore(&old, "orphan-binding-target", kind == BackupKind::Quick);
        assert_bindings(&db);
        assert_orphans_unbound(&db);
    }
}
