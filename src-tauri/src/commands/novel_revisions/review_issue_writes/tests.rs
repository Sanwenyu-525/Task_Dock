use super::*;
use crate::commands::project_workspace::workspace_project_save_impl;
use serde_json::json;

struct Fixture {
    db: Db,
    project: String,
}

impl Fixture {
    fn new() -> Self {
        let db = Db::open_in_memory().unwrap();
        let project = workspace_project_save_impl(
            &db,
            None,
            "审校历史范围".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        db.with_transaction(|conn| {
            let now = now_iso();
            conn.execute(
                "INSERT INTO novel_volumes(id,project_id,title,sort_order,created_at,updated_at)
                 VALUES ('volume',?1,'原卷',0,?2,?2)",
                params![project, now],
            )?;
            for (id, volume) in [("chapter", Some("volume")), ("other", None)] {
                conn.execute(
                    "INSERT INTO novel_chapters(id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at)
                     VALUES (?1,?2,?3,'同名章','原始正文',4,0,?4,?4)",
                    params![id, project, volume, now],
                )?;
            }
            conn.execute(
                "INSERT INTO novel_scene_plans(id,project_id,chapter_id,title,created_at,updated_at)
                 VALUES ('scene',?1,'chapter','原场景',?2,?2)",
                params![project, now],
            )?;
            Ok(())
        })
        .unwrap();
        Self { db, project }
    }

    fn round(&self, kind: &str) -> NovelReviewRound {
        review_round_save_impl(
            &self.db,
            &self.project,
            None,
            serde_json::from_value(json!({
                "name":"历史轮次", "scopeKind":kind, "scopeVolumeId":"volume",
                "scopeChapterId":"chapter", "scopeSceneId":"scene"
            }))
            .unwrap(),
        )
        .unwrap()
    }

    fn create(&self, round: &str, scene: bool) -> NovelReviewIssue {
        review_issue_save_impl(
            &self.db,
            &self.project,
            None,
            serde_json::from_value(json!({
                "roundId":round,"title":"原问题","chapterId":"chapter",
                "sceneId":scene.then_some("scene"),"evidence":"必须保留的历史证据"
            }))
            .unwrap(),
        )
        .unwrap()
    }

    fn current(&self, id: &str) -> NovelReviewIssue {
        self.db
            .with_read(|conn| read_review_issue_in_conn(conn, &self.project, id, true))
            .unwrap()
    }

    fn save(
        &self,
        issue: &NovelReviewIssue,
        draft: NovelReviewIssueDraft,
    ) -> AppResult<NovelReviewIssue> {
        review_issue_save_checked_impl(
            &self.db,
            &self.project,
            Some(issue.id.clone()),
            draft,
            Some(issue.revision),
        )
    }
}

fn draft(issue: &NovelReviewIssue) -> NovelReviewIssueDraft {
    serde_json::from_value(json!({
        "roundId":issue.round_id,"title":issue.title,"status":issue.status,
        "chapterId":issue.chapter_id,"sceneId":issue.scene_id,"revisionId":issue.revision_id,
        "evidence":issue.evidence
    }))
    .unwrap()
}

#[test]
fn deleted_scope_rejects_new_issues_and_rebinding_but_keeps_history_editable() {
    for (kind, deletion) in [
        ("volume", "DELETE FROM novel_volumes WHERE id='volume'"),
        ("chapter", "DELETE FROM novel_chapters WHERE id='chapter'"),
        ("scene", "DELETE FROM novel_scene_plans WHERE id='scene'"),
    ] {
        let f = Fixture::new();
        let round = f.round(kind);
        let original = f.create(&round.id, kind == "scene");
        f.db.with_transaction(|conn| {
            conn.execute(deletion, [])?;
            Ok(())
        })
        .unwrap();
        let snapshot = review_snapshot_impl(&f.db, &f.project).unwrap();
        assert!(!snapshot.rounds[0].scope_valid, "{kind}");
        assert_eq!(snapshot.history.len(), 1);
        let issue = f.current(&original.id);
        for chapter in [None, Some("other")] {
            let new_draft = serde_json::from_value(json!({
                "roundId":round.id,"title":"不应新增","chapterId":chapter
            }))
            .unwrap();
            assert!(
                matches!(
                    review_issue_save_impl(&f.db, &f.project, None, new_draft),
                    Err(AppError::Validation(_))
                ),
                "{kind}"
            );
        }
        let mut changed_location = draft(&issue);
        changed_location.chapter_id = Some("other".into());
        assert!(f.save(&issue, changed_location).is_err(), "{kind}");

        let mut close = draft(&issue);
        close.status = "false_positive".into();
        close.status_reason = "核对历史证据后确认不是问题".into();
        let closed = f.save(&issue, close).unwrap();
        assert_eq!(closed.chapter_id, issue.chapter_id);
        assert_eq!(closed.scene_id, issue.scene_id);
        assert_eq!(closed.evidence, original.evidence);
        assert_eq!(closed.status, "false_positive");
        assert!(matches!(
            f.save(&issue, draft(&issue)),
            Err(AppError::Conflict(_))
        ));
        let snapshot = review_snapshot_impl(&f.db, &f.project).unwrap();
        assert_eq!(snapshot.issues.len(), 1);
        assert_eq!(snapshot.history.len(), 2);
        assert_eq!(snapshot.history[1].reason, "核对历史证据后确认不是问题");
    }
}

#[test]
fn moved_targets_keep_original_bindings_and_allow_manual_close_or_unbind() {
    for kind in ["volume", "scene"] {
        let f = Fixture::new();
        let round = f.round(kind);
        let original = f.create(&round.id, kind == "scene");
        let revision = revision_create_impl(
            &f.db,
            &f.project,
            "chapter",
            NovelManuscriptRevisionDraft {
                source: "manual".into(),
                note: String::new(),
            },
        )
        .unwrap();
        let mut bind_revision = draft(&original);
        bind_revision.revision_id = Some(revision.id.clone());
        let bound = f.save(&original, bind_revision).unwrap();
        f.db.with_transaction(|conn| {
            if kind == "volume" {
                conn.execute(
                    "UPDATE novel_chapters SET volume_id=NULL WHERE id='chapter'",
                    [],
                )?;
            } else {
                conn.execute(
                    "UPDATE novel_scene_plans SET chapter_id='other' WHERE id='scene'",
                    [],
                )?;
            }
            Ok(())
        })
        .unwrap();
        let issue = f.current(&bound.id);
        assert_eq!(issue.location_state, "stale");
        let mut rebind = draft(&issue);
        rebind.chapter_id = Some("other".into());
        rebind.scene_id = None;
        rebind.revision_id = None;
        assert!(f.save(&issue, rebind).is_err());

        let mut close = draft(&issue);
        close.status = "wont_fix".into();
        close.status_reason = "保留历史定位，作者明确决定不修复".into();
        let closed = f.save(&issue, close).unwrap();
        assert_eq!(closed.chapter_id.as_deref(), Some("chapter"));
        assert_eq!(closed.scene_id, bound.scene_id);
        assert_eq!(closed.revision_id.as_deref(), Some(revision.id.as_str()));
        assert_eq!(closed.evidence, bound.evidence);
        assert_eq!(closed.location_state, "stale");

        let mut clear = draft(&closed);
        clear.chapter_id = None;
        clear.scene_id = None;
        clear.revision_id = None;
        let cleared = f.save(&closed, clear).unwrap();
        assert_eq!(cleared.location_state, "none");
        assert_eq!(cleared.evidence, bound.evidence);
        assert_eq!(
            review_snapshot_impl(&f.db, &f.project)
                .unwrap()
                .history
                .len(),
            2
        );
    }
}
