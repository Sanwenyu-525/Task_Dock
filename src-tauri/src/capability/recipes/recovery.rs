//! 按持久化 opaque ID 中的进程身份恢复孤立运行，不影响另一合法 worker。
use super::*;

#[cfg(windows)]
fn process_birth(pid: u32) -> AppResult<Option<u64>> {
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, FILETIME,
    };
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return if GetLastError() == ERROR_INVALID_PARAMETER {
                Ok(None)
            } else {
                Err(AppError::Validation("无法确认配方工作进程身份".into()))
            };
        }
        let mut birth: FILETIME = std::mem::zeroed();
        let mut exit: FILETIME = std::mem::zeroed();
        let mut kernel: FILETIME = std::mem::zeroed();
        let mut user: FILETIME = std::mem::zeroed();
        let ok = GetProcessTimes(handle, &mut birth, &mut exit, &mut kernel, &mut user);
        CloseHandle(handle);
        if ok == 0 {
            return Err(AppError::Validation("无法读取配方工作进程身份".into()));
        }
        if exit.dwHighDateTime != 0 || exit.dwLowDateTime != 0 {
            return Ok(None);
        }
        Ok(Some(
            ((birth.dwHighDateTime as u64) << 32) | birth.dwLowDateTime as u64,
        ))
    }
}

#[cfg(not(windows))]
fn process_birth(pid: u32) -> AppResult<Option<u64>> {
    // 非 Windows 平台暂不据 PID 判死；保守保留未知 owner。
    if pid == std::process::id() {
        Ok(Some(1))
    } else {
        Err(AppError::Validation(
            "当前平台无法确认配方工作进程身份".into(),
        ))
    }
}

pub(super) fn new_run_id() -> AppResult<String> {
    let pid = std::process::id();
    let birth =
        process_birth(pid)?.ok_or_else(|| AppError::Validation("配方工作进程不存在".into()))?;
    Ok(format!("recipe-{pid}-{birth}-{}", uuid::Uuid::new_v4()))
}

fn owner_alive(run_id: &str) -> bool {
    let mut parts = run_id.splitn(4, '-');
    if parts.next() != Some("recipe") {
        return false;
    }
    let (Some(pid), Some(birth)) = (
        parts.next().and_then(|v| v.parse::<u32>().ok()),
        parts.next().and_then(|v| v.parse::<u64>().ok()),
    ) else {
        return true;
    };
    match process_birth(pid) {
        Ok(Some(actual)) => birth == actual,
        Ok(None) => false,
        Err(_) => true,
    }
}

/// 启动时收敛孤立运行及已取消运行的在途步骤；旧 UUID 缺 owner 时保守标结果未知。
pub fn recover_interrupted_runs_impl(db: &Db) -> AppResult<usize> {
    let ids = db.with_read(|conn| {
        let mut stmt = conn.prepare("SELECT id,status,steps_json FROM capability_recipe_runs WHERE status IN ('running','cancelled')")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    })?;
    let mut recovered = 0;
    for (id, status, raw_logs) in ids {
        if status == "cancelled" {
            let has_pending = serde_json::from_str::<Vec<RecipeRunStepLog>>(&raw_logs)
                .map(|logs| logs.iter().any(|log| log.status == "running"))
                .unwrap_or(true);
            if !has_pending {
                continue;
            }
        }
        if owner_alive(&id) {
            continue;
        }
        // 进程消失时尚未来得及记录的外部副作用也可能存在；总运行保守记结果未知。
        super::runner::finish_interrupted(
            db,
            &id,
            "工作进程已退出；运行中断，已发出步骤可能有副作用，不自动重试",
            true,
        )?;
        recovered += 1;
    }
    Ok(recovered)
}
