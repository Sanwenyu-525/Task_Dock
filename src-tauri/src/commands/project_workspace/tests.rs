use super::*;

mod feature_task_unlink;
mod task_link_transaction;

fn temp_dir(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "td-project-workspace-{}-{}",
        name,
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).expect("创建临时目录");
    dir
}

fn create_project(db: &Db, name: &str, kind: &str) -> WorkspaceProject {
    workspace_project_save_impl(
        db,
        None,
        name.to_string(),
        kind.to_string(),
        None,
        None,
        None,
    )
    .expect("创建项目")
}

#[test]
fn backend_round2_progress_is_project_scoped_and_has_no_fake_empty_percent() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "progress", "general");
    let other = create_project(&db, "other", "game");
    let empty = workspace_project_progress_impl(&db, &project.id).unwrap();
    assert_eq!(empty.items_percent, None);
    assert_eq!(empty.linked_tasks_percent, None);
    for status in ITEM_STATUSES {
        workspace_item_save_impl(
            &db,
            None,
            project.id.clone(),
            None,
            status.to_string(),
            None,
            Some(status.to_string()),
            None,
            None,
        )
        .unwrap();
    }
    workspace_item_save_impl(
        &db,
        None,
        other.id,
        None,
        "unrelated".into(),
        None,
        Some("done".into()),
        None,
        None,
    )
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id,title,status,created_at,updated_at)
              VALUES ('progress-done','done','completed','now','now'),
                     ('progress-open','open','pending','now','now')",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    workspace_task_link_add_impl(&db, &project.id, "progress-done").unwrap();
    workspace_task_link_add_impl(&db, &project.id, "progress-open").unwrap();
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    let progress = workspace_project_progress_impl(&db, &project.id).unwrap();
    assert_eq!(progress.items_total, 5);
    assert_eq!(
        (
            progress.items_todo,
            progress.items_doing,
            progress.items_blocked,
            progress.items_done,
            progress.items_archived
        ),
        (1, 1, 1, 1, 1)
    );
    assert_eq!(progress.items_percent, Some(25));
    assert_eq!(
        (
            progress.linked_tasks_total,
            progress.linked_tasks_completed,
            progress.linked_tasks_percent
        ),
        (2, 1, Some(50))
    );
    assert!(workspace_project_progress_impl(&db, "missing").is_err());
}

#[test]
fn project_crud_keeps_external_paths_and_clears_active_on_delete() {
    let db = Db::open_in_memory().unwrap();
    let dir = temp_dir("crud");
    let root = dir.to_string_lossy().to_string();

    let project = workspace_project_save_impl(
        &db,
        None,
        "  我的项目  ".into(),
        "development".into(),
        Some(root.clone()),
        None,
        Some("  备注  ".into()),
    )
    .unwrap();
    assert_eq!(project.name, "我的项目");
    assert_eq!(project.root_path, root);
    assert!(project.root_exists);
    assert_eq!(project.status, "active");
    assert_eq!(project.item_count, 0);

    let updated = workspace_project_save_impl(
        &db,
        Some(project.id.clone()),
        "改名".into(),
        "game".into(),
        Some(root.clone()),
        None,
        None,
    )
    .unwrap();
    assert_eq!(updated.name, "改名");
    assert_eq!(updated.kind, "game");
    assert_eq!(updated.id, project.id);

    workspace_set_active_project_impl(&db, Some(project.id.clone())).unwrap();
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    let active = workspace_project_list_impl(&db, Some("active".into())).unwrap();
    assert!(active.is_empty());
    let archived = workspace_project_list_impl(&db, Some("archived".into())).unwrap();
    assert_eq!(archived.len(), 1);

    workspace_project_delete_impl(&db, &project.id).unwrap();
    assert!(dir.is_dir(), "删除工作空间不得删除外部目录");
    let value = db.get_setting("workspace_active_project").unwrap();
    assert!(value.is_none(), "删除活跃项目后必须清除活跃键");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn active_project_rejects_unknown_id_and_preserves_previous() {
    let db = Db::open_in_memory().unwrap();
    let a = create_project(&db, "A", "general");
    workspace_set_active_project_impl(&db, Some(a.id.clone())).unwrap();

    // 不存在（或已删除）的项目不能写成活跃项目，也不能把旧值清掉。
    assert!(workspace_set_active_project_impl(&db, Some("ws-missing".into())).is_err());
    let active = db
        .get_setting("workspace_active_project")
        .unwrap()
        .and_then(|v| v.as_str().map(str::to_string));
    assert_eq!(active, Some(a.id.clone()));

    // 空值 = 用户显式清除。
    workspace_set_active_project_impl(&db, None).unwrap();
    assert!(db
        .get_setting("workspace_active_project")
        .unwrap()
        .is_none());
}

#[test]
fn project_validation_rejects_relative_path_and_bad_enum() {
    let db = Db::open_in_memory().unwrap();
    let relative = workspace_project_save_impl(
        &db,
        None,
        "相对".into(),
        "general".into(),
        Some("relative/path".into()),
        None,
        None,
    );
    assert!(relative.is_err());
    let bad_kind =
        workspace_project_save_impl(&db, None, "类型".into(), "music".into(), None, None, None);
    assert!(bad_kind.is_err());
    let blank_name =
        workspace_project_save_impl(&db, None, "   ".into(), "general".into(), None, None, None);
    assert!(blank_name.is_err());
    // 空路径合法：项目可先创建，稍后再登记目录
    assert!(workspace_project_save_impl(
        &db,
        None,
        "无路径".into(),
        "general".into(),
        None,
        None,
        None
    )
    .is_ok());
}

#[test]
fn instance_defaults_and_upsert_does_not_touch_active_project() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "实例", "general");
    let default = workspace_instance_get_impl(&db, &project.id).unwrap();
    assert_eq!(default.active_module, "overview");
    assert_eq!(default.layout_json, "{}");
    assert!(default.last_opened_at.is_none());

    let saved = workspace_instance_save_impl(
        &db,
        &project.id,
        "items".into(),
        Some(r#"{"left":300}"#.into()),
    )
    .unwrap();
    assert_eq!(saved.active_module, "items");
    assert_eq!(saved.layout_json, r#"{"left":300}"#);
    assert!(saved.last_opened_at.is_some());

    // 模块保存是「该项目自己的状态」，不得隐式改写全局活跃项目。
    assert!(db
        .get_setting("workspace_active_project")
        .unwrap()
        .is_none());
    assert!(
        workspace_instance_save_impl(&db, &project.id, "items".into(), Some("[]".into())).is_err()
    );
}

#[test]
fn backend_continuation_module_only_save_preserves_layout() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "布局", "general");
    workspace_instance_save_impl(
        &db,
        &project.id,
        "overview".into(),
        Some(r#"{"left":300}"#.into()),
    )
    .unwrap();
    let saved = workspace_instance_save_impl(&db, &project.id, "items".into(), None).unwrap();
    assert_eq!(saved.active_module, "items");
    assert_eq!(saved.layout_json, r#"{"left":300}"#);
    let cleared =
        workspace_instance_save_impl(&db, &project.id, "items".into(), Some("{}".into())).unwrap();
    assert_eq!(cleared.layout_json, "{}");
}

#[test]
fn backend_continuation_project_delete_rolls_back_on_setting_failure() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "原子删除", "general");
    workspace_set_active_project_impl(&db, Some(project.id.clone())).unwrap();
    db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER reject_active_delete BEFORE DELETE ON application_settings
              WHEN OLD.key = 'workspace_active_project'
              BEGIN SELECT RAISE(ABORT, 'injected failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    assert!(workspace_project_delete_impl(&db, &project.id).is_err());
    assert!(workspace_project_get_impl(&db, &project.id).is_ok());
}

/// 活跃项目由显式选择决定：A 的延迟模块保存不能覆盖用户后来选的 B。
#[test]
fn instance_save_never_overwrites_later_active_selection() {
    let db = Db::open_in_memory().unwrap();
    let a = create_project(&db, "A", "general");
    let b = create_project(&db, "B", "general");

    workspace_set_active_project_impl(&db, Some(b.id.clone())).unwrap();
    // A 的模块保存（例如切换项目前发出的请求，晚到）
    workspace_instance_save_impl(&db, &a.id, "items".into(), Some("{}".into())).unwrap();
    let active = db
        .get_setting("workspace_active_project")
        .unwrap()
        .and_then(|v| v.as_str().map(str::to_string));
    assert_eq!(active, Some(b.id.clone()));

    // 显式恢复到 A 之后再读，仍以显式选择为准。
    workspace_set_active_project_impl(&db, Some(a.id.clone())).unwrap();
    let active = db
        .get_setting("workspace_active_project")
        .unwrap()
        .and_then(|v| v.as_str().map(str::to_string));
    assert_eq!(active, Some(a.id));
}

#[test]
fn items_support_parent_cycle_guard_and_cascade_delete() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "事项", "ai_comic");
    let other = create_project(&db, "其他", "general");

    let root = workspace_item_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "第一集".into(),
        Some("storyboard".into()),
        Some("doing".into()),
        Some(1),
        None,
    )
    .unwrap();
    let child = workspace_item_save_impl(
        &db,
        None,
        project.id.clone(),
        Some(root.id.clone()),
        "镜头 1".into(),
        None,
        None,
        Some(0),
        Some(r#"{"shot":1}"#.into()),
    )
    .unwrap();
    assert_eq!(child.status, "todo");
    assert_eq!(child.parent_id.as_deref(), Some(root.id.as_str()));

    // 自身为父级
    assert!(workspace_item_save_impl(
        &db,
        Some(root.id.clone()),
        project.id.clone(),
        Some(root.id.clone()),
        "第一集".into(),
        None,
        None,
        None,
        None
    )
    .is_err());
    // 跨项目父级
    assert!(workspace_item_save_impl(
        &db,
        None,
        other.id.clone(),
        Some(root.id.clone()),
        "子项".into(),
        None,
        None,
        None,
        None
    )
    .is_err());
    // 循环：child → root，再把 root.parent 设为 child
    assert!(workspace_item_save_impl(
        &db,
        Some(root.id.clone()),
        project.id.clone(),
        Some(child.id.clone()),
        "第一集".into(),
        None,
        None,
        None,
        None
    )
    .is_err());
    // 非法状态
    assert!(workspace_item_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "坏状态".into(),
        None,
        Some("unknown".into()),
        None,
        None
    )
    .is_err());
    // 删除父级级联删除子级
    workspace_item_delete_impl(&db, &root.id).unwrap();
    assert!(workspace_item_list_impl(&db, &project.id)
        .unwrap()
        .is_empty());
}

/// 桌面共享事项保存必须在写事务内检查项目状态，不能只依赖仍然有效的事项 revision。
#[test]
fn checked_item_save_respects_archive_and_revision_across_shared_workspaces() {
    let db = Db::open_in_memory().unwrap();
    let unrelated = create_project(&db, "其他项目", "development");

    for &kind in PROJECT_KINDS {
        let project = create_project(&db, kind, kind);
        let save = |id, revision, title: &str, status: &str| {
            workspace_item_save_checked_impl(
                &db,
                id,
                project.id.clone(),
                None,
                title.into(),
                Some("stage".into()),
                Some(status.into()),
                Some(2),
                Some(r#"{"source":"ui"}"#.into()),
                revision,
            )
        };
        let original = save(None, None, "原事项", "todo").unwrap();
        let original_state = serde_json::to_value(&original).unwrap();

        // 归档只推动项目 revision，不会把已有事项 revision 悄悄重置。
        workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
        let archived = workspace_item_list_impl(&db, &project.id).unwrap();
        assert_eq!(archived.len(), 1, "{kind}");
        assert_eq!(serde_json::to_value(&archived[0]).unwrap(), original_state);

        // 确认旧窗口使用仍有效的CAS令牌也不能写，未带令牌的旧兼容路径同样拒绝。
        let forbidden = [
            save(None, None, "归档后创建", "todo"),
            save(
                Some(original.id.clone()),
                Some(original.revision),
                "迟到更新",
                "done",
            ),
            save(Some(original.id.clone()), None, "旧入口更新", "done"),
        ];
        for result in forbidden {
            assert!(
                matches!(result, Err(AppError::Validation(message)) if message.contains("项目已归档")),
                "{kind} archived write must be rejected"
            );
        }
        let retained = workspace_item_list_impl(&db, &project.id).unwrap();
        assert_eq!(retained.len(), 1, "{kind}");
        assert_eq!(serde_json::to_value(&retained[0]).unwrap(), original_state);

        // 归档某项目不影响仍有效的其他项目。
        let other = workspace_item_save_checked_impl(
            &db,
            None,
            unrelated.id.clone(),
            None,
            format!("{kind} active control"),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        assert_eq!(other.project_id, unrelated.id);

        workspace_project_set_status_impl(&db, &project.id, "active".into()).unwrap();
        let updated = save(
            Some(original.id.clone()),
            Some(original.revision),
            "恢复后更新",
            "done",
        )
        .unwrap();
        assert_eq!(updated.status, "done");
        assert_eq!(updated.revision, original.revision + 1);
        let stale = save(
            Some(original.id.clone()),
            Some(original.revision),
            "过期更新",
            "blocked",
        );
        assert!(matches!(stale, Err(AppError::Conflict(_))));
        let current = workspace_item_list_impl(&db, &project.id).unwrap();
        assert_eq!(current.len(), 1);
        assert_eq!(
            serde_json::to_value(&current[0]).unwrap(),
            serde_json::to_value(&updated).unwrap()
        );
        let created = save(None, None, "恢复后创建", "todo").unwrap();
        assert_eq!(created.project_id, project.id);
        assert_eq!(workspace_item_list_impl(&db, &project.id).unwrap().len(), 2);
    }
}

#[test]
fn task_links_require_existing_task_and_are_idempotent() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "关联", "development");
    assert!(workspace_task_link_add_impl(&db, &project.id, "missing").is_err());

    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t1', '任务一', ?1, ?1)",
            params![now],
        )?;
        Ok(())
    })
    .unwrap();

    workspace_task_link_add_impl(&db, &project.id, "t1").unwrap();
    workspace_task_link_add_impl(&db, &project.id, "t1").unwrap();
    let links = workspace_task_link_list_impl(&db, &project.id).unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].title, "任务一");

    workspace_task_unlink_impl(&db, &project.id, "t1").unwrap();
    assert!(workspace_task_link_list_impl(&db, &project.id)
        .unwrap()
        .is_empty());
    assert!(workspace_task_unlink_impl(&db, &project.id, "t1").is_err());
}

/// novel（创作工作台 A 阶段）：新增的小说类型复用既有项目/实例/事项/任务关联
/// 命令，不引入第二套 CRUD；同时锁定「非法类型仍拒绝、其他四种类型不受影响」。
#[test]
fn novel_project_supports_crud_status_instance_items_and_task_links() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "长篇小说", "novel");
    assert_eq!(project.kind, "novel");
    assert_eq!(project.status, "active");

    // 编辑：类型保持 novel，根目录与备注可保存（仍是同一个项目 ID）。
    let dir = temp_dir("novel");
    let root = dir.to_string_lossy().to_string();
    let updated = workspace_project_save_impl(
        &db,
        Some(project.id.clone()),
        "长篇小说（改）".into(),
        "novel".into(),
        Some(root.clone()),
        None,
        Some("科幻题材".into()),
    )
    .unwrap();
    assert_eq!(updated.id, project.id);
    assert_eq!(updated.kind, "novel");
    assert_eq!(updated.name, "长篇小说（改）");
    assert_eq!(updated.root_path, root);
    assert_eq!(updated.note, "科幻题材");

    // 设为当前工作空间项目；归档后从 active 列表消失，恢复后回来。
    workspace_set_active_project_impl(&db, Some(project.id.clone())).unwrap();
    workspace_project_set_status_impl(&db, &project.id, "archived".into()).unwrap();
    assert!(workspace_project_list_impl(&db, Some("active".into()))
        .unwrap()
        .is_empty());
    workspace_project_set_status_impl(&db, &project.id, "active".into()).unwrap();
    assert_eq!(
        workspace_project_list_impl(&db, Some("active".into()))
            .unwrap()
            .len(),
        1
    );

    // 窗口实例 + 写作事项：复用 workspace_instances / workspace_items。
    workspace_instance_save_impl(
          &db,
          &project.id,
          "items".into(),
          Some(
              r#"{"version":1,"moduleOrder":["items","overview"],"hiddenModules":[],"activeModule":"items"}"#
                  .into(),
          ),
      )
      .unwrap();
    let instance = workspace_instance_get_impl(&db, &project.id).unwrap();
    assert_eq!(instance.active_module, "items");

    let item = workspace_item_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "第一章".into(),
        Some("chapter".into()),
        Some("doing".into()),
        Some(0),
        Some(r#"{"words":0}"#.into()),
    )
    .unwrap();
    assert_eq!(item.stage, "chapter");
    assert_eq!(workspace_item_list_impl(&db, &project.id).unwrap().len(), 1);

    // 任务关联：复用既有 tasks 系统，只建弱引用。
    let now = now_iso();
    db.with_conn(|conn| {
          conn.execute(
              "INSERT INTO tasks (id, title, created_at, updated_at) VALUES ('t-novel', '写第一章', ?1, ?1)",
              params![now],
          )?;
          Ok(())
      })
      .unwrap();
    workspace_task_link_add_impl(&db, &project.id, "t-novel").unwrap();
    assert_eq!(
        workspace_task_link_list_impl(&db, &project.id)
            .unwrap()
            .len(),
        1
    );

    // 项目列表按 novel 返回类型，并带真实计数（不是前端拼的演示数据）。
    let listed = workspace_project_list_impl(&db, None).unwrap();
    assert!(listed.iter().any(|p| p.id == project.id
        && p.kind == "novel"
        && p.item_count == 1
        && p.task_link_count == 1));

    // 非法类型仍拒绝；其他四种类型仍可正常创建。
    assert!(workspace_project_save_impl(
        &db,
        None,
        "非法".into(),
        "music".into(),
        None,
        None,
        None
    )
    .is_err());
    for kind in ["development", "game", "ai_comic", "general"] {
        let p = create_project(&db, kind, kind);
        assert_eq!(p.kind, kind);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// B1（v58）：卷 → 章两级、正文原文保存、字数统计、项目隔离与级联删除。
#[test]
fn novel_chapters_support_volumes_content_autosave_and_cascade() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "长篇", "novel");
    let other = create_project(&db, "另一本", "novel");

    // 卷：新建自动排在末尾；重命名/排序可保存。
    let v1 = novel_volume_save_impl(&db, None, project.id.clone(), "第一卷".into(), None).unwrap();
    assert_eq!(v1.sort_order, 0);
    let v2 = novel_volume_save_impl(&db, None, project.id.clone(), "第二卷".into(), None).unwrap();
    assert_eq!(v2.sort_order, 1);
    let renamed = novel_volume_save_impl(
        &db,
        Some(v1.id.clone()),
        project.id.clone(),
        "卷一（改）".into(),
        Some(5),
    )
    .unwrap();
    assert_eq!(renamed.title, "卷一（改）");
    assert_eq!(renamed.sort_order, 5);
    assert_eq!(novel_volume_list_impl(&db, &project.id).unwrap().len(), 2);

    // 章：可挂在卷下，也可未分卷；列表不含正文。
    let c1 = novel_chapter_save_impl(
        &db,
        None,
        project.id.clone(),
        Some(v2.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    assert_eq!(c1.volume_id.as_deref(), Some(v2.id.as_str()));
    assert_eq!(c1.word_count, 0);
    let c2 = novel_chapter_save_impl(
        &db,
        None,
        project.id.clone(),
        None,
        "未分卷草稿".into(),
        None,
    )
    .unwrap();
    assert_eq!(c2.volume_id, None);
    assert_eq!(novel_chapter_list_impl(&db, &project.id).unwrap().len(), 2);

    // 正文：保留首尾空白与换行，字数按非空白字符；读取与写入一致。
    let raw = "  第一章\n开局。\n\n  结尾  ";
    let saved = novel_chapter_save_content_impl(&db, &c1.id, raw.to_string()).unwrap();
    assert_eq!(saved.word_count, 8); // 第一章开局。结尾 = 8 个非空白字符
    let got = novel_chapter_get_impl(&db, &c1.id).unwrap();
    assert_eq!(got.content, raw);
    assert_eq!(got.summary.word_count, 8);

    // 8 MiB 上限：超出即拒绝，且不清空既有正文。
    let too_long = "a".repeat(MAX_CHAPTER_CONTENT_BYTES + 1);
    assert!(novel_chapter_save_content_impl(&db, &c2.id, too_long).is_err());
    assert_eq!(novel_chapter_get_impl(&db, &c2.id).unwrap().content, "");

    // 元信息更新（改名 + 移到另一卷）不覆盖正文。
    let moved = novel_chapter_save_impl(
        &db,
        Some(c1.id.clone()),
        project.id.clone(),
        Some(v1.id.clone()),
        "第一章（改）".into(),
        Some(3),
    )
    .unwrap();
    assert_eq!(moved.title, "第一章（改）");
    assert_eq!(moved.volume_id.as_deref(), Some(v1.id.as_str()));
    assert_eq!(novel_chapter_get_impl(&db, &c1.id).unwrap().content, raw);

    // 跨项目引用卷必须拒绝；另一项目看不到本项目的卷/章。
    assert!(novel_chapter_save_impl(
        &db,
        None,
        other.id.clone(),
        Some(v1.id.clone()),
        "越界".into(),
        None,
    )
    .is_err());
    assert!(novel_volume_list_impl(&db, &other.id).unwrap().is_empty());
    assert!(novel_chapter_list_impl(&db, &other.id).unwrap().is_empty());

    // 删除卷级联删除其章节；删除项目级联删除剩余卷/章，且无外键违例。
    novel_volume_delete_impl(&db, &v1.id).unwrap();
    assert!(novel_chapter_get_impl(&db, &c1.id).is_err());
    assert_eq!(novel_chapter_list_impl(&db, &project.id).unwrap().len(), 1);
    workspace_project_delete_impl(&db, &project.id).unwrap();
    assert!(novel_volume_list_impl(&db, &project.id).is_err());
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

/// v116：正文自动保存冲突检测。
#[test]
fn chapter_content_save_detects_conflict_and_backfills_legacy_hash() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "冲突检测", "novel");
    let chapter =
        novel_chapter_save_impl(&db, None, project.id.clone(), None, "第一章".into(), None)
            .unwrap();
    // 新建章节的摘要即带空正文哈希。
    assert_eq!(
        chapter.content_sha256.as_deref(),
        Some(content_sha256("").as_str())
    );

    // 正常保存：传入读取到的哈希，写入成功并更新哈希。
    let first = novel_chapter_save_content_checked_impl(
        &db,
        &chapter.id,
        "第一版".into(),
        Some(content_sha256("")),
    )
    .unwrap();
    let first_hash = first.content_sha256.clone().unwrap();
    assert_eq!(first_hash, content_sha256("第一版"));
    assert_eq!(first.word_count, 3);

    // 未传 expectedSha256：旧前端行为不变，无条件保存。
    let second = novel_chapter_save_content_impl(&db, &chapter.id, "第二版".into()).unwrap();
    let second_hash = second.content_sha256.clone().unwrap();

    // 用过期哈希保存：返回 content_conflict，正文不被覆盖。
    let err = novel_chapter_save_content_checked_impl(
        &db,
        &chapter.id,
        "被覆盖的正文".into(),
        Some(first_hash),
    )
    .unwrap_err();
    assert!(matches!(err, AppError::Conflict(_)), "{err:?}");
    assert!(err.to_string().contains("content_conflict"));
    assert_eq!(
        novel_chapter_get_impl(&db, &chapter.id).unwrap().content,
        "第二版"
    );

    // 使用最新哈希：保存成功；读取正文返回新哈希。
    let third = novel_chapter_save_content_checked_impl(
        &db,
        &chapter.id,
        "第三版".into(),
        Some(second_hash.to_uppercase()),
    )
    .unwrap();
    assert_eq!(
        third.content_sha256.as_deref(),
        Some(content_sha256("第三版").as_str())
    );
    let got = novel_chapter_get_impl(&db, &chapter.id).unwrap();
    assert_eq!(
        got.summary.content_sha256.as_deref(),
        Some(content_sha256("第三版").as_str())
    );

    // 空正文：哈希为 SHA-256("")，字数 0。
    let empty = novel_chapter_save_content_checked_impl(
        &db,
        &chapter.id,
        String::new(),
        Some(content_sha256("第三版")),
    )
    .unwrap();
    assert_eq!(empty.word_count, 0);
    assert_eq!(
        empty.content_sha256.as_deref(),
        Some(content_sha256("").as_str())
    );

    // 旧行（无哈希列值）：读取时即时计算，可直接用于冲突检测。
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order,
                created_at, updated_at)
               VALUES ('legacy-hash-row', ?1, NULL, '旧章', '旧正文', 3, 0, ?2, ?2)",
            params![project.id, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let legacy = novel_chapter_get_impl(&db, "legacy-hash-row").unwrap();
    assert_eq!(
        legacy.summary.content_sha256.as_deref(),
        Some(content_sha256("旧正文").as_str())
    );
    novel_chapter_save_content_checked_impl(
        &db,
        "legacy-hash-row",
        "改后正文".into(),
        legacy.summary.content_sha256.clone(),
    )
    .unwrap();
    let stored: Option<String> = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT content_sha256 FROM novel_chapters WHERE id = 'legacy-hash-row'",
                [],
                |row| row.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(stored.as_deref(), Some(content_sha256("改后正文").as_str()));
}

/// v116：章节列表超过防御性上限时返回 truncated，卷列表恒为 false。
#[test]
fn chapter_list_reports_truncation_instead_of_silent_drop() {
    let db = Db::open_in_memory().unwrap();
    let project = create_project(&db, "超长列表", "novel");
    db.with_conn(|conn| {
        conn.execute(
            "WITH RECURSIVE seq(n) AS (
                 SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 5001
               )
               INSERT INTO novel_chapters
                 (id, project_id, volume_id, title, content, word_count, sort_order,
                  created_at, updated_at)
               SELECT 'bulk-' || n, ?1, NULL, '章' || n, '', 0, n, 'now', 'now' FROM seq",
            params![project.id],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    let (rows, truncated) = novel_chapter_list_checked_impl(&db, &project.id).unwrap();
    assert_eq!(rows.len(), MAX_NOVEL_CHAPTER_ROWS as usize);
    assert!(truncated, "超过上限必须显式标记 truncated");
    assert_eq!(novel_volume_list_impl(&db, &project.id).unwrap().len(), 0);
}

/// B1 第二轮：小说专用命令必须校验项目类型与状态；归档只读但可读。
#[test]
fn novel_commands_enforce_kind_and_archived_read_only() {
    let db = Db::open_in_memory().unwrap();
    let novel = create_project(&db, "小说", "novel");
    let v1 = novel_volume_save_impl(&db, None, novel.id.clone(), "第一卷".into(), None).unwrap();
    let c1 = novel_chapter_save_impl(
        &db,
        None,
        novel.id.clone(),
        Some(v1.id.clone()),
        "第一章".into(),
        None,
    )
    .unwrap();
    novel_chapter_save_content_impl(&db, &c1.id, "可读正文".into()).unwrap();

    // 非小说项目：读写一律拒绝（不能借小说命令读到/写入任何卷章数据）。
    for kind in ["game", "development", "general", "ai_comic"] {
        let p = create_project(&db, kind, kind);
        assert!(
            novel_volume_list_impl(&db, &p.id).is_err(),
            "{kind} 不应读取小说卷"
        );
        assert!(
            novel_chapter_list_impl(&db, &p.id).is_err(),
            "{kind} 不应读取小说章"
        );
        assert!(
            novel_volume_save_impl(&db, None, p.id.clone(), "偷渡卷".into(), None).is_err(),
            "{kind} 不应新建小说卷"
        );
        assert!(
            novel_chapter_save_impl(&db, None, p.id.clone(), None, "偷渡章".into(), None).is_err(),
            "{kind} 不应新建小说章"
        );
    }

    // 直接构造一条挂在 general 项目下的“历史脏数据”，get 必须在读取正文前拒绝。
    let general = create_project(&db, "通用", "general");
    let now = now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_chapters
               (id, project_id, volume_id, title, content, word_count, sort_order,
                created_at, updated_at)
               VALUES ('legacy-general', ?1, NULL, '旧章', '不应读出', 4, 0, ?2, ?2)",
            params![general.id, now],
        )?;
        Ok::<_, AppError>(())
    })
    .unwrap();
    assert!(novel_chapter_get_impl(&db, "legacy-general").is_err());
    assert!(novel_chapter_save_content_impl(&db, "legacy-general", "改写".into()).is_err());
    assert!(novel_chapter_delete_impl(&db, "legacy-general").is_err());

    // 归档：读取允许，所有写入拒绝。
    workspace_project_set_status_impl(&db, &novel.id, "archived".into()).unwrap();
    assert_eq!(novel_volume_list_impl(&db, &novel.id).unwrap().len(), 1);
    assert_eq!(novel_chapter_list_impl(&db, &novel.id).unwrap().len(), 1);
    assert_eq!(
        novel_chapter_get_impl(&db, &c1.id).unwrap().content,
        "可读正文"
    );
    assert!(novel_volume_save_impl(
        &db,
        Some(v1.id.clone()),
        novel.id.clone(),
        "改名".into(),
        None
    )
    .is_err());
    assert!(novel_volume_delete_impl(&db, &v1.id).is_err());
    assert!(novel_chapter_save_impl(
        &db,
        Some(c1.id.clone()),
        novel.id.clone(),
        Some(v1.id.clone()),
        "改名".into(),
        None
    )
    .is_err());
    assert!(novel_chapter_save_content_impl(&db, &c1.id, "归档改写".into()).is_err());
    assert!(novel_chapter_delete_impl(&db, &c1.id).is_err());
    assert_eq!(
        novel_chapter_get_impl(&db, &c1.id).unwrap().content,
        "可读正文"
    );

    // 恢复 active 后可正常编辑。
    workspace_project_set_status_impl(&db, &novel.id, "active".into()).unwrap();
    novel_chapter_save_content_impl(&db, &c1.id, "恢复后正文".into()).unwrap();
    assert_eq!(
        novel_chapter_get_impl(&db, &c1.id).unwrap().content,
        "恢复后正文"
    );
    novel_volume_delete_impl(&db, &v1.id).unwrap();
    assert!(novel_chapter_get_impl(&db, &c1.id).is_err());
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
