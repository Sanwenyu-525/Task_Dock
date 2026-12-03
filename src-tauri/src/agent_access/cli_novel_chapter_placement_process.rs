//! 注册Agent跨进程移卷：失配、父版本、旧草稿冲突和移回恢复。
use super::*;
pub(super) fn verify_chapter_placement(invoke: &impl Fn(Vec<String>, i32) -> Value) {
    let call = |group: &str,
                action: &str,
                payload: Option<Value>,
                flags: Vec<String>,
                request: &str,
                code: i32| {
        let mut args = vec![
            "novel".into(),
            group.into(),
            action.into(),
            "--project-id".into(),
            "cli-novel".into(),
        ];
        if let Some(input) = payload {
            args.extend([
                "--payload".into(),
                input.to_string(),
                "--request-id".into(),
                request.into(),
            ]);
        }
        args.extend(flags);
        invoke(args, code)["data"].clone()
    };
    let a = call(
        "volume",
        "save",
        Some(json!({"title":"移卷前"})),
        vec![],
        "placement-process-va",
        0,
    );
    let b = call(
        "volume",
        "save",
        Some(json!({"title":"移卷后"})),
        vec![],
        "placement-process-vb",
        0,
    );
    let ch = call(
        "chapter",
        "save",
        Some(json!({"title":"移卷章","volumeId":a["id"]})),
        vec![],
        "placement-process-ch",
        0,
    );
    let round = call(
        "review-round",
        "save",
        Some(json!({"draft":{"name":"原卷历史审校","scopeKind":"volume","scopeVolumeId":a["id"]}})),
        vec![],
        "placement-process-round",
        0,
    );
    let issue = call(
        "review-issue",
        "save",
        Some(
            json!({"draft":{"roundId":round["id"],"chapterId":ch["id"],"title":"保留问题","evidence":"保留证据"}}),
        ),
        vec![],
        "placement-process-issue",
        0,
    );
    let read_round = || {
        call(
            "review-round",
            "get",
            None,
            vec!["--round-id".into(), round["id"].as_str().unwrap().into()],
            "",
            0,
        )
    };
    let read_issue = || {
        call(
            "review-issue",
            "get",
            None,
            vec!["--issue-id".into(), issue["id"].as_str().unwrap().into()],
            "",
            0,
        )
    };
    let base = read_round()["revision"].as_i64().unwrap();
    let input = json!({"id":ch["id"],"expectedRevision":1,"volumeId":b["id"]});
    call(
        "chapter",
        "save",
        Some(input.clone()),
        vec![],
        "placement-process-move",
        0,
    );
    call(
        "chapter",
        "save",
        Some(input),
        vec![],
        "placement-process-move",
        0,
    );
    let after = read_issue();
    assert_eq!(after["locationState"], "stale");
    assert_eq!(after["revision"], 2);
    assert_eq!(after["evidence"], issue["evidence"]);
    assert_eq!(after["status"], issue["status"]);
    assert_eq!(read_round()["revision"], base + 1);
    call(
        "review-issue",
        "save",
        Some(
            json!({"id":issue["id"],"expectedRevision":1,"draft":{"roundId":round["id"],"title":"旧稿"}}),
        ),
        vec![],
        "placement-process-stale",
        5,
    );
    call(
        "review-issue",
        "save",
        Some(json!({"draft":{"roundId":round["id"],"chapterId":ch["id"],"title":"超出范围"}})),
        vec![],
        "placement-process-invalid",
        4,
    );
    call(
        "chapter",
        "save",
        Some(json!({"id":ch["id"],"expectedRevision":2,"volumeId":a["id"]})),
        vec![],
        "placement-process-return",
        0,
    );
    assert_eq!(read_issue()["locationState"], "chapter");
    assert_eq!(read_issue()["revision"], 3);
    assert_eq!(read_round()["revision"], base + 2);
}
