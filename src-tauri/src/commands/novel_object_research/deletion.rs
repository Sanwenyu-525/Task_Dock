//! 完整持久行逐条进入摘要；删除预览只公开计数，不返回笔记或作者说明。
use super::*;
use sha2::{Digest, Sha256};

#[derive(Serialize)]
pub(crate) struct ObjectResearchDeletionFingerprint {
    pub count: usize,
    pub sha256: String,
}

pub(crate) fn object_research_deletion_fingerprint_in_conn(
    conn: &Connection,
    project_id: &str,
    target_kind: &str,
    target_id: &str,
) -> AppResult<ObjectResearchDeletionFingerprint> {
    target_descriptor(target_kind)?;
    let mut statement = conn.prepare(
        "SELECT id,project_id,target_kind,target_id,target_title,link_id,note_id,note_title,
            note_revision,source_excerpts,applied_text,created_at
         FROM novel_object_research WHERE project_id=?1 AND target_kind=?2 AND target_id=?3
         ORDER BY id",
    )?;
    let mut rows = statement.query(params![project_id, target_kind, target_id])?;
    let mut hasher = Sha256::new();
    let mut count = 0;
    while let Some(row) = rows.next()? {
        let fields = (0..12)
            .map(|index| {
                use rusqlite::types::Value as SqlValue;
                Ok(match row.get::<_, SqlValue>(index)? {
                    SqlValue::Null => serde_json::Value::Null,
                    SqlValue::Integer(value) => serde_json::json!(value),
                    SqlValue::Real(value) => serde_json::json!({"sqliteRealBits": value.to_bits()}),
                    SqlValue::Text(value) => serde_json::json!(value),
                    SqlValue::Blob(value) => serde_json::json!({"sqliteBlob":value}),
                })
            })
            .collect::<rusqlite::Result<Vec<_>>>()?;
        hasher.update(serde_json::to_vec(&fields)?);
        hasher.update(b"\n");
        count += 1;
    }
    Ok(ObjectResearchDeletionFingerprint {
        count,
        sha256: hasher
            .finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect(),
    })
}
