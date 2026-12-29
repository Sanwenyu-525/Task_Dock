//! 人工验收只引用功能所关联任务已明确绑定的仓库和构建，不使用默认仓库推测。
use super::{
    observe_report, request_digest, Actor, AppError, AppResult, Assertion, Db, Run, Selection,
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

// “当前”只指该版本与证据是否仍然匹配，不等于逐项通过。
pub(crate) fn reason(
    revision_matches: bool,
    criteria_match: bool,
    scope_matches: bool,
    requires_artifact: bool,
    artifact: Option<&Artifact>,
    code: Option<&str>,
    head: Option<&str>,
) -> Option<String> {
    let reason = if !revision_matches {
        "功能版本已变化，请按新版重新验收"
    } else if !criteria_match {
        "验收标准已变化"
    } else if !scope_matches {
        "功能内容、关联范围或代码快照已变化"
    } else if requires_artifact && artifact.is_none() {
        "仅有人工记录，未核验具体制品和测试"
    } else if artifact
        .map(|a| a.commit.as_str())
        .or(head)
        .is_some_and(|sha| Some(sha) != code)
    {
        "提交与验收依据不一致"
    } else {
        return None;
    };
    Some(reason.into())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Choice {
    pub build_link_id: String,
    pub run_id: String,
    pub digest: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    #[serde(flatten)]
    pub choice: Choice,
    pub repo_name: String,
    pub dev_project_id: String,
    pub build_id: String,
    pub artifact_name: String,
    pub artifact_sha256: String,
    pub bytes: u64,
    pub commit: String,
    pub report_sha256: String,
    pub source_name: String,
    pub report_file: String,
    pub observed_at: String,
    pub verdict: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    #[serde(flatten)]
    pub artifact: Artifact,
    pub assertions: Vec<Assertion>,
    pub unavailable_reason: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub verification_pending: bool,
    #[serde(skip)]
    selection: Selection,
    #[serde(skip)]
    snapshot_digest: String,
}

// 多个关联任务指向同一构建时，每次执行只占一行；重读仍按所选的确切关联核对。
const SQL: &str = "SELECT MIN(d.id),repo.name,o.operation_id,o.result_json,repo.root_path
 FROM development_lifecycle_operations o
 JOIN dws_task_links d ON d.project_id=o.workspace_project_id
   AND d.dev_project_id=json_extract(o.result_json,'$.snapshot.target.devProjectId')
   AND d.build_id=json_extract(o.result_json,'$.snapshot.target.buildId')
 JOIN dev_projects repo ON repo.id=d.dev_project_id
 WHERE o.workspace_project_id=?1 AND o.actor_id=?2 AND o.action=?3
   AND d.build_id<>'' AND EXISTS (
     SELECT 1 FROM planning_feature_task_links l JOIN tasks t ON t.id=l.task_id
     WHERE l.feature_id=?4 AND l.workspace_project_id=?1 AND l.task_id=d.task_id)
   AND (?5 IS NULL OR (d.id=?5 AND o.operation_id=?6))
 GROUP BY o.rowid ORDER BY o.rowid DESC LIMIT 21";

pub(crate) fn candidates(
    conn: &Connection,
    root: &str,
    feature: &str,
    selected: Option<&Choice>,
) -> AppResult<Vec<Candidate>> {
    let mut stmt = conn.prepare(SQL)?;
    let mut rows = stmt.query(params![
        root,
        Actor::ui().id,
        super::ACTION,
        feature,
        selected.map(|s| &s.build_link_id),
        selected.map(|s| &s.run_id)
    ])?;
    decode_candidates(&mut rows, root, feature, false)
}

/// Only exact task-owned build links, never inferred from feature membership or
/// the project's current default repository. The digest domain is separate.
pub(crate) fn candidates_for_task(conn: &Connection, root: &str, task: &str) -> AppResult<Vec<Candidate>> {
    let mut stmt = conn.prepare(
        "SELECT d.id,repo.name,o.operation_id,o.result_json,repo.root_path
         FROM development_lifecycle_operations o
         JOIN dws_task_links d ON d.project_id=o.workspace_project_id AND d.task_id=?4
           AND d.dev_project_id=json_extract(o.result_json,'$.snapshot.target.devProjectId')
           AND d.build_id=json_extract(o.result_json,'$.snapshot.target.buildId')
         JOIN dev_projects repo ON repo.id=d.dev_project_id
         WHERE o.workspace_project_id=?1 AND o.actor_id=?2 AND o.action=?3 AND d.build_id<>''
         ORDER BY o.rowid DESC,d.id LIMIT 21",
    )?;
    let mut rows = stmt.query(params![root, Actor::ui().id, super::ACTION, task])?;
    decode_candidates(&mut rows, root, task, true)
}

fn decode_candidates(rows: &mut rusqlite::Rows<'_>, root: &str, subject: &str, is_task: bool) -> AppResult<Vec<Candidate>> {
    let mut candidates = Vec::new();
    while let Some(row) = rows.next()? {
        let build_link_id: String = row.get(0)?;
        let run_id: String = row.get(2)?;
        let run: Run = serde_json::from_str(&row.get::<_, String>(3)?)?;
        if run_id != run.operation_id
            || run.snapshot.target.workspace_project_id != root
            || !run.valid_source()
        {
            return Err(AppError::Conflict("测试记录与当前验收范围不符".into()));
        }
        let repo: String = row.get(4)?;
        let digest = if is_task {
            request_digest(&("task-evidence", root, subject, &build_link_id, repo, &run))?
        } else {
            request_digest(&(subject, &build_link_id, repo, &run))?
        };
        let snapshot_digest = request_digest(&run.snapshot)?;
        let super::Snapshot {
            target,
            current,
            report,
        } = run.snapshot;
        let selection = Selection {
            target: target.clone(),
            source_name: report.source_name.clone(),
        };
        candidates.push(Candidate {
            artifact: Artifact {
                choice: Choice {
                    build_link_id,
                    run_id,
                    digest,
                },
                repo_name: row.get(1)?,
                dev_project_id: target.dev_project_id,
                build_id: target.build_id,
                artifact_name: current.artifact.name,
                artifact_sha256: current.artifact.sha256,
                bytes: current.artifact.bytes,
                commit: current.commit,
                report_sha256: report.report_sha256,
                source_name: report.source_name,
                report_file: report.report_file,
                observed_at: report.observed_at,
                verdict: report.verdict,
            },
            assertions: report.assertions,
            unavailable_reason: None,
            verification_pending: false,
            selection,
            snapshot_digest,
        });
    }
    Ok(candidates)
}

pub(crate) fn selected(
    conn: &Connection,
    root: &str,
    feature: &str,
    choice: &Choice,
) -> AppResult<Candidate> {
    let run = candidates(conn, root, feature, Some(choice))?
        .into_iter()
        .find(|r| r.artifact.choice == *choice)
        .ok_or_else(|| {
            AppError::Conflict("功能关联、构建来源或测试执行已变化，请重新核对".into())
        })?;
    if run.artifact.verdict == "pass" {
        if let Some(last) = super::runner::latest(conn, &run.selection.target)? {
            if last.snapshot.report.verdict != "pass" || last.operation_id != choice.run_id
            {
                return Err(AppError::Conflict(
                    "请先核对最新自动化测试并选择通过的复测记录".into(),
                ));
            }
        }
    }
    Ok(run)
}

impl Candidate {
    pub(crate) fn delivery_file(&self, db: &Db) -> AppResult<std::fs::File> {
        let target = &self.selection.target;
        let source = super::scope(db, target)?;
        let (ledger, _) = super::selected_build(
            &source.repo,
            &target.dev_project_id,
            &target.build_id,
            &target.ledger_digest,
        )?;
        Ok(super::safe_file::Directory::open(&ledger)?
            .child("builds")?
            .child(&target.build_id)?
            .child("artifacts")?
            .file(&target.artifact_name)?)
    }

    // Compare the complete saved snapshot, including the manifest, report bytes,
    // selected assertion results and ledger. Never hash files inside a SQLite transaction.
    pub(crate) fn verify(&self, db: &Db, files: &mut super::VerifiedFiles) -> AppResult<()> {
        let (_, snapshot) = observe_report(db, &self.selection, false, files)?;
        if request_digest(&snapshot)? != self.snapshot_digest {
            return Err(AppError::Conflict(
                "制品、清单或报告已变化，请恢复原文件或关联新的测试执行".into(),
            ));
        }
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) enum Status {
    Verified,
    Unavailable(String),
    Pending,
}

// 只在本次读取内复用文件哈希，报告仍逐份校验。确认提交必定重新读取。
#[derive(Default)]
pub(crate) struct Inspection {
    checked: HashMap<String, Status>,
    files: super::VerifiedFiles,
    charged: std::collections::HashSet<String>,
    bytes: u64,
}
impl Inspection {
    pub fn recheck(&mut self, db: &Db, root: &str, feature: &str, artifact: &Artifact) -> Status {
        match db.with_read(|conn| selected(conn, root, feature, &artifact.choice)) {
            Ok(run) => self.check(db, &run),
            Err(err) => Status::Unavailable(err.to_string()),
        }
    }
    pub fn check(&mut self, db: &Db, run: &Candidate) -> Status {
        if let Some(reason) = self.checked.get(&run.snapshot_digest) {
            return reason.clone();
        }
        let file = match request_digest(&run.selection.target) {
            Ok(key) => key,
            Err(err) => return Status::Unavailable(err.to_string()),
        };
        if !self.charged.contains(&file) {
            if self.bytes.saturating_add(run.artifact.bytes) > 1024 * 1024 * 1024 {
                return Status::Pending;
            }
            self.charged.insert(file);
            self.bytes += run.artifact.bytes;
        }
        let reason = match run.verify(db, &mut self.files) {
            Ok(()) => Status::Verified,
            Err(error) => Status::Unavailable(error.to_string()),
        };
        self.checked
            .insert(run.snapshot_digest.clone(), reason.clone());
        reason
    }
}
