//! 桌面层剪贴板图片命令：探测剪贴板图片与保存为桌面 PNG。
//! 仅桌面层窗口可调；业务逻辑与测试在 `desktop_layer::paste_image`。

use crate::desktop_layer::desktop_files;
use crate::desktop_layer::paste_image::{
    self, ClipboardImageInfo, ClipboardImagePaste,
};
use crate::error::{AppError, AppResult};

use super::{assert_allowed, LAYER_WINDOWS};

/// 只读探测剪贴板是否有图片；文件剪贴板、空或占用返回 null。
#[tauri::command]
pub async fn desktop_layer_clipboard_image_info(
    window: tauri::Window,
) -> AppResult<Option<ClipboardImageInfo>> {
    assert_allowed(&window, LAYER_WINDOWS, "读取剪贴板图片")?;
    tauri::async_runtime::spawn_blocking(|| paste_image::read_clipboard_image().info())
        .await
        .map_err(|_| AppError::Agent("读取剪贴板图片失败".into()))
}

/// 粘贴剪贴板图片：优先用户桌面（缺失时退回公共桌面），只新建不覆盖。
#[tauri::command]
pub async fn desktop_layer_clipboard_paste_image(
    window: tauri::Window,
) -> AppResult<ClipboardImagePaste> {
    assert_allowed(&window, LAYER_WINDOWS, "粘贴剪贴板图片")?;
    let (user_desktop, public_desktop) = desktop_files::resolve_desktop_roots().await;
    let Some(desktop) = user_desktop.or(public_desktop) else {
        return Err(AppError::NotFound("未找到可用的桌面目录".into()));
    };
    tauri::async_runtime::spawn_blocking(move || paste_image::paste_image_to_desktop(&desktop))
        .await
        .map_err(|_| AppError::Agent("粘贴剪贴板图片失败".into()))?
}