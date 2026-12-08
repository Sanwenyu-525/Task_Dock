//! 审校轮次与问题的授权读取、版本校验和原子保存。
use super::super::{
    idempotency,
    policy::{hide_missing_resource, read_snapshot, resolve_authorized_project},
    registry::DomainKind,
};
use crate::{
    agent_access::{store::WriteGuard, Principal},
    commands::novel_revisions as business,
    db::Db,
    error::{AppError, AppResult},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReviewKind {
    Round,
    Issue,
}
impl ReviewKind {
    pub fn from_cli(value: &str) -> Option<Self> {
        match value {
            "review-round" => Some(Self::Round),
            "review-issue" => Some(Self::Issue),
            _ => None,
        }
    }
    pub fn resource_kind(self) -> &'static str {
        match self {
            Self::Round => "novel.review_round",
            Self::Issue => "novel.review_issue",
        }
    }
    pub fn id_flag(self) -> &'static str {
        match self {
            Self::Round => "--round-id",
            Self::Issue => "--issue-id",
        }
    }
    pub fn operation(self, action: &str) -> &'static str {
        match (self, action) {
            (Self::Round, "get") => "novel.review_round.get",
            (Self::Round, "save") => "novel.review_round.save",
            (Self::Round, "delete_impact") => "novel.review_round.delete_impact",
            (Self::Round, "delete") => "novel.review_round.delete",
            (Self::Issue, "get") => "novel.review_issue.get",
            (Self::Issue, "save") => "novel.review_issue.save",
            (Self::Issue, "delete_impact") => "novel.review_issue.delete_impact",
            (Self::Issue, "delete") => "novel.review_issue.delete",
            _ => unreachable!("仅允许内部已声明的审校操作"),
        }
    }
    pub(super) fn snapshot(
        self,
        conn: &Connection,
        project: &str,
        id: &str,
        locations: bool,
    ) -> AppResult<business::NovelReviewSnapshot> {
        let (round, issue) = match self {
            Self::Round => (Some(id), None),
            Self::Issue => (None, Some(id)),
        };
        let snapshot =
            business::review_snapshot_filtered_in_conn(conn, project, round, issue, locations)?;
        let exists = match self {
            Self::Round => !snapshot.rounds.is_empty(),
            Self::Issue => !snapshot.issues.is_empty(),
        };
        if !exists {
            return Err(hide_missing_resource(AppError::NotFound(
                "审校对象不存在".into(),
            )));
        }
        Ok(snapshot)
    }
    pub(super) fn target(self, snapshot: &business::NovelReviewSnapshot) -> Value {
        match self {
            Self::Round => json!(snapshot.rounds[0]),
            Self::Issue => json!(snapshot.issues[0]),
        }
    }
    fn draft_fields(self) -> &'static [&'static str] {
        match self {
            Self::Round => &[
                "name",
                "goal",
                "scopeKind",
                "scopeVolumeId",
                "scopeChapterId",
                "scopeSceneId",
                "dimensions",
                "status",
            ],
            Self::Issue => &[
                "roundId",
                "issueType",
                "severity",
                "title",
                "description",
                "status",
                "chapterId",
                "sceneId",
                "revisionId",
                "evidence",
                "suggestedAction",
                "source",
                "sourceDetail",
                "statusReason",
            ],
        }
    }
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveReviewInput {
    pub id: Option<String>,
    pub expected_revision: Option<i64>,
    pub draft: Value,
}
fn draft<T: serde::de::DeserializeOwned>(kind: ReviewKind, value: Value) -> AppResult<T> {
    let object = value
        .as_object()
        .ok_or_else(|| AppError::Validation("draft 必须是 JSON 对象".into()))?;
    if object
        .keys()
        .any(|field| !kind.draft_fields().contains(&field.as_str()))
    {
        return Err(AppError::Validation("draft 包含不支持的字段".into()));
    }
    serde_json::from_value(value)
        .map_err(|_| AppError::Validation("draft 不符合审校表单契约".into()))
}
pub fn get_review(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: ReviewKind,
    id: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, false)?;
        let snapshot = kind.snapshot(conn, &project, id, true)?;
        let mut value = kind.target(&snapshot);
        value["statusHistory"] = json!(snapshot.history);
        if kind == ReviewKind::Round {
            value["issues"] = json!(snapshot.issues);
        }
        Ok(value)
    })
}

pub fn get_review_workflow(
    db: &Db,
    actor: &Principal,
    project: &str,
    issue: &str,
) -> AppResult<Value> {
    read_snapshot(db, |conn| {
        let project = resolve_authorized_project(conn, actor, project, DomainKind::Novel, false)?;
        let snapshot = business::review_workflow_snapshot_in_conn(conn, &project, issue)
            .map_err(hide_missing_resource)?;
        Ok(json!(snapshot))
    })
}
pub fn save_review(
    db: &Db,
    p: &Principal,
    project: &str,
    kind: ReviewKind,
    input: SaveReviewInput,
    request: &str,
    guard: &dyn WriteGuard,
) -> AppResult<Value> {
    let payload = json!({"projectId":project,"input":input});
    idempotency::execute_atomic(
        db,
        p,
        kind.operation("save"),
        project,
        request,
        &payload,
        guard,
        |_, _, _| Err(AppError::Conflict("保存结果必须从原子响应缓存恢复".into())),
        |conn, stacked| {
            let project = resolve_authorized_project(conn, p, project, DomainKind::Novel, true)?;
            match (&input.id, input.expected_revision) {
                (Some(id), Some(_)) if !id.trim().is_empty() => {
                    kind.snapshot(conn, &project, id, false)?;
                }
                (None, None) => {}
                _ => {
                    return Err(AppError::Validation(
                        "创建不接受版本；更新必须提供 id 和 expectedRevision".into(),
                    ))
                }
            }
            let value = match kind {
                ReviewKind::Round => json!(business::review_round_save_in_conn(
                    conn,
                    &project,
                    input.id,
                    draft(kind, input.draft)?,
                    input.expected_revision,
                    p,
                )
                .map_err(hide_missing_resource)?),
                ReviewKind::Issue => {
                    let draft: business::NovelReviewIssueDraft = draft(kind, input.draft)?;
                    ReviewKind::Round.snapshot(conn, &project, draft.round_id.trim(), false)?;
                    json!(business::review_issue_save_in_conn(
                        conn,
                        &project,
                        input.id,
                        draft,
                        input.expected_revision,
                        p,
                    )
                    .map_err(hide_missing_resource)?)
                }
            };
            stacked.record_operation(conn, kind.resource_kind(), value["id"].as_str().unwrap())?;
            Ok(value)
        },
    )
}
