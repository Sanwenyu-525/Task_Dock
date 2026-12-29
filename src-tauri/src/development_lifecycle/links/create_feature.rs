use super::*;
use crate::commands::planning::{create_feature_tx, FeatureInput};

pub fn create_feature(
    db: &Db,
    actor: &Actor,
    request: &CreateFeatureRequest,
) -> AppResult<CreateFeatureResult> {
    conceal_object_existence(
        actor,
        db.with_transaction(|conn| {
            guard::root(conn, actor, &request.workspace_project_id, true)?;
            let digest = request_digest(request)?;
            if let Some(mut old) = operation_replay::<CreateFeatureResult>(
                conn,
                actor,
                &request.workspace_project_id,
                &request.operation_id,
                "create_feature",
                &digest,
            )? {
                old.replayed = true;
                return Ok(old);
            }
            let issue = guard::issue(
                conn,
                &request.workspace_project_id,
                &request.issue_id,
                Some(request.expected_issue_revision),
                true,
            )?;
            if issue.kind == "bug" {
                return Err(AppError::Validation(
                    "Bug 请关联受影响功能；创建功能使用需求记录".into(),
                ));
            }
            guard::plan(
                conn,
                &request.workspace_project_id,
                &request.planning_project_id,
                true,
            )?;
            let feature = create_feature_tx(
                conn,
                request.planning_project_id.clone(),
                FeatureInput {
                    title: request.title.clone(),
                    description: request
                        .description
                        .clone()
                        .unwrap_or_else(|| issue.description.clone()),
                    acceptance_criteria: request
                        .acceptance_criteria
                        .clone()
                        .unwrap_or_else(|| issue.acceptance.clone()),
                    priority: Some(request.priority.clone()),
                    status: Some("planned".into()),
                    milestone_id: None,
                    target_date: None,
                },
            )?;
            let input = LinkRequest {
                workspace_project_id: request.workspace_project_id.clone(),
                issue_id: issue.id.clone(),
                target_kind: "feature".into(),
                target_id: feature.id.clone(),
                relation: "implemented_by".into(),
                expected_issue_revision: issue.revision,
                expected_target_revision: feature.revision.into(),
                operation_id: request.operation_id.clone(),
            };
            let (link, _) = insert_link(conn, actor, &input)?;
            let result = CreateFeatureResult {
                feature_id: feature.id,
                link,
                replayed: false,
            };
            record_operation(
                conn,
                actor,
                &request.workspace_project_id,
                &request.operation_id,
                "create_feature",
                &digest,
                &result,
            )?;
            Ok(result)
        }),
    )
}

/// Observe a historical committed creation without attempting another write.
/// An absent receipt is only "not observed in this snapshot", never proof that
/// the original in-flight write did not (or will not) commit.
pub fn read_create_feature_receipt(
    db: &Db,
    actor: &Actor,
    original: &CreateFeatureRequest,
) -> AppResult<CreateFeatureReceipt> {
    conceal_object_existence(
        actor,
        db.with_read(|conn| {
            let tx = conn.unchecked_transaction()?;
            guard::root(&tx, actor, &original.workspace_project_id, false)?;
            let digest = request_digest(original)?;
            let recorded = operation_replay::<CreateFeatureResult>(
                &tx,
                actor,
                &original.workspace_project_id,
                &original.operation_id,
                "create_feature",
                &digest,
            )?;
            let observation = match recorded {
                None => CreateFeatureReceipt::NotObserved,
                Some(recorded) => {
                    let link = &recorded.link;
                    // A receipt is historical: do not require the live endpoints still to
                    // exist or still have their original revisions. Validate every identity
                    // that is bound by the original request and the authenticated actor.
                    if recorded.feature_id.trim().is_empty()
                        || link.id.trim().is_empty()
                        || link.workspace_project_id != original.workspace_project_id
                        || link.issue.workspace_project_id != original.workspace_project_id
                        || link.issue.kind != "issue"
                        || link.issue.id != original.issue_id
                        || !link.issue.planning_project_id.as_ref().is_some_and(|p| !p.trim().is_empty())
                        || link.target.workspace_project_id != original.workspace_project_id
                        || link.target.kind != "feature"
                        || link.target.id != recorded.feature_id
                        || link.target.planning_project_id.as_deref()
                            != Some(original.planning_project_id.as_str())
                        || link.relation != "implemented_by"
                        || link.created_by != actor.id
                    {
                        return Err(AppError::Conflict(
                            "功能创建历史回执与原提交范围不一致，请停止并核对".into(),
                        ));
                    }
                    CreateFeatureReceipt::Committed {
                        historical_receipt: HistoricalCreateFeatureReceipt {
                            feature_id: recorded.feature_id,
                            link_id: recorded.link.id,
                        },
                    }
                }
            };
            tx.commit()?;
            Ok(observation)
        }),
    )
}
