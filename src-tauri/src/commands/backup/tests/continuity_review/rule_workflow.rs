use super::*;
use crate::commands::novel_arcs_threads as threads;

const RULE: &str = "thread.expected_position_reached";

fn rule_fixture() -> (Fixture, String) {
    let mut f = converted_fixture();
    let thread = threads::story_thread_save_impl(&f.db, &f.project, None, thread_draft("planted"))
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
            note: "对应本章回收位置".into(),
        }],
    )
    .unwrap();
    continuity::continuity_run_impl(&f.db, &f.project, "book", None, vec![RULE.into()]).unwrap();
    f.finding = continuity::continuity_versioned_snapshot_impl(&f.db, &f.project)
        .unwrap()
        .findings
        .into_iter()
        .find(|row| row.finding.rule_id == RULE)
        .unwrap()
        .finding
        .id;
    let preview =
        continuity::review_bridge_preview_impl(&f.db, &f.project, &f.finding, &f.round).unwrap();
    f.input = continuity::ContinuityReviewConvertInput {
        finding_id: f.finding.clone(),
        review_round_id: f.round.clone(),
        expected_finding_revision: preview.finding.revision,
        expected_round_revision: preview.review_round.revision,
        preview_hash: preview.preview_hash,
        confirm: true,
    };
    f.issue = continuity::review_bridge_convert_impl(
        &f.db,
        &f.project,
        f.input.clone(),
        &Principal::local(Source::Ui),
    )
    .unwrap()
    .issue_id;
    (f, thread)
}

fn thread_draft(status: &str) -> threads::NovelStoryThreadDraft {
    threads::NovelStoryThreadDraft {
        thread_kind: "foreshadow".into(),
        title: "钥匙回收记录".into(),
        description: String::new(),
        status: status.into(),
        importance: 3,
        expected_payoff: String::new(),
        actual_payoff: String::new(),
        status_reason: "作者核对钥匙回收事实".into(),
    }
}

fn context_json(f: &Fixture, db: &Db, history: &str) -> String {
    db.with_read(|conn| Ok(conn.query_row(
        "SELECT workflow_context_json FROM novel_review_issue_history WHERE project_id=?1 AND id=?2",
        params![f.project, history], |row| row.get(0),
    )?)).unwrap()
}

#[test]
fn quoted_rule_observation_roundtrips_full_and_quick_without_following_later_checks() {
    let (f, thread) = rule_fixture();
    let actor = Principal::local(Source::Ui);
    let observed_id = observations(&f, &f.db)["items"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let observed =
        f.db.with_read(|conn| {
            continuity::read_continuity_observation_in_conn(conn, &f.project, &observed_id)
        })
        .unwrap();
    assert_eq!(observed.outcome, "matched");
    assert_eq!(observed.baseline.coverage, "structured_rules");
    let initial = review::review_workflow_snapshot_impl(&f.db, &f.project, &f.issue).unwrap();
    let evidence = initial.current_evidence.unwrap();
    let started = review::review_workflow_start_impl(
        &f.db,
        &f.project,
        review::ReviewWorkflowStartInput {
            issue_id: f.issue.clone(),
            expected_issue_revision: initial.issue_revision,
            chapter_id: f.chapter.clone(),
            expected_chapter_revision: evidence.chapter_revision,
            expected_content_sha256: evidence.content_sha256,
            assignee_label: None,
            reason: "开始逐项核对规则发现".into(),
            request_id: "rule-backup-start".into(),
            confirm: true,
        },
        &actor,
    )
    .unwrap();
    project_workspace::novel_chapter_save_content_impl(
        &f.db,
        &f.chapter,
        "作者修订后的钥匙去向".into(),
    )
    .unwrap();
    let revision = threads::story_thread_snapshot_impl(&f.db, &f.project)
        .unwrap()
        .threads
        .into_iter()
        .find(|row| row.id == thread)
        .unwrap()
        .revision;
    threads::story_thread_save_checked_impl(
        &f.db,
        &f.project,
        Some(thread),
        thread_draft("resolved"),
        Some(revision),
    )
    .unwrap();
    continuity::continuity_run_impl(&f.db, &f.project, "book", None, vec![RULE.into()]).unwrap();
    assert_eq!(
        observations(&f, &f.db)["items"][0]["outcome"],
        "not_matched"
    );
    let current = review::review_workflow_snapshot_impl(&f.db, &f.project, &f.issue).unwrap();
    let evidence = current.current_evidence.unwrap();
    let saved = review::review_workflow_review_impl(
        &f.db,
        &f.project,
        review::ReviewWorkflowReviewInput {
            issue_id: f.issue.clone(),
            cycle_no: started.cycle_no,
            expected_issue_revision: current.issue_revision,
            chapter_id: f.chapter.clone(),
            expected_chapter_revision: evidence.chapter_revision,
            expected_content_sha256: evidence.content_sha256,
            outcome: "passed".into(),
            conclusion: "作者核对通过，引用的是修前当次规则记录".into(),
            observation_id: Some(observed.id.clone()),
            request_id: "rule-backup-review".into(),
            confirm: true,
        },
        &actor,
    )
    .unwrap();
    let fixed = saved.context.continuity_observation.as_ref().unwrap();
    assert_eq!(fixed.observation_id, observed.id);
    assert_eq!(fixed.outcome, "matched", "固定引用不可替换为后来未命中结果");
    assert_eq!(fixed.rule_id, RULE);
    assert_eq!(fixed.run_id, observed.run_id);
    assert_eq!(fixed.baseline_id, observed.baseline_id);
    assert_eq!(fixed.created_at, observed.created_at);
    continuity::continuity_run_impl(&f.db, &f.project, "book", None, vec![RULE.into()]).unwrap();
    continuity::finding_update_impl(&f.db, &f.project, &f.finding, "accepted", "作者确认原发现")
        .unwrap();
    continuity::finding_update_impl(
        &f.db,
        &f.project,
        &f.finding,
        "fixed",
        "作者保留复核历史后清理",
    )
    .unwrap();
    continuity::finding_delete_impl(&f.db, &f.project, &f.finding).unwrap();
    f.db.with_conn(|conn| {
        conn.execute(
            "DELETE FROM novel_continuity_runs WHERE project_id=?1 AND id=?2",
            params![f.project, observed.run_id],
        )?;
        Ok(())
    })
    .unwrap();
    let expected = serde_json::to_value(
        review::review_workflow_snapshot_impl(&f.db, &f.project, &f.issue).unwrap(),
    )
    .unwrap();
    let raw_context = context_json(&f, &f.db, &saved.history_id);
    let expected_observation =
        f.db.with_read(|conn| {
            Ok(serde_json::to_value(
                continuity::read_continuity_observation_in_conn(conn, &f.project, &observed.id)?,
            )?)
        })
        .unwrap();
    assert_eq!(expected_observation["findingAvailable"], false);
    assert_eq!(expected_observation["runAvailable"], false);

    let root = Scratch(temp_dir("rule-reference-backup"));
    for kind in [BackupKind::Full, BackupKind::Quick] {
        let bundle = root.0.join(format!("{}.jsonl", kind.as_str()));
        write_bundle(&f.db, BackupSources::default(), &bundle, kind).unwrap();
        let target_root = root.0.join(kind.as_str());
        std::fs::create_dir(&target_root).unwrap();
        let target_path = target_root.join("task-dock.db");
        let target = Db::open(&target_path).unwrap();
        assert_eq!(
            restore_bundle(
                &target_root,
                &target,
                &bundle,
                &RestoreOptions {
                    allow_partial: kind == BackupKind::Quick,
                    ..Default::default()
                }
            )
            .unwrap()
            .state,
            RestoreState::Completed
        );
        drop(target);
        let reopened = Db::open(&target_path).unwrap();
        assert_eq!(
            context_json(&f, &reopened, &saved.history_id),
            raw_context,
            "{kind:?} 固定引用 JSON 必须逐字节保持"
        );
        let restored =
            review::review_workflow_snapshot_impl(&reopened, &f.project, &f.issue).unwrap();
        assert_eq!(serde_json::to_value(&restored).unwrap(), expected);
        assert_eq!(
            restored
                .entries
                .last()
                .unwrap()
                .context
                .continuity_observation
                .as_ref(),
            Some(fixed)
        );
        assert_eq!(source(&f, &reopened).finding_id, fixed.finding_id);
        let restored_observation = reopened
            .with_read(|conn| {
                continuity::read_continuity_observation_in_conn(
                    conn,
                    &f.project,
                    &fixed.observation_id,
                )
            })
            .unwrap();
        assert_eq!(
            serde_json::to_value(restored_observation).unwrap(),
            expected_observation
        );
        let cli = crate::agent_access::domains::novel::get_review_workflow(
            &reopened,
            &Principal::local(Source::Cli),
            &f.project,
            &f.issue,
        )
        .unwrap();
        assert_eq!(cli, expected, "CLI 也必须读取同一份固定规则引用");
    }
}
