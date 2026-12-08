use super::*;
use crate::commands::{novel_arcs_threads as threads, novel_continuity as continuity};

const RULE: &str = "thread.expected_position_reached";

struct LinkedFixture {
    f: Fixture,
    finding: String,
    thread: String,
}
impl LinkedFixture {
    fn new() -> Self {
        let mut f = Fixture::new();
        let thread =
            threads::story_thread_save_impl(&f.db, &f.project, None, thread_draft("planted"))
                .unwrap()
                .id;
        threads::story_thread_links_set_impl(
            &f.db,
            &f.project,
            &thread,
            vec![threads::NovelStoryThreadLinkDraft {
                role: "expected_payoff".into(),
                target_type: "chapter".into(),
                target_id: f.chapter.clone(),
                note: "应在本章回收".into(),
            }],
        )
        .unwrap();
        continuity::continuity_run_impl(&f.db, &f.project, "book", None, vec![RULE.into()])
            .unwrap();
        let finding = continuity::continuity_versioned_snapshot_impl(&f.db, &f.project)
            .unwrap()
            .findings
            .into_iter()
            .find(|row| row.finding.rule_id == RULE)
            .unwrap()
            .finding
            .id;
        convert(&mut f, &finding);
        Self { f, finding, thread }
    }

    fn latest(&self) -> continuity::NovelContinuityObservation {
        self.f
            .db
            .with_read(|conn| {
                Ok(continuity::list_continuity_observations_in_conn(
                    conn,
                    &self.f.project,
                    &self.finding,
                    1,
                    0,
                )?
                .items
                .remove(0))
            })
            .unwrap()
    }

    fn resolve_and_recheck(&self) {
        let revision = threads::story_thread_snapshot_impl(&self.f.db, &self.f.project)
            .unwrap()
            .threads
            .into_iter()
            .find(|row| row.id == self.thread)
            .unwrap()
            .revision;
        threads::story_thread_save_checked_impl(
            &self.f.db,
            &self.f.project,
            Some(self.thread.clone()),
            thread_draft("resolved"),
            Some(revision),
        )
        .unwrap();
        self.run();
    }

    fn run(&self) {
        continuity::continuity_run_impl(
            &self.f.db,
            &self.f.project,
            "book",
            None,
            vec![RULE.into()],
        )
        .unwrap();
    }

    fn review(&self, observation: &str, outcome: &str) -> ReviewWorkflowActionResult {
        let mut input = self.f.review_input(outcome);
        input.observation_id = Some(observation.into());
        review_workflow_review_impl(&self.f.db, &self.f.project, input, &human()).unwrap()
    }
}

fn thread_draft(status: &str) -> threads::NovelStoryThreadDraft {
    threads::NovelStoryThreadDraft {
        thread_kind: "foreshadow".into(),
        title: "钥匙的去处".into(),
        description: String::new(),
        status: status.into(),
        importance: 3,
        expected_payoff: String::new(),
        actual_payoff: String::new(),
        status_reason: "作者明确核对原关联".into(),
    }
}

fn convert(f: &mut Fixture, finding: &str) {
    let round = f.issue().round_id;
    let preview =
        continuity::review_bridge_preview_impl(&f.db, &f.project, finding, &round).unwrap();
    f.issue = continuity::review_bridge_convert_impl(
        &f.db,
        &f.project,
        continuity::ContinuityReviewConvertInput {
            finding_id: finding.into(),
            review_round_id: round,
            expected_finding_revision: preview.finding.revision,
            expected_round_revision: preview.review_round.revision,
            preview_hash: preview.preview_hash,
            confirm: true,
        },
        &human(),
    )
    .unwrap()
    .issue_id;
}

#[test]
fn selected_rule_observation_is_frozen_and_cli_reads_the_same_reference() {
    let linked = LinkedFixture::new();
    let f = &linked.f;
    let observed = linked.latest();
    f.start();
    let saved = linked.review(&observed.id, "passed");
    let reference = saved.context.continuity_observation.unwrap();
    assert_eq!(reference.observation_id, observed.id);
    assert_eq!(reference.finding_id, linked.finding);
    assert_eq!(reference.run_id, observed.run_id);
    assert_eq!(reference.baseline_id, observed.baseline_id);
    assert_eq!(reference.sequence, observed.sequence);
    assert_eq!(reference.outcome, "matched", "规则结果不能替代作者独立判定");
    assert_eq!(reference.coverage, "structured_rules");
    assert_eq!(reference.rule_id, RULE);
    assert_eq!(reference.rule_title, observed.snapshot.rule_title);
    assert_eq!(reference.created_at, observed.created_at);
    assert_eq!(reference.created_by, observed.created_by);
    linked.resolve_and_recheck();
    assert_eq!(linked.latest().outcome, "not_matched");
    assert_eq!(
        f.snapshot()
            .entries
            .last()
            .unwrap()
            .context
            .continuity_observation
            .as_ref(),
        Some(&reference)
    );

    let mut args = vec![
        "workflow".into(),
        "--project-id".into(),
        f.project.clone(),
        "--issue-id".into(),
        f.issue.clone(),
    ];
    let (read, page) = crate::agent_access::domain_cli::execute(
        &f.db,
        &Principal::local(Source::Cli),
        "novel",
        "review-issue",
        &mut args,
        "read-frozen-rule-proof",
        None,
        None,
        &crate::agent_access::store::NoGuard,
    )
    .unwrap();
    assert!(args.is_empty());
    assert!(page.is_none());
    assert_eq!(
        read["entries"][1]["context"]["continuityObservation"],
        serde_json::to_value(reference).unwrap()
    );
}

#[test]
fn historical_record_after_body_changes_can_be_quoted_without_claiming_a_current_rule_result() {
    let linked = LinkedFixture::new();
    let first = linked.latest();
    linked.f.start();
    linked.resolve_and_recheck();
    linked.f.body("作者改写后的正文，仍明确引用旧检查。");
    let mut input = linked.f.review_input("failed");
    input.observation_id = Some(first.id.clone());
    let saved =
        review_workflow_review_impl(&linked.f.db, &linked.f.project, input.clone(), &human())
            .unwrap();
    assert_eq!(saved.context.outcome.as_deref(), Some("failed"));
    assert_eq!(
        saved
            .context
            .continuity_observation
            .as_ref()
            .unwrap()
            .observation_id,
        first.id
    );
    let replay =
        review_workflow_review_impl(&linked.f.db, &linked.f.project, input.clone(), &human())
            .unwrap();
    assert_eq!(saved, replay);
    input.observation_id = Some(linked.latest().id);
    assert!(matches!(
        review_workflow_review_impl(&linked.f.db, &linked.f.project, input, &human()),
        Err(AppError::Conflict(_))
    ));
    assert_eq!(linked.f.snapshot().entries.len(), 2);
}

#[test]
fn negative_rule_observation_does_not_force_a_human_pass() {
    let linked = LinkedFixture::new();
    linked.f.start();
    linked.resolve_and_recheck();
    let observed = linked.latest();
    assert_eq!(observed.outcome, "not_matched");
    let saved = linked.review(&observed.id, "failed");
    assert_eq!(
        saved.context.continuity_observation.unwrap().outcome,
        "not_matched"
    );
    assert_eq!(saved.to_status, "in_progress");
    assert_eq!(linked.f.snapshot().verification_state, "failed");
}

#[test]
fn deleted_finding_and_pruned_run_keep_selected_evidence_legible() {
    let linked = LinkedFixture::new();
    let f = &linked.f;
    let observed = linked.latest();
    f.start();
    f.db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM novel_continuity_findings WHERE project_id=?1 AND id=?2",
            params![f.project, linked.finding],
        )?;
        conn.execute(
            "DELETE FROM novel_continuity_runs WHERE project_id=?1 AND id=?2",
            params![f.project, observed.run_id],
        )?;
        Ok(())
    })
    .unwrap();
    let saved = linked.review(&observed.id, "passed");
    assert_eq!(
        saved.context.continuity_observation.unwrap().finding_id,
        linked.finding
    );
    assert_eq!(f.snapshot().verification_state, "passed");
}

mod boundaries;
