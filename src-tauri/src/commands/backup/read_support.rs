//! 备份读取的落盘 sink 与限长行读取。

use super::*;

// ── 读取 / 校验 ────────────────────────────────────────────

pub fn unsafe_archive_name(name: &str) -> bool {
    name.is_empty()
        || !name.ends_with(".jsonl")
        || name.contains(['/', '\\'])
        || name == "."
        || name == ".."
}

pub struct ArchiveSink {
    pub name: String,
    pub path: PathBuf,
    pub expected_size: u64,
    pub expected_sha: String,
    /// 只校验不落盘时为 None（回滚数据库不需要再复制一份归档）。
    pub file: Option<BufWriter<File>>,
    pub hasher: Sha256,
    pub next_chunk: u32,
    pub written: u64,
}

impl ArchiveSink {
    pub fn finish(mut self, staged: &mut Vec<StagedArchive>) -> AppResult<()> {
        if let Some(file) = self.file.as_mut() {
            file.flush()?;
            file.get_ref().sync_all()?;
        }
        let sha = sha_hex(self.hasher);
        if self.written != self.expected_size {
            return Err(AppError::Validation(format!(
                "归档 {} 大小不符：期望 {}，实际 {}",
                self.name, self.expected_size, self.written
            )));
        }
        if sha != self.expected_sha {
            return Err(AppError::Validation(format!(
                "归档 {} 校验失败（SHA-256 不一致）",
                self.name
            )));
        }
        staged.push(StagedArchive {
            name: self.name,
            path: self.path,
            size: self.written,
            sha256: sha,
        });
        Ok(())
    }
}

pub struct AssetSink {
    pub rel: String,
    pub path: PathBuf,
    pub expected_size: u64,
    pub expected_sha: String,
    pub file: Option<BufWriter<File>>,
    pub hasher: Sha256,
    pub next_chunk: u32,
    pub written: u64,
}

impl AssetSink {
    pub fn finish(mut self, staged: &mut Vec<StagedAsset>) -> AppResult<()> {
        if let Some(file) = self.file.as_mut() {
            file.flush()?;
            file.get_ref().sync_all()?;
        }
        let sha = sha_hex(self.hasher);
        if self.written != self.expected_size {
            return Err(AppError::Validation(format!(
                "剪贴板资产 {} 大小不符：期望 {}，实际 {}",
                self.rel, self.expected_size, self.written
            )));
        }
        if sha != self.expected_sha {
            return Err(AppError::Validation(format!(
                "剪贴板资产 {} 校验失败（SHA-256 不一致）",
                self.rel
            )));
        }
        staged.push(StagedAsset {
            rel: self.rel,
            path: self.path,
            size: self.written,
            sha256: sha,
        });
        Ok(())
    }
}

/// 在创建暂存文件之前约束声明的大小与路径数量，最终仍按清单和实读摘要复核。
#[derive(Default)]
pub(super) struct CapabilityStagingBudget {
    paths: BTreeSet<String>,
    bytes: u64,
}

impl CapabilityStagingBudget {
    pub(super) fn accept(
        &mut self,
        header: &serde_json::Value,
        rel: &str,
        size: u64,
        chunk: u32,
    ) -> AppResult<()> {
        if header["backup_kind"] != "full"
            || header["capability_assets_version"].as_i64() != Some(1)
        {
            return Err(AppError::Validation(
                "只有声明能力资产清单的完整备份可携带受管原件".into(),
            ));
        }
        if chunk == 0 {
            self.bytes = self
                .bytes
                .checked_add(size)
                .ok_or_else(|| AppError::Validation("能力资产大小溢出".into()))?;
            if self.bytes > capability_assets::MAX_TOTAL_BYTES
                || self.paths.len() >= capability_assets::MAX_FILES
                || !self.paths.insert(rel.to_uppercase())
            {
                return Err(AppError::Validation("能力资产重复或超过暂存预算".into()));
            }
        }
        Ok(())
    }
}

/// 明文与密封资产记录共用的分块写入：统一做顺序、大小与 SHA-256 校验，
/// 避免两条读取分支出现不同口径。
#[allow(clippy::too_many_arguments)]
pub fn ingest_asset_chunk(
    asset_sinks: &mut HashMap<String, AssetSink>,
    staged_assets: &mut Vec<StagedAsset>,
    staging_dir: &Path,
    materialize: bool,
    rel: &str,
    size: u64,
    sha: &str,
    chunk: u32,
    bytes: &[u8],
) -> AppResult<()> {
    let sink = match asset_sinks.get_mut(rel) {
        Some(s) if chunk == s.next_chunk => s,
        Some(_) => {
            return Err(AppError::Validation(format!(
                "剪贴板资产 {} 分块顺序错误",
                rel
            )))
        }
        None => {
            if chunk != 0 || staged_assets.iter().any(|a| a.rel == rel) {
                return Err(AppError::Validation(format!(
                    "剪贴板资产 {} 缺少首块或路径重复",
                    rel
                )));
            }
            let (dest, file) = if materialize {
                let dest = staging_dir.join("assets").join(rel);
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let f = if rel.starts_with("skills/") || rel.starts_with("knowledge/") {
                    File::create_new(&dest)?
                } else {
                    File::create(&dest)?
                };
                (dest, Some(BufWriter::new(f)))
            } else {
                (PathBuf::new(), None)
            };
            asset_sinks.insert(
                rel.to_string(),
                AssetSink {
                    rel: rel.to_string(),
                    path: dest,
                    expected_size: size,
                    expected_sha: sha.to_string(),
                    file,
                    hasher: Sha256::new(),
                    next_chunk: 0,
                    written: 0,
                },
            );
            asset_sinks.get_mut(rel).expect("刚插入")
        }
    };
    if let Some(file) = sink.file.as_mut() {
        file.write_all(bytes)?;
    }
    sink.hasher.update(bytes);
    sink.written += bytes.len() as u64;
    sink.next_chunk += 1;
    if sink.written > sink.expected_size {
        return Err(AppError::Validation(format!(
            "剪贴板资产 {} 写入超过声明大小",
            sink.rel
        )));
    }
    if sink.written == sink.expected_size {
        let sink = asset_sinks.remove(rel).expect("存在");
        sink.finish(staged_assets)?;
    }
    Ok(())
}

/// 读取并校验备份；归档与剪贴板资产写入 `staging_dir`（只有对应记录时才创建），
/// 业务表行按表写入 `staging_dir/rows/`（JSONL），内存中只保留元信息与设置。
pub fn read_bundle(path: &Path, staging_dir: &Path) -> AppResult<ReadBackup> {
    read_bundle_impl(
        path,
        staging_dir,
        &staging_dir.join("rows"),
        true,
        None,
        None,
    )
}

/// 带备份口令读取：备份含加密剪贴板段时必须使用；未加密的旧备份传 `None` 即可。
pub fn read_bundle_with_secret(
    path: &Path,
    staging_dir: &Path,
    secret: Option<&str>,
) -> AppResult<ReadBackup> {
    read_bundle_impl(
        path,
        staging_dir,
        &staging_dir.join("rows"),
        true,
        secret,
        None,
    )
}

/// 口令或恢复密钥二选一读取：`recovery` 为创建备份时展示的一次性恢复密钥文本。
pub fn read_bundle_with_secrets(
    path: &Path,
    staging_dir: &Path,
    secret: Option<&str>,
    recovery: Option<&str>,
) -> AppResult<ReadBackup> {
    read_bundle_impl(
        path,
        staging_dir,
        &staging_dir.join("rows"),
        true,
        secret,
        recovery,
    )
}

/// 只校验与解析，不把归档/资产落盘（回滚数据库时使用，避免磁盘被二次复制打满）；
/// 表行仍落到 `rows_dir`（由调用方指定并在会话清理时删除）。
pub(crate) fn read_bundle_data_only(path: &Path, rows_dir: &Path) -> AppResult<ReadBackup> {
    read_bundle_impl(path, Path::new(""), rows_dir, false, None, None)
}

/// 按行读取但先检查长度上限：超长行在分配前就被拒绝，避免恶意/损坏备份撑爆内存。
/// `buf` 由调用方复用，避免逐行重新分配；返回 true 表示读到了完整一行。
pub fn read_line_limited(
    reader: &mut impl BufRead,
    max: usize,
    line_no: usize,
    buf: &mut Vec<u8>,
) -> AppResult<bool> {
    buf.clear();
    loop {
        let chunk = reader.fill_buf()?;
        if chunk.is_empty() {
            if buf.is_empty() {
                return Ok(false);
            }
            break;
        }
        let take = match chunk.iter().position(|&b| b == b'\n') {
            Some(i) => i + 1,
            None => chunk.len(),
        };
        if buf.len() + take > max {
            return Err(AppError::Validation(format!(
                "备份第 {} 行超过 {} 字节上限",
                line_no, max
            )));
        }
        buf.extend_from_slice(&chunk[..take]);
        reader.consume(take);
        if buf.last() == Some(&b'\n') {
            break;
        }
    }
    if std::str::from_utf8(buf).is_err() {
        return Err(AppError::Validation(format!(
            "备份第 {} 行不是合法 UTF-8",
            line_no
        )));
    }
    Ok(true)
}

/// 暂存行缓冲区的 UTF-8 解码（`read_line_limited` 已校验过合法性）。
pub fn line_str(buf: &[u8], line_no: usize) -> AppResult<&str> {
    std::str::from_utf8(buf)
        .map_err(|_| AppError::Validation(format!("备份第 {} 行不是合法 UTF-8", line_no)))
}

/// 顺序遍历某张表落到暂存目录的 JSONL 行（文件不存在视为空表）。
pub(crate) fn for_each_spilled_row(
    rows_dir: &Path,
    table: &str,
    f: impl FnMut(usize, serde_json::Value) -> AppResult<()>,
) -> AppResult<()> {
    let path = rows_dir.join(format!("{}.jsonl", table));
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    for_each_spilled_row_from(file, table, f)
}

/// The caller has established a mandatory local rollback index. A missing file
/// is different from an empty index; do not silently accept it as zero rows.
pub(crate) fn for_each_required_spilled_row(
    rows_dir: &Path,
    table: &str,
    f: impl FnMut(usize, serde_json::Value) -> AppResult<()>,
) -> AppResult<()> {
    let file = File::open(rows_dir.join(format!("{}.jsonl", table)))?;
    for_each_spilled_row_from(file, table, f)
}

fn for_each_spilled_row_from(
    file: File,
    table: &str,
    mut f: impl FnMut(usize, serde_json::Value) -> AppResult<()>,
) -> AppResult<()> {
    let mut reader = BufReader::with_capacity(256 * 1024, file);
    let mut line_no = 0usize;
    let mut buf: Vec<u8> = Vec::new();
    while read_line_limited(&mut reader, MAX_LINE_BYTES, line_no + 1, &mut buf)? {
        line_no += 1;
        if buf.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        let row: serde_json::Value =
            serde_json::from_str(line_str(&buf, line_no)?).map_err(|e| {
                AppError::Validation(format!(
                    "{} 表暂存第 {} 行不是合法 JSON: {}",
                    table, line_no, e
                ))
            })?;
        f(line_no - 1, row)?;
    }
    Ok(())
}

/// 顺序遍历某张表的 JSONL 行，直接反序列化为目标类型。
///
/// 与 `for_each_spilled_row` 的差别只在于中间表示：这里不构造
/// `serde_json::Value` 树，十万级行可少一次全量分配与一次字段遍历。
pub(crate) fn for_each_spilled_row_typed<T: serde::de::DeserializeOwned>(
    rows_dir: &Path,
    table: &str,
    mut f: impl FnMut(usize, T) -> AppResult<()>,
) -> AppResult<()> {
    let path = rows_dir.join(format!("{}.jsonl", table));
    let file = match File::open(&path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
    };
    let mut reader = BufReader::with_capacity(256 * 1024, file);
    let mut line_no = 0usize;
    let mut buf: Vec<u8> = Vec::new();
    while read_line_limited(&mut reader, MAX_LINE_BYTES, line_no + 1, &mut buf)? {
        line_no += 1;
        if buf.iter().all(|b| b.is_ascii_whitespace()) {
            continue;
        }
        let row: T = serde_json::from_str(line_str(&buf, line_no)?).map_err(|e| {
            AppError::Validation(format!(
                "{}[{}] 字段缺失或类型不合法: {}",
                table,
                line_no - 1,
                e
            ))
        })?;
        f(line_no - 1, row)?;
    }
    Ok(())
}
