//! Explicit cross-process wire acceptance. No LAN listener, user database, or native app startup.
use super::*;
use crate::mobile_sync::sync::{apply_push, SyncOp};
use crate::mobile_sync::{tls, PairOutcome};
use serde_json::Map;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use uuid::Uuid;

struct WireRoot(PathBuf);
impl WireRoot {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("taskdock-annotation-wire-{}", Uuid::new_v4()));
        std::fs::create_dir(&path).expect("create unique wire fixture root");
        Self(path)
    }
}
impl Drop for WireRoot {
    fn drop(&mut self) {
        // Delete only the owned fixture directory; never follow a substituted root.
        if let (Ok(root), Ok(temp)) = (self.0.canonicalize(), std::env::temp_dir().canonicalize()) {
            if root.parent() == Some(temp.as_path())
                && root.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("taskdock-annotation-wire-"))
                && std::fs::symlink_metadata(&self.0).is_ok_and(|m| !m.file_type().is_symlink())
            {
                let _ = std::fs::remove_dir_all(root);
            }
        }
    }
}

struct OwnedChild(Child);
impl Drop for OwnedChild {
    fn drop(&mut self) {
        if matches!(self.0.try_wait(), Ok(None)) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

fn pair(db: &Db, state: &MobileSyncState, code: &str, name: &str) -> PairOutcome {
    state.start_session_for_test(code);
    complete_pairing(db, state, PairRequest {
        code: code.into(), device_name: name.into(), platform: "android".into(),
        device_uid: Uuid::new_v4().to_string(),
    }, Some("127.0.0.1".into())).expect("synthetic pairing must succeed")
}

#[tokio::test]
#[ignore = "explicit cross-process mobile wire acceptance; requires local Node/Vitest dependencies"]
async fn annotation_real_mobile_wire_optin() {
    let root = WireRoot::new();
    let db = Arc::new(Db::open_in_memory().unwrap());
    let project_id = Uuid::new_v4().to_string();
    let chapter_id = Uuid::new_v4().to_string();
    let desktop_id = Uuid::new_v4().to_string();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO workspace_projects(id,name,kind,status,root_path,dev_project_id,note,created_at,updated_at)
            VALUES (?1,'__taskdock_annotation_wire_fixture__','novel','active','',NULL,'','2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')", [&project_id])?;
        conn.execute("INSERT INTO novel_chapters(id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at)
            VALUES (?1,?2,NULL,'Synthetic chapter','fixture source',14,0,'2026-12-01T00:00:00Z','2026-12-01T00:00:00Z')", [&chapter_id,&project_id])?;
        Ok(())
    }).unwrap();
    let desktop_op = SyncOp {
        op_id: Uuid::new_v4().to_string(), entity: "novel_annotation".into(), id: desktop_id.clone(),
        base_rev: 0, base_fields: Map::new(), deleted: false,
        patch: json!({"projectId":project_id,"chapterId":chapter_id,"paragraphIndex":0,
            "excerpt":"fixture source","note":"desktop original","anchorHash":null,"chapterHash":null,
            "timestamp":crate::util::time::now_ms()}).as_object().unwrap().clone(),
    };
    assert_eq!(apply_push(&db, "desktop:local", &[desktop_op.clone()]).unwrap().ack, vec![desktop_op.op_id]);
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("loopback only");
    let local = listener.local_addr().unwrap();
    assert!(local.ip().is_loopback());
    let port = local.port();
    db.set_setting("mobile_sync_enabled", json!(true)).unwrap();
    db.set_setting("mobile_sync_port", json!(port)).unwrap();
    let state = MobileSyncState::new(&db, root.0.join("mobile_files"));
    state.set_running(port);
    let identity = tls::load_or_create(&root.0).expect("fresh fixture TLS identity");
    let fingerprint = identity.fingerprint().to_owned();
    state.set_tls_identity(identity.clone());
    let instance_id = state.lock().instance_id.clone();
    let first = pair(&db, &state, "135790", "fixture peer one");
    let second = pair(&db, &state, "246801", "fixture peer two");
    assert!(first.device_id != second.device_id && first.token != second.token);
    let config = json!({"baseUrl":format!("https://127.0.0.1:{port}"),"root":&root.0,
        "pin":fingerprint,"instanceId":instance_id,"projectId":project_id,"chapterId":chapter_id,
        "first":{"deviceId":first.device_id,"token":first.token},"second":{"deviceId":second.device_id,"token":second.token},
        "desktopAnnotationId":desktop_id});
    let mobile = Path::new(env!("CARGO_MANIFEST_DIR")).join("../apps/mobile");
    assert!(mobile.join("node_modules/vitest/vitest.mjs").is_file(), "local mobile test dependency missing");
    let mut server = tokio::spawn(serve(listener, db.clone(), state.clone(), port, identity));
    // No shell interpolation, npm downloads, or parent process env mutation. Worker threads
    // remain inside the owned Node process, which is killed and joined on timeout/panic.
    let mut child = OwnedChild(Command::new("node").current_dir(&mobile).args([
        "node_modules/vitest/vitest.mjs", "run", "src/lib/sync/__tests__/annotationRealServer.optin.test.ts",
        "--maxWorkers=1", "--minWorkers=1", "--no-file-parallelism", "--pool=threads",
    ]).env("TASKDOCK_ANNOTATION_WIRE_FIXTURE", "1")
        .env("TASKDOCK_ANNOTATION_WIRE_CONFIG", config.to_string())
        .env_remove("TASK_DOCK_DATA_DIR").env_remove("TASKDOCK_DB_PATH")
        .spawn().expect("start local mobile test runner"));
    let deadline = tokio::time::Instant::now() + Duration::from_secs(150);
    let result = loop {
        if let Some(status) = child.0.try_wait().expect("poll mobile test runner") { break Some(status); }
        if tokio::time::Instant::now() >= deadline {
            let _ = child.0.kill(); let _ = child.0.wait(); break None;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    db.set_setting("mobile_sync_enabled", json!(false)).unwrap();
    if tokio::time::timeout(Duration::from_secs(6), &mut server).await.is_err() {
        server.abort(); let _ = server.await;
        panic!("fixture listener did not stop after its own setting was disabled");
    }
    assert!(result.is_some_and(|status| status.success()), "mobile wire fixture failed or timed out");
    // Independent authoritative readback: no silent repeat, no resurrection, and no physical manuscript write.
    db.with_conn(|conn| {
        let (alive,tombstones): (i64,i64)=conn.query_row("SELECT SUM(deleted=0),SUM(deleted=1) FROM novel_annotations WHERE project_id=?1 AND chapter_id=?2", [&project_id,&chapter_id], |r| Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!((alive,tombstones),(1,1));
        let (desktop_note, phone_note): (String,String)=conn.query_row("SELECT
          (SELECT json_extract(fields_json,'$.note') FROM novel_annotations WHERE id=?1 AND deleted=0),
          (SELECT json_extract(fields_json,'$.note') FROM novel_annotations WHERE project_id=?2 AND chapter_id=?3 AND deleted=1)", [&desktop_id,&project_id,&chapter_id], |r| Ok((r.get(0)?,r.get(1)?)))?;
        assert_eq!(desktop_note,"desktop original"); assert_eq!(phone_note,"local conflict");
        let changes:i64=conn.query_row("SELECT COUNT(*) FROM sync_changes WHERE entity='novel_annotation'",[],|r|r.get(0))?;
        let receipts:i64=conn.query_row("SELECT COUNT(*) FROM novel_annotation_receipts",[],|r|r.get(0))?;
        assert_eq!((changes,receipts),(6,6),"one desktop create plus five accepted phone/peer writes, exact replay is not another mutation");
        let manuscript:String=conn.query_row("SELECT content FROM novel_chapters WHERE id=?1", [&chapter_id], |r|r.get(0))?;
        assert_eq!(manuscript,"fixture source");
        Ok(())
    }).unwrap();
}
