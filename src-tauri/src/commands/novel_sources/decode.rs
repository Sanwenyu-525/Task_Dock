//! 严格解码：BOM 驱动 UTF-8 / UTF-16 LE / UTF-16 BE，非法字节直接拒绝。
//!
//! 绝不使用 lossy 解码：导入正文与哈希必须一一对应，`U+FFFD` 会永久污染正文，
//! 且同一段非法字节的 lossy 哈希与合法编码不同（Phase 0 探针实测）。

use crate::commands::project_workspace::content_sha256;
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone)]
pub struct DecodedSource {
    pub text: String,
    pub encoding: &'static str,
    pub has_bom: bool,
    pub byte_len: usize,
}

pub fn decode_source(bytes: &[u8]) -> AppResult<DecodedSource> {
    let (body, encoding, has_bom) = if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        (rest, "UTF-8", true)
    } else if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        (rest, "UTF-16LE", true)
    } else if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        (rest, "UTF-16BE", true)
    } else {
        (bytes, "UTF-8", false)
    };

    let text = match encoding {
        "UTF-8" => String::from_utf8(body.to_vec()).map_err(|_| {
            AppError::Validation("source_encoding_invalid: 文件不是合法 UTF-8".into())
        })?,
        "UTF-16LE" | "UTF-16BE" => {
            if body.len() % 2 != 0 {
                return Err(AppError::Validation(
                    "source_encoding_invalid: UTF-16 字节长度不是偶数".into(),
                ));
            }
            let units: Vec<u16> = body
                .chunks_exact(2)
                .map(|pair| {
                    if encoding == "UTF-16LE" {
                        u16::from_le_bytes([pair[0], pair[1]])
                    } else {
                        u16::from_be_bytes([pair[0], pair[1]])
                    }
                })
                .collect();
            String::from_utf16(&units).map_err(|_| {
                AppError::Validation("source_encoding_invalid: UTF-16 含未配对代理项".into())
            })?
        }
        _ => unreachable!(),
    };

    if text.contains('\0') {
        return Err(AppError::Validation(
            "source_binary_nul: 文件含 NUL 字节，拒绝按文本导入".into(),
        ));
    }

    Ok(DecodedSource {
        text,
        encoding,
        has_bom,
        byte_len: bytes.len(),
    })
}

pub fn hash_text(text: &str) -> String {
    content_sha256(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "第一章 雪夜\n\n沈砚推门而入。\n";

    fn utf16_bytes(text: &str, little_endian: bool) -> Vec<u8> {
        let mut out = Vec::new();
        for unit in text.encode_utf16() {
            if little_endian {
                out.extend_from_slice(&unit.to_le_bytes());
            } else {
                out.extend_from_slice(&unit.to_be_bytes());
            }
        }
        out
    }

    #[test]
    fn four_encodings_produce_same_hash() {
        let mut utf8_bom = vec![0xEF, 0xBB, 0xBF];
        utf8_bom.extend_from_slice(SAMPLE.as_bytes());
        let mut le = vec![0xFF, 0xFE];
        le.extend_from_slice(&utf16_bytes(SAMPLE, true));
        let mut be = vec![0xFE, 0xFF];
        be.extend_from_slice(&utf16_bytes(SAMPLE, false));

        let variants = [SAMPLE.as_bytes().to_vec(), utf8_bom, le, be];
        let hashes: Vec<String> = variants
            .iter()
            .map(|bytes| hash_text(&decode_source(bytes).unwrap().text))
            .collect();
        assert!(hashes.windows(2).all(|pair| pair[0] == pair[1]));
        assert_eq!(decode_source(&variants[1]).unwrap().encoding, "UTF-8");
        assert_eq!(decode_source(&variants[2]).unwrap().encoding, "UTF-16LE");
        assert_eq!(decode_source(&variants[3]).unwrap().encoding, "UTF-16BE");
    }

    #[test]
    fn invalid_bytes_are_rejected_not_lossy() {
        assert!(decode_source(&[0x61, 0x62, 0xFF]).is_err());
        assert!(decode_source(b"abc\0def").is_err());
        let mut odd = vec![0xFF, 0xFE, 0x41];
        assert!(decode_source(&odd).is_err());
        odd.push(0x00);
        assert!(decode_source(&odd).is_ok());
    }
}
