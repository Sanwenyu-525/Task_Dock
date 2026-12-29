use super::*;

#[test]
fn explicit_conversion_keeps_finding_and_body_and_freezes_original_evidence_with_baseline() {
    let f = Fixture::new();
    let original = f.finding_json();
    let preview = f.preview();
    assert!(preview.can_convert);
    assert!(
        preview
            .chapter_baseline
            .as_ref()
            .unwrap()
            .will_create_snapshot
    );
    assert_eq!(
        f.count("novel_manuscript_revisions"),
        0,
        "预览不能创建正文快照"
    );
    let saved = f.convert(input(&preview)).unwrap();
    assert!(saved.created);
    let source = f.source(&saved.issue_id);
    assert_eq!(source.snapshot.finding, original);
    assert_eq!(source.finding_revision, preview.finding.revision);
    assert_eq!(
        f.finding_json(),
        original,
        "转换不改变 Finding 及其状态历史"
    );
    let baseline = source.snapshot.chapter_baseline.unwrap();
    assert!(!baseline.will_create_snapshot);
    let revision =
        review::revision_get_impl(&f.db, &f.project, baseline.revision_id.as_deref().unwrap())
            .unwrap();
    assert_eq!(revision.content, "原始正文");
    let issue =
        f.db.with_read(|conn| {
            review::read_review_issue_in_conn(conn, &f.project, &saved.issue_id, true)
        })
        .unwrap();
    assert_eq!(issue.status, "open");
    assert_eq!(issue.issue_type, "continuity");
    assert_eq!(issue.source, "ai_suggestion");
    assert_eq!(issue.revision_id, baseline.revision_id);
    assert!(issue.evidence.contains("原始证据"));
    assert_eq!(f.count("novel_review_issue_history"), 1);
    let reverse = review_bridge_finding_source_impl(&f.db, &f.project, &f.finding)
        .unwrap()
        .unwrap();
    assert_eq!(reverse.id, saved.link_id);
    assert_eq!(reverse.issue_id, saved.issue_id);
}

#[test]
fn replays_are_one_to_one_and_deleted_issue_or_finding_do_not_destroy_source_or_allow_recreation() {
    let f = Fixture::new();
    let original_input = f.input();
    let saved = f.convert(original_input.clone()).unwrap();
    let frozen = serde_json::to_value(f.source(&saved.issue_id).snapshot).unwrap();
    let replay = f.convert(original_input.clone()).unwrap();
    assert!(!replay.created);
    assert_eq!(replay.issue_id, saved.issue_id);
    assert_eq!(f.count("novel_review_issues"), 1);
    assert_eq!(f.count("novel_manuscript_revisions"), 1);
    let mut other = original_input.clone();
    other.review_round_id = round(&f.db, &f.project, "book", None, None);
    assert!(f.convert(other).unwrap_err().to_string().contains("另一个"));
    finding_update_impl(&f.db, &f.project, &f.finding, "dismissed", "作者另行核实").unwrap();
    finding_delete_impl(&f.db, &f.project, &f.finding).unwrap();
    let source = f.source(&saved.issue_id);
    assert!(!source.finding_available);
    assert_eq!(serde_json::to_value(source.snapshot).unwrap(), frozen);
    assert!(
        !f.convert(original_input.clone()).unwrap().created,
        "原发现删除后仍重放原关联"
    );
    review::review_round_delete_impl(&f.db, &f.project, &f.round).unwrap();
    let source = f.source(&saved.issue_id);
    assert!(!source.issue_available);
    assert!(!source.review_round_available);
    assert_eq!(serde_json::to_value(source.snapshot).unwrap(), frozen);
    assert!(f
        .convert(original_input)
        .unwrap_err()
        .to_string()
        .contains("已删除"));
    assert_eq!(f.count("novel_continuity_review_links"), 1);
}

#[test]
fn current_matching_snapshot_is_reused_and_body_change_invalidates_a_previous_confirmation() {
    let f = Fixture::new();
    let old = f.input();
    projects::novel_chapter_save_content_impl(&f.db, &f.chapter, "作者已经改稿".into()).unwrap();
    assert!(f.convert(old).unwrap_err().to_string().contains("重新预览"));
    assert_eq!(f.count("novel_review_issues"), 0);
    assert_eq!(f.count("novel_manuscript_revisions"), 0);
    let revision = review::revision_create_impl(
        &f.db,
        &f.project,
        &f.chapter,
        review::NovelManuscriptRevisionDraft {
            source: "manual".into(),
            note: "作者原有基线".into(),
        },
    )
    .unwrap();
    let preview = f.preview();
    assert!(
        !preview
            .chapter_baseline
            .as_ref()
            .unwrap()
            .will_create_snapshot
    );
    let saved = f.convert(input(&preview)).unwrap();
    assert_eq!(
        f.source(&saved.issue_id)
            .snapshot
            .chapter_baseline
            .unwrap()
            .revision_id,
        Some(revision.id)
    );
    assert_eq!(f.count("novel_manuscript_revisions"), 1);
}

#[test]
fn later_evidence_replacement_and_chapter_deletion_keep_the_conversion_snapshot() {
    let f = Fixture::new();
    let saved = f.convert(f.input()).unwrap();
    let original = serde_json::to_value(f.source(&saved.issue_id).snapshot).unwrap();
    f.db.with_transaction(|conn| {
        conn.execute("UPDATE novel_continuity_finding_evidence SET excerpt='后来重检的证据' WHERE finding_id=?1", [&f.finding])?;
        conn.execute("DELETE FROM novel_chapters WHERE project_id=?1 AND id=?2", params![f.project,f.chapter])?;
        Ok(())
    }).unwrap();
    let source = f.source(&saved.issue_id);
    assert_eq!(serde_json::to_value(source.snapshot).unwrap(), original);
    assert_eq!(f.count("novel_manuscript_revisions"), 0);
    let issue =
        f.db.with_read(|conn| {
            review::read_review_issue_in_conn(conn, &f.project, &saved.issue_id, true)
        })
        .unwrap();
    assert!(issue.chapter_id.is_none());
    assert!(issue.revision_id.is_none());
    assert!(source.issue_available);
}


#[test]
fn restoration_generation_invalidates_unexecuted_review_confirmation_without_losing_history() {
    use crate::commands::backup::{NOVEL_PREVIEW_EPOCH_KEY,RESTORE_COMMIT_KEY};
    let f=Fixture::new();
    let old=f.preview();assert!(old.can_convert);
    f.db.with_transaction(|conn| {
        conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,?2,'t')
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![NOVEL_PREVIEW_EPOCH_KEY,serde_json::to_string("identical-restored")?])?;
        Ok(())
    }).unwrap();
    let fresh=f.preview();
    assert_eq!(fresh.finding.revision,old.finding.revision);
    assert_eq!(fresh.review_round.revision,old.review_round.revision);
    assert_ne!(fresh.preview_hash,old.preview_hash);
    assert!(f.convert(input(&old)).unwrap_err().to_string().contains("重新预览"));
    assert_eq!(f.count("novel_review_issues"),0);assert_eq!(f.count("novel_manuscript_revisions"),0);
    f.db.with_transaction(|conn| {
        conn.execute("INSERT INTO application_settings(key,value,updated_at) VALUES(?1,'invalid','t')",[RESTORE_COMMIT_KEY])?;
        Ok(())
    }).unwrap();
    assert!(review_bridge_preview_impl(&f.db,&f.project,&f.finding,&f.round).is_err());
    assert!(f.convert(input(&fresh)).is_err());
    assert_eq!(f.count("novel_continuity_review_links"),0);
    f.db.with_transaction(|conn| { conn.execute("DELETE FROM application_settings WHERE key=?1",[RESTORE_COMMIT_KEY])?;Ok(()) }).unwrap();
    let result=f.convert(f.input()).unwrap();assert!(result.created);
    let history=serde_json::to_value(f.source(&result.issue_id).snapshot).unwrap();
    // 损坏恢复代次不得执行转换入口（包括旧回执重放），已提交来源仍可独立读取。
    f.db.with_transaction(|conn| {
        conn.execute("UPDATE application_settings SET value='invalid' WHERE key=?1",[NOVEL_PREVIEW_EPOCH_KEY])?;Ok(())
    }).unwrap();
    assert!(f.convert(input(&fresh)).is_err());
    assert_eq!(f.count("novel_review_issues"),1);
    assert_eq!(serde_json::to_value(f.source(&result.issue_id).snapshot).unwrap(),history);
}
