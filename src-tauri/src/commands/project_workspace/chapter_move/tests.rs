use super::*;

mod associations;

fn fixture() -> (Db, String, String, String) {
    let db = Db::open_in_memory().unwrap();
    let project = workspace_project_save_impl(
        &db,
        None,
        "移动测试".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let a = novel_volume_save_impl(&db, None, project.clone(), "卷甲".into(), None)
        .unwrap()
        .id;
    let b = novel_volume_save_impl(&db, None, project.clone(), "卷乙".into(), None)
        .unwrap()
        .id;
    (db, project, a, b)
}

fn chapter(db: &Db, project: &str, volume: Option<&str>, title: &str, order: i64) -> String {
    let row = novel_chapter_save_impl(
        db,
        None,
        project.into(),
        volume.map(str::to_string),
        title.into(),
        Some(order),
    )
    .unwrap();
    novel_chapter_save_content_impl(db, &row.id, format!("  {title} 正文\n\n")).unwrap();
    row.id
}

fn input(
    chapter: &str,
    volume: Option<&str>,
    placement: NovelChapterMovePlacement,
) -> NovelChapterMoveInput {
    NovelChapterMoveInput {
        chapter_id: chapter.into(),
        destination_volume_id: volume.map(str::to_string),
        placement,
    }
}

fn apply(db: &Db, project: &str, input: NovelChapterMoveInput) -> NovelChapterMoveResult {
    let preview = novel_chapter_move_preview_impl(db, project, input.clone()).unwrap();
    novel_chapter_move_apply_impl(db, project, input, &preview.preview_hash).unwrap()
}

fn bucket(db: &Db, project: &str, volume: Option<&str>) -> Vec<String> {
    db.with_read(|conn| {
        Ok(read_bucket(conn, project, volume)?
            .into_iter()
            .map(|row| row.id)
            .collect())
    })
    .unwrap()
}

fn version(db: &Db, kind: &str, id: &str, at: &str) -> i64 {
    db.with_read(|conn| Ok(revision::read_revision_snapshot(conn, kind, id, at)?.revision))
        .unwrap()
}

#[test]
fn same_volume_reorder_is_atomic_and_keeps_body_save_time_and_noop_version() {
    let (db, project, a, _) = fixture();
    let first = chapter(&db, &project, Some(&a), "甲", 0);
    let moving = chapter(&db, &project, Some(&a), "乙", 0);
    let last = chapter(&db, &project, Some(&a), "丙", 20);
    // 相同排序和时间按 ID 稳定破平，读取口径与实际目录一致。
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET sort_order=10,created_at='2026-01-01' WHERE id IN (?1,?2)",
            params![first, moving],
        )?;
        Ok(())
    })
    .unwrap();
    let before = novel_chapter_get_impl(&db, &moving).unwrap();
    let old_version = version(&db, "novel.chapter", &moving, &before.summary.updated_at);
    let current = bucket(&db, &project, Some(&a));
    let request = input(
        &moving,
        Some(&a),
        NovelChapterMovePlacement::After {
            chapter_id: last.clone(),
        },
    );
    let preview = novel_chapter_move_preview_impl(&db, &project, request.clone()).unwrap();
    let result =
        novel_chapter_move_apply_impl(&db, &project, request, &preview.preview_hash).unwrap();
    assert_eq!(result.chapter.id, moving);
    assert_eq!(result.placements.len(), 3);
    assert_eq!(
        bucket(&db, &project, Some(&a)),
        vec![
            current
                .into_iter()
                .find(|id| id != &moving && id != &last)
                .unwrap(),
            last,
            moving.clone()
        ]
    );
    let after = novel_chapter_get_impl(&db, &moving).unwrap();
    assert_eq!(before.content, after.content);
    assert_eq!(before.summary.updated_at, after.summary.updated_at);
    assert_eq!(before.summary.content_sha256, after.summary.content_sha256);
    assert_eq!(
        version(&db, "novel.chapter", &moving, &after.summary.updated_at),
        old_version + if preview.changed { 1 } else { 0 }
    );
    let noop = input(&moving, Some(&a), NovelChapterMovePlacement::End {});
    let preview = novel_chapter_move_preview_impl(&db, &project, noop.clone()).unwrap();
    assert!(!preview.changed);
    let before_version = version(&db, "novel.chapter", &moving, &after.summary.updated_at);
    novel_chapter_move_apply_impl(&db, &project, noop, &preview.preview_hash).unwrap();
    assert_eq!(
        version(&db, "novel.chapter", &moving, &after.summary.updated_at),
        before_version
    );
}

#[test]
fn cross_volume_and_unfiled_moves_return_complete_source_and_destination_placements() {
    let (db, project, a, b) = fixture();
    let moving = chapter(&db, &project, Some(&a), "移动章", 5);
    let source_last = chapter(&db, &project, Some(&a), "源末章", 10);
    let target_first = chapter(&db, &project, Some(&b), "目标首章", -1);
    let target_last = chapter(&db, &project, Some(&b), "目标末章", 50);
    let before = novel_chapter_get_impl(&db, &moving).unwrap();
    let request = input(
        &moving,
        Some(&b),
        NovelChapterMovePlacement::After {
            chapter_id: target_first.clone(),
        },
    );
    let preview = novel_chapter_move_preview_impl(&db, &project, request.clone()).unwrap();
    assert_eq!(preview.from.position, 1);
    assert_eq!(preview.from.next_title.as_deref(), Some("源末章"));
    assert_eq!(preview.to.position, 2);
    assert_eq!(preview.to.previous_title.as_deref(), Some("目标首章"));
    assert_eq!(preview.to.next_title.as_deref(), Some("目标末章"));
    let result =
        novel_chapter_move_apply_impl(&db, &project, request.clone(), &preview.preview_hash)
            .unwrap();
    assert_eq!(result.placements.len(), 4);
    assert_eq!(bucket(&db, &project, Some(&a)), vec![source_last]);
    assert_eq!(
        bucket(&db, &project, Some(&b)),
        vec![target_first, moving.clone(), target_last]
    );
    assert!(matches!(
        novel_chapter_move_apply_impl(&db, &project, request, &preview.preview_hash),
        Err(AppError::Conflict(_))
    ));
    let unfile = input(&moving, None, NovelChapterMovePlacement::End {});
    let preview = novel_chapter_move_preview_impl(&db, &project, unfile.clone()).unwrap();
    assert_eq!(preview.to.volume_title, "未分卷");
    let result =
        novel_chapter_move_apply_impl(&db, &project, unfile, &preview.preview_hash).unwrap();
    assert!(result.chapter.volume_id.is_none());
    assert_eq!(bucket(&db, &project, None), vec![moving.clone()]);
    assert_eq!(
        novel_chapter_get_impl(&db, &moving).unwrap().content,
        before.content
    );
    assert_eq!(result.chapter.updated_at, before.summary.updated_at);
}

#[test]
fn stale_confirmation_rejects_directory_association_and_same_time_revision_changes() {
    let (db, project, a, b) = fixture();
    let moving = chapter(&db, &project, Some(&a), "移动章", 0);
    let request = input(&moving, Some(&b), NovelChapterMovePlacement::End {});
    let preview = novel_chapter_move_preview_impl(&db, &project, request.clone()).unwrap();
    chapter(&db, &project, Some(&b), "新增目标章", 0);
    assert!(matches!(
        novel_chapter_move_apply_impl(&db, &project, request.clone(), &preview.preview_hash),
        Err(AppError::Conflict(_))
    ));
    let preview = novel_chapter_move_preview_impl(&db, &project, request.clone()).unwrap();
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_outline_nodes(id,project_id,node_kind,title,target_chapter_id,created_at,updated_at)
            VALUES('new-outline',?1,'chapter_ref','新增章纲',?2,'t','t')", params![project,moving])?;
        Ok(())
    }).unwrap();
    assert!(matches!(
        novel_chapter_move_apply_impl(&db, &project, request.clone(), &preview.preview_hash),
        Err(AppError::Conflict(_))
    ));
    let preview = novel_chapter_move_preview_impl(&db, &project, request.clone()).unwrap();
    db.with_transaction(|conn| {
        let row = read_chapter_summary_in_project(conn, &project, &moving)?;
        revision::note_ui_write(
            conn,
            "novel.chapter",
            &moving,
            &row.updated_at,
            &row.updated_at,
        )?;
        Ok(())
    })
    .unwrap();
    assert!(matches!(
        novel_chapter_move_apply_impl(&db, &project, request, &preview.preview_hash),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(bucket(&db, &project, Some(&a)), vec![moving]);
}

#[test]
fn project_archive_and_invalid_anchor_cannot_move_chapters() {
    let (db, project, a, b) = fixture();
    let moving = chapter(&db, &project, Some(&a), "本项目章", 0);
    let anchor = chapter(&db, &project, Some(&a), "错误目标卷章", 1);
    let other =
        workspace_project_save_impl(&db, None, "另一书".into(), "novel".into(), None, None, None)
            .unwrap()
            .id;
    let foreign_volume = novel_volume_save_impl(&db, None, other.clone(), "外卷".into(), None)
        .unwrap()
        .id;
    let foreign_chapter = chapter(&db, &other, Some(&foreign_volume), "外章", 0);
    for bad in [
        input(
            &moving,
            Some(&b),
            NovelChapterMovePlacement::Before { chapter_id: anchor },
        ),
        input(
            &moving,
            Some(&b),
            NovelChapterMovePlacement::Before {
                chapter_id: foreign_chapter.clone(),
            },
        ),
        input(
            &moving,
            Some(&a),
            NovelChapterMovePlacement::After {
                chapter_id: moving.clone(),
            },
        ),
        input(
            &moving,
            Some(&foreign_volume),
            NovelChapterMovePlacement::End {},
        ),
        input(
            &foreign_chapter,
            Some(&b),
            NovelChapterMovePlacement::End {},
        ),
        input(
            &moving,
            Some(&b),
            NovelChapterMovePlacement::Before {
                chapter_id: "missing".into(),
            },
        ),
    ] {
        assert!(novel_chapter_move_preview_impl(&db, &project, bad).is_err());
    }
    let request = input(&moving, Some(&b), NovelChapterMovePlacement::Start {});
    let preview = novel_chapter_move_preview_impl(&db, &project, request.clone()).unwrap();
    workspace_project_set_status_impl(&db, &project, "archived".into()).unwrap();
    assert!(
        novel_chapter_move_apply_impl(&db, &project, request.clone(), &preview.preview_hash)
            .is_err()
    );
    assert!(novel_chapter_move_preview_impl(&db, &project, request).is_err());
    assert!(serde_json::from_value::<NovelChapterMoveInput>(
        json!({"chapterId":moving,"placement":{"kind":"end"}})
    )
    .is_err());
    assert!(serde_json::from_value::<NovelChapterMoveInput>(json!({"chapterId":moving,"destinationVolumeId":null,"placement":{"kind":"start","chapterId":"unused"}})).is_err());
}
