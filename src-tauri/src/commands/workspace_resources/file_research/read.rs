use super::*;
use crate::file_workspace::{ensure_not_protected, validate_abs_path};
use std::{fs::File, io::Read};

pub(super) fn checked_path(
    link: &WorkspaceResourceLink,
    protected: &[PathBuf],
) -> AppResult<PathBuf> {
    let path = validate_abs_path(&link.target)?;
    ensure_not_protected(&path, protected)?;
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    if !matches!(
        extension.to_ascii_lowercase().as_str(),
        "txt" | "md" | "markdown"
    ) {
        return Err(AppError::Validation(
            "调研摘录目前支持 TXT 和 Markdown 文件".into(),
        ));
    }
    Ok(path)
}

pub(super) fn preview(
    link: &WorkspaceResourceLink,
    protected: &[PathBuf],
) -> AppResult<FileResearchPreview> {
    let path = checked_path(link, protected)?;
    let mut file = File::open(&path)?;
    if !file.metadata()?.is_file() {
        return Err(AppError::Validation(
            "请选择单个文本文件进行调研摘录".into(),
        ));
    }
    let mut bytes = Vec::with_capacity(PREVIEW_BYTES + 1);
    file.by_ref()
        .take((PREVIEW_BYTES + 1) as u64)
        .read_to_end(&mut bytes)?;
    let truncated = bytes.len() > PREVIEW_BYTES;
    bytes.truncate(PREVIEW_BYTES);
    let text = decode(&bytes, truncated)?
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let title = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("本地调研资料")
        .to_string();
    Ok(FileResearchPreview {
        title,
        sha256: content_sha256(&text),
        text,
        truncated,
    })
}

fn decode(bytes: &[u8], truncated: bool) -> AppResult<String> {
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        let little_endian = bytes[0] == 0xff;
        let body = &bytes[2..];
        if !truncated && body.len() % 2 != 0 {
            return Err(invalid_encoding());
        }
        let mut units: Vec<u16> = body
            .chunks_exact(2)
            .map(|pair| {
                if little_endian {
                    u16::from_le_bytes([pair[0], pair[1]])
                } else {
                    u16::from_be_bytes([pair[0], pair[1]])
                }
            })
            .collect();
        if truncated
            && units
                .last()
                .is_some_and(|unit| (0xd800..=0xdbff).contains(unit))
        {
            units.pop();
        }
        let text = String::from_utf16(&units).map_err(|_| invalid_encoding())?;
        return reject_nul(text);
    }
    let body = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes);
    let text = match std::str::from_utf8(body) {
        Ok(text) => text,
        Err(error) if truncated && error.error_len().is_none() => {
            std::str::from_utf8(&body[..error.valid_up_to()]).map_err(|_| invalid_encoding())?
        }
        Err(_) => return Err(invalid_encoding()),
    };
    reject_nul(text.to_string())
}

fn invalid_encoding() -> AppError {
    AppError::Validation("文件编码不完整或含损坏字符，请先另存为有效的 UTF-8 或 UTF-16 文本".into())
}

fn reject_nul(text: String) -> AppResult<String> {
    if text.contains('\0') {
        return Err(AppError::Validation(
            "文件含空字符，无法作为文本调研资料".into(),
        ));
    }
    Ok(text)
}
