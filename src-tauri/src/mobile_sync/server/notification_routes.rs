//! Authenticated notification hints; actual data is always pulled through /v1/changes.
use super::*;
use crate::error::AppResult;
use crate::mobile_sync::{change_notifier::ChangeSignal, sync::RemoteSyncPermit};
use std::{collections::HashSet, future::Future};
use tokio::{sync::watch, time::Instant};

const WAIT_DURATION: Duration = Duration::from_secs(12);
const COALESCE: Duration = Duration::from_millis(120);
const MAX_WAITERS: usize = 2;

/// Separate slots prevent long-held requests from consuming ordinary sync slots.
/// A second wait from the same authenticated device is never admitted.
#[derive(Default)]
pub(crate) struct NotificationSlots {
    devices: Arc<Mutex<HashSet<String>>>,
}
struct NotificationSlot {
    devices: Arc<Mutex<HashSet<String>>>,
    device: String,
}
impl NotificationSlots {
    fn acquire(&self, device: &str) -> Option<NotificationSlot> {
        let mut devices = self.devices.lock().ok()?;
        if devices.len() >= MAX_WAITERS || !devices.insert(device.to_owned()) { return None; }
        Some(NotificationSlot { devices: self.devices.clone(), device: device.to_owned() })
    }
}
impl Drop for NotificationSlot {
    fn drop(&mut self) {
        if let Ok(mut devices) = self.devices.lock() { devices.remove(&self.device); }
    }
}

fn parse_since(query: Option<&str>) -> Option<i64> {
    let raw = query?.strip_prefix("since=")?;
    if raw.is_empty() || raw.len() > 19 || !raw.bytes().all(|b| b.is_ascii_digit()) { return None; }
    raw.parse::<i64>().ok()
}

/// Only an opaque receipt baseline is accepted; no resource or device IDs
/// are carried in the wait request. Header presence opts into the new contract.
const DRAFT_RECEIPT_VERSION_HEADER: &str = "x-taskdock-draft-receipt-version";
const DRAFT_RECEIPT_ONLY_HEADER: &str = "x-taskdock-draft-receipt-only";

fn parse_draft_receipt_version(headers: &hyper::HeaderMap) -> Result<Option<String>, ()> {
    let all = headers.get_all(DRAFT_RECEIPT_VERSION_HEADER);
    let mut iter = all.iter();
    let Some(first) = iter.next() else { return Ok(None); };
    if iter.next().is_some() { return Err(()); }
    let value = first.to_str().map_err(|_| ())?;
    if value.len() != 64 || !value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return Err(());
    }
    Ok(Some(value.to_owned()))
}

/// Receipt-only mode is a narrower read operation for an active Editor. A
/// missing/private baseline or duplicate/ambiguous header is never accepted.
fn parse_draft_receipt_only(headers: &hyper::HeaderMap, has_version: bool) -> Result<bool, ()> {
    let all = headers.get_all(DRAFT_RECEIPT_ONLY_HEADER);
    let mut iter = all.iter();
    let Some(first) = iter.next() else { return Ok(false); };
    if !has_version || iter.next().is_some() || first.as_bytes()!=b"1" { return Err(()); }
    Ok(true)
}

/// Permit, global cursor and optional private owner-state version share one
/// durable read snapshot. The private version never modifies sync_changes.
fn durable_changed(db: &Db, permit: &RemoteSyncPermit, since: i64, draft_version: Option<&str>, receipt_only: bool) -> AppResult<bool> {
    db.with_read(|conn| {
        let snapshot = conn.unchecked_transaction()?;
        permit.require(&snapshot)?;
        if receipt_only && draft_version.is_none() {
            return Err(AppError::Validation("仅草稿回执通知需要已核验的私有版本".into()));
        }
        // Do not even query global changes for an editor receipt-only waiter.
        // `since` remains a wire-format placeholder, not a metadata cursor.
        let global: bool = if receipt_only { false } else {
            snapshot.query_row("SELECT EXISTS(SELECT 1 FROM sync_changes WHERE seq>?1)", [since], |r| r.get(0))?
        };
        let private = if let Some(known)=draft_version {
            let Some(current) = super::novel_receipt_routes::draft_receipt_version_in_conn(&snapshot, permit)? else {
                return Err(AppError::Unavailable("草稿通知无法核验，请使用现有同步方式".into()));
            };
            current != known
        } else { false };
        snapshot.commit()?;
        Ok(global || private)
    })
}

async fn checked(db: Arc<Db>, permit: Arc<RemoteSyncPermit>, since: i64, draft_version: Option<String>, receipt_only: bool) -> AppResult<bool> {
    tokio::task::spawn_blocking(move || durable_changed(&db, &permit, since, draft_version.as_deref(), receipt_only)).await
        .map_err(|_| AppError::Unavailable("通知检查暂不可用".into()))?
}

fn changed_body(changed: bool, private_watch: bool, receipt_only: bool) -> Value {
    if receipt_only { json!({"changed":changed,"draftReceiptWatch":true,"draftReceiptOnly":true}) }
    else if private_watch { json!({"changed":changed,"draftReceiptWatch":true}) }
    else { json!({"changed":changed}) }
}

#[derive(Debug, PartialEq, Eq)]
enum WaitResult { Changed, TimedOut, Unavailable }

/// A subscription is created *before* the first snapshot. Every wake is merely
/// a hint (including rollback/checkpoint/auth bookkeeping). Coalesce bursts,
/// recheck committed seq, and never hold SQLite state across the wait. A final
/// timeout/unavailable check also revalidates the original device/restore epoch.
async fn wait_for_change<Check, Fut>(
    mut receiver: watch::Receiver<ChangeSignal>, deadline: Instant, mut check: Check,
) -> AppResult<WaitResult>
where Check: FnMut() -> Fut, Fut: Future<Output=AppResult<bool>> {
    loop {
        let available = receiver.borrow_and_update().available;
        if check().await? { return Ok(WaitResult::Changed); }
        if !available || receiver.has_changed().is_err() { return Ok(WaitResult::Unavailable); }
        if Instant::now() >= deadline { return Ok(WaitResult::TimedOut); }
        match tokio::time::timeout_at(deadline, receiver.changed()).await {
            Ok(Ok(())) => {
                // Delay only after a real signal, not an interval-based DB poll.
                tokio::time::sleep_until((Instant::now() + COALESCE).min(deadline)).await;
            }
            Ok(Err(_)) => {
                if check().await? { return Ok(WaitResult::Changed); }
                return Ok(WaitResult::Unavailable);
            }
            Err(_) => {
                if check().await? { return Ok(WaitResult::Changed); }
                return Ok(WaitResult::TimedOut);
            }
        }
    }
}

fn busy_response() -> Response<Full<Bytes>> {
    let mut response = api_error(StatusCode::TOO_MANY_REQUESTS, "notification_busy", "同步通知订阅繁忙，请稍后重试");
    response.headers_mut().insert("Retry-After", hyper::header::HeaderValue::from_static("1"));
    response
}
fn unavailable_response() -> Response<Full<Bytes>> {
    let mut response = api_error(StatusCode::SERVICE_UNAVAILABLE, "notifications_unavailable", "同步通知暂不可用，请使用现有同步方式");
    response.headers_mut().insert("Retry-After", hyper::header::HeaderValue::from_static("5"));
    response
}

pub(crate) async fn handle_change_wait(req: Request<Incoming>, ctx: Arc<ServerCtx>, peer: SocketAddr) -> Response<Full<Bytes>> {
    let Some(since) = parse_since(req.uri().query()) else {
        return api_error(StatusCode::BAD_REQUEST, "invalid_since", "需要有效的非负同步游标");
    };
    let draft_version = match parse_draft_receipt_version(req.headers()) {
        Ok(value) => value,
        Err(()) => return api_error(StatusCode::BAD_REQUEST, "invalid_receipt_version", "草稿通知版本无效"),
    };
    let private_watch = draft_version.is_some();
    let receipt_only = match parse_draft_receipt_only(req.headers(), private_watch) {
        Ok(value) => value,
        Err(()) => return api_error(StatusCode::BAD_REQUEST, "invalid_receipt_mode", "仅回执通知需要合法私有版本及模式"),
    };
    // Auth uses the normal short-lived inflight slot, but waiting uses its own
    // strict global/device lease. No long-held general inflight permit.
    let permit = {
        let _inflight = match acquire_inflight(&ctx).await { Ok(p) => p, Err(r) => return r };
        match authenticate_sync_request(&req, &ctx, peer).await { Ok(p) => Arc::new(p), Err(r) => return r }
    };
    let Some(_slot) = ctx.notification_slots.acquire(permit.device_id()) else { return busy_response(); };
    // The request may be aborted by the connection timeout/server shutdown;
    // dropping this future releases _slot and the receiver automatically.
    let receiver = ctx.change_notifier.subscribe();
    let db = ctx.db.clone();
    match wait_for_change(receiver, Instant::now()+WAIT_DURATION, || checked(db.clone(), permit.clone(), since, draft_version.clone(), receipt_only)).await {
        Ok(WaitResult::Changed) => json_response(StatusCode::OK, changed_body(true, private_watch, receipt_only)),
        Ok(WaitResult::TimedOut) => json_response(StatusCode::OK, changed_body(false, private_watch, receipt_only)),
        Ok(WaitResult::Unavailable) => unavailable_response(),
        Err(error) => super::sync::guard_response(&error).unwrap_or_else(unavailable_response),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mobile_sync::authenticate_sync_device;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::sync::Notify;

    fn fixture() -> (Arc<Db>, Arc<RemoteSyncPermit>, i64) {
        let db = Arc::new(Db::open_in_memory().unwrap());
        db.set_setting("mobile_sync_enabled", json!(true)).unwrap();
        let token = "cd".repeat(32);
        super::super::tests::insert_device(&db, "notify-fixture", &token);
        let permit = Arc::new(authenticate_sync_device(&db, &token, None).unwrap().unwrap());
        let since = db.with_conn(|c| Ok(c.query_row("SELECT COALESCE(MAX(seq),0) FROM sync_changes", [], |r|r.get(0))?)).unwrap();
        (db, permit, since)
    }
    fn committed_change(db: &Db) {
        db.with_transaction(|c| {
            c.execute("INSERT INTO sync_changes(entity,id,changed_at) VALUES('novel_annotation','synthetic','fixture')", [])?;
            Ok(())
        }).unwrap();
    }
    fn signal(available: bool, generation: u64) -> ChangeSignal { ChangeSignal { available, generation } }

    #[test]
    fn exact_since_and_wait_slots() {
        assert_eq!(parse_since(Some("since=0")), Some(0));
        assert_eq!(parse_since(Some("since=9223372036854775807")), Some(i64::MAX));
        for invalid in [None, Some("since=-1"), Some("since=+1"), Some("since=1&since=2"), Some("since=9223372036854775808")] {
            assert!(parse_since(invalid).is_none());
        }
        let slots = NotificationSlots::default();
        let a = slots.acquire("a").unwrap();
        assert!(slots.acquire("a").is_none());
        let _b = slots.acquire("b").unwrap();
        assert!(slots.acquire("c").is_none());
        drop(a);
        assert!(slots.acquire("c").is_some());
    }

    #[tokio::test]
    async fn initial_catchup_does_not_wait_or_depend_on_signal() {
        let (db, permit, since) = fixture();
        let (_tx, rx) = watch::channel(signal(false,0));
        committed_change(&db);
        assert_eq!(wait_for_change(rx, Instant::now()+Duration::from_secs(1), || checked(db.clone(),permit.clone(),since,None,false)).await.unwrap(), WaitResult::Changed);
    }

    #[tokio::test]
    async fn real_committed_cursor_wake_after_initial_snapshot_without_periodic_check() {
        let (db, permit, since) = fixture();
        let (tx,rx) = watch::channel(signal(true,0));
        let checked_once = Arc::new(Notify::new());
        let count = Arc::new(AtomicUsize::new(0));
        let (db2,p2,barrier,counts) = (db.clone(),permit.clone(),checked_once.clone(),count.clone());
        let waiter = tokio::spawn(async move {
            wait_for_change(rx,Instant::now()+Duration::from_secs(3),|| {
                let (db,p,barrier,counts) = (db2.clone(),p2.clone(),barrier.clone(),counts.clone());
                async move {
                    let result = checked(db,p,since,None,false).await;
                    counts.fetch_add(1,Ordering::SeqCst);barrier.notify_one();result
                }
            }).await
        });
        checked_once.notified().await;
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert_eq!(count.load(Ordering::SeqCst),1);
        // A notification without a durable cursor change is not a true result.
        tx.send(signal(true,1)).unwrap();
        checked_once.notified().await;
        assert!(!waiter.is_finished());
        committed_change(&db);
        tx.send(signal(true,2)).unwrap();
        assert_eq!(waiter.await.unwrap().unwrap(),WaitResult::Changed);
        assert_eq!(count.load(Ordering::SeqCst),3);
    }

    #[tokio::test]
    async fn timeout_failure_and_revocation_are_final_checks() {
        let (db,permit,since) = fixture();
        let (_tx,rx) = watch::channel(signal(true,0));
        assert_eq!(wait_for_change(rx,Instant::now()+Duration::from_millis(20),||checked(db.clone(),permit.clone(),since,None,false)).await.unwrap(), WaitResult::TimedOut);
        let (_tx,rx) = watch::channel(signal(false,0));
        assert_eq!(wait_for_change(rx,Instant::now()+Duration::from_secs(1),||checked(db.clone(),permit.clone(),since,None,false)).await.unwrap(), WaitResult::Unavailable);
        let (tx,rx) = watch::channel(signal(true,0));
        let barrier = Arc::new(Notify::new());
        let (d,p,b) = (db.clone(),permit.clone(),barrier.clone());
        let waiter = tokio::spawn(async move {wait_for_change(rx, Instant::now()+Duration::from_secs(2), || {
            let (db,p,b) = (d.clone(),p.clone(),b.clone());
            async move {let result=checked(db,p,since,None,false).await;b.notify_one();result}
        }).await});
        barrier.notified().await;
        crate::mobile_sync::revoke_device(&db,"notify-fixture").unwrap();
        committed_change(&db);
        tx.send(signal(true,1)).unwrap();
        assert!(matches!(waiter.await.unwrap(),Err(AppError::Forbidden(_))));
    }

    #[tokio::test]
    async fn rollback_and_restore_epoch_do_not_become_notification_success() {
        let (db,permit,since) = fixture();
        let rolled_back: AppResult<()> = db.with_transaction(|c| {
            c.execute("INSERT INTO sync_changes(entity,id,changed_at) VALUES('novel_annotation','rolled-back','fixture')", [])?;
            Err(AppError::Conflict("synthetic rollback".into()))
        });
        assert!(rolled_back.is_err());
        assert!(!durable_changed(&db,&permit,since,None,false).unwrap());
        db.set_setting(crate::commands::backup::NOVEL_PREVIEW_EPOCH_KEY,json!("new-fixture-epoch")).unwrap();
        committed_change(&db);
        let (_tx,rx) = watch::channel(signal(true,1));
        let result = wait_for_change(rx,Instant::now()+Duration::from_secs(1),||checked(db.clone(),permit.clone(),since,None,false)).await;
        assert!(matches!(result,Err(AppError::Unavailable(_))));
    }

    #[tokio::test]
    #[ignore = "explicit synthetic localhost TLS route acceptance only"]
    async fn actual_tls_notification_route_never_emits_business_payload() {
        use super::super::tests::{shared_tls,test_state,tls_request};
        let (db,_permit,since)=fixture();
        let listener=TcpListener::bind(("127.0.0.1",0)).await.unwrap();
        let addr=listener.local_addr().unwrap();assert!(addr.ip().is_loopback());
        let port=addr.port();let state=test_state();state.set_running(port);
        db.set_setting("mobile_sync_port",json!(port)).unwrap();
        let server=tokio::spawn(serve(listener,db.clone(),state.clone(),port,shared_tls()));
        let token="cd".repeat(32);let path=format!("/v1/changes/wait?since={since}");
        assert_eq!(tls_request(port,"GET",&path,None,None).await.0,401);
        assert_eq!(tls_request(port,"POST",&path,Some(&token),None).await.0,405);
        assert_eq!(tls_request(port,"GET","/v1/changes/wait?since=-1",Some(&token),None).await.0,400);
        // Memory fixtures have no cross-process watcher. No change => unavailable.
        let (status,body)=tls_request(port,"GET",&path,Some(&token),None).await;
        assert_eq!(status,503);assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["error"],"notifications_unavailable");
        committed_change(&db);
        let (status,body)=tls_request(port,"GET",&path,Some(&token),None).await;
        assert_eq!(status,200);assert_eq!(serde_json::from_str::<Value>(&body).unwrap(),json!({"changed":true}));
        state.set_running(0);server.abort();let _=server.await;
    }

    #[test]
    fn private_wait_header_is_optional_exact_and_does_not_change_legacy_response() {
        let mut headers = hyper::HeaderMap::new();
        assert_eq!(parse_draft_receipt_version(&headers).unwrap(), None);
        assert_eq!(changed_body(true, false,false), json!({"changed":true}));
        let valid = "ab".repeat(32);
        headers.insert(DRAFT_RECEIPT_VERSION_HEADER, valid.parse().unwrap());
        assert_eq!(parse_draft_receipt_version(&headers).unwrap(), Some(valid.clone()));
        assert_eq!(changed_body(false, true,false), json!({"changed":false,"draftReceiptWatch":true}));
        headers.append(DRAFT_RECEIPT_VERSION_HEADER, valid.parse().unwrap());
        assert!(parse_draft_receipt_version(&headers).is_err());
        headers.remove(DRAFT_RECEIPT_VERSION_HEADER);
        headers.insert(DRAFT_RECEIPT_VERSION_HEADER, "bad".parse().unwrap());
        assert!(parse_draft_receipt_version(&headers).is_err());
        assert!(!parse_draft_receipt_only(&headers, false).unwrap());
        headers.insert(DRAFT_RECEIPT_ONLY_HEADER, "1".parse().unwrap());
        assert!(parse_draft_receipt_only(&headers, false).is_err(), "requires valid private version");
        assert!(parse_draft_receipt_only(&headers, true).unwrap());
        assert_eq!(changed_body(false,true,true),json!({"changed":false,"draftReceiptWatch":true,"draftReceiptOnly":true}));
        headers.append(DRAFT_RECEIPT_ONLY_HEADER, "1".parse().unwrap());
        assert!(parse_draft_receipt_only(&headers, true).is_err());
        headers.remove(DRAFT_RECEIPT_ONLY_HEADER);
        headers.insert(DRAFT_RECEIPT_ONLY_HEADER, "true".parse().unwrap());
        assert!(parse_draft_receipt_only(&headers, true).is_err());
    }

    fn own_version(db: &Db, permit: &RemoteSyncPermit) -> Option<String> {
        db.with_read(|conn| {
            let tx=conn.unchecked_transaction()?;
            permit.require(&tx)?;
            super::super::novel_receipt_routes::draft_receipt_version_in_conn(&tx, permit)
        }).unwrap()
    }

    fn seed_two_owned_drafts(db: &Db) {
        use crate::mobile_sync::sync::{apply_push, SyncOp};
        db.with_transaction(|conn| {
            conn.execute("INSERT INTO workspace_projects
                (id,name,kind,status,root_path,note,created_at,updated_at)
                VALUES('draft-wake-p','fixture','novel','active','','','t','t')", [])?;
            for id in ["draft-wake-c1","draft-wake-c2"] {
                conn.execute("INSERT INTO novel_chapters
                    (id,project_id,volume_id,title,content,word_count,sort_order,created_at,updated_at)
                    VALUES(?1,'draft-wake-p',NULL,'fixture','fixture',7,0,'t','t')",[id])?;
            }
            Ok(())
        }).unwrap();
        for (device,chapter,id) in [
            ("notify-fixture","draft-wake-c1","draft-owned-a"),
            ("notify-other","draft-wake-c2","draft-owned-b"),
        ] {
            let op=SyncOp {
                op_id:id.into(), entity:"novel_draft".into(), id:format!("draft-wake-p:{chapter}"), base_rev:0,
                patch:json!({"projectId":"draft-wake-p","chapterId":chapter,"title":"fixture","content":"fixture",
                    "draftSavedAt":1,"sentAt":2}).as_object().unwrap().clone(),
                deleted:false, base_fields:serde_json::Map::new(),
            };
            assert_eq!(apply_push(db,device,&[op]).unwrap().ack,vec![id]);
        }
    }

    #[tokio::test]
    async fn own_draft_rejection_wakes_existing_private_wait_but_other_device_rejection_does_not() {
        use crate::commands::novel_draft_inbox::reject_impl;
        let (db, permit, _) = fixture();
        let other_token="ef".repeat(32);
        super::super::tests::insert_device(&db,"notify-other",&other_token);
        let other=Arc::new(authenticate_sync_device(&db,&other_token,None).unwrap().unwrap());
        seed_two_owned_drafts(&db);
        let since = db.with_read(|c| Ok(c.query_row("SELECT COALESCE(MAX(seq),0) FROM sync_changes",[],|r|r.get(0))?)).unwrap();
        let before=own_version(&db,&permit).unwrap();
        let other_before=own_version(&db,&other).unwrap();
        assert_ne!(before,other_before);
        assert!(!durable_changed(&db,&permit,since,Some(&before),false).unwrap());
        // Creating the synthetic projects/chapters already advanced the
        // global log. Receipt-only with since=0 deliberately ignores it.
        assert!(durable_changed(&db,&permit,0,Some(&before),false).unwrap());
        assert!(!durable_changed(&db,&permit,0,Some(&before),true).unwrap());
        assert!(durable_changed(&db,&permit,0,None,true).is_err());

        let (tx,rx)=watch::channel(signal(true,0));
        let checkpoint=Arc::new(Notify::new());
        let (db2,p,start,known)=(db.clone(),permit.clone(),checkpoint.clone(),before.clone());
        let waiter=tokio::spawn(async move {
            wait_for_change(rx,Instant::now()+Duration::from_secs(3),|| {
                let (db,p,start,known)=(db2.clone(),p.clone(),start.clone(),known.clone());
                async move {
                    let result=checked(db,p,0,Some(known),true).await;
                    start.notify_one(); result
                }
            }).await
        });
        checkpoint.notified().await;
        reject_impl(&db,"draft-owned-b",None,None).unwrap();
        assert_ne!(own_version(&db,&other).unwrap(),other_before);
        assert_eq!(own_version(&db,&permit).unwrap(),before);
        assert!(!durable_changed(&db,&permit,since,None,false).unwrap());
        tx.send(signal(true,1)).unwrap();
        checkpoint.notified().await;
        assert!(!waiter.is_finished());

        let other_after=own_version(&db,&other).unwrap();
        reject_impl(&db,"draft-owned-a",None,None).unwrap();
        tx.send(signal(true,2)).unwrap();
        assert_eq!(waiter.await.unwrap().unwrap(),WaitResult::Changed);
        assert_eq!(own_version(&db,&other).unwrap(),other_after);
        assert!(!durable_changed(&db,&permit,since,None,false).unwrap());
        assert!(crate::mobile_sync::revoke_device(&db,"notify-fixture").unwrap());
        assert!(durable_changed(&db,&permit,since,Some(&before),false).is_err());
        assert!(durable_changed(&db,&permit,0,Some(&before),true).is_err());
        db.set_setting(crate::commands::backup::RESTORE_COMMIT_KEY,json!("pending")).unwrap();
        assert!(durable_changed(&db,&other,since,Some(&other_after),false).is_err());
        assert!(durable_changed(&db,&other,0,Some(&other_after),true).is_err());
    }

    #[test]
    fn private_watch_over_limit_fails_explicitly_instead_of_truncating_history() {
        let (db, permit, since)=fixture();
        let before=own_version(&db,&permit).unwrap();
        db.with_transaction(|conn| {
            let hash="0".repeat(64);
            for i in 0..=4096 {
                conn.execute("INSERT INTO novel_mobile_submission_owners
                    (submission_kind,submission_id,device_id,payload_hash,accepted_at)
                    VALUES('draft',?1,'notify-fixture',?2,'fixture')",
                    rusqlite::params![format!("fixture-{i}"),hash])?;
            }
            Ok(())
        }).unwrap();
        assert!(own_version(&db,&permit).is_none());
        assert!(durable_changed(&db,&permit,since,Some(&before),false).is_err());
        assert!(durable_changed(&db,&permit,0,Some(&before),true).is_err());
        // Old clients and normal global cursors retain their existing meaning.
        assert!(!durable_changed(&db,&permit,since,None,false).unwrap());
    }
}
