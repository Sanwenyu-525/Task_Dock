//! 独立 CLI 进程中的弧光、节点、关系阶段与确认删除闭环。
use super::*;
fn command(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    sub: &str,
    action: &str,
    id: Option<&str>,
    payload: Option<Value>,
    request: &str,
    code: i32,
) -> Value {
    let mut args = vec![
        "novel".into(),
        sub.into(),
        action.into(),
        "--project-id".into(),
        "cli-novel".into(),
    ];
    if let Some(id) = id {
        let flag = match sub {
            "arc" => "--arc-id",
            "arc-node" => "--node-id",
            "relation-stage" => "--stage-id",
            "character" => "--character-id",
            _ => unreachable!(),
        };
        args.extend([flag.into(), id.into()]);
    }
    if let Some(payload) = payload {
        args.extend([
            "--payload".into(),
            payload.to_string(),
            "--request-id".into(),
            request.into(),
        ]);
    }
    invoke(args, code)["data"].clone()
}
fn deletion(preview: &Value) -> Value {
    json!({"id":preview["target"]["id"],"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true})
}
pub(super) fn verify_arcs(db: &Db, invoke: &impl Fn(Vec<String>, i32) -> Value) {
    let a = command(
        invoke,
        "character",
        "save",
        None,
        Some(json!({"name":"弧光甲"})),
        "arc-person-a",
        0,
    )["id"]
        .as_str()
        .unwrap()
        .to_string();
    let b = command(
        invoke,
        "character",
        "save",
        None,
        Some(json!({"name":"弧光乙"})),
        "arc-person-b",
        0,
    )["id"]
        .as_str()
        .unwrap()
        .to_string();
    let first = command(
        invoke,
        "arc",
        "save",
        None,
        Some(json!({"draft":{"characterId":a,"title":"成长弧光","premise":"原概述"}})),
        "process-arc",
        0,
    );
    let arc = first["id"].as_str().unwrap();
    assert_eq!(first["revision"], 1);
    assert_eq!(command(invoke, "arc", "get", Some(arc), None, "", 0), first);
    command(
        invoke,
        "arc",
        "save",
        None,
        Some(json!({"draft":{"characterId":a,"title":"拼写错误","titel":"拒绝"}})),
        "process-arc-bad",
        4,
    );
    invoke(
        vec![
            "novel".into(),
            "arc".into(),
            "get".into(),
            "--project-id".into(),
            "other-novel".into(),
            "--arc-id".into(),
            arc.into(),
        ],
        6,
    );
    let node_input = json!({"arcId":arc,"draft":{"title":"关键选择","description":"节点原稿"}});
    let node = command(
        invoke,
        "arc-node",
        "save",
        None,
        Some(node_input.clone()),
        "process-node",
        0,
    );
    let node_id = node["id"].as_str().unwrap();
    assert_eq!(node["revision"], 1);
    assert_eq!(
        command(invoke, "arc", "get", Some(arc), None, "", 0)["revision"],
        2
    );
    command(
        invoke,
        "arc",
        "save",
        None,
        Some(json!({"id":arc,"expectedRevision":1,"draft":{"characterId":a,"title":"过期父稿"}})),
        "process-arc-stale",
        5,
    );
    let draft =
        serde_json::from_value(json!({"title":"UI 节点","description":"界面修改"})).unwrap();
    crate::commands::novel_arcs_threads::character_arc_node_save_checked_impl(
        db,
        "cli-novel",
        arc,
        Some(node_id.into()),
        draft,
        Some(1),
    )
    .unwrap();
    command(
        invoke,
        "arc-node",
        "save",
        None,
        Some(json!({"id":node_id,"arcId":arc,"expectedRevision":1,"draft":{"title":"过期节点"}})),
        "process-node-stale",
        5,
    );
    assert_eq!(
        command(
            invoke,
            "arc-node",
            "save",
            None,
            Some(node_input),
            "process-node",
            0
        ),
        node
    );
    assert_eq!(
        command(invoke, "arc-node", "get", Some(node_id), None, "", 0)["description"],
        "界面修改"
    );

    let rel = command(
        invoke,
        "relation",
        "save",
        None,
        Some(json!({"fromCharacterId":a,"toCharacterId":b,"relationType":"friend"})),
        "process-stage-relation",
        0,
    )["id"]
        .as_str()
        .unwrap()
        .to_string();
    let stage_input =
        json!({"relationId":rel,"draft":{"label":"相识","relationType":"friend","isCurrent":true}});
    let stage = command(
        invoke,
        "relation-stage",
        "save",
        None,
        Some(stage_input.clone()),
        "process-stage-first",
        0,
    );
    let stage_id = stage["id"].as_str().unwrap();
    let second = command(
        invoke,
        "relation-stage",
        "save",
        None,
        Some(
            json!({"relationId":rel,"draft":{"label":"反目","relationType":"enemy","isCurrent":true}}),
        ),
        "process-stage-second",
        0,
    );
    let demoted = command(invoke, "relation-stage", "get", Some(stage_id), None, "", 0);
    assert_eq!(demoted["revision"], 2);
    assert_eq!(demoted["isCurrent"], false);
    assert_eq!(
        command(
            invoke,
            "relation-stage",
            "save",
            None,
            Some(stage_input),
            "process-stage-first",
            0
        ),
        stage
    );
    assert_eq!(
        command(
            invoke,
            "relation-stage",
            "get",
            Some(second["id"].as_str().unwrap()),
            None,
            "",
            0
        )["isCurrent"],
        true
    );
    let preview = command(
        invoke,
        "relation-stage",
        "delete-impact",
        Some(stage_id),
        None,
        "",
        0,
    );
    let mut input = deletion(&preview);
    input["confirm"] = json!(false);
    command(
        invoke,
        "relation-stage",
        "delete",
        None,
        Some(input),
        "process-stage-no-confirm",
        4,
    );
    let input = deletion(&preview);
    let result = command(
        invoke,
        "relation-stage",
        "delete",
        None,
        Some(input.clone()),
        "process-stage-delete",
        0,
    );
    assert_eq!(result["deleted"], true);
    assert_eq!(
        command(
            invoke,
            "relation-stage",
            "delete",
            None,
            Some(input),
            "process-stage-delete",
            0
        ),
        result
    );
    command(invoke, "relation-stage", "get", Some(stage_id), None, "", 6);

    let extra = command(
        invoke,
        "arc-node",
        "save",
        None,
        Some(json!({"arcId":arc,"draft":{"title":"待解除节点"}})),
        "process-extra-node",
        0,
    );
    let extra_id = extra["id"].as_str().unwrap();
    let preview = command(
        invoke,
        "arc-node",
        "delete-impact",
        Some(extra_id),
        None,
        "",
        0,
    );
    let input = deletion(&preview);
    let removed = command(
        invoke,
        "arc-node",
        "delete",
        None,
        Some(input.clone()),
        "process-extra-delete",
        0,
    );
    assert_eq!(removed["deleted"], true);
    assert_eq!(
        command(
            invoke,
            "arc-node",
            "delete",
            None,
            Some(input),
            "process-extra-delete",
            0
        ),
        removed
    );
    command(invoke, "arc-node", "get", Some(extra_id), None, "", 6);
    command(invoke, "arc", "get", Some(arc), None, "", 0);

    let old = command(invoke, "arc", "delete-impact", Some(arc), None, "", 0);
    assert_eq!(old["impact"]["arcNodes"], 1);
    db.with_transaction(|conn| {
        conn.execute(
            "UPDATE novel_character_arc_nodes SET description='同时间变更' WHERE id=?1",
            [node_id],
        )?;
        Ok(())
    })
    .unwrap();
    command(
        invoke,
        "arc",
        "delete",
        None,
        Some(deletion(&old)),
        "process-arc-stale-preview",
        5,
    );
    let current = command(invoke, "arc", "delete-impact", Some(arc), None, "", 0);
    let input = deletion(&current);
    let removed = command(
        invoke,
        "arc",
        "delete",
        None,
        Some(input.clone()),
        "process-arc-delete",
        0,
    );
    assert_eq!(removed["impact"]["arcNodes"], 1);
    assert_eq!(removed["impact"]["charactersDeleted"], 0);
    assert_eq!(
        command(
            invoke,
            "arc",
            "delete",
            None,
            Some(input),
            "process-arc-delete",
            0
        ),
        removed
    );
    command(invoke, "arc", "get", Some(arc), None, "", 6);
    command(invoke, "arc-node", "get", Some(node_id), None, "", 6);
    command(invoke, "character", "get", Some(&a), None, "", 0);
    command(invoke, "character", "get", Some(&b), None, "", 0);
}
