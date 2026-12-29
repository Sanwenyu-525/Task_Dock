//! Native v2 guardian adapter. No Tauri or app-data access in the worker.
use super::{imp, lock_icons, lock_transition, release_locked, fail, set_error, set_recovery, RecoveryStatus, HiddenIcons, HideFailure, IconIdentity, IconView, ICONS, ICON_TRANSITION};
use super::super::icons_recovery::{self as recovery, Actor, Completion, Lease, OriginalView, Owner, OwnerPresence, Phase, Store, Token, ViewIdentity};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE};

struct Handle(HANDLE);
impl Drop for Handle { fn drop(&mut self) { unsafe { CloseHandle(self.0); } } }

/// The Shell view and guardian parent must belong to this same Windows user.
/// The OS-provided TokenUser SID pointer is bounded within its returned buffer.
fn process_sid(handle: HANDLE) -> Result<String, String> {
    use windows_sys::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows_sys::Win32::System::Threading::OpenProcessToken;
    let mut token = std::ptr::null_mut();
    if unsafe { OpenProcessToken(handle, TOKEN_QUERY, &mut token) } == 0 { return Err("无法核验进程用户".into()); }
    let token = Handle(token);
    let mut needed = 0u32;
    unsafe { GetTokenInformation(token.0, TokenUser, std::ptr::null_mut(), 0, &mut needed); }
    if needed < std::mem::size_of::<TOKEN_USER>() as u32 || needed > 65536 { return Err("进程用户信息长度无效".into()); }
    let mut raw = vec![0u8; needed as usize];
    if unsafe { GetTokenInformation(token.0, TokenUser, raw.as_mut_ptr().cast(), needed, &mut needed) } == 0 {
        return Err("无法读取进程用户".into());
    }
    let user = unsafe { std::ptr::read_unaligned(raw.as_ptr().cast::<TOKEN_USER>()) };
    let offset = (user.User.Sid as usize).checked_sub(raw.as_ptr() as usize).ok_or("无效进程SID")?;
    let sid = raw.get(offset..).ok_or("无效进程SID")?;
    let count = *sid.get(1).ok_or("无效进程SID")? as usize;
    if count > 15 { return Err("无效进程SID".into()); }
    let sid = sid.get(..8+count*4).ok_or("无效进程SID")?;
    crate::recycle::volume::sid_bytes_to_string(sid).ok_or_else(|| "无效进程SID".into())
}

pub(super) fn check_same_user(handle: HANDLE) -> Result<(), String> {
    if process_sid(handle)? != process_sid(unsafe { GetCurrentProcess() })? {
        return Err("桌面所属用户与当前用户不同，禁止接管或恢复".into());
    }
    Ok(())
}

fn encode(value: HiddenIcons) -> OriginalView {
    let identity = value.identity;
    OriginalView { identity: ViewIdentity {
        worker: identity.view.worker as i64, def_view: identity.view.def_view as i64,
        list_view: identity.view.list_view as i64,
        explorer: Owner { pid: identity.process_id, birth: identity.process_created },
    }, def_was_enabled: value.def_was_enabled, list_was_visible: value.list_was_visible }
}
fn decode(value: OriginalView) -> Result<HiddenIcons, String> {
    let id = value.identity;
    Ok(HiddenIcons { identity: IconIdentity { view: IconView {
        worker: isize::try_from(id.worker).map_err(|_| "桌面恢复句柄超限")?,
        def_view: isize::try_from(id.def_view).map_err(|_| "桌面恢复句柄超限")?,
        list_view: isize::try_from(id.list_view).map_err(|_| "桌面恢复句柄超限")?,
    }, process_id: id.explorer.pid, process_created: id.explorer.birth },
    def_was_enabled: value.def_was_enabled, list_was_visible: value.list_was_visible })
}
fn retired(value: OriginalView) -> bool {
    // A different current HWND alone does not prove old view retirement.
    recovery::inspect_owner(value.identity.explorer) == OwnerPresence::AbsentOrReused
}
fn prove(value: OriginalView) -> Result<Completion, String> {
    if retired(value) { return Ok(Completion::RetiredView); }
    imp::restore_hidden(decode(value)?)?;
    Ok(Completion::VerifiedChangedBits)
}
fn stop_child(child: &mut Option<Child>) -> Result<(), String> {
    if let Some(process) = child.as_mut() {
        if process.try_wait().map_err(|e| format!("检查图标看护失败：{e}"))?.is_none() {
            process.kill().map_err(|e| format!("停止图标看护失败：{e}"))?;
            let end = Instant::now() + Duration::from_secs(2);
            loop {
                if process.try_wait().map_err(|e| format!("等待图标看护退出失败：{e}"))?.is_some() { break; }
                if Instant::now() >= end { return Err("图标看护退出待确认".into()); }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        *child = None;
    }
    Ok(())
}
fn child_alive(child: &mut Option<Child>) -> Result<(), String> {
    let child = child.as_mut().ok_or("缺少桌面图标看护进程")?;
    if child.try_wait().map_err(|e| format!("检查图标看护失败：{e}"))?.is_some() {
        return Err("桌面图标看护已退出，禁止继续接管".into());
    }
    Ok(())
}

fn spawn_ready(token: &Token) -> Result<Child, String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法获取当前程序路径：{e}"))?;
    let mut child = Some(Command::new(exe).arg("--desktop-layer-icons-watchdog-v2")
        .arg(token.owner.pid.to_string()).arg(token.owner.birth.to_string()).arg(&token.nonce)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).creation_flags(0x0800_0000)
        .spawn().map_err(|e| format!("启动图标看护失败：{e}"))?);
    let result = (|| {
        let stdout = child.as_mut().and_then(|p| p.stdout.take()).ok_or("看护握手管道缺失")?;
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let mut line = Vec::new();
            let result = BufReader::new(stdout.take(128)).read_until(b'\n', &mut line).map(|_| line);
            let _ = tx.send(result);
        });
        let line = rx.recv_timeout(Duration::from_secs(3)).map_err(|_| "桌面图标看护握手超时")?
            .map_err(|_| "桌面图标看护握手读取失败")?;
        if !ready_matches(&line, token) { return Err("桌面图标看护握手不匹配".into()); }
        child_alive(&mut child)
    })();
    if let Err(error) = result {
        // Only the exact newly spawned process. Prepared has no mutation, so
        // even a failed stop cannot cause an unproven native restore.
        let cleanup = stop_child(&mut child).err();
        if child.is_some() { lock_icons().watchdog = child; }
        return Err(match cleanup { Some(e) => format!("{error}；{e}"), None => error });
    }
    child.take().ok_or_else(|| "桌面图标看护握手缺失".into())
}
fn ready_matches(line: &[u8], token: &Token) -> bool {
    line == format!("READY {}\n", token.nonce).as_bytes()
}

/// Account for failures for which the live owner has concrete knowledge that
/// no native write happened, or rollback already verified the original view.
/// Do not apply restore again after such a proof (other actors may change bits).
fn settle_known_abort(lease: &Lease<'_>, token: &Token, error: &HideFailure) -> Result<(), String> {
    let record = lease.read()?.ok_or("桌面图标恢复记录缺失")?;
    if record.token() != token { return Err("桌面图标恢复令牌已变化".into()); }
    if record.phase() != Phase::Armed { return Ok(()); }
    let presence = recovery::inspect_owner(token.owner);
    if error.before_mutation {
        lease.complete_unmutated(&record, token, presence)?;
    } else if error.recovery.is_none() {
        // Native rollback just returned successful exact readback under this lease.
        recovery::complete_authorized(lease, &record, presence, Actor::Owner(token), |_| Ok(Completion::VerifiedChangedBits))?;
    }
    Ok(())
}

/// Parent owns transition mutex and lease. Verify and persist Restored before
/// disarming the specific child; if either step fails retain the evidence.
fn finish_owned(lease: &Lease<'_>, token: &Token) -> Result<(), String> {
    release_locked(&ICONS, |_| {
        let record = lease.read()?.ok_or("桌面图标恢复记录缺失")?;
        recovery::complete_authorized(lease, &record, recovery::inspect_owner(record.token().owner), Actor::Owner(token), prove)?;
        Ok(())
    }, |child| {
        let record = lease.read()?.ok_or("桌面图标恢复记录缺失")?;
        if record.token() != token || record.phase() != Phase::Restored { return Err("图标恢复记录尚未核验".into()); }
        stop_child(child)?;
        lease.remove_completed(&record)
    })
}
pub(super) fn release_owned() -> Result<(), String> {
    let token = lock_icons().token.clone();
    let Some(token) = token else {
        // No ownership: never clear a marker or change shell windows.
        return release_locked(&ICONS, |_| Err("缺少图标恢复令牌，已保留证据".into()), |_| Err("缺少图标恢复令牌".into()));
    };
    lock_icons().active = false;
    let store = Store::current()?;
    let lease = store.try_lease()?;
    finish_owned(&lease, &token)
}

pub(super) fn release() -> Result<(), String> {
    let _transition = lock_transition(&ICON_TRANSITION);
    let result = release_owned();
    if let Err(error) = &result { set_recovery(Some(RecoveryStatus::V2Pending)); set_error(Some(error.clone())); }
    result
}

pub(super) fn startup() -> Result<bool, String> {
    let store = Store::current()?;
    let lease = store.try_lease()?;
    recover_existing(&lease)
}

pub(super) fn recover_existing(lease: &Lease<'_>) -> Result<bool, String> {
    let Some(record) = lease.read()? else { return Ok(false); };
    let restored = recovery::complete_authorized(lease, &record,
        recovery::inspect_owner(record.token().owner), Actor::Startup, prove)?;
    lease.remove_completed(&restored)?;
    Ok(true)
}

pub(super) fn take_over(app: &AppHandle) -> Result<(), String> {
    let transition = lock_transition(&ICON_TRANSITION);
    {
        let mut state = lock_icons();
        if state.active {
            match child_alive(&mut state.watchdog) {
                Ok(()) => return Ok(()),
                Err(error) => {
                    drop(state);
                    let cleanup = release_owned().err();
                    if cleanup.is_some() { set_recovery(Some(RecoveryStatus::V2Pending)); }
                    return Err(fail(match cleanup { Some(e) => format!("{error}；{e}"), None => error }));
                }
            }
        }
        if state.hidden.is_some() || state.token.is_some() || state.watchdog.is_some() {
            return Err("上一次桌面图标恢复尚未完成，请先重试关闭接管".into());
        }
    }
    if super::marker_path(app).try_exists().map_err(|e| fail(format!("核验旧版恢复标记失败：{e}")))? {
        set_recovery(Some(RecoveryStatus::LegacyBlocked));
        return Err(fail("旧版桌面图标恢复标记未核验，禁止自动接管".into()));
    }
    let pending = |error| { set_recovery(Some(RecoveryStatus::V2Pending)); fail(error) };
    let store = Store::current().map_err(pending)?;
    let lease = store.try_lease().map_err(pending)?;
    let original = imp::capture_original().map_err(fail)?;
    let record = lease.claim(Owner::current().map_err(fail)?, encode(original)).map_err(pending)?;
    let token = record.token().clone();
    {
        let mut state = lock_icons();
        state.token = Some(token.clone());
        state.hidden = Some(original);
        state.recovery = Some(RecoveryStatus::V2Pending);
    }
    let result = (|| {
        let child = spawn_ready(&token).map_err(HideFailure::before_mutation)?;
        lock_icons().watchdog = Some(child);
        // Durable original bits exist, verified guardian READY, and exact view
        // has not changed during the handshake. Only then may we arm.
        recovery::arm_after_ready(&lease, &record, || {
            child_alive(&mut lock_icons().watchdog)?;
            if imp::capture_original()? != original { return Err("接管准备期间原生图标状态已变化".into()); }
            Ok(())
        }).map_err(HideFailure::before_mutation)?;
        child_alive(&mut lock_icons().watchdog).map_err(HideFailure::before_mutation)?;
        imp::hide_original(original)?;
        Ok::<_, HideFailure>(())
    })();
    if let Err(error) = result {
        // If completing known no-mutation/rollback proof itself fails, preserve
        // the marker and don't blindly restore externally changed bits now.
        let cleanup = settle_known_abort(&lease, &token, &error).and_then(|_| finish_owned(&lease, &token)).err();
        return Err(fail(match cleanup { Some(e) => format!("{}；恢复待核对：{e}", error.message), None => error.message }));
    }
    { let mut state = lock_icons(); state.active = true; state.recovery = None; state.last_error = None; }
    drop(lease); drop(transition);
    super::ensure_explorer_listener(app);
    monitor_guardian(token);
    Ok(())
}

fn monitor_guardian(token: Token) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(1));
        let _transition = lock_transition(&ICON_TRANSITION);
        let result = {
            let mut state = lock_icons();
            if state.token.as_ref() != Some(&token) { return; }
            child_alive(&mut state.watchdog)
        };
        if let Err(error) = result {
            let recovery = release_owned().err();
            if recovery.is_some() { set_recovery(Some(RecoveryStatus::V2Pending)); }
            set_error(Some(match recovery { Some(e) => format!("{error}；恢复待核对：{e}"), None => error }));
            return;
        }
    });
}

/// Called within process-local reattach transition. Never replace saved flags
/// until the exact prior Explorer process is confirmed retired and the worker
/// remains alive; after publishing, preserve new evidence on any failure.
pub(super) fn reapply(view: IconView) -> Result<HiddenIcons, HideFailure> {
    let (token, previous) = {
        let mut state = lock_icons();
        let previous = state.hidden.ok_or_else(|| HideFailure::before_mutation("缺少上次图标恢复证据"))?;
        child_alive(&mut state.watchdog).map_err(|message| HideFailure { message, recovery: Some(previous), before_mutation: false })?;
        (state.token.clone().ok_or_else(|| HideFailure::before_mutation("缺少图标恢复令牌"))?, previous)
    };
    let store = Store::current().map_err(HideFailure::before_mutation)?;
    let lease = store.try_lease().map_err(HideFailure::before_mutation)?;
    let record = lease.read().map_err(HideFailure::before_mutation)?.ok_or_else(|| HideFailure::before_mutation("恢复记录缺失"))?;
    if record.token() != &token || record.phase() != Phase::Armed || record.original() != encode(previous) || !retired(record.original()) {
        return Err(HideFailure::before_mutation("旧图标恢复视图尚未证明退休"));
    }
    let original = imp::capture_original().map_err(HideFailure::before_mutation)?;
    if original.identity.view != view { return Err(HideFailure::before_mutation("新图标视图已变化")); }
    let replaced = lease.replace_armed(&record, record.original().identity, encode(original));
    if let Err(message) = replaced {
        // Publication/readback failure may still have committed new metadata.
        // Only attest no mutation if exact new revision is now readable.
        let error = HideFailure::before_mutation(message);
        let settled = lease.read().and_then(|current| {
            if current.as_ref().is_some_and(|r| r.token() == &token && r.original() == encode(original) && Some(r.revision()) == record.revision().checked_add(1)) {
                settle_known_abort(&lease, &token, &error)?;
            }
            Ok(())
        });
        return Err(HideFailure { message: match settled { Ok(()) => error.message, Err(e) => format!("{}；{e}", error.message) }, recovery: Some(original), before_mutation: true });
    }
    // Even if native mutation is never reached, durable new view is authoritative.
    lock_icons().hidden = Some(original);
    // Drop the memory mutex before invoking any native adapter.
    let ready = { child_alive(&mut lock_icons().watchdog) };
    let result = ready.map_err(HideFailure::before_mutation).and_then(|_| imp::hide_original(original));
    result.map_err(|error| {
        let settle = settle_known_abort(&lease, &token, &error);
        HideFailure { message: match settle { Ok(()) => error.message, Err(e) => format!("{}；恢复待核对：{e}", error.message) }, recovery: Some(original), before_mutation: error.before_mutation }
    })
}

fn process_image(handle: HANDLE) -> Result<PathBuf, String> {
    let mut buffer = vec![0u16; 32768];
    let mut len = buffer.len() as u32;
    if unsafe { QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buffer.as_mut_ptr(), &mut len) } == 0 || len as usize > buffer.len() {
        return Err("无法核验图标看护父程序路径".into());
    }
    use std::os::windows::ffi::OsStringExt;
    PathBuf::from(std::ffi::OsString::from_wide(&buffer[..len as usize])).canonicalize().map_err(|_| "无法核验图标看护父程序路径".into())
}
fn stable_parent(token: &Token) -> Result<Handle, String> {
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE, 0, token.owner.pid) };
    if handle.is_null() { return Err("无法取得图标看护父进程句柄".into()); }
    let handle = Handle(handle);
    if recovery::birth(handle.0)? != token.owner.birth || unsafe { WaitForSingleObject(handle.0, 0) } != WAIT_TIMEOUT {
        return Err("图标看护父进程身份已变化".into());
    }
    check_same_user(handle.0)?;
    use windows_sys::Win32::System::RemoteDesktop::ProcessIdToSessionId;
    let mut owner_session = 0; let mut child_session = 0;
    if unsafe { ProcessIdToSessionId(token.owner.pid, &mut owner_session) } == 0 ||
        unsafe { ProcessIdToSessionId(std::process::id(), &mut child_session) } == 0 || owner_session != child_session {
        return Err("图标看护父进程会话不匹配".into());
    }
    let own_image = std::env::current_exe().and_then(|p| p.canonicalize()).map_err(|_| "无法核验看护程序路径")?;
    if process_image(handle.0)? != own_image { return Err("图标看护父程序不匹配".into()); }
    Ok(handle)
}

pub(super) fn run(args: &[String]) -> Result<(), String> {
    if args.len() != 3 { return Err("图标看护参数无效".into()); }
    let token = Token { owner: Owner { pid: args[0].parse().map_err(|_| "看护PID无效")?,
        birth: args[1].parse().map_err(|_| "看护进程创建时间无效")? }, nonce: args[2].clone() };
    let parent = stable_parent(&token)?;
    let store = Store::current()?;
    store.read_for_ready(&token)?;
    // No lease while the parent waits for this exact READY acknowledgement.
    { let mut stdout = std::io::stdout().lock(); write!(stdout, "READY {}\n", token.nonce).and_then(|_| stdout.flush()).map_err(|_| "图标看护握手发送失败")?; }
    if unsafe { WaitForSingleObject(parent.0, u32::MAX) } != WAIT_OBJECT_0 {
        return Err("无法确认父进程退出，已保留恢复记录".into());
    }
    // A competing startup may recover first. Never overwrite its decisions or
    // blindly restore a different marker. Bounded retry handles short lease contention.
    let mut last_error = "桌面图标恢复租约不可用".to_string();
    for _ in 0..30 {
        match store.try_lease() {
            Ok(lease) => {
                let Some(record) = lease.read()? else { return Ok(()); };
                if record.token() != &token { return Ok(()); }
                match recovery::complete_authorized(&lease, &record, recovery::inspect_owner(token.owner), Actor::Guardian(&token), prove)
                    .and_then(|restored| lease.remove_completed(&restored)) {
                    Ok(()) => return Ok(()), Err(error) => last_error = error,
                }
            }
            Err(error) => last_error = error,
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    Err(last_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn readiness_requires_exact_nonce_and_single_line() {
        let token = Token { owner: Owner { pid: 1, birth: 2 }, nonce: "fixture".into() };
        assert!(ready_matches(b"READY fixture\n", &token));
        assert!(!ready_matches(b"READY stale\n", &token));
        assert!(!ready_matches(b"READY fixture", &token));
        assert!(!ready_matches(b"READY fixture\nmore", &token));
    }
}
