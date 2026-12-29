use super::EvidenceDetail;
use crate::{
    collab::{
        model::{MAX_TEXT_EVIDENCE_BYTES, MAX_VISUAL_ASSET_READ_BYTES},
        util::{assert_file_in_root, collab_evidence_root},
    },
    commands::development_workspace::{load_build_record, verify_build_commit},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{io::Read, path::Path};

/// Shared scoped, bounded digest check. Preview captures its already-bounded
/// bytes; publish verification streams without capturing a copy. Required
/// release evidence additionally binds stored size and uses the existing
/// rooted ordinary-file handle guard from artifact verification.
pub(super) fn checked_collab_bytes(
    path: &Path,
    sha: &str,
    limit: u64,
    expected_size: Option<u64>,
    capture: bool,
) -> Result<Vec<u8>, &'static str> {
    checked_collab_bytes_in_root(&collab_evidence_root(),path,sha,limit,expected_size,capture)
}

pub(super) fn checked_collab_bytes_in_root(
    root:&Path, path:&Path, sha:&str, limit:u64, expected_size:Option<u64>, capture:bool,
)->Result<Vec<u8>, &'static str>{
    let canonical = assert_file_in_root(path, root, "证据")
        .map_err(|_| "证据文件已缺失、不可访问或超出入库目录")?;
    checked_collab_bytes_at(root,path,&canonical,sha,limit,expected_size,capture)
}

fn checked_collab_bytes_at(
    root: &Path,
    path: &Path,
    canonical: &Path,
    sha: &str,
    limit: u64,
    expected_size: Option<u64>,
    capture: bool,
) -> Result<Vec<u8>, &'static str> {
    if let Some(size) = expected_size {
        if size > limit || !std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file()) {
            return Err("必需证据不再符合入库大小或普通文件契约");
        }
        let root = root.canonicalize()
            .map_err(|_| "证据入库目录不可访问")?;
        let checked = crate::development_lifecycle::artifact_tests::safe_file::with_rooted_file(
            &root, canonical, size, |file| streaming_collab_bytes(file, sha, size, Some(size), capture),
        ).map_err(|_| "必需证据路径、大小或文件身份已变化，请重新核对")??;
        // The user-facing stored path must still resolve to the same rooted
        // ordinary path. No claim about external changes after preflight ends.
        if !assert_file_in_root(path, &root, "证据").is_ok_and(|p| p == canonical)
            || !std::fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file())
        {
            return Err("必需证据路径已变化，请重新核对");
        }
        return Ok(checked);
    }
    // Existing preview uses the same bounded digest and the existing path
    // eligibility, without inheriting the publication-specific size policy.
    let mut file = std::fs::File::open(canonical).map_err(|_| "证据文件读取失败")?;
    streaming_collab_bytes(&mut file, sha, limit, None, capture)
}

fn streaming_collab_bytes(
    file: &mut std::fs::File,
    sha: &str,
    limit: u64,
    expected_size: Option<u64>,
    capture: bool,
) -> Result<Vec<u8>, &'static str> {
    let over_limit = if expected_size.is_some() {
        "必需证据文件超过受控读取上限或入库大小已改变"
    } else {
        "证据正文超过受控预览上限"
    };
    let mut reader = file.take(limit.saturating_add(1));
    let mut hash = Sha256::new();
    let mut count = 0u64;
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buffer).map_err(|_| "证据文件读取失败")?;
        if n == 0 {
            break;
        }
        count += n as u64;
        if count > limit {
            return Err(over_limit);
        }
        hash.update(&buffer[..n]);
        if capture {
            bytes.extend_from_slice(&buffer[..n]);
        }
    }
    if expected_size.is_some_and(|size| size != count) {
        return Err("必需证据文件大小与入库记录不一致");
    }
    if format!("{:x}", hash.finalize()) != sha {
        return Err("证据文件内容已改变，与入库 SHA-256 不一致");
    }
    Ok(bytes)
}


pub(super) fn collab(detail: &mut EvidenceDetail) {
    let record = detail
        .record
        .as_mut()
        .expect("scoped record")
        .as_object_mut()
        .expect("row object");
    let path = record
        .remove("path")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    record.insert(
        "filename".into(),
        Path::new(&path)
            .file_name()
            .and_then(|p| p.to_str())
            .unwrap_or("evidence")
            .into(),
    );
    let mime = record
        .get("mime")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let sha = record
        .get("sha256")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    detail.mime = Some(mime.clone());
    let text = matches!(
        mime.as_str(),
        "text/plain" | "text/markdown" | "application/json"
    );
    let image = matches!(
        mime.as_str(),
        "image/png" | "image/jpeg" | "image/webp" | "image/gif"
    );
    let limit = if text {
        MAX_TEXT_EVIDENCE_BYTES as u64
    } else {
        MAX_VISUAL_ASSET_READ_BYTES
    };
    let bytes = (|| {
        // Preserve the original preview contract, including missing/escaped
        // paths taking precedence over an unsupported preview MIME.
        let canonical = assert_file_in_root(Path::new(&path), &collab_evidence_root(), "证据")
            .map_err(|_| "证据文件已缺失、不可访问或超出入库目录")?;
        if !text && !image {
            return Err("此附件格式暂不支持正文预览；原记录仍可查阅");
        }
        checked_collab_bytes_at(&collab_evidence_root(),Path::new(&path), &canonical, &sha, limit, None, true)
    })();
    match bytes {
        Ok(bytes) if text => match String::from_utf8(bytes) {
            Ok(text) => detail.text = Some(text),
            Err(_) => detail.unavailable("证据正文不是有效 UTF-8 文本"),
        },
        Ok(bytes) => {
            detail.preview_data_url = Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
        }
        Err(reason) => detail.unavailable(reason),
    }
}

pub(super) fn build(detail: &mut EvidenceDetail) {
    let record = detail
        .record
        .as_mut()
        .expect("scoped record")
        .as_object_mut()
        .expect("row object");
    let repo = record
        .remove("_repo_root")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default();
    let id = record
        .get("build_id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_owned();
    let scoped = record["dev_project_id"]
        .as_str()
        .is_some_and(|v| !v.is_empty());
    match load_build_record(&repo, &id) {
        Ok((ledger, build)) => {
            detail.build_commit_verification =
                Some(verify_build_commit(&repo, &ledger, &build, scoped));
            detail.text = serde_json::to_string_pretty(&build).ok();
            detail.record.as_mut().expect("scoped record")["build"] = build;
            detail.mime = Some("application/json".into());
        }
        Err(reason) => detail.unavailable(reason),
    }
}
