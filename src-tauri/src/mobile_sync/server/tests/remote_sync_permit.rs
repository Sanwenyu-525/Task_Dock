//! Real TLS request paused after bearer authentication; synthetic DB, loopback listener only.
use super::*;
use crate::commands::backup::{NOVEL_PREVIEW_EPOCH_KEY, RESTORE_COMMIT_KEY};
use crate::mobile_sync::{authenticate_sync_device, revoke_device, sync::{apply_push_with_remote_permit,pull_with_remote_permit,permit_rejection,PermitRejection}};
use super::super::sync::register_sync_auth_pause;

async fn paused_request(port:u16, device:&str, token:&str, method:&str, path:&str, body:Option<String>) -> (tokio::task::JoinHandle<(u16,String)>,tokio::sync::oneshot::Sender<()>) {
    let (reached,resume)=register_sync_auth_pause(device);
    let (token,method,path)=(token.to_owned(),method.to_owned(),path.to_owned());
    let handle=tokio::spawn(async move {tls_request(port,&method,&path,Some(&token),body.as_deref()).await});
    tokio::time::timeout(Duration::from_secs(8),reached).await.expect("authenticated request did not reach barrier").unwrap();
    (handle,resume)
}
fn push_body(device:&str,token:&str,op:&str,base:i64) -> String {
    let payload=json!({"device_id":device,"ops":[{"op_id":op,"entity":"task","id":"permit-task","base_rev":base,"patch":{"title":"changed by phone"}}]});
    serde_json::to_string(&encrypt_envelope(&derive_key(&hash_token(token)),AAD_PUSH,&payload).unwrap()).unwrap()
}
async fn rejection(handle:tokio::task::JoinHandle<(u16,String)>, resume:tokio::sync::oneshot::Sender<()>, status:u16, code:&str) {
    resume.send(()).unwrap();
    let (actual,body)=tokio::time::timeout(Duration::from_secs(8),handle).await.unwrap().unwrap();
    assert_eq!(actual,status);
    let error:Value=serde_json::from_str(&body).unwrap();
    assert_eq!(error["error"],code); assert_eq!(error.as_object().unwrap().len(),2,"no business payload or receipt");
}

#[tokio::test]
#[ignore = "explicit real TLS race acceptance; localhost and synthetic memory DB only"]
async fn sync_revalidates_after_authentication_before_pull_and_push() {
    let db=Arc::new(Db::open_in_memory().unwrap());
    let state=test_state();
    let listener=TcpListener::bind(("127.0.0.1",0)).await.unwrap();
    let local=listener.local_addr().unwrap(); assert!(local.ip().is_loopback());
    let port=local.port();
    db.set_setting("mobile_sync_enabled",json!(true)).unwrap();
    db.set_setting("mobile_sync_port",json!(port)).unwrap();
    db.set_setting(NOVEL_PREVIEW_EPOCH_KEY,json!("epoch-a")).unwrap();
    state.set_running(port);
    // The normal TLS fixtures supply a trusted test root; no LAN binding.
    let identity=shared_tls();
    let mut server=tokio::spawn(serve(listener,db.clone(),state.clone(),port,identity));
    let make_peer=|| {
        let device=uuid::Uuid::new_v4().to_string();
        let token=format!("{}{}",uuid::Uuid::new_v4().simple(),uuid::Uuid::new_v4().simple());
        insert_device(&db,&device,&token); (device,token)
    };
    let (revoked_pull,pull_token)=make_peer();
    let (revoked_push,push_token)=make_peer();
    let (valid,valid_token)=make_peer();
    db.with_conn(|conn| {
        conn.execute("INSERT INTO tasks (id,title,description,priority,status,category,tags,advance_minutes,created_at,updated_at)
            VALUES ('permit-task','secret fixture title','',1,'pending','','[]',0,'2026-11-12T00:00:00Z','2026-11-12T00:00:00Z')",[])?; Ok(())
    }).unwrap();
    let before:i64=db.with_read(|c|Ok(c.query_row("SELECT MAX(seq) FROM sync_changes",[],|r|r.get(0))?)).unwrap();
    let (handle,resume)=paused_request(port,&revoked_pull,&pull_token,"GET","/v1/changes",None).await;
    assert!(revoke_device(&db,&revoked_pull).unwrap());
    rejection(handle,resume,401,"unauthorized").await;
    let (handle,resume)=paused_request(port,&revoked_push,&push_token,"POST","/v1/ops",Some(push_body(&revoked_push,&push_token,"revoked-op",before))).await;
    assert!(revoke_device(&db,&revoked_push).unwrap());
    rejection(handle,resume,401,"unauthorized").await;
    // Simulate the commit marker/epoch transitions on the same real DB. The
    // restore fault integration separately exercises the actual restore engine.
    let (handle,resume)=paused_request(port,&valid,&valid_token,"GET","/v1/changes",None).await;
    db.set_setting(RESTORE_COMMIT_KEY,json!("pending")).unwrap();
    rejection(handle,resume,503,"sync_epoch_changed").await;
    let (handle,resume)=paused_request(port,&valid,&valid_token,"POST","/v1/ops",Some(push_body(&valid,&valid_token,"epoch-op",before))).await;
    db.set_setting(NOVEL_PREVIEW_EPOCH_KEY,json!("epoch-b")).unwrap();
    db.with_conn(|c|{c.execute("DELETE FROM application_settings WHERE key=?1",[RESTORE_COMMIT_KEY])?; Ok(())}).unwrap();
    rejection(handle,resume,503,"sync_epoch_changed").await;
    db.with_read(|c|{
        assert_eq!(c.query_row("SELECT MAX(seq) FROM sync_changes",[],|r|r.get::<_,i64>(0))?,before);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM sync_ops WHERE op_id IN ('revoked-op','epoch-op')",[],|r|r.get::<_,i64>(0))?,0);
        assert_eq!(c.query_row("SELECT title FROM tasks WHERE id='permit-task'",[],|r|r.get::<_,String>(0))?,"secret fixture title"); Ok(())
    }).unwrap();
    let (status,body)=tls_request(port,"GET","/v1/changes",Some(&valid_token),None).await;
    assert_eq!(status,200);
    let key=derive_key(&hash_token(&valid_token));
    let page=decrypt_envelope(&key,AAD_PULL,&serde_json::from_str(&body).unwrap()).unwrap();
    assert!(page["changes"].as_array().unwrap().iter().any(|c|c["id"]=="permit-task"));
    let fresh=push_body(&valid,&valid_token,"epoch-op",before);
    let (status,body)=tls_request(port,"POST","/v1/ops",Some(&valid_token),Some(&fresh)).await;
    assert_eq!(status,200); let ack=decrypt_envelope(&key,AAD_PUSH,&serde_json::from_str(&body).unwrap()).unwrap();
    assert_eq!(ack["ack"],json!(["epoch-op"]));
    let permit=authenticate_sync_device(&db,&valid_token,None).unwrap().unwrap();
    db.set_setting("mobile_sync_enabled",json!(false)).unwrap();
    assert!(matches!(pull_with_remote_permit(&db,0,50,None,&[],&permit),Err(ref e) if matches!(permit_rejection(e),Some(PermitRejection::Disabled))));
    assert!(matches!(apply_push_with_remote_permit(&db,&[],None,&permit),Err(ref e) if matches!(permit_rejection(e),Some(PermitRejection::Disabled))));
    if tokio::time::timeout(Duration::from_secs(5),&mut server).await.is_err() {server.abort(); let _=server.await; panic!("fixture server did not stop");}
}
