//! 章级目标 CLI 合同：目标版本、冻结重放、权限与事务原子性。
use super::*;
use crate::agent_access::domains::{novel, registry};
use crate::commands::project_workspace::{self as business, novel_chapter_goal as goal};

const PROJECT: &str = "cli-novel";

fn chapter(db: &Db) -> String {
    let row =
        business::novel_chapter_save_impl(db, None, PROJECT.into(), None, "本章目标".into(), None)
            .unwrap();
    business::novel_chapter_save_content_impl(db, &row.id, "  保留原稿🌊\n".into()).unwrap();
    row.id
}

fn arguments(project: &str, payload: Value) -> Vec<String> {
    vec![
        "novel".into(),
        "chapter".into(),
        "goal-save".into(),
        "--project-id".into(),
        project.into(),
        "--payload".into(),
        payload.to_string(),
    ]
}

fn command(
    db: &Db,
    p: &Principal,
    project: &str,
    payload: Value,
    request: &str,
) -> AppResult<Value> {
    execute_with_request(
        db,
        p,
        &Cli {
            json: true,
            limit: 50,
            offset: 0,
            fields: vec![],
        },
        arguments(project, payload),
        request,
        &store::NoGuard,
    )
    .map(|out| out.data)
}

#[test]
fn chapter_goal_cli_uses_goal_revision_and_freezes_replay_after_desktop_update() {
    let (db, p) = fixture("chapter-goal");
    let id = chapter(&db);
    let original = novel::get_chapter(&db, &p, PROJECT, &id).unwrap();
    assert_ne!(original.revision, original.chapter.goal_revision);
    let input = json!({"id":id,"targetWords":3000,"expectedRevision":0});
    let saved = command(&db, &p, PROJECT, input.clone(), "chapter-goal-set").unwrap();
    assert_eq!(saved["targetWords"], 3000);
    assert_eq!(saved["goalRevision"], 1);
    assert_eq!(saved["revision"], original.revision);
    assert_eq!(saved["updatedAt"], original.chapter.updated_at);
    let live = business::novel_chapter_get_impl(&db, &id).unwrap();
    assert_eq!(live.content, "  保留原稿🌊\n");
    assert_eq!(live.summary.content_sha256, original.chapter.content_sha256);
    goal::novel_chapter_goal_save_impl(&db, PROJECT, &id, 4000, 1).unwrap();
    assert_eq!(
        command(&db, &p, PROJECT, input, "chapter-goal-set").unwrap(),
        saved
    );
    assert_eq!(
        novel::get_chapter(&db, &p, PROJECT, &id)
            .unwrap()
            .chapter
            .target_words,
        Some(4000)
    );
    assert!(matches!(
        command(
            &db,
            &p,
            PROJECT,
            json!({"id":id,"targetWords":5000,"expectedRevision":1}),
            "chapter-goal-stale"
        ),
        Err(AppError::Conflict(_))
    ));
    let clear = json!({"id":id,"targetWords":0,"expectedRevision":2});
    let cleared = command(&db, &p, PROJECT, clear.clone(), "chapter-goal-clear").unwrap();
    assert!(cleared["targetWords"].is_null());
    assert_eq!(cleared["goalRevision"], 3);
    assert_eq!(
        command(&db, &p, PROJECT, clear, "chapter-goal-clear").unwrap(),
        cleared
    );
    assert!(matches!(
        command(
            &db,
            &p,
            PROJECT,
            json!({"id":id,"targetWords":1,"expectedRevision":3}),
            "chapter-goal-set"
        ),
        Err(AppError::Conflict(_))
    ));
    db.with_read(|conn| {
        let mut stmt = conn.prepare("SELECT resource_kind,resource_id,project_id,revision FROM agent_operations WHERE action='novel.chapter_goal.save' AND status='committed' ORDER BY revision")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?)))?.collect::<Result<Vec<_>,_>>()?;
        assert_eq!(rows, vec![("novel.chapter_goal".into(),id.clone(),PROJECT.into(),1),("novel.chapter_goal".into(),id.clone(),PROJECT.into(),3)]);
        Ok(())
    }).unwrap();
}

#[test]
fn chapter_goal_cli_rejects_malformed_contract_and_advertises_write_metadata() {
    let (db, p) = fixture("chapter-goal-contract");
    let id = chapter(&db);
    for (index, input) in [
        json!({"id":id,"targetWords":1}),
        json!({"targetWords":1,"expectedRevision":0}),
        json!({"id":id,"expectedRevision":0}),
        json!({"id":id,"targetWords":null,"expectedRevision":0}),
        json!({"id":id,"targetWords":1.5,"expectedRevision":0}),
        json!({"id":id,"targetWords":1,"expectedRevision":-1}),
        json!({"id":id,"targetWords":-1,"expectedRevision":0}),
        json!({"id":id,"targetWords":50000001,"expectedRevision":0}),
        json!({"id":id,"targetWords":1,"expectedRevision":0,"unknown":true}),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(command(&db, &p, PROJECT, input, &format!("bad-goal-{index}")).is_err());
    }
    assert_eq!(
        business::novel_chapter_get_impl(&db, &id)
            .unwrap()
            .summary
            .goal_revision,
        0
    );
    let def = registry::find_operation("novel.chapter_goal.save").unwrap();
    assert_eq!(def.resource_kind, "novel.chapter_goal");
    assert!(def.revision_required && def.request_id_required);
    assert_eq!(def.interfaces, &[registry::Interface::Cli]);
    assert_eq!(def.max_payload_bytes, Some(4096));
    let args = arguments(
        PROJECT,
        json!({"id":id,"targetWords":1,"expectedRevision":0}),
    );
    assert_eq!(
        classify_cli_write(&args),
        Some(("novel.chapter_goal.save", "novel.chapter_goal", id.clone()))
    );
    let result = cli_operation_result(
        &json!({"id":id,"projectId":PROJECT,"revision":90,"goalRevision":2}),
        "novel.chapter_goal",
    );
    assert_eq!(result.revision, Some(2));
    assert!(USAGE.contains("taskdock novel chapter goal-save --project-id ID"));
    assert!(USAGE.contains("expectedRevision 取章节摘要的 goalRevision"));
}

#[test]
fn chapter_goal_cli_scopes_resources_and_rechecks_archive_and_revocation_on_replay() {
    let (db, p) = fixture("chapter-goal-policy");
    let id = chapter(&db);
    let other = business::workspace_project_save_impl(
        &db,
        None,
        "另一本书".into(),
        "novel".into(),
        None,
        None,
        None,
    )
    .unwrap();
    let foreign = business::novel_chapter_save_impl(
        &db,
        None,
        other.id.clone(),
        None,
        "不可访问".into(),
        None,
    )
    .unwrap();
    for inaccessible in [&foreign.id, "不存在"] {
        let result = command(
            &db,
            &p,
            PROJECT,
            json!({"id":inaccessible,"targetWords":1,"expectedRevision":0}),
            &format!("foreign-{inaccessible}"),
        );
        assert!(matches!(result, Err(AppError::Forbidden(_))));
    }
    let input = json!({"id":id,"targetWords":3000,"expectedRevision":0});
    command(&db, &p, PROJECT, input.clone(), "chapter-goal-policy-set").unwrap();
    business::workspace_project_set_status_impl(&db, PROJECT, "archived".into()).unwrap();
    assert!(command(&db, &p, PROJECT, input.clone(), "chapter-goal-policy-set").is_err());
    assert!(command(
        &db,
        &p,
        PROJECT,
        json!({"id":id,"targetWords":0,"expectedRevision":1}),
        "chapter-goal-archived"
    )
    .is_err());
    business::workspace_project_set_status_impl(&db, PROJECT, "active".into()).unwrap();
    crate::mcp::permissions::revoke(
        &db,
        p.agent_row_id.as_deref().unwrap(),
        "projects.write",
        "",
    )
    .unwrap();
    assert!(command(&db, &p, PROJECT, input, "chapter-goal-policy-set").is_err());
    assert_eq!(
        business::novel_chapter_get_impl(&db, &id)
            .unwrap()
            .summary
            .target_words,
        Some(3000)
    );
}

struct FailCompletion;
impl store::WriteGuard for FailCompletion {
    fn check(&self, _: &rusqlite::Connection) -> AppResult<()> {
        Ok(())
    }
    fn complete(&self, _: &rusqlite::Connection) -> AppResult<()> {
        Err(AppError::Conflict("测试目标事务收尾失败".into()))
    }
}

#[test]
fn chapter_goal_cli_rolls_back_target_version_operation_and_response_together() {
    let (db, p) = fixture("chapter-goal-rollback");
    let id = chapter(&db);
    let input = novel::SaveChapterGoalInput {
        id: id.clone(),
        target_words: 3000,
        expected_revision: 0,
    };
    assert!(novel::save_chapter_goal(
        &db,
        &p,
        PROJECT,
        input,
        "chapter-goal-rollback",
        &FailCompletion
    )
    .is_err());
    let row = business::novel_chapter_get_impl(&db, &id).unwrap();
    assert_eq!(
        (row.summary.target_words, row.summary.goal_revision),
        (None, 0)
    );
    db.with_read(|conn| {
        let committed:i64 = conn.query_row("SELECT COUNT(*) FROM agent_operations WHERE action='novel.chapter_goal.save' AND status='committed'", [], |r| r.get(0))?;
        assert_eq!(committed,0);
        let cached:i64 = conn.query_row("SELECT COUNT(*) FROM agent_request_cache WHERE idempotency_key='chapter-goal-rollback' AND state='done'", [], |r| r.get(0))?;
        assert_eq!(cached,0);
        Ok(())
    }).unwrap();
    let saved = command(
        &db,
        &p,
        PROJECT,
        json!({"id":id,"targetWords":3000,"expectedRevision":0}),
        "chapter-goal-rollback",
    )
    .unwrap();
    assert_eq!(saved["goalRevision"], 1);
}

#[test]
fn chapter_goal_cli_payload_file_has_same_contract_and_refuses_extra_arguments() {
    let (db, p) = fixture("chapter-goal-file");
    let id = chapter(&db);
    let root =
        std::env::temp_dir().join(format!("td-chapter-goal-payload-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&root).unwrap();
    let path = root.join("本章目标.json");
    std::fs::write(
        &path,
        json!({"id":id,"targetWords":50000000,"expectedRevision":0}).to_string(),
    )
    .unwrap();
    let args = vec![
        "novel".into(),
        "chapter".into(),
        "goal-save".into(),
        "--project-id".into(),
        PROJECT.into(),
        "--payload-file".into(),
        path.to_str().unwrap().into(),
    ];
    let cli = Cli {
        json: true,
        limit: 50,
        offset: 0,
        fields: vec![],
    };
    let saved = execute_with_request(
        &db,
        &p,
        &cli,
        args.clone(),
        "chapter-goal-file",
        &store::NoGuard,
    )
    .unwrap();
    assert_eq!(saved.data["targetWords"], 50000000);
    let mut extra = args;
    extra.extend(["--chapter-id".into(), id.clone()]);
    assert!(
        execute_with_request(&db, &p, &cli, extra, "chapter-goal-extra", &store::NoGuard).is_err()
    );
    assert_eq!(
        business::novel_chapter_get_impl(&db, &id)
            .unwrap()
            .summary
            .goal_revision,
        1
    );
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn chapter_goal_cli_refuses_merged_source_without_rebinding_goal() {
    let (db, p) = fixture("chapter-goal-merge");
    let target = chapter(&db);
    let source = chapter(&db);
    goal::novel_chapter_goal_save_impl(&db, PROJECT, &source, 2000, 0).unwrap();
    let input = business::chapter_merge::NovelChapterMergeInput {
        target_chapter_id: target.clone(),
        source_chapter_id: source.clone(),
    };
    let preview =
        business::chapter_merge::novel_chapter_merge_preview_impl(&db, PROJECT, input.clone())
            .unwrap();
    business::chapter_merge::novel_chapter_merge_apply_impl(
        &db,
        PROJECT,
        input,
        &preview.preview_hash,
    )
    .unwrap();
    assert!(matches!(
        command(
            &db,
            &p,
            PROJECT,
            json!({"id":source,"targetWords":0,"expectedRevision":1}),
            "chapter-goal-merged"
        ),
        Err(AppError::Forbidden(_))
    ));
    assert_eq!(
        business::novel_chapter_get_impl(&db, &source)
            .unwrap()
            .summary
            .target_words,
        Some(2000)
    );
    assert!(business::novel_chapter_get_impl(&db, &target)
        .unwrap()
        .summary
        .target_words
        .is_none());
}
