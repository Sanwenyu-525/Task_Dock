//! 桌面层重命名临时窗口（`desktop-layer-prompt`）：桌面层窗口本身不放文本输入，
//! 重命名时按需创建一个普通可聚焦小窗，提交后由后端校验并调用既有重命名逻辑。
//!
//! 生命周期：桌面层打开 → 创建/显示；提交成功 → 销毁并广播结果事件；
//! Esc / 失焦 / 桌面层关闭 → 清理状态并销毁。失败时保留窗口与请求，供用户修正重试。

use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::windows::{self};
use crate::error::{AppError, AppResult};

/// 重命名成功事件（payload：`{ request_id, path, target }`），桌面层据此刷新桌面文件。
pub const EVENT_PROMPT_RESULT: &str = "desktop-layer://prompt-result";
/// 窗口刚显示时可能出现的瞬态失焦宽限；超过后失焦才视为用户取消。
const FOCUS_GRACE: Duration = Duration::from_millis(450);

#[derive(Debug, Clone)]
struct PromptState {
    request_id: String,
    path: PathBuf,
    name: String,
    is_dir: bool,
    opened_at: Instant,
}

/// 重命名窗口初始数据（不返回完整路径）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PromptInitial {
    pub request_id: String,
    pub name: String,
    pub is_dir: bool,
}

/// 重命名成功事件载荷。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PromptResult {
    pub request_id: String,
    pub path: String,
    pub target: String,
}

static PROMPT: Mutex<Option<PromptState>> = Mutex::new(None);

fn lock_prompt() -> MutexGuard<'static, Option<PromptState>> {
    PROMPT
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 提交重命名前的最终校验与执行（可单测）：绝对路径 + 保护目录 + 既有 rename 逻辑。
pub fn apply_rename(raw_path: &Path, new_name: &str, protected: &[PathBuf]) -> AppResult<PathBuf> {
    let display = raw_path.to_string_lossy();
    let path = crate::file_workspace::validate_abs_path(&display)?;
    crate::file_workspace::ensure_not_protected(&path, protected)?;
    crate::file_workspace::rename(&path, new_name)
}

/// 当前重命名窗口的初始数据；窗口页面挂载后读取。
pub fn initial() -> Option<PromptInitial> {
    lock_prompt().as_ref().map(|state| PromptInitial {
        request_id: state.request_id.clone(),
        name: state.name.clone(),
        is_dir: state.is_dir,
    })
}

/// 打开重命名窗口：校验目标路径并创建全新临时窗口。
pub fn open(app: &AppHandle, raw_path: String) -> AppResult<PromptInitial> {
    let path = crate::file_workspace::validate_abs_path(&raw_path)?;
    let protected = crate::commands::file_workspace::protected_dirs(app);
    crate::file_workspace::ensure_not_protected(&path, &protected)?;
    let meta = std::fs::symlink_metadata(&path)
        .map_err(|error| AppError::NotFound(format!("路径不存在或已被移动：{error}")))?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_owned)
        .ok_or_else(|| AppError::Validation("无法读取当前项目名称".into()))?;
    let request_id = uuid::Uuid::new_v4().to_string();
    let initial = PromptInitial {
        request_id: request_id.clone(),
        name: name.clone(),
        is_dir: meta.is_dir(),
    };
    *lock_prompt() = Some(PromptState {
        request_id,
        path,
        name,
        is_dir: initial.is_dir,
        opened_at: Instant::now(),
    });
    if let Err(error) = windows::create_prompt_window(app) {
        *lock_prompt() = None;
        return Err(AppError::Unavailable(error));
    }
    if let Err(error) = windows::show_prompt_window(app) {
        *lock_prompt() = None;
        windows::destroy_prompt_window(app);
        return Err(AppError::Unavailable(error));
    }
    Ok(initial)
}

/// 提交重命名；失败时保留窗口与状态并把错误返回给输入窗口。
pub async fn submit(app: AppHandle, request_id: String, new_name: String) -> AppResult<String> {
    let path = {
        let guard = lock_prompt();
        match guard.as_ref() {
            Some(state) if state.request_id == request_id => state.path.clone(),
            _ => return Err(AppError::Validation("重命名请求已失效".into())),
        }
    };
    let protected = crate::commands::file_workspace::protected_dirs(&app);
    let raw_path = path.clone();
    let target = tauri::async_runtime::spawn_blocking(move || {
        apply_rename(&raw_path, &new_name, &protected)
    })
    .await
    .map_err(|_| AppError::Agent("重命名任务失败".into()))??;
    {
        let mut guard = lock_prompt();
        if guard
            .as_ref()
            .is_some_and(|state| state.request_id == request_id)
        {
            *guard = None;
        }
    }
    windows::destroy_prompt_window(&app);
    let target_string = target.to_string_lossy().into_owned();
    let path_string = path.to_string_lossy().into_owned();
    let _ = app.emit(
        EVENT_PROMPT_RESULT,
        PromptResult {
            request_id,
            path: path_string,
            target: target_string.clone(),
        },
    );
    Ok(target_string)
}

/// 取消重命名（Esc / 取消按钮）；请求不匹配时忽略，避免旧窗口误关新请求。
pub fn cancel(app: &AppHandle, request_id: &str) {
    let matched = {
        let mut guard = lock_prompt();
        if guard
            .as_ref()
            .is_some_and(|state| state.request_id == request_id)
        {
            *guard = None;
            true
        } else {
            false
        }
    };
    if matched {
        windows::destroy_prompt_window(app);
    }
}

/// 桌面层关闭 / 退出时强制清理重命名窗口与状态。
pub fn force_close(app: &AppHandle) {
    *lock_prompt() = None;
    windows::destroy_prompt_window(app);
}

/// 重命名窗口失焦（宽限期外）→ 取消并销毁。
pub fn on_prompt_blur(app: &AppHandle) {
    let (request_id, elapsed) = {
        let guard = lock_prompt();
        match guard.as_ref() {
            Some(state) => (state.request_id.clone(), state.opened_at.elapsed()),
            None => return,
        }
    };
    if elapsed < Duration::from_millis(250) {
        return;
    }
    let app_for_thread = app.clone();
    let request_id_for_thread = request_id.clone();
    let spawned = std::thread::Builder::new()
        .name("taskdock-layer-prompt-blur".into())
        .spawn(move || {
            std::thread::sleep(Duration::from_millis(180));
            let still_open = {
                let guard = lock_prompt();
                guard.as_ref().is_some_and(|state| {
                    state.request_id == request_id_for_thread
                        && state.opened_at.elapsed() >= FOCUS_GRACE
                })
            };
            if !still_open {
                return;
            }
            let app_main = app_for_thread.clone();
            let _ = app_for_thread.run_on_main_thread(move || {
                cancel(&app_main, &request_id_for_thread);
            });
        });
    if spawned.is_err() {
        cancel(app, &request_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "taskdock-layer-prompt-{}",
                uuid::Uuid::new_v4()
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn apply_rename_validates_protected_and_renames_existing_target() {
        let dir = TempDir::new();
        let file = dir.0.join("old.txt");
        std::fs::write(&file, "data").unwrap();
        let target = apply_rename(&file, "new.txt", &[]).expect("合法重命名应成功");
        assert_eq!(target.file_name().unwrap(), "new.txt");
        assert!(dir.0.join("new.txt").exists());
        assert!(!file.exists());

        let protected = vec![dir.0.clone()];
        let other = dir.0.join("blocked.txt");
        std::fs::write(&other, "x").unwrap();
        assert!(matches!(
            apply_rename(&other, "blocked2.txt", &protected),
            Err(AppError::Validation(_))
        ));
        assert!(apply_rename(&other, "", &[]).is_err());
        assert!(apply_rename(&other, "..\\escape.txt", &[]).is_err());
    }
}