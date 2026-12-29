//! 手机接入服务：serve 领域。
//! 由 `server/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

/// 监听循环：跟随设置启停/端口变更与应用退出信号。`tls` 由主管在绑定前加载。
pub async fn serve(
    listener: TcpListener,
    db: Arc<Db>,
    state: MobileSyncState,
    port: u16,
    tls: TlsIdentity,
) {
    let ctx = Arc::new(ServerCtx {
        db: db.clone(),
        state: state.clone(),
        request_sem: Arc::new(Semaphore::new(MAX_INFLIGHT)),
        change_notifier: crate::mobile_sync::change_notifier::ChangeNotifier::start(db.path()),
        notification_slots: Default::default(),
        tls,
        trace_sessions: Arc::new(Mutex::new(HashMap::new())),
        cast: state.cast_state(),
        control: state.control_state(),
        actions: state.remote_actions_state(),
    });
    let conn_sem = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    // 在途连接任务台账：监听器退出（关服务/换端口/应用退出）时必须把它们一起
    // 收掉，否则旧端口上的请求会在监听关闭后继续跑，任务与连接会累积。
    let mut conns: Vec<tokio::task::JoinHandle<()>> = Vec::new();
    let mut tick = tokio::time::interval(Duration::from_secs(2));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        // 已完成任务及时出账（台账本身受 MAX_CONNECTIONS 约束，不会无界增长）。
        conns.retain(|handle| !handle.is_finished());
        tokio::select! {
            _ = crate::agents::shutdown_signal::wait() => {
                tracing::info!("应用退出：关闭手机接入监听");
                break;
            }
            _ = tick.tick() => {
                let settings = crate::db::Settings::load(&db).unwrap_or_default();
                if !settings.mobile_sync_enabled || settings.mobile_sync_port != port {
                    tracing::info!("手机接入配置变更，重新绑定监听");
                    break;
                }
                if !ctx.state.is_running() {
                    // 状态被外部重置（例如启停竞态）：退出让主管重新评估，
                    // 避免出现「监听在跑但状态显示已停」的分裂。
                    break;
                }
            }
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, peer)) => {
                        match conn_sem.clone().try_acquire_owned() {
                            Ok(permit) => {
                                let ctx = ctx.clone();
                                conns.push(tokio::spawn(async move {
                                    let _permit: OwnedSemaphorePermit = permit;
                                    handle_conn(stream, peer, ctx).await;
                                }));
                            }
                            Err(_) => {
                                conns.push(tokio::spawn(reject_busy(stream)));
                            }
                        }
                    }
                    Err(e) => {
                        tracing::warn!("手机接入 accept 失败: {e}");
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                }
            }
        }
    }

    // 监听器已停止：中止遗留连接任务，保证端口与连接额度随服务关闭一起回收。
    drop(listener);
    let leftover = conns.len();
    for handle in &conns {
        handle.abort();
    }
    // 等取消真正完成，释放连接所持的 ServerCtx/TLS 身份；只发 abort 后直接退出会
    // 在应用最终退出时遗留尚未析构的系统密钥容器。上层 shutdown 对整条收尾设时限。
    for handle in conns.drain(..) {
        let _ = handle.await;
    }
    if leftover > 0 {
        tracing::info!("手机接入关闭：已中止 {leftover} 个在途连接任务");
    }
}
