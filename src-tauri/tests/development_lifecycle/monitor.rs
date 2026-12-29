use super::{delivery::*, setup};
use serde_json::json;
use std::{
    fs,
    io::{Read, Write},
    net::TcpListener,
};
use task_dock_lib::development_lifecycle::releases::monitor::{execute, read, Request};

#[test]
fn live_health_failure_feedback_fix_reopen_and_confirm() {
    let db = setup();
    seed(&db);
    accept(&db, review(&db)).unwrap();
    let id = write(&db, "a", draft()).unwrap();
    write(&db, "a", publish(&id, 1)).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/health", listener.local_addr().unwrap());
    let config = std::env::temp_dir().join(format!("monitor-{}.json", uuid::Uuid::new_v4()));
    let set = |url: &str| fs::write(&config, json!({"a":url}).to_string()).unwrap();
    let state = || read(&db, "a", &id, &config).unwrap();
    set("http://example.org/health");
    assert!(state().endpoint.is_none());
    set(&url);
    assert!(read(&db, "b", &id, &config).is_err());
    let request = |action: &str| {
        let view = state();
        Request {
            operation_id: uuid::Uuid::new_v4().to_string(),
            release_id: id.clone(),
            revision: view.revision,
            sequence: view.history.first().map_or(0, |e| e.sequence),
            issue_revision: view.issue_revision,
            endpoint: url.clone(),
            action: action.into(),
            plan_id: Some("current".into()),
            note: Some("已复核修复及运行版本".into()),
            target_id: Some(id.clone()),
        }
    };
    let run = |r| execute(&db, "a", &config, r);
    let probe = |action: &str, status: u16, body: &str| {
        let socket = listener.try_clone().unwrap();
        let response = format!(
            "HTTP/1.1 {status} Test\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let server = std::thread::spawn(move || {
            let (mut stream, _) = socket.accept().unwrap();
            let mut buf = [0; 4096];
            let n = stream.read(&mut buf).unwrap();
            assert!(String::from_utf8_lossy(&buf[..n]).starts_with("GET /health "));
            stream.write_all(response.as_bytes()).unwrap();
        });
        let event = run(request(action)).unwrap();
        server.join().unwrap();
        event
    };
    let ok = r#"{"version":"1.0","status":"ok"}"#;
    assert_eq!(probe("check", 503, "").healthy, Some(false));
    assert!(probe("check", 200, ok).incident.is_some());
    let mut foreign = request("file");
    foreign.plan_id = Some("invalid".into());
    assert!(run(foreign).is_err());
    let original = request("file");
    let replay = serde_json::to_value(&original).unwrap();
    let bug = run(original).unwrap().incident.unwrap().issue_id.unwrap();
    assert_eq!(
        run(serde_json::from_value(replay).unwrap())
            .unwrap()
            .incident
            .unwrap()
            .issue_id
            .unwrap(),
        bug
    );
    assert!(run(request("file")).is_err());
    assert!(run(request("retest")).is_err());
    assert!(run(request("close")).is_err());
    run(request("resolve")).unwrap();
    assert_eq!(state().issue_status.as_deref(), Some("resolved"));
    assert_eq!(
        probe("retest", 200, r#"{"status":"ok","version":"other"}"#).healthy,
        Some(false)
    );
    assert_eq!(state().issue_status.as_deref(), Some("open"));
    run(request("resolve")).unwrap();
    let passed = probe("retest", 200, ok);
    assert!(passed.evidence_id.is_some());
    assert_eq!(passed.healthy, Some(true));
    let close = request("close");
    probe("check", 503, "");
    assert!(run(close).is_err());
    assert!(run(request("close")).is_err());
    probe("retest", 200, ok);
    let mut wrong = request("close");
    wrong.issue_revision = Some(1);
    assert!(run(wrong).is_err());
    assert!(run(request("close")).unwrap().incident.is_none());
    let row:(String,i64)=db.with_read(|c|Ok(c.query_row("SELECT status,(SELECT count(*) FROM development_release_retros WHERE release_id=?2) FROM collab_issues WHERE id=?1",rusqlite::params![bug,id],|r|Ok((r.get(0)?,r.get(1)?)))?)).unwrap();
    assert_eq!(row, ("closed".into(), 1));
    let pending = request("check");
    set("http://127.0.0.1:1/other");
    assert!(run(pending).is_err());
    set(&url);
    db.with_transaction(|c| {
        c.execute(
            "UPDATE workspace_projects SET status='archived' WHERE id='a'",
            [],
        )?;
        Ok(())
    })
    .unwrap();
    assert!(run(request("check")).is_err());
    fs::remove_file(config).unwrap();
}
