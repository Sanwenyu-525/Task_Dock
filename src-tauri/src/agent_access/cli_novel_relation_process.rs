//! 真实 CLI 总流程中的人物关系场景，共用隔离数据库和注册 Agent 调用器。
use super::*;

pub(super) fn verify_relations(db: &Db, invoke: &impl Fn(Vec<String>, i32) -> Value) {
    let write = |sub: &str, payload: &Value, request: &str, code: i32| {
        invoke(
            vec![
                "novel".into(),
                sub.into(),
                "save".into(),
                "--project-id".into(),
                "cli-novel".into(),
                "--payload".into(),
                payload.to_string(),
                "--request-id".into(),
                request.into(),
            ],
            code,
        )
    };
    let a = write(
        "character",
        &json!({"name":"关系甲"}),
        "relation-person-a",
        0,
    )["data"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let b = write(
        "character",
        &json!({"name":"关系乙"}),
        "relation-person-b",
        0,
    )["data"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let input = json!({"fromCharacterId":a,"toCharacterId":b,"relationType":"friend","description":"进程创建关系"});
    let first = write("relation", &input, "relation-create", 0);
    let id = first["data"]["id"].as_str().unwrap();
    assert_eq!(first["data"]["revision"], 1);
    let get = |project: &str| {
        vec![
            "novel".into(),
            "relation".into(),
            "get".into(),
            "--project-id".into(),
            project.into(),
            "--relation-id".into(),
            id.into(),
        ]
    };
    assert_eq!(
        invoke(get("cli-novel"), 0)["data"]["description"],
        "进程创建关系"
    );
    invoke(get("other-novel"), 6);
    let listed = invoke(
        vec![
            "novel".into(),
            "relation".into(),
            "list".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--character-id".into(),
            a.clone(),
        ],
        0,
    );
    assert_eq!(listed["data"].as_array().unwrap().len(), 1);
    let patch = json!({"id":id,"description":"进程局部更新","expectedRevision":1});
    assert_eq!(
        write("relation", &patch, "relation-patch", 0)["data"]["revision"],
        2
    );
    write("relation", &patch, "relation-stale", 5);
    assert_eq!(
        write("relation", &input, "relation-create", 0)["data"],
        first["data"]
    );
    assert_eq!(
        invoke(get("cli-novel"), 0)["data"]["description"],
        "进程局部更新"
    );
    crate::commands::novel_workspace::novel_character_relation_save_impl(
        db,
        Some(id.into()),
        "cli-novel".into(),
        a.clone(),
        b.clone(),
        "friend".into(),
        "UI 业务路径更新".into(),
    )
    .unwrap();
    let stale = json!({"id":id,"description":"旧稿","expectedRevision":2});
    write("relation", &stale, "relation-ui-stale", 5);
    assert!(
        crate::commands::novel_workspace::novel_character_relation_delete_checked_impl(
            db,
            id,
            Some(2)
        )
        .is_err()
    );
    assert_eq!(invoke(get("cli-novel"), 0)["data"]["revision"], 3);
    db.with_transaction(|conn| {
        conn.execute("INSERT INTO novel_relation_stages(id,project_id,relation_id,label,relation_type,change_reason,created_at,updated_at) VALUES ('process-stage','cli-novel',?1,'阶段','friend','旧','2026-11-30','2026-11-30')",[id])?;
        Ok(())
    }).unwrap();
    let preview_args = || {
        vec![
            "novel".into(),
            "relation".into(),
            "delete-impact".into(),
            "--project-id".into(),
            "cli-novel".into(),
            "--relation-id".into(),
            id.into(),
        ]
    };
    let first_preview = invoke(preview_args(), 0);
    assert_eq!(first_preview["data"]["impact"]["relationStages"], 1);
    let mut input = json!({"id":id,"expectedRevision":first_preview["data"]["target"]["revision"],
        "previewHash":first_preview["data"]["previewHash"],"confirm":false});
    let remove = |payload: &Value, request: &str, code: i32| {
        invoke(
            vec![
                "novel".into(),
                "relation".into(),
                "delete".into(),
                "--project-id".into(),
                "cli-novel".into(),
                "--payload".into(),
                payload.to_string(),
                "--request-id".into(),
                request.into(),
            ],
            code,
        )
    };
    remove(&input, "relation-delete-no-confirm", 4);
    input["confirm"] = json!(true);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_relation_stages SET change_reason='新' WHERE id='process-stage'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    remove(&input, "relation-delete-stale-stage", 5);
    let current_preview = invoke(preview_args(), 0);
    input["previewHash"] = current_preview["data"]["previewHash"].clone();
    let deleted = remove(&input, "relation-delete", 0);
    assert_eq!(deleted["data"]["deleted"], true);
    assert_eq!(deleted["data"]["impact"]["charactersDeleted"], 0);
    assert_eq!(
        remove(&input, "relation-delete", 0)["data"],
        deleted["data"]
    );
    invoke(get("cli-novel"), 6);
    let stages: i64 = db
        .with_read(|conn| {
            Ok(conn.query_row(
                "SELECT COUNT(*) FROM novel_relation_stages WHERE id='process-stage'",
                [],
                |r| r.get(0),
            )?)
        })
        .unwrap();
    assert_eq!(stages, 0);
    for person in [&a, &b] {
        let remaining = invoke(
            vec![
                "novel".into(),
                "character".into(),
                "get".into(),
                "--project-id".into(),
                "cli-novel".into(),
                "--character-id".into(),
                person.to_string(),
            ],
            0,
        );
        assert_eq!(remaining["data"]["id"].as_str(), Some(person.as_str()));
    }
}
