//! 运行态应用探测：Toolhelp 进程快照 + 当前前台窗口进程，匹配应用目标 exe 词干。
//! 仅用于 Dock/开始菜单的运行小点与前台高亮；失败时返回空集合（不阻塞应用清单）。

use std::collections::{HashMap, HashSet};
use std::path::Path;

/// 壳层应用运行态快照。
#[derive(Debug, Clone, Default)]
pub struct RunningSnapshot {
    /// 当前运行的进程 exe 词干（小写，不含 `.exe`）。
    pub stems: HashSet<String>,
    /// 当前前台窗口所属进程的 exe 词干（小写）；无法读取时为 None。
    pub foreground: Option<String>,
}

/// 纯函数：从 exe 路径或文件名提取小写词干（`C:\...\Chrome.exe` → `chrome`）。
pub fn exe_stem(path: &str) -> String {
    let trimmed = path.trim().trim_matches('"');
    if trimmed.is_empty() {
        return String::new();
    }
    // 兼容只存了进程名（含 .exe）或完整路径。
    let normalized = trimmed.replace('/', "\\");
    let file_name = normalized.rsplit('\\').next().unwrap_or(&normalized);
    Path::new(file_name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or("")
        .trim()
        .to_lowercase()
}

/// 判断应用是否正在运行：exe 词干命中进程快照；空词干返回 false。
pub fn is_app_running(snapshot: &RunningSnapshot, exe_path: &str) -> bool {
    let stem = exe_stem(exe_path);
    !stem.is_empty() && snapshot.stems.contains(&stem)
}

/// 判断应用是否为当前前台应用：仅当 exe 词干等于前台进程词干。
pub fn is_app_foreground(snapshot: &RunningSnapshot, exe_path: &str) -> bool {
    let stem = exe_stem(exe_path);
    !stem.is_empty() && snapshot.foreground.as_deref() == Some(stem.as_str())
}

#[cfg(windows)]
pub fn snapshot() -> RunningSnapshot {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

    fn wide_to_stem(buf: &[u16]) -> String {
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let raw = String::from_utf16_lossy(&buf[..end]);
        exe_stem(&raw)
    }

    let mut snapshot = RunningSnapshot::default();
    let mut pids: HashMap<u32, String> = HashMap::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if !snap.is_null() && snap != -1isize as _ {
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    let stem = wide_to_stem(&entry.szExeFile);
                    if !stem.is_empty() {
                        snapshot.stems.insert(stem.clone());
                        pids.insert(entry.th32ProcessID, stem);
                    }
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
        let foreground = GetForegroundWindow();
        if !foreground.is_null() {
            let mut pid = 0u32;
            GetWindowThreadProcessId(foreground, &mut pid);
            snapshot.foreground = pids.get(&pid).cloned();
        }
    }
    snapshot
}

#[cfg(not(windows))]
pub fn snapshot() -> RunningSnapshot {
    RunningSnapshot::default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exe_stem_handles_paths_quotes_and_case() {
        assert_eq!(exe_stem(r"C:\Program Files\Google\Chrome\Application\chrome.exe"), "chrome");
        assert_eq!(exe_stem("\"D:\\Apps\\WeChat.exe\""), "wechat");
        assert_eq!(exe_stem("code.exe"), "code");
        assert_eq!(exe_stem(""), "");
    }

    #[test]
    fn running_and_foreground_match_by_stem() {
        let mut s = RunningSnapshot::default();
        s.stems.insert("chrome".into());
        s.stems.insert("code".into());
        s.foreground = Some("chrome".into());
        assert!(is_app_running(&s, r"C:\Apps\Chrome.exe"));
        assert!(!is_app_running(&s, r"C:\Apps\Notepad.exe"));
        assert!(is_app_foreground(&s, r"C:\Apps\Chrome.exe"));
        assert!(!is_app_foreground(&s, r"C:\Apps\VS Code.exe"));
        assert!(!is_app_running(&s, ""));
    }
}