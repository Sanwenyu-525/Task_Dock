//! 手机投屏监听（TLS-only）：握手 → 核销票据 → 收帧 → 推给前端。
//!
//! 与 `mobile_sync::server` 的关系：共用同一张自签证书与 `tls::TlsIdentity`，
//! 但**独立端口、独立连接语义**（不是 HTTP，而是「一行握手 + 长度前缀帧」）。
//! 端口由 `cast_port_for` 从手机接入端口推导，不新增设置键。

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Semaphore;

use super::*;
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

/// 监听循环：随手机接入监听一起启停（由主管在每次重新绑定时 spawn/abort）。
pub async fn serve(base_port: u16, state: CastState, tls: TlsIdentity) {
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
                        let tls = tls.clone();
                        conns.push(tokio::spawn(async move {
                            let _permit = permit;
                            handle_conn(stream, peer, state, tls).await;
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
    state.set_stopped(None);
}

/// 单条连接：握手 → 会话 → 帧循环。所有失败路径都只记原因，不回显对端数据。
async fn handle_conn(stream: TcpStream, peer: SocketAddr, state: CastState, tls: TlsIdentity) {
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
    let Some((device_id, device_name)) = state.take_ticket(&handshake.ticket) else {
        tracing::debug!("手机投屏握手票据无效或已过期（peer {peer}）");
        let _ = reply(&mut write_half, ProtocolError::Code("unauthorized")).await;
        return;
    };

    // ── 建立会话（同时只允许一个）─────────────────────────────────────────
    let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel::<()>();
    let Some(session) = state.begin_session(
        device_id,
        device_name,
        handshake.w,
        handshake.h,
        stop_tx,
    ) else {
        let _ = reply(&mut write_half, ProtocolError::Code("busy")).await;
        return;
    };
    if reply_ok(&mut write_half, &session.session).await.is_err() {
        state.end_session();
        return;
    }
    tracing::info!(
        "手机投屏会话开始：设备 {}（{}x{}，手机目标 {}fps）",
        session.device_name,
        handshake.w,
        handshake.h,
        handshake.fps
    );
    {
        let event = state.state_event("live", Some(session.clone()), None);
        state.emit_state(event);
    }

    // ── 帧循环 ────────────────────────────────────────────────────────────
    let started = Instant::now();
    let mut frames: u64 = 0;
    let mut bytes: u64 = 0;
    let mut last_seq: u32 = 0;
    let mut decode_failures: u32 = 0;
    let mut ended_reason: Option<String> = None;

    loop {
        let mut header = [0u8; protocol::FRAME_HEADER_LEN];
        let read = tokio::select! {
            _ = &mut stop_rx => {
                ended_reason = Some("stopped".to_string());
                break;
            }
            result = tokio::time::timeout(FRAME_IDLE_TIMEOUT, reader.read_exact(&mut header)) => result,
        };
        match read {
            Ok(Ok(_)) => {}
            Ok(Err(error)) => {
                ended_reason = Some(format!("connection_closed: {error}"));
                break;
            }
            Err(_) => {
                ended_reason = Some("idle_timeout".to_string());
                break;
            }
        }
        let Some(frame) = protocol::decode_frame_header(&header) else {
            ended_reason = Some("invalid_frame_header".to_string());
            break;
        };
        if frame.is_heartbeat() {
            // 心跳只用于保活；统计不改，避免静态画面把 fps 算高。
            continue;
        }
        // 防御乱序/重复：只接受递增序号。
        if frames > 0 && frame.seq <= last_seq {
            continue;
        }
        let mut payload = vec![0u8; frame.payload_len()];
        match tokio::time::timeout(FRAME_BODY_TIMEOUT, reader.read_exact(&mut payload)).await {
            Ok(Ok(_)) => {}
            Ok(Err(error)) => {
                ended_reason = Some(format!("frame_read_failed: {error}"));
                break;
            }
            Err(_) => {
                ended_reason = Some("frame_body_timeout".to_string());
                break;
            }
        }
        // 校验 JPEG 可解码：坏帧不推给前端，也不立刻掐断会话。
        let decoded = match image::load_from_memory_with_format(
            &payload,
            image::ImageFormat::Jpeg,
        ) {
            Ok(image) => image,
            Err(error) => {
                decode_failures += 1;
                tracing::debug!("手机投屏收到不可解码帧（seq {}）: {error}", frame.seq);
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
        last_seq = frame.seq;
        let fps = protocol::average_fps(frames, elapsed_ms(started));
        state.update_stats(frames, bytes, fps, last_seq);
        let data = format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&payload)
        );
        state.emit_frame(CastFrameEvent {
            session: session.session.clone(),
            seq: frame.seq,
            width: decoded.width(),
            height: decoded.height(),
            bytes: payload.len(),
            frames,
            fps,
            ts: now_ms(),
            data,
        });
    }

    let snapshot = state.end_session();
    tracing::info!(
        "手机投屏会话结束：{}（原因 {}）",
        session.device_name,
        ended_reason.as_deref().unwrap_or("unknown")
    );
    let event = state.state_event("ended", snapshot, ended_reason.as_deref());
    state.emit_state(event);
    let _ = write_half.shutdown().await;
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