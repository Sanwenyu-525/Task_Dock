//! 剪贴板平台测试：队列、指标、匹配与平台实现契约。

use super::*;

pub(crate) fn queue_content(png: usize, rgba: usize) -> CapturedContent {
    CapturedContent {
        kind: "image".into(),
        text: String::new(),
        html: String::new(),
        preview: String::new(),
        file_paths: vec![],
        image: Some(CapturedImage {
            png: vec![0u8; png],
            width: 1,
            height: 1,
            rgba: vec![0u8; rgba],
        }),
        source_app: "snippingtool.exe".into(),
        source_title: String::new(),
        source_kind: "owner".into(),
        byte_size: 0,
    }
}

mod part_01;
mod part_02;
mod part_03;
