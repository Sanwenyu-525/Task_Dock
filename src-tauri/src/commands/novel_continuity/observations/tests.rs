use super::*;
use crate::agent_access::{Principal, Source};
use crate::commands::{novel_arcs_threads as threads, project_workspace as projects};

const RULE: &str = "thread.expected_position_reached";

struct Fixture {
    db: Db,
    project: String,
    chapter: String,
    thread: String,
    finding: String,
}

impl Fixture {
    fn new() -> Self {
        let db = Db::open_in_memory().unwrap();
        let project = projects::workspace_project_save_impl(
            &db,
            None,
            "逐次检查证据".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        let chapter = make_chapter(&db, &project, "第一章");
        projects::novel_chapter_save_content_impl(&db, &chapter, "钟摆原稿。".into()).unwrap();
        let thread = threads::story_thread_save_impl(&db, &project, None, thread_draft("planted"))
            .unwrap()
            .id;
        threads::story_thread_links_set_impl(
            &db,
            &project,
            &thread,
            vec![threads::NovelStoryThreadLinkDraft {
                role: "expected_payoff".into(),
                target_type: "chapter".into(),
                target_id: chapter.clone(),
                note: "回收位置".into(),
            }],
        )
        .unwrap();
        continuity_run_impl(&db, &project, "book", None, vec![RULE.into()]).unwrap();
        let finding = continuity_versioned_snapshot_impl(&db, &project)
            .unwrap()
            .findings
            .into_iter()
            .find(|row| row.finding.rule_id == RULE)
            .unwrap()
            .finding
            .id;
        Self {
            db,
            project,
            chapter,
            thread,
            finding,
        }
    }

    fn run(&self) -> NovelContinuityRunResult {
        continuity_run_impl(&self.db, &self.project, "book", None, vec![RULE.into()]).unwrap()
    }

    fn finding(&self) -> VersionedContinuityFinding {
        self.db
            .with_read(|conn| read_versioned_finding(conn, &self.project, &self.finding))
            .unwrap()
    }

    fn page(&self) -> NovelContinuityObservationPage {
        self.db
            .with_read(|conn| {
                let tx = conn.unchecked_transaction()?;
                let result = list_continuity_observations_in_conn(
                    &tx,
                    &self.project,
                    &self.finding,
                    100,
                    0,
                )?;
                tx.commit()?;
                Ok(result)
            })
            .unwrap()
    }

    fn set_thread(&self, status: &str) {
        let row = threads::story_thread_snapshot_impl(&self.db, &self.project)
            .unwrap()
            .threads
            .into_iter()
            .find(|row| row.id == self.thread)
            .unwrap();
        threads::story_thread_save_checked_impl(
            &self.db,
            &self.project,
            Some(self.thread.clone()),
            thread_draft(status),
            Some(row.revision),
        )
        .unwrap();
    }

    fn mark(&self, status: &str) {
        finding_update_checked_impl(
            &self.db,
            &self.project,
            &self.finding,
            status,
            "作者核对后的明确决定",
            Some(self.finding().revision),
        )
        .unwrap();
    }

    fn require(&self, id: &str, outcome: &str) -> AppResult<NovelContinuityObservation> {
        self.db.with_transaction(|conn| {
            require_current_continuity_observation_in_conn(
                conn,
                &self.project,
                id,
                &self.finding,
                outcome,
            )
        })
    }
}

fn thread_draft(status: &str) -> threads::NovelStoryThreadDraft {
    threads::NovelStoryThreadDraft {
        thread_kind: "foreshadow".into(),
        title: "钟摆的来历".into(),
        description: String::new(),
        status: status.into(),
        importance: 3,
        expected_payoff: String::new(),
        actual_payoff: String::new(),
        status_reason: "作者更新回收事实".into(),
    }
}

fn make_chapter(db: &Db, project: &str, title: &str) -> String {
    projects::novel_chapter_save_impl(db, None, project.into(), None, title.into(), None)
        .unwrap()
        .id
}

fn scalar(db: &Db, sql: &str) -> i64 {
    db.with_read(|conn| Ok(conn.query_row(sql, [], |row| row.get(0))?))
        .unwrap()
}

fn ai(chapter: &str, title: &str) -> NovelContinuityAiCandidate {
    NovelContinuityAiCandidate {
        title: title.into(),
        explanation: "待作者核对的建议".into(),
        severity: "medium".into(),
        confidence: 0.6,
        target_type: "chapter".into(),
        target_id: chapter.into(),
        scope_chapter_id: Some(chapter.into()),
        scope_scene_id: None,
        evidence: Vec::new(),
    }
}

mod baselines;
mod flows;
mod safety;
