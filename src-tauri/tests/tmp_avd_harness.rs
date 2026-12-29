//! 临时 AVD 受控联调夹具（不提交）：在进程内启动真实 mobile_sync 主管（HTTP 配对/控制路由 +
//! TLS 投屏/控制监听），把状态写到 tmp 文件，并从命令文件轮询接收桌面输入指令。
#![cfg(windows)]

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use task_dock_lib::db::Db;
use task_dock_lib::mobile_sync;
use task_dock_lib::mobile_sync::control::protocol::{ControlInput, KeyName};
use tauri::test::{mock_builder, mock_context, noop_assets};

const HTTP_PORT: u16 = 47922;

fn dir() -> PathBuf {
    PathBuf::from("D:/Develop/task_dock/tmp/avd-remote-control")
}

fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
    mock_builder()
        .build(mock_context(noop_assets()))
        .expect("mock app")
}

fn parse_input(line: &str) -> Result<ControlInput, String> {
    let parts: Vec<&str> = line.split_whitespace().collect();
    match parts.as_slice() {
        ["tap", x, y] => Ok(ControlInput::Tap {
            x: x.parse().map_err(|_| "bad x")?,
            y: y.parse().map_err(|_| "bad y")?,
        }),
        ["long", x, y, ms] => Ok(ControlInput::Long {
            x: x.parse().map_err(|_| "bad x")?,
            y: y.parse().map_err(|_| "bad y")?,
            ms: ms.parse().map_err(|_| "bad ms")?,
        }),
        ["swipe", ms, pts @ ..] if pts.len() >= 2 => {
            let mut points = Vec::new();
            for pair in pts {
                let (x, y) = pair.split_once(',').ok_or("bad pt")?;
                points.push([
                    x.parse().map_err(|_| "bad px")?,
                    y.parse().map_err(|_| "bad py")?,
                ]);
            }
            Ok(ControlInput::Swipe {
                pts: points,
                ms: ms.parse().map_err(|_| "bad ms")?,
            })
        }
        ["key", key] => {
            let key = match *key {
                "BACK" => KeyName::Back,
                "HOME" => KeyName::Home,
                "RECENTS" => KeyName::Recents,
                other => return Err(format!("unknown key {other}")),
            };
            Ok(ControlInput::Key { key })
        }
        _ => Err(format!("unknown command: {line}")),
    }
}

#[test]
fn avd_remote_control_harness() {
    let root = dir();
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let cmd_path = root.join("cmd.txt");
    let status_path = root.join("status.json");
    fs::write(&cmd_path, "").unwrap();

    let db = Arc::new(Db::open_in_memory().unwrap());
    db.set_setting("mobile_sync_enabled", json!(true)).unwrap();
    db.set_setting("mobile_sync_port", json!(HTTP_PORT)).unwrap();
    let state = mobile_sync::MobileSyncState::new(&db, root.join("mobile_files"));
    let identity = mobile_sync::tls::load_or_create(&root).unwrap();
    let tls_fp = identity.fingerprint().to_string();
    state.set_tls_identity(identity);

    let app = mock_app();
    mobile_sync::spawn_supervisor(app.handle().clone(), db.clone(), state.clone());

    let start = Instant::now();
    while !mobile_sync::status(&db, &state).running && start.elapsed() < Duration::from_secs(15) {
        thread::sleep(Duration::from_millis(50));
    }

    let mut pairing: Value = Value::Null;
    let mut sends: Vec<Value> = Vec::new();
    let mut processed_lines = 0usize;
    let mut last_cmd = String::new();
    let mut error: Option<String> = None;
    let cast_port = mobile_sync::cast::protocol::cast_port_for(HTTP_PORT);

    println!("[harness] ready http={HTTP_PORT} cast={cast_port:?}");
    let mut last_phase = String::new();
    let boot = Instant::now();

    loop {
        // 读取追加到命令文件的新命令（逐行处理）。
        if let Ok(text) = fs::read_to_string(&cmd_path) {
            let lines: Vec<String> = text.lines().map(|s| s.to_string()).filter(|s| !s.is_empty()).collect();
            while processed_lines < lines.len() {
                let line = lines[processed_lines].trim().to_string();
                processed_lines += 1;
                last_cmd = line.clone();
                match line.as_str() {
                    "pair" => match mobile_sync::start_pairing(&db, &state) {
                        Ok(offer) => {
                            pairing = json!({
                                "code": offer.code,
                                "lan_ip": offer.lan_ip,
                                "port": offer.port,
                                "server_name": offer.server_name,
                                "qr_payload": offer.qr_payload,
                                "tls_fingerprint": offer.tls_fingerprint,
                            });
                            error = None;
                            println!("[harness] pairing code {} at {}:{}", offer.code, offer.lan_ip, offer.port);
                        }
                        Err(e) => {
                            error = Some(format!("pair error: {e}"));
                        }
                    },
                    "clear_error" => error = None,
                    "stop_control" => {
                        let snapshot = state.control_state().snapshot();
                        let stopped = if snapshot.phase == "active" {
                            state.cast_state().request_stop()
                        } else if let Some(sid) = snapshot.session_id.as_deref() {
                            state.control_state().end_session(sid, "stopped").is_some()
                        } else {
                            false
                        };
                        sends.push(json!({"cmd": line, "result": stopped}));
                    }
                    "stop_cast" => {
                        let stopped = state.cast_state().request_stop();
                        sends.push(json!({"cmd": line, "result": stopped}));
                    }
                    "send" => {}
                    "exit" => {
                        println!("[harness] exit requested");
                        break;
                    }
                    _ => match parse_input(&line) {
                        Ok(input) => match state.control_state().send_input(input) {
                            Ok(result) => {
                                sends.push(json!({"cmd": line, "seq": result.seq, "ok": true}));
                                if sends.len() > 80 {
                                    sends.remove(0);
                                }
                            }
                            Err(e) => {
                                sends.push(json!({"cmd": line, "ok": false, "error": e.code()}));
                                if sends.len() > 80 {
                                    sends.remove(0);
                                }
                            }
                        },
                        Err(e) => {
                            sends.push(json!({"cmd": line, "ok": false, "error": e}));
                            if sends.len() > 80 {
                                sends.remove(0);
                            }
                        }
                    },
                }
            }
        }

        let control = state.control_state().snapshot();
        if control.phase != last_phase {
            println!(
                "[harness] control phase: {} -> {} (error={:?}, session={:?})",
                last_phase, control.phase, control.error, control.session_id
            );
            last_phase = control.phase.clone();
        }
        let cast = state.cast_state().status(true, tls_fp.clone());
        let sync = mobile_sync::status(&db, &state);
        let devices: Vec<Value> = mobile_sync::list_active_devices(&db)
            .unwrap_or_default()
            .into_iter()
            .map(|d| json!({"id": d.id, "name": d.name, "platform": d.platform, "last_ip": d.last_ip}))
            .collect();
        let payload = json!({
            "ready": true,
            "error": error,
            "uplink": format!("uptime={}s", boot.elapsed().as_secs()),
            "pairing": pairing,
            "sync_running": sync.running,
            "sync_error": sync.error,
            "devices": devices,
            "control": control,
            "cast": cast,
            "last_cmd": last_cmd,
            "sends": sends,
        });
        let tmp = root.join("status.json.tmp");
        if fs::write(&tmp, serde_json::to_vec_pretty(&payload).unwrap()).is_ok() {
            let _ = fs::rename(&tmp, &status_path);
        }
        thread::sleep(Duration::from_millis(80));
    }

    let _ = mobile_sync::shutdown(&state);
    let _ = fs::remove_dir_all(&root);
}