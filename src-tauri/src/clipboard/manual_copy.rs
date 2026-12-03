//! 复制整组（手动粘贴）输出适配器：把统一解析结果组装成 HTML + 纯文本，并一次写入剪贴板。
//!
//! 只负责「怎么表达给系统剪贴板」：不读分组、不激活窗口、不发 Ctrl+V。
//! 图片成功数只统计真实写入 HTML 的 data URI；纯文本里的 `[图片：...]` 占位符不计成功。

use std::path::Path;
use std::sync::atomic::AtomicU32;

use base64::Engine as _;

use crate::db::Db;
use crate::error::{AppError, AppResult};

use super::engine;
use super::platform::{self, ClipboardPayload, WriteOutcome};
use super::resolve::{
    self, ResolvePolicy, ResolvedContent, ResolvedGroup, EMBED_MAX_CF_HTML_BYTES,
};
use super::{ClipboardItem, CopyReport, GroupKindCounts, KIND_IMAGE};

/// 组装后的富文本文档与统计。
pub struct RichDocument {
    pub html: String,
    pub plain: String,
    pub warnings: Vec<String>,
    pub notices: Vec<String>,
    pub image_total: i64,
    pub image_copied: i64,
    pub image_failed: i64,
    pub kind_counts: GroupKindCounts,
    pub partial: bool,
    pub success_items: usize,
}

/// 复制整组入口：解析 → 组装 → 一次写入 → 依据实际写入格式生成报告。
pub fn copy_rich(
    db: &Db,
    root: &Path,
    group_id: &str,
    items: &[ClipboardItem],
    self_write: &AtomicU32,
) -> AppResult<CopyReport> {
    copy_rich_with(
        db,
        root,
        group_id,
        items,
        ResolvePolicy::MANUAL_COPY,
        EMBED_MAX_CF_HTML_BYTES,
        &|payload| platform::write_payload_notifying_detailed(payload, self_write),
    )
}

/// 可注入写入的复制整组：测试用假写入验证「解析 → 文档 → 格式写入 → 报告」全链路，
/// 不触碰真实系统剪贴板。生产入口 [`copy_rich`] 只是固定 policy/上限与平台写入闭包。
///
/// `max_cf_html_bytes` 是最终 `CF_HTML` 硬上限：带图文档超限时先重建无图版本，
/// 区分「部分内容（图片）无法内嵌」与「整个载荷无法写入」；无图版本仍超限才返回 `Err`。
pub fn copy_rich_with(
    db: &Db,
    root: &Path,
    group_id: &str,
    items: &[ClipboardItem],
    policy: ResolvePolicy,
    max_cf_html_bytes: usize,
    write: &dyn Fn(&ClipboardPayload) -> AppResult<WriteOutcome>,
) -> AppResult<CopyReport> {
    let resolved = resolve::resolve_group(db, root, group_id, items, policy);
    let mut doc = build_document(&resolved, true);
    if doc.success_items == 0 {
        let reasons = if doc.warnings.is_empty() {
            String::new()
        } else {
            format!("：{}", doc.warnings.join("；"))
        };
        return Err(AppError::Validation(format!(
            "分组内没有可复制的内容（图片/文件读取失败或内容为空）{reasons}"
        )));
    }
    // CF_HTML 头与包装也算最终剪贴板载荷；不能只按正文片段估算。
    let cf_html_bytes = engine::cf_html(&doc.html).len();
    if cf_html_bytes > max_cf_html_bytes {
        // 组合超限：先释放带图文档，再重建无图版本，避免两份大 HTML 同时驻留。
        drop(doc);
        doc = build_document(&resolved, false);
        let fallback_bytes = engine::cf_html(&doc.html).len();
        // 纯图片组降级后 success_items 为 0（占位符不算成功），但文档仍有可写内容；
        // 只有无图版本仍超限才代表整个载荷无法写入。
        if fallback_bytes > max_cf_html_bytes {
            return Err(AppError::Validation(format!(
                "富文本 {}（含 CF_HTML 头），超过系统剪贴板上限 {}，未写入",
                format_bytes(fallback_bytes.max(cf_html_bytes)),
                format_bytes(max_cf_html_bytes)
            )));
        }
        doc.warnings.push(format!(
            "富文本含图片时 {}，超过系统剪贴板上限 {}；已省略全部图片，仅复制文字与链接",
            format_bytes(cf_html_bytes),
            format_bytes(max_cf_html_bytes)
        ));
        doc.partial = true;
    }

    let payload = ClipboardPayload::Text {
        text: doc.plain.clone(),
        html: Some(doc.html.clone()),
    };
    let bytes = (payload_text_len(&payload)) as i64;
    let outcome = write(&payload)?;
    finish_report(doc, outcome, items.len() as i64, bytes)
}

/// 写入后的报告决策（纯函数，单测可注入 degraded/effective，不必触真实剪贴板）：
/// 图片成功只按真实写入 effective HTML 计数，纯文本占位符不计成功。
fn finish_report(
    doc: RichDocument,
    outcome: WriteOutcome,
    item_count: i64,
    bytes: i64,
) -> AppResult<CopyReport> {
    let (sequence, effective, mut degraded) = match outcome {
        WriteOutcome::Written {
            seq,
            effective,
            degraded,
        } => (seq, effective, degraded),
        WriteOutcome::SequenceChanged => {
            return Err(AppError::Validation("剪贴板状态已变化，写入已取消".into()));
        }
        WriteOutcome::Unverifiable => {
            return Err(AppError::Validation(
                "无法验证剪贴板当前内容，写入已取消".into(),
            ));
        }
    };

    let html_written = matches!(&effective, ClipboardPayload::Text { html: Some(_), .. });
    let mut warnings = doc.warnings;
    let mut notices = doc.notices;
    if !html_written {
        if !degraded.iter().any(|d| d == "HTML") {
            degraded.push("HTML".into());
        }
        warnings.push(
            "富文本格式未写入系统剪贴板，图片未随复制成功；目标应用只能拿到纯文本占位符".into(),
        );
    }
    let image_copied = if html_written { doc.image_copied } else { 0 };
    let image_failed = if html_written {
        doc.image_failed
    } else {
        doc.image_total
    };
    let mut partial = doc.partial || image_failed > 0 || !html_written;
    if !degraded.is_empty() {
        partial = true;
        for fmt in &degraded {
            warnings.push(format!("{fmt} 格式未能写入系统剪贴板"));
        }
    }
    if image_copied > 0 {
        notices.push(
            "已写入富文本；目标应用若不支持 HTML 将退回纯文本，图片是否显示由目标应用决定".into(),
        );
    }
    if notices.is_empty() {
        notices.push("可切换到目标应用按 Ctrl+V".into());
    }

    Ok(CopyReport {
        mode: "html".into(),
        bytes,
        warnings,
        notices,
        sequence,
        item_count,
        // 批量复制不累加单条使用次数，不存在统计失败。
        stats_recorded: true,
        outcome: if partial { "partial" } else { "complete" }.into(),
        kind_counts: doc.kind_counts,
        image_total: doc.image_total,
        image_copied,
        image_failed,
        degraded_formats: degraded,
        order_preserved: true,
    })
}

/// `embed_images=false` 用于 CF_HTML 组合超限后的降级重建：图片全部按失败占位，
/// 不生成 data URI，也不把图片计入成功。
fn build_document(group: &ResolvedGroup, embed_images: bool) -> RichDocument {
    let mut html_parts = Vec::new();
    let mut plain_parts = Vec::new();
    let mut warnings = Vec::new();
    let mut notices = Vec::new();
    let mut kind_counts = GroupKindCounts::default();
    let mut image_total = 0i64;
    let mut image_copied = 0i64;
    let mut image_failed = 0i64;
    let mut partial = false;
    let mut success_items = 0usize;

    for item in &group.items {
        kind_counts.add(&item.kind);
        if item.kind == KIND_IMAGE {
            image_total += 1;
        }
        match item.content.as_ref() {
            Some(ResolvedContent::Text { text }) => {
                html_parts.push(format!("<p>{}</p>", engine::text_to_html(text)));
                plain_parts.push(text.clone());
                success_items += 1;
            }
            Some(ResolvedContent::Url { text, url }) => {
                let href = engine::escape_html(url);
                let label = engine::text_to_html(text);
                html_parts.push(format!("<p><a href=\"{href}\">{label}</a></p>"));
                plain_parts.push(text.clone());
                success_items += 1;
            }
            Some(ResolvedContent::Html {
                html,
                text,
                downgraded,
                ..
            }) => {
                // 设计 8.1：预算降级必须留痕，不能静默把富文本换成文本。
                if *downgraded {
                    warnings.push(format!("第 {} 项富文本过大，已降级为文本", item.index + 1));
                    partial = true;
                }
                let cleaned = if html.trim().is_empty() {
                    String::new()
                } else {
                    engine::sanitize_html(html)
                };
                if cleaned.trim().is_empty() {
                    // 超预算/空 HTML：用文本兜底，仍算成功内容。
                    let fallback = if text.trim().is_empty() {
                        engine::html_to_text(html)
                    } else {
                        text.clone()
                    };
                    if fallback.trim().is_empty() {
                        warnings.push(format!("第 {} 项富文本为空，已跳过", item.index + 1));
                        partial = true;
                    } else {
                        html_parts.push(format!("<p>{}</p>", engine::text_to_html(&fallback)));
                        plain_parts.push(fallback);
                        success_items += 1;
                    }
                } else {
                    html_parts.push(cleaned.clone());
                    let plain = if text.trim().is_empty() {
                        engine::html_to_text(&cleaned)
                    } else {
                        text.clone()
                    };
                    if !plain.trim().is_empty() {
                        plain_parts.push(plain);
                    }
                    success_items += 1;
                }
            }
            Some(ResolvedContent::Image {
                bytes,
                mime,
                width,
                height,
                ..
            }) => {
                if embed_images {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes.as_slice());
                    html_parts.push(format!(
                        "<p><img src=\"data:{mime};base64,{b64}\" alt=\"图片 {width}×{height}\" style=\"max-width:100%\"/></p>"
                    ));
                    plain_parts.push(format!("[图片：图片 {width}×{height}]"));
                    image_copied += 1;
                    success_items += 1;
                } else {
                    // 整份 CF_HTML 超限后的降级：图片本体不写入，明确记为失败。
                    image_failed += 1;
                    partial = true;
                    html_parts.push(format!(
                        "<p>[图片未复制：图片 {width}×{height}（整份富文本超过系统剪贴板上限，未内嵌）]</p>"
                    ));
                    plain_parts.push(format!("[图片：图片 {width}×{height}]"));
                }
            }
            Some(ResolvedContent::Files { paths, missing }) => {
                let names: Vec<String> = paths
                    .iter()
                    .filter_map(|p| p.file_name())
                    .map(|n| n.to_string_lossy().into_owned())
                    .collect();
                let label = if names.is_empty() {
                    format!("{} 个文件", paths.len())
                } else {
                    names.join("、")
                };
                html_parts.push(format!("<p>[文件：{}]</p>", engine::escape_html(&label)));
                plain_parts.push(format!("[文件：{label}]"));
                notices.push("富文本中的文件仅列名称；需要文件本体请使用「复制文件」".into());
                if *missing > 0 {
                    warnings.push(format!(
                        "第 {} 项有 {} 个文件路径已不存在，未包含在富文本清单中",
                        item.index + 1,
                        missing
                    ));
                    partial = true;
                }
                success_items += 1;
            }
            None => {
                partial = true;
                if item.kind == KIND_IMAGE {
                    image_failed += 1;
                    let preview = item_preview(item);
                    let reason = item
                        .issue
                        .as_ref()
                        .map(|i| i.message.clone())
                        .unwrap_or_else(|| "图片无法读取".into());
                    html_parts.push(format!(
                        "<p>[图片未复制：{}（{}）]</p>",
                        engine::escape_html(&preview),
                        engine::escape_html(&reason)
                    ));
                    plain_parts.push(format!("[图片：{preview}]"));
                    warnings.push(reason);
                } else {
                    let reason = item
                        .issue
                        .as_ref()
                        .map(|i| i.message.clone())
                        .unwrap_or_else(|| "内容无法读取".into());
                    html_parts.push(format!(
                        "<p>[第 {} 项未复制：{}]</p>",
                        item.index + 1,
                        engine::escape_html(&reason)
                    ));
                    plain_parts.push(format!("[第 {} 项未复制]", item.index + 1));
                    warnings.push(reason);
                }
            }
        }
    }

    let html = html_parts.join("\n<hr/>\n");
    let mut plain = plain_parts.join("\n\n---\n\n");
    // CF_UNICODETEXT 是主格式：即使整组只有 HTML，也不能写空文本导致主格式失败。
    if plain.trim().is_empty() && !html.trim().is_empty() {
        plain = engine::html_to_text(&html);
    }
    if plain.trim().is_empty() && html.trim().is_empty() {
        plain = "（空内容）".into();
    }

    RichDocument {
        html,
        plain,
        warnings,
        notices,
        image_total,
        image_copied,
        image_failed,
        kind_counts,
        partial,
        success_items,
    }
}

fn item_preview(item: &super::resolve::ResolvedItem) -> String {
    if item.preview.trim().is_empty() {
        "图片".into()
    } else {
        item.preview.clone()
    }
}

fn payload_text_len(payload: &ClipboardPayload) -> usize {
    match payload {
        ClipboardPayload::Text { text, html } => {
            text.len() + html.as_ref().map(|h| h.len()).unwrap_or(0)
        }
        _ => 0,
    }
}

fn format_bytes(bytes: usize) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = 1024.0 * 1024.0;
    let b = bytes as f64;
    if b >= MB {
        format!("{:.1} MB", b / MB)
    } else if b >= KB {
        format!("{:.1} KB", b / KB)
    } else {
        format!("{bytes} B")
    }
}

#[cfg(test)]
mod tests {
    //! 报告层合成用例（设计 11.3）：占位符不计成功、HTML degraded 必须 partial、
    //! 全部失败不写伪文档。不触碰真实系统剪贴板。

    use super::*;
    use std::cell::{Cell, RefCell};
    use std::path::PathBuf;
    use std::sync::atomic::AtomicU32;
    use zeroize::Zeroizing;

    use crate::clipboard::image::encode_png;
    use crate::clipboard::resolve::{
        self, ResolveIssue, ResolveStats, ResolvedContent, ResolvedItem,
    };
    use crate::clipboard::store;
    use crate::clipboard::{
        CapturedContent, CapturedImage, ClipboardItem, KIND_FILES, KIND_HTML, KIND_IMAGE,
        KIND_TEXT, KIND_URL,
    };
    use crate::db::{Db, Settings};

    fn ok_image_item(index: usize) -> ResolvedItem {
        let rgba = vec![3u8; 20 * 10 * 4];
        let png = encode_png(&rgba, 20, 10).unwrap();
        ResolvedItem {
            index,
            item_id: format!("img-{index}"),
            kind: KIND_IMAGE.into(),
            preview: "图片 20×10".into(),
            content: Some(ResolvedContent::Image {
                byte_len: png.len(),
                bytes: Zeroizing::new(png),
                mime: "image/png",
                width: 20,
                height: 10,
            }),
            issue: None,
        }
    }

    fn failed_image_item(index: usize, code: &str, message: &str) -> ResolvedItem {
        ResolvedItem {
            index,
            item_id: format!("img-{index}"),
            kind: KIND_IMAGE.into(),
            preview: "图片 20×10".into(),
            content: None,
            issue: Some(ResolveIssue {
                index,
                item_id: format!("img-{index}"),
                kind: KIND_IMAGE.into(),
                code: code.into(),
                message: format!("第 {} 项：{message}", index + 1),
            }),
        }
    }

    fn text_item(index: usize, text: &str) -> ResolvedItem {
        ResolvedItem {
            index,
            item_id: format!("text-{index}"),
            kind: KIND_TEXT.into(),
            preview: text.into(),
            content: Some(ResolvedContent::Text { text: text.into() }),
            issue: None,
        }
    }

    fn group(items: Vec<ResolvedItem>) -> ResolvedGroup {
        ResolvedGroup {
            group_id: "g".into(),
            items,
            stats: ResolveStats::default(),
            issues: Vec::new(),
        }
    }

    fn orphan_image_item(id: &str) -> ClipboardItem {
        // 无任何 DB 记录/资产的图片条目：解析必然产出 IMAGE_ASSET_MISSING。
        ClipboardItem {
            id: id.into(),
            kind: KIND_IMAGE.into(),
            text: String::new(),
            html: String::new(),
            preview: "图片 20×10".into(),
            title: String::new(),
            title_source: String::new(),
            byte_size: 100,
            source_app: String::new(),
            source_title: String::new(),
            source_kind: String::new(),
            image_width: Some(20),
            image_height: Some(10),
            file_paths: vec![],
            favorite: false,
            pinned: false,
            copy_count: 0,
            created_at: String::new(),
            last_seen_at: String::new(),
            has_image: true,
            has_thumb: false,
        }
    }

    #[test]
    fn build_document_counts_only_real_embedded_images() {
        let doc = build_document(
            &group(vec![
                text_item(0, "第一段"),
                ok_image_item(1),
                failed_image_item(2, "IMAGE_ASSET_MISSING", "图片资产不存在或文件已丢失"),
            ]),
            true,
        );
        assert_eq!(doc.image_total, 2);
        assert_eq!(doc.image_copied, 1, "纯文本占位符不得计入图片成功");
        assert_eq!(doc.image_failed, 1);
        assert!(doc.partial);
        assert_eq!(doc.success_items, 2);
        assert_eq!(
            doc.html.matches("data:image/png;base64,").count(),
            1,
            "只有真实内嵌的图片生成 data URI"
        );
        assert!(doc.html.contains("[图片未复制："), "失败项必须有明确占位");
        // warnings 是中文文案（不含错误码/路径）；具体原因必须出现在报告里
        assert!(
            doc.warnings.iter().any(|w| w.contains("图片资产不存在")),
            "{:?}",
            doc.warnings
        );
        assert!(doc.plain.contains("[图片："), "纯文本降级仍是占位符");
    }

    #[test]
    fn finish_report_marks_html_degraded_as_partial() {
        let doc = build_document(&group(vec![ok_image_item(0), text_item(1, "文字")]), true);
        // 平台层 HTML 辅助格式写失败：effective 只剩纯文本。
        let outcome = WriteOutcome::Written {
            seq: 7,
            effective: ClipboardPayload::Text {
                text: "纯文本".into(),
                html: None,
            },
            degraded: vec![],
        };
        let report = finish_report(doc, outcome, 2, 100).unwrap();
        assert_eq!(report.degraded_formats, vec!["HTML"]);
        assert_eq!(report.image_copied, 0, "HTML 降级后图片不能计成功");
        assert_eq!(report.image_failed, 1);
        assert_eq!(report.outcome, "partial");
        assert!(report.warnings.join("；").contains("图片未随复制成功"));
    }

    #[test]
    fn finish_report_written_outcome_is_complete() {
        let doc = build_document(&group(vec![ok_image_item(0), text_item(1, "文字")]), true);
        let outcome = WriteOutcome::Written {
            seq: 8,
            effective: ClipboardPayload::Text {
                text: "纯文本".into(),
                html: Some("<p>富文本</p>".into()),
            },
            degraded: vec![],
        };
        let report = finish_report(doc, outcome, 2, 100).unwrap();
        assert_eq!(report.outcome, "complete");
        assert!(report.degraded_formats.is_empty());
        assert_eq!(report.image_copied, 1);
        assert_eq!(report.image_failed, 0);
        assert_eq!(report.sequence, 8);
    }

    #[test]
    fn finish_report_platform_degraded_flag_is_partial() {
        let doc = build_document(&group(vec![text_item(0, "纯文字")]), true);
        let outcome = WriteOutcome::Written {
            seq: 9,
            effective: ClipboardPayload::Text {
                text: "纯文字".into(),
                html: None,
            },
            degraded: vec!["HTML".into()],
        };
        let report = finish_report(doc, outcome, 1, 50).unwrap();
        assert_eq!(report.outcome, "partial");
        assert!(report.degraded_formats.contains(&"HTML".into()));
        assert!(report.warnings.join("；").contains("HTML 格式未能写入"));
    }

    #[test]
    fn copy_rich_all_items_failed_returns_err_without_writing() {
        // success_items == 0 必须在写剪贴板之前返回 Err（不产生半成品写入）。
        let tmp = std::env::temp_dir().join(format!("td-manual-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let db = Db::open(&tmp.join("app.db")).unwrap();
        let items = vec![orphan_image_item("broken-1")];
        let result = copy_rich(&db, &tmp, "g", &items, &AtomicU32::new(0));
        let _ = std::fs::remove_dir_all(&tmp);
        let err = result.expect_err("全部失败必须返回 Err");
        assert!(err.to_string().contains("没有可复制的内容"), "{err}");
    }

    // ── 端到端（注入写入）：resolve → build_document → cf_html → 写入 → CopyReport ──

    struct E2eRoot(PathBuf);

    impl E2eRoot {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("td-manual-e2e-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for E2eRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn e2e_text(kind: &str, text: &str, html: &str) -> CapturedContent {
        CapturedContent {
            kind: kind.into(),
            text: text.into(),
            html: html.into(),
            preview: text.chars().take(20).collect(),
            file_paths: vec![],
            image: None,
            source_app: "test.exe".into(),
            source_title: "用例".into(),
            source_kind: "owner".into(),
            byte_size: text.len() as i64,
        }
    }

    fn e2e_image(width: u32, height: u32) -> CapturedContent {
        let rgba = vec![0x33u8; (width * height * 4) as usize];
        let png = encode_png(&rgba, width, height).unwrap();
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
            source_app: "test.exe".into(),
            source_title: "用例".into(),
            source_kind: "owner".into(),
            byte_size: 0,
        }
    }

    fn e2e_capture(db: &Db, root: &E2eRoot, content: CapturedContent) -> ClipboardItem {
        store::record_capture(db, &root.0, &content, &Settings::default())
            .unwrap()
            .item
    }

    fn asset_path(db: &Db, root: &E2eRoot, item_id: &str) -> PathBuf {
        let rel = store::asset_rel(db, item_id, "image")
            .unwrap()
            .expect("图片资产记录必须存在");
        root.0.join(rel)
    }

    fn written(payload: &ClipboardPayload) -> AppResult<WriteOutcome> {
        Ok(WriteOutcome::Written {
            seq: 11,
            effective: payload.clone(),
            degraded: Vec::new(),
        })
    }

    fn captured_html(payload: &RefCell<Option<ClipboardPayload>>) -> String {
        match payload.borrow().as_ref().expect("必须写入一次") {
            ClipboardPayload::Text { html, .. } => html.clone().unwrap_or_default(),
            other => panic!("整组复制应写 Text 载荷，实际 {other:?}"),
        }
    }

    #[test]
    fn e2e_two_images_and_text_is_complete() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![
            e2e_capture(&db, &root, e2e_text(KIND_TEXT, "第一段文字", "")),
            e2e_capture(&db, &root, e2e_image(60, 40)),
            e2e_capture(&db, &root, e2e_text(KIND_TEXT, "第二段文字", "")),
            e2e_capture(&db, &root, e2e_image(80, 50)),
            e2e_capture(&db, &root, e2e_text(KIND_TEXT, "第三段文字", "")),
        ];
        let captured = RefCell::new(None);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|p| {
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        let html = captured_html(&captured);
        assert_eq!(report.outcome, "complete");
        assert_eq!(report.image_total, 2);
        assert_eq!(report.image_copied, 2);
        assert_eq!(report.image_failed, 0);
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);
        assert_eq!(html.matches("data:image/png;base64,").count(), 2);
        let first = html.find("第一段文字").unwrap();
        let second = html.find("第二段文字").unwrap();
        let third = html.find("第三段文字").unwrap();
        assert!(first < second && second < third, "文字顺序必须保持");
        assert_eq!(report.sequence, 11);
        assert!(report.order_preserved);
    }

    #[test]
    fn e2e_image_and_url_keeps_link_and_count() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![
            e2e_capture(&db, &root, e2e_image(50, 30)),
            e2e_capture(
                &db,
                &root,
                e2e_text(KIND_URL, "https://example.com/a?b=1", ""),
            ),
        ];
        let captured = RefCell::new(None);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|p| {
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        let html = captured_html(&captured);
        assert_eq!(report.image_copied, 1);
        assert_eq!(report.outcome, "complete");
        assert!(html.contains("href=\"https://example.com/a?b=1\""));
        assert_eq!(html.matches("data:image/png;base64,").count(), 1);
    }

    #[test]
    fn e2e_image_and_html_sanitizes_fragment() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![
            e2e_capture(
                &db,
                &root,
                e2e_text(
                    KIND_HTML,
                    "富文本文字",
                    "<p>富文本<strong>内容</strong></p>",
                ),
            ),
            e2e_capture(&db, &root, e2e_image(50, 30)),
        ];
        let captured = RefCell::new(None);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|p| {
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        let html = captured_html(&captured);
        assert_eq!(report.outcome, "complete");
        assert_eq!(report.image_copied, 1);
        assert!(html.contains("富文本"));
        assert_eq!(html.matches("data:image/png;base64,").count(), 1);
    }

    #[test]
    fn e2e_files_are_listed_by_name_with_notice() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let first = root.0.join("报告.txt");
        let second = root.0.join("数据.csv");
        std::fs::write(&first, b"a").unwrap();
        std::fs::write(&second, b"b").unwrap();
        let mut files = e2e_text(KIND_FILES, "", "");
        files.file_paths = vec![
            first.to_string_lossy().into_owned(),
            second.to_string_lossy().into_owned(),
        ];
        let items = vec![
            e2e_capture(&db, &root, files),
            e2e_capture(&db, &root, e2e_text(KIND_TEXT, "文件说明", "")),
        ];
        let captured = RefCell::new(None);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|p| {
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        let html = captured_html(&captured);
        assert_eq!(report.outcome, "complete");
        assert_eq!(report.kind_counts.files, 1);
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);
        assert!(
            report.notices.iter().any(|n| n.contains("仅列名称")),
            "{:?}",
            report.notices
        );
        assert!(html.contains("[文件："));
        assert!(html.contains("报告.txt") && html.contains("数据.csv"));
        assert!(!html.contains("data:image/"), "文件条目不得生成伪图片");
    }

    #[test]
    fn e2e_missing_asset_is_partial_and_never_counts_placeholder() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let image = e2e_capture(&db, &root, e2e_image(50, 30));
        std::fs::remove_file(asset_path(&db, &root, &image.id)).unwrap();
        let text = e2e_capture(&db, &root, e2e_text(KIND_TEXT, "仍有文字", ""));
        let captured = RefCell::new(None);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &[text, image],
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|p| {
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        let html = captured_html(&captured);
        assert_eq!(report.outcome, "partial");
        assert_eq!(report.image_total, 1);
        assert_eq!(report.image_copied, 0, "占位符不得计为图片成功");
        assert_eq!(report.image_failed, 1);
        assert!(html.contains("[图片未复制："));
        assert_eq!(html.matches("data:image/png;base64,").count(), 0);
        assert!(
            report.warnings.iter().any(|w| w.contains("资产不存在")),
            "{:?}",
            report.warnings
        );
    }

    #[test]
    fn e2e_decrypt_failure_is_partial_and_fail_closed() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let image = e2e_capture(&db, &root, e2e_image(50, 30));
        let mut fake = b"TDCLB1\x00".to_vec();
        fake.extend_from_slice(&[0u8; 52]);
        std::fs::write(asset_path(&db, &root, &image.id), fake).unwrap();
        let text = e2e_capture(&db, &root, e2e_text(KIND_TEXT, "保留文字", ""));
        let captured = RefCell::new(None);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &[text, image],
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|p| {
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        let html = captured_html(&captured);
        assert_eq!(report.outcome, "partial");
        assert_eq!(report.image_copied, 0);
        assert_eq!(report.image_failed, 1);
        assert_eq!(html.matches("data:image/png;base64,").count(), 0);
        assert!(html.contains("[图片未复制："));
    }

    #[test]
    fn e2e_corrupt_image_is_partial_and_not_embedded() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let image = e2e_capture(&db, &root, e2e_image(50, 30));
        let png = encode_png(&vec![0x44u8; 50 * 30 * 4], 50, 30).unwrap();
        std::fs::write(asset_path(&db, &root, &image.id), &png[..24]).unwrap();
        let text = e2e_capture(&db, &root, e2e_text(KIND_TEXT, "保留文字", ""));
        let captured = RefCell::new(None);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &[text, image],
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|p| {
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        let html = captured_html(&captured);
        assert_eq!(report.outcome, "partial");
        assert_eq!(report.image_copied, 0);
        assert_eq!(report.image_failed, 1);
        assert_eq!(html.matches("data:image/png;base64,").count(), 0);
    }

    #[test]
    fn e2e_group_budget_exceeded_marks_later_images() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let a = e2e_capture(&db, &root, e2e_image(50, 30));
        let b = e2e_capture(&db, &root, e2e_image(50, 30));
        let size = if a.byte_size > 0 {
            a.byte_size as usize
        } else {
            std::fs::metadata(asset_path(&db, &root, &a.id))
                .unwrap()
                .len() as usize
        };
        let mut policy = ResolvePolicy::MANUAL_COPY;
        policy.max_total_image_bytes = size + 1;
        let captured = RefCell::new(None);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &[a, b],
            policy,
            EMBED_MAX_CF_HTML_BYTES,
            &|p| {
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        assert_eq!(report.outcome, "partial");
        assert_eq!(report.image_copied, 1);
        assert_eq!(report.image_failed, 1);
        assert!(
            report.warnings.iter().any(|w| w.contains("整组图片预算")),
            "{:?}",
            report.warnings
        );
    }

    #[test]
    fn e2e_html_format_write_failure_marks_all_images_failed() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![
            e2e_capture(&db, &root, e2e_text(KIND_TEXT, "文字", "")),
            e2e_capture(&db, &root, e2e_image(50, 30)),
        ];
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|p| {
                let text = match p {
                    ClipboardPayload::Text { text, .. } => text.clone(),
                    _ => String::new(),
                };
                Ok(WriteOutcome::Written {
                    seq: 12,
                    effective: ClipboardPayload::Text { text, html: None },
                    degraded: Vec::new(),
                })
            },
        )
        .unwrap();
        assert_eq!(report.outcome, "partial");
        assert_eq!(report.degraded_formats, vec!["HTML"]);
        assert_eq!(report.image_copied, 0, "HTML 未写入时图片不得计成功");
        assert_eq!(report.image_failed, 1);
        assert!(
            report.warnings.join("；").contains("图片未随复制成功"),
            "{:?}",
            report.warnings
        );
    }

    #[test]
    fn e2e_main_format_write_failure_returns_err_without_report() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![e2e_capture(&db, &root, e2e_text(KIND_TEXT, "文字", ""))];
        let calls = Cell::new(0usize);
        let err = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|_| {
                calls.set(calls.get() + 1);
                Err(AppError::Validation(
                    "剪贴板被其他程序占用，请稍后重试".into(),
                ))
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("占用"), "{err}");
        assert_eq!(calls.get(), 1, "主格式失败必须把错误返回给调用方");
    }

    #[test]
    fn e2e_external_clipboard_change_returns_err_not_fake_success() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![e2e_capture(&db, &root, e2e_text(KIND_TEXT, "文字", ""))];
        for outcome in [WriteOutcome::SequenceChanged, WriteOutcome::Unverifiable] {
            let err = copy_rich_with(
                &db,
                &root.0,
                "g",
                &items,
                ResolvePolicy::MANUAL_COPY,
                EMBED_MAX_CF_HTML_BYTES,
                &|_| Ok(outcome.clone()),
            )
            .unwrap_err();
            assert!(
                err.to_string().contains("已变化") || err.to_string().contains("无法验证"),
                "{err}"
            );
        }
    }

    #[test]
    fn e2e_complete_has_no_warnings() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![
            e2e_capture(&db, &root, e2e_text(KIND_TEXT, "文字", "")),
            e2e_capture(&db, &root, e2e_image(50, 30)),
        ];
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &written,
        )
        .unwrap();
        assert_eq!(report.outcome, "complete");
        assert!(report.warnings.is_empty(), "{:?}", report.warnings);
        assert!(report.degraded_formats.is_empty());
    }

    #[test]
    fn e2e_partial_outcome_and_warning_are_consistent() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let image = e2e_capture(&db, &root, e2e_image(50, 30));
        std::fs::remove_file(asset_path(&db, &root, &image.id)).unwrap();
        let text = e2e_capture(&db, &root, e2e_text(KIND_TEXT, "文字", ""));
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &[text, image],
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &written,
        )
        .unwrap();
        assert_eq!(report.outcome, "partial");
        assert!(!report.warnings.is_empty());
        assert!(report.image_failed > 0);
    }

    #[test]
    fn e2e_complete_failure_returns_err_before_writing() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let image = e2e_capture(&db, &root, e2e_image(50, 30));
        std::fs::remove_file(asset_path(&db, &root, &image.id)).unwrap();
        let calls = Cell::new(0usize);
        let err = copy_rich_with(
            &db,
            &root.0,
            "g",
            &[image],
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &|_| {
                calls.set(calls.get() + 1);
                Ok(WriteOutcome::Written {
                    seq: 1,
                    effective: ClipboardPayload::Text {
                        text: String::new(),
                        html: None,
                    },
                    degraded: Vec::new(),
                })
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("没有可复制的内容"), "{err}");
        assert_eq!(calls.get(), 0, "完全失败不得写剪贴板");
    }

    #[test]
    fn e2e_cf_html_combined_overflow_degrades_images_before_failing() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![
            e2e_capture(&db, &root, e2e_text(KIND_TEXT, "文字", "")),
            e2e_capture(&db, &root, e2e_image(160, 120)),
        ];
        let resolved =
            resolve::resolve_group(&db, &root.0, "g", &items, ResolvePolicy::MANUAL_COPY);
        let full = build_document(&resolved, true);
        let fallback = build_document(&resolved, false);
        let full_len = engine::cf_html(&full.html).len();
        let fallback_len = engine::cf_html(&fallback.html).len();
        assert!(fallback_len < full_len, "无图版本必须更小");
        let cap = (full_len + fallback_len) / 2;
        assert!(cap < full_len && cap >= fallback_len);

        let captured = RefCell::new(None);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            cap,
            &|p| {
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        let html = captured_html(&captured);
        assert_eq!(report.outcome, "partial");
        assert_eq!(report.image_copied, 0);
        assert_eq!(report.image_failed, 1);
        assert_eq!(html.matches("data:image/png;base64,").count(), 0);
        assert!(html.contains("[图片未复制："));
        assert!(
            report.warnings.iter().any(|w| w.contains("已省略全部图片")),
            "{:?}",
            report.warnings
        );
    }

    #[test]
    fn e2e_cf_html_overflow_with_only_images_degrades_to_placeholders() {
        // 纯图片组：降级后没有「成功条目」（占位符不算成功），仍必须写入无图文档，
        // 不能误判为「没有可复制的内容」。
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![
            e2e_capture(&db, &root, e2e_image(160, 120)),
            e2e_capture(&db, &root, e2e_image(160, 120)),
        ];
        let resolved =
            resolve::resolve_group(&db, &root.0, "g", &items, ResolvePolicy::MANUAL_COPY);
        let full_len = engine::cf_html(&build_document(&resolved, true).html).len();
        let fallback_len = engine::cf_html(&build_document(&resolved, false).html).len();
        assert!(fallback_len < full_len, "无图版本必须更小");
        let cap = (full_len + fallback_len) / 2;

        let captured = RefCell::new(None);
        let calls = Cell::new(0usize);
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            cap,
            &|p| {
                calls.set(calls.get() + 1);
                *captured.borrow_mut() = Some(p.clone());
                written(p)
            },
        )
        .unwrap();
        let html = captured_html(&captured);
        assert_eq!(calls.get(), 1, "降级文档必须写入一次");
        assert_eq!(report.outcome, "partial");
        assert_eq!(report.image_copied, 0);
        assert_eq!(report.image_failed, 2);
        assert_eq!(html.matches("[图片未复制：").count(), 2);
        assert!(
            report.warnings.iter().any(|w| w.contains("已省略全部图片")),
            "{:?}",
            report.warnings
        );
    }

    #[test]
    fn e2e_cf_html_whole_payload_overflow_returns_err_before_writing() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let items = vec![e2e_capture(&db, &root, e2e_text(KIND_TEXT, "文字", ""))];
        let calls = Cell::new(0usize);
        let err = copy_rich_with(
            &db,
            &root.0,
            "g",
            &items,
            ResolvePolicy::MANUAL_COPY,
            10,
            &|_| {
                calls.set(calls.get() + 1);
                Ok(WriteOutcome::Written {
                    seq: 1,
                    effective: ClipboardPayload::Text {
                        text: String::new(),
                        html: None,
                    },
                    degraded: Vec::new(),
                })
            },
        )
        .unwrap_err();
        assert!(err.to_string().contains("超过系统剪贴板上限"), "{err}");
        assert_eq!(calls.get(), 0, "整份载荷无法写入时不得调用写入");
    }

    #[test]
    fn e2e_image_bytes_are_zeroizing_and_no_temp_files_leak() {
        let root = E2eRoot::new();
        let db = Db::open(&root.0.join("app.db")).unwrap();
        let image = e2e_capture(&db, &root, e2e_image(50, 30));
        let group = resolve::resolve_group(
            &db,
            &root.0,
            "g",
            std::slice::from_ref(&image),
            ResolvePolicy::MANUAL_COPY,
        );
        match group.items[0].content.as_ref().expect("图片必须解析成功") {
            ResolvedContent::Image { bytes, .. } => {
                // 编译期回归：ResolvedContent::Image.bytes 必须是 Zeroizing<Vec<u8>>。
                fn assert_zeroizing(_: &Zeroizing<Vec<u8>>) {}
                assert_zeroizing(bytes);
            }
            other => panic!("应为图片内容，实际 {}", other_kind_name(other)),
        }
        let report = copy_rich_with(
            &db,
            &root.0,
            "g",
            &[image],
            ResolvePolicy::MANUAL_COPY,
            EMBED_MAX_CF_HTML_BYTES,
            &written,
        )
        .unwrap();
        assert_eq!(report.image_copied, 1);
        assert!(
            !root.0.join("transient").exists(),
            "复制整组不得生成临时明文图片"
        );
    }

    fn other_kind_name(content: &ResolvedContent) -> &'static str {
        match content {
            ResolvedContent::Text { .. } => "text",
            ResolvedContent::Url { .. } => "url",
            ResolvedContent::Html { .. } => "html",
            ResolvedContent::Image { .. } => "image",
            ResolvedContent::Files { .. } => "files",
        }
    }
}
