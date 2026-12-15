//! App managed state 仍存活时，退出钩子也必须释放缓存身份与监听任务。
#![cfg(windows)]

use std::{fs, net::TcpListener, sync::Arc, time::Duration};
use task_dock_lib::{agents::shutdown_signal, db::Db, mobile_sync};
use tauri::test::{mock_builder, mock_context, noop_assets};

#[path = "support/mobile_tls_containers.rs"]
mod containers;
use containers::owned_containers;

/// 主管现在要 AppHandle 才能把投屏帧推给前端，这里用 MockRuntime 顶替。
/// 主管只打日志/推事件，不碰窗口，MockRuntime 足够；真 WebView 投屏仍属真机验收。
fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
    mock_builder()
        .build(mock_context(noop_assets()))
        .expect("mock app")
}

#[test]
fn application_shutdown_releases_tls_without_dropping_managed_state() {
    let root = std::env::temp_dir().join(format!("taskdock-tls-shutdown-{}", uuid::Uuid::new_v4()));
    let before = owned_containers();
    let db = Arc::new(Db::open_in_memory().unwrap());
    let port = TcpListener::bind(("127.0.0.1", 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    db.set_setting("mobile_sync_enabled", serde_json::json!(true))
        .unwrap();
    db.set_setting("mobile_sync_port", serde_json::json!(port))
        .unwrap();
    let state = mobile_sync::MobileSyncState::new(&db, root.join("mobile_files"));
    // 用生产加载路径预热身份，避免把首次 RSA 生成耗时当作主管停止超时。
    let identity = mobile_sync::tls::load_or_create(&root).unwrap();
    state.set_tls_identity(identity);
    let app = mock_app();
    mobile_sync::spawn_supervisor(app.handle().clone(), db.clone(), state.clone());
    tauri::async_runtime::block_on(async {
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                if mobile_sync::status(&db, &state).running {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        assert!(state.tls_identity().is_some());
        assert_eq!(owned_containers().difference(&before).count(), 1);
        shutdown_signal::begin();
        assert!(mobile_sync::shutdown(&state).await);
        assert!(!mobile_sync::status(&db, &state).running);
        assert!(state.tls_identity().is_none());
        assert_eq!(owned_containers(), before);
        assert!(mobile_sync::shutdown(&state).await, "收尾必须可重入");
    });
    // `state` 在以上清理断言时仍然存活，模拟 Tauri 不销毁 managed state 的退出。
    drop(state);
    drop(db);
    let _ = fs::remove_dir_all(root);
}
