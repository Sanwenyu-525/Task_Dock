use super::*;
use chrono::{DateTime, Duration, Utc};
use rusqlite::types::Value;
use task_dock_lib::collab::model::IssueInput;
use task_dock_lib::commands::development_lifecycle_actions::{
    create_issue_for_lifecycle_at, preview_issue_for_lifecycle_at, LifecycleIssueConfirmation,
    LifecycleIssuePreview,
};

#[path = "intake_atomicity.rs"]
mod atomicity;
#[path = "intake_confirm.rs"]
mod confirm;
#[path = "issue_journey.rs"]
mod journey;

const TABLES: &[&str] = &[
    "collab_issues",
    "collab_audit",
    "collab_issue_links",
    "collab_issue_feature_links",
    "collab_issue_task_links",
    "collab_plan_links",
    "planning_feature_task_links",
    "development_lifecycle_operations",
    "project_events",
];

#[derive(Debug, PartialEq)]
struct State {
    total_changes: i64,
    tables: Vec<Vec<Vec<Value>>>,
}

fn state(db: &Db) -> State {
    db.with_conn(|conn| {
        let mut tables = Vec::new();
        for table in TABLES {
            let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))?;
            let columns = stmt.column_count();
            let rows = stmt.query_map([], |row| {
                (0..columns).map(|column| row.get(column)).collect()
            })?;
            tables.push(rows.collect::<rusqlite::Result<Vec<Vec<Value>>>>()?);
        }
        Ok(State {
            total_changes: conn.query_row("SELECT total_changes()", [], |row| row.get(0))?,
            tables,
        })
    })
    .unwrap()
}

fn execute(db: &Db, sql: &str) {
    db.with_transaction(|conn| {
        conn.execute_batch(sql)?;
        Ok(())
    })
    .unwrap();
}

fn fixture(db: &Db) {
    seed_lifecycle_fixture(db);
    execute(db, "INSERT INTO collab_issues(id,project_id,kind,title,description,status,created_at,updated_at)
        VALUES ('candidate-a','current','feature','保存筛选条件','切换项目后保留筛选条件','open','2026-12-07','2026-12-07'),
               ('candidate-z','current','feature','保存筛选条件','切换项目后保留筛选条件','resolved','2026-12-07','2026-12-07'),
               ('other-kind','current','improvement','保存筛选条件','切换项目后保留筛选条件','open','2026-12-07','2026-12-07'),
               ('other-bug','current','bug','保存筛选条件','切换项目后保留筛选条件','open','2026-12-07','2026-12-07'),
               ('archived-candidate','current','feature','保存筛选条件','切换项目后保留筛选条件','archived','2026-12-07','2026-12-07'),
               ('other-plan','old','feature','保存筛选条件','切换项目后保留筛选条件','open','2026-12-07','2026-12-07'),
               ('other-project','foreign','feature','保存筛选条件','切换项目后保留筛选条件','open','2026-12-07','2026-12-07');");
    execute(db, "INSERT INTO collab_issues(id,project_id,workspace_project_id,kind,title,description,status,created_at,updated_at)
        VALUES ('mismatched-owner','current','b','feature','保存筛选条件','切换项目后保留筛选条件','open','2026-12-07','2026-12-07');");
}

fn database() -> Db {
    let db = Db::open_in_memory().unwrap();
    fixture(&db);
    db
}

fn now() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-12-08T04:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
}

fn input() -> IssueInput {
    IssueInput {
        kind: "feature".into(),
        title: "保存筛选条件".into(),
        description: "切换项目后保留筛选条件".into(),
        impact: "重复操作影响日常工作".into(),
        priority: Some("P1".into()),
        acceptance: "重开页面仍显示之前选择的条件".into(),
        assignee: "开发者".into(),
        client_request_id: Some("intake-request".into()),
        ..Default::default()
    }
}

fn preview(db: &Db, input: &IssueInput) -> LifecycleIssuePreview {
    preview_issue_for_lifecycle_at(db, "a", "current", input, now()).unwrap()
}

fn confirmation(preview: &LifecycleIssuePreview) -> LifecycleIssueConfirmation {
    LifecycleIssueConfirmation {
        preview_token: preview.preview_token.clone(),
        confirmed: true,
    }
}

#[test]
fn preview_reads_real_scoped_candidates_without_any_database_write() {
    let db = database();
    let before = state(&db);
    let preview = preview(&db, &input());
    assert_eq!(state(&db), before, "预览不能留下需求、审计、关系或临时写入");
    assert_eq!(
        preview
            .candidates
            .iter()
            .map(|item| item.id.as_str())
            .collect::<Vec<_>>(),
        ["candidate-a", "candidate-z"]
    );
    let candidate = &preview.candidates[0];
    assert_eq!(candidate.title, "保存筛选条件");
    assert_eq!(candidate.kind, "feature");
    assert_eq!(candidate.status, "open");
    assert_eq!(candidate.priority, "P2");
    assert_eq!(candidate.revision, 1);
    assert_eq!(candidate.score, 1.0);
    assert!(!candidate.reason.is_empty());
    assert!(preview.scope.same_planning_project);
    assert!(!preview.scope.include_archived);
    assert_eq!(preview.scope.kind, "feature");
    assert!(!preview.preview_token.is_empty());
    assert!(!preview.input_digest.is_empty());
    assert!(!preview.candidate_digest.is_empty());
    assert_eq!(
        DateTime::parse_from_rfc3339(&preview.expires_at).unwrap()
            - DateTime::parse_from_rfc3339(&preview.previewed_at).unwrap(),
        Duration::minutes(10)
    );
}

#[test]
fn preview_keeps_existing_same_kind_rule_including_for_bug_and_improvement() {
    let db = database();
    for (kind, expected) in [("bug", "other-bug"), ("improvement", "other-kind")] {
        let input = IssueInput {
            kind: kind.into(),
            ..input()
        };
        let preview = preview(&db, &input);
        assert_eq!(preview.scope.kind, kind);
        assert_eq!(preview.candidates.len(), 1);
        assert_eq!(preview.candidates[0].id, expected);
        assert_eq!(preview.candidates[0].kind, kind);
    }
}

#[test]
fn preview_rejects_a_single_unicode_character_after_trimming_without_database_writes() {
    let db = database();
    let input = IssueInput {
        title: " \t需\n ".into(),
        ..input()
    };
    let before = state(&db);
    let error = preview_issue_for_lifecycle_at(&db, "a", "current", &input, now()).unwrap_err();
    assert!(matches!(error, AppError::Validation(_)));
    assert_eq!(
        serde_json::to_value(error).unwrap()["code"],
        "VALIDATION_ERROR"
    );
    assert_eq!(
        state(&db),
        before,
        "短标题校验不能改变需求、审计或数据库总变更数"
    );
}

#[test]
fn preview_and_creation_reject_archived_or_foreign_scope_without_writes() {
    let db = database();
    let input = input();
    let confirmation = confirmation(&preview(&db, &input));
    for (root, plan) in [("a", "foreign"), ("b", "current"), ("a", "missing")] {
        let before = state(&db);
        assert!(matches!(
            preview_issue_for_lifecycle_at(&db, root, plan, &input, now()),
            Err(AppError::NotFound(_))
        ));
        assert!(matches!(
            create_issue_for_lifecycle_at(&db, root, plan, &input, Some(&confirmation), now()),
            Err(AppError::NotFound(_))
        ));
        assert_eq!(state(&db), before);
    }
    for sql in [
        "UPDATE planning_projects SET archived=1 WHERE id='current'",
        "UPDATE planning_projects SET archived=0 WHERE id='current'; UPDATE workspace_projects SET status='archived' WHERE id='a'",
    ] {
        execute(&db, sql);
        let before = state(&db);
        assert!(matches!(preview_issue_for_lifecycle_at(&db, "a", "current", &input, now()), Err(AppError::Forbidden(_))));
        assert!(matches!(create_issue_for_lifecycle_at(&db, "a", "current", &input, Some(&confirmation), now()), Err(AppError::Forbidden(_))));
        assert_eq!(state(&db), before, "归档前取得的预览也不能写入");
    }
}

#[test]
fn preview_reports_recent_scan_and_candidate_limits_without_claiming_complete_results() {
    let db = database();
    execute(&db, "WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<45)
        INSERT INTO collab_issues(id,project_id,kind,title,description,status,created_at,updated_at)
        SELECT printf('many-%02d',x),'current','feature','保存筛选条件','切换项目后保留筛选条件','open','2026-12-08','2026-12-08' FROM n;");
    let before = state(&db);
    let preview = preview(&db, &input());
    assert_eq!(preview.candidates.len(), 8);
    assert_eq!(preview.scope.scanned, 40);
    assert_eq!(preview.scope.scan_limit, 40);
    assert_eq!(preview.scope.candidate_limit, 8);
    assert!(preview.scope.total > preview.scope.scanned);
    assert!(preview.scope.truncated);
    assert_eq!(state(&db), before);
}
