//! 桌面便签命令：读取 / 保存舱内速记面板。
//! 仅桌面舱窗口可调；业务逻辑与测试在 `desktop_layer::note`。

use std::sync::Arc;

use tauri::State;

use crate::db::Db;
use crate::desktop_layer::note::{self, DesktopNote};
use crate::error::AppResult;

use super::{assert_allowed, CABIN_WINDOWS};

/// 读取当前便签；无记录或损坏值返回空便签。
#[tauri::command]
pub fn desktop_layer_note_get(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
) -> AppResult<DesktopNote> {
    assert_allowed(&window, CABIN_WINDOWS, "读取桌面便签")?;
    note::read_note(db.inner())
}

/// 保存便签正文；超长整体拒绝，不做截断。返回保存后的快照。
#[tauri::command]
pub fn desktop_layer_note_set(
    window: tauri::Window,
    db: State<'_, Arc<Db>>,
    text: String,
) -> AppResult<DesktopNote> {
    assert_allowed(&window, CABIN_WINDOWS, "保存桌面便签")?;
    note::save_note(db.inner(), &text)
}
