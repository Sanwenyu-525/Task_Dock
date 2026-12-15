use super::*;

fn seed(db: &Db, name: &str) -> (String, String) {
    let project =
        workspace_project_save_impl(db, None, name.into(), "novel".into(), None, None, None)
            .unwrap();
    let chapter =
        novel_chapter_save_impl(db, None, project.id.clone(), None, "第一章".into(), None).unwrap();
    (project.id, chapter.id)
}

fn goal(db: &Db, id: &str) -> (Option<i64>, i64) {
    let chapter = novel_chapter_get_impl(db, id).unwrap();
    (chapter.summary.target_words, chapter.summary.goal_revision)
}

#[test]
fn chapter_goal_is_independent_of_body_and_rejects_stale_values_after_clear() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "本章目标");
    assert_eq!(goal(&db, &chapter), (None, 0));
    let before = novel_chapter_get_impl(&db, &chapter).unwrap();
    let saved = novel_chapter_goal_save_impl(&db, &project, &chapter, 3000, 0).unwrap();
    assert_eq!((saved.target_words, saved.goal_revision), (Some(3000), 1));
    assert_eq!(saved.content_sha256, before.summary.content_sha256);
    assert_eq!(saved.updated_at, before.summary.updated_at);
    let serialized = serde_json::to_value(&saved).unwrap();
    assert_eq!(serialized["targetWords"], 3000);
    assert_eq!(serialized["goalRevision"], 1);

    let body = novel_chapter_save_content_impl(&db, &chapter, "  正文🌊\n".into()).unwrap();
    assert_eq!((body.target_words, body.goal_revision), (Some(3000), 1));
    assert!(matches!(
        novel_chapter_goal_save_impl(&db, &project, &chapter, 4000, 0),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(goal(&db, &chapter), (Some(3000), 1));
    let unchanged = novel_chapter_goal_save_impl(&db, &project, &chapter, 3000, 1).unwrap();
    assert_eq!(unchanged.goal_revision, 1);
    novel_chapter_goal_save_impl(&db, &project, &chapter, 0, 1).unwrap();
    assert_eq!(goal(&db, &chapter), (None, 2));
    assert!(matches!(
        novel_chapter_goal_save_impl(&db, &project, &chapter, 2000, 0),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        novel_chapter_goal_save_impl(&db, &project, &chapter, 0, 1),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(
        novel_chapter_get_impl(&db, &chapter).unwrap().content,
        "  正文🌊\n"
    );
    let list = novel_chapter_list_impl(&db, &project).unwrap();
    assert_eq!((list[0].target_words, list[0].goal_revision), (None, 2));
}

#[test]
fn chapter_goal_enforces_range_project_scope_and_archived_readonly() {
    let db = Db::open_in_memory().unwrap();
    let (project, chapter) = seed(&db, "目标边界");
    let (other, _) = seed(&db, "另一本书");
    for invalid in [-1, MAX_CHAPTER_TARGET_WORDS + 1] {
        assert!(matches!(
            novel_chapter_goal_save_impl(&db, &project, &chapter, invalid, 0),
            Err(AppError::Validation(_))
        ));
    }
    assert!(matches!(
        novel_chapter_goal_save_impl(&db, &project, &chapter, 1, -1),
        Err(AppError::Validation(_))
    ));
    for inaccessible in [&chapter, "不存在"] {
        assert!(matches!(
            novel_chapter_goal_save_impl(&db, &other, inaccessible, 1, 0),
            Err(AppError::NotFound(_))
        ));
    }
    assert_eq!(goal(&db, &chapter), (None, 0));
    novel_chapter_goal_save_impl(&db, &project, &chapter, MAX_CHAPTER_TARGET_WORDS, 0).unwrap();
    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    assert!(novel_chapter_goal_save_impl(&db, &project, &chapter, 0, 1).is_err());
    assert_eq!(goal(&db, &chapter), (Some(MAX_CHAPTER_TARGET_WORDS), 1));
}

#[test]
fn chapter_goal_two_connections_reject_stale_writer_and_survive_reopen() {
    let root = std::env::temp_dir().join(format!("td-chapter-goal-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let path = root.join("goal.db");
    let first = Db::open(&path).unwrap();
    let (project, chapter) = seed(&first, "多窗口目标");
    let second = Db::open(&path).unwrap();
    let stale = novel_chapter_get_impl(&second, &chapter)
        .unwrap()
        .summary
        .goal_revision;
    novel_chapter_goal_save_impl(&first, &project, &chapter, 3000, stale).unwrap();
    assert!(matches!(
        novel_chapter_goal_save_impl(&second, &project, &chapter, 4000, stale),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(goal(&second, &chapter), (Some(3000), 1));
    drop(first);
    drop(second);
    let reopened = Db::open(&path).unwrap();
    assert_eq!(goal(&reopened, &chapter), (Some(3000), 1));
    drop(reopened);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn chapter_goal_preserves_merged_source_and_keeps_target_goal() {
    let db = Db::open_in_memory().unwrap();
    let (project, target) = seed(&db, "合章目标");
    let source = novel_chapter_save_impl(&db, None, project.clone(), None, "来源章".into(), None)
        .unwrap()
        .id;
    novel_chapter_save_content_impl(&db, &target, "目标稿".into()).unwrap();
    novel_chapter_save_content_impl(&db, &source, "来源稿".into()).unwrap();
    novel_chapter_goal_save_impl(&db, &project, &target, 3000, 0).unwrap();
    novel_chapter_goal_save_impl(&db, &project, &source, 2000, 0).unwrap();
    let input = chapter_merge::NovelChapterMergeInput {
        target_chapter_id: target.clone(),
        source_chapter_id: source.clone(),
    };
    let preview =
        chapter_merge::novel_chapter_merge_preview_impl(&db, &project, input.clone()).unwrap();
    chapter_merge::novel_chapter_merge_apply_impl(&db, &project, input, &preview.preview_hash)
        .unwrap();
    assert!(matches!(
        novel_chapter_goal_save_impl(&db, &project, &source, 0, 1),
        Err(AppError::NotFound(_))
    ));
    assert_eq!(goal(&db, &source), (Some(2000), 1));
    assert_eq!(goal(&db, &target), (Some(3000), 1));
    novel_chapter_goal_save_impl(&db, &project, &target, 5000, 1).unwrap();
    assert_eq!(goal(&db, &target), (Some(5000), 2));
}

#[test]
fn chapter_goal_migration_preserves_old_rows_and_expands_existing_active_view() {
    let conn = Connection::open_in_memory().unwrap();
    let migrations = crate::db::MIGRATIONS.as_slice();
    let previous: Vec<_> = migrations
        .iter()
        .copied()
        .filter(|(v, _)| *v <= 156)
        .collect();
    crate::db::apply_migrations(&conn, 0, &previous).unwrap();
    conn.execute_batch(
        "INSERT INTO workspace_projects(id,name,kind,created_at,updated_at)
           VALUES('old-book','旧书','novel','before','before');
         INSERT INTO novel_chapters(id,project_id,title,content,word_count,created_at,updated_at)
           VALUES('old','old-book','旧章','原稿',2,'before','before');",
    )
    .unwrap();
    let current: Vec<_> = migrations
        .iter()
        .copied()
        .filter(|(v, _)| *v <= 158)
        .collect();
    crate::db::apply_migrations(&conn, 156, &current).unwrap();
    assert_eq!(
        conn.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
            .unwrap(),
        158
    );
    let row = conn.query_row(
        "SELECT content,word_count,target_words,goal_revision FROM novel_active_chapters WHERE id='old'",
        [],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<i64>>(2)?, r.get::<_, i64>(3)?)),
    ).unwrap();
    assert_eq!(row, ("原稿".into(), 2, None, 0));
    assert!(conn
        .execute("UPDATE novel_chapters SET target_words=0", [])
        .is_err());
    assert!(conn
        .execute("UPDATE novel_chapters SET goal_revision=-1", [])
        .is_err());
}
