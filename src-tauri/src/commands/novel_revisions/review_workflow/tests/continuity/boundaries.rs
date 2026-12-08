use super::*;

fn import_ai(db: &Db, project: &str, chapter: &str) -> continuity::VersionedContinuityFinding {
    continuity::ai_import_impl(
        db,
        project,
        vec![continuity::NovelContinuityAiCandidate {
            title: "独立 AI 建议".into(),
            explanation: "不能当成规则复查".into(),
            severity: "medium".into(),
            confidence: 0.7,
            target_type: "chapter".into(),
            target_id: chapter.into(),
            scope_chapter_id: Some(chapter.into()),
            scope_scene_id: None,
            evidence: Vec::new(),
        }],
    )
    .unwrap();
    continuity::continuity_versioned_snapshot_impl(db, project)
        .unwrap()
        .findings
        .into_iter()
        .find(|row| row.finding.source == "ai_suggestion")
        .unwrap()
}

#[test]
fn foreign_missing_unlinked_and_other_findings_cannot_be_attached() {
    let linked = LinkedFixture::new();
    let f = &linked.f;
    f.start();
    let before = serde_json::to_value(f.snapshot()).unwrap();
    let foreign = project_workspace::workspace_project_save_impl(
        &f.db,
        None,
        "另一本书".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap()
    .id;
    let foreign_chapter = project_workspace::novel_chapter_save_impl(
        &f.db,
        None,
        foreign.clone(),
        None,
        "同名章节".into(),
        None,
    )
    .unwrap()
    .id;
    let other = import_ai(&f.db, &foreign, &foreign_chapter);
    let foreign_observation = other.latest_observation.unwrap().id;
    let same_project = import_ai(&f.db, &f.project, &f.chapter);
    let wrong_finding_observation = same_project.latest_observation.unwrap().id;
    for id in [
        "missing".into(),
        " ".into(),
        foreign_observation,
        wrong_finding_observation,
    ] {
        let mut input = f.review_input("passed");
        input.observation_id = Some(id);
        assert!(review_workflow_review_impl(&f.db, &f.project, input, &human()).is_err());
    }
    assert_eq!(serde_json::to_value(f.snapshot()).unwrap(), before);

    let standalone = Fixture::new();
    standalone.start();
    let mut input = standalone.review_input("passed");
    input.observation_id = Some(linked.latest().id);
    assert!(
        review_workflow_review_impl(&standalone.db, &standalone.project, input, &human()).is_err()
    );
}

#[test]
fn ai_issue_keeps_manual_review_but_cannot_quote_a_suggestion_as_a_rule_result() {
    let mut f = Fixture::new();
    let ai = import_ai(&f.db, &f.project, &f.chapter);
    let observation = ai.latest_observation.unwrap().id;
    convert(&mut f, &ai.finding.id);
    f.start();
    let mut input = f.review_input("passed");
    input.observation_id = Some(observation);
    let error = review_workflow_review_impl(&f.db, &f.project, input, &human()).unwrap_err();
    assert!(matches!(error, AppError::Validation(message) if message.contains("AI 建议")));
    assert_eq!(f.snapshot().entries.len(), 1);
    let manual = f.review("passed");
    assert!(manual.context.continuity_observation.is_none());
}

#[test]
fn failed_review_rolls_back_the_attached_reference_status_and_after_snapshot() {
    let linked = LinkedFixture::new();
    let f = &linked.f;
    f.start();
    f.body("准备人工核对的新稿");
    let before = serde_json::to_value(f.snapshot()).unwrap();
    let revisions = f.count("novel_manuscript_revisions");
    f.db.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TRIGGER continuity_review_fail BEFORE INSERT ON novel_review_issue_history
            WHEN NEW.workflow_kind IS NOT NULL BEGIN SELECT RAISE(ABORT,'review failure'); END;",
        )?;
        Ok(())
    })
    .unwrap();
    let mut input = f.review_input("passed");
    input.observation_id = Some(linked.latest().id);
    assert!(review_workflow_review_impl(&f.db, &f.project, input, &human()).is_err());
    assert_eq!(serde_json::to_value(f.snapshot()).unwrap(), before);
    assert_eq!(f.count("novel_manuscript_revisions"), revisions);
}

#[test]
fn optional_observation_keeps_legacy_json_and_request_fingerprint_compatible() {
    let f = Fixture::new();
    f.start();
    let input = f.review_input("passed");
    let json = serde_json::to_value(&input).unwrap();
    assert!(json.get("observationId").is_none());
    let mut legacy: ReviewWorkflowReviewInput = serde_json::from_value(json.clone()).unwrap();
    assert!(legacy.observation_id.is_none());
    let saved = f.review("passed");
    let mut ctx = serde_json::to_value(&saved.context).unwrap();
    assert!(ctx.get("continuityObservation").is_none());
    let old: ReviewWorkflowContext = serde_json::from_value(ctx.clone()).unwrap();
    assert!(old.continuity_observation.is_none());
    ctx["continuityObservation"] = serde_json::Value::Null;
    assert_eq!(
        serde_json::from_value::<ReviewWorkflowContext>(ctx).unwrap(),
        old
    );
    legacy.observation_id = None;
    assert_eq!(serde_json::to_value(legacy).unwrap(), json);
}
