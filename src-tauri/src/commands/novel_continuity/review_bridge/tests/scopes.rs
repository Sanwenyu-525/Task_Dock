use super::*;

#[test]
fn chapter_and_volume_scope_follow_current_owned_chapter_without_changing_historical_source() {
    let mut f = Fixture::new();
    let volume = uuid::Uuid::new_v4().to_string();
    f.db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO novel_volumes(id,project_id,title,sort_order,created_at,updated_at)
            VALUES (?1,?2,'第一卷',0,?3,?3)",
            params![volume, f.project, now_iso()],
        )?;
        conn.execute(
            "UPDATE novel_chapters SET volume_id=?2 WHERE id=?1",
            params![f.chapter, volume],
        )?;
        Ok(())
    })
    .unwrap();
    f.round = round(&f.db, &f.project, "volume", None, Some(volume));
    assert!(f.preview().can_convert);
    let old = f.input();
    f.db.with_conn(|conn| {
        conn.execute(
            "UPDATE novel_chapters SET volume_id=NULL WHERE id=?1",
            [&f.chapter],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(!f.preview().can_convert);
    assert!(f.convert(old).is_err());
    f.round = round(&f.db, &f.project, "chapter", Some(f.chapter.clone()), None);
    assert!(f.preview().can_convert);
    let saved = f.convert(f.input()).unwrap();
    f.db.with_conn(|conn| {
        conn.execute("UPDATE novel_review_issues SET source_detail='作者重新说明来源',evidence='作者补充证据' WHERE id=?1", [&saved.issue_id])?;
        Ok(())
    }).unwrap();
    assert_eq!(f.source(&saved.issue_id).finding_id, f.finding);
    assert!(f.source(&saved.issue_id).snapshot.finding["evidence"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["excerpt"] == "原始证据"));
}

#[test]
fn same_text_after_an_intermediate_save_still_invalidates_the_old_confirmation() {
    let f = Fixture::new();
    let old = f.input();
    projects::novel_chapter_save_content_impl(&f.db, &f.chapter, "临时改稿".into()).unwrap();
    projects::novel_chapter_save_content_impl(&f.db, &f.chapter, "原始正文".into()).unwrap();
    assert!(f.convert(old).unwrap_err().to_string().contains("重新预览"));
    assert_eq!(f.count("novel_review_issues"), 0);
}
