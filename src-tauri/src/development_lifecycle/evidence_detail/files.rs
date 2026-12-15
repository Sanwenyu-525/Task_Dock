use super::EvidenceDetail;
use crate::{
    collab::{
        model::{MAX_TEXT_EVIDENCE_BYTES, MAX_VISUAL_ASSET_READ_BYTES},
        util::{assert_file_in_root, collab_evidence_root, sha256_bytes},
    },
    commands::development_workspace::{load_build_record, verify_build_commit},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{io::Read, path::Path};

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
        let path = assert_file_in_root(Path::new(&path), &collab_evidence_root(), "证据")
            .map_err(|_| "证据文件已缺失、不可访问或超出入库目录")?;
        if !text && !image {
            return Err("此附件格式暂不支持正文预览；原记录仍可查阅");
        }
        let mut bytes = Vec::new();
        std::fs::File::open(path)
            .and_then(|f| f.take(limit + 1).read_to_end(&mut bytes))
            .map_err(|_| "证据文件读取失败")?;
        if bytes.len() as u64 > limit {
            return Err("证据正文超过受控预览上限");
        }
        if sha256_bytes(&bytes) != sha {
            return Err("证据文件内容已改变，与入库 SHA-256 不一致");
        }
        Ok(bytes)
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
