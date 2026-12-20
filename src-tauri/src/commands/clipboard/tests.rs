//! commands/clipboard 单元测试（自 clipboard.rs 1849–2354 行拆出）：公共 helper + 测试分片。

use std::sync::Barrier;

use super::*;

/// 独立临时目录：只清理本测试创建的这一份。
struct TempDir {
    path: std::path::PathBuf,
}


impl TempDir {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "task-dock-cmd-{}-{}-{}",
            tag,
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&path).expect("创建测试临时目录");
        Self { path }
    }
}


impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}


fn save_slots_are_bounded_and_released_impl() {
    let first = SAVE_QUOTA.acquire().expect("第 1 个配额应可用");
    let second = SAVE_QUOTA.acquire().expect("第 2 个配额应可用");
    assert!(
        matches!(SAVE_QUOTA.acquire(), Err(AppError::Overloaded(_))),
        "超过上限必须返回可重试的 Overloaded，而不是排队或无界写入"
    );
    drop(first);
    let third = SAVE_QUOTA.acquire().expect("配额归还应允许再次获取");
    drop(second);
    drop(third);
    assert!(SAVE_QUOTA.acquire().is_ok(), "全部归还后必须恢复可获取");
}


fn test_item(kind: &str, file_paths: Vec<String>) -> ClipboardItem {
    ClipboardItem {
        id: format!("item-{}", kind),
        kind: kind.into(),
        text: String::new(),
        html: String::new(),
        preview: String::new(),
        title: String::new(),
        title_source: "none".into(),
        byte_size: 0,
        source_app: String::new(),
        source_title: String::new(),
        source_kind: String::new(),
        image_width: None,
        image_height: None,
        file_paths,
        favorite: false,
        pinned: false,
        copy_count: 0,
        created_at: String::new(),
        last_seen_at: String::new(),
        has_image: false,
        has_thumb: false,
    }
}


/// 图片解析闭包：按 item.id 命中白名单返回临时文件路径，其余视为缺失。
fn image_resolver<'a>(
    dir: &'a std::path::Path,
    present: &'a [&'a str],
) -> impl Fn(&ClipboardItem) -> Option<std::path::PathBuf> + 'a {
    move |item| {
        present
            .iter()
            .find(|id| **id == item.id)
            .map(|_| dir.join(format!("{}.png", item.id)))
    }
}


mod part_1;
mod part_2;
