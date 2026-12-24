use super::*;

fn fixture(count: u32) -> (Db, String) {
    let db = Db::open_in_memory().unwrap();
    let project = workspace_project_save_impl(
        &db,
        None,
        "长篇目录".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    novel_volume_save_impl(&db, None, project.clone(), "后卷".into(), Some(2)).unwrap();
    novel_volume_save_impl(&db, None, project.clone(), "前卷".into(), Some(1)).unwrap();
    if count > 0 {
        db.with_transaction(|conn| {
            conn.execute(
                "WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<?2)
                 INSERT INTO novel_chapters
                 (id,project_id,title,content,word_count,sort_order,created_at,updated_at)
                 SELECT printf('bulk-%05d',n),?1,'章'||n,X'FF',0,(n-1)/2,'same','same'
                 FROM seq",
                params![project, count],
            )?;
            Ok(())
        })
        .unwrap();
    }
    (db, project)
}

fn snapshot(db: &Db, project: &str, limit: u32) -> NovelChapterList {
    novel_chapter_list_page_impl(db, project, Some(limit), Some(0), true, None).unwrap()
}

fn next_page(
    db: &Db,
    project: &str,
    limit: u32,
    offset: u32,
    token: &str,
) -> AppResult<NovelChapterList> {
    novel_chapter_list_page_impl(db, project, Some(limit), Some(offset), false, Some(token))
}

#[test]
fn snapshot_loads_every_chapter_beyond_5000_with_sorted_volumes_without_reading_body() {
    let (db, project) = fixture(5007);
    let first = snapshot(&db, &project, 1000);
    assert_eq!(first.chapters.len(), 1000);
    assert!(first.truncated);
    assert_eq!(
        first
            .volumes
            .unwrap()
            .iter()
            .map(|v| v.title.as_str())
            .collect::<Vec<_>>(),
        vec!["前卷", "后卷"]
    );
    let tokens = first.page_tokens.unwrap();
    assert_eq!(tokens.len(), 5, "令牌只包含首批之后的页");
    let mut ids = first.chapters.into_iter().map(|c| c.id).collect::<Vec<_>>();
    for (index, token) in tokens.iter().enumerate() {
        let page = next_page(&db, &project, 1000, (index as u32 + 1) * 1000, token).unwrap();
        assert_eq!(page.truncated, index + 1 < tokens.len());
        assert!(page.volumes.is_none());
        assert!(page.page_tokens.is_none());
        ids.extend(page.chapters.into_iter().map(|c| c.id));
    }
    assert_eq!(
        ids,
        (1..=5007)
            .map(|n| format!("bulk-{n:05}"))
            .collect::<Vec<_>>()
    );
    let legacy = novel_chapter_list_checked_impl(&db, &project).unwrap();
    assert_eq!(legacy.0.len(), 5000);
    assert!(legacy.1);
}

#[test]
fn snapshot_and_legacy_list_follow_volume_order_with_unvolumed_last() {
    let (db, project) = fixture(4);
    let volumes = novel_volume_list_impl(&db, &project).unwrap();
    let before = volumes.iter().find(|v| v.title == "前卷").unwrap().id.clone();
    let after = volumes.iter().find(|v| v.title == "后卷").unwrap().id.clone();
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET volume_id=?1, sort_order=1 WHERE id='bulk-00001'",
            [&after],
        )?;
        conn.execute(
            "UPDATE novel_chapters SET volume_id=?1, sort_order=1 WHERE id='bulk-00002'",
            [&before],
        )?;
        conn.execute(
            "UPDATE novel_chapters SET volume_id=?1, sort_order=0 WHERE id='bulk-00003'",
            [&before],
        )?;
        conn.execute("UPDATE novel_chapters SET volume_id=NULL, sort_order=0 WHERE id='bulk-00004'", [])?;
        Ok(())
    })
    .unwrap();

    let expected = vec!["bulk-00003", "bulk-00002", "bulk-00001", "bulk-00004"];
    let first = snapshot(&db, &project, 2);
    assert_eq!(first.chapters.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), expected[..2]);
    let token = first.page_tokens.unwrap().remove(0);
    let second = next_page(&db, &project, 2, 2, &token).unwrap();
    assert_eq!(second.chapters.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), expected[2..]);
    let legacy = novel_chapter_list_impl(&db, &project).unwrap();
    assert_eq!(legacy.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), expected);
}

#[test]
fn empty_and_single_page_snapshots_return_complete_volumes_and_no_later_tokens() {
    for count in [0, 1, 2] {
        let (db, project) = fixture(count);
        let result = snapshot(&db, &project, 2);
        assert_eq!(result.chapters.len(), count as usize);
        assert!(!result.truncated);
        assert_eq!(result.volumes.unwrap().len(), 2);
        assert!(result.page_tokens.unwrap().is_empty());
    }
}

#[test]
fn page_tokens_reject_directory_changes_and_count_changes_even_after_a_full_last_page() {
    for change in [
        "UPDATE novel_chapters SET title='改名' WHERE id='bulk-00003'",
        "UPDATE novel_chapters SET volume_id=(SELECT id FROM novel_volumes LIMIT 1) WHERE id='bulk-00003'",
        "UPDATE novel_chapters SET sort_order=0 WHERE id='bulk-00003'",
        "UPDATE novel_chapters SET created_at='earlier' WHERE id='bulk-00003'",
        "UPDATE novel_chapters SET id='other-id' WHERE id='bulk-00003'",
        "DELETE FROM novel_chapters WHERE id='bulk-00001'",
        "INSERT INTO novel_chapters(id,project_id,title,content,word_count,sort_order,created_at,updated_at)
         SELECT 'appended',project_id,'新增章','',0,100,'later','later' FROM novel_chapters LIMIT 1",
    ] {
        let (db, project) = fixture(4);
        let token = snapshot(&db, &project, 2).page_tokens.unwrap().remove(0);
        db.with_transaction(|conn| { conn.execute(change, [])?; Ok(()) }).unwrap();
        assert!(matches!(next_page(&db, &project, 2, 2, &token), Err(AppError::Conflict(_))), "{change}");
    }
}

#[test]
fn page_tokens_bind_project_window_and_total_but_allow_body_and_progress_updates() {
    let (db, project) = fixture(7);
    let tokens = snapshot(&db, &project, 2).page_tokens.unwrap();
    assert!(matches!(
        next_page(&db, &project, 2, 4, &tokens[0]),
        Err(AppError::Conflict(_))
    ));
    assert!(matches!(
        next_page(&db, &project, 3, 2, &tokens[0]),
        Err(AppError::Conflict(_))
    ));
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET content=X'FE',word_count=99,updated_at='changed',
            content_sha256='new-hash' WHERE id='bulk-00003'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    let page = next_page(&db, &project, 2, 2, &tokens[0]).unwrap();
    assert_eq!(page.chapters[0].word_count, 99);
    let other = workspace_project_save_impl(
        &db,
        None,
        "别的作品".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap();
    assert!(matches!(
        next_page(&db, &other.id, 2, 2, &tokens[0]),
        Err(AppError::Conflict(_))
    ));
}

#[test]
fn snapshots_validate_requests_and_legacy_responses_keep_the_original_shape() {
    let (db, project) = fixture(4);
    assert!(matches!(
        novel_chapter_list_page_impl(&db, &project, Some(2), Some(2), true, None),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        novel_chapter_list_page_impl(&db, &project, Some(2), None, true, Some(&"a".repeat(64))),
        Err(AppError::Validation(_))
    ));
    assert!(matches!(
        next_page(&db, &project, 2, 2, "invalid"),
        Err(AppError::Validation(_))
    ));
    let legacy = novel_chapter_list_page_impl(&db, &project, Some(2), None, false, None).unwrap();
    let value = serde_json::to_value(legacy).unwrap();
    assert_eq!(value.as_object().unwrap().len(), 2);
    assert!(value.get("chapters").is_some());
    assert_eq!(value["truncated"], true);
    let snapshot = serde_json::to_value(snapshot(&db, &project, 2)).unwrap();
    assert!(snapshot.get("pageTokens").is_some());
    assert!(snapshot.get("page_tokens").is_none());
}
