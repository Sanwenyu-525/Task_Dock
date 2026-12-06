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
