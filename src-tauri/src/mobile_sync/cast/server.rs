//! 手机投屏 3A / 手机被控 3B 监听（TLS-only）：握手 → 核销票据 → 收帧 / 写控制帧 → 推给前端。
//!
//! 与 `mobile_sync::server` 的关系：共用同一张自签证书与 `tls::TlsIdentity`，
//! 但**独立端口、独立连接语义**（不是 HTTP，而是「一行握手 + 长度前缀帧」）。
//! 端口由 `cast_port_for` 从手机接入端口推导，不新增设置键。
//!
//! 协议见 `docs/mobile/20-cast-streaming.md`（v1 只读投屏）与
//! `docs/mobile/22-android-remote-control.md`（v2 受控模式）。

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Semaphore};

use super::*;
use crate::mobile_sync::control::protocol::{encode_control_frame, normalize_scopes, ControlCommand};
use crate::mobile_sync::control::{ControlState, CONTROL_CHANNEL_CAPACITY};
use crate::mobile_sync::tls::TlsIdentity;

/// TLS 握手超时：与 HTTP 监听保持一致，避免半开连接占住连接额度。
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
/// 读帧头空闲超时：手机端静态画面每 5s 发心跳，30s 足够覆盖一次网络抖动。
const FRAME_IDLE_TIMEOUT: Duration = Duration::from_secs(30);
/// 读帧体超时：一帧 2MB 在局域网上远小于此。
const FRAME_BODY_TIMEOUT: Duration = Duration::from_secs(20);
/// 同时存活连接上限：只有一台手机会连，留一个余量给重连时的旧连接。
const MAX_CONNECTIONS: usize = 2;
/// 连续解码失败容忍次数：超过即断开（偶发坏帧只计数，不掐断会话）。
const MAX_DECODE_FAILURES: u32 = 10;
/// 会话收尾时尽力发送 `stop` 帧的最长等待。
const CONTROL_STOP_WRITE_TIMEOUT: Duration = Duration::from_millis(500);

/// 受控会话连接上下文：控制会话 ID + 来自控制状态发送端的指令队列。
struct ControlConn {
    session_id: String,
    cmd_rx: Option<mpsc::Receiver<Vec<u8>>>,
}

/// 读线程交给主循环的事件：帧、心跳或连接结束原因。
enum ReadEvent {
    Frame { seq: u32, payload: Vec<u8> },
    Heartbeat,
    Closed(String),
}

/// 监听循环：随手机接入监听一起启停（由主管在每次重新绑定时 spawn/abort）。
pub async fn serve(base_port: u16, state: CastState, control: ControlState, tls: TlsIdentity) {
    let Some(port) = protocol::cast_port_for(base_port) else {
        state.set_stopped(Some("投屏端口不可用（端口号越界）".to_string()));
        tracing::warn!("手机投屏未启动：由端口 {base_port} 推导失败");
        return;
    };
    let listener = match TcpListener::bind(("0.0.0.0", port)).await {
        Ok(listener) => listener,
        Err(error) => {
            let message = format!("投屏端口 {port} 绑定失败：{error}");
            tracing::warn!("{message}");
            state.set_stopped(Some(message));
            return;
        }
    };
    state.set_listening(port);
    tracing::info!("手机投屏监听 0.0.0.0:{port}（TLS-only，仅已配对设备可通过握手）");

    let sem = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let mut conns: Vec<tokio::task::JoinHandle<()>> = Vec::new();
    loop {
        conns.retain(|handle| !handle.is_finished());
        tokio::select! {
            _ = crate::agents::shutdown_signal::wait() => {
                tracing::info!("应用退出：关闭手机投屏监听");
                break;
            }
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, peer)) => {
                        let Ok(permit) = sem.clone().try_acquire_owned() else {
                            // 连接额度满：直接关掉，不给对端任何响应。
                            drop(stream);
                            continue;
                        };
                        let state = state.clone();
                        let control = control.clone();
                        let tls = tls.clone();
                        conns.push(tokio::spawn(async move {
                            let _permit = permit;
                            handle_conn(stream, peer, state, control, tls).await;
                        }));
                    }
                    Err(error) => {
                        tracing::warn!("手机投屏 accept 失败: {error}");
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                }
            }
        }
    }

    drop(listener);
    for handle in &conns {
        handle.abort();
    }
    // 监听退出时连接任务被 abort，不会走各自的清理路径：在这里兜底结束受控会话。
    control.shutdown("service_stopped");
    state.set_stopped(None);
}

/// 单条连接：握手 → 会话 → 帧循环（受控模式含控制帧写出）。所有失败路径都只记原因，不回显对端数据。
async fn handle_conn(
    stream: TcpStream,
    peer: SocketAddr,
    state: CastState,
    control: ControlState,
    tls: TlsIdentity,
) {
    let tls_stream = match tokio::time::timeout(HANDSHAKE_TIMEOUT, tls.acceptor().accept(stream))
        .await
    {
        Ok(Ok(stream)) => stream,
        Ok(Err(error)) => {
            tracing::debug!("手机投屏 TLS 握手失败（peer {peer}）: {error}");
            return;
        }
        Err(_) => {
            tracing::debug!("手机投屏 TLS 握手超时（peer {peer}）");
            return;
        }
    };

    let (read_half, mut write_half) = tokio::io::split(tls_stream);
    let mut reader = BufReader::new(read_half);

    // ── 握手行 ────────────────────────────────────────────────────────────
    let mut line = Vec::new();
    let read = {
        let mut limited = (&mut reader).take((protocol::MAX_HANDSHAKE_BYTES as u64) + 1);
        tokio::time::timeout(
            HANDSHAKE_TIMEOUT,
            limited.read_until(b'\n', &mut line),
        )
        .await
    };
    match read {
        Ok(Ok(0)) => {
            tracing::debug!("手机投屏握手：对端直接关闭（peer {peer}）");
            return;
        }
        Ok(Ok(_)) => {}
        Ok(Err(error)) => {
            tracing::debug!("手机投屏握手读取失败（peer {peer}）: {error}");
            return;
        }
        Err(_) => {
            tracing::debug!("手机投屏握手超时（peer {peer}）");
            return;
        }
    }
    if line.len() > protocol::MAX_HANDSHAKE_BYTES {
        let _ = reply(
            &mut write_half,
            ProtocolError::Handshake(HandshakeReject::TooLong),
        )
        .await;
        return;
    }
    let handshake_text = String::from_utf8_lossy(&line).to_string();
    let handshake = match protocol::parse_handshake(&handshake_text) {
        Ok(handshake) => handshake,
        Err(reject) => {
            tracing::debug!("手机投屏握手被拒（peer {peer}）: {}", reject.code());
            let _ = reply(&mut write_half, ProtocolError::Handshake(reject)).await;
            return;
        }
    };

    // ── 票据核销（单次使用）───────────────────────────────────────────────
    let Some(ticket) = state.take_ticket_full(&handshake.ticket) else {
        tracing::debug!("手机投屏握手票据无效或已过期（peer {peer}）");
        let _ = reply(&mut write_half, ProtocolError::Code("unauthorized")).await;
        return;
    };
    let device_id = ticket.device_id;
    let device_name = ticket.device_name;

    // ── 受控模式握手前置校验（v2）────────────────────────────────────────
    let mut control_conn: Option<ControlConn> = None;
    let mut control_grant = None;
    let mut control_tx: Option<mpsc::Sender<Vec<u8>>> = None;
    let mut control_scopes: Vec<String> = Vec::new();
    if handshake.is_control() {
        let Some(session_id) = handshake.session_id.clone() else {
            let _ = reply(&mut write_half, ProtocolError::Code("invalid_control")).await;
            return;
        };
        let Some(grant) = handshake.grant.clone() else {
            let _ = reply(&mut write_half, ProtocolError::Code("invalid_control")).await;
            return;
        };
        if ticket.control_session.as_deref() != Some(session_id.as_str()) {
            tracing::debug!("手机被控握手被拒（peer {peer}）: 票据与会话不匹配");
            let _ = reply(&mut write_half, ProtocolError::Code("invalid_control")).await;
            return;
        }
        let Ok(normalized) = normalize_scopes(&handshake.scopes) else {
            let _ = reply(&mut write_half, ProtocolError::Code("invalid_control")).await;
            return;
        };
        control_scopes = normalized;
        control_grant = Some(grant);
        let (cmd_tx, cmd_rx) = mpsc::channel::<Vec<u8>>(CONTROL_CHANNEL_CAPACITY);
        control_tx = Some(cmd_tx);
        control_conn = Some(ControlConn {
            session_id,
            cmd_rx: Some(cmd_rx),
        });
    } else if ticket.control_session.is_some() {
        let _ = reply(&mut write_half, ProtocolError::Code("invalid_ticket")).await;
        return;
    }

    // ── 建立会话（同时只允许一个）─────────────────────────────────────────
    let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel::<()>();
    let mode = if handshake.is_control() { "control" } else { "view" };
    let Some(session) = state.begin_session(
        device_id.clone(),
        device_name.clone(),
        handshake.w,
        handshake.h,
        stop_tx,
        mode,
        control_scopes.clone(),
    ) else {
        if let (Some(conn), Some(_)) = (control_conn.as_ref(), control_grant.as_ref()) {
            // 并发冲突：把刚登记的待授权会话也结束掉，避免挂在 pending。
            control.end_session(&conn.session_id, "busy");
        }
        let _ = reply(&mut write_half, ProtocolError::Code("busy")).await;
        return;
    };
    if let Some(conn) = control_conn.as_ref() {
        let Some(grant) = control_grant.take() else {
            state.end_session();
            let _ = reply(&mut write_half, ProtocolError::Code("invalid_control")).await;
            return;
        };
        let Some(cmd_tx) = control_tx.take() else {
            state.end_session();
            let _ = reply(&mut write_half, ProtocolError::Code("invalid_control")).await;
            return;
        };
        if let Err(error) = control.activate(&device_id, &conn.session_id, &control_scopes, grant, cmd_tx) {
            tracing::debug!("手机被控握手被拒（peer {peer}）: {}", error.code());
            let _ = state.end_session();
            let _ = reply(&mut write_half, ProtocolError::Code(error.code())).await;
            return;
        }
    }

    let reply_result = if control_conn.is_some() {
        reply_ok_control(&mut write_half, &session.session, &control_scopes).await
    } else {
        reply_ok(&mut write_half, &session.session).await
    };
    if reply_result.is_err() {
        state.end_session();
        if let Some(conn) = control_conn.as_ref() {
            control.end_session(&conn.session_id, "connection_closed");
        }
        return;
    }
    tracing::info!(
        "手机投屏会话开始：设备 {}（{}x{}，手机目标 {}fps，模式 {}）",
        session.device_name,
        handshake.w,
        handshake.h,
        handshake.fps,
        mode
    );
    {
        let event = state.state_event("live", Some(session.clone()), None);
        state.emit_state(event);
    }

    // ── 帧循环（读线程独立，避免 select 取消半帧读取导致流失步）────────────
    // 读半连接交给独立任务：它只做「读帧头 → 读帧体 → 序号去重」，通过有界通道交给
    // 本循环；这样主循环 select 控制命令 / 停止信号时不会打断一次未读完的帧。
    let (frame_tx, mut frame_rx) = mpsc::channel::<ReadEvent>(4);
    let reader_task = tokio::spawn(async move {
        let mut last_seq: u32 = 0;
        let mut seen_frame = false;
        loop {
            let mut header = [0u8; protocol::FRAME_HEADER_LEN];
            match tokio::time::timeout(FRAME_IDLE_TIMEOUT, reader.read_exact(&mut header)).await {
                Ok(Ok(_)) => {}
                Ok(Err(error)) => {
                    let _ = frame_tx
                        .send(ReadEvent::Closed(format!("connection_closed: {error}")))
                        .await;
                    return;
                }
                Err(_) => {
                    let _ = frame_tx.send(ReadEvent::Closed("idle_timeout".to_string())).await;
                    return;
                }
            }
            let Some(frame) = protocol::decode_frame_header(&header) else {
                let _ = frame_tx
                    .send(ReadEvent::Closed("invalid_frame_header".to_string()))
                    .await;
                return;
            };
            if frame.is_heartbeat() {
                // 心跳只用于保活；统计不改，避免静态画面把 fps 算高。
                if frame_tx.send(ReadEvent::Heartbeat).await.is_err() {
                    return;
                }
                continue;
            }
            let mut payload = vec![0u8; frame.payload_len()];
            match tokio::time::timeout(FRAME_BODY_TIMEOUT, reader.read_exact(&mut payload)).await {
                Ok(Ok(_)) => {}
                Ok(Err(error)) => {
                    let _ = frame_tx
                        .send(ReadEvent::Closed(format!(
                            "connection_closed: frame read failed: {error}"
                        )))
                        .await;
                    return;
                }
                Err(_) => {
                    let _ = frame_tx
                        .send(ReadEvent::Closed("frame_body_timeout".to_string()))
                        .await;
                    return;
                }
            }
            // 防御乱序/重复：只接受递增序号（仍要先把帧体读掉，保持帧边界）。
            if seen_frame && frame.seq <= last_seq {
                continue;
            }
            seen_frame = true;
            last_seq = frame.seq;
            if frame_tx
                .send(ReadEvent::Frame {
                    seq: frame.seq,
                    payload,
                })
                .await
                .is_err()
            {
                return;
            }
        }
    });

    let started = Instant::now();
    let mut frames: u64 = 0;
    let mut bytes: u64 = 0;
    let mut decode_failures: u32 = 0;
    let mut ended_reason: Option<String> = None;
    let mut tick = tokio::time::interval(Duration::from_secs(1));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    // 第一次 tick 立即返回：先消费掉，避免首个循环立刻空转。
    tick.tick().await;

    loop {
        if let Some(reason) = control.check_deadlines() {
            ended_reason = Some(reason);
            break;
        }
        let has_control = control_conn.as_ref().is_some_and(|conn| conn.cmd_rx.is_some());
        tokio::select! {
            _ = &mut stop_rx => {
                ended_reason = Some("stopped".to_string());
                break;
            }
            _ = tick.tick() => {}
            command = next_control_frame(&mut control_conn), if has_control => {
                match command {
                    Some(frame) => {
                        if let Err(error) = write_half.write_all(&frame).await {
                            ended_reason = Some(format!("connection_closed: control write failed: {error}"));
                            break;
                        }
                        if let Err(error) = write_half.flush().await {
                            ended_reason = Some(format!("connection_closed: control flush failed: {error}"));
                            break;
                        }
                    }
                    None => {
                        ended_reason = Some("control_channel_closed".to_string());
                        break;
                    }
                }
            }
            event = frame_rx.recv() => {
                match event {
                    None => {
                        ended_reason = Some("connection_closed: reader stopped".to_string());
                        break;
                    }
                    Some(ReadEvent::Closed(reason)) => {
                        ended_reason = Some(reason);
                        break;
                    }
                    Some(ReadEvent::Heartbeat) => {}
                    Some(ReadEvent::Frame { seq, payload }) => {
                        // 校验 JPEG 可解码：坏帧不推给前端，也不立刻掐断会话。
                        let decoded = match image::load_from_memory_with_format(
                            &payload,
                            image::ImageFormat::Jpeg,
                        ) {
                            Ok(image) => image,
                            Err(error) => {
                                decode_failures += 1;
                                tracing::debug!("手机投屏收到不可解码帧（seq {seq}）: {error}");
                                if decode_failures >= MAX_DECODE_FAILURES {
                                    ended_reason = Some("decode_failures".to_string());
                                    break;
                                }
                                continue;
                            }
                        };
                        decode_failures = 0;
                        frames += 1;
                        bytes = bytes.saturating_add(payload.len() as u64);
                        let fps = protocol::average_fps(frames, elapsed_ms(started));
                        state.update_stats(frames, bytes, fps, seq);
                        let data = format!(
                            "data:image/jpeg;base64,{}",
                            base64::engine::general_purpose::STANDARD.encode(&payload)
                        );
                        state.emit_frame(CastFrameEvent {
                            session: session.session.clone(),
                            seq,
                            width: decoded.width(),
                            height: decoded.height(),
                            bytes: payload.len(),
                            frames,
                            fps,
                            ts: now_ms(),
                            data,
                        });
                    }
                }
            }
        }
    }
    reader_task.abort();
    let _ = reader_task.await;

    // 受控会话收尾：先尽力通知手机停止，再结束桌面侧状态。
    if let Some(conn) = control_conn.as_ref() {
        if let Ok(frame) = encode_control_frame(&ControlCommand::Stop {
            session: conn.session_id.clone(),
        }) {
            let _ = tokio::time::timeout(CONTROL_STOP_WRITE_TIMEOUT, async {
                let _ = write_half.write_all(&frame).await;
                let _ = write_half.flush().await;
            })
            .await;
        }
    }
    let snapshot = state.end_session();
    if let Some(conn) = control_conn.as_ref() {
        control.end_session(
            &conn.session_id,
            ended_reason.as_deref().unwrap_or("connection_closed"),
        );
    }
    tracing::info!(
        "手机投屏会话结束：{}（模式 {}，原因 {}）",
        session.device_name,
        mode,
        ended_reason.as_deref().unwrap_or("unknown")
    );
    let event = state.state_event("ended", snapshot, ended_reason.as_deref());
    state.emit_state(event);
    let _ = write_half.shutdown().await;
}

async fn next_control_frame(control_conn: &mut Option<ControlConn>) -> Option<Vec<u8>> {
    match control_conn {
        Some(conn) => match conn.cmd_rx.as_mut() {
            Some(rx) => rx.recv().await,
            None => std::future::pending().await,
        },
        None => std::future::pending().await,
    }
}

/// 回给手机端的失败原因。
enum ProtocolError {
    Handshake(HandshakeReject),
    Code(&'static str),
}

impl ProtocolError {
    fn code(&self) -> &'static str {
        match self {
            ProtocolError::Handshake(reject) => reject.code(),
            ProtocolError::Code(code) => code,
        }
    }
}

/// 一行 JSON 回复（`\n` 结尾）。失败原因只给稳定错误码，不回显对端输入。
async fn reply<W>(write: &mut W, error: ProtocolError) -> std::io::Result<()>
where
    W: AsyncWrite + Unpin,
{
    let mut line = format!(r#"{{"ok":false,"error":"{}"}}"#, error.code()).into_bytes();
    line.push(b'\n');
    write.write_all(&line).await?;
    write.flush().await
}

/// 握手成功回复：会话 ID + 桌面端允许的最高帧率。
async fn reply_ok<W>(write: &mut W, session: &str) -> std::io::Result<()>
where
    W: AsyncWrite + Unpin,
{
    let mut line = format!(
        r#"{{"ok":true,"session":"{session}","max_fps":{}}}"#,
        protocol::DEFAULT_MAX_FPS
    )
    .into_bytes();
    line.push(b'\n');
    write.write_all(&line).await?;
    write.flush().await
}

/// 受控模式握手成功回复：会话 ID + 帧率上限 + 已启用的控制能力。
async fn reply_ok_control<W>(write: &mut W, session: &str, scopes: &[String]) -> std::io::Result<()>
where
    W: AsyncWrite + Unpin,
{
    let payload = serde_json::json!({
        "ok": true,
        "session": session,
        "max_fps": protocol::DEFAULT_MAX_FPS,
        "control": { "enabled": true, "scopes": scopes },
    });
    let mut line = serde_json::to_vec(&payload).unwrap_or_default();
    line.push(b'\n');
    write.write_all(&line).await?;
    write.flush().await
}