//! Windows 窗口管理：顶层窗口枚举、进程身份关联、最小化恢复与前台切换。
//!
//! 约束（对应验收条款）：
//! - PID/HWND 都是易变身份，绝不落库作为永久关联；每次动作前重新枚举核对；
//! - `SetForegroundWindow` 被 Windows 拒绝时如实返回失败原因，不报告成功；
//! - 进程启动成功 ≠ 窗口出现：启动后由 `wait_for_window_by_exe` 轮询确认；
//! - 枚举带 TTL 缓存（约 1.2s），避免高频系统调用。
//!
//! 非 Windows 平台提供空实现（编译不炸，导航如实报不支持）。

use std::collections::HashSet;

use std::path::Path;

use std::sync::Mutex;

use std::time::{Duration, Instant};

use serde::Serialize;

use crate::db::Db;

// ── 记忆持久化（application_settings.nav_window_memory）──────────

const WINDOW_MEMORY_KEY: &str = "nav_window_memory";

pub const WINDOW_CACHE_TTL: Duration = Duration::from_millis(1200);

const FOCUS_VERIFY_TIMEOUT: Duration = Duration::from_millis(900);

const RESTORE_TIMEOUT: Duration = Duration::from_millis(1200);

// ── 缓存与查询 ──────────────────────────────────────────────

/// WM_CLOSE 是异步请求，应用可能弹确认框；只等这一段，之后仍存在的窗口
/// 如实标 `closed=false`，不重试、不强杀（强杀属于进程管理，不是关窗口）。
const CLOSE_VERIFY_TIMEOUT: Duration = Duration::from_millis(2000);

/// WM_QUIT 后等待应用自行退出（保存/清理需要时间）；超时仍未退出的如实上报，
/// 由调用方引导改用强制结束。
const QUIT_VERIFY_TIMEOUT: Duration = Duration::from_millis(3000);

// ── 前台窗口 / 显示器工作区（快速捕获唤起定位用）────────────
//
// 只读 Win32 辅助：HWND 与显示器矩形都只在运行时使用，绝不落库。
// 工作区为物理像素（已排除任务栏），配合 monitor.scale_factor() 做 DPI 换算。

// ── Windows 实现 ────────────────────────────────────────────

#[cfg(windows)]
mod imp {
    use super::*;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM};
    use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
        PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, EnumWindows, GetClassNameW, GetForegroundWindow, GetWindowLongW,
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow,
        IsWindowVisible, SetForegroundWindow, ShowWindowAsync, GWL_EXSTYLE, SW_RESTORE,
        WS_EX_TOOLWINDOW,
    };

    pub(super) fn enumerate_now() -> Vec<WindowInfo> {
        let mut out: Vec<WindowInfo> = Vec::new();
        let lparam = &mut out as *mut Vec<WindowInfo> as LPARAM;
        unsafe {
            EnumWindows(Some(enum_proc), lparam);
            for w in out.iter_mut() {
                w.exe_path = exe_path_of_pid(w.pid);
            }
        }
        out
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> i32 {
        let out = &mut *(lparam as *mut Vec<WindowInfo>);
        unsafe {
            // 只收可见、有标题、非工具窗口的顶层窗口（浏览器的渲染进程不是
            // 顶层窗口，天然不会被当作独立软件）
            if IsWindowVisible(hwnd) == 0 {
                return 1; // TRUE 继续枚举
            }
            if GetWindowLongW(hwnd, GWL_EXSTYLE) & (WS_EX_TOOLWINDOW as i32) != 0 {
                return 1;
            }
            // UWP 挂起窗口被系统「隐身」（cloaked），不算可交互窗口
            let mut cloaked: u32 = 0;
            let hr = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED as u32,
                &mut cloaked as *mut u32 as *mut core::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            if hr == 0 && cloaked != 0 {
                return 1;
            }
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return 1;
            }
            let mut buf = vec![0u16; (len + 1) as usize];
            let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), len + 1);
            let title = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
            if title.trim().is_empty() {
                return 1;
            }
            let mut cls = [0u16; 64];
            let cn = GetClassNameW(hwnd, cls.as_mut_ptr(), 64);
            let class_name = String::from_utf16_lossy(&cls[..cn.max(0) as usize]);
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            out.push(WindowInfo {
                hwnd: hwnd as isize,
                pid,
                title,
                class_name,
                is_minimized: IsIconic(hwnd) != 0,
                exe_path: None,
            });
        }
        1
    }

    pub(super) fn exe_path_of_pid(pid: u32) -> Option<String> {
        if pid == 0 {
            return None;
        }
        unsafe {
            let handle: HANDLE = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut buf = [0u16; 1024];
            let mut size = buf.len() as u32;
            let ok =
                QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut size);
            CloseHandle(handle);
            if ok != 0 && (size as usize) <= buf.len() {
                Some(String::from_utf16_lossy(&buf[..size as usize]).to_ascii_lowercase())
            } else {
                None
            }
        }
    }

    /// 打包应用进程的 AUMID（`Family!App`）。这是 UWP 窗口的权威身份：
    /// WindowsApps 目录名带版本/架构，路径子串匹配不到族名；系统组件的 exe
    /// 甚至不在 WindowsApps 下（如设置的 `C:\Windows\ImmersiveControlPanel`）。
    /// 未打包进程返回 None；查询失败不猜测。
    pub(super) fn aumid_of_pid(pid: u32) -> Option<String> {
        const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
        #[link(name = "kernel32")]
        extern "system" {
            #[link_name = "GetApplicationUserModelId"]
            fn get_application_user_model_id(
                hprocess: HANDLE,
                applicationusermodelidlength: *mut u32,
                applicationusermodelid: *mut u16,
            ) -> u32;
        }
        if pid == 0 {
            return None;
        }
        unsafe {
            let handle: HANDLE = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return None;
            }
            let mut len: u32 = 0;
            let rc = get_application_user_model_id(handle, &mut len, std::ptr::null_mut());
            if rc != ERROR_INSUFFICIENT_BUFFER || len == 0 {
                CloseHandle(handle);
                return None;
            }
            let mut buf = vec![0u16; len as usize];
            let mut cap = len;
            let rc = get_application_user_model_id(handle, &mut cap, buf.as_mut_ptr());
            CloseHandle(handle);
            if rc != 0 {
                return None;
            }
            let used = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            if used == 0 {
                return None;
            }
            Some(String::from_utf16_lossy(&buf[..used]))
        }
    }

    /// 一次性进程快照：pid → parent_pid。
    fn process_parent_map() -> std::collections::HashMap<u32, u32> {
        let mut parents: std::collections::HashMap<u32, u32> = std::collections::HashMap::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap as usize == usize::MAX {
                return parents;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            if Process32FirstW(snap, &mut entry) != 0 {
                loop {
                    parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
                    if Process32NextW(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
        parents
    }

    /// 目标进程树（含 root 自身）的 PID 集合：用于确认新启动的终端窗口。
    pub(super) fn descendant_pids(root: u32) -> HashSet<u32> {
        let parents = process_parent_map();
        let mut out: HashSet<u32> = HashSet::new();
        out.insert(root);
        for &pid in parents.keys() {
            let mut cur = pid;
            let mut depth = 0;
            while cur != 0 && depth < 12 {
                if cur == root {
                    out.insert(pid);
                    break;
                }
                cur = *parents.get(&cur).unwrap_or(&0);
                depth += 1;
            }
        }
        out
    }

    /// 进程 exe 的文件名干若命中启动器家族名，把对应目标标记为「有窗口」。
    /// 只认完整文件名干相等，不做子串匹配，避免把同目录的其他进程误算进来。
    fn mark_launcher_family_hits(
        out: &mut std::collections::HashMap<String, bool>,
        families: &[(String, String)],
        exe_path: &str,
    ) {
        if families.is_empty() {
            return;
        }
        let Some(stem) = exe_stem_lower(exe_path) else {
            return;
        };
        for (key, family) in families {
            if *family == stem {
                if let Some(hit) = out.get_mut(key) {
                    *hit = true;
                }
            }
        }
    }

    /// 目标进程树：返回所有「自身或任意祖先进程的 exe 路径 == target」的 PID。
    ///
    /// 微信/QQ/酷狗等宿主把窗口交给子进程持有，单看窗口 PID 的 exe 会漏掉；
    /// 这里用 Toolhelp 快照一次性拿到父子关系，再逐个核对可执行路径。
    /// 仅在 exe 身份直接匹配不到窗口时调用（标题提示路径），正常导航不付这笔开销。
    ///
    /// 配置为启动器（`... Launcher.exe`）时，启动器拉起主程序后自身退出，
    /// 主程序与启动器的路径、父子链都不再相连；此时按家族名词尾再匹配一次，
    /// 否则窗口与「退出/结束」动作都定位不到真正在运行的应用。
    pub(super) fn identity_pids(target_exe: &str) -> HashSet<u32> {
        use std::collections::{HashMap, HashSet as LocalSet};
        let parents = process_parent_map();
        let want = target_exe.trim().to_ascii_lowercase();
        let family = launcher_family_stem(&want);
        let mut cache: HashMap<u32, bool> = HashMap::new();
        let mut related: LocalSet<u32> = LocalSet::new();
        for &pid in parents.keys() {
            let mut cur = pid;
            let mut depth = 0;
            while cur != 0 && depth < 12 {
                if let Some(&hit) = cache.get(&cur) {
                    if hit {
                        related.insert(pid);
                    }
                    break;
                }
                let is_target = exe_path_of_pid(cur).is_some_and(|p| {
                    p.eq_ignore_ascii_case(&want)
                        || family
                            .as_deref()
                            .is_some_and(|f| exe_stem_lower(&p).as_deref() == Some(f))
                });
                cache.insert(cur, is_target);
                if is_target {
                    related.insert(pid);
                    break;
                }
                cur = *parents.get(&cur).unwrap_or(&0);
                depth += 1;
            }
        }
        related
    }

    /// 前台锁定后的正规激活路径：把**本线程**的输入队列临时挂到当前前台线程，
    /// 再 BringWindowToTop + SetForegroundWindow 重试。
    ///
    /// 旧实现按下 ALT（keybd_event）骗取前台资格，可能打开菜单并干扰用户输入；
    /// AttachThreadInput 不注入任何按键。目标窗口可能属于另一个线程（窗口创建在
    /// 消息循环线程），只挂调用线程并不能把前台资格传给目标线程，必须同时挂过去。
    pub(super) fn force_foreground(h: HWND) -> bool {
        unsafe {
            if IsWindow(h) == 0 {
                return false;
            }
            let fg = GetForegroundWindow();
            let mut fg_pid: u32 = 0;
            let fg_thread = if fg != std::ptr::null_mut() {
                GetWindowThreadProcessId(fg, &mut fg_pid)
            } else {
                0
            };
            let cur_thread = GetCurrentThreadId();
            let mut target_pid: u32 = 0;
            let target_thread = GetWindowThreadProcessId(h, &mut target_pid);
            let mut attached_cur = false;
            let mut attached_target = false;
            if fg_thread != 0 && fg_thread != cur_thread {
                attached_cur = AttachThreadInput(cur_thread, fg_thread, 1) != 0;
            }
            if fg_thread != 0
                && target_thread != 0
                && target_thread != fg_thread
                && target_thread != cur_thread
            {
                attached_target = AttachThreadInput(target_thread, fg_thread, 1) != 0;
            }
            BringWindowToTop(h);
            let ok = SetForegroundWindow(h);
            if attached_target {
                AttachThreadInput(target_thread, fg_thread, 0);
            }
            if attached_cur {
                AttachThreadInput(cur_thread, fg_thread, 0);
            }
            ok != 0
        }
    }

    /// 立即请求把窗口提到前台（不等待核实、不轮询）。
    ///
    /// 与 `focus_window_impl` 的区别：不恢复最小化、不做有界等待，只负责发出
    /// 激活请求并如实返回是否被系统接受。调用方（快速捕获）在异步侧做短时核实，
    /// 避免在命令线程里阻塞近 1 秒。
    pub(super) fn activate_window_now_impl(hwnd: isize) -> bool {
        unsafe {
            let h = hwnd as HWND;
            if IsWindow(h) == 0 {
                return false;
            }
            if GetForegroundWindow() == h {
                return true;
            }
            if SetForegroundWindow(h) != 0 {
                return true;
            }
            force_foreground(h)
        }
    }

    /// 不经裸 `SetForegroundWindow` 的激活：直接挂接输入队列后置前，避免第一次
    /// 被前台锁拒绝时由系统闪烁任务栏按钮（Win11 会残留「需要注意」背板）。
    ///
    /// 先预检能否挂上前台线程：挂不上就不发激活请求，宁可这次不抢前台，也不让
    /// `SetForegroundWindow` 被拒后由系统闪烁任务栏按钮。
    pub(super) fn activate_without_flash_impl(hwnd: isize) -> bool {
        unsafe {
            let h = hwnd as HWND;
            if IsWindow(h) == 0 {
                return false;
            }
            let fg = GetForegroundWindow();
            if fg == h {
                return true;
            }
            let cur_thread = GetCurrentThreadId();
            let mut fg_pid: u32 = 0;
            let fg_thread = if fg.is_null() {
                0
            } else {
                GetWindowThreadProcessId(fg, &mut fg_pid)
            };
            let mut target_pid: u32 = 0;
            GetWindowThreadProcessId(h, &mut target_pid);
            if !fg.is_null() && fg_thread != cur_thread && fg_pid != target_pid {
                if AttachThreadInput(cur_thread, fg_thread, 1) == 0 {
                    return false;
                }
                AttachThreadInput(cur_thread, fg_thread, 0);
            }
            force_foreground(h)
        }
    }

    pub(super) fn focus_window_impl(hwnd: isize) -> Result<FocusOutcome, FocusError> {
        let h = hwnd as HWND;
        unsafe {
            // 动作前重新核对句柄（枚举到执行之间窗口可能已关闭）
            if IsWindow(h) == 0 {
                return Err(FocusError::WindowVanished);
            }
            if IsIconic(h) != 0 {
                ShowWindowAsync(h, SW_RESTORE);
                let deadline = Instant::now() + RESTORE_TIMEOUT;
                while Instant::now() < deadline && IsIconic(h) != 0 {
                    std::thread::sleep(Duration::from_millis(100));
                }
                if IsIconic(h) != 0 {
                    return Err(FocusError::RestoreFailed);
                }
            }
            if SetForegroundWindow(h) == 0 && !force_foreground(h) {
                return Err(FocusError::ForegroundDenied);
            }
            // 核实：前台切换有动画延迟，短暂轮询
            let deadline = Instant::now() + FOCUS_VERIFY_TIMEOUT;
            while Instant::now() < deadline {
                if GetForegroundWindow() == h {
                    return Ok(FocusOutcome::Confirmed);
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Ok(FocusOutcome::Unverified)
        }
    }

    pub(super) fn close_windows_impl(windows: &[WindowInfo]) -> Vec<CloseWindowOutcome> {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            IsWindowVisible, PostMessageW, WM_CLOSE,
        };
        let mut posted: Vec<isize> = Vec::new();
        for w in windows {
            let h = w.hwnd as HWND;
            unsafe {
                // 动作前重新核对句柄（枚举到执行之间窗口可能已被用户关掉）
                if IsWindow(h) == 0 {
                    continue;
                }
                PostMessageW(h, WM_CLOSE, 0, 0);
            }
            posted.push(w.hwnd);
        }
        // 有界轮询核实：WM_CLOSE 异步，应用可能在弹保存确认；超时后仍在的
        // 窗口如实标 closed=false，不重试不强杀。
        //
        // 「关闭成功」有两类结果：句柄消失（普通窗口），或窗口从可见变为不可见
        // （托盘驻留类应用把「关闭」实现为隐藏到托盘，句柄仍然存在）。后者在
        // 用户视角窗口已经关闭；只按 IsWindow 判存活会把成功的关闭误报成
        // 「还有窗口未关闭」，并把「运行中」快捷区一直留在「有窗口」状态。
        let deadline = Instant::now() + CLOSE_VERIFY_TIMEOUT;
        loop {
            posted.retain(|&h| unsafe {
                IsWindow(h as HWND) != 0 && IsWindowVisible(h as HWND) != 0
            });
            if posted.is_empty() || Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let still: HashSet<isize> = posted.into_iter().collect();
        windows
            .iter()
            .map(|w| CloseWindowOutcome {
                hwnd: w.hwnd,
                title: w.title.clone(),
                closed: !still.contains(&w.hwnd),
            })
            .collect()
    }

    pub(super) fn kill_processes_impl(pids: &[u32]) -> Vec<KillProcessOutcome> {
        use windows_sys::Win32::System::Threading::{
            OpenProcess, TerminateProcess, PROCESS_TERMINATE,
        };
        let self_pid = std::process::id();
        pids.iter()
            .map(|&pid| {
                // 绝不结束本进程：目标若恰好是 task_dock 自身，宁可失败也不自杀
                let killed = if pid == self_pid || pid == 0 {
                    false
                } else {
                    unsafe {
                        let handle = OpenProcess(PROCESS_TERMINATE, 0, pid);
                        if handle.is_null() {
                            false
                        } else {
                            let ok = TerminateProcess(handle, 1) != 0;
                            CloseHandle(handle);
                            ok
                        }
                    }
                };
                KillProcessOutcome { pid, killed }
            })
            .collect()
    }

    pub(super) fn identity_has_window_impl(
        exe_keys: &[String],
    ) -> std::collections::HashMap<String, bool> {
        let mut out: std::collections::HashMap<String, bool> = exe_keys
            .iter()
            .map(|k| (k.trim().to_ascii_lowercase(), false))
            .collect();
        if out.is_empty() {
            return out;
        }
        let windows = enumerate_now();
        // UWP 目标没有 exe 身份：按包族名匹配窗口 exe 路径（打包应用路径必含族名）
        let uwp: Vec<(String, String)> = exe_keys
            .iter()
            .filter_map(|k| uwp_family(k).map(|f| (k.trim().to_ascii_lowercase(), f)))
            .collect();
        if !uwp.is_empty() {
            let families: Vec<String> = uwp.iter().map(|(_, f)| f.clone()).collect();
            let mut hits = windows_hit_families(&windows, &families);
            // 进程 AUMID 是打包应用的权威身份；只在需要判定 UWP 时查询，
            // 普通 exe 目标不付这笔 OpenProcess 开销。
            let mut aumid_cache: std::collections::HashMap<u32, Option<String>> =
                std::collections::HashMap::new();
            for w in &windows {
                let family = aumid_cache
                    .entry(w.pid)
                    .or_insert_with(|| aumid_family_of_pid(w.pid));
                if let Some(family) = family {
                    if let Some(hit) = hits.get_mut(family.as_str()) {
                        *hit = true;
                    }
                }
            }
            for (lower_key, family) in &uwp {
                if hits.get(family).copied().unwrap_or(false) {
                    if let Some(hit) = out.get_mut(lower_key) {
                        *hit = true;
                    }
                }
            }
        }
        let parents = process_parent_map();
        // 启动器外壳的家族名：版本化安装的启动器拉起主程序后退出，
        // 窗口属于主程序（如 `Qoder CN.exe`），启动器路径与父子链都不可用。
        let launcher_families: Vec<(String, String)> = exe_keys
            .iter()
            .filter_map(|k| launcher_family_stem(k).map(|f| (k.trim().to_ascii_lowercase(), f)))
            .collect();
        // 祖先 exe 查询带记忆化：多个窗口共享祖先链，避免重复 OpenProcess
        let mut exe_cache: std::collections::HashMap<u32, Option<String>> =
            std::collections::HashMap::new();
        for w in &windows {
            // 窗口自身 exe 直接命中（enumerate 已填 exe_path；查询失败时由链回退补判）
            if let Some(exe) = &w.exe_path {
                if let Some(hit) = out.get_mut(exe) {
                    *hit = true;
                }
                mark_launcher_family_hits(&mut out, &launcher_families, exe);
            }
            // 沿父链找子进程宿主：任意祖先 exe 命中即视为该身份有窗口
            let mut cur = w.pid;
            let mut depth = 0;
            while cur != 0 && depth < 12 {
                let exe = exe_cache.entry(cur).or_insert_with(|| exe_path_of_pid(cur));
                if let Some(p) = exe {
                    if let Some(hit) = out.get_mut(&p.to_ascii_lowercase()) {
                        *hit = true;
                    }
                    mark_launcher_family_hits(&mut out, &launcher_families, p);
                }
                match parents.get(&cur) {
                    Some(&parent) => cur = parent,
                    None => break,
                }
                depth += 1;
            }
        }
        // 以入参原键返回，调用方无需关心内部归一化
        exe_keys
            .iter()
            .map(|k| {
                let v = out
                    .get(&k.trim().to_ascii_lowercase())
                    .copied()
                    .unwrap_or(false);
                (k.clone(), v)
            })
            .collect()
    }

    pub(super) fn threads_of_pids_impl(pids: &[u32]) -> Vec<u32> {
        use windows_sys::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
        };
        let want: HashSet<u32> = pids.iter().copied().collect();
        let mut out: Vec<u32> = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0);
            if snap as usize == usize::MAX {
                return out;
            }
            let mut entry: THREADENTRY32 = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
            if Thread32First(snap, &mut entry) != 0 {
                loop {
                    if want.contains(&entry.th32OwnerProcessID) {
                        out.push(entry.th32ThreadID);
                    }
                    if Thread32Next(snap, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
        }
        out.sort_unstable();
        out.dedup();
        out
    }

    pub(super) fn post_quit_threads_impl(tids: &[u32]) -> usize {
        use windows_sys::Win32::UI::WindowsAndMessaging::{PostThreadMessageW, WM_QUIT};
        let mut posted = 0;
        for &tid in tids {
            unsafe {
                if PostThreadMessageW(tid, WM_QUIT, 0, 0) != 0 {
                    posted += 1;
                }
            }
        }
        posted
    }

    /// 进程是否已退出：Some(true)=已退出，Some(false)=仍在运行，None=无法判定（权限）。
    fn process_exit_state(pid: u32) -> Option<bool> {
        use windows_sys::Win32::Foundation::ERROR_INVALID_PARAMETER;
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        const STILL_ACTIVE: u32 = 259;
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                // 进程已消失且句柄被系统回收后，OpenProcess 报无效参数
                let err = windows_sys::Win32::Foundation::GetLastError();
                return if err == ERROR_INVALID_PARAMETER as u32 {
                    Some(true)
                } else {
                    None
                };
            }
            let mut code: u32 = 0;
            let ok = GetExitCodeProcess(handle, &mut code);
            CloseHandle(handle);
            if ok == 0 {
                return None;
            }
            Some(code != STILL_ACTIVE)
        }
    }

    pub(super) fn wait_processes_exit_impl(pids: &[u32], timeout: Duration) -> usize {
        let mut pending: HashSet<u32> = pids.iter().copied().collect();
        let self_pid = std::process::id();
        pending.remove(&self_pid);
        pending.remove(&0);
        let deadline = Instant::now() + timeout;
        loop {
            pending.retain(|&pid| process_exit_state(pid) != Some(true));
            if pending.is_empty() || Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        pids.iter()
            .filter(|&&pid| pid != self_pid && pid != 0)
            .filter(|&&pid| process_exit_state(pid) == Some(true))
            .count()
    }

    pub(super) fn request_processes_quit_impl(pids: &[u32]) -> QuitProcessesReport {
        let self_pid = std::process::id();
        let targets: Vec<u32> = pids
            .iter()
            .copied()
            .filter(|&pid| pid != self_pid && pid != 0)
            .collect();
        let process_total = targets.len();
        if process_total == 0 {
            return QuitProcessesReport {
                process_total: 0,
                process_exited: 0,
                posted_threads: 0,
            };
        }
        let tids = threads_of_pids_impl(&targets);
        let posted_threads = post_quit_threads_impl(&tids);
        let process_exited = wait_processes_exit_impl(&targets, QUIT_VERIFY_TIMEOUT);
        QuitProcessesReport {
            process_total,
            process_exited,
            posted_threads,
        }
    }

    pub(super) fn pids_with_descendants_impl(pids: &[u32]) -> Vec<u32> {
        let self_pid = std::process::id();
        let mut out: HashSet<u32> = HashSet::new();
        for &pid in pids {
            if pid == 0 || pid == self_pid {
                continue;
            }
            out.insert(pid);
            for child in descendant_pids(pid) {
                if child != self_pid {
                    out.insert(child);
                }
            }
        }
        let mut sorted: Vec<u32> = out.into_iter().collect();
        sorted.sort_unstable();
        sorted
    }
}

// ── 非 Windows 桩 ───────────────────────────────────────────

#[cfg(not(windows))]
mod imp {
    use super::*;

    pub(super) fn enumerate_now() -> Vec<WindowInfo> {
        Vec::new()
    }
    pub(super) fn exe_path_of_pid(_pid: u32) -> Option<String> {
        None
    }
    pub(super) fn aumid_of_pid(_pid: u32) -> Option<String> {
        None
    }
    pub(super) fn identity_pids(_target_exe: &str) -> HashSet<u32> {
        HashSet::new()
    }
    pub(super) fn descendant_pids(root: u32) -> HashSet<u32> {
        let mut s = HashSet::new();
        s.insert(root);
        s
    }
    pub(super) fn focus_window_impl(_hwnd: isize) -> Result<FocusOutcome, FocusError> {
        Err(FocusError::ForegroundDenied)
    }
    pub(super) fn activate_window_now_impl(_hwnd: isize) -> bool {
        false
    }
    pub(super) fn activate_without_flash_impl(_hwnd: isize) -> bool {
        false
    }
    pub(super) fn close_windows_impl(_windows: &[WindowInfo]) -> Vec<CloseWindowOutcome> {
        Vec::new()
    }
    pub(super) fn kill_processes_impl(pids: &[u32]) -> Vec<KillProcessOutcome> {
        pids.iter()
            .map(|&pid| KillProcessOutcome { pid, killed: false })
            .collect()
    }
    pub(super) fn identity_has_window_impl(
        exe_keys: &[String],
    ) -> std::collections::HashMap<String, bool> {
        exe_keys.iter().map(|k| (k.clone(), false)).collect()
    }
    pub(super) fn threads_of_pids_impl(_pids: &[u32]) -> Vec<u32> {
        Vec::new()
    }
    pub(super) fn post_quit_threads_impl(_tids: &[u32]) -> usize {
        0
    }
    pub(super) fn wait_processes_exit_impl(_pids: &[u32], _timeout: Duration) -> usize {
        0
    }
    pub(super) fn request_processes_quit_impl(pids: &[u32]) -> QuitProcessesReport {
        QuitProcessesReport {
            process_total: pids.len(),
            process_exited: 0,
            posted_threads: 0,
        }
    }
    pub(super) fn pids_with_descendants_impl(pids: &[u32]) -> Vec<u32> {
        let mut sorted: Vec<u32> = pids.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        sorted
    }
}

use imp::{
    aumid_of_pid, close_windows_impl, descendant_pids, enumerate_now, exe_path_of_pid,
    focus_window_impl, identity_has_window_impl, identity_pids, kill_processes_impl,
    pids_with_descendants_impl, post_quit_threads_impl, request_processes_quit_impl,
    threads_of_pids_impl, wait_processes_exit_impl,
};

#[cfg(test)]
mod tests;

mod part_01;

pub use part_01::*;
