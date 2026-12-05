//! 外部 MCP 管理：dpapi 领域。
//! 由 `external_mcp/mod.rs` 汇总；跨领域共享项见父模块。

use super::*;

// ── DPAPI ─────────────────────────────────────────────────────────

#[cfg(windows)]
pub(crate) fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptProtectData, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB {
        cbData: plain.len() as u32,
        pbData: plain.as_ptr() as *mut u8,
    };
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &input,
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            &mut out,
        )
    };
    if ok == 0 {
        return Err("DPAPI 加密失败，未保存环境变量".into());
    }
    let bytes = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
    unsafe {
        LocalFree(out.pbData as _);
    }
    Ok(bytes)
}

#[cfg(windows)]
pub(crate) fn dpapi_unprotect(protected: &[u8]) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{CryptUnprotectData, CRYPT_INTEGER_BLOB};
    let input = CRYPT_INTEGER_BLOB {
        cbData: protected.len() as u32,
        pbData: protected.as_ptr() as *mut u8,
    };
    let mut out = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        CryptUnprotectData(
            &input,
            std::ptr::null_mut(),
            std::ptr::null(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            &mut out,
        )
    };
    if ok == 0 {
        return Err("无法解密已保存的环境变量（可能由其他 Windows 用户或另一台机器写入）".into());
    }
    let bytes = unsafe { std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec() };
    unsafe {
        LocalFree(out.pbData as _);
    }
    Ok(bytes)
}

#[cfg(not(windows))]
pub(crate) fn dpapi_protect(_plain: &[u8]) -> Result<Vec<u8>, String> {
    Err("外部 MCP 环境变量加密仅支持 Windows".into())
}

#[cfg(not(windows))]
pub(crate) fn dpapi_unprotect(_protected: &[u8]) -> Result<Vec<u8>, String> {
    Err("外部 MCP 环境变量加密仅支持 Windows".into())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct StoredEnv {
    key: String,
    /// `dpapi:<base64>`；保留字段名 value 以便旧数据迁移时识别。
    value: String,
}

pub(crate) fn encode_env(pairs: Vec<(String, String)>) -> AppResult<String> {
    use base64::Engine as _;
    let mut out = Vec::new();
    for (key, value) in pairs {
        if value.is_empty() {
            out.push(StoredEnv {
                key,
                value: String::new(),
            });
            continue;
        }
        let protected = dpapi_protect(value.as_bytes()).map_err(AppError::Validation)?;
        out.push(StoredEnv {
            key,
            value: format!(
                "dpapi:{}",
                base64::engine::general_purpose::STANDARD.encode(protected)
            ),
        });
    }
    Ok(serde_json::to_string(&out)?)
}

pub(crate) fn decode_env(raw: &str) -> AppResult<Vec<(String, String)>> {
    let stored: Vec<StoredEnv> = serde_json::from_str(raw).unwrap_or_default();
    let mut out = Vec::new();
    for item in stored {
        let Some(b64) = item.value.strip_prefix("dpapi:") else {
            if item.value.is_empty() {
                out.push((item.key, String::new()));
                continue;
            }
            return Err(AppError::Validation(format!(
                "环境变量 {} 不是受支持的加密格式，请重新保存该 Server",
                item.key
            )));
        };
        use base64::Engine as _;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|_| AppError::Validation(format!("环境变量 {} 密文损坏", item.key)))?;
        let plain = dpapi_unprotect(&bytes).map_err(AppError::Validation)?;
        let value = String::from_utf8(plain)
            .map_err(|_| AppError::Validation(format!("环境变量 {} 不是 UTF-8 文本", item.key)))?;
        out.push((item.key, value));
    }
    Ok(out)
}

pub(crate) fn mask_env(raw: &str) -> Vec<EnvEntryInfo> {
    let stored: Vec<StoredEnv> = serde_json::from_str(raw).unwrap_or_default();
    stored
        .into_iter()
        .map(|item| EnvEntryInfo {
            has_value: !item.value.is_empty(),
            key: item.key,
        })
        .collect()
}

pub(crate) fn check_env_key(key: &str) -> AppResult<String> {
    let key = key.trim();
    if key.is_empty() || key.len() > 64 {
        return Err(AppError::Validation("环境变量名长度必须为 1~64".into()));
    }
    let mut chars = key.chars();
    let first = chars.next().unwrap();
    if !(first.is_ascii_alphabetic() || first == '_')
        || !chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
    {
        return Err(AppError::Validation(format!(
            "环境变量名非法: {key}（只允许字母/数字/下划线，且不以数字开头）"
        )));
    }
    Ok(key.to_string())
}
