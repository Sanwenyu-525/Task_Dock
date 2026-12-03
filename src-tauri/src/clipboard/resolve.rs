//! 分组内容统一解析核心：只负责「读什么、读得到吗、能不能用」，不负责窗口/按键/格式。
//!
//! 复制整组与整组自动粘贴共用本模块：
//! - 复制整组：`resolve_group` → `manual_copy` 组装 HTML/CF_HTML；
//! - 自动粘贴：`resolve_item` → 映射为 `ClipboardPayload`，保留 `PasteManager` 状态机。
//!
//! 顺序：始终按调用方传入的 `items` 顺序处理，`index` 是组内原始位置；
//! 失败项保留 `issue`，成功项保留 `content`，二者互斥，不制造「content 是占位文本但成功」的假状态。

use std::path::{Path, PathBuf};

use zeroize::Zeroizing;

use crate::db::Db;
use crate::error::AppError;

use super::image;
use super::store::{self, AssetReadError};
use super::{
    ClipboardItem, KIND_FILES, KIND_HTML, KIND_IMAGE, KIND_TEXT, KIND_URL, MAX_HTML_BYTES,
    MAX_IMAGE_BYTES, MAX_TEXT_BYTES,
};

/// 单张图片复制整组内嵌上限（原始 PNG 字节，不含 Base64 膨胀）。
pub const EMBED_MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
/// 复制整组所有图片内嵌合计上限（原始 PNG 字节）。
pub const EMBED_MAX_TOTAL_IMAGE_BYTES: usize = 12 * 1024 * 1024;
/// 复制整组条目上限；与自动分组单组上限对齐，防止一次复制把 UI/剪贴板拖垮。
pub const EMBED_MAX_GROUP_ITEMS: usize = 300;
/// 复制整组文本合计上限。
pub const EMBED_MAX_TOTAL_TEXT_BYTES: usize = 4 * 1024 * 1024;
/// 复制整组 HTML 合计上限。
pub const EMBED_MAX_TOTAL_HTML_BYTES: usize = 8 * 1024 * 1024;
/// `CF_HTML` 输出 UTF-8 字节硬上限。
pub const EMBED_MAX_CF_HTML_BYTES: usize = 24 * 1024 * 1024;
/// 完整 PNG 解码校验的像素上限；超过只校验 IHDR，避免解码大图造成额外峰值。
const VALIDATE_MAX_PIXELS: u64 = 16_000_000;

/// 解析预算：复制整组用保守值；自动粘贴一次只处理一项，沿用原采集上限。
#[derive(Debug, Clone, Copy)]
pub struct ResolvePolicy {
    pub max_image_bytes: usize,
    pub max_total_image_bytes: usize,
    pub max_items: usize,
    pub max_text_bytes: usize,
    pub max_html_bytes: usize,
    pub max_total_text_bytes: usize,
    pub max_total_html_bytes: usize,
}

impl ResolvePolicy {
    pub const MANUAL_COPY: Self = Self {
        max_image_bytes: EMBED_MAX_IMAGE_BYTES,
        max_total_image_bytes: EMBED_MAX_TOTAL_IMAGE_BYTES,
        max_items: EMBED_MAX_GROUP_ITEMS,
        max_text_bytes: MAX_TEXT_BYTES,
        max_html_bytes: MAX_HTML_BYTES,
        max_total_text_bytes: EMBED_MAX_TOTAL_TEXT_BYTES,
        max_total_html_bytes: EMBED_MAX_TOTAL_HTML_BYTES,
    };

    /// 自动粘贴一次只写一项：允许单条达到采集上限，不做整组累计预算。
    pub const PASTE_ITEM: Self = Self {
        max_image_bytes: MAX_IMAGE_BYTES,
        max_total_image_bytes: MAX_IMAGE_BYTES,
        max_items: 1,
        max_text_bytes: usize::MAX,
        max_html_bytes: usize::MAX,
        max_total_text_bytes: usize::MAX,
        max_total_html_bytes: usize::MAX,
    };
}

/// 结构化失败：code 稳定可诊断，message 是安全的中文文案（不含路径/正文/Base64）。
#[derive(Debug, Clone)]
pub struct ResolveIssue {
    pub index: usize,
    pub item_id: String,
    pub kind: String,
    pub code: String,
    pub message: String,
}

impl ResolveIssue {
    fn new(index: usize, item: &ClipboardItem, code: &str, message: impl Into<String>) -> Self {
        Self {
            index,
            item_id: item.id.clone(),
            kind: item.kind.clone(),
            code: code.to_string(),
            message: format!("第 {} 项：{}", index + 1, message.into()),
        }
    }

    /// 映射为命令层错误；自动粘贴用它保留可展示文案。
    pub fn to_app_error(&self) -> AppError {
        match self.code.as_str() {
            "IMAGE_KEY_UNAVAILABLE" | "IMAGE_DECRYPT_FAILED" => {
                AppError::Unavailable(self.message.clone())
            }
            "IMAGE_ASSET_MISSING"
            | "IMAGE_FILE_MISSING"
            | "IMAGE_CORRUPT"
            | "IMAGE_UNSUPPORTED_FORMAT"
            | "FILE_MISSING"
            | "CONTENT_EMPTY" => AppError::NotFound(self.message.clone()),
            _ => AppError::Validation(self.message.clone()),
        }
    }
}

/// 解析后的单项内容。
pub enum ResolvedContent {
    Text {
        text: String,
    },
    Url {
        text: String,
        url: String,
    },
    Html {
        html: String,
        text: String,
        /// 单条/整组预算导致 HTML 被降级为文本时为 true；适配器必须报告，不得静默。
        downgraded: bool,
    },
    Image {
        bytes: Zeroizing<Vec<u8>>,
        mime: &'static str,
        width: u32,
        height: u32,
        byte_len: usize,
    },
    Files {
        paths: Vec<PathBuf>,
        /// 原 file_paths 中不存在的路径数量（不是正文，只用于提示）。
        missing: usize,
    },
}

pub struct ResolvedItem {
    pub index: usize,
    pub item_id: String,
    pub kind: String,
    /// 条目预览（图片尺寸描述等）；失败占位只使用该字段，不回显正文。
    pub preview: String,
    pub content: Option<ResolvedContent>,
    pub issue: Option<ResolveIssue>,
}

#[derive(Debug, Clone, Default)]
pub struct ResolveStats {
    pub item_total: usize,
    pub text_count: usize,
    pub html_count: usize,
    pub url_count: usize,
    pub file_count: usize,
    pub image_total: usize,
    pub image_ok: usize,
    pub image_failed: usize,
    pub image_bytes: usize,
    pub order_preserved: bool,
}

pub struct ResolvedGroup {
    pub group_id: String,
    pub items: Vec<ResolvedItem>,
    pub stats: ResolveStats,
    /// 组级问题（空组、超过条目上限等）；单项问题在 `ResolvedItem.issue`。
    pub issues: Vec<ResolveIssue>,
}

#[derive(Default)]
struct BudgetUsage {
    images: usize,
    text: usize,
    html: usize,
}

/// 解析整组：保持输入顺序，逐项读取/校验/预算；失败项不丢弃，转为 issue。
pub fn resolve_group(
    db: &Db,
    root: &Path,
    group_id: &str,
    items: &[ClipboardItem],
    policy: ResolvePolicy,
) -> ResolvedGroup {
    let mut group = ResolvedGroup {
        group_id: group_id.to_string(),
        items: Vec::with_capacity(items.len()),
        stats: ResolveStats {
            item_total: items.len(),
            order_preserved: true,
            ..ResolveStats::default()
        },
        issues: Vec::new(),
    };
    if items.is_empty() {
        group.issues.push(ResolveIssue {
            index: 0,
            item_id: String::new(),
            kind: String::new(),
            code: "GROUP_EMPTY".into(),
            message: "分组为空，没有可复制的内容".into(),
        });
    }
    if items.len() > policy.max_items {
        group.issues.push(ResolveIssue {
            index: policy.max_items,
            item_id: String::new(),
            kind: String::new(),
            code: "GROUP_TOO_LARGE".into(),
            message: format!(
                "分组有 {} 项，超过单次复制上限 {} 项；超出部分不会复制",
                items.len(),
                policy.max_items
            ),
        });
    }

    let mut usage = BudgetUsage::default();
    for (index, item) in items.iter().enumerate() {
        let resolved = resolve_one(db, root, item, index, policy, &mut usage);
        match (resolved.content.is_some(), item.kind.as_str()) {
            (true, KIND_IMAGE) => {
                group.stats.image_total += 1;
                group.stats.image_ok += 1;
                if let Some(ResolvedContent::Image { byte_len, .. }) = resolved.content.as_ref() {
                    group.stats.image_bytes += *byte_len;
                }
            }
            (false, KIND_IMAGE) => {
                group.stats.image_total += 1;
                group.stats.image_failed += 1;
            }
            (_, KIND_HTML) => group.stats.html_count += 1,
            (_, KIND_URL) => group.stats.url_count += 1,
            (_, KIND_FILES) => group.stats.file_count += 1,
            _ => group.stats.text_count += 1,
        }
        group.items.push(resolved);
    }
    group
}

/// 解析单项（自动粘贴用）：失败直接映射为 AppError，不返回半成品。
pub fn resolve_item(
    db: &Db,
    root: &Path,
    item: &ClipboardItem,
    policy: ResolvePolicy,
) -> Result<ResolvedItem, ResolveIssue> {
    let mut usage = BudgetUsage::default();
    let resolved = resolve_one(db, root, item, 0, policy, &mut usage);
    if resolved.content.is_none() {
        return Err(resolved
            .issue
            .unwrap_or_else(|| ResolveIssue::new(0, item, "CONTENT_EMPTY", "内容为空，无法复制")));
    }
    Ok(resolved)
}

fn resolve_one(
    db: &Db,
    root: &Path,
    item: &ClipboardItem,
    index: usize,
    policy: ResolvePolicy,
    usage: &mut BudgetUsage,
) -> ResolvedItem {
    let mut out = ResolvedItem {
        index,
        item_id: item.id.clone(),
        kind: item.kind.clone(),
        preview: item.preview.clone(),
        content: None,
        issue: None,
    };

    if index >= policy.max_items {
        out.issue = Some(ResolveIssue::new(
            index,
            item,
            "GROUP_TOO_LARGE",
            "超过单次复制条目上限，未处理",
        ));
        return out;
    }

    match item.kind.as_str() {
        KIND_TEXT => match text_content(&item.text, index, item, policy, usage, false) {
            Ok(content) => out.content = Some(content),
            Err(issue) => out.issue = Some(issue),
        },
        KIND_URL => match text_content(&item.text, index, item, policy, usage, true) {
            Ok(content) => out.content = Some(content),
            Err(issue) => out.issue = Some(issue),
        },
        KIND_HTML => match html_content(item, index, policy, usage) {
            Ok(content) => out.content = Some(content),
            Err(issue) => out.issue = Some(issue),
        },
        KIND_IMAGE => match image_content(db, root, item, index, policy, usage) {
            Ok(content) => out.content = Some(content),
            Err(issue) => out.issue = Some(issue),
        },
        KIND_FILES => match files_content(item, index) {
            Ok(content) => out.content = Some(content),
            Err(issue) => out.issue = Some(issue),
        },
        _ => {
            out.issue = Some(ResolveIssue::new(
                index,
                item,
                "UNSUPPORTED_KIND",
                format!("不支持的内容类型「{}」", item.kind),
            ));
        }
    }
    out
}

fn text_content(
    text: &str,
    index: usize,
    item: &ClipboardItem,
    policy: ResolvePolicy,
    usage: &mut BudgetUsage,
    is_url: bool,
) -> Result<ResolvedContent, ResolveIssue> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(ResolveIssue::new(
            index,
            item,
            "CONTENT_EMPTY",
            if is_url {
                "链接为空"
            } else {
                "文本为空"
            },
        ));
    }
    // 预算按原始字节计算；普通文本保留原文空白，链接按既有行为去掉首尾空白。
    if text.len() > policy.max_text_bytes {
        return Err(ResolveIssue::new(
            index,
            item,
            "TEXT_TOO_LARGE",
            format!(
                "文本 {} 字节，超过单条预算 {} 字节",
                text.len(),
                policy.max_text_bytes
            ),
        ));
    }
    if usage.text.saturating_add(text.len()) > policy.max_total_text_bytes {
        return Err(ResolveIssue::new(
            index,
            item,
            "TEXT_BUDGET_EXCEEDED",
            "组内文本合计超过预算，未继续内嵌",
        ));
    }
    usage.text += text.len();
    if is_url {
        Ok(ResolvedContent::Url {
            text: trimmed.to_string(),
            url: trimmed.to_string(),
        })
    } else {
        Ok(ResolvedContent::Text {
            text: text.to_string(),
        })
    }
}

fn html_content(
    item: &ClipboardItem,
    index: usize,
    policy: ResolvePolicy,
    usage: &mut BudgetUsage,
) -> Result<ResolvedContent, ResolveIssue> {
    let html = item.html.trim();
    let text = item.text.trim();
    if html.is_empty() && text.is_empty() {
        return Err(ResolveIssue::new(
            index,
            item,
            "CONTENT_EMPTY",
            "富文本与文本都为空",
        ));
    }
    if html.len() > policy.max_html_bytes {
        if text.is_empty() {
            return Err(ResolveIssue::new(
                index,
                item,
                "HTML_TOO_LARGE",
                "富文本超过单条预算且没有文本兜底",
            ));
        }
        // 超大 HTML 在适配器降级为文本，不阻断整组。
        // downgraded 标记让适配器产生 warning（设计 8.1：不能静默降级）。
        return Ok(ResolvedContent::Html {
            html: String::new(),
            text: item.text.clone(),
            downgraded: true,
        });
    }
    if usage.html.saturating_add(html.len()) > policy.max_total_html_bytes {
        if text.is_empty() {
            return Err(ResolveIssue::new(
                index,
                item,
                "HTML_BUDGET_EXCEEDED",
                "组内富文本合计超过预算且没有文本兜底",
            ));
        }
        return Ok(ResolvedContent::Html {
            html: String::new(),
            text: item.text.clone(),
            downgraded: true,
        });
    }
    usage.html += html.len();
    Ok(ResolvedContent::Html {
        html: item.html.clone(),
        text: item.text.clone(),
        downgraded: false,
    })
}

fn image_content(
    db: &Db,
    root: &Path,
    item: &ClipboardItem,
    index: usize,
    policy: ResolvePolicy,
    usage: &mut BudgetUsage,
) -> Result<ResolvedContent, ResolveIssue> {
    // 预算闸门优先使用条目记录的明文字节数；旧数据缺失时才查资产的落盘字节数。
    // 落盘字节在开启静态加密时含容器头，不能直接当成明文 PNG 大小。
    let known_size = if item.byte_size > 0 {
        Some(item.byte_size.max(0) as usize)
    } else {
        store::asset_byte_size(db, &item.id, "image")
            .map_err(|e| {
                ResolveIssue::new(
                    index,
                    item,
                    "IMAGE_ASSET_MISSING",
                    format!("查询图片资产失败：{e}"),
                )
            })?
            .map(|s| s.max(0) as usize)
    };
    if let Some(size) = known_size {
        if size > policy.max_image_bytes {
            return Err(ResolveIssue::new(
                index,
                item,
                "IMAGE_TOO_LARGE",
                format!(
                    "图片 {}，超过单张预算 {}",
                    format_bytes(size),
                    format_bytes(policy.max_image_bytes)
                ),
            ));
        }
        if usage.images.saturating_add(size) > policy.max_total_image_bytes {
            return Err(ResolveIssue::new(
                index,
                item,
                "IMAGE_GROUP_BUDGET_EXCEEDED",
                format!(
                    "图片 {}，加入后超过整组图片预算 {}",
                    format_bytes(size),
                    format_bytes(policy.max_total_image_bytes)
                ),
            ));
        }
    }

    let plain = match store::read_asset_plain_detailed(db, root, &item.id, "image") {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(AssetReadError::MissingRecord | AssetReadError::MissingFile)) => {
            return Err(ResolveIssue::new(
                index,
                item,
                "IMAGE_ASSET_MISSING",
                "图片资产不存在或文件已丢失",
            ));
        }
        Ok(Err(AssetReadError::ReadFailed)) => {
            return Err(ResolveIssue::new(
                index,
                item,
                "IMAGE_READ_FAILED",
                "图片文件读取失败",
            ));
        }
        Ok(Err(AssetReadError::Decrypt(e))) => {
            let code = if matches!(e, AppError::Unavailable(_)) {
                "IMAGE_KEY_UNAVAILABLE"
            } else {
                "IMAGE_DECRYPT_FAILED"
            };
            return Err(ResolveIssue::new(
                index,
                item,
                code,
                "图片解密失败，加密密钥不可用或密文校验失败",
            ));
        }
        Err(e) => {
            return Err(ResolveIssue::new(
                index,
                item,
                "IMAGE_READ_FAILED",
                format!("读取图片资产失败：{e}"),
            ));
        }
    };

    // 签名不是 PNG → IMAGE_UNSUPPORTED_FORMAT（设计 6.2）；其余头部/解码问题才是 CORRUPT。
    const PNG_SIGNATURE: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if plain.len() < 8 || plain[..8] != PNG_SIGNATURE {
        return Err(ResolveIssue::new(
            index,
            item,
            "IMAGE_UNSUPPORTED_FORMAT",
            "图片资产不是 PNG 格式，未内嵌",
        ));
    }
    let (width, height) = image::png_dimensions(&plain).map_err(|e| {
        ResolveIssue::new(
            index,
            item,
            "IMAGE_CORRUPT",
            format!("PNG 头部损坏或尺寸无效：{e}"),
        )
    })?;
    // 实际宽高与条目记录不一致：以实际为准并记诊断，不阻断（旧数据宽高可能失真）。
    if let (Some(w), Some(h)) = (item.image_width, item.image_height) {
        if w != width || h != height {
            crate::diagnostics::event(
                crate::diagnostics::DiagLevel::Info,
                "clipboard",
                "group_resolve",
                "image_dimension_mismatch",
            )
            .error_code("IMAGE_DIMENSION_MISMATCH")
            .message("图片实际宽高与条目记录不一致，已按实际宽高处理")
            .emit();
        }
    }
    if (width as u64).saturating_mul(height as u64) <= VALIDATE_MAX_PIXELS
        && plain.len() <= policy.max_image_bytes
    {
        if let Err(e) = image::decode_png_rgba(&plain) {
            return Err(ResolveIssue::new(
                index,
                item,
                "IMAGE_CORRUPT",
                format!("PNG 解码失败：{e}"),
            ));
        }
    }

    let byte_len = plain.len();
    if byte_len > policy.max_image_bytes {
        return Err(ResolveIssue::new(
            index,
            item,
            "IMAGE_TOO_LARGE",
            format!("图片 {}，超过单张预算", format_bytes(byte_len)),
        ));
    }
    if usage.images.saturating_add(byte_len) > policy.max_total_image_bytes {
        return Err(ResolveIssue::new(
            index,
            item,
            "IMAGE_GROUP_BUDGET_EXCEEDED",
            "加入后超过整组图片预算",
        ));
    }
    usage.images += byte_len;
    Ok(ResolvedContent::Image {
        bytes: plain,
        mime: "image/png",
        width,
        height,
        byte_len,
    })
}

fn files_content(item: &ClipboardItem, index: usize) -> Result<ResolvedContent, ResolveIssue> {
    let mut paths = Vec::new();
    let mut missing = 0usize;
    for p in &item.file_paths {
        if Path::new(p).is_file() {
            paths.push(PathBuf::from(p));
        } else {
            missing += 1;
        }
    }
    if paths.is_empty() {
        return Err(ResolveIssue::new(
            index,
            item,
            "FILE_MISSING",
            "原文件已不存在",
        ));
    }
    Ok(ResolvedContent::Files { paths, missing })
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
    //! 合成用例（设计 11.1）：覆盖缺资产/解密失败/超预算/HTML 降级等失败路径，
    //! 不触碰真实系统剪贴板。真机矩阵见 group-copy-paste-architecture.md 11.5。

    use super::*;
    use crate::clipboard::{CapturedContent, CapturedImage};

    struct TempRoot(PathBuf);
    impl TempRoot {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("td-resolve-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn open_db(root: &TempRoot) -> Db {
        Db::open(&root.0.join("app.db")).unwrap()
    }

    fn text_content(text: &str) -> CapturedContent {
        CapturedContent {
            kind: KIND_TEXT.into(),
            text: text.into(),
            html: String::new(),
            preview: String::new(),
            file_paths: vec![],
            image: None,
            source_app: "notepad.exe".into(),
            source_title: "记事本".into(),
            source_kind: "owner".into(),
            byte_size: 0,
        }
    }

    fn image_content(png: Vec<u8>, w: u32, h: u32) -> CapturedContent {
        CapturedContent {
            kind: KIND_IMAGE.into(),
            text: String::new(),
            html: String::new(),
            preview: String::new(),
            file_paths: vec![],
            image: Some(CapturedImage {
                png,
                width: w,
                height: h,
                rgba: vec![7u8; (w * h * 4) as usize],
            }),
            source_app: "snippingtool.exe".into(),
            source_title: "截图工具".into(),
            source_kind: "owner".into(),
            byte_size: 0,
        }
    }

    fn png_bytes(w: u32, h: u32) -> Vec<u8> {
        let rgba = vec![9u8; (w * h * 4) as usize];
        super::super::image::encode_png(&rgba, w, h).unwrap()
    }

    fn capture(db: &Db, root: &TempRoot, content: CapturedContent) -> ClipboardItem {
        super::super::store::record_capture(db, &root.0, &content, &Default::default())
            .unwrap()
            .item
    }

    fn asset_path(db: &Db, root: &TempRoot, item_id: &str) -> PathBuf {
        let rel = super::super::store::asset_rel(db, item_id, "image")
            .unwrap()
            .expect("图片资产记录必须存在");
        root.0.join(rel)
    }

    fn issue_code(item: &ResolvedItem) -> String {
        item.issue
            .as_ref()
            .expect("失败项必须携带 issue")
            .code
            .clone()
    }

    #[test]
    fn resolve_keeps_order_and_kinds_for_mixed_group() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let img = capture(&db, &root, image_content(png_bytes(20, 10), 20, 10));
        let missing = root.0.join("缺目录").join("不存在.txt");
        let existing = root.0.join("存在.txt");
        std::fs::write(&existing, b"x").unwrap();
        let files = capture(
            &db,
            &root,
            CapturedContent {
                kind: KIND_FILES.into(),
                file_paths: vec![
                    missing.to_string_lossy().into_owned(),
                    existing.to_string_lossy().into_owned(),
                ],
                ..text_content("")
            },
        );
        let text = capture(&db, &root, text_content("第一段"));
        let url = capture(&db, &root, {
            let mut c = text_content("https://example.com");
            c.kind = KIND_URL.into();
            c
        });

        let items = vec![text, img, url, files];
        let group = resolve_group(&db, &root.0, "g1", &items, ResolvePolicy::MANUAL_COPY);
        assert!(group.issues.is_empty(), "{:?}", group.issues);
        assert!(group.stats.order_preserved);
        assert_eq!(
            group
                .items
                .iter()
                .map(|i| i.kind.as_str())
                .collect::<Vec<_>>(),
            vec![KIND_TEXT, KIND_IMAGE, KIND_URL, KIND_FILES]
        );
        for (i, item) in group.items.iter().enumerate() {
            assert_eq!(item.index, i, "index 必须是原始下标");
            assert!(item.content.is_some(), "第 {i} 项不应失败");
        }
        assert_eq!(group.stats.image_ok, 1);
        assert_eq!(group.stats.image_failed, 0);
        assert!(group.stats.image_bytes > 0);
        // 文件条目只保留真实存在的路径
        match group.items[3].content.as_ref().unwrap() {
            ResolvedContent::Files { paths, missing, .. } => {
                assert_eq!(paths.len(), 1);
                assert_eq!(*missing, 1);
            }
            other => panic!("files 条目解析错误：{}", group.items[3].kind),
        }
    }

    #[test]
    fn missing_asset_record_reports_image_asset_missing() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let img = capture(&db, &root, image_content(png_bytes(20, 10), 20, 10));
        db.with_conn(|c| {
            c.execute("DELETE FROM clipboard_assets WHERE item_id = ?1", [&img.id])?;
            Ok(())
        })
        .unwrap();
        let group = resolve_group(&db, &root.0, "g", &[img], ResolvePolicy::MANUAL_COPY);
        assert_eq!(issue_code(&group.items[0]), "IMAGE_ASSET_MISSING");
        assert!(group.items[0].content.is_none());
        assert_eq!(group.stats.image_failed, 1);
    }

    #[test]
    fn missing_asset_file_reports_image_asset_missing() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let img = capture(&db, &root, image_content(png_bytes(20, 10), 20, 10));
        std::fs::remove_file(asset_path(&db, &root, &img.id)).unwrap();
        let group = resolve_group(&db, &root.0, "g", &[img], ResolvePolicy::MANUAL_COPY);
        assert_eq!(issue_code(&group.items[0]), "IMAGE_ASSET_MISSING");
    }

    #[test]
    fn corrupt_png_reports_image_corrupt() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let img = capture(&db, &root, image_content(png_bytes(20, 10), 20, 10));
        // 保留合法签名 + IHDR，砍掉像素数据：尺寸可读但解码必然失败。
        let png = png_bytes(20, 10);
        std::fs::write(asset_path(&db, &root, &img.id), &png[..24]).unwrap();
        let group = resolve_group(&db, &root.0, "g", &[img], ResolvePolicy::MANUAL_COPY);
        assert_eq!(issue_code(&group.items[0]), "IMAGE_CORRUPT");
    }

    #[test]
    fn non_png_signature_reports_unsupported_format() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let img = capture(&db, &root, image_content(png_bytes(20, 10), 20, 10));
        std::fs::write(asset_path(&db, &root, &img.id), b"GIF89a-not-a-png").unwrap();
        let group = resolve_group(&db, &root.0, "g", &[img], ResolvePolicy::MANUAL_COPY);
        assert_eq!(issue_code(&group.items[0]), "IMAGE_UNSUPPORTED_FORMAT");
    }

    #[test]
    fn decrypt_failure_is_fail_closed_with_decrypt_code() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let img = capture(&db, &root, image_content(png_bytes(20, 10), 20, 10));
        // 带 TDCLB1 魔数的伪密文：密钥不可用 → KEY_UNAVAILABLE；密钥可用但校验失败 → DECRYPT_FAILED。
        // 两种结果都必须 fail-closed，绝不能把密文当图片内嵌。
        let mut fake = b"TDCLB1\x00".to_vec();
        fake.extend_from_slice(&[0u8; 52]);
        std::fs::write(asset_path(&db, &root, &img.id), &fake).unwrap();
        let group = resolve_group(&db, &root.0, "g", &[img], ResolvePolicy::MANUAL_COPY);
        let code = issue_code(&group.items[0]);
        assert!(
            code == "IMAGE_KEY_UNAVAILABLE" || code == "IMAGE_DECRYPT_FAILED",
            "解密路径必须产出解密类错误码，实际 {code}"
        );
        assert!(group.items[0].content.is_none());
    }

    #[test]
    fn single_image_over_budget_reports_too_large_without_reading() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let mut img = capture(&db, &root, image_content(png_bytes(20, 10), 20, 10));
        // 资产本身完好；把条目记录的字节数抬到单张预算之上，验证预算闸门先于读取。
        img.byte_size = (EMBED_MAX_IMAGE_BYTES + 1) as i64;
        let group = resolve_group(&db, &root.0, "g", &[img], ResolvePolicy::MANUAL_COPY);
        assert_eq!(issue_code(&group.items[0]), "IMAGE_TOO_LARGE");
    }

    #[test]
    fn group_image_budget_exceeded_marks_later_images() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let a = capture(&db, &root, image_content(png_bytes(40, 30), 40, 30));
        let b = capture(&db, &root, image_content(png_bytes(40, 30), 40, 30));
        // 整组预算压到 1.5 张：第一张通过，第二张按顺序超限，不重排。
        let mut policy = ResolvePolicy::MANUAL_COPY;
        policy.max_total_image_bytes = png_bytes(40, 30).len() * 3 / 2;
        let group = resolve_group(&db, &root.0, "g", &[a, b], policy);
        assert!(group.items[0].content.is_some(), "第一张必须成功");
        assert_eq!(issue_code(&group.items[1]), "IMAGE_GROUP_BUDGET_EXCEEDED");
        assert_eq!(group.stats.image_ok, 1);
        assert_eq!(group.stats.image_failed, 1);
    }

    #[test]
    fn empty_group_reports_group_empty() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let group = resolve_group(&db, &root.0, "g", &[], ResolvePolicy::MANUAL_COPY);
        assert_eq!(group.issues[0].code, "GROUP_EMPTY");
    }

    #[test]
    fn items_beyond_limit_report_group_too_large() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let a = capture(&db, &root, text_content("一"));
        let b = capture(&db, &root, text_content("二"));
        let c = capture(&db, &root, text_content("三"));
        let mut policy = ResolvePolicy::MANUAL_COPY;
        policy.max_items = 2;
        let group = resolve_group(&db, &root.0, "g", &[a, b, c], policy);
        assert_eq!(group.issues[0].code, "GROUP_TOO_LARGE");
        assert!(group.items[0].content.is_some());
        assert!(group.items[1].content.is_some());
        assert_eq!(issue_code(&group.items[2]), "GROUP_TOO_LARGE");
        assert!(group.items[2].content.is_none());
    }

    #[test]
    fn oversized_html_downgrades_to_text_with_downgraded_mark() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let mut policy = ResolvePolicy::MANUAL_COPY;
        policy.max_html_bytes = 16;
        let html_item = capture(
            &db,
            &root,
            CapturedContent {
                kind: KIND_HTML.into(),
                text: "富文本兜底文字".into(),
                html: "<p>很长很长超出单条预算的富文本内容</p>".repeat(3),
                ..text_content("")
            },
        );
        let group = resolve_group(&db, &root.0, "g", &[html_item], policy);
        let item = &group.items[0];
        assert!(item.content.is_some());
        match item.content.as_ref().unwrap() {
            ResolvedContent::Html {
                html, downgraded, ..
            } => {
                assert!(html.is_empty(), "超预算 HTML 必须降级为空");
                assert!(*downgraded, "必须标记降级，供适配器报告");
            }
            other => panic!("HTML 条目解析错误：{}", item.kind),
        }
    }

    #[test]
    fn empty_text_reports_content_empty() {
        let root = TempRoot::new();
        let db = open_db(&root);
        let mut item = capture(&db, &root, text_content("稍后清空"));
        db.with_conn(|c| {
            c.execute(
                "UPDATE clipboard_items SET text = '' WHERE id = ?1",
                [&item.id],
            )?;
            Ok(())
        })
        .unwrap();
        item.text = String::new();
        let group = resolve_group(&db, &root.0, "g", &[item], ResolvePolicy::MANUAL_COPY);
        assert_eq!(issue_code(&group.items[0]), "CONTENT_EMPTY");
    }

    #[test]
    fn embed_budget_constants_match_design() {
        assert_eq!(EMBED_MAX_IMAGE_BYTES, 8 * 1024 * 1024);
        assert_eq!(EMBED_MAX_TOTAL_IMAGE_BYTES, 12 * 1024 * 1024);
        assert_eq!(EMBED_MAX_GROUP_ITEMS, 300);
        assert_eq!(EMBED_MAX_TOTAL_TEXT_BYTES, 4 * 1024 * 1024);
        assert_eq!(EMBED_MAX_TOTAL_HTML_BYTES, 8 * 1024 * 1024);
        assert_eq!(EMBED_MAX_CF_HTML_BYTES, 24 * 1024 * 1024);
    }
}
