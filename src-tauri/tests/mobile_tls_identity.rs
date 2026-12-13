//! Windows 私有 TLS 容器的正常释放、克隆保活与导入失败清理。
#![cfg(windows)]

use std::fs;
use task_dock_lib::mobile_sync::tls;
#[path = "support/mobile_tls_containers.rs"]
mod containers;
use containers::owned_containers;

#[test]
fn private_tls_identity_keeps_clones_and_cleans_only_owned_containers() {
    let root = std::env::temp_dir().join(format!("taskdock-tls-owned-{}", uuid::Uuid::new_v4()));
    let before = owned_containers();
    let identity = tls::load_or_create(&root).unwrap();
    let fingerprint = identity.fingerprint().to_string();
    let certificate = fs::read(root.join("mobile_tls/cert.pem")).unwrap();
    let key = fs::read(root.join("mobile_tls/key.pem")).unwrap();
    let created = owned_containers()
        .difference(&before)
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(created.len(), 1);
    let copy = identity.clone();
    drop(identity);
    assert!(owned_containers().contains(&created[0]));
    let acceptor = copy.acceptor();
    drop(copy);
    assert!(owned_containers().contains(&created[0]));
    drop(acceptor);
    assert_eq!(owned_containers(), before);

    // A failed import occurs after creating a fresh keyset; its guard must reclaim it.
    assert!(native_tls::Identity::from_pkcs8(
        &certificate,
        b"-----BEGIN PRIVATE KEY-----\ninvalid\n-----END PRIVATE KEY-----"
    )
    .is_err());
    assert_eq!(owned_containers(), before);

    let reloaded = tls::load_or_create(&root).unwrap();
    assert_eq!(reloaded.fingerprint(), fingerprint);
    assert_eq!(
        fs::read(root.join("mobile_tls/cert.pem")).unwrap(),
        certificate
    );
    assert_eq!(fs::read(root.join("mobile_tls/key.pem")).unwrap(), key);
    drop(reloaded);
    assert_eq!(owned_containers(), before);
    let _ = fs::remove_dir_all(root);
}
