//! 扩展名、来源读取与分块工具。

use super::*;

// ── 工具函数 ───────────────────────────────────────────────────────

pub fn like_pattern(q: &str) -> String {
    format!(
        "%{}%",
        q.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    )
}

pub fn normalize_kind(raw: &str) -> AppResult<&'static str> {
    match raw.trim() {
        "" | "personal" => Ok("personal"),
        "project" => Ok("project"),
        "workspace" => Ok("workspace"),
        other => Err(AppError::Validation(format!(
            "知识库类型非法: {other}（允许 personal|project|workspace）"
        ))),
    }
}

pub fn normalize_source_kind(raw: &str) -> AppResult<&'static str> {
    match raw.trim() {
        "file" => Ok("file"),
        "folder" => Ok("folder"),
        "note" => Ok("note"),
        "capture" => Ok("capture"),
        "text" => Ok("text"),
        other => Err(AppError::Validation(format!(
            "来源类型非法: {other}（允许 file|folder|note|capture|text）"
        ))),
    }
}

pub fn normalize_mode(raw: &str) -> AppResult<&'static str> {
    match raw.trim() {
        "reference" => Ok("reference"),
        "imported" | "import" => Ok("imported"),
        other => Err(AppError::Validation(format!(
            "导入模式非法: {other}（允许 reference|imported）"
        ))),
    }
}

/// 允许作为文本索引的扩展名（大小写不敏感）。
pub fn supported_extension(ext: &str) -> bool {
    matches!(
        ext,
        "md" | "markdown"
            | "txt"
            | "text"
            | "log"
            | "csv"
            | "tsv"
            | "json"
            | "jsonl"
            | "xml"
            | "yaml"
            | "yml"
            | "toml"
            | "ini"
            | "cfg"
            | "conf"
            | "rst"
            | "adoc"
            | "html"
            | "htm"
            | "css"
            | "js"
            | "jsx"
            | "ts"
            | "tsx"
            | "py"
            | "rs"
            | "go"
            | "java"
            | "kt"
            | "c"
            | "h"
            | "cpp"
            | "hpp"
            | "cs"
            | "sh"
            | "ps1"
            | "bat"
            | "sql"
            | "vue"
            | "svelte"
    )
}

pub fn mime_for(ext: &str) -> &'static str {
    match ext {
        "md" | "markdown" => "text/markdown",
        "html" | "htm" => "text/html",
        "json" | "jsonl" => "application/json",
        "csv" | "tsv" => "text/csv",
        "xml" => "application/xml",
        "yaml" | "yml" => "application/yaml",
        _ => "text/plain",
    }
}

pub fn strip_html(input: &str) -> String {
    // 只做保守的标签剥离：不是 HTML 渲染器，脚本内容也必须保留为纯文本/被移除。
    let script = regex::Regex::new(r"(?is)<(script|style)[^>]*>.*?</(script|style)>").unwrap();
    let tags = regex::Regex::new(r"(?s)<[^>]+>").unwrap();
    let text = script.replace_all(input, " ");
    let text = tags.replace_all(&text, " ");
    text.replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

/// 读取来源失败的诊断码。状态枚举保持 `pending|indexed|failed` 不变，
/// 具体原因写入 `knowledge_documents.error` 前缀，兼容旧数据。
#[derive(Debug, Clone)]
pub struct SourceReadFailure {
    code: &'static str,
    message: String,
}

impl SourceReadFailure {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub(crate) fn tagged(&self) -> String {
        format!("[{}] {}", self.code, self.message)
    }

    pub(super) fn code(&self) -> &'static str {
        self.code
    }
}

pub fn classify_io(path: &Path, action: &str, error: std::io::Error) -> SourceReadFailure {
    let code = match error.kind() {
        std::io::ErrorKind::NotFound => "source_missing",
        std::io::ErrorKind::PermissionDenied => "source_unreadable",
        _ => "source_unreadable",
    };
    SourceReadFailure::new(code, format!("{action}失败: {}（{error}）", path.display()))
}

/// 读取文本文件（≤2 MiB）。支持 UTF-8 与带 BOM 的 UTF-16；其它编码明确拒绝。
pub fn read_text_file_detailed(path: &Path) -> Result<(String, String), SourceReadFailure> {
    let meta = std::fs::metadata(path).map_err(|e| classify_io(path, "读取文件信息", e))?;
    if !meta.is_file() {
        return Err(SourceReadFailure::new(
            "source_invalid",
            format!("不是普通文件: {}", path.display()),
        ));
    }
    if meta.len() as usize > MAX_DOCUMENT_BYTES {
        return Err(SourceReadFailure::new(
            "source_too_large",
            format!(
                "文件超过 {} MiB，未索引: {}",
                MAX_DOCUMENT_BYTES / 1024 / 1024,
                path.display()
            ),
        ));
    }
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if !supported_extension(&ext) {
        return Err(SourceReadFailure::new(
            "source_unsupported",
            format!(
                "暂不支持解析 .{ext} 文件；支持 Markdown/TXT/HTML/JSON/代码等纯文本格式，PDF/DOCX 请先转为文本"
            ),
        ));
    }
    // 打开后仍按上限读取，防止 metadata 检查之后文件增长导致无界分配。
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(|e| classify_io(path, "读取文件", e))?;
    let mut bytes = Vec::new();
    file.take(MAX_DOCUMENT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| classify_io(path, "读取文件", e))?;
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Err(SourceReadFailure::new(
            "source_too_large",
            "文件超过知识文档大小上限",
        ));
    }
    if (bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]))
        && bytes.len() % 2 != 0
    {
        return Err(SourceReadFailure::new(
            "source_unreadable",
            "UTF-16 文件字节长度非法",
        ));
    }
    let text = if bytes.starts_with(&[0xFF, 0xFE]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16(&units).map_err(|_| {
            SourceReadFailure::new("source_unreadable", "UTF-16 LE 文件解码失败".to_string())
        })?
    } else if bytes.starts_with(&[0xFE, 0xFF]) {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16(&units).map_err(|_| {
            SourceReadFailure::new("source_unreadable", "UTF-16 BE 文件解码失败".to_string())
        })?
    } else {
        match String::from_utf8(bytes) {
            Ok(text) => text,
            Err(_) => {
                return Err(SourceReadFailure::new(
                    "source_unreadable",
                    "文件不是 UTF-8/UTF-16 文本，未索引（可先转为 UTF-8）",
                ))
            }
        }
    };
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(&text).to_string();
    let text = if matches!(ext.as_str(), "html" | "htm") {
        strip_html(&text)
    } else {
        text
    };
    Ok((cap_content(text), mime_for(&ext).to_string()))
}

pub fn read_text_file(path: &Path) -> AppResult<(String, String)> {
    read_text_file_detailed(path).map_err(|failure| AppError::Validation(failure.tagged()))
}

/// 纯文本按原始 UTF-8 字节数校验；尺寸内仍去除首尾空白后写入和查重。
pub fn validate_text_content(raw: &str) -> AppResult<&str> {
    if raw.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::Validation(format!(
            "正文超过 {MAX_DOCUMENT_BYTES} UTF-8 字节上限"
        )));
    }
    let content = raw.trim();
    if content.is_empty() {
        return Err(AppError::Validation("正文不能为空".into()));
    }
    Ok(content)
}

/// 按字节上限截断，保证字符边界。
pub fn cap_content(mut text: String) -> String {
    if text.len() <= MAX_DOCUMENT_BYTES {
        return text;
    }
    let mut end = MAX_DOCUMENT_BYTES;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    text
}

/// 按字符切块；返回 (起始字符偏移, 分块文本)。
pub fn chunk_text(content: &str) -> Vec<(usize, String)> {
    let chars: Vec<char> = content.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut start = 0usize;
    let step = CHUNK_CHARS.saturating_sub(CHUNK_OVERLAP).max(1);
    while start < chars.len() {
        let end = (start + CHUNK_CHARS).min(chars.len());
        let chunk: String = chars[start..end].iter().collect();
        out.push((start, chunk));
        if end == chars.len() {
            break;
        }
        start += step;
    }
    out
}
