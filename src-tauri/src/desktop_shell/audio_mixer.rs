//! 快速设置「音量混合器」：枚举默认输出设备上的 Core Audio 音频会话，
//! 按应用分组展示真实音量并支持逐应用调整（`IAudioSessionManager2` + `ISimpleAudioVolume`）。
//!
//! 同一 exe 的多个会话合并为一个应用条目，读取时取有效音量平均，写入时应用到该应用全部会话；
//! 系统声音（PID 0）与 Task Dock 自身不进入列表，不伪造示例应用与音量。

use std::collections::HashMap;

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AudioMixerSession {
    pub id: String,
    pub name: String,
    /// 可执行文件名（如 `chrome.exe`），进程路径不可读时为 None。
    pub process: Option<String>,
    /// 有效音量 0-100；已静音的会话按 0 计算。
    pub volume: u8,
    /// 合并到该应用条目的系统会话数量。
    pub session_count: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq, Default)]
pub struct AudioMixerState {
    pub available: bool,
    pub sessions: Vec<AudioMixerSession>,
    /// 不可用或读取失败时的中文原因（可用时为空）。
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RawSession {
    pid: u32,
    exe_path: Option<String>,
    volume: u8,
    muted: bool,
}

fn friendly_app_name(stem: &str) -> String {
    let key = stem.trim().to_lowercase();
    let mapped = match key.as_str() {
        "chrome" => Some("Google Chrome"),
        "msedge" => Some("Microsoft Edge"),
        "firefox" => Some("Firefox"),
        "wechat" | "wechatappex" | "weixin" => Some("微信"),
        "qq" => Some("QQ"),
        "qqmusic" => Some("QQ音乐"),
        "cloudmusic" => Some("网易云音乐"),
        "spotify" => Some("Spotify"),
        "code" => Some("Visual Studio Code"),
        "potplayer" | "potplayermini64" => Some("PotPlayer"),
        "telegram" => Some("Telegram"),
        "dingtalk" => Some("钉钉"),
        "feishu" | "lark" => Some("飞书"),
        "musicbee" => Some("MusicBee"),
        "aimp" => Some("AIMP"),
        "vlc" => Some("VLC"),
        "steam" => Some("Steam"),
        _ => None,
    };
    if let Some(name) = mapped {
        return name.to_string();
    }
    if key.is_empty() {
        return "未知应用".into();
    }
    let mut chars = stem.trim().chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => "未知应用".into(),
    }
}

fn file_display_name(path: Option<&str>) -> Option<String> {
    path?
        .trim()
        .rsplit(|ch| ch == '\\' || ch == '/')
        .next()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_string)
}

fn session_group_id(exe_path: Option<&str>, pid: u32) -> String {
    let stem = exe_path.map(super::running::exe_stem).unwrap_or_default();
    if stem.is_empty() {
        format!("pid:{pid}")
    } else {
        format!("exe:{stem}")
    }
}

/// 纯函数：按应用合并原始会话，过滤系统声音（PID 0），静音会话按 0 计算有效音量。
fn assemble_sessions(raw: Vec<RawSession>) -> Vec<AudioMixerSession> {
    struct Accumulator {
        name: String,
        process: Option<String>,
        total: u32,
        count: u32,
    }
    let mut order: Vec<String> = Vec::new();
    let mut grouped: HashMap<String, Accumulator> = HashMap::new();
    for item in raw {
        if item.pid == 0 {
            continue;
        }
        let exe = item
            .exe_path
            .as_deref()
            .filter(|path| !path.trim().is_empty());
        let id = session_group_id(exe, item.pid);
        let stem = exe.map(super::running::exe_stem).unwrap_or_default();
        let effective = if item.muted { 0 } else { item.volume.min(100) };
        let entry = grouped.entry(id.clone()).or_insert_with(|| {
            order.push(id.clone());
            Accumulator {
                name: friendly_app_name(&stem),
                process: file_display_name(exe),
                total: 0,
                count: 0,
            }
        });
        entry.total += u32::from(effective);
        entry.count += 1;
    }
    let mut sessions: Vec<AudioMixerSession> = order
        .into_iter()
        .filter_map(|id| {
            let acc = grouped.remove(&id)?;
            let volume = if acc.count == 0 {
                0
            } else {
                ((f64::from(acc.total) / f64::from(acc.count)).round() as u8).min(100)
            };
            Some(AudioMixerSession {
                id,
                name: acc.name,
                process: acc.process,
                volume,
                session_count: acc.count,
            })
        })
        .collect();
    sessions.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    sessions
}

/// 读取默认输出设备上的应用音量会话；失败时返回 `available=false` 与原因。
pub fn state() -> AudioMixerState {
    #[cfg(windows)]
    {
        match imp::enumerate() {
            Ok(raw) => AudioMixerState {
                available: true,
                sessions: assemble_sessions(raw),
                message: None,
            },
            Err(message) => AudioMixerState {
                available: false,
                message: Some(message),
                ..AudioMixerState::default()
            },
        }
    }
    #[cfg(not(windows))]
    {
        AudioMixerState {
            available: false,
            message: Some("音量混合器仅支持 Windows".into()),
            ..AudioMixerState::default()
        }
    }
}

/// 调整指定应用分组的有效音量（0-100）；`id` 必须来自当前 `state()` 列表。
pub fn set_session_volume(id: &str, percent: u8) -> Result<AudioMixerState, String> {
    let target = id.trim();
    if target.is_empty() {
        return Err("无效的应用声音会话标识".into());
    }
    if percent > 100 {
        return Err("音量必须在 0 到 100 之间".into());
    }
    #[cfg(windows)]
    {
        imp::set_volume(target, percent)?;
        Ok(state())
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("音量混合器仅支持 Windows".into())
    }
}

#[cfg(windows)]
mod imp {
    use windows::core::Interface;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, AudioSessionStateExpired, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};

    struct LiveSession {
        raw: super::RawSession,
        volume: ISimpleAudioVolume,
    }

    fn process_image_path(pid: u32) -> Option<String> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
            PROCESS_QUERY_LIMITED_INFORMATION,
        };
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut buffer = vec![0u16; 1024];
            let mut len = buffer.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                buffer.as_mut_ptr(),
                &mut len,
            );
            CloseHandle(handle);
            if ok == 0 || len == 0 {
                return None;
            }
            Some(String::from_utf16_lossy(&buffer[..len as usize]))
        }
    }

    fn collect() -> Result<Vec<LiveSession>, String> {
        super::super::winrt::ensure_com();
        let enumerator: IMMDeviceEnumerator = unsafe {
            CoCreateInstance(
                &MMDeviceEnumerator,
                None::<&windows::core::IUnknown>,
                CLSCTX_ALL,
            )
        }
        .map_err(|error| format!("无法访问系统音频设备：{error}"))?;
        let device = unsafe { enumerator.GetDefaultAudioEndpoint(eRender, eConsole) }
            .map_err(|error| format!("当前没有可用的声音输出设备：{error}"))?;
        let manager: IAudioSessionManager2 = unsafe { device.Activate(CLSCTX_ALL, None) }
            .map_err(|error| format!("无法读取应用音量会话：{error}"))?;
        let sessions = unsafe { manager.GetSessionEnumerator() }
            .map_err(|error| format!("无法读取应用音量会话：{error}"))?;
        let count = unsafe { sessions.GetCount() }
            .map_err(|error| format!("无法读取应用音量会话：{error}"))?;
        let self_pid = std::process::id();
        let mut result = Vec::new();
        for index in 0..count {
            let Ok(control) = (unsafe { sessions.GetSession(index) }) else {
                continue;
            };
            let Ok(control2) = control.cast::<IAudioSessionControl2>() else {
                continue;
            };
            let Ok(pid) = (unsafe { control2.GetProcessId() }) else {
                continue;
            };
            if pid == 0 || pid == self_pid {
                continue;
            }
            let Ok(session_state) = (unsafe { control2.GetState() }) else {
                continue;
            };
            if session_state == AudioSessionStateExpired {
                continue;
            }
            let Ok(grouping) = (unsafe { control2.GetGroupingParam() }) else {
                continue;
            };
            let Ok(volume) = (unsafe { manager.GetSimpleAudioVolume(Some(&grouping), 0) }) else {
                continue;
            };
            let Ok(level) = (unsafe { volume.GetMasterVolume() }) else {
                continue;
            };
            let muted = unsafe { volume.GetMute() }
                .map(|value| value.as_bool())
                .unwrap_or(false);
            let percent = (level.clamp(0.0, 1.0) * 100.0).round() as u8;
            result.push(LiveSession {
                raw: super::RawSession {
                    pid,
                    exe_path: process_image_path(pid),
                    volume: percent,
                    muted,
                },
                volume,
            });
        }
        Ok(result)
    }

    pub fn enumerate() -> Result<Vec<super::RawSession>, String> {
        Ok(collect()?.into_iter().map(|session| session.raw).collect())
    }

    pub fn set_volume(target: &str, percent: u8) -> Result<(), String> {
        let sessions = collect()?;
        let mut matched = 0usize;
        let mut last_error: Option<windows::core::Error> = None;
        for session in sessions {
            if super::session_group_id(session.raw.exe_path.as_deref(), session.raw.pid) != target {
                continue;
            }
            matched += 1;
            let level = f32::from(percent) / 100.0;
            if let Err(error) = unsafe { session.volume.SetMasterVolume(level, std::ptr::null()) } {
                last_error = Some(error);
                continue;
            }
            let muted = unsafe { session.volume.GetMute() }
                .map(|value| value.as_bool())
                .unwrap_or(false);
            if percent > 0 && muted {
                if let Err(error) = unsafe { session.volume.SetMute(false, std::ptr::null()) } {
                    last_error = Some(error);
                }
            }
        }
        if matched == 0 {
            return Err("该应用的声音会话已结束，请刷新后重试".into());
        }
        if let Some(error) = last_error {
            return Err(format!("调整应用音量失败：{error}"));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_sessions_by_app_and_averages_effective_volume() {
        let sessions = assemble_sessions(vec![
            RawSession {
                pid: 101,
                exe_path: Some(r"C:\Apps\cloudmusic.exe".into()),
                volume: 80,
                muted: false,
            },
            RawSession {
                pid: 102,
                exe_path: Some(r"C:\Apps\cloudmusic.exe".into()),
                volume: 50,
                muted: true,
            },
            RawSession {
                pid: 0,
                exe_path: Some(r"C:\Windows\System32\svchost.exe".into()),
                volume: 100,
                muted: false,
            },
            RawSession {
                pid: 201,
                exe_path: Some(r"C:\Apps\chrome.exe".into()),
                volume: 35,
                muted: false,
            },
            RawSession {
                pid: 301,
                exe_path: None,
                volume: 64,
                muted: false,
            },
        ]);
        assert_eq!(sessions.len(), 3);
        let chrome = sessions
            .iter()
            .find(|item| item.id == "exe:chrome")
            .unwrap();
        assert_eq!(chrome.name, "Google Chrome");
        assert_eq!(chrome.process.as_deref(), Some("chrome.exe"));
        assert_eq!(chrome.volume, 35);
        assert_eq!(chrome.session_count, 1);
        let music = sessions
            .iter()
            .find(|item| item.id == "exe:cloudmusic")
            .unwrap();
        assert_eq!(music.name, "网易云音乐");
        assert_eq!(music.volume, 40);
        assert_eq!(music.session_count, 2);
        let unknown = sessions.iter().find(|item| item.id == "pid:301").unwrap();
        assert_eq!(unknown.name, "未知应用");
        assert_eq!(unknown.process, None);
        assert_eq!(unknown.volume, 64);
        assert!(sessions.iter().all(|item| item.id != "exe:svchost"));
    }

    #[test]
    fn friendly_names_cover_common_apps_and_titlecase_fallback() {
        assert_eq!(friendly_app_name("msedge"), "Microsoft Edge");
        assert_eq!(friendly_app_name("WeChat"), "微信");
        assert_eq!(friendly_app_name("code"), "Visual Studio Code");
        assert_eq!(friendly_app_name("notepad"), "Notepad");
        assert_eq!(friendly_app_name("  "), "未知应用");
    }

    #[test]
    fn rejects_invalid_session_id_and_percent_before_system_call() {
        assert!(set_session_volume("   ", 50).unwrap_err().contains("无效"));
        assert!(set_session_volume("exe:chrome", 101)
            .unwrap_err()
            .contains("0 到 100"));
    }
}
