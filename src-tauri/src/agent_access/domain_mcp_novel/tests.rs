use super::*;
use crate::commands::{
    novel_continuity as continuity, novel_revisions as review, project_workspace as projects,
};
use crate::mcp::{auth, permissions, tools::run_tool_call};
use std::sync::{Arc, Mutex};

#[path = "tests/history_reads.rs"]
mod history_reads;

const PREVIEW: &str = "taskdock_novel_preview_continuity_review";
const CONVERT: &str = "taskdock_novel_convert_continuity_review";
const SOURCE: &str = "taskdock_novel_get_continuity_review_source";

struct Fixture {
    db: Arc<crate::db::Db>,
    ctx: ToolCtx,
    project: String,
    chapter: String,
    finding: String,
    round: String,
    events: Arc<Mutex<Vec<PlanningChanged>>>,
}
impl Fixture {
    fn new() -> Self {
        let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
        let project = projects::workspace_project_save_impl(
            &db,
            None,
            "MCP 连续性审校".into(),
            "novel".into(),
            None,
            None,
            None,
        )
        .unwrap()
        .id;
        let chapter = projects::novel_chapter_save_impl(
            &db,
            None,
            project.clone(),
            None,
            "原始章节".into(),
            None,
        )
        .unwrap()
        .id;
        projects::novel_chapter_save_content_impl(&db, &chapter, "正文原文".into()).unwrap();
        continuity::ai_import_impl(
            &db,
            &project,
            vec![continuity::NovelContinuityAiCandidate {
                title: "需要核实人物到场".into(),
                explanation: "AI 建议仍需作者确认".into(),
                severity: "high".into(),
                confidence: 0.7,
                target_type: "chapter".into(),
                target_id: chapter.clone(),
                scope_chapter_id: Some(chapter.clone()),
                scope_scene_id: None,
                evidence: vec![continuity::NovelContinuityEvidenceDraft {
                    ref_type: "chapter".into(),
                    ref_id: chapter.clone(),
                    role: "原文".into(),
                    label: "原始章节".into(),
                    excerpt: "原始证据".into(),
                }],
            }],
        )
        .unwrap();
        let finding = continuity::continuity_snapshot_impl(&db, &project)
            .unwrap()
            .findings[0]
            .id
            .clone();
        let round = review::review_round_save_impl(
            &db,
            &project,
            None,
            review::NovelReviewRoundDraft {
                name: "MCP 审校轮次".into(),
                goal: "作者复核".into(),
                scope_kind: "book".into(),
                scope_volume_id: None,
                scope_chapter_id: None,
                scope_scene_id: None,
                dimensions: vec!["连续性".into()],
                status: "active".into(),
            },
        )
        .unwrap()
        .id;
        let agent = auth::create_agent(&db, "continuity-review-mcp", "连续性 MCP").unwrap();
        auth::set_agent_scope(&db, &agent.info.id, "project_rw").unwrap();
        let agent = db
            .with_read(|conn| auth::find_agent_by_token(conn, &agent.token))
            .unwrap()
            .unwrap();
        auth::grant_project(&db, &agent.row_id, &project).unwrap();
        for capability in ["projects.read", "projects.write"] {
            permissions::grant(&db, &agent.row_id, capability, "").unwrap();
        }
        let events = Arc::new(Mutex::new(Vec::new()));
        let emitted = events.clone();
        let ctx = ToolCtx {
            db: db.clone(),
            agent,
            emit: Arc::new(move |event| emitted.lock().unwrap().push(event)),
        };
        Self {
            db,
            ctx,
            project,
            chapter,
            finding,
            round,
            events,
        }
    }
    fn preview(&self) -> Value {
        ok(
            &self.ctx,
            PREVIEW,
            json!({"project_id":self.project,"finding_id":self.finding,"review_round_id":self.round}),
        )
    }
    fn input(&self, preview: &Value, request: &str) -> Value {
        json!({
            "project_id":self.project,"finding_id":self.finding,"review_round_id":self.round,
            "expected_finding_revision":preview["finding"]["revision"],"expected_round_revision":preview["reviewRound"]["revision"],
            "preview_hash":preview["previewHash"],"confirm":true,"requestId":request,
        })
    }
    fn count(&self, table: &str) -> i64 {
        self.db
            .with_read(|conn| {
                Ok(conn.query_row(
                    &format!("SELECT COUNT(*) FROM {table} WHERE project_id=?1"),
                    [&self.project],
                    |row| row.get(0),
                )?)
            })
            .unwrap()
    }
}
fn ok(ctx: &ToolCtx, name: &str, args: Value) -> Value {
    let result = run_tool_call(ctx, name, &args).unwrap_or_else(|e| panic!("{name}: {e:?}"));
    assert_eq!(result["isError"], false, "{name}: {result}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}
fn business_error(ctx: &ToolCtx, name: &str, args: Value) {
    let result = run_tool_call(ctx, name, &args).unwrap();
    assert_eq!(result["isError"], true, "{name}: {result}");
}

#[test]
fn bridge_tools_have_exact_snake_case_schema_and_registry_mapping() {
    let defs = super::super::definitions_for_registry();
    for (op, name) in [
        ("novel.continuity_review.preview", PREVIEW),
        ("novel.continuity_review.convert", CONVERT),
        ("novel.continuity_review.source", SOURCE),
    ] {
        assert_eq!(tool_name(op), Some(name));
        assert!(super::super::is_owned(name));
        let def = defs.iter().find(|def| def.name == name).unwrap();
        assert_eq!(def.write, op.ends_with(".convert"));
        assert_eq!(def.input_schema["additionalProperties"], false);
        assert!(def.input_schema["properties"]["findingId"].is_null());
        assert!(def.input_schema["properties"]["request_id"].is_null());
    }
    let schema = schema_for("novel.continuity_review.convert").unwrap();
    assert_eq!(
        schema["required"],
        json!([
            "project_id",
            "finding_id",
            "review_round_id",
            "expected_finding_revision",
            "expected_round_revision",
            "preview_hash",
            "confirm",
            "requestId"
        ])
    );
    assert_eq!(schema["properties"]["confirm"]["const"], true);
    assert_eq!(
        schema_for("novel.continuity_review.source").unwrap()["oneOf"],
        json!([{"required":["issue_id"]},{"required":["finding_id"]}])
    );
    assert_eq!(
        super::super::write_operation(CONVERT)
            .unwrap()
            .resource_kind,
        "novel.review_issue"
    );
    assert!(super::super::write_operation(PREVIEW).is_none());
}

#[test]
fn mcp_conversion_replays_once_and_keeps_real_source_operation_and_event() {
    let f = Fixture::new();
    let preview = f.preview();
    let args = f.input(&preview, "mcp-bridge-once");
    let first = ok(&f.ctx, CONVERT, args.clone());
    assert_eq!(first["created"], true);
    assert_eq!(ok(&f.ctx, CONVERT, args), first);
    let mut repeated = f.input(&preview, "mcp-bridge-new-request");
    let second = ok(&f.ctx, CONVERT, repeated.clone());
    assert_eq!(second["created"], false);
    assert_eq!(second["issueId"], first["issueId"]);
    assert_eq!(f.count("novel_review_issues"), 1);
    assert_eq!(f.count("novel_continuity_review_links"), 1);
    assert_eq!(f.events.lock().unwrap().len(), 1);
    let events = f.events.lock().unwrap();
    assert_eq!(events[0].kind, "novel.review_issue");
    assert_eq!(events[0].project_id.as_deref(), Some(f.project.as_str()));
    assert!(events[0].revision.is_some());
    drop(events);
    let source = ok(
        &f.ctx,
        SOURCE,
        json!({"project_id":f.project,"issue_id":first["issueId"]}),
    );
    assert_eq!(source["snapshot"]["finding"]["source"], "ai_suggestion");
    assert_eq!(
        source["snapshot"]["finding"]["evidence"][0]["excerpt"],
        "原始证据"
    );
    assert_eq!(source["findingAvailable"], true);
    assert_eq!(
        ok(
            &f.ctx,
            SOURCE,
            json!({"project_id":f.project,"finding_id":f.finding})
        ),
        source
    );
    let pointer:(String,String,String)=f.db.with_read(|conn|Ok(conn.query_row(
        "SELECT resource_kind,resource_id,project_id FROM agent_operations WHERE request_id='mcp-bridge-once' AND status='committed'",
        [],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    )?)).unwrap();
    assert_eq!(
        pointer,
        (
            "novel.review_issue".into(),
            first["issueId"].as_str().unwrap().into(),
            f.project.clone()
        )
    );
    repeated["confirm"] = json!(false);
    business_error(&f.ctx, CONVERT, repeated);
}

#[path = "tests/boundaries.rs"]
mod boundaries;
