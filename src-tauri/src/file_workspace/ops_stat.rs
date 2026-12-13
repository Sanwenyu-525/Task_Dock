//! 条目属性、传输预览与目录统计。

use super::*;

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FsMetadataError {
    NotFound,
    PermissionDenied,
    Unreachable,
    Unreadable,
}

fn metadata_error(path: &Path, error: &std::io::Error) -> FsMetadataError {
    use super::paths::{classify_probe_error, DirProbeStatus};

    match classify_probe_error(path, error) {
        DirProbeStatus::NotFound => FsMetadataError::NotFound,
        DirProbeStatus::Denied => FsMetadataError::PermissionDenied,
        DirProbeStatus::Unreachable => FsMetadataError::Unreachable,
        _ => FsMetadataError::Unreadable,
    }
}

#[cfg(test)]
#[test]
fn metadata_error_codes_distinguish_missing_denied_and_unavailable() {
    use std::io::{Error, ErrorKind};

    let path = Path::new(r"C:\fixtures\item.txt");
    for (error, code) in [
        (Error::from(ErrorKind::NotFound), "notFound"),
        (Error::from(ErrorKind::PermissionDenied), "permissionDenied"),
        (Error::from_raw_os_error(53), "unreachable"),
        (Error::from(ErrorKind::Other), "unreadable"),
    ] {
        assert_eq!(serde_json::to_value(metadata_error(path, &error)).unwrap(), code);
    }
}

/// 条目属性（查看用；目录子项计数有上限，超出标 truncated）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsStat {
    pub path: String,
    pub exists: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metadata_error: Option<FsMetadataError>,
    pub kind: &'static str,
    pub size: Option<u64>,
    pub created_ms: Option<i64>,
    pub modified_ms: Option<i64>,
    /// 最后访问时间；Windows 可能延迟更新（Lazy Update），前端需标注仅供参考。
    pub accessed_ms: Option<i64>,
    /// Windows 属性位的小写代码（readonly/hidden/system/...）；前端本地化。
    pub attributes: Vec<&'static str>,
    pub readonly: bool,
    pub hidden: bool,
    pub child_count: Option<u64>,
    pub child_truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer_identity: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer_decision_version: Option<u8>,
}

fn count_children(
    entries: impl Iterator<Item = std::io::Result<fs::DirEntry>>,
) -> (Option<u64>, bool) {
    let mut count = 0;
    for entry in entries {
        if entry.is_err() {
            return (None, false);
        }
        if count == 20_000 {
            return (Some(count), true);
        }
        count += 1;
    }
    (Some(count), false)
}

#[cfg(test)]
#[test]
fn unreadable_directory_entries_are_not_counted_as_empty() {
    assert_eq!(count_children(std::iter::empty()), (Some(0), false));
    assert_eq!(
        count_children(std::iter::once(Err(
            std::io::ErrorKind::PermissionDenied.into()
        ))),
        (None, false)
    );
}

pub fn stat_path(raw: &str) -> FsStat {
    let path = match validate_abs_path(raw) {
        Ok(p) => p,
        Err(_) => {
            return FsStat {
                path: raw.to_string(),
                exists: false,
                metadata_error: None,
                kind: "missing",
                size: None,
                created_ms: None,
                modified_ms: None,
                accessed_ms: None,
                attributes: Vec::new(),
                readonly: false,
                hidden: false,
                child_count: None,
                child_truncated: false,
                transfer_identity: None,
                transfer_decision_version: None,
            }
        }
    };
    let meta = match fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(error) => return FsStat {
            path: raw.to_string(),
            exists: false,
            metadata_error: Some(metadata_error(&path, &error)),
            kind: "missing",
            size: None,
            created_ms: None,
            modified_ms: None,
            accessed_ms: None,
            attributes: Vec::new(),
            readonly: false,
            hidden: false,
            child_count: None,
            child_truncated: false,
            transfer_identity: None,
            transfer_decision_version: None,
        },
    };
    let attrs = meta.file_attributes();
    let readonly = attrs & 0x1 != 0;
    let hidden = attrs & FILE_ATTRIBUTE_HIDDEN != 0;
    let is_dir = meta.is_dir();
    let (child_count, child_truncated) = if is_dir {
        fs::read_dir(&path).map_or((None, false), count_children)
    } else {
        (None, false)
    };
    FsStat {
        path: path.to_string_lossy().into_owned(),
        exists: true,
        metadata_error: None,
        kind: if is_dir {
            "dir"
        } else if meta.file_type().is_symlink() {
            "link"
        } else {
            "file"
        },
        size: (!is_dir).then_some(meta.len()),
        created_ms: meta.created().ok().map(|t| unix_ms(t)),
        modified_ms: meta.modified().ok().map(|t| unix_ms(t)),
        accessed_ms: meta.accessed().ok().map(|t| unix_ms(t)),
        attributes: attribute_names(attrs),
        readonly,
        hidden,
        child_count,
        child_truncated,
        transfer_identity: None,
        transfer_decision_version: None,
    }
}

/// 操作预演最多统计的条目数；超过即标记不完整，不无限递归。
pub(crate) const PREVIEW_MAX_ITEMS: usize = 50_000;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PreviewConflict {
    pub source: String,
    pub target: String,
    /// file | dir | link
    pub kind: &'static str,
}

/// 只读操作预演结果：不复制、不移动、不删除任何文件。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OperationPreview {
    /// copy | move
    pub effect: String,
    pub items: usize,
    pub files: usize,
    pub dirs: usize,
    pub bytes: u64,
    pub conflicts: Vec<PreviewConflict>,
    pub inaccessible: Vec<String>,
    pub duplicates: Vec<String>,
    pub warnings: Vec<String>,
    /// false = 触达条目/深度/读取上限，统计不完整；UI 必须如实提示。
    pub complete: bool,
}

pub(crate) fn measure_tree(
    path: &Path,
    depth: usize,
    items: &mut usize,
    files: &mut usize,
    dirs: &mut usize,
    bytes: &mut u64,
    inaccessible: &mut Vec<String>,
    max_items: usize,
) -> bool {
    if depth > MAX_RECURSE_DEPTH || *items >= max_items {
        return false;
    }
    *items += 1;
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(_) => {
            // 源消失/无权限/被占用：未知字节数不得当作零字节成功，
            // 必须进入 inaccessible 并把整次统计标记为不完整。
            inaccessible.push(path.to_string_lossy().into_owned());
            return false;
        }
    };
    let is_reparse =
        meta.file_type().is_symlink() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0;
    if meta.is_dir() && !is_reparse {
        *dirs += 1;
        let Ok(read) = fs::read_dir(path) else {
            return false;
        };
        let mut complete = true;
        for item in read {
            if *items >= max_items {
                return false;
            }
            let Ok(item) = item else {
                complete = false;
                continue;
            };
            complete &= measure_tree(
                &item.path(),
                depth + 1,
                items,
                files,
                dirs,
                bytes,
                inaccessible,
                max_items,
            );
        }
        complete
    } else {
        *files += 1;
        *bytes = bytes.saturating_add(meta.len());
        true
    }
}

/// 预演复制/移动：统计条目/字节，检测同名冲突、无权限源与重复源。
/// 目标目录必须是已存在的目录；源位于目标内（移动进自身子树）直接拒绝。
pub fn preview_transfer(
    paths: &[String],
    target_dir: &str,
    effect: &str,
) -> AppResult<OperationPreview> {
    preview_transfer_with_target_probe(paths, target_dir, effect, |path| {
        fs::symlink_metadata(path)
    })
}

fn preview_transfer_with_target_probe(
    paths: &[String],
    target_dir: &str,
    effect: &str,
    mut probe_target: impl FnMut(&Path) -> std::io::Result<fs::Metadata>,
) -> AppResult<OperationPreview> {
    let effect = match effect {
        "copy" | "move" => effect,
        other => {
            return Err(AppError::Validation(format!(
                "不支持的操作预演类型: {other}"
            )))
        }
    };
    if paths.is_empty() {
        return Err(AppError::Validation("没有需要预演的文件".into()));
    }
    let target = validate_dir(&validate_abs_path(target_dir)?)?;
    let mut preview = OperationPreview {
        effect: effect.to_string(),
        items: 0,
        files: 0,
        dirs: 0,
        bytes: 0,
        conflicts: Vec::new(),
        inaccessible: Vec::new(),
        duplicates: Vec::new(),
        warnings: Vec::new(),
        complete: true,
    };
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for raw in paths {
        let src = match validate_abs_path(raw) {
            Ok(path) => path,
            Err(_) => {
                // 无法可靠统计的条目必须影响 complete：UI 据此禁止直接确认。
                preview.inaccessible.push(raw.clone());
                preview.complete = false;
                continue;
            }
        };
        let key = path_key(&src);
        if !seen.insert(key) {
            preview.duplicates.push(src.to_string_lossy().into_owned());
            continue;
        }
        let meta = match fs::symlink_metadata(&src) {
            Ok(meta) => meta,
            Err(_) => {
                // 源文件消失/无权限：进入 inaccessible 且统计不完整，不当零字节成功。
                preview
                    .inaccessible
                    .push(src.to_string_lossy().into_owned());
                preview.complete = false;
                continue;
            }
        };
        if meta.is_dir() && is_under(&target, &src) {
            return Err(AppError::Validation(format!(
                "目标目录位于源目录内: {}",
                src.display()
            )));
        }
        if let Some(name) = src.file_name() {
            let candidate = target.join(name);
            match probe_target(&candidate) {
                Ok(meta) => {
                    let kind = if meta.file_type().is_symlink()
                        || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                    {
                        "link"
                    } else if meta.is_dir() {
                        "dir"
                    } else {
                        "file"
                    };
                    preview.conflicts.push(PreviewConflict {
                        source: src.to_string_lossy().into_owned(),
                        target: candidate.to_string_lossy().into_owned(),
                        kind,
                    });
                }
                Err(error) if metadata_error(&candidate, &error) == FsMetadataError::NotFound => {}
                Err(_) => {
                    // 和现有部分执行契约保持一致：不可访问集合按源路径过滤。
                    preview.inaccessible.push(src.to_string_lossy().into_owned());
                    preview.complete = false;
                }
            }
        }
        preview.complete &= measure_tree(
            &src,
            0,
            &mut preview.items,
            &mut preview.files,
            &mut preview.dirs,
            &mut preview.bytes,
            &mut preview.inaccessible,
            PREVIEW_MAX_ITEMS,
        );
    }
    if !preview.complete {
        preview.warnings.push(
            "存在无法读取的条目或触达条目/深度上限，统计不完整；执行前请缩小范围或解决权限问题"
                .into(),
        );
    }
    Ok(preview)
}

#[cfg(test)]
#[test]
fn target_probe_failure_is_not_a_complete_conflict_preview() {
    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let fixture = Fixture(std::env::temp_dir().join(format!("td-preview-target-{}", uuid::Uuid::new_v4())));
    let src = fixture.0.join("source");
    let dst = fixture.0.join("target");
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(dst.join("present")).unwrap();
    let names = ["absent", "unreadable", "present"];
    let paths = names.map(|name| {
        let path = src.join(name);
        fs::write(&path, b"fixture").unwrap();
        path.to_string_lossy().into_owned()
    });

    let mut probed = Vec::new();
    let report = preview_transfer_with_target_probe(
        &paths, dst.to_str().unwrap(), "copy", |path| {
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            if name == "unreadable" {
                probed.push(name);
                Err(std::io::ErrorKind::PermissionDenied.into())
            } else {
                probed.push(name);
                fs::symlink_metadata(path)
            }
        },
    ).unwrap();

    assert_eq!(probed, names);
    assert!(!report.complete);
    assert_eq!(report.items, 3);
    assert_eq!(report.inaccessible, vec![paths[1].clone()]);
    assert_eq!(report.conflicts.len(), 1);
    assert_eq!(report.conflicts[0].kind, "dir");
    assert_eq!(report.conflicts[0].target, dst.join("present").to_string_lossy());
    assert!(!report.warnings.is_empty());

    let absent = preview_transfer(&paths[..1], dst.to_str().unwrap(), "move").unwrap();
    assert!(absent.complete);
    assert!(absent.inaccessible.is_empty());
    assert!(absent.conflicts.is_empty());
}
