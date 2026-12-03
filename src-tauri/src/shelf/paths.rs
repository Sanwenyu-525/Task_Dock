//! 托管路径、原始路径与磁盘工具。

use super::*;

// ── 路径安全 ────────────────────────────────────────────────

/// 托管相对路径校验：仅允许 `files/<name>` / `images/<name>` / `thumbs/<name>`，
/// 两个 Normal 组件，无绝对路径 / 反斜杠 / `..` / 空段。
/// 文件名由本模块生成（uuid），但备份恢复与删除路径仍统一过这道闸。
pub fn safe_managed_rel(rel: &str) -> AppResult<PathBuf> {
    if rel.is_empty() || rel.contains(['\\', '\0']) {
        return Err(AppError::Validation("托管路径为空或包含非法字符".into()));
    }
    let path = Path::new(rel);
    if path.is_absolute() {
        return Err(AppError::Validation("托管路径不得为绝对路径".into()));
    }
    let comps: Vec<Component<'_>> = path.components().collect();
    if comps.len() != 2 || !comps.iter().all(|c| matches!(c, Component::Normal(_))) {
        return Err(AppError::Validation(format!("托管路径结构非法: {rel}")));
    }
    let dir = comps[0].as_os_str().to_string_lossy();
    if dir != "files" && dir != "images" && dir != "thumbs" {
        return Err(AppError::Validation(format!("托管目录非法: {rel}")));
    }
    let name = comps[1].as_os_str().to_string_lossy();
    if name == "." || name == ".." || name.len() > 128 {
        return Err(AppError::Validation(format!("托管文件名非法: {rel}")));
    }
    Ok(path.to_path_buf())
}

/// 托管文件必须仍在 shelf 根目录内（canonical 复核，防符号链接/重解析点逃逸）。
pub fn is_within_root(root: &Path, file: &Path) -> bool {
    let Ok(root_canon) = std::fs::canonicalize(root) else {
        return false;
    };
    let Ok(file_canon) = std::fs::canonicalize(file) else {
        return false;
    };
    file_canon.starts_with(root_canon)
}

pub fn validate_shelf_path(path: &Path) -> AppResult<()> {
    if !path.is_absolute()
        || path
            .components()
            .any(|component| matches!(component, Component::CurDir | Component::ParentDir))
    {
        return Err(AppError::Validation("暂存架路径不安全".into()));
    }
    for ancestor in path.ancestors() {
        match std::fs::symlink_metadata(ancestor) {
            Ok(metadata) if is_reparse_point(&metadata) => {
                return Err(AppError::Validation("暂存架路径包含重解析点".into()));
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

pub fn canonical_shelf_root(root: &Path) -> AppResult<Option<PathBuf>> {
    validate_shelf_path(root)?;
    let metadata = match std::fs::symlink_metadata(root) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if !metadata.is_dir() || is_reparse_point(&metadata) {
        return Err(AppError::Validation("暂存架根目录不是安全目录".into()));
    }
    Ok(Some(std::fs::canonicalize(root)?))
}

/// 引用路径规范化：绝对路径 + 词法消解 `.`/`..`（不触盘、不改写大小写），
/// 拒绝空路径、空字节与穿越到根之上的结果。仅存引用，删除条目绝不触碰该文件。
pub fn normalize_original_path(raw: &str) -> AppResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 1024 {
        return Err(AppError::Validation("路径为空或超长".into()));
    }
    if trimmed.contains('\0') {
        return Err(AppError::Validation("路径包含非法字符".into()));
    }
    let p = Path::new(trimmed);
    if !p.is_absolute() {
        return Err(AppError::Validation(format!(
            "只接受绝对路径，收到: {trimmed}"
        )));
    }
    let mut prefix: Option<std::ffi::OsString> = None;
    let mut rooted = false;
    let mut parts: Vec<std::ffi::OsString> = Vec::new();
    for c in p.components() {
        match c {
            Component::Prefix(pre) => {
                if prefix.is_some() {
                    return Err(AppError::Validation("路径包含多个前缀".into()));
                }
                prefix = Some(pre.as_os_str().to_os_string());
            }
            Component::RootDir => rooted = true,
            Component::CurDir => {}
            Component::Normal(name) => parts.push(name.to_os_string()),
            Component::ParentDir => {
                // 根之上没有可回退的成分：显式拒绝穿越（如 C:\..\x）
                if parts.is_empty() {
                    return Err(AppError::Validation("路径穿越超出根目录".into()));
                }
                parts.pop();
            }
        }
    }
    let mut out = PathBuf::new();
    if let Some(pre) = prefix {
        out.push(pre);
    }
    if rooted {
        out.push(std::path::MAIN_SEPARATOR.to_string());
    }
    if out.as_os_str().is_empty() {
        return Err(AppError::Validation("路径解析结果为空".into()));
    }
    for part in parts {
        out.push(part);
    }
    Ok(out)
}

/// 词法规范化 + 存在性校验（添加引用时调用；打开/定位时也复用）。
pub fn require_existing_path(raw: &str) -> AppResult<PathBuf> {
    let p = normalize_original_path(raw)?;
    if !p.exists() {
        return Err(AppError::NotFound(format!("路径不存在: {}", p.display())));
    }
    Ok(p)
}

/// 小写扩展名清洗：只保留字母数字，最长 16；无扩展名/超长 → "bin"。
pub fn sanitize_ext(ext: &str) -> String {
    let cleaned: String = ext
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(16)
        .collect();
    if cleaned.is_empty() {
        "bin".into()
    } else {
        cleaned
    }
}

pub fn ext_of(path: &Path) -> Option<String> {
    path.extension().map(|e| sanitize_ext(&e.to_string_lossy()))
}

pub fn is_image_ext(ext: &str) -> bool {
    IMAGE_EXTS.contains(&ext)
}

pub fn is_text_ext(ext: &str) -> bool {
    TEXT_EXTS.contains(&ext)
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub fn escape_like(term: &str) -> String {
    let mut out = String::with_capacity(term.len() + 2);
    out.push('%');
    for c in term.chars() {
        match c {
            '%' | '\\' => {
                out.push('\\');
                out.push(c);
            }
            '_' => out.push_str("\\_"),
            _ => out.push(c),
        }
    }
    out.push('%');
    out
}

// ── 磁盘空间 ────────────────────────────────────────────────

/// 目标路径所在卷的剩余空间（拿不到时返回 None，调用方跳过预检不拦截）。
pub fn disk_free_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut avail: u64 = 0;
    let mut total: u64 = 0;
    let mut free: u64 = 0;
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut avail, &mut total, &mut free) };
    if ok != 0 {
        Some(free)
    } else {
        None
    }
}
