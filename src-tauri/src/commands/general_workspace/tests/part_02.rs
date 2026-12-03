//! 通用工作台单元测试分片 02/02。

use super::*;

#[test]
fn deleting_milestone_keeps_linked_item_and_task() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "关联保留", "general");
    let item = workspace_item_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "保留事项".into(),
        None,
        None,
        None,
        None,
    )
    .unwrap();
    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t-keep', '保留任务', ?1, ?1)",
            params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    workspace_task_link_add_impl(&db, &project.id, "t-keep").unwrap();

    let m = general_milestone_save_impl(
        &db,
        None,
        project.id.clone(),
        "关联里程碑".into(),
        None,
        None,
        None,
        Some(item.id.clone()),
        Some("t-keep".into()),
        None,
    )
    .unwrap()
    .milestone;
    assert!(m.linked_item_exists && m.linked_task_exists);

    general_milestone_delete_impl(&db, &m.id).unwrap();

    let item_gone = db
        .with_read(|c| {
            let row: Option<()> = c
                .query_row(
                    "SELECT 1 FROM workspace_items WHERE id = ?1",
                    params![item.id],
                    |_| Ok(()),
                )
                .optional()?;
            Ok(row)
        })
        .unwrap()
        .is_none();
    assert!(!item_gone, "删除里程碑不得删除关联事项");
    let task_gone = db
        .with_read(|c| {
            let row: Option<()> = c
                .query_row(
                    "SELECT 1 FROM tasks WHERE id = ?1",
                    params!["t-keep"],
                    |_| Ok(()),
                )
                .optional()?;
            Ok(row)
        })
        .unwrap()
        .is_none();
    assert!(!task_gone, "删除里程碑不得删除关联任务");
    assert!(general_milestone_list_impl(&db, &project.id)
        .unwrap()
        .milestones
        .is_empty());
}

#[test]
fn material_unlink_keeps_file_and_detects_death() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "资料安全", "general");
    let dir =
        std::env::temp_dir().join(format!("td-general-mat2-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("keep.txt");
    std::fs::write(&file, "原始内容ABC").unwrap();
    let folder = dir.join("folder");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("inner.txt"), "内").unwrap();

    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO notes (id, title, content, pinned, favorite, task_id, workspace_id, source_capture_id, revision, created_at, updated_at) VALUES ('n-keep', '待删笔记', '', 0, 0, NULL, NULL, NULL, 1, ?1, ?1)",
            params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let mat_file = general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "file".into(),
        "文件".into(),
        file.to_string_lossy().to_string(),
        None,
    )
    .unwrap()
    .material;
    let mat_folder = general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "folder".into(),
        "文件夹".into(),
        folder.to_string_lossy().to_string(),
        None,
    )
    .unwrap()
    .material;
    let mat_note = general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "note".into(),
        "笔记".into(),
        "n-keep".into(),
        None,
    )
    .unwrap()
    .material;
    assert!(mat_file.alive && mat_folder.alive && mat_note.alive);
    assert_eq!(mat_note.linked_title.as_deref(), Some("待删笔记"));

    // 删除关联：原始文件仍存在且内容不变。
    general_material_delete_impl(&db, &mat_file.id).unwrap();
    assert!(file.exists(), "删除资料关联不得删除原始文件");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "原始内容ABC");

    // 外部删除文件夹与笔记 → 读侧派生失效并给出原因。
    std::fs::remove_dir_all(&folder).unwrap();
    db.with_conn(|c| {
        c.execute("DELETE FROM notes WHERE id = 'n-keep'", params![])?;
        Ok::<_, AppError>(())
    })
    .unwrap();

    let mats = general_material_list_impl(&db, &project.id)
        .unwrap()
        .materials;
    let dead_folder = mats.iter().find(|m| m.id == mat_folder.id).unwrap();
    let dead_note = mats.iter().find(|m| m.id == mat_note.id).unwrap();
    assert!(!dead_folder.alive);
    assert!(dead_folder.alive_reason.is_some());
    assert!(!dead_note.alive);
    assert!(dead_note.alive_reason.is_some());
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn milestone_rejects_task_from_another_project() {
    let db = Db::open_in_memory().unwrap();
    let a = create_project(&db, "甲项目", "general");
    let b = create_project(&db, "乙项目", "general");
    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t-cross', '跨项目任务', ?1, ?1)",
            params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    workspace_task_link_add_impl(&db, &a.id, "t-cross").unwrap();

    // 已关联到甲项目的任务，甲项目里程碑可引用。
    let ok = general_milestone_save_impl(
        &db,
        None,
        a.id.clone(),
        "甲里程碑".into(),
        None,
        None,
        None,
        None,
        Some("t-cross".into()),
        None,
    );
    assert!(ok.is_ok());

    // 乙项目不得跨项目引用甲项目的任务。
    let bad = general_milestone_save_impl(
        &db,
        None,
        b.id.clone(),
        "乙里程碑".into(),
        None,
        None,
        None,
        None,
        Some("t-cross".into()),
        None,
    );
    assert!(matches!(bad, Err(AppError::Validation(_))));
}

#[test]
fn deleting_project_cascades_milestones_and_materials() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "级联项目", "general");
    general_milestone_save_impl(
        &db,
        None,
        project.id.clone(),
        "里程碑".into(),
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap();
    general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "link".into(),
        "链接".into(),
        "https://example.com".into(),
        None,
    )
    .unwrap();

    workspace_project_delete_impl(&db, &project.id).unwrap();
    assert_eq!(count_direct(&db, &project.id, "general_milestones"), 0);
    assert_eq!(count_direct(&db, &project.id, "general_materials"), 0);
}

/// 隔离文件库验收证据导出：仅在设置 `GENERAL_V1_EVIDENCE_DIR` 时落盘 JSON。
#[test]
fn v1_acceptance_evidence_dump() {
    let Some(evidence_dir) = std::env::var_os("GENERAL_V1_EVIDENCE_DIR") else {
        return;
    };
    let evidence_dir = std::path::PathBuf::from(evidence_dir);
    std::fs::create_dir_all(&evidence_dir).ok();

    let db = match std::env::var_os("GENERAL_V1_DATA_DIR") {
        Some(dir) => {
            let dir = std::path::PathBuf::from(dir);
            std::fs::create_dir_all(&dir).ok();
            let p = dir.join("verify-general-v1.db");
            let _ = std::fs::remove_file(&p);
            let _ = std::fs::remove_file(p.with_extension("db-wal"));
            let _ = std::fs::remove_file(p.with_extension("db-shm"));
            Db::open(&p).unwrap()
        }
        None => Db::open_in_memory().unwrap(),
    };

    let defs = template_defs();
    let mut template_rows = Vec::new();
    for def in &defs {
        let project = create_project(&db, def.id, "general");
        let before_items = count_direct(&db, &project.id, "workspace_items");
        let before_ms = count_direct(&db, &project.id, "general_milestones");
        let result = general_apply_template_impl(
            &db,
            project.id.clone(),
            def.id.into(),
            stages_of(&def.stages),
        )
        .unwrap();
        let after_items = count_direct(&db, &project.id, "workspace_items");
        let after_ms = count_direct(&db, &project.id, "general_milestones");
        let again = general_apply_template_impl(
            &db,
            project.id.clone(),
            def.id.into(),
            stages_of(&def.stages),
        )
        .unwrap();
        let again_items = count_direct(&db, &project.id, "workspace_items");
        let again_ms = count_direct(&db, &project.id, "general_milestones");
        let items = workspace_item_list_impl(&db, &project.id).unwrap();
        let milestones = general_milestone_list_impl(&db, &project.id)
            .unwrap()
            .milestones;
        template_rows.push(serde_json::json!({
            "templateId": def.id,
            "expectedItems": def.expected_items,
            "expectedMilestones": def.expected_milestones,
            "before": { "items": before_items, "milestones": before_ms },
            "applied": {
                "applied": result.applied,
                "itemsCreated": result.items_created,
                "milestonesCreated": result.milestones_created,
                "reason": result.reason,
            },
            "after": { "items": after_items, "milestones": after_ms },
            "reapply": {
                "applied": again.applied,
                "itemsCreated": again.items_created,
                "milestonesCreated": again.milestones_created,
                "items": again_items,
                "milestones": again_ms,
                "reason": again.reason,
            },
            "stages": items.iter().map(|i| serde_json::json!({
                "stage": i.stage, "title": i.title, "status": i.status
            })).collect::<Vec<_>>(),
            "milestones": milestones.iter().map(|m| serde_json::json!({
                "title": m.title, "status": m.status,
                "linkedItemExists": m.linked_item_exists,
                "linkedTaskExists": m.linked_task_exists
            })).collect::<Vec<_>>(),
        }));
    }

    // 失败回滚：非法输入前后行数对照。
    let rb_project = create_project(&db, "回滚检查", "general");
    let rb_before_i = count_direct(&db, &rb_project.id, "workspace_items");
    let rb_before_m = count_direct(&db, &rb_project.id, "general_milestones");
    let bad = serde_json::json!([{ "title": "", "items": ["x"], "milestone": { "title": "y" } }]);
    let rb = general_apply_template_impl(
        &db,
        rb_project.id.clone(),
        "bad".into(),
        serde_json::from_value(bad).unwrap(),
    );
    let rb_after_i = count_direct(&db, &rb_project.id, "workspace_items");
    let rb_after_m = count_direct(&db, &rb_project.id, "general_milestones");
    let rollback = serde_json::json!({
        "before": { "items": rb_before_i, "milestones": rb_before_m },
        "result": if rb.is_err() { "err" } else { "ok" },
        "error": rb.as_ref().err().map(|e| e.user_message().to_string()),
        "after": { "items": rb_after_i, "milestones": rb_after_m },
        "clean": rb_after_i == 0 && rb_after_m == 0,
    });

    // 统计口径：API 返回值 vs 直接 SQL 计数。
    let stats_project = create_project(&db, "统计对照", "general");
    for (status, title) in [
        ("todo", "待办一"),
        ("todo", "待办二"),
        ("doing", "进行中"),
        ("blocked", "阻塞"),
        ("done", "已完成"),
    ] {
        workspace_item_save_impl(
            &db,
            None,
            stats_project.id.clone(),
            None,
            title.into(),
            None,
            Some(status.into()),
            None,
            None,
        )
        .unwrap();
    }
    for (status, title) in [
        ("open", "开放一"),
        ("open", "开放二"),
        ("done", "完成里程碑"),
        ("skipped", "跳过里程碑"),
    ] {
        general_milestone_save_impl(
            &db,
            None,
            stats_project.id.clone(),
            title.into(),
            None,
            Some(status.into()),
            None,
            None,
            None,
            None,
        )
        .unwrap();
    }
    let now = now_iso();
    db.with_conn(|c| {
        c.execute("INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t-stats', '统计任务', ?1, ?1)", params![now])?;
        Ok::<_, AppError>(())
    }).unwrap();
    workspace_task_link_add_impl(&db, &stats_project.id, "t-stats").unwrap();
    general_material_save_impl(
        &db,
        None,
        stats_project.id.clone(),
        "link".into(),
        "链接资料".into(),
        "https://example.com/stats".into(),
        None,
    )
    .unwrap();

    let stats = general_stats_impl(&db, &stats_project.id).unwrap().stats;
    let direct = |sql: &str| {
        db.with_read(|c| {
            let n: i64 = c.query_row(sql, params![stats_project.id], |r| r.get(0))?;
            Ok(n)
        })
        .unwrap()
    };
    let stats_comparison = serde_json::json!({
        "totalItems": { "api": stats.total_items, "db": direct("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1") },
        "todoItems": { "api": stats.todo_items, "db": direct("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'todo'") },
        "doingItems": { "api": stats.doing_items, "db": direct("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'doing'") },
        "blockedItems": { "api": stats.blocked_items, "db": direct("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'blocked'") },
        "doneItems": { "api": stats.done_items, "db": direct("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'done'") },
        "milestonesTotal": { "api": stats.milestones_total, "db": direct("SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1") },
        "milestonesOpen": { "api": stats.milestones_open, "db": direct("SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1 AND status = 'open'") },
        "milestonesDone": { "api": stats.milestones_done, "db": direct("SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1 AND status = 'done'") },
        "milestonesSkipped": { "api": stats.milestones_skipped, "db": direct("SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1 AND status = 'skipped'") },
        "linkedTasks": { "api": stats.linked_tasks, "db": direct("SELECT COUNT(*) FROM workspace_task_links WHERE project_id = ?1") },
        "materialsTotal": { "api": stats.materials_total, "db": direct("SELECT COUNT(*) FROM general_materials WHERE project_id = ?1") },
        "recentActivityCount": stats.recent_activity.len(),
    });

    // 夹具文件：登记 → 删除关联 → 文件仍在且内容不变。
    let mut materials_report = serde_json::json!({ "fixtureFile": null });
    if let Some(fixture) = std::env::var_os("GENERAL_V1_FIXTURE_FILE") {
        let fixture = std::path::PathBuf::from(fixture);
        let before_hash = std::fs::read(&fixture).ok().map(|b| hex_hash(&b));
        let mat = general_material_save_impl(
            &db,
            None,
            stats_project.id.clone(),
            "file".into(),
            "夹具文件".into(),
            fixture.to_string_lossy().to_string(),
            None,
        )
        .unwrap()
        .material;
        general_material_delete_impl(&db, &mat.id).unwrap();
        let after_exists = fixture.exists();
        let after_hash = std::fs::read(&fixture).ok().map(|b| hex_hash(&b));
        materials_report = serde_json::json!({
            "fixtureFile": fixture.to_string_lossy().to_string(),
            "beforeHash": before_hash,
            "afterExists": after_exists,
            "afterHash": after_hash,
            "contentPreserved": before_hash == after_hash,
        });
    }

    let report = serde_json::json!({
        "generatedAt": now_iso(),
        "head": std::env::var("GENERAL_V1_HEAD").unwrap_or_default(),
        "templates": template_rows,
        "rollback": rollback,
        "statsComparison": stats_comparison,
        "materials": materials_report,
    });
    let stamp: String = now_iso()
        .chars()
        .take(19)
        .filter(|c| *c != ':' && *c != 'T')
        .collect();
    let out = evidence_dir.join(format!("general-v1-evidence-{stamp}.json"));
    std::fs::write(&out, serde_json::to_string_pretty(&report).unwrap()).unwrap();
}
