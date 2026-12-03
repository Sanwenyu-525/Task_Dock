//! 通用工作台单元测试分片 01/02。

use super::*;

#[test]
fn template_applies_real_items_and_milestones_and_is_idempotent() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "通用项目", "general");

    let result = general_apply_template_impl(
        &db,
        project.id.clone(),
        "study-plan".into(),
        sample_stages(),
    )
    .unwrap();
    assert!(result.applied);
    assert_eq!(result.items_created, 4);
    assert_eq!(result.milestones_created, 2);

    let items = workspace_item_list_impl(&db, &project.id).unwrap();
    assert_eq!(items.len(), 4);
    assert!(items.iter().all(|i| i.status == "todo"));
    let milestones = general_milestone_list_impl(&db, &project.id)
        .unwrap()
        .milestones;
    assert_eq!(milestones.len(), 2);
    assert_eq!(
        milestones[0].linked_item_id.as_deref(),
        Some(items[0].id.as_str())
    );

    // 重复应用：幂等，不再产生重复数据。
    let again = general_apply_template_impl(
        &db,
        project.id.clone(),
        "study-plan".into(),
        sample_stages(),
    )
    .unwrap();
    assert!(!again.applied);
    assert_eq!(again.items_created, 0);
    assert_eq!(workspace_item_list_impl(&db, &project.id).unwrap().len(), 4);
    assert_eq!(
        general_milestone_list_impl(&db, &project.id)
            .unwrap()
            .milestones
            .len(),
        2
    );
}

#[test]
fn milestone_crud_links_item_and_task_and_stats_sync() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "里程碑", "general");

    let item = workspace_item_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "首要事项".into(),
        None,
        Some("doing".into()),
        None,
        None,
    )
    .unwrap();

    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t-g', '关联任务', ?1, ?1)",
            params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    workspace_task_link_add_impl(&db, &project.id, "t-g").unwrap();

    let m = general_milestone_save_impl(
        &db,
        None,
        project.id.clone(),
        "阶段一".into(),
        Some("2026-12-01".into()),
        Some("open".into()),
        Some("备注".into()),
        Some(item.id.clone()),
        Some("t-g".into()),
        Some(0),
    )
    .unwrap()
    .milestone;
    assert_eq!(m.linked_item_title.as_deref(), Some("首要事项"));
    assert_eq!(m.linked_task_title.as_deref(), Some("关联任务"));
    assert!(m.linked_item_exists && m.linked_task_exists);

    // 编辑日期与状态。
    let updated = general_milestone_save_impl(
        &db,
        Some(m.id.clone()),
        project.id.clone(),
        "阶段一（改）".into(),
        Some("2026-12-05".into()),
        Some("done".into()),
        None,
        Some(item.id.clone()),
        Some("t-g".into()),
        Some(0),
    )
    .unwrap()
    .milestone;
    assert_eq!(updated.target_date.as_deref(), Some("2026-12-05"));
    assert_eq!(updated.status, "done");

    // 事项状态变化后统计同步：doing 事项 1，done 里程碑 1。
    let stats = general_stats_impl(&db, &project.id).unwrap().stats;
    assert_eq!(stats.total_items, 1);
    assert_eq!(stats.doing_items, 1);
    assert_eq!(stats.done_items, 0);
    assert_eq!(stats.milestones_total, 1);
    assert_eq!(stats.milestones_done, 1);
    assert_eq!(stats.linked_tasks, 1);
    assert!(stats.current_milestone.is_none()); // 没有 open 里程碑

    // 非法日期拒绝。
    assert!(general_milestone_save_impl(
        &db,
        Some(m.id.clone()),
        project.id.clone(),
        "阶段一".into(),
        Some("2026/12/05".into()),
        None,
        None,
        None,
        None,
        None,
    )
    .is_err());
}

#[test]
fn materials_link_unlink_keeps_original_file_and_detects_missing() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "资料", "general");

    let dir =
        std::env::temp_dir().join(format!("td-general-mat-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("note.txt");
    std::fs::write(&file, "原始内容").unwrap();

    let mat = general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "file".into(),
        "原始笔记".into(),
        file.to_string_lossy().to_string(),
        None,
    )
    .unwrap()
    .material;
    assert!(mat.alive);
    assert!(mat.alive_reason.is_none());

    // 链接类型校验：危险协议拒绝。
    assert!(general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "link".into(),
        "页面".into(),
        "javascript:alert(1)".into(),
        None,
    )
    .is_err());
    let link = general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "link".into(),
        "示例站".into(),
        "https://example.com".into(),
        None,
    )
    .unwrap()
    .material;
    assert!(link.alive);

    // 笔记类型：缺失的笔记 ID 拒绝写入。
    assert!(general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "note".into(),
        "某笔记".into(),
        "note-missing".into(),
        None,
    )
    .is_err());

    // 删除关联：原文件仍然存在。
    general_material_delete_impl(&db, &mat.id).unwrap();
    assert!(file.exists(), "删除资料关联不得删除原始文件");
    assert_eq!(
        general_material_list_impl(&db, &project.id)
            .unwrap()
            .materials
            .len(),
        1
    );

    // 外部删除源文件后，不存在的路径拒绝注册。
    std::fs::remove_dir_all(&dir).unwrap();
    let ghost = general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "file".into(),
        "已删文件".into(),
        file.to_string_lossy().to_string(),
        None,
    );
    assert!(ghost.is_err(), "注册时路径必须存在");
}

#[test]
fn kind_gate_isolation_and_archived_read_only() {
    let db = Db::open_in_memory().unwrap();
    let general = create_project(&db, "通用", "general");
    let novel = create_project(&db, "小说", "novel");
    let dev = create_project(&db, "开发", "development");

    // 非 general 类型写入被拒。
    assert!(general_milestone_save_impl(
        &db,
        None,
        novel.id.clone(),
        "越界".into(),
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .is_err());
    assert!(general_material_save_impl(
        &db,
        None,
        dev.id.clone(),
        "link".into(),
        "越界".into(),
        "https://example.com".into(),
        None,
    )
    .is_err());

    // 跨类型隔离：非 general 项目读写专业命令一律拒绝（与漫剧等四线读路径门禁口径一致）。
    let m = general_milestone_save_impl(
        &db,
        None,
        general.id.clone(),
        "阶段".into(),
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .unwrap()
    .milestone;
    assert!(general_milestone_list_impl(&db, &novel.id).is_err());
    assert!(general_milestone_list_impl(&db, &dev.id).is_err());

    // 归档后写入拒绝、读取允许。
    crate::commands::project_workspace::workspace_project_set_status_impl(
        &db,
        &general.id,
        "archived".into(),
    )
    .unwrap();
    assert!(general_milestone_save_impl(
        &db,
        Some(m.id.clone()),
        general.id.clone(),
        "改名".into(),
        None,
        None,
        None,
        None,
        None,
        None,
    )
    .is_err());
    assert!(general_milestone_delete_impl(&db, &m.id).is_err());
    assert!(general_material_list_impl(&db, &general.id)
        .unwrap()
        .materials
        .is_empty());
    assert_eq!(
        general_milestone_list_impl(&db, &general.id)
            .unwrap()
            .milestones
            .len(),
        1
    );

    let violations: i64 = db
        .with_read(|conn| {
            Ok(
                conn.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| {
                    r.get(0)
                })?,
            )
        })
        .unwrap();
    assert_eq!(violations, 0);
}

#[test]
fn multiple_templates_seed_distinct_projects_with_real_rows() {
    let db = Db::open_in_memory().unwrap();

    // 内容制作模板：3 阶段，7 个事项，3 个里程碑。
    let production = create_project(&db, "内容项目", "general");
    let production_stages: Vec<TemplateStageInput> = serde_json::from_value(serde_json::json!([
        { "title": "选题策划", "items": ["确定选题", "调研参考案例"], "milestone": { "title": "选题定稿" } },
        { "title": "素材准备", "items": ["收集素材", "整理素材清单"], "milestone": { "title": "素材就绪" } },
        { "title": "制作发布", "items": ["完成初稿", "审核修改", "发布成品"], "milestone": { "title": "成品交付" } }
    ]))
    .unwrap();
    let result = general_apply_template_impl(
        &db,
        production.id.clone(),
        "content-production".into(),
        production_stages,
    )
    .unwrap();
    assert!(result.applied);
    assert_eq!(result.items_created, 7);
    assert_eq!(result.milestones_created, 3);

    // 研究项目模板：3 阶段，6 个事项，3 个里程碑，与上一个项目隔离。
    let research = create_project(&db, "研究项目", "general");
    let research_stages: Vec<TemplateStageInput> = serde_json::from_value(serde_json::json!([
        { "title": "问题界定", "items": ["明确研究问题", "检索文献资料"], "milestone": { "title": "问题界定" } },
        { "title": "方案设计", "items": ["设计研究方法", "制定执行计划"], "milestone": { "title": "方案成型" } },
        { "title": "分析总结", "items": ["收集分析资料", "撰写结论报告"], "milestone": { "title": "成果交付" } }
    ]))
    .unwrap();
    let result2 =
        general_apply_template_impl(&db, research.id.clone(), "research".into(), research_stages)
            .unwrap();
    assert!(result2.applied);
    assert_eq!(result2.items_created, 6);
    assert_eq!(result2.milestones_created, 3);

    assert_eq!(
        workspace_item_list_impl(&db, &production.id).unwrap().len(),
        7
    );
    assert_eq!(
        general_milestone_list_impl(&db, &production.id)
            .unwrap()
            .milestones
            .len(),
        3
    );
    assert_eq!(
        workspace_item_list_impl(&db, &research.id).unwrap().len(),
        6
    );
    assert_eq!(
        general_milestone_list_impl(&db, &research.id)
            .unwrap()
            .milestones
            .len(),
        3
    );
}

#[test]
fn stats_empty_project_returns_zero_without_fake_data() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "空项目", "general");
    let stats = general_stats_impl(&db, &project.id).unwrap().stats;
    assert_eq!(stats.total_items, 0);
    assert_eq!(stats.done_items, 0);
    assert_eq!(stats.milestones_total, 0);
    assert_eq!(stats.materials_total, 0);
    assert_eq!(stats.linked_tasks, 0);
    assert!(stats.current_milestone.is_none());
    assert!(stats.recent_activity.is_empty());
}

#[test]
fn tables_are_registered_in_backup_registry_and_persist_to_file() {
    use crate::commands::backup::{is_extended_table, table_rule};
    let rule_m = table_rule("general_milestones").expect("里程碑表已登记备份");
    let rule_mat = table_rule("general_materials").expect("资料表已登记备份");
    assert_eq!(rule_m.restore_order, 680);
    assert_eq!(rule_mat.restore_order, 682);
    // extended 标记由公共层 backup.rs 注册表统一登记；本线只校验注册表标记与规则声明一致。
    assert_eq!(is_extended_table("general_milestones"), rule_m.extended);
    assert_eq!(is_extended_table("general_materials"), rule_mat.extended);

    // 文件库落盘 → 重开 → 数据仍在（真实 SQLite 持久化）。
    let path = temp_db_path("persist");
    {
        let db = Db::open(&path).unwrap();
        let project = create_project(&db, "落盘项目", "general");
        general_milestone_save_impl(
            &db,
            None,
            project.id.clone(),
            "阶段一".into(),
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
            "示例".into(),
            "https://example.com".into(),
            None,
        )
        .unwrap();
    }
    let reopened = Db::open(&path).unwrap();
    let projects =
        crate::commands::project_workspace::workspace_project_list_impl(&reopened, None).unwrap();
    assert_eq!(projects.len(), 1);
    let original = projects.iter().find(|p| p.name == "落盘项目").unwrap();
    assert_eq!(
        general_milestone_list_impl(&reopened, &original.id)
            .unwrap()
            .milestones
            .len(),
        1
    );
    assert_eq!(
        general_material_list_impl(&reopened, &original.id)
            .unwrap()
            .materials
            .len(),
        1
    );
    std::fs::remove_dir_all(path.parent().unwrap()).ok();
}

#[test]
fn six_templates_produce_distinct_real_structures() {
    let db = Db::open_in_memory().unwrap();
    let defs = template_defs();
    let mut item_sets: Vec<(String, BTreeSet<String>)> = Vec::new();
    let mut milestone_sets: Vec<(String, BTreeSet<String>)> = Vec::new();

    for def in &defs {
        let project = create_project(&db, def.id, "general");
        let result = general_apply_template_impl(
            &db,
            project.id.clone(),
            def.id.into(),
            stages_of(&def.stages),
        )
        .unwrap();
        assert_eq!(
            result.applied,
            def.expected_items > 0 || def.expected_milestones > 0
        );
        assert_eq!(
            result.items_created, def.expected_items as i64,
            "{} 事项数",
            def.id
        );
        assert_eq!(
            result.milestones_created, def.expected_milestones as i64,
            "{} 里程碑数",
            def.id
        );

        let items = workspace_item_list_impl(&db, &project.id).unwrap();
        let milestones = general_milestone_list_impl(&db, &project.id)
            .unwrap()
            .milestones;
        assert_eq!(items.len(), def.expected_items);
        assert_eq!(milestones.len(), def.expected_milestones);

        let mut stage_order: Vec<String> = Vec::new();
        for item in &items {
            if !stage_order.contains(&item.stage) {
                stage_order.push(item.stage.clone());
            }
        }
        assert_eq!(stage_order, def.stage_titles, "{} 阶段标题", def.id);
        let milestone_titles: Vec<String> = milestones.iter().map(|m| m.title.clone()).collect();
        assert_eq!(
            milestone_titles, def.milestone_titles,
            "{} 里程碑标题",
            def.id
        );

        let item_ids: BTreeSet<String> = items.iter().map(|i| i.id.clone()).collect();
        for m in &milestones {
            if let Some(linked) = &m.linked_item_id {
                assert!(item_ids.contains(linked), "里程碑关联事项不在本项目");
            }
            assert!(m.linked_item_exists || m.linked_item_id.is_none());
        }

        item_sets.push((
            def.id.to_string(),
            items.iter().map(|i| i.title.clone()).collect(),
        ));
        milestone_sets.push((def.id.to_string(), milestone_titles.into_iter().collect()));
    }

    // 非空白模板两两事项/里程碑集合不得相同。
    for a in 0..item_sets.len() {
        for b in (a + 1)..item_sets.len() {
            if item_sets[a].0 == "blank" || item_sets[b].0 == "blank" {
                continue;
            }
            assert_ne!(
                item_sets[a].1, item_sets[b].1,
                "事项集合重复：{} vs {}",
                item_sets[a].0, item_sets[b].0
            );
            assert_ne!(
                milestone_sets[a].1, milestone_sets[b].1,
                "里程碑集合重复：{} vs {}",
                milestone_sets[a].0, milestone_sets[b].0
            );
        }
    }
}

#[test]
fn invalid_template_input_leaves_zero_rows() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "半成品检查", "general");

    // 阶段名称空白：校验在写事务之前失败，不得留下半成品。
    let bad = serde_json::json!([
        { "title": "   ", "items": ["事项一"], "milestone": { "title": "里程碑一" } }
    ]);
    let result = general_apply_template_impl(
        &db,
        project.id.clone(),
        "bad".into(),
        serde_json::from_value(bad).unwrap(),
    );
    assert!(result.is_err());
    assert_eq!(count_direct(&db, &project.id, "workspace_items"), 0);
    assert_eq!(count_direct(&db, &project.id, "general_milestones"), 0);

    // 事项标题空白同样拒绝，且不产生任何行。
    let bad2 = serde_json::json!([
        { "title": "阶段一", "items": ["   "], "milestone": null }
    ]);
    let result2 = general_apply_template_impl(
        &db,
        project.id.clone(),
        "bad2".into(),
        serde_json::from_value(bad2).unwrap(),
    );
    assert!(result2.is_err());
    assert_eq!(count_direct(&db, &project.id, "workspace_items"), 0);
    assert_eq!(count_direct(&db, &project.id, "general_milestones"), 0);
}

#[test]
fn stats_match_direct_db_row_counts() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "统计对照", "general");

    let mk_item = |status: &str, title: &str| {
        workspace_item_save_impl(
            &db,
            None,
            project.id.clone(),
            None,
            title.into(),
            None,
            Some(status.into()),
            None,
            None,
        )
        .unwrap();
    };
    mk_item("todo", "待办一");
    mk_item("todo", "待办二");
    mk_item("doing", "进行中");
    mk_item("blocked", "阻塞");
    mk_item("done", "已完成");

    let mk_ms = |status: &str, title: &str| {
        general_milestone_save_impl(
            &db,
            None,
            project.id.clone(),
            title.into(),
            None,
            Some(status.into()),
            None,
            None,
            None,
            None,
        )
        .unwrap();
    };
    mk_ms("open", "开放一");
    mk_ms("open", "开放二");
    mk_ms("done", "完成里程碑");
    mk_ms("skipped", "跳过里程碑");

    let now = now_iso();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t-stats', '统计任务', ?1, ?1)",
            params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    workspace_task_link_add_impl(&db, &project.id, "t-stats").unwrap();

    let dir = std::env::temp_dir().join(format!(
        "td-general-stats-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("stat.txt");
    std::fs::write(&file, "x").unwrap();
    general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "file".into(),
        "文件资料".into(),
        file.to_string_lossy().to_string(),
        None,
    )
    .unwrap();
    general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "link".into(),
        "链接资料".into(),
        "https://example.com/stats".into(),
        None,
    )
    .unwrap();
    db.with_conn(|c| {
        c.execute(
            "INSERT INTO notes (id, title, content, pinned, favorite, task_id, workspace_id, source_capture_id, revision, created_at, updated_at) VALUES ('n-stats', '统计笔记', '', 0, 0, NULL, NULL, NULL, 1, ?1, ?1)",
            params![now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    general_material_save_impl(
        &db,
        None,
        project.id.clone(),
        "note".into(),
        "笔记资料".into(),
        "n-stats".into(),
        None,
    )
    .unwrap();

    let stats = general_stats_impl(&db, &project.id).unwrap().stats;
    let count = |sql: &str| {
        db.with_read(|c| {
            let n: i64 = c.query_row(sql, params![project.id], |r| r.get(0))?;
            Ok(n)
        })
        .unwrap()
    };

    assert_eq!(
        stats.total_items,
        count("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1")
    );
    assert_eq!(
        stats.todo_items,
        count("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'todo'")
    );
    assert_eq!(
        stats.doing_items,
        count("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'doing'")
    );
    assert_eq!(
        stats.blocked_items,
        count("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'blocked'")
    );
    assert_eq!(
        stats.done_items,
        count("SELECT COUNT(*) FROM workspace_items WHERE project_id = ?1 AND status = 'done'")
    );
    assert_eq!(
        stats.milestones_total,
        count("SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1")
    );
    assert_eq!(
        stats.milestones_open,
        count("SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1 AND status = 'open'")
    );
    assert_eq!(
        stats.milestones_done,
        count("SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1 AND status = 'done'")
    );
    assert_eq!(
        stats.milestones_skipped,
        count(
            "SELECT COUNT(*) FROM general_milestones WHERE project_id = ?1 AND status = 'skipped'"
        )
    );
    assert_eq!(
        stats.linked_tasks,
        count("SELECT COUNT(*) FROM workspace_task_links WHERE project_id = ?1")
    );
    assert_eq!(
        stats.materials_total,
        count("SELECT COUNT(*) FROM general_materials WHERE project_id = ?1")
    );
    assert_eq!(stats.materials_alive, 3);

    assert_eq!(stats.total_items, 5);
    assert_eq!(stats.milestones_total, 4);
    assert_eq!(stats.linked_tasks, 1);
    assert!(!stats.recent_activity.is_empty());
    std::fs::remove_dir_all(&dir).ok();
}
