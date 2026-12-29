use super::*;
use crate::commands::novel_continuity::{
    ai_import_impl, continuity_versioned_snapshot_impl, read_versioned_finding,
    NovelContinuityAiCandidate, NovelContinuityEvidenceDraft,
};
use crate::commands::project_workspace::{
    novel_chapter_delete_impl, novel_chapter_save_impl, workspace_project_save_impl,
};

fn setup() -> (Db, String, NovelStoryThread) {
    let db = Db::open_in_memory().unwrap();
    let project = workspace_project_save_impl(
        &db,
        None,
        "关联身份回归".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap();
    let thread = story_thread_save_impl(
        &db,
        &project.id,
        None,
        NovelStoryThreadDraft {
            thread_kind: "foreshadow".into(),
            title: "断箭的来历".into(),
            description: String::new(),
            status: "planted".into(),
            importance: 3,
            expected_payoff: String::new(),
            actual_payoff: String::new(),
            status_reason: String::new(),
        },
    )
    .unwrap();
    (db, project.id, thread)
}

fn chapter(db: &Db, project: &str, title: &str) -> String {
    novel_chapter_save_impl(db, None, project.into(), None, title.into(), None)
        .unwrap()
        .id
}

fn link(role: &str, chapter: &str, note: &str) -> NovelStoryThreadLinkDraft {
    NovelStoryThreadLinkDraft {
        role: role.into(),
        target_type: "chapter".into(),
        target_id: chapter.into(),
        note: note.into(),
    }
}

#[test]
fn resaving_and_editing_notes_preserves_every_logical_links_identity() {
    let (db, project, thread) = setup();
    let first = chapter(&db, &project, "第一章");
    let second = chapter(&db, &project, "第二章");
    let drafts = vec![
        link("setup", &first, "设置"),
        link("evidence", &first, "同章的另一角色"),
        link("expected_payoff", &second, "原备注"),
    ];
    let initial = story_thread_links_set_impl(&db, &project, &thread.id, drafts.clone()).unwrap();
    let repeated = story_thread_links_set_impl(&db, &project, &thread.id, drafts).unwrap();
    let edited = story_thread_links_set_impl(
        &db,
        &project,
        &thread.id,
        vec![
            link("expected_payoff", &second, "更新后的回收依据"),
            link("evidence", &first, "同章的另一角色"),
            link("setup", &first, "设置"),
        ],
    )
    .unwrap();
    assert_eq!(initial.len(), 3);
    for saved in &initial {
        for rows in [&repeated, &edited] {
            let current = rows.iter().find(|row| row.id == saved.id).unwrap();
            assert_eq!(current.role, saved.role);
            assert_eq!(current.target_type, saved.target_type);
            assert_eq!(current.target_id, saved.target_id);
            assert_eq!(current.created_at, saved.created_at);
        }
    }
    assert_eq!(
        edited
            .iter()
            .find(|row| row.role == "expected_payoff")
            .unwrap()
            .note,
        "更新后的回收依据"
    );
}

#[test]
fn existing_finding_evidence_still_resolves_and_can_be_revalidated_after_resave() {
    let (db, project, thread) = setup();
    let target = chapter(&db, &project, "回收章节");
    let links = story_thread_links_set_impl(
        &db,
        &project,
        &thread.id,
        vec![link("expected_payoff", &target, "原备注")],
    )
    .unwrap();
    let link_id = links[0].id.clone();
    let candidate = NovelContinuityAiCandidate {
        title: "核对断箭回收证据".into(),
        explanation: "保留作者登记的回收位置，供后续核对。".into(),
        severity: "medium".into(),
        confidence: 0.5,
        target_type: "thread".into(),
        target_id: thread.id.clone(),
        scope_chapter_id: Some(target.clone()),
        scope_scene_id: None,
        evidence: vec![NovelContinuityEvidenceDraft {
            ref_type: "thread_link".into(),
            ref_id: link_id.clone(),
            role: "expected_payoff".into(),
            label: "作者登记的回收位置".into(),
            excerpt: String::new(),
        }],
    };
    let imported = ai_import_impl(&db, &project, vec![candidate.clone()]).unwrap();
    assert_eq!(imported.created_count, 1);
    let before = continuity_versioned_snapshot_impl(&db, &project)
        .unwrap()
        .findings
        .into_iter()
        .next()
        .unwrap()
        .finding;

    story_thread_links_set_impl(
        &db,
        &project,
        &thread.id,
        vec![link("expected_payoff", &target, "补充证据备注")],
    )
    .unwrap();
    let reread = db
        .with_read(|conn| read_versioned_finding(conn, &project, &before.id))
        .unwrap()
        .finding;
    let evidence = reread
        .evidence
        .iter()
        .find(|row| row.ref_type == "thread_link")
        .unwrap();
    assert_eq!(evidence.ref_id, link_id);
    assert_eq!(reread.id, before.id);
    let snapshot = story_thread_snapshot_impl(&db, &project).unwrap();
    let located = snapshot
        .links
        .iter()
        .find(|row| row.id == evidence.ref_id)
        .unwrap();
    assert_eq!(located.thread_id, thread.id);
    assert_eq!(located.target_id, target);
    assert_eq!(located.note, "补充证据备注");
    let refreshed = ai_import_impl(&db, &project, vec![candidate]).unwrap();
    assert_eq!(refreshed.created_count, 0);
    assert_eq!(refreshed.refreshed_count, 1);
    assert_eq!(
        continuity_versioned_snapshot_impl(&db, &project)
            .unwrap()
            .findings[0]
            .finding
            .id,
        before.id
    );

    // 作者真正移除关联时，只移除当前行，Finding 仍保留原始弱证据。
    story_thread_links_set_impl(&db, &project, &thread.id, vec![]).unwrap();
    let historical = db
        .with_read(|conn| read_versioned_finding(conn, &project, &before.id))
        .unwrap()
        .finding;
    assert!(historical
        .evidence
        .iter()
        .any(|row| row.ref_type == "thread_link" && row.ref_id == link_id));
    assert!(story_thread_snapshot_impl(&db, &project)
        .unwrap()
        .links
        .is_empty());
}

#[test]
fn real_removal_and_readdition_gets_a_new_id_and_target_deletion_keeps_weak_links() {
    let (db, project, thread) = setup();
    let first = chapter(&db, &project, "设置章节");
    let second = chapter(&db, &project, "证据章节");
    let initial = story_thread_links_set_impl(
        &db,
        &project,
        &thread.id,
        vec![
            link("setup", &first, "设置"),
            link("evidence", &second, "保留"),
        ],
    )
    .unwrap();
    let removed_id = initial
        .iter()
        .find(|row| row.role == "setup")
        .unwrap()
        .id
        .clone();
    let kept_id = initial
        .iter()
        .find(|row| row.role == "evidence")
        .unwrap()
        .id
        .clone();
    let kept = story_thread_links_set_impl(
        &db,
        &project,
        &thread.id,
        vec![link("evidence", &second, "保留")],
    )
    .unwrap();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].id, kept_id);
    let readded = story_thread_links_set_impl(
        &db,
        &project,
        &thread.id,
        vec![
            link("setup", &first, "重新设置"),
            link("evidence", &second, "保留"),
        ],
    )
    .unwrap();
    let setup_id = readded
        .iter()
        .find(|row| row.role == "setup")
        .unwrap()
        .id
        .clone();
    assert_ne!(setup_id, removed_id);
    assert_eq!(
        readded
            .iter()
            .find(|row| row.role == "evidence")
            .unwrap()
            .id,
        kept_id
    );

    novel_chapter_delete_impl(&db, &first).unwrap();
    let snapshot = story_thread_snapshot_impl(&db, &project).unwrap();
    let missing_target = snapshot
        .links
        .iter()
        .find(|row| row.id == setup_id)
        .unwrap();
    assert!(missing_target.invalid);
    assert_eq!(missing_target.target_id, first);
    assert_eq!(missing_target.note, "重新设置");
    let retained = story_thread_links_set_impl(
        &db,
        &project,
        &thread.id,
        vec![link("evidence", &second, "保留")],
    )
    .unwrap();
    assert_eq!(retained.len(), 1);
    assert_eq!(retained[0].id, kept_id);
}

#[test]
fn retaining_exact_missing_evidence_does_not_block_editing_other_links_or_allow_new_invalid_links() {
    let (db, project, thread) = setup();
    let deleted = chapter(&db, &project, "Historical chapter");
    let current = chapter(&db, &project, "Current chapter");
    let original = story_thread_links_set_impl(&db, &project, &thread.id,
        vec![link("setup", &deleted, "historic evidence"), link("evidence", &current, "current note")]).unwrap();
    let historical = original.iter().find(|row| row.target_id == deleted).unwrap();
    novel_chapter_delete_impl(&db, &deleted).unwrap();
    let edited = story_thread_links_set_impl(&db, &project, &thread.id,
        vec![link("setup", &deleted, "historic evidence"), link("evidence", &current, "updated note"), link("evidence", &current, "updated note")]).unwrap();
    assert_eq!(edited.len(), 2);
    let retained = edited.iter().find(|row| row.target_id == deleted).unwrap();
    assert!(retained.invalid);
    assert_eq!((retained.id.as_str(), retained.created_at.as_str(), retained.note.as_str()),
        (historical.id.as_str(), historical.created_at.as_str(), "historic evidence"));
    assert_eq!(edited.iter().find(|row| row.target_id == current).unwrap().note, "updated note");
    let snapshot = || serde_json::to_value(story_thread_snapshot_impl(&db, &project).unwrap()).unwrap();
    let before = snapshot();
    for invalid in [
        vec![link("setup", &deleted, "forged historic evidence")],
        vec![link("evidence", &deleted, "new role on deleted target")],
        vec![link("setup", &deleted, "historic evidence"), link("evidence", &current, "one"), link("evidence", &current, "two")],
    ] {
        assert!(matches!(story_thread_links_set_impl(&db, &project, &thread.id, invalid), Err(AppError::Validation(_))));
        assert_eq!(snapshot(), before);
    }
    // Explicitly removing a stale weak link still works, but the caller cannot
    // recreate it after removal, even with the old role and exact note.
    let remaining = story_thread_links_set_impl(&db, &project, &thread.id,
        vec![link("evidence", &current, "updated note")]).unwrap();
    assert_eq!(remaining.len(), 1);
    assert!(story_thread_links_set_impl(&db, &project, &thread.id,
        vec![link("setup", &deleted, "historic evidence")]).is_err());
}