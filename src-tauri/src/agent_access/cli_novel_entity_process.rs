//! 六项剩余业务走独立注册Agent进程，含解绑/实体删除后冻结重放。
use super::*;
fn call(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    group: &str,
    action: &str,
    flags: Vec<String>,
    code: i32,
) -> Value {
    let mut args = vec![
        "novel".into(),
        group.into(),
        action.into(),
        "--project-id".into(),
        "cli-novel".into(),
    ];
    args.extend(flags);
    invoke(args, code)["data"].clone()
}
fn write(
    invoke: &impl Fn(Vec<String>, i32) -> Value,
    group: &str,
    action: &str,
    input: Value,
    request: &str,
    code: i32,
) -> Value {
    call(
        invoke,
        group,
        action,
        vec![
            "--payload".into(),
            input.to_string(),
            "--request-id".into(),
            request.into(),
        ],
        code,
    )
}
pub(super) fn verify_entities(db: &Db, invoke: &impl Fn(Vec<String>, i32) -> Value) {
    let ch = write(
        invoke,
        "chapter",
        "save",
        json!({"title":"引用进程章"}),
        "entity-process-ch",
        0,
    );
    let cid = ch["id"].as_str().unwrap();
    let a = write(
        invoke,
        "character",
        "save",
        json!({"name":"删除进程人物"}),
        "entity-process-a",
        0,
    );
    let b = write(
        invoke,
        "character",
        "save",
        json!({"name":"保留进程人物"}),
        "entity-process-b",
        0,
    );
    let world = write(
        invoke,
        "worldview",
        "save",
        json!({"name":"删除进程设定","kind":"location"}),
        "entity-process-w",
        0,
    );
    let snap = || {
        call(
            invoke,
            "ref",
            "snapshot",
            vec!["--chapter-id".into(), cid.into()],
            0,
        )
    };
    let base = snap()["refsRevision"].as_i64().unwrap();
    let add = |entity: &Value, revision: i64, request: &str| {
        write(
            invoke,
            "ref",
            "add",
            json!({"chapterId":cid,"entityType":"character","entityId":entity["id"],"expectedRevision":revision}),
            request,
            0,
        )
    };
    let ar = add(&a, base, "entity-process-ref-a");
    let br = add(&b, base + 1, "entity-process-ref-b");
    let id = ar["id"].as_str().unwrap();
    assert_eq!(
        call(invoke, "ref", "get", vec!["--ref-id".into(), id.into()], 0)["revision"],
        base + 2
    );
    write(
        invoke,
        "ref",
        "update",
        json!({"id":id,"expectedRevision":base+2,"note":"进程备注","appearanceType":"voice"}),
        "entity-process-ref-update",
        0,
    );
    write(
        invoke,
        "ref",
        "reorder",
        json!({"chapterId":cid,"entityType":"character","expectedRevision":base+3,"orderedRefIds":[br["id"],id]}),
        "entity-process-ref-order",
        0,
    );
    assert_eq!(snap()["refs"][0]["id"], br["id"]);
    write(
        invoke,
        "ref",
        "update",
        json!({"id":id,"expectedRevision":base+2,"note":"过期"}),
        "entity-process-ref-stale",
        5,
    );
    let preview = call(
        invoke,
        "ref",
        "delete-impact",
        vec!["--ref-id".into(), id.into()],
        0,
    );
    let input = json!({"id":id,"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true});
    let deleted = write(
        invoke,
        "ref",
        "delete",
        input.clone(),
        "entity-process-unlink",
        0,
    );
    assert_eq!(
        write(invoke, "ref", "delete", input, "entity-process-unlink", 0),
        deleted
    );
    write(
        invoke,
        "ref",
        "add",
        json!({"chapterId":cid,"entityType":"worldview","entityId":world["id"],"expectedRevision":base+5}),
        "entity-process-world-ref",
        0,
    );
    for (kind, entity, flag) in [
        ("character", &a, "--character-id"),
        ("worldview", &world, "--entry-id"),
    ] {
        let target = entity["id"].as_str().unwrap();
        let preview = call(
            invoke,
            kind,
            "delete-impact",
            vec![flag.into(), target.into()],
            0,
        );
        let input = json!({"id":target,"expectedRevision":preview["target"]["revision"],"previewHash":preview["previewHash"],"confirm":true});
        let response = write(
            invoke,
            kind,
            "delete",
            input.clone(),
            &format!("entity-process-delete-{kind}"),
            0,
        );
        assert_eq!(response["deleted"], true);
        assert_eq!(
            write(
                invoke,
                kind,
                "delete",
                input,
                &format!("entity-process-delete-{kind}"),
                0
            ),
            response
        );
    }
    assert_eq!(snap()["refsRevision"], base + 7);
    assert_eq!(snap()["refs"].as_array().unwrap().len(), 1);
    db.with_read(|c| {
        let n: i64 = c.query_row(
            "SELECT COUNT(*) FROM novel_chapters WHERE id=?1",
            [cid],
            |r| r.get(0),
        )?;
        assert_eq!(n, 1);
        Ok(())
    })
    .unwrap();
}
