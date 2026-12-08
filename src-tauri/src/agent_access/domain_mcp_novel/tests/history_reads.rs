use super::*;

const OBSERVATIONS: &str = "taskdock_novel_list_continuity_observations";
const OBSERVATION: &str = "taskdock_novel_get_continuity_observation";
const WORKFLOW: &str = "taskdock_novel_get_review_workflow";

#[test]
fn agent_reads_same_observation_by_page_and_id_and_cannot_change_projects() {
    let f = Fixture::new();
    let page = ok(
        &f.ctx,
        OBSERVATIONS,
        json!({
            "project_id": f.project, "finding_id": f.finding, "limit": 1, "offset": 0,
        }),
    );
    assert_eq!(page["total"], 1);
    assert_eq!(page["limit"], 1);
    assert_eq!(page["hasMore"], false);
    let recent = &page["items"][0];
    assert_eq!(recent["baseline"]["coverage"], "ai_suggestion");
    assert_eq!(recent["snapshot"]["evidence"][0]["excerpt"], "原始证据");
    assert_eq!(
        ok(
            &f.ctx,
            OBSERVATION,
            json!({
                "project_id": f.project, "observation_id": recent["id"],
            })
        ),
        *recent
    );
    let next = ok(
        &f.ctx,
        OBSERVATIONS,
        json!({
            "project_id": f.project, "finding_id": f.finding, "limit": 1, "offset": 1,
        }),
    );
    assert_eq!(next["total"], 1);
    assert_eq!(next["offset"], 1);
    assert_eq!(next["items"], json!([]));
    business_error(
        &f.ctx,
        OBSERVATION,
        json!({
            "project_id": "another-project", "observation_id": recent["id"],
        }),
    );
    assert!(f.events.lock().unwrap().is_empty());
}

#[test]
fn agent_reads_workflow_state_without_inventing_a_human_review() {
    let f = Fixture::new();
    let rendered = f.preview();
    let converted = ok(&f.ctx, CONVERT, f.input(&rendered, "workflow-read-issue"));
    let draft = ok(
        &f.ctx,
        WORKFLOW,
        json!({ "project_id": f.project, "issue_id": converted["issueId"] }),
    );
    assert_eq!(draft["issueId"], converted["issueId"]);
    assert_eq!(draft["issueStatus"], "open");
    assert_eq!(draft["verificationState"], "unreviewed");
    assert_eq!(draft["entries"], json!([]));
    assert_eq!(draft["currentEvidence"]["chapterId"], f.chapter);
    assert_eq!(f.events.lock().unwrap().len(), 1);
    assert!(super::super::super::write_operation(WORKFLOW).is_none());
}
