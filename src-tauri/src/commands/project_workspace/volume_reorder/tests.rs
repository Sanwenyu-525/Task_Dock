use super::*;

mod guards;
mod history;

fn fixture() -> (Db, String, Vec<String>) {
    let db = Db::open_in_memory().unwrap();
    let project = workspace_project_save_impl(
        &db,
        None,
        "整卷排序测试".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let volumes = ["卷甲", "卷乙", "卷丙", "空卷丁"]
        .iter()
        .enumerate()
        .map(|(index, title)| {
            novel_volume_save_impl(
                &db,
                None,
                project.clone(),
                (*title).into(),
                Some(index as i64),
            )
            .unwrap()
            .id
        })
        .collect();
    (db, project, volumes)
}

fn chapter(db: &Db, project: &str, volume: Option<&str>, title: &str) -> String {
    let row = novel_chapter_save_impl(
        db,
        None,
        project.into(),
        volume.map(str::to_string),
        title.into(),
        None,
    )
    .unwrap();
    novel_chapter_save_content_impl(db, &row.id, format!("  {title} 正文\n\n")).unwrap();
    row.id
}

fn input(
    volume: &str,
    anchor: &str,
    placement: NovelVolumeReorderPlacement,
) -> NovelVolumeReorderInput {
    NovelVolumeReorderInput {
        volume_id: volume.into(),
        anchor_volume_id: anchor.into(),
        placement,
    }
}

fn apply(db: &Db, project: &str, input: NovelVolumeReorderInput) -> NovelVolumeList {
    let preview = novel_volume_reorder_preview_impl(db, project, input.clone()).unwrap();
    novel_volume_reorder_apply_impl(db, project, input, &preview.preview_hash).unwrap()
}

fn ids(db: &Db, project: &str) -> Vec<String> {
    novel_volume_list_impl(db, project)
        .unwrap()
        .into_iter()
        .map(|v| v.id)
        .collect()
}

fn version(db: &Db, kind: &str, id: &str, at: &str) -> i64 {
    db.with_read(|conn| Ok(revision::read_revision_snapshot(conn, kind, id, at)?.revision))
        .unwrap()
}

fn rows(db: &Db, sql: &str) -> serde_json::Value {
    use rusqlite::types::ValueRef;
    db.with_read(|conn| {
        let mut stmt = conn.prepare(sql)?;
        let columns = stmt.column_count();
        let rows = stmt
            .query_map([], |row| {
                (0..columns)
                    .map(|column| {
                        Ok(match row.get_ref(column)? {
                            ValueRef::Null => serde_json::Value::Null,
                            ValueRef::Integer(v) => json!(v),
                            ValueRef::Real(v) => json!(v),
                            ValueRef::Text(v) => json!(String::from_utf8_lossy(v)),
                            ValueRef::Blob(v) => json!(v),
                        })
                    })
                    .collect::<rusqlite::Result<Vec<_>>>()
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!(rows))
    })
    .unwrap()
}

fn state(db: &Db) -> serde_json::Value {
    json!({
        "volumes": rows(db, "SELECT * FROM novel_volumes ORDER BY id"),
        "chapters": rows(db, "SELECT * FROM novel_chapters ORDER BY id"),
        "versions": rows(db, "SELECT * FROM agent_resource_revisions ORDER BY resource_kind,resource_id"),
        "exports": rows(db, "SELECT * FROM novel_exports ORDER BY id"),
        "exportChapters": rows(db, "SELECT * FROM novel_export_chapters ORDER BY export_id,position"),
    })
}

#[test]
fn reorder_returns_full_authoritative_directory_and_preserves_chapter_resources() {
    let (db, project, v) = fixture();
    let chapter_id = chapter(&db, &project, Some(&v[0]), "正文原样保留");
    let unfiled = chapter(&db, &project, None, "未分卷章");
    let chapters_before = rows(&db, "SELECT * FROM novel_chapters ORDER BY id");
    let volumes_before = novel_volume_list_impl(&db, &project).unwrap();
    let chapter_before = novel_chapter_get_impl(&db, &chapter_id).unwrap();
    let chapter_version = version(
        &db,
        "novel.chapter",
        &chapter_id,
        &chapter_before.summary.updated_at,
    );
    let request = input(&v[2], &v[0], NovelVolumeReorderPlacement::Before);
    let preview = novel_volume_reorder_preview_impl(&db, &project, request.clone()).unwrap();
    assert_eq!(preview.volume_title, "卷丙");
    assert_eq!((preview.from.position, preview.to.position), (3, 1));
    assert_eq!(preview.from.previous_title.as_deref(), Some("卷乙"));
    assert_eq!(preview.from.next_title.as_deref(), Some("空卷丁"));
    assert_eq!(preview.to.previous_title, None);
    assert_eq!(preview.to.next_title.as_deref(), Some("卷甲"));
    let result =
        novel_volume_reorder_apply_impl(&db, &project, request, &preview.preview_hash).unwrap();
    assert_eq!(
        result.volumes.iter().map(|v| &v.id).collect::<Vec<_>>(),
        vec![&v[2], &v[0], &v[1], &v[3]]
    );
    assert_eq!(
        result
            .volumes
            .iter()
            .map(|v| v.sort_order)
            .collect::<Vec<_>>(),
        vec![0, 1, 2, 3]
    );
    for before in volumes_before {
        let after = result.volumes.iter().find(|v| v.id == before.id).unwrap();
        assert_eq!(
            (&before.title, &before.created_at, &before.updated_at),
            (&after.title, &after.created_at, &after.updated_at)
        );
        assert_eq!(
            version(&db, "novel.volume", &before.id, &after.updated_at),
            i64::from(before.sort_order != after.sort_order)
        );
    }
    assert_eq!(
        rows(&db, "SELECT * FROM novel_chapters ORDER BY id"),
        chapters_before
    );
    assert_eq!(
        version(
            &db,
            "novel.chapter",
            &chapter_id,
            &chapter_before.summary.updated_at
        ),
        chapter_version
    );
    assert!(novel_chapter_get_impl(&db, &unfiled)
        .unwrap()
        .summary
        .volume_id
        .is_none());
    apply(
        &db,
        &project,
        input(&v[2], &v[3], NovelVolumeReorderPlacement::After),
    );
    assert_eq!(
        ids(&db, &project),
        vec![v[0].clone(), v[1].clone(), v[3].clone(), v[2].clone()]
    );
}

#[test]
fn preview_cancel_and_adjacent_noop_do_not_write_or_normalize_sparse_orders() {
    let (db, project, v) = fixture();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_volumes SET sort_order=sort_order*20-50 WHERE project_id=?1",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    let before = state(&db);
    let preview = novel_volume_reorder_preview_impl(
        &db,
        &project,
        input(&v[0], &v[3], NovelVolumeReorderPlacement::After),
    )
    .unwrap();
    assert!(preview.changed);
    assert_eq!(state(&db), before);
    for request in [
        input(&v[0], &v[1], NovelVolumeReorderPlacement::Before),
        input(&v[1], &v[0], NovelVolumeReorderPlacement::After),
    ] {
        let preview = novel_volume_reorder_preview_impl(&db, &project, request.clone()).unwrap();
        assert!(!preview.changed);
        assert_eq!(
            (preview.affected_volumes, preview.affected_chapters),
            (0, 0)
        );
        novel_volume_reorder_apply_impl(&db, &project, request, &preview.preview_hash).unwrap();
        assert_eq!(state(&db), before);
    }
}

#[test]
fn equal_sort_and_creation_time_use_same_id_tiebreak_as_existing_directory() {
    let (db, project, _) = fixture();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_volumes SET sort_order=7,created_at='2026-01-01' WHERE project_id=?1",
            [&project],
        )?;
        Ok(())
    })
    .unwrap();
    let current = ids(&db, &project);
    let mut sorted = current.clone();
    sorted.sort();
    assert_eq!(current, sorted);
    let result = apply(
        &db,
        &project,
        input(
            &current[3],
            &current[0],
            NovelVolumeReorderPlacement::Before,
        ),
    );
    let mut expected = current[..3].to_vec();
    expected.insert(0, current[3].clone());
    assert_eq!(
        result.volumes.into_iter().map(|v| v.id).collect::<Vec<_>>(),
        expected
    );
}

#[test]
fn affected_chapters_count_global_position_changes_and_exclude_empty_crossings() {
    let (db, project, v) = fixture();
    chapter(&db, &project, Some(&v[0]), "甲一");
    chapter(&db, &project, Some(&v[0]), "甲二");
    chapter(&db, &project, Some(&v[2]), "丙一");
    chapter(&db, &project, None, "未分卷");
    let preview = novel_volume_reorder_preview_impl(
        &db,
        &project,
        input(&v[0], &v[2], NovelVolumeReorderPlacement::After),
    )
    .unwrap();
    assert_eq!(
        (preview.affected_volumes, preview.affected_chapters),
        (3, 3)
    );
    let preview = novel_volume_reorder_preview_impl(
        &db,
        &project,
        input(&v[1], &v[2], NovelVolumeReorderPlacement::After),
    )
    .unwrap();
    assert_eq!(
        (preview.affected_volumes, preview.affected_chapters),
        (2, 0)
    );
    let preview = novel_volume_reorder_preview_impl(
        &db,
        &project,
        input(&v[0], &v[1], NovelVolumeReorderPlacement::After),
    )
    .unwrap();
    assert_eq!(
        (preview.affected_volumes, preview.affected_chapters),
        (2, 0)
    );
}
