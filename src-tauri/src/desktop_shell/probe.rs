//! 桌面壳层 v3 真机能力探针（无界面 CLI，供打包/验收）：
//! `task-dock.exe --desktop-shell-probe [输出文件]`
//!
//! 必须在已注册稀疏包的外部位置目录运行，才能获得包身份；
//! 输出逐步追加到文件，便于在某个 WinRT 调用等待用户授权时定位卡点。

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;

use super::{
    geolocation, identity, installed_apps, local_calendar, media, notifications, radios,
    running_apps, tray_items, weather,
};

fn emit(path: &PathBuf, line: impl AsRef<str>) {
    let line = line.as_ref();
    println!("{line}");
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{line}");
    }
}

fn current_month() -> String {
    chrono::Local::now().format("%Y-%m").to_string()
}

pub fn run_cli(args: &[String]) -> i32 {
    super::winrt::ensure_com();
    let out = args
        .first()
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("TASK_DOCK_V3_PROBE_OUT").map(PathBuf::from))
        .unwrap_or_else(|| {
            std::env::temp_dir().join(format!("taskdock-v3-probe-{}.log", std::process::id()))
        });
    let _ = std::fs::remove_file(&out);
    emit(&out, format!("out={}", out.display()));
    emit(
        &out,
        format!("packaged={} package_name={:?}", identity::is_packaged(), option_pkg()),
    );

    emit(&out, format!("step=tray_items {}", serde_json::to_string(&tray_items::list()).unwrap_or_default()));

    let installed = installed_apps::installed_shell_apps();
    emit(&out, format!("step=installed_apps count={}", installed.len()));
    for app in installed.iter().take(8) {
        emit(
            &out,
            format!(
                "  installed target_id={:?} name={:?} exe={:?} source={}",
                app.target_id, app.display_name, app.exe_path, app.source
            ),
        );
    }

    let running = running_apps::running_window_apps();
    emit(&out, format!("step=running_apps count={}", running.len()));
    for app in running.iter().take(8) {
        emit(
            &out,
            format!(
                "  running target_id={:?} name={:?} foreground={} title={:?}",
                app.target_id, app.display_name, app.is_foreground, app.window_title
            ),
        );
    }

    match super::taskbar_pins::list_taskbar_pins() {
        Some(pins) => {
            emit(&out, format!("step=taskbar_pins count={}", pins.len()));
            for pin in pins {
                emit(
                    &out,
                    format!(
                        "  pin key={:?} name={:?} exe={:?} aumid={:?}",
                        pin.key, pin.display_name, pin.exe_path, pin.app_user_model_id
                    ),
                );
            }
        }
        None => emit(&out, "step=taskbar_pins unavailable=true"),
    }

    emit(&out, format!("step=radios access={:?}", radios::access_status()));
    emit(
        &out,
        format!("step=radios_state {}", serde_json::to_string(&radios::state_cached()).unwrap_or_default()),
    );

    let notif_access = notifications::access_status();
    emit(&out, format!("step=notifications access={:?}", notif_access));
    if notif_access == identity::PermissionState::Allowed {
        match notifications::list_system() {
            Ok(list) => {
                emit(&out, format!("step=notifications_list count={}", list.len()));
                for item in list.iter().take(5) {
                    emit(
                        &out,
                        format!(
                            "  notif id={} app={:?} title={:?} body_len={} at={}",
                            item.id,
                            item.app_name,
                            item.title.chars().take(60).collect::<String>(),
                            item.body.chars().count(),
                            item.created_at
                        ),
                    );
                }
            }
            Err(error) => emit(&out, format!("step=notifications_list error={error}")),
        }
    }

    let month = current_month();
    let calendar = local_calendar::load_month(Some(&month));
    emit(
        &out,
        format!(
            "step=local_calendar status={:?} month={} events={} message={:?}",
            calendar.status,
            calendar.month,
            calendar.events.len(),
            calendar.message
        ),
    );
    for event in calendar.events.iter().take(5) {
        emit(
            &out,
            format!(
                "  event start={} all_day={} subject={:?} location={:?}",
                event.start,
                event.all_day,
                event.subject.chars().take(60).collect::<String>(),
                event.location
            ),
        );
    }

    let geo_access = geolocation::access_status();
    emit(&out, format!("step=geolocation access={:?}", geo_access));
    if geo_access == identity::PermissionState::Allowed {
        match geolocation::current_location() {
            Ok(fix) => emit(
                &out,
                format!(
                    "step=geolocation_fix ok lat~={:.2} lon~={:.2}",
                    fix.latitude, fix.longitude
                ),
            ),
            Err(error) => emit(&out, format!("step=geolocation_fix error={error}")),
        }
    }

    let media_state = media::get_state(None);
    emit(
        &out,
        format!(
            "step=media available={} session_id={:?} title={:?} status={} sessions={} has_art={}",
            media_state.available,
            media_state.session_id,
            media_state.title.chars().take(40).collect::<String>(),
            media_state.status,
            media_state.sessions.len(),
            media_state.art_url.is_some()
        ),
    );
    for session in media_state.sessions.iter().take(5) {
        emit(
            &out,
            format!(
                "  media_session id={:?} title={:?} status={}",
                session.id,
                session.title.chars().take(40).collect::<String>(),
                session.status
            ),
        );
    }

    let manual = weather::get_weather(true, Some("杭州".into()));
    emit(
        &out,
        format!(
            "step=weather_manual available={} city={:?} temp={:?} aqi={:?} aqi_level={:?} source={} status={} hours={}",
            manual.available,
            manual.city,
            manual.temperature,
            manual.aqi,
            manual.aqi_level,
            manual.location_source,
            manual.location_status,
            manual.hourly.len()
        ),
    );
    weather::clear_cache();
    let auto = weather::get_weather(true, None);
    emit(
        &out,
        format!(
            "step=weather_auto available={} city={:?} temp={:?} aqi={:?} aqi_level={:?} source={} status={} hours={}",
            auto.available,
            auto.city,
            auto.temperature,
            auto.aqi,
            auto.aqi_level,
            auto.location_source,
            auto.location_status,
            auto.hourly.len()
        ),
    );
    emit(&out, "done=true");
    0
}

fn option_pkg() -> Option<String> {
    #[cfg(windows)]
    {
        super::winrt::ensure_com();
        windows::ApplicationModel::Package::Current()
            .ok()
            .and_then(|pkg| pkg.Id().ok())
            .and_then(|id| id.FullName().ok())
            .map(|name| name.to_string())
    }
    #[cfg(not(windows))]
    {
        None
    }
}