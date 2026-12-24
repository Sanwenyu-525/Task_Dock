//! 独立搜索面板的桌面文件读取命令（复用桌面层只读枚举，仅共享菜单窗口可读）。

use std::sync::Arc;

use tauri::State;

use crate::db::Db;
use crate::error::AppResult;

use super::{assert_allowed, SEARCH_HISTORY_WINDOWS};

/// 独立搜索面板读取桌面文件视图：复用桌面层只读枚举（不移动/不写磁盘文件），仅共享菜单窗口可读。
#[tauri::command]
pub async fn desktop_shell_desktop_files(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<crate::desktop_layer::desktop_files::DesktopFiles> {
    assert_allowed(&window, SEARCH_HISTORY_WINDOWS)?;
    Ok(crate::desktop_layer::desktop_files::collect_desktop_files(db.inner()).await)
}