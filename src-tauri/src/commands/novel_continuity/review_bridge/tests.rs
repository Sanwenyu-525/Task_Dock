use super::*;
use crate::agent_access::{Principal, Source};
use crate::commands::{novel_revisions as review, project_workspace as projects};
use serde_json::Value;

struct Fixture {
    db: Db,
    project: String,
    chapter: String,
    finding: String,
    round: String,
}
impl Fixture {
    fn new() -> Self {
        let db = Db::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let exists: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table'
                AND name='novel_continuity_review_links')",
                [],
                |r| r.get(0),
            )?;
            if !exists {
                conn.execute_batch(CONTINUITY_REVIEW_MIGRATION_SQL)?;
            }
            Ok(())
        })
        .unwrap();
        let project = project(&db, "连续性转审校隔离书稿");
        let chapter = uuid::Uuid::new_v4().to_string();
        db.with_conn(|conn| {
            conn.execute("INSERT INTO novel_chapters(id,project_id,title,content,word_count,sort_order,created_at,updated_at)
                VALUES (?1,?2,'原始章节','原始正文',4,0,?3,?3)", params![chapter,project,now_iso()])?;
            Ok(())
        }).unwrap();
        ai_import_impl(
            &db,
            &project,
            vec![NovelContinuityAiCandidate {
                title: "人物到场需要核实".into(),
                explanation: "这只是 AI 建议，需作者确认".into(),
                severity: "high".into(),
                confidence: 0.7,
                target_type: "chapter".into(),
                target_id: chapter.clone(),
                scope_chapter_id: Some(chapter.clone()),
                scope_scene_id: None,
                evidence: vec![NovelContinuityEvidenceDraft {
                    ref_type: "chapter".into(),
                    ref_id: chapter.clone(),
                    role: "原文".into(),
                    label: "原始章节".into(),
                    excerpt: "原始证据".into(),
                }],
            }],
        )
        .unwrap();
        let finding = continuity_snapshot_impl(&db, &project).unwrap().findings[0]
            .id
            .clone();
        let round = round(&db, &project, "book", None, None);
        Self {
            db,
            project,
            chapter,
            finding,
            round,
        }
    }
    fn preview(&self) -> ContinuityReviewPreview {
        review_bridge_preview_impl(&self.db, &self.project, &self.finding, &self.round).unwrap()
    }
    fn input(&self) -> ContinuityReviewConvertInput {
        input(&self.preview())
    }
    fn convert(
        &self,
        input: ContinuityReviewConvertInput,
    ) -> AppResult<ContinuityReviewConversion> {
        review_bridge_convert_impl(&self.db, &self.project, input, &actor())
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
    fn source(&self, issue: &str) -> ContinuityReviewSource {
        review_bridge_source_impl(&self.db, &self.project, issue)
            .unwrap()
            .unwrap()
    }
    fn finding_json(&self) -> Value {
        serde_json::to_value(
            continuity_snapshot_impl(&self.db, &self.project)
                .unwrap()
                .findings[0]
                .clone(),
        )
        .unwrap()
    }
}
fn actor() -> Principal {
    Principal::local(Source::Ui)
}
fn project(db: &Db, name: &str) -> String {
    projects::workspace_project_save_impl(db, None, name.into(), "novel".into(), None, None, None)
        .unwrap()
        .id
}
fn round(
    db: &Db,
    project: &str,
    scope: &str,
    chapter: Option<String>,
    volume: Option<String>,
) -> String {
    review::review_round_save_impl(
        db,
        project,
        None,
        review::NovelReviewRoundDraft {
            name: "连续性修订轮次".into(),
            goal: "作者复核连续性".into(),
            scope_kind: scope.into(),
            scope_volume_id: volume,
            scope_chapter_id: chapter,
            scope_scene_id: None,
            dimensions: vec!["连续性".into()],
            status: "active".into(),
        },
    )
    .unwrap()
    .id
}
fn input(preview: &ContinuityReviewPreview) -> ContinuityReviewConvertInput {
    ContinuityReviewConvertInput {
        finding_id: preview.finding.id.clone(),
        review_round_id: preview.review_round.id.clone(),
        expected_finding_revision: preview.finding.revision,
        expected_round_revision: preview.review_round.revision,
        preview_hash: preview.preview_hash.clone(),
        confirm: true,
    }
}

mod boundaries;
mod flows;
mod scopes;
