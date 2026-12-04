//! 条目属性、传输预览与目录统计。

use super::*;

/// 条目属性（查看用；目录子项计数有上限，超出标 truncated）。
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FsStat {
    pub path: String,
    pub exists: bool,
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

pub fn stat_path(raw: &str) -> FsStat {
    let path = match validate_abs_path(raw) {
        Ok(p) => p,
        Err(_) => {
            return FsStat {
                path: raw.to_string(),
                exists: false,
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
    let meta = fs::symlink_metadata(&path);
    let Ok(meta) = meta else {
        return FsStat {
            path: raw.to_string(),
            exists: false,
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
        };
    };
    let attrs = meta.file_attributes();
    let readonly = attrs & 0x1 != 0;
    let hidden = attrs & FILE_ATTRIBUTE_HIDDEN != 0;
    let is_dir = meta.is_dir();
    let (child_count, child_truncated) = if is_dir {
        let mut n: u64 = 0;
        let mut truncated = false;
        if let Ok(read) = fs::read_dir(&path) {
            for _item in read {
                n += 1;
                if n >= 20_000 {
                    truncated = true;
                    break;
                }
            }
        }
        (Some(n), truncated)
    } else {
        (None, false)
    };
    FsStat {
        path: path.to_string_lossy().into_owned(),
        exists: true,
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
            if fs::symlink_metadata(&candidate).is_ok() {
                let kind = fs::symlink_metadata(&candidate)
                    .map(|m| {
                        if m.file_type().is_symlink()
                            || m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                        {
                            "link"
                        } else if m.is_dir() {
                            "dir"
                        } else {
                            "file"
                        }
                    })
                    .unwrap_or("file");
                preview.conflicts.push(PreviewConflict {
                    source: src.to_string_lossy().into_owned(),
                    target: candidate.to_string_lossy().into_owned(),
                    kind,
                });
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
