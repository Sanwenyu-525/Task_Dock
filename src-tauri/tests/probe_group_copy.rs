//! 分组复制诊断探针（第二轮）：只跑临时库 + 注入写入，验证新链路
//! `manual_copy::copy_rich_with → resolve → build_document → cf_html → 格式写入（注入）→ CopyReport`。
//!
//! 本探针**不读写系统剪贴板**，不依赖用户目录/开发库/真实分组 ID，也不提供真实写入分支：
//! 真实目标应用粘贴属于真机验收，须单独获得用户授权后按验收清单执行。
//! 写入路径的变体（主格式失败 / HTML 降级 / 剪贴板被外部修改）由注入写入在
//! `manual_copy` 单元测试中覆盖，不靠覆盖用户剪贴板来证明。

use std::cell::RefCell;
use std::fs;
use std::path::PathBuf;

use task_dock_lib::clipboard::platform::{ClipboardPayload, WriteOutcome};
use task_dock_lib::clipboard::{
    manual_copy, resolve, store, CapturedContent, CapturedImage, ClipboardItem, KIND_HTML,
    KIND_IMAGE, KIND_TEXT, KIND_URL,
};
use task_dock_lib::db::{Db, Settings};

struct TempRoot(PathBuf);

impl TempRoot {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("td-probe-group-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn text_content(kind: &str, text: &str, html: &str) -> CapturedContent {
    CapturedContent {
        kind: kind.into(),
        text: text.into(),
        html: html.into(),
        preview: text.chars().take(20).collect(),
        file_paths: vec![],
        image: None,
        source_app: "probe.exe".into(),
        source_title: "探针合成内容".into(),
        source_kind: "owner".into(),
        byte_size: text.len() as i64,
    }
}

fn image_content(width: u32, height: u32) -> CapturedContent {
    let rgba = vec![0x5Au8; (width * height * 4) as usize];
    let png = task_dock_lib::clipboard::image::encode_png(&rgba, width, height).unwrap();
    CapturedContent {
        kind: KIND_IMAGE.into(),
        text: String::new(),
        html: String::new(),
        preview: format!("图片 {width}×{height}"),
        file_paths: vec![],
        image: Some(CapturedImage {
            png,
            width,
            height,
            rgba,
        }),
        source_app: "probe.exe".into(),
        source_title: "探针合成内容".into(),
        source_kind: "owner".into(),
        byte_size: 0,
    }
}

fn capture(db: &Db, root: &TempRoot, content: CapturedContent) -> ClipboardItem {
    store::record_capture(db, &root.0, &content, &Settings::default())
        .unwrap()
        .item
}

#[test]
fn probe_group_copy_new_pipeline_without_system_clipboard() {
    let root = TempRoot::new();
    let db = Db::open(&root.0.join("probe.db")).unwrap();
    // 合成固定分组：文字 A → 图片 A → 文字 B → 图片 B → URL → 文字 C。
    let items = vec![
        capture(&db, &root, text_content(KIND_TEXT, "第一段文字", "")),
        capture(&db, &root, image_content(160, 120)),
        capture(
            &db,
            &root,
            text_content(
                KIND_TEXT,
                "第二段文字",
                "<p>第二段<strong>富文本</strong></p>",
            ),
        ),
        capture(&db, &root, image_content(174, 102)),
        capture(
            &db,
            &root,
            text_content(KIND_URL, "https://example.com/probe", ""),
        ),
        capture(
            &db,
            &root,
            text_content(KIND_HTML, "第三段文字", "<p>第三段<em>文字</em></p>"),
        ),
    ];

    // 注入写入：不碰系统剪贴板；记录实际交给平台层的载荷。
    let captured: RefCell<Option<ClipboardPayload>> = RefCell::new(None);
    let write = |payload: &ClipboardPayload| {
        *captured.borrow_mut() = Some(payload.clone());
        Ok(WriteOutcome::Written {
            seq: 1,
            effective: payload.clone(),
            degraded: Vec::new(),
        })
    };

    let report = manual_copy::copy_rich_with(
        &db,
        &root.0,
        "probe-group",
        &items,
        resolve::ResolvePolicy::MANUAL_COPY,
        resolve::EMBED_MAX_CF_HTML_BYTES,
        &write,
    )
    .expect("新链路必须成功");

    let payload = captured.borrow();
    let payload = payload.as_ref().expect("必须调用一次注入写入");
    let html = match payload {
        ClipboardPayload::Text { html, text } => {
            assert!(!text.trim().is_empty(), "纯文本主格式不能为空");
            html.as_deref().unwrap_or_default()
        }
        other => panic!("整组复制应写 Text 载荷，实际 {other:?}"),
    };

    println!(
        "report outcome={} items={} images {}/{} failed={} degraded={:?} warnings={:?}",
        report.outcome,
        report.item_count,
        report.image_copied,
        report.image_total,
        report.image_failed,
        report.degraded_formats,
        report.warnings
    );
    println!(
        "html bytes={} data_uris={}",
        html.len(),
        html.matches("data:image/png;base64,").count()
    );

    assert_eq!(report.outcome, "complete");
    assert_eq!(report.item_count, 6);
    assert_eq!(report.image_total, 2);
    assert_eq!(report.image_copied, 2);
    assert_eq!(report.image_failed, 0);
    assert!(report.degraded_formats.is_empty());
    assert!(
        report.warnings.is_empty(),
        "合成成功组不应有 warning：{:?}",
        report.warnings
    );
    assert_eq!(html.matches("data:image/png;base64,").count(), 2);
    // 顺序：文字 A → 图片 A → 文字 B → 图片 B → URL → 文字 C。
    let first = html.find("第一段文字").expect("第一段文字必须存在");
    let second = html.find("第二段文字").expect("第二段文字必须存在");
    // 第三段是 HTML 条目，原文在 HTML 里被 <em> 拆开，按稳定前缀校验位置。
    let third = html.find("第三段").expect("第三段必须存在");
    let url = html
        .find("https://example.com/probe")
        .expect("URL 必须存在");
    assert!(first < second && second < third, "文字顺序必须保持");
    assert!(second < url && url < third, "URL 必须保持原位");
    assert!(
        html.find("data:image/png;base64,").unwrap() < second,
        "第一张图片必须位于第一段与第二段之间"
    );

    // 默认分支绝不触碰系统剪贴板：没有真实写入/恢复调用。
    println!("system clipboard: untouched (injected writer only)");
}
