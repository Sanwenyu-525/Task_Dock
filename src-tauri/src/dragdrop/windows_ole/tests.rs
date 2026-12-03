//! Windows OLE 单元测试。

use super::{decode_text_bytes, parse_hdrop_bytes, strip_html_header};
use windows::core::BOOL;
use windows::Win32::Foundation::POINT;
use windows::Win32::UI::Shell::DROPFILES;

/// 构造一份合法的 CF_HDROP 缓冲（`fWide` 决定 UTF-16 还是 ANSI）。
fn hdrop(paths: &[&str], wide: bool) -> Vec<u8> {
    let header = DROPFILES {
        pFiles: std::mem::size_of::<DROPFILES>() as u32,
        pt: POINT { x: 0, y: 0 },
        fNC: BOOL(0),
        fWide: BOOL(if wide { 1 } else { 0 }),
    };
    let mut out = unsafe {
        std::slice::from_raw_parts(
            &header as *const DROPFILES as *const u8,
            std::mem::size_of::<DROPFILES>(),
        )
    }
    .to_vec();
    if wide {
        for path in paths {
            for unit in path.encode_utf16() {
                out.extend_from_slice(&unit.to_le_bytes());
            }
            out.extend_from_slice(&0u16.to_le_bytes());
        }
        out.extend_from_slice(&0u16.to_le_bytes());
    } else {
        for path in paths {
            out.extend_from_slice(path.as_bytes());
            out.push(0);
        }
        out.push(0);
    }
    out
}

#[test]
fn hdrop_wide_解析多条路径含中文() {
    let raw = hdrop(&["C:\\Users\\测试\\图片 1.png", "D:\\a.zip"], true);
    assert_eq!(
        parse_hdrop_bytes(&raw),
        vec![
            "C:\\Users\\测试\\图片 1.png".to_string(),
            "D:\\a.zip".to_string()
        ]
    );
}

#[test]
fn hdrop_ansi_回退解析() {
    let raw = hdrop(&["C:\\legacy\\old.txt"], false);
    assert_eq!(
        parse_hdrop_bytes(&raw),
        vec!["C:\\legacy\\old.txt".to_string()]
    );
}

#[test]
fn hdrop_截断与越界偏移返回空而非崩溃() {
    // 比头部还短
    assert!(parse_hdrop_bytes(&[0u8; 4]).is_empty());
    // 偏移落在头部之内
    let mut raw = hdrop(&["C:\\a.txt"], true);
    raw[0..4].copy_from_slice(&0u32.to_le_bytes());
    assert!(parse_hdrop_bytes(&raw).is_empty());
    // 偏移越过缓冲区
    let mut raw = hdrop(&["C:\\a.txt"], true);
    let beyond = (raw.len() as u32).saturating_add(4096);
    raw[0..4].copy_from_slice(&beyond.to_le_bytes());
    assert!(parse_hdrop_bytes(&raw).is_empty());
}

#[test]
fn hdrop_条数上限为500() {
    let names: Vec<String> = (0..600).map(|i| format!("C:\\f{i}.bin")).collect();
    let refs: Vec<&str> = names.iter().map(|s| s.as_str()).collect();
    let raw = hdrop(&refs, true);
    let paths = parse_hdrop_bytes(&raw);
    assert_eq!(paths.len(), 500);
    assert_eq!(paths[0], "C:\\f0.bin");
}

#[test]
fn hdrop_空路径列表() {
    let raw = hdrop(&[], true);
    assert!(parse_hdrop_bytes(&raw).is_empty());
}

#[test]
fn html_format_按偏移取出正文() {
    let body = "<p>hello</p>";
    // 两段式：先用 0 量出头部长度（数字宽度固定为 10，替换后长度不变），
    // 再用真实偏移重建，避免手算出错。
    let probe = format!(
        "Version:1.0\r\nStartHTML:{:010}\r\nEndHTML:{:010}\r\n",
        0usize, 0usize
    );
    let start = probe.len();
    let header = format!(
        "Version:1.0\r\nStartHTML:{start:010}\r\nEndHTML:{:010}\r\n",
        start + body.len()
    );
    assert_eq!(header.len(), start, "头部长度必须与偏移一致");
    let raw = format!("{header}{body}");
    assert_eq!(strip_html_header(&raw), body);
}

#[test]
fn html_format_无头部或非法偏移时原样返回() {
    assert_eq!(strip_html_header("<p>only body</p>"), "<p>only body</p>");
    // StartHTML 指向多字节字符中间（"中文正文" 从第 35 字节开始，36 落在「中」内部）：
    // 直接切片会 panic，必须退回原文。
    let raw = "Version:1.0\r\nStartHTML:0000000036\r\n中文正文";
    assert_eq!(strip_html_header(raw), raw);
    // 偏移越界
    let raw = "Version:1.0\r\nStartHTML:99999\r\nx";
    assert_eq!(strip_html_header(raw), raw);
}

#[test]
fn 文本解码_utf16带bom() {
    let mut raw = vec![0xFF, 0xFE];
    for unit in "链接".encode_utf16() {
        raw.extend_from_slice(&unit.to_le_bytes());
    }
    assert_eq!(decode_text_bytes(&raw).as_deref(), Some("链接"));
}

#[test]
fn 文本解码_无bom多零字节按utf16() {
    let mut raw = Vec::new();
    for unit in "hi".encode_utf16() {
        raw.extend_from_slice(&unit.to_le_bytes());
    }
    assert_eq!(decode_text_bytes(&raw).as_deref(), Some("hi"));
}

#[test]
fn 文本解码_utf8与结尾零截断() {
    assert_eq!(
        decode_text_bytes("文本".as_bytes()).as_deref(),
        Some("文本")
    );
    assert_eq!(decode_text_bytes(b"abc\0\0").as_deref(), Some("abc"));
}

#[test]
fn 文本解码_非法utf8不丢弃内容() {
    // 0xFF 不是合法 UTF-8 起始字节：按 lossy 保留，而不是返回 None
    assert!(decode_text_bytes(&[b'a', 0xFF, b'b']).is_some());
}

// ── 受控 OLE 数据对象（真实 COM 调用）────────────────────
//
// 这些用例使用 `ole_test_source` 里真正的 `IDataObject` / `IStream` 实现，
// 走完 `EnumFormatEtc → GetData → ReleaseStgMedium` 的真实 COM 路径；
// 仍**不能**替代真机：不覆盖 `RegisterDragDrop` 接管与真实鼠标时序。

#[test]
fn 已放弃会话的后台暂存不再写盘() {
    use crate::dragdrop::{DragDropState, DragPayloadView, DragProbe, StagedKind};

    let root = std::env::temp_dir().join(format!("taskdock-cancel-{}", uuid::Uuid::new_v4()));
    let ds = DragDropState::new(root.join("incoming"));
    let view = DragPayloadView::Text {
        text_preview: String::new(),
        chars: 0,
    };
    let probe = DragProbe::from_view(&view, Vec::new());
    let op = ds.begin(probe, None, view);
    // 模拟：用户在后台读取/写盘前关闭了面板（前端 discard）。
    assert!(ds.discard(&op.id));

    let mut items = Vec::new();
    let mut failures = Vec::new();
    let total = super::stage_pending(
        &op,
        &mut items,
        vec![super::Pending::Bytes {
            name: "a.txt".into(),
            bytes: b"hello".to_vec(),
            kind: StagedKind::VirtualFile,
            mime: None,
            width: None,
            height: None,
        }],
        &mut failures,
    );
    assert_eq!(total, 0, "已放弃会话不得再写入任何字节");
    assert!(items.is_empty());
    assert!(failures.is_empty());
    assert!(!op.dir.exists(), "取消后不得把暂存目录重新建出来");
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn 内存数据总量预算按字节累计() {
    use crate::dragdrop::MAX_MEMORY_TOTAL_BYTES;
    assert!(!super::exceeds_memory_budget(0, MAX_MEMORY_TOTAL_BYTES));
    assert!(super::exceeds_memory_budget(MAX_MEMORY_TOTAL_BYTES, 1));
    assert!(
        super::exceeds_memory_budget(u64::MAX, 1),
        "饱和运算不得回绕成「预算充足」"
    );
}

#[test]
fn 卸载在未安装时是安全的幂等操作() {
    // 不触碰真实窗口：句柄表为空时只重置计数，重复调用不 panic。
    super::uninstall();
    super::uninstall();
    assert_eq!(super::installed_windows(), 0);
    assert_eq!(super::failed_windows(), 0);
}

mod controlled_ole;
mod install_accounting;
