//! 当前会话中文件删除的撤销凭证。回收站索引是派生数据，不能按原路径猜测版本。

use super::*;
use crate::file_workspace::{identity::FileIdentity, normalize_lexical};
use crate::recycle::{meta, volume};
use std::collections::HashSet;
use std::io::Read;
use std::path::Path;

#[derive(Clone)]
pub(crate) struct DeleteProof {
    source: PathBuf,
    identity: FileIdentity,
    started_ms: i64,
    finished_ms: i64,
}

fn item_identity(path: &Path) -> std::io::Result<FileIdentity> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        let handle = std::fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)?;
        crate::file_workspace::identity::identity_of_handle(&handle)
    }
    #[cfg(not(windows))]
    {
        crate::file_workspace::identity::snapshot_path(path)
    }
}

fn path_key(path: &Path) -> PathBuf {
    normalize_lexical(path)
}

pub(crate) fn capture_delete_proofs(paths: &[String]) -> Vec<DeleteProof> {
    if !cfg!(windows) {
        return Vec::new();
    }
    paths
        .iter()
        .filter_map(|path| {
            // 仅跟踪可通过本机卷回收站精确定位的项目。
            if volume::volume_label_of_path(path).len() != 2 {
                return None;
            }
            let source = crate::file_workspace::validate_abs_path(path).ok()?;
            let identity = item_identity(&source).ok()?;
            if !identity.is_stable() || identity.file_index == 0 {
                return None;
            }
            Some(DeleteProof {
                source,
                identity,
                started_ms: chrono::Utc::now().timestamp_millis(),
                finished_ms: 0,
            })
        })
        .collect()
}

pub(crate) fn confirm_delete_proofs(
    mut proofs: Vec<DeleteProof>,
    entries: &[crate::file_workspace::FsEntryReport],
) -> Vec<DeleteProof> {
    let finished_ms = chrono::Utc::now().timestamp_millis();
    let ok: HashSet<_> = entries
        .iter()
        .filter(|entry| entry.status == "ok")
        .map(|entry| path_key(Path::new(&entry.source)))
        .collect();
    proofs.retain_mut(|proof| {
        proof.finished_ms = finished_ms;
        ok.contains(&path_key(&proof.source))
    });
    proofs
}

fn index_record(
    entry: &std::fs::DirEntry,
    bin: &volume::BinVolume,
    proofs: &HashMap<PathBuf, &DeleteProof>,
    first_delete_ms: i64,
) -> Option<recycle_index::IndexItem> {
    let name = entry.file_name();
    let key = name.to_str()?.strip_prefix("$I")?;
    if key.is_empty() {
        return None;
    }
    let metadata = entry.metadata().ok()?;
    let modified = metadata
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    let mtime_ms = i64::try_from(modified.as_millis()).ok()?;
    if !metadata.is_file()
        || mtime_ms < first_delete_ms.saturating_sub(2_000)
        || metadata.len() > meta::MAX_META_BYTES as u64
    {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(entry.path())
        .ok()?
        .take((meta::MAX_META_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > meta::MAX_META_BYTES {
        return None;
    }
    let parsed = meta::parse_meta(&bytes, chrono::Utc::now().timestamp_millis());
    let proof = proofs.get(&path_key(Path::new(&parsed.original_path)))?;
    if parsed.anomaly.is_some()
        || !(proof.started_ms..=proof.finished_ms).contains(&parsed.deleted_ms)
    {
        return None;
    }
    let data_name = format!("$R{key}");
    let data = bin.root.join(&data_name);
    if item_identity(&data).ok()? != proof.identity {
        return None;
    }
    let is_dir = data.symlink_metadata().ok()?.is_dir();
    Some(recycle_index::IndexItem {
        record_key: key.into(),
        data_name,
        volume: bin.volume.clone(),
        original_path: parsed.original_path,
        file_name: meta::file_name_of(&proof.source.to_string_lossy()),
        is_dir,
        size: i64::try_from(parsed.size).unwrap_or(i64::MAX),
        size_known: !is_dir,
        deleted_ms: parsed.deleted_ms,
        state: recycle_index::STATE_PRESENT.into(),
        anomaly: None,
        meta_len: metadata.len() as i64,
        meta_mtime_ms: mtime_ms,
    })
}

pub fn start_undo_delete(app: &AppHandle, job_id: &str) -> AppResult<JobSnapshot> {
    let registry = app.state::<Arc<JobRegistry>>();
    let handle = registry
        .get(job_id)
        .filter(|job| job.is_terminal())
        .ok_or_else(|| AppError::NotFound("删除任务不存在或已过期".into()))?;
    let mut proofs = handle
        .inner
        .delete_proofs
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if proofs.is_empty() {
        return Err(AppError::Validation("没有可确认的撤销项目".into()));
    }
    let by_path: HashMap<_, _> = proofs
        .iter()
        .map(|proof| (path_key(&proof.source), proof))
        .collect();
    let first_delete_ms = proofs
        .iter()
        .map(|proof| proof.started_ms)
        .min()
        .unwrap_or_default();
    let volumes: HashSet<_> = proofs
        .iter()
        .map(|proof| volume::volume_label_of_path(&proof.source.to_string_lossy()))
        .collect();
    let mut records = Vec::new();
    let mut seen = HashSet::new();
    for bin in volume::known_bin_volumes()
        .into_iter()
        .filter(|bin| volumes.contains(&bin.volume))
    {
        let mut on_volume = Vec::new();
        for entry in std::fs::read_dir(&bin.root)?.flatten() {
            if let Some(record) = index_record(&entry, &bin, &by_path, first_delete_ms) {
                if !seen.insert(path_key(Path::new(&record.original_path))) {
                    return Err(AppError::Validation(
                        "回收站中有多个匹配版本，无法安全撤销".into(),
                    ));
                }
                on_volume.push(record);
            }
        }
        records.push((bin.root, on_volume));
    }
    if seen.len() != proofs.len() {
        return Err(AppError::Validation(
            "部分原始项目已离开回收站或无法核实，请在回收站查看".into(),
        ));
    }
    let db = app.state::<Arc<Db>>();
    let mut ids = Vec::with_capacity(seen.len());
    db.with_conn(|conn| {
        for (root, items) in &records {
            recycle_index::upsert_items(conn, &root.to_string_lossy(), items)?;
            ids.extend(
                items
                    .iter()
                    .map(|item| format!("{}|{}", item.volume, item.record_key)),
            );
        }
        Ok(())
    })?;
    let job = start_restore(app, ids, RestoreConflict::Skip, None)?;
    // 只允许原任务派发一次撤销，冲突项仍可在回收站处理。
    proofs.clear();
    handle.update(|snapshot| snapshot.can_undo_delete = None);
    Ok(job)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    fn write_metadata(path: &Path, source: &Path, deleted_ms: i64) {
        let wide: Vec<u16> = source.to_string_lossy().encode_utf16().chain([0]).collect();
        let filetime = (deleted_ms as u64 + 11_644_473_600_000) * 10_000;
        let mut bytes = Vec::new();
        bytes.extend(2u64.to_le_bytes());
        bytes.extend(4u64.to_le_bytes());
        bytes.extend(filetime.to_le_bytes());
        bytes.extend((wide.len() as u32).to_le_bytes());
        for code in wide {
            bytes.extend(code.to_le_bytes());
        }
        std::fs::write(path, bytes).unwrap();
    }

    struct UndoFixture(PathBuf);

    impl UndoFixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("taskdock-undo-delete-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&root).unwrap();
            Self(root)
        }
    }

    impl Drop for UndoFixture {
        fn drop(&mut self) {
            let bin = self.0.join("test-bin");
            for name in ["$Rcorrect", "$Rwrong", "$Icorrect", "$Iwrong"] {
                let _ = std::fs::remove_file(bin.join(name));
            }
            let _ = std::fs::remove_file(self.0.join("original.txt"));
            let _ = std::fs::remove_dir(bin);
            let _ = std::fs::remove_dir(&self.0);
        }
    }

    #[test]
    fn same_original_name_cannot_restore_different_file_identity() {
        let dir = UndoFixture::new();
        let source = dir.0.join("original.txt");
        let bin = volume::BinVolume {
            root: dir.0.join("test-bin"),
            volume: "C:".into(),
            drive_root: r"C:\".into(),
        };
        std::fs::create_dir(&bin.root).unwrap();
        std::fs::write(&source, b"data").unwrap();
        let paths = [source.to_string_lossy().into_owned()];
        let mut captured = capture_delete_proofs(&paths);
        let mut proof = captured.pop().unwrap();
        proof.finished_ms = chrono::Utc::now().timestamp_millis();
        let proofs = HashMap::from([(path_key(&source), &proof)]);
        std::fs::rename(&source, bin.root.join("$Rcorrect")).unwrap();
        std::fs::write(bin.root.join("$Rwrong"), b"data").unwrap();
        for key in ["correct", "wrong"] {
            write_metadata(
                &bin.root.join(format!("$I{key}")),
                &source,
                proof.finished_ms,
            );
        }
        let matched: Vec<_> = std::fs::read_dir(&bin.root)
            .unwrap()
            .flatten()
            .filter_map(|entry| index_record(&entry, &bin, &proofs, proof.started_ms))
            .map(|item| item.record_key)
            .collect();
        assert_eq!(matched, ["correct"]);
    }
}
