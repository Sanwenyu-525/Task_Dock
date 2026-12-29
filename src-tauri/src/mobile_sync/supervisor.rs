//! 移动服务主管的任务所有权与退出收尾。
use super::*;

pub fn spawn_supervisor<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    db: Arc<Db>,
    state: MobileSyncState,
) {
    let mut task = state
        .supervisor
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if task.is_some() {
        return;
    }
    // 投屏/控制事件（帧/状态）要推给前端，先把 AppHandle 挂到对应状态上。
    state.cast_state().attach_app(app.clone());
    state.control_state().attach_app(app);
    let worker_state = state.clone();
    *task = Some(tauri::async_runtime::spawn(async move {
        run_supervisor(db, worker_state).await;
    }));
}

/// 进程退出信号发出后，等待主管与连接任务收尾，再释放 App managed state 的缓存身份。
/// Tauri 最终退出不保证销毁 managed state，不能仅依赖它的析构回收临时系统密钥。
pub async fn shutdown(state: &MobileSyncState) -> bool {
    let task = state
        .supervisor
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .take();
    let stopped = if let Some(mut task) = task {
        match tokio::time::timeout(Duration::from_secs(2), &mut task).await {
            Ok(result) => result.is_ok(),
            Err(_) => {
                task.abort();
                let _ = tokio::time::timeout(Duration::from_secs(1), task).await;
                false
            }
        }
    } else {
        true
    };
    state.lock().tls.take();
    stopped
}

pub(crate) async fn run_supervisor(db: Arc<Db>, state: MobileSyncState) {
    // 状态错误只在变化时记录，避免每个重试周期刷日志。
    let mut last_error: Option<String> = None;
    loop {
        if crate::agents::shutdown_signal::is_set() {
            state.set_stopped();
            tracing::info!("应用退出：手机接入监听停止");
            return;
        }

        let settings = Settings::load(&db).unwrap_or_default();
        if !settings.mobile_sync_enabled {
            if state.is_running() || state.bound_port().is_some() {
                tracing::info!("手机接入已关闭");
            }
            state.set_stopped();
            wait_or_shutdown(Duration::from_secs(1)).await;
            continue;
        }

        let port = settings.mobile_sync_port;
        if state.bound_port() == Some(port) {
            wait_or_shutdown(Duration::from_secs(1)).await;
            continue;
        }

        // TLS 身份（自签证书）只在首次需要时加载一次，之后常驻状态。
        // 加载失败 fail-closed：不回退明文监听，按绑定失败同样的节奏重试。
        let tls = match state.tls_identity() {
            Some(identity) => identity,
            None => match tls::load_or_create(state.data_dir().as_ref()) {
                Ok(identity) => {
                    // 同步密钥加载期间也可能收到退出信号，禁止收尾后再写回缓存身份。
                    if crate::agents::shutdown_signal::is_set() {
                        state.set_stopped();
                        return;
                    }
                    state.set_tls_identity(identity.clone());
                    identity
                }
                Err(message) => {
                    if last_error.as_deref() != Some(message.as_str()) {
                        tracing::warn!("手机接入 TLS 初始化失败: {message}");
                        last_error = Some(message.clone());
                    }
                    state.set_error(message);
                    wait_or_shutdown(Duration::from_secs(5)).await;
                    continue;
                }
            },
        };

        match server::bind(port).await {
            Ok(listener) => {
                last_error = None;
                state.set_running(port);
                tracing::info!(
                    "手机接入监听 0.0.0.0:{}（TLS-only，仅局域网，需用户开启）",
                    port
                );
                // 投屏监听与手机接入同生共死：主监听退出（关服务/换端口/应用退出）
                // 时一起 abort，避免留下一个还开着但没人管的端口。
                let cast_state = state.cast_state();
                let control_state = state.control_state();
                let cast_tls = tls.clone();
                let cast_handle = tokio::spawn(async move {
                    cast::serve(port, cast_state, control_state, cast_tls).await;
                });
                server::serve(listener, db.clone(), state.clone(), port, tls.clone()).await;
                cast_handle.abort();
                state.cast_state().set_stopped(None);
                state.control_state().shutdown("service_stopped");
                state.set_stopped();
            }
            Err(e) => {
                let message = format!("端口 {port} 绑定失败：{e}");
                // 绑定失败可能含系统错误（地址占用/权限），属于可诊断信息，
                // 不含用户数据；只在错误变化时记录一次，避免日志洪水。
                if last_error.as_deref() != Some(message.as_str()) {
                    tracing::warn!("手机接入{}", message);
                    last_error = Some(message.clone());
                }
                state.set_error(message);
                wait_or_shutdown(Duration::from_secs(5)).await;
            }
        }
    }
}

pub(crate) async fn wait_or_shutdown(duration: Duration) {
    tokio::select! {
        _ = crate::agents::shutdown_signal::wait() => {}
        _ = tokio::time::sleep(duration) => {}
    }
}
