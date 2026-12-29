//! 发版清单只接受用户指定的最新人工验收，不能从标题或历史追溯文字推断。
use super::{check, links, Actor, AppError, AppResult, Db, ItemRef, ManifestItem, ReleaseAction};
use crate::development_lifecycle::{
    artifact_tests::review, completion, quality,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseReview {
    pub review_id: String,
    pub feature_revision: i64,
    pub reviewed_at: String,
    pub reviewer: String,
    pub criteria_version: String,
    pub artifact: review::Artifact,
    pub criteria: Vec<Criterion>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Criterion {
    pub criterion: String,
    pub assertion_name: String,
    pub note: String,
}

#[derive(Clone, Serialize, Deserialize, Eq, PartialEq, Hash)]
#[serde(deny_unknown_fields)]
pub struct File {
    pub name: String,
    pub bytes: u64,
    pub sha256: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Approval {
    pub confirmed: bool,
    pub files: Vec<File>,
}

fn outdated() -> AppError {
    AppError::Conflict("功能版本、测试或人工验收已变化，请重新核对并绑定当前通过的验收".into())
}

pub(crate) fn binding(
    conn: &Connection,
    root: &str,
    item: &ItemRef,
) -> AppResult<(bool, Option<ReleaseReview>)> {
    if item.kind != "feature" {
        if item.review_id.is_some() {
            return Err(AppError::Validation(
                "只有功能清单项可以绑定功能验收".into(),
            ));
        }
        return Ok((false, None));
    }
    let Some(id) = &item.review_id else {
        let required = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM planning_feature_task_links l
             JOIN dws_task_links d ON d.project_id=l.workspace_project_id AND d.task_id=l.task_id
             WHERE l.workspace_project_id=?1 AND l.feature_id=?2 AND d.build_id<>'')",
            params![root, item.id],
            |r| r.get(0),
        )?;
        return Ok((required, None));
    };
    let quality = quality::read_in_conn(conn, root, &item.id)?;
    let latest = quality
        .history
        .into_iter()
        .next()
        .filter(|r| r.id == *id && r.current)
        .ok_or_else(outdated)?;
    let artifact = latest
        .artifact
        .filter(|a| a.verdict == "pass")
        .ok_or_else(outdated)?;
    if quality.read_only || !quality.requires_artifact || latest.code_snapshot != artifact.commit {
        return Err(outdated());
    }
    let run = review::selected(conn, root, &item.id, &artifact.choice)?;
    if links::request_digest(&run.artifact)? != links::request_digest(&artifact)? {
        return Err(outdated());
    }
    let mut standards = quality
        .criteria
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut criteria = Vec::new();
    for saved in latest.results {
        let row = saved.result;
        let assertion_name = row.assertion_name.ok_or_else(outdated)?;
        if standards.next() != Some(row.criterion.as_str())
            || row.verdict != "pass"
            || row.evidence_kind != "artifact_test"
            || row.evidence_id != artifact.choice.run_id
            || saved.assertion_status.as_deref() != Some("passed")
            || !run
                .assertions
                .iter()
                .any(|a| a.name == assertion_name && a.status == "passed")
        {
            return Err(outdated());
        }
        criteria.push(Criterion {
            criterion: row.criterion,
            assertion_name,
            note: row.note,
        });
    }
    if criteria.is_empty() || standards.next().is_some() {
        return Err(outdated());
    }
    Ok((
        true,
        Some(ReleaseReview {
            review_id: latest.id,
            feature_revision: latest.feature_revision,
            reviewed_at: latest.at,
            reviewer: latest.actor,
            criteria_version: latest.criteria_version,
            artifact,
            criteria,
        }),
    ))
}

fn authorize(items: &[ManifestItem], approval: Option<&Approval>) -> AppResult<()> {
    let mut files = HashSet::new();
    let mut builds = HashSet::new();
    for item in items {
        if item.requires_artifact && item.review.is_none() {
            return Err(AppError::Validation(format!(
                "请先为「{}」绑定通过验收的制品",
                item.title
            )));
        }
        if let Some(review) = &item.review {
            let a = &review.artifact;
            builds.insert(&a.choice.build_link_id);
            files.insert(File {
                name: a.artifact_name.clone(),
                bytes: a.bytes,
                sha256: a.artifact_sha256.clone(),
            });
        }
    }
    if items
        .iter()
        .any(|item| item.kind == "build" && !builds.contains(&item.id))
    {
        return Err(AppError::Validation(
            "构建缺少对应的功能验收制品，请核对版本范围".into(),
        ));
    }
    if files.is_empty() && approval.is_none() {
        return Ok(());
    }
    let proof = approval
        .filter(|a| a.confirmed)
        .ok_or_else(|| AppError::Forbidden("请核对交付文件并明确确认登记发布".into()))?;
    if files.is_empty()
        || proof.files.len() != files.len()
        || !proof.files.iter().all(|file| files.remove(file))
    {
        return Err(AppError::Validation(
            "交付文件名称、字节数或 SHA-256 与已验收的制品不一致".into(),
        ));
    }
    Ok(())
}

// 外部文件读操作不持有写锁。保存或发布事务必须再次生成完全相同的清单。
pub(super) fn preflight(
    db: &Db,
    root: &str,
    action: &ReleaseAction,
    op: &str,
    digest: &str,
) -> AppResult<Prepared> {
    let mut prepared = Prepared::default();
    let items = db.with_read(|conn| {
        let tx = conn.unchecked_transaction()?;
        super::ensure_development_project(&tx, root, true)?;
        if let Some(id) = links::operation_replay(&tx, &Actor::ui(), root, op, "release", digest)? {
            prepared.replay = Some(id);
            return Ok(Vec::new());
        }
        let items = match action {
            ReleaseAction::Create { draft, .. } | ReleaseAction::Edit { draft, .. }
                if draft.items.iter().any(|i| i.review_id.is_some()) =>
            {
                super::release_manifest::snapshot(&tx, root, &draft.items)?
            }
            ReleaseAction::Publish { event, .. } => {
                if check(&tx, root, &event.release_id, event.expected_revision)? != "draft" {
                    return Err(AppError::Conflict("只有草稿可以登记发布".into()));
                }
                let raw: String = tx.query_row(
                    "SELECT items_json FROM development_releases WHERE workspace_project_id=?1 AND id=?2",
                    params![root, event.release_id], |r| r.get(0),
                )?;
                let items: Vec<ManifestItem> = serde_json::from_str(&raw)?;
                authorize(&items, event.approval.as_ref())?;
                items
            }
            _ => Vec::new(),
        };
        tx.commit()?;
        Ok(items)
    })?;
    if !items.is_empty() {
        prepared.manifest = Some(links::request_digest(&items)?);
        let mut files = Default::default();
        let mut verified_collab = HashSet::new();
        for item in items {
            if item.kind == "feature" && matches!(action, ReleaseAction::Publish { .. }) {
                crate::development_lifecycle::task_execution::git_review::decision::recheck(
                    db, root, &item.id,
                )?;
                if !item.requires_artifact && item.review.is_none() {
                    if let Some(check) = completion::prepare_release_evidence(
                        db, root, &item.id, &mut verified_collab,
                    )? {
                        prepared.completed.insert(item.id.clone(), check);
                    }
                }
            }
            if let Some(review) = item.review {
                let run = db.with_read(|conn| {
                    review::selected(conn, root, &item.id, &review.artifact.choice)
                })?;
                run.verify(db, &mut files)
                    .map_err(|e| AppError::Conflict(format!("无法核对交付制品或测试报告。{e}")))?;
            }
        }
    }
    Ok(prepared)
}

#[derive(Default)]
pub(super) struct Prepared {
    pub replay: Option<String>,
    manifest: Option<String>,
    completed: HashMap<String, completion::ReleaseChecked>,
}

impl Prepared {
    pub(super) fn completed_check(&self, feature: &str) -> Option<&completion::ReleaseChecked> {
        self.completed.get(feature)
    }

    pub fn confirm(&self, items: &[ManifestItem]) -> AppResult<()> {
        if let Some(digest) = &self.manifest {
            if &links::request_digest(&items)? != digest {
                return Err(outdated());
            }
        } else if items.iter().any(|i| i.review.is_some()) {
            return Err(outdated());
        }
        Ok(())
    }
}
