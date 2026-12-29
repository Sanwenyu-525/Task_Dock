//! 归档、剪贴板资产与语音资产的写入及路径校验。

use super::*;

// These checks authorize only managed sources, never the user's selected
// backup output location. They are immediate filesystem checks, not a lock.
fn unsafe_source(path: &Path) -> AppError {
    AppError::Validation(format!("备份源文件路径不可信：{}", path.display()))
}

fn is_source_reparse(meta: &std::fs::Metadata) -> bool {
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

fn managed_source_component(value: &str) -> bool {
    if value.is_empty()
        || value == "."
        || value == ".."
        || value.encode_utf16().count() > 255
        || value.ends_with(['.', ' '])
        || value.chars().any(|ch| ch.is_control() || "/\\:*?\"<>|".contains(ch))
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
    !["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(*prefix).is_some_and(|tail| {
            matches!(tail, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"
                | "\u{b9}" | "\u{b2}" | "\u{b3}")
        })
    })
}

fn source_spelling_matches(a: &Path, b: &Path) -> AppResult<bool> {
    #[cfg(windows)]
    {
        let a_key = crate::file_workspace::normalize_lexical(a);
        let b_key = crate::file_workspace::normalize_lexical(b);
        if a_key == b_key {
            return Ok(true);
        }
        if !a_key.to_string_lossy().eq_ignore_ascii_case(&b_key.to_string_lossy()) {
            return Ok(false);
        }
        // Windows directories can be case sensitive. Only a case variant
        // resolving to the same directory is the configured default source.
        let resolve = |path: &Path| match std::fs::canonicalize(path) {
            Ok(real) => Ok(Some(real)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(AppError::from(error)),
        };
        Ok(resolve(a)? == resolve(b)?)
    }
    #[cfg(not(windows))]
    {
        Ok(a == b)
    }
}

/// The application's default roots are anchored below the configured data
/// directory. A separately supplied BackupSources root is an explicit
/// internal API source (e.g. a migration fixture), not a DB-controlled path.
/// Its canonical directory is its own boundary. Missing roots remain legal
/// until a required file is actually read.
pub(crate) fn prepare_backup_source_root(
    data_dir: Option<&Path>,
    root: &Path,
    managed_name: &str,
) -> AppResult<PathBuf> {
    let root = std::path::absolute(root)?;
    if let Some(data_dir) = data_dir {
        let data_dir = std::path::absolute(data_dir)?;
        let expected = data_dir.join(managed_name);
        if source_spelling_matches(&root, &expected)? {
            crate::commands::restore::ensure_managed_directory(&data_dir, &expected)
                .map_err(|_| unsafe_source(&root))?;
            // Pin the configured anchor's resolved location before accessing a
            // source; do not subsequently follow a changed configured alias.
            return Ok(std::fs::canonicalize(&data_dir)?.join(managed_name));
        }
    }
    match std::fs::symlink_metadata(&root) {
        Ok(_) => {
            let real = std::fs::canonicalize(&root)?;
            if !std::fs::metadata(&real)?.is_dir() {
                return Err(unsafe_source(&root));
            }
            Ok(real)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(root),
        Err(error) => Err(error.into()),
    }
}

/// Compare canonical paths by components, not by textual prefix or case-folding.
pub(crate) fn source_paths_within(root: &Path, leaf: &Path, parent: &Path) -> bool {
    leaf.starts_with(root) && parent.starts_with(root)
}

/// Validate the actual referenced file before any bytes are hashed or read.
/// An inward directory alias is allowed only if the leaf and its parent
/// resolve inside the same trusted root; a file reparse point is not an asset.
pub(crate) fn checked_managed_source(root: &Path, rel: &str) -> AppResult<PathBuf> {
    if !rel.split('/').all(managed_source_component) {
        return Err(unsafe_source(Path::new(rel)));
    }
    let real_root = std::fs::canonicalize(root)?;
    if !std::fs::metadata(&real_root)?.is_dir() {
        return Err(unsafe_source(root));
    }
    let path = root.join(rel);
    let meta = std::fs::symlink_metadata(&path)?;
    if is_source_reparse(&meta) || !meta.is_file() {
        return Err(unsafe_source(&path));
    }
    let parent = path.parent().ok_or_else(|| unsafe_source(&path))?;
    let real_parent = std::fs::canonicalize(parent)?;
    let real = std::fs::canonicalize(&path)?;
    if !source_paths_within(&real_root, &real, &real_parent) {
        return Err(unsafe_source(&path));
    }
    Ok(real)
}

pub fn hash_file(path: &Path) -> AppResult<(u64, String)> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut buf = vec![0u8; ARCHIVE_CHUNK_BYTES];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    Ok((size, sha_hex(hasher)))
}

#[derive(Serialize)]
pub struct ArchiveChunk<'a> {
    record: &'static str,
    name: &'a str,
    size: u64,
    sha256: &'a str,
    chunk: u32,
    data: &'a str,
}

pub fn write_archive(writer: &mut BundleWriter, root: &Path, name: &str) -> AppResult<u64> {
    if unsafe_archive_name(name) {
        return Err(unsafe_source(Path::new(name)));
    }
    let (size, sha) = hash_file(&checked_managed_source(root, name)?)?;
    let mut file = File::open(checked_managed_source(root, name)?)?;
    let mut chunk = 0u32;
    let mut pending: Vec<u8> = Vec::new();
    let mut emitted_any = false;
    loop {
        let mut buf = vec![0u8; ARCHIVE_CHUNK_BYTES];
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        pending.extend_from_slice(&buf[..n]);
        let valid = match std::str::from_utf8(&pending) {
            Ok(_) => pending.len(),
            Err(e) => e.valid_up_to(),
        };
        if valid > 0 {
            let text = std::str::from_utf8(&pending[..valid])
                .map_err(|_| AppError::Validation("归档文件不是合法 UTF-8".into()))?;
            writer.line(&ArchiveChunk {
                record: "archive",
                name,
                size,
                sha256: &sha,
                chunk,
                data: text,
            })?;
            chunk += 1;
            emitted_any = true;
            pending.drain(..valid);
        }
        if pending.len() > MAX_LINE_BYTES {
            return Err(AppError::Validation("归档内容无法按 UTF-8 分块".into()));
        }
    }
    if !pending.is_empty() {
        let text = std::str::from_utf8(&pending)
            .map_err(|_| AppError::Validation("归档文件不是合法 UTF-8".into()))?;
        writer.line(&ArchiveChunk {
            record: "archive",
            name,
            size,
            sha256: &sha,
            chunk,
            data: text,
        })?;
        emitted_any = true;
    }
    if !emitted_any {
        writer.line(&ArchiveChunk {
            record: "archive",
            name,
            size,
            sha256: &sha,
            chunk: 0,
            data: "",
        })?;
    }
    Ok(size)
}

/// 剪贴板资产相对路径校验：仅允许 `images/<name>.png` 与 `thumbs/<name>.png`；
/// 暂存架托管文件（v0.8）额外允许 `shelf/<files|images|thumbs>/<name>` 命名空间。
pub(crate) fn safe_asset_rel(rel: &str) -> AppResult<&Path> {
    if rel.starts_with("knowledge/") || rel.starts_with("skills/") {
        capability_assets::validate_capability_asset_rel(rel)?;
        return Ok(Path::new(rel));
    }
    if rel.is_empty() || rel.contains(['\\', '\0']) {
        return Err(AppError::Validation("资产路径为空或包含非法字符".into()));
    }
    let path = Path::new(rel);
    if path.is_absolute() {
        return Err(AppError::Validation("资产路径不得为绝对路径".into()));
    }
    let comps: Vec<Component<'_>> = path.components().collect();
    let all_normal = comps.iter().all(|c| matches!(c, Component::Normal(_)));
    if all_normal && comps.len() == 2 && comps[0].as_os_str() == "voice" {
        let name = comps[1].as_os_str().to_string_lossy();
        let Some((sha, ext)) = name.rsplit_once('.') else {
            return Err(AppError::Validation("语音资产文件名非法".into()));
        };
        if sha.len() != 64
            || !sha
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            || (ext != "mp3" && ext != "wav")
        {
            return Err(AppError::Validation("语音资产路径格式非法".into()));
        }
        return Ok(path);
    }
    if all_normal && comps.len() == 3 && comps[0].as_os_str() == "shelf" {
        // 暂存架托管文件：shelf/<files|images|thumbs>/<name>
        let dir = comps[1].as_os_str().to_string_lossy();
        if dir != "files" && dir != "images" && dir != "thumbs" {
            return Err(AppError::Validation(format!("托管路径目录非法: {}", rel)));
        }
        let name = comps[2].as_os_str().to_string_lossy();
        if name.is_empty() || name == "." || name == ".." || name.len() > 128 {
            return Err(AppError::Validation(format!("托管文件名非法: {}", rel)));
        }
        return Ok(path);
    }
    if all_normal && comps.len() == 3 && comps[0].as_os_str() == "collab" {
        // 协作中心可视化资产：collab/<project>/<name>
        for part in &comps[1..] {
            let text = part.as_os_str().to_string_lossy();
            if text.is_empty() || text == "." || text == ".." || text.len() > 128 {
                return Err(AppError::Validation(format!("协作资产路径结构非法: {rel}")));
            }
        }
        return Ok(path);
    }
    if comps.len() != 2 || !all_normal {
        return Err(AppError::Validation(format!("资产路径结构非法: {}", rel)));
    }
    let dir = comps[0].as_os_str().to_string_lossy();
    if dir != "images" && dir != "thumbs" {
        return Err(AppError::Validation(format!("资产路径目录非法: {}", rel)));
    }
    if !rel.ends_with(".png") {
        return Err(AppError::Validation(format!("资产不是 PNG: {}", rel)));
    }
    Ok(path)
}

/// 暂存架托管相对路径校验（不含 shelf/ 前缀的裸形式，写侧使用）：
/// `files/<name>` / `images/<name>` / `thumbs/<name>`。
pub(crate) fn safe_shelf_rel(rel: &str) -> AppResult<PathBuf> {
    if rel.is_empty() || rel.contains(['\\', '\0']) {
        return Err(AppError::Validation("托管路径为空或包含非法字符".into()));
    }
    let path = Path::new(rel);
    if path.is_absolute() {
        return Err(AppError::Validation("托管路径不得为绝对路径".into()));
    }
    let comps: Vec<Component<'_>> = path.components().collect();
    if comps.len() != 2 || !comps.iter().all(|c| matches!(c, Component::Normal(_))) {
        return Err(AppError::Validation(format!("托管路径结构非法: {}", rel)));
    }
    let dir = comps[0].as_os_str().to_string_lossy();
    if dir != "files" && dir != "images" && dir != "thumbs" {
        return Err(AppError::Validation(format!("托管路径目录非法: {}", rel)));
    }
    let name = comps[1].as_os_str().to_string_lossy();
    if name.is_empty() || name == "." || name == ".." || name.len() > 128 {
        return Err(AppError::Validation(format!("托管文件名非法: {}", rel)));
    }
    Ok(path.to_path_buf())
}

/// 密封备份的资产分块：明文大小/摘要用于恢复后校验，内容以 BEK + AEAD 加密。
#[derive(Serialize)]
pub struct SealedAssetChunk<'a> {
    record: &'static str,
    path: &'a str,
    size: u64,
    sha256: &'a str,
    chunk: u32,
    sealed: &'a backup_crypto::SealedSection,
}

/// 资产分块的 AAD：绑定备份 ID、文件路径与分块序号，防止跨文件/换序拼接。
pub fn sealed_asset_aad(backup_id: &str, rel: &str, chunk: u32) -> String {
    backup_crypto::section_aad(backup_id, &format!("asset|{rel}|{chunk}"))
}

/// 密封备份承载的是可移植明文：把行里的 CEK 密文解回明文；解不开就失败，
/// 不能让「用口令加密的备份」仍然只在原机可读。
pub fn plaintext_item_fields(row: &mut serde_json::Value) -> AppResult<()> {
    let id = row
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    for field in [
        "text",
        "html",
        "preview",
        "title",
        "source_app",
        "source_title",
        "file_paths",
    ] {
        let stored = row
            .get(field)
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let aad = secure::item_field_aad(&id, field);
        let plain = secure::decrypt_if_encrypted(&aad, &stored).map_err(|e| {
            AppError::Validation(format!(
                "剪贴板条目 {} 的 {} 无法解密为可移植备份：{}",
                id, field, e
            ))
        })?;
        row[field] = serde_json::Value::String(plain);
    }
    Ok(())
}

#[derive(Serialize)]
pub struct AssetChunk<'a> {
    record: &'static str,
    path: &'a str,
    size: u64,
    sha256: &'a str,
    chunk: u32,
    data: &'a str,
}

/// 把单个资产文件分块（Base64）写入 bundle；返回字节数。
pub fn write_asset(writer: &mut BundleWriter, root: &Path, rel: &str) -> AppResult<u64> {
    safe_asset_rel(rel)?;
    write_asset_unchecked(writer, root, rel, rel)
}

/// 同 write_asset，但路径校验由调用方完成：`rel` 是相对 `root` 的裸路径，
/// `record_path` 是 bundle 内的记录路径（暂存架文件带 `shelf/` 前缀命名空间）。
pub fn write_asset_unchecked(
    writer: &mut BundleWriter,
    root: &Path,
    rel: &str,
    record_path: &str,
) -> AppResult<u64> {
    safe_asset_rel(record_path)?;
    let (size, sha) = hash_file(&checked_managed_source(root, rel)?)?;
    let mut file = File::open(checked_managed_source(root, rel)?)?;
    let mut chunk = 0u32;
    let mut emitted = false;
    loop {
        let mut buf = vec![0u8; ASSET_CHUNK_BYTES];
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        buf.truncate(n);
        let encoded = base64::engine::general_purpose::STANDARD.encode(&buf);
        writer.line(&AssetChunk {
            record: "asset",
            path: record_path,
            size,
            sha256: &sha,
            chunk,
            data: &encoded,
        })?;
        chunk += 1;
        emitted = true;
    }
    if !emitted {
        writer.line(&AssetChunk {
            record: "asset",
            path: record_path,
            size,
            sha256: &sha,
            chunk: 0,
            data: "",
        })?;
    }
    Ok(size)
}

/// 密封版本：对明文资产逐块用 BEK 做 AEAD 后写入 `asset_sealed`；文件名、明文大小与
/// SHA-256 仍随记录保存，供恢复时校验解密结果，密钥错误或分块被替换一律拒绝。
pub fn write_asset_sealed(
    writer: &mut BundleWriter,
    rel: &str,
    plain: &[u8],
    bek: &[u8; 32],
    backup_id: &str,
) -> AppResult<u64> {
    safe_asset_rel(rel)?;
    let size = plain.len() as u64;
    let mut hasher = Sha256::new();
    hasher.update(plain);
    let sha = sha_hex(hasher);
    let mut chunks = plain.chunks(ASSET_CHUNK_BYTES).enumerate();
    let mut emitted = false;
    for (chunk, buf) in chunks.by_ref() {
        let aad = sealed_asset_aad(backup_id, rel, chunk as u32);
        let sealed = backup_crypto::seal_section(bek, &aad, buf)?;
        writer.line(&SealedAssetChunk {
            record: "asset_sealed",
            path: rel,
            size,
            sha256: &sha,
            chunk: chunk as u32,
            sealed: &sealed,
        })?;
        emitted = true;
    }
    if !emitted {
        let aad = sealed_asset_aad(backup_id, rel, 0);
        let sealed = backup_crypto::seal_section(bek, &aad, &[])?;
        writer.line(&SealedAssetChunk {
            record: "asset_sealed",
            path: rel,
            size,
            sha256: &sha,
            chunk: 0,
            sealed: &sealed,
        })?;
    }
    Ok(size)
}

pub fn canonical_voice_root(root: &Path) -> AppResult<PathBuf> {
    let metadata = std::fs::symlink_metadata(root)?;
    if is_source_reparse(&metadata) || !metadata.is_dir() {
        return Err(AppError::Validation("语音资源目录不可用".into()));
    }
    let app_data = root
        .parent()
        .and_then(Path::parent)
        .ok_or_else(|| AppError::Validation("语音资源目录层级非法".into()))?;
    let canonical_app_data = std::fs::canonicalize(app_data)?;
    let expected = canonical_app_data.join("audio").join("voice-packs");
    let canonical_root = std::fs::canonicalize(root)?;
    if canonical_root != expected {
        return Err(AppError::Validation(
            "语音资源目录解析后超出应用数据目录".into(),
        ));
    }
    Ok(canonical_root)
}

pub fn write_voice_asset(
    writer: &mut BundleWriter,
    root: &Path,
    rel: &str,
    expected_size: u64,
    expected_sha: &str,
) -> AppResult<u64> {
    safe_asset_rel(rel)?;
    let canonical_root = canonical_voice_root(root)?;
    let filename = rel.strip_prefix("voice/").expect("已校验 voice 前缀");
    let abs = checked_managed_source(&canonical_root, filename)?;
    let metadata = std::fs::symlink_metadata(&abs)?;
    if is_source_reparse(&metadata) || !metadata.is_file() {
        return Err(AppError::Validation("语音资源文件不可用".into()));
    }
    let (size, sha) = hash_file(&abs)?;
    if size != expected_size || sha != expected_sha {
        return Err(AppError::Validation("语音资源与数据库摘要不一致".into()));
    }
    write_asset_unchecked(writer, &canonical_root, filename, rel)
}

pub fn list_archive_files(dir: &Path) -> AppResult<Vec<(String, PathBuf)>> {
    let mut out = Vec::new();
    match std::fs::symlink_metadata(dir) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(out),
        Err(error) => return Err(error.into()),
    }
    let canonical = std::fs::canonicalize(dir)?;
    if !std::fs::metadata(&canonical)?.is_dir() {
        return Err(unsafe_source(dir));
    }
    for entry in std::fs::read_dir(&canonical)? {
        let entry = entry?;
        let file_name = entry.file_name();
        if Path::new(&file_name).extension() != Some(std::ffi::OsStr::new("jsonl")) {
            continue;
        }
        let name = file_name.to_str().ok_or_else(|| unsafe_source(&entry.path()))?;
        if unsafe_archive_name(name) {
            return Err(unsafe_source(&entry.path()));
        }
        // Do not silently omit a matching archive because its file type is
        // unsafe. An incomplete full backup is not a successful backup.
        let path = checked_managed_source(&canonical, name)?;
        out.push((name.to_owned(), path));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(out)
}
