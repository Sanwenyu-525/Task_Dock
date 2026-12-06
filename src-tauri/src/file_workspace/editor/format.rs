//! 编辑器格式白名单及无损编码准入；与 previewKind 的显式文本名单对齐。

use std::path::Path;

use super::EditorFileKind;
use crate::error::{AppError, AppResult};

pub(super) fn kind_for_path(path: &Path) -> AppResult<EditorFileKind> {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let ext = name.rsplit_once('.').map(|(_, ext)| ext).unwrap_or("");
    if ext == "docx" {
        return Ok(EditorFileKind::Docx);
    }
    if matches!(name.as_str(), "readme" | "license" | "makefile")
        || matches!(
            ext,
            "txt"
                | "text"
                | "md"
                | "markdown"
                | "json"
                | "jsonc"
                | "json5"
                | "csv"
                | "tsv"
                | "log"
                | "nfo"
                | "yaml"
                | "yml"
                | "toml"
                | "xml"
                | "html"
                | "htm"
                | "css"
                | "js"
                | "mjs"
                | "cjs"
                | "ts"
                | "jsx"
                | "tsx"
                | "py"
                | "rs"
                | "sql"
                | "ini"
                | "cfg"
                | "conf"
                | "properties"
                | "dart"
                | "kts"
                | "sh"
                | "zsh"
                | "bat"
                | "cmd"
                | "ps1"
                | "c"
                | "h"
                | "cpp"
                | "hpp"
                | "java"
                | "go"
                | "env"
                | "gitignore"
        )
    {
        return Ok(EditorFileKind::Text);
    }
    Err(AppError::Validation(
        "该文件类型不支持内置编辑，请使用外部编辑器".into(),
    ))
}

pub(super) fn validate_bytes(kind: EditorFileKind, bytes: &[u8]) -> AppResult<()> {
    let valid = match kind {
        EditorFileKind::Text => valid_text(bytes),
        EditorFileKind::Docx => valid_docx_directory(bytes),
    };
    if valid {
        Ok(())
    } else {
        Err(AppError::Validation(
            match kind {
                EditorFileKind::Text => {
                    "文件不是完整有效的 UTF-8 或带 BOM 的 UTF-16 文本，请使用外部编辑器"
                }
                EditorFileKind::Docx => "文件不是受支持的完整 DOCX 文档，请使用外部编辑器",
            }
            .into(),
        ))
    }
}

fn valid_text(bytes: &[u8]) -> bool {
    let little = bytes.starts_with(&[0xff, 0xfe]);
    if little || bytes.starts_with(&[0xfe, 0xff]) {
        let body = &bytes[2..];
        if body.len() % 2 != 0 {
            return false;
        }
        let units = body.chunks_exact(2).map(|pair| {
            if little {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        });
        return char::decode_utf16(units).all(|value| value.is_ok_and(|ch| ch != '\0'));
    }
    !bytes.contains(&0) && std::str::from_utf8(bytes).is_ok()
}

fn u16_at(bytes: &[u8], offset: usize) -> Option<usize> {
    Some(u16::from_le_bytes(bytes.get(offset..offset + 2)?.try_into().ok()?) as usize)
}

fn u32_at(bytes: &[u8], offset: usize) -> Option<usize> {
    Some(u32::from_le_bytes(bytes.get(offset..offset + 4)?.try_into().ok()?) as usize)
}

// 不解压，不执行宏；只核对有界 ZIP 中央目录及 DOCX 必需条目。
// 内容转换和压缩膨胀限制仍由前端 Office 解析器负责。
fn valid_docx_directory(bytes: &[u8]) -> bool {
    let Some(end) = (bytes.len().saturating_sub(65_557)..bytes.len().saturating_sub(21))
        .rev()
        .find(|&offset| bytes.get(offset..offset + 4) == Some(b"PK\x05\x06"))
    else {
        return false;
    };
    if u16_at(bytes, end + 4) != Some(0)
        || u16_at(bytes, end + 6) != Some(0)
        || u16_at(bytes, end + 20).map(|size| end + 22 + size) != Some(bytes.len())
    {
        return false;
    }
    let (Some(count), Some(size), Some(mut offset)) = (
        u16_at(bytes, end + 10),
        u32_at(bytes, end + 12),
        u32_at(bytes, end + 16),
    ) else {
        return false;
    };
    if count == 0
        || count > 4096
        || size > 4 * 1024 * 1024
        || offset.checked_add(size) != Some(end)
        || u16_at(bytes, end + 8) != Some(count)
    {
        return false;
    }
    let mut document = false;
    let mut content_types = false;
    let directory_start = offset;
    for _ in 0..count {
        if bytes.get(offset..offset + 4) != Some(b"PK\x01\x02") {
            return false;
        }
        let (Some(name_len), Some(extra_len), Some(comment_len), Some(flags), Some(local)) = (
            u16_at(bytes, offset + 28),
            u16_at(bytes, offset + 30),
            u16_at(bytes, offset + 32),
            u16_at(bytes, offset + 8),
            u32_at(bytes, offset + 42),
        ) else {
            return false;
        };
        if flags & (1 | 64) != 0 || bytes.get(local..local + 4) != Some(b"PK\x03\x04") {
            return false;
        }
        let name = bytes.get(offset + 46..offset + 46 + name_len);
        let (Some(local_name_len), Some(local_extra_len), Some(compressed), Some(method)) = (
            u16_at(bytes, local + 26),
            u16_at(bytes, local + 28),
            u32_at(bytes, offset + 20),
            u16_at(bytes, offset + 10),
        ) else {
            return false;
        };
        let body = local + 30 + local_name_len + local_extra_len;
        if !matches!(method, 0 | 8)
            || u16_at(bytes, local + 6) != Some(flags)
            || u16_at(bytes, local + 8) != Some(method)
            || bytes.get(local + 30..local + 30 + local_name_len) != name
            || body
                .checked_add(compressed)
                .is_none_or(|end| end > directory_start)
        {
            return false;
        }
        document |= name == Some(b"word/document.xml");
        content_types |= name == Some(b"[Content_Types].xml");
        offset += 46 + name_len + extra_len + comment_len;
        if offset > end {
            return false;
        }
    }
    offset == end && document && content_types
}
