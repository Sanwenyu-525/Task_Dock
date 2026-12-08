use super::*;
use crate::agent_access::Source;
use crate::commands::project_workspace;

struct Fixture {
    db: Db,
    project: String,
    chapter: String,
    issue: String,
}
impl Fixture {
    fn new() -> Self {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let present: bool = conn
                .prepare("PRAGMA table_info(novel_review_issue_history)")?
                .query_map([], |r| r.get::<_, String>(1))?
                .collect::<Result<Vec<_>, _>>()?
                .iter()
                .any(|name| name == "workflow_kind");
            if !present {
                conn.execute_batch(REVIEW_WORKFLOW_MIGRATION_SQL)?;
            }
            Ok(())
        })
        .unwrap();
        let project = project_workspace::workspace_project_save_impl(
            &db,
            None,
            "修订复核隔离书稿".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        let chapter = uuid::Uuid::new_v4().to_string();
        db.with_conn(|conn| {
            conn.execute("INSERT INTO novel_chapters(id,project_id,title,content,word_count,sort_order,created_at,updated_at)
                VALUES (?1,?2,'第一章','修前原文',4,0,?3,?3)",params![chapter,project,now_iso()])?;
            Ok(())
        }).unwrap();
        let round = review_round_save_impl(
            &db,
            &project,
            None,
            NovelReviewRoundDraft {
                name: "人工复核轮次".into(),
                goal: "确认正文修订".into(),
                scope_kind: "book".into(),
                scope_volume_id: None,
                scope_chapter_id: None,
                scope_scene_id: None,
                dimensions: vec!["连续性".into()],
                status: "active".into(),
            },
        )
        .unwrap();
        let issue = review_issue_save_impl(
            &db,
            &project,
            None,
            NovelReviewIssueDraft {
                round_id: round.id,
                issue_type: "continuity".into(),
                severity: "high".into(),
                title: "钥匙位置冲突".into(),
                description: "原文说明".into(),
                status: "open".into(),
                chapter_id: Some(chapter.clone()),
                scene_id: None,
                revision_id: None,
                evidence: "原始问题证据".into(),
                suggested_action: "统一位置".into(),
                source: "human".into(),
                source_detail: String::new(),
                status_reason: "作者创建".into(),
            },
        )
        .unwrap()
        .id;
        Self {
            db,
            project,
            chapter,
            issue,
        }
    }
    fn issue(&self) -> NovelReviewIssue {
        self.db
            .with_read(|conn| read_review_issue_in_conn(conn, &self.project, &self.issue, true))
            .unwrap()
    }
    fn snapshot(&self) -> ReviewWorkflowSnapshot {
        review_workflow_snapshot_impl(&self.db, &self.project, &self.issue).unwrap()
    }
    fn start_input(&self) -> ReviewWorkflowStartInput {
        let snapshot = self.snapshot();
        let current = snapshot.current_evidence.unwrap();
        ReviewWorkflowStartInput {
            issue_id: self.issue.clone(),
            expected_issue_revision: snapshot.issue_revision,
            chapter_id: current.chapter_id,
            expected_chapter_revision: current.chapter_revision,
            expected_content_sha256: current.content_sha256,
            assignee_label: Some("作者项目内称呼".into()),
            reason: "开始处理原问题".into(),
            request_id: uuid::Uuid::new_v4().to_string(),
            confirm: true,
        }
    }
    fn start(&self) -> ReviewWorkflowActionResult {
        review_workflow_start_impl(&self.db, &self.project, self.start_input(), &human()).unwrap()
    }
    fn review_input(&self, outcome: &str) -> ReviewWorkflowReviewInput {
        let snapshot = self.snapshot();
        let current = snapshot.current_evidence.unwrap();
        ReviewWorkflowReviewInput {
            issue_id: self.issue.clone(),
            cycle_no: snapshot.current_cycle_no,
            expected_issue_revision: snapshot.issue_revision,
            chapter_id: current.chapter_id,
            expected_chapter_revision: current.chapter_revision,
            expected_content_sha256: current.content_sha256,
            outcome: outcome.into(),
            conclusion: format!("作者明确确认 {outcome}"),
            observation_id: None,
            request_id: uuid::Uuid::new_v4().to_string(),
            confirm: true,
        }
    }
    fn review(&self, outcome: &str) -> ReviewWorkflowActionResult {
        review_workflow_review_impl(
            &self.db,
            &self.project,
            self.review_input(outcome),
            &human(),
        )
        .unwrap()
    }
    fn reopen_input(&self) -> ReviewWorkflowReopenInput {
        ReviewWorkflowReopenInput {
            issue_id: self.issue.clone(),
            expected_issue_revision: self.issue().revision,
            assignee_label: Some("第二轮处理人称呼".into()),
            reason: "需要再处理一次".into(),
            request_id: uuid::Uuid::new_v4().to_string(),
            confirm: true,
        }
    }
    fn body(&self, text: &str) {
        project_workspace::novel_chapter_save_content_impl(&self.db, &self.chapter, text.into())
            .unwrap();
    }
    fn count(&self, table: &str) -> i64 {
        self.db
            .with_read(|conn| {
                Ok(conn.query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE project_id=?1"),
                    [&self.project],
                    |r| r.get(0),
                )?)
            })
            .unwrap()
    }
    fn manual(&self, status: &str) {
        let issue = self.issue();
        review_issue_save_checked_impl(
            &self.db,
            &self.project,
            Some(issue.id),
            NovelReviewIssueDraft {
                round_id: issue.round_id,
                issue_type: issue.issue_type,
                severity: issue.severity,
                title: issue.title,
                description: issue.description,
                status: status.into(),
                chapter_id: issue.chapter_id,
                scene_id: issue.scene_id,
                revision_id: issue.revision_id,
                evidence: issue.evidence,
                suggested_action: issue.suggested_action,
                source: issue.source,
                source_detail: issue.source_detail,
                status_reason: "旧手动状态更新".into(),
            },
            Some(issue.revision),
        )
        .unwrap();
    }
}
fn human() -> Principal {
    Principal::local(Source::Ui)
}

mod boundaries;
mod continuity;
mod evidence_cases;
mod flows;
mod migration;
