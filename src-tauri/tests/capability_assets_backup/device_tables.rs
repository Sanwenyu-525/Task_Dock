//! 跨设备只迁移业务身份；本机目录、扫描索引及一次性批准不可随包继承。
use super::*;
use rusqlite::types::ValueRef;
use task_dock_lib::capability::context;
use task_dock_lib::commands::restore::RestoreFaults;
use task_dock_lib::component_library;

#[path = "legacy_bindings.rs"]
mod legacy_bindings;

const COMPONENT_TABLES: [&str; 6] = [
    "component_sources",
    "component_entries",
    "component_usage_edges",
    "component_dependency_edges",
    "component_tokens",
    "component_scan_runs",
];
const LOCAL_TABLES: [&str; 9] = [
    "component_usage_edges",
    "component_dependency_edges",
    "component_tokens",
    "component_scan_runs",
    "capability_skill_files",
    "capability_skill_custom_roots",
    "capability_skill_scan_runs",
    "external_mcp_confirmations",
    "capture_ingest_counter",
];

fn rows(db: &Db, table: &str) -> Vec<Value> {
    db.with_read(|conn| {
        let mut query = conn.prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))?;
        let names: Vec<String> = query.column_names().iter().map(|s| s.to_string()).collect();
        let values = query.query_map([], |row| {
            let mut object = serde_json::Map::new();
            for (i, name) in names.iter().enumerate() {
                let value = match row.get_ref(i)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(n) => Value::from(n),
                    ValueRef::Real(n) => Value::from(n),
                    ValueRef::Text(text) => Value::from(std::str::from_utf8(text).unwrap()),
                    ValueRef::Blob(_) => panic!("device fixture contains no blobs"),
                };
                object.insert(name.clone(), value);
            }
            Ok(Value::Object(object))
        })?;
        values
            .collect::<Result<Vec<_>, _>>()
            .map_err(AppError::from)
    })
    .unwrap()
}

fn seed_scope(db: &Db) {
    db.with_conn(|conn| {
        conn.execute_batch("INSERT INTO workspace_projects(id,name,kind,created_at,updated_at)
            VALUES ('device-project','迁移项目','development','2026','2026'),
                   ('other-project','其他项目','development','2026','2026');
            INSERT INTO tasks(id,title,created_at,updated_at) VALUES
            ('project-task','项目任务','2026','2026'), ('global-task','全局任务','2026','2026'),
            ('wrong-project','错项目','2026','2026'), ('wrong-profile','错配置','2026','2026'),
            ('global-on-project','项目任务伪装全局','2026','2026');
            INSERT INTO workspace_task_links(project_id,task_id,created_at) VALUES
            ('device-project','project-task','2026'), ('device-project','wrong-project','2026'),
            ('device-project','wrong-profile','2026'), ('device-project','global-on-project','2026');
            INSERT INTO capability_contexts(id,name,project_id,scope_kind,created_at,updated_at) VALUES
            ('project-profile','项目上下文','device-project','project','2026','2026'),
            ('other-profile','其他上下文','other-project','project','2026','2026'),
            ('global-profile','全局上下文',NULL,'global','2026','2026');
            INSERT INTO capability_context_task_bindings(task_id,profile_id,project_id,updated_at) VALUES
            ('project-task','project-profile','device-project','2026'),
            ('global-task','global-profile',NULL,'2026'),
            ('wrong-project','other-profile','other-project','2026'),
            ('wrong-profile','other-profile','device-project','2026'),
            ('global-on-project','global-profile',NULL,'2026'),
            ('missing-task','global-profile',NULL,'2026');")?;
        Ok(())
    }).unwrap();
}

fn seed_components(db: &Db, root: &Path) {
    fs::create_dir_all(root).unwrap();
    fs::write(root.join("keep.txt"), b"component-source-must-stay-local").unwrap();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO component_sources(id,name,source_kind,scope,project_id,root_path,
            framework,scan_status,last_scan_id,last_scan_at,last_error,created_at,updated_at) VALUES
            ('device-source','保留源名称','local_project','project','device-project',?1,
             'react','succeeded','device-scan','2026','旧诊断','2026','2026')",
            [root.to_string_lossy().as_ref()])?;
        conn.execute_batch("INSERT INTO component_entries(id,source_id,stable_key,name,export_name,
            relative_file_path,category,category_origin,description,parse_status,preview_mode,
            updated_at) VALUES
            ('device-component','device-source','button','离线按钮','Button','src/Button.tsx',
             '用户分类','user','用户写下的用途说明','complete','storybook','2026');
            INSERT INTO component_usage_edges(id,source_id,component_id,consumer_path,usage_kind)
            VALUES ('device-usage','device-source','device-component','src/App.tsx','jsx');
            INSERT INTO component_dependency_edges(id,source_id,from_component_id,target_module,relation,confidence)
            VALUES ('device-dependency','device-source','device-component','react','imports','high');
            INSERT INTO component_tokens(id,source_id,token_name,category,raw_value,relative_file_path,updated_at)
            VALUES ('device-token','device-source','--brand','color','#123456','src/theme.css','2026');
            INSERT INTO component_scan_runs(id,source_id,status,started_at,finished_at)
            VALUES ('device-scan','device-source','succeeded','2026','2026');")?;
        Ok(())
    }).unwrap();
    // v117 基线没有这些列；并行分支有 v131 时同时检验其本机诊断也会失效。
    for (table, column, value) in [
        ("component_sources", "published_scan_id", "device-scan"),
        ("component_sources", "published_scan_at", "2026"),
        ("component_sources", "published_status", "complete"),
        (
            "component_entries",
            "asset_metadata_json",
            "{\"diagnostic\":\"old-root\"}",
        ),
        ("component_scan_runs", "report_json", "{\"filesSeen\":1}"),
    ] {
        let present = db
            .with_read(|conn| {
                conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
                    [table, column],
                    |row| row.get::<_, bool>(0),
                )
                .map_err(AppError::from)
            })
            .unwrap();
        if present {
            db.with_conn(|conn| {
                conn.execute(&format!("UPDATE {table} SET {column}=?1"), [value])?;
                Ok(())
            })
            .unwrap();
        }
    }
}

fn seed_local_state(db: &Db) {
    db.with_conn(|conn| {
        conn.execute_batch("INSERT INTO capability_skill_scan_runs(id,started_at,status,roots_json)
            VALUES ('device-skill-scan','2026','complete','[\"old-device-only\"]');
            INSERT INTO external_mcp_servers(id,name,command,created_at,updated_at)
            VALUES ('device-server','迁移测试服务','never-executed','2026','2026');
            INSERT INTO external_mcp_confirmations(id,subject_kind,server_id,tool_name,fingerprint,
            risk_level,expires_at,created_at) VALUES
            ('device-approval','direct_call','device-server','write','fixture-only','high','2099','2026');")?;
        Ok(())
    }).unwrap();
}

fn seed_source(f: &Fixture) -> PathBuf {
    seed_scope(&f.db);
    let root = f.scratch.0.join("component-source");
    seed_components(&f.db, &root);
    seed_local_state(&f.db);
    f.db.with_conn(|conn| {
        conn.execute("INSERT INTO quick_capture_items(id,client_id,kind,content,created_at,updated_at,ingest_seq)
            VALUES ('restored-capture','restored-client','text','恢复后仍可继续收集','2026','2026',5000)", [])?;
        conn.execute("UPDATE capture_ingest_counter SET next_seq=20000 WHERE id=1", [])?;
        Ok(())
    }).unwrap();
    root
}

fn assert_bindings(db: &Db) {
    let project = context::task_binding_get_impl(db, "project-task")
        .unwrap()
        .unwrap();
    assert_eq!(project.profile_id, "project-profile");
    assert_eq!(project.project_id.as_deref(), Some("device-project"));
    let global = context::task_binding_get_impl(db, "global-task")
        .unwrap()
        .unwrap();
    assert_eq!(global.profile_id, "global-profile");
    assert!(global.project_id.is_none());
    for task in [
        "wrong-project",
        "wrong-profile",
        "global-on-project",
        "missing-task",
    ] {
        assert!(
            context::task_binding_get_impl(db, task).unwrap().is_none(),
            "{task}"
        );
    }
    assert_eq!(rows(db, "capability_context_task_bindings").len(), 2);
}

#[test]
fn full_and_quick_restore_all_twelve_tables_with_device_authorization_boundaries() {
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let f = Fixture::new();
        let old_component_dir = seed_source(&f);
        let bundle = f.write(kind, "device-boundary");
        let exported = records(&bundle);
        let source_section = exported
            .iter()
            .find(|r| r["record"] == "section" && r["table"] == "component_sources")
            .unwrap();
        assert!(source_section["rows"][0]["root_path"].is_null());
        for table in LOCAL_TABLES {
            let section = exported
                .iter()
                .find(|r| r["record"] == "section" && r["table"] == table)
                .unwrap();
            assert_eq!(section["rows"], serde_json::json!([]), "{kind:?}: {table}");
        }
        for (name, old_high_water) in [("new-device", 1), ("existing-device", 9000)] {
            let dir = f.scratch.0.join(name);
            fs::create_dir(&dir).unwrap();
            let db_path = dir.join("restore.db");
            let db = Db::open(&db_path).unwrap();
            let selected = dir.join("user-selected-skills");
            if old_high_water > 1 {
                fs::create_dir(&selected).unwrap();
                skill_files::add_custom_root(&db, &selected.to_string_lossy()).unwrap();
                seed_local_state(&db);
            }
            let roots_before = rows(&db, "capability_skill_custom_roots");
            db.with_conn(|c| {
                c.execute(
                    "UPDATE capture_ingest_counter SET next_seq=?1 WHERE id=1",
                    [old_high_water],
                )?;
                Ok(())
            })
            .unwrap();
            let outcome = restore_bundle(
                &dir,
                &db,
                &bundle,
                &RestoreOptions {
                    allow_partial: kind == BackupKind::Quick,
                    ..Default::default()
                },
            )
            .unwrap();
            assert_eq!(outcome.state, RestoreState::Completed);
            drop(db);
            let db = Db::open(&db_path).unwrap();
            assert_bindings(&db);
            let sources =
                component_library::list_sources_impl(&db, Some("device-project")).unwrap();
            let source = sources.iter().find(|s| s.id == "device-source").unwrap();
            assert_eq!(source.name, "保留源名称");
            assert_eq!(source.project_id.as_deref(), Some("device-project"));
            assert!(source.root_path.is_none(), "原设备目录不应成为目标设备授权");
            assert_eq!(source.scan_status, "idle");
            assert!(source.last_scan_at.is_none() && source.last_error.is_none());
            let source_row = rows(&db, "component_sources").remove(0);
            for column in [
                "last_scan_id",
                "published_scan_id",
                "published_scan_at",
                "published_status",
            ] {
                if let Some(value) = source_row.get(column) {
                    assert!(value.is_null(), "{column}");
                }
            }
            let components =
                component_library::list_components_impl(&db, &source.id, Some("device-project"))
                    .unwrap();
            assert_eq!(components.len(), 1);
            let component = &components[0];
            assert_eq!(component.id, "device-component");
            assert_eq!(component.name, "离线按钮");
            assert_eq!(component.category, "用户分类");
            assert_eq!(component.category_origin, "user");
            assert_eq!(component.description, "用户写下的用途说明");
            assert_eq!(component.preview_mode, "metadata_only");
            if let Some(metadata) = rows(&db, "component_entries")[0].get("asset_metadata_json") {
                assert_eq!(metadata, "{}");
            }
            for table in [
                "component_usage_edges",
                "component_dependency_edges",
                "component_tokens",
                "component_scan_runs",
                "capability_skill_scan_runs",
                "external_mcp_confirmations",
            ] {
                assert!(rows(&db, table).is_empty(), "{kind:?}: {table}");
            }
            assert_eq!(rows(&db, "capability_skill_custom_roots"), roots_before);
            let index = skill_index_rows(&db);
            if kind == BackupKind::Full {
                assert!(index
                    .iter()
                    .any(|r| r[0] == f.skill_id && r[1] == "assets/payload.bin"));
                assert!(index.iter().all(|r| r[0] != f.external_skill_id));
                assert_eq!(
                    skill_files::read_file_content(&db, &f.skill_id, "references/nested/guide.md")
                        .unwrap()
                        .content
                        .as_bytes(),
                    GUIDE
                );
            } else {
                assert!(index.is_empty(), "Quick不能借用原设备仍在线的Skill目录");
            }
            let expected = old_high_water.max(5001);
            assert_eq!(rows(&db, "capture_ingest_counter")[0]["next_seq"], expected);
            db.with_conn(|c| { c.execute("INSERT INTO quick_capture_items(id,client_id,kind,content,created_at,updated_at) VALUES ('after-restore','new-client','text','继续收集成功','2026','2026')", [])?; Ok(()) }).unwrap();
            let captures = rows(&db, "quick_capture_items");
            assert!(captures
                .iter()
                .any(|r| r["content"] == "恢复后仍可继续收集" && r["ingest_seq"] == 5000));
            assert!(captures
                .iter()
                .any(|r| r["content"] == "继续收集成功" && r["ingest_seq"] == expected));
            assert_eq!(
                rows(&db, "capture_ingest_counter")[0]["next_seq"],
                expected + 1
            );
        }
        assert_eq!(
            fs::read(old_component_dir.join("keep.txt")).unwrap(),
            b"component-source-must-stay-local"
        );
    }
}

#[test]
fn import_rechecks_task_ownership_even_when_bundle_contains_forged_bindings() {
    let f = Fixture::new();
    seed_source(&f);
    let bundle = f.write(BackupKind::Quick, "binding-import-validation");
    let mut exported = records(&bundle);
    let section = exported
        .iter_mut()
        .find(|r| r["record"] == "section" && r["table"] == "capability_context_task_bindings")
        .unwrap();
    let bindings = section["rows"].as_array_mut().unwrap();
    assert_eq!(bindings.len(), 2, "导出也必须过滤旧的失效绑定");
    bindings.extend(
        rows(&f.db, "capability_context_task_bindings")
            .into_iter()
            .filter(|r| !["project-task", "global-task"].contains(&r["task_id"].as_str().unwrap())),
    );
    let count = bindings.len();
    exported.last_mut().unwrap()["counts"]["capability_context_task_bindings"] = Value::from(count);
    // 模拟旧写入端仍携带绝对目录：导入端也必须脱离路径及扫描诊断。
    for table in ["component_sources", "component_entries"] {
        let section = exported
            .iter_mut()
            .find(|r| r["record"] == "section" && r["table"] == table)
            .unwrap();
        section["rows"] = Value::from(rows(&f.db, table));
    }
    let tampered = f.scratch.0.join("forged-bindings.jsonl");
    write_records(&tampered, exported);
    let (_, db, _) = f.restore(&tampered, "forged-binding-target", true);
    assert_bindings(&db);
    let source = component_library::list_sources_impl(&db, Some("device-project"))
        .unwrap()
        .remove(0);
    assert!(source.root_path.is_none());
    assert_eq!(source.scan_status, "idle");
}

#[test]
fn legacy_bundle_without_component_tables_preserves_target_categories_paths_and_dependencies() {
    let f = Fixture::new();
    seed_source(&f);
    let bundle = f.write(BackupKind::Quick, "before-component-registry");
    let mut exported = records(&bundle);
    exported.retain(|r| !COMPONENT_TABLES.contains(&r["table"].as_str().unwrap_or("")));
    exported[0]["registry"]
        .as_array_mut()
        .unwrap()
        .retain(|r| !COMPONENT_TABLES.contains(&r["table"].as_str().unwrap_or("")));
    for table in COMPONENT_TABLES {
        exported[0]["totals"].as_object_mut().unwrap().remove(table);
        if let Some(counts) = exported.last_mut().unwrap()["counts"].as_object_mut() {
            counts.remove(table);
        }
    }
    let legacy = f.scratch.0.join("legacy-components.jsonl");
    write_records(&legacy, exported);
    let dir = f.scratch.0.join("legacy-existing-target");
    fs::create_dir(&dir).unwrap();
    let db = Db::open(&dir.join("restore.db")).unwrap();
    seed_scope(&db);
    let local_root = dir.join("manually-authorized-components");
    seed_components(&db, &local_root);
    db.with_conn(|c| {
        c.execute(
            "UPDATE component_entries SET category='目标设备分类',description='目标设备说明'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let before: Vec<_> = COMPONENT_TABLES
        .iter()
        .map(|table| rows(&db, table))
        .collect();
    restore_bundle(
        &dir,
        &db,
        &legacy,
        &RestoreOptions {
            allow_partial: true,
            ..Default::default()
        },
    )
    .unwrap();
    for (table, expected) in COMPONENT_TABLES.iter().zip(before) {
        assert_eq!(
            rows(&db, table),
            expected,
            "旧包缺表应保留目标数据: {table}"
        );
    }
    let visible =
        component_library::list_components_impl(&db, "device-source", Some("device-project"))
            .unwrap();
    assert_eq!(visible[0].category, "目标设备分类");
    assert_eq!(visible[0].description, "目标设备说明");
    assert_eq!(
        fs::read(local_root.join("keep.txt")).unwrap(),
        b"component-source-must-stay-local"
    );
}

#[test]
fn post_commit_failure_restores_exact_device_business_state_without_reauthorizing_mcp() {
    let f = Fixture::new();
    let root = seed_source(&f);
    let bundle = f.write(BackupKind::Full, "device-rollback-source");
    f.db.with_conn(|c| {
        c.execute(
            "UPDATE component_entries SET category='回滚前分类',description='必须保留的本机说明'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let mut tables = COMPONENT_TABLES.to_vec();
    tables.extend([
        "capability_context_task_bindings",
        "capability_skill_files",
        "capability_skill_scan_runs",
        "capability_skill_custom_roots",
    ]);
    let before: Vec<_> = tables.iter().map(|table| rows(&f.db, table)).collect();
    let managed = fs::read(&f.managed_file).unwrap();
    let skill = fs::read(f.skill_dir.join("SKILL.md")).unwrap();
    assert!(!rows(&f.db, "external_mcp_confirmations").is_empty());
    let error = restore_bundle(
        &f.source_dir,
        &f.db,
        &bundle,
        &RestoreOptions {
            faults: RestoreFaults {
                fail_after_db_commit: true,
                ..Default::default()
            },
            ..Default::default()
        },
    )
    .unwrap_err()
    .to_string();
    assert!(error.contains("已自动回滚"), "{error}");
    for (table, expected) in tables.iter().zip(before) {
        assert_eq!(rows(&f.db, table), expected, "回滚必须逐列恢复: {table}");
    }
    let component =
        component_library::list_components_impl(&f.db, "device-source", Some("device-project"))
            .unwrap()
            .remove(0);
    assert_eq!(component.category, "回滚前分类");
    assert_eq!(component.description, "必须保留的本机说明");
    assert_eq!(
        fs::read(root.join("keep.txt")).unwrap(),
        b"component-source-must-stay-local"
    );
    assert_eq!(fs::read(&f.managed_file).unwrap(), managed);
    assert_eq!(fs::read(f.skill_dir.join("SKILL.md")).unwrap(), skill);
    assert!(
        rows(&f.db, "external_mcp_confirmations").is_empty(),
        "失败回滚也不能复活一次性批准"
    );
    assert!(
        rows(&f.db, "capture_ingest_counter")[0]["next_seq"]
            .as_i64()
            .unwrap()
            >= 20000
    );
}
