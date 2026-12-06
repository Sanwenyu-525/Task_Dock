//! 受管资料组件路径与本地源/目标保护。

use super::{invalid, MAX_DEPTH, MAX_PATH_BYTES};
use crate::error::AppResult;
use std::fs::{File, Metadata, OpenOptions};
use std::path::{Component, Path, PathBuf};

pub(super) fn component_ok(value: &str) -> bool {
    if value.is_empty()
        || value == "."
        || value == ".."
        || value.encode_utf16().count() > 255
        || value.ends_with(['.', ' '])
        || value
            .chars()
            .any(|ch| ch.is_control() || "/\\:*?\"<>|".contains(ch))
    {
        return false;
    }
    let stem = value
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end_matches(' ')
        .to_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") {
        return false;
    }
    for prefix in ["COM", "LPT"] {
        if stem.strip_prefix(prefix).is_some_and(|tail| {
            matches!(
                tail,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        }) {
            return false;
        }
    }
    true
}

/// 独立的组件路径校验；可供asset读取白名单、恢复plan与可信根检查复用。
pub(crate) fn validate_capability_asset_rel(rel: &str) -> AppResult<PathBuf> {
    if rel.len() > MAX_PATH_BYTES || rel.contains('\\') {
        return Err(invalid("受管资料资产路径过长或含反斜杠"));
    }
    let parts: Vec<_> = rel.split('/').collect();
    if parts.len() < 3
        || parts.iter().any(|part| !component_ok(part))
        || (parts[0] != "knowledge" && parts[0] != "skills")
        || (parts[0] == "knowledge" && parts.len() != 3)
        || (parts[0] == "skills" && parts.len() > MAX_DEPTH + 3)
    {
        return Err(invalid("受管资料资产路径非法"));
    }
    Ok(parts.iter().collect())
}

pub(super) fn is_link(meta: &Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}

/// 检查data_dir及已存在的每级组件；不存在的后缀可由恢复流程创建。
/// 这是即时校验，调用方仍须在真正提交文件前重验，不是持久目录锁。
pub(crate) fn ensure_capability_destination(data_dir: &Path, rel: &str) -> AppResult<PathBuf> {
    if !data_dir.is_absolute() {
        return Err(invalid("应用数据目录必须是绝对路径"));
    }
    let relative = validate_capability_asset_rel(rel)?;
    let mut current = data_dir.to_path_buf();
    for part in std::iter::once(None).chain(relative.components().map(Some)) {
        if let Some(Component::Normal(name)) = part {
            current.push(name);
        }
        match std::fs::symlink_metadata(&current) {
            Ok(meta) if is_link(&meta) => {
                return Err(invalid("受管资料路径包含符号链接或reparse point"))
            }
            Ok(meta) if current != data_dir.join(&relative) && !meta.is_dir() => {
                return Err(invalid("受管资料父路径不是目录"))
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(error.into()),
        }
    }
    Ok(data_dir.join(relative))
}

pub(super) fn path_spelling(path: &Path) -> String {
    let mut value = path.to_string_lossy().replace('\\', "/");
    if let Some(rest) = value.strip_prefix("//?/") {
        value = rest.to_string();
    }
    if let Some(rest) = value.strip_prefix("UNC/") {
        value = format!("//{rest}");
    }
    value.trim_end_matches('/').to_string()
}

pub(super) fn path_key(path: &Path) -> String {
    let value = path_spelling(path);
    if cfg!(windows) {
        value.to_uppercase()
    } else {
        value
    }
}

/// 只提取旧设备登记路径中skills的直接子目录；不访问源机绝对路径。
pub(crate) fn imported_skill_basename(source_path: &str) -> AppResult<String> {
    if source_path.chars().any(char::is_control) {
        return Err(invalid("Skill登记路径非法"));
    }
    let normalized = source_path.replace('\\', "/");
    let normalized = normalized.strip_prefix("//?/").unwrap_or(&normalized);
    let normalized = normalized
        .strip_prefix("UNC/")
        .map(|rest| format!("//{rest}"))
        .unwrap_or_else(|| normalized.to_string());
    let absolute = normalized.starts_with('/')
        || (normalized.as_bytes().get(1) == Some(&b':')
            && normalized.as_bytes().get(2) == Some(&b'/'));
    let parts: Vec<_> = normalized
        .split('/')
        .filter(|part| !part.is_empty())
        .collect();
    if !absolute
        || parts.len() < 3
        || parts.iter().any(|part| matches!(*part, "." | ".."))
        || !parts[parts.len() - 2].eq_ignore_ascii_case("skills")
        || !component_ok(parts[parts.len() - 1])
    {
        return Err(invalid("imported Skill必须登记在skills的直接子目录"));
    }
    Ok(parts[parts.len() - 1].to_string())
}

pub(super) fn open_source(data_dir: &Path, rel: &str) -> AppResult<File> {
    let path = ensure_capability_destination(data_dir, rel)?;
    let expected = std::fs::canonicalize(data_dir)?.join(validate_capability_asset_rel(rel)?);
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // 叶子不跟随reparse，并禁止现有/新写入及删除共享，复制同一个已验证对象。
        options.custom_flags(0x0020_0000).share_mode(1);
    }
    let file = options.open(&path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || is_link(&meta) {
        return Err(invalid("受管资料原件不是普通文件"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
        let mut buffer = vec![0u16; 32768];
        let count = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                buffer.as_mut_ptr(),
                buffer.len() as u32,
                0,
            )
        };
        if count == 0 || count as usize >= buffer.len() {
            return Err(invalid("无法验证受管资料原件句柄路径"));
        }
        let actual = PathBuf::from(std::ffi::OsString::from_wide(&buffer[..count as usize]));
        if path_key(&actual) != path_key(&expected) {
            return Err(invalid("受管资料原件句柄越出登记路径"));
        }
    }
    #[cfg(not(windows))]
    if std::fs::canonicalize(&path)? != expected {
        return Err(invalid("受管资料原件越出登记路径"));
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn component_paths_reject_windows_aliases_and_traversal() {
        for rel in [
            "knowledge/kb/a.txt",
            "skills/demo/SKILL.md",
            "skills/示例/assets/图.png",
        ] {
            assert!(validate_capability_asset_rel(rel).is_ok(), "{rel}");
        }
        for rel in [
            "knowledge/kb/../a",
            "knowledge//a",
            "knowledge/kb/CON.txt",
            "knowledge/kb/CON .txt",
            "skills/demo/a:stream",
            "skills/demo/a.",
            "skills/demo/a ",
            "skills/demo/COM¹.txt",
            "skills/demo\\SKILL.md",
            "/skills/demo/a",
            "skills/demo/./a",
        ] {
            assert!(validate_capability_asset_rel(rel).is_err(), "{rel}");
        }
        assert_eq!(
            imported_skill_basename(r"C:\old-device\skills\demo").unwrap(),
            "demo"
        );
        assert_eq!(
            imported_skill_basename(r"\\?\UNC\server\share\skills\demo").unwrap(),
            "demo"
        );
        assert!(imported_skill_basename("relative/skills/demo").is_err());
        assert!(imported_skill_basename("C:/old/skills/../demo").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn existing_junction_is_rejected_for_source_and_destination() {
        let root = std::fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!(
                "taskdock-capability-path-test-{}",
                uuid::Uuid::new_v4()
            ));
        std::fs::create_dir(&root).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(root.clone());
        let outside = root.join("isolated-outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("original.txt"), b"own isolated outside marker").unwrap();
        let status = std::process::Command::new("cmd.exe")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(root.join("knowledge"))
            .arg(&outside)
            .output()
            .unwrap();
        assert!(
            status.status.success(),
            "mklink fixture failed: {:?}",
            status.status
        );
        assert!(ensure_capability_destination(&root, "knowledge/kb/a.txt").is_err());
        assert!(open_source(&root, "knowledge/kb/a.txt").is_err());
        assert_eq!(
            std::fs::read(outside.join("original.txt")).unwrap(),
            b"own isolated outside marker"
        );
    }
}
