//! Skill 快照。

use super::*;

/// Agent Skill 快照正文读取上限：与 Prompt 一致，单次响应必须落在 MCP 256 KiB body 内。
/// 超过该上限的 1 MiB 快照不允许经 Agent 一次读出，避免把大正文放大到 IPC。
pub const MAX_AGENT_SKILL_SNAPSHOT_BYTES: usize = 240 * 1024;

pub(crate) fn skill_manifest_file_count(raw: &str) -> i64 {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|value| {
            value.as_array().map(|items| {
                items
                    .iter()
                    .filter(|item| item.get("isDir").and_then(|flag| flag.as_bool()) != Some(true))
                    .count() as i64
            })
        })
        .unwrap_or(0)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSkillSnapshotSummary {
    pub id: String,
    pub project_id: String,
    pub source_skill_id: String,
    pub skill_name: String,
    pub declared_version: String,
    pub content_hash: String,
    pub snapshot_fingerprint: String,
    pub file_count: i64,
    pub content_bytes: i64,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSkillSnapshot {
    pub id: String,
    pub project_id: String,
    pub source_skill_id: String,
    pub skill_name: String,
    pub declared_version: String,
    pub content_hash: String,
    pub files_manifest_hash: String,
    pub snapshot_fingerprint: String,
    pub file_count: i64,
    pub content_bytes: i64,
    pub content: String,
    pub created_at: String,
}

pub fn list_skill_snapshots(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    skill_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentSkillSnapshotSummary>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    let skill_id = skill_id.map(str::trim).filter(|value| !value.is_empty());
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM comic_skill_snapshots
             WHERE project_id = ?1 AND (?2 IS NULL OR source_skill_id = ?2)",
            params![project, skill_id],
            |row| row.get(0),
        )?;
        let total = u32::try_from(total)
            .map_err(|_| AppError::Validation("Skill 快照数量超出可用范围".into()))?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, source_skill_id, skill_name, declared_version,
                    content_hash, snapshot_fingerprint, files_manifest_json,
                    length(CAST(content_snapshot AS BLOB)) AS content_bytes, created_at
             FROM comic_skill_snapshots
             WHERE project_id = ?1 AND (?2 IS NULL OR source_skill_id = ?2)
             ORDER BY created_at DESC, id DESC
             LIMIT ?3 OFFSET ?4",
        )?;
        let rows = stmt.query_map(params![project, skill_id, limit, offset], |row| {
            let manifest: String = row.get(7)?;
            Ok(AgentSkillSnapshotSummary {
                id: row.get(0)?,
                project_id: row.get(1)?,
                source_skill_id: row.get(2)?,
                skill_name: row.get(3)?,
                declared_version: row.get(4)?,
                content_hash: row.get(5)?,
                snapshot_fingerprint: row.get(6)?,
                file_count: skill_manifest_file_count(&manifest),
                content_bytes: row.get(8)?,
                created_at: row.get(9)?,
            })
        })?;
        let items = rows.collect::<Result<Vec<_>, _>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

pub fn get_skill_snapshot(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    snapshot_id: &str,
) -> AppResult<AgentSkillSnapshot> {
    let snapshot = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let snapshot = conn
            .query_row(
                "SELECT id, project_id, source_skill_id, skill_name, declared_version,
                        content_hash, files_manifest_hash, snapshot_fingerprint,
                        files_manifest_json, content_snapshot, created_at
                 FROM comic_skill_snapshots
                 WHERE id = ?1 AND project_id = ?2",
                params![snapshot_id, project],
                |row| {
                    let manifest: String = row.get(8)?;
                    let content: String = row.get(9)?;
                    Ok(AgentSkillSnapshot {
                        id: row.get(0)?,
                        project_id: row.get(1)?,
                        source_skill_id: row.get(2)?,
                        skill_name: row.get(3)?,
                        declared_version: row.get(4)?,
                        content_hash: row.get(5)?,
                        files_manifest_hash: row.get(6)?,
                        snapshot_fingerprint: row.get(7)?,
                        file_count: skill_manifest_file_count(&manifest),
                        content_bytes: content.len() as i64,
                        content,
                        created_at: row.get(10)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("Skill 快照不存在或已被删除".into()))
            .map_err(hide_missing_resource)?;
        if snapshot.content.len() > MAX_AGENT_SKILL_SNAPSHOT_BYTES {
            return Err(AppError::Validation(format!(
                "Skill 快照正文超过 {} KiB，不能通过 Agent 读取",
                MAX_AGENT_SKILL_SNAPSHOT_BYTES / 1024
            )));
        }
        Ok(snapshot)
    })?;

    let audit_detail = format!(
        "Skill 快照读取：source={} bytes={} fingerprint={}",
        snapshot.source_skill_id,
        snapshot.content.len(),
        snapshot.snapshot_fingerprint
    );
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "comic.skill.get",
            resource_kind: "comic.skill_snapshot",
            resource_id: &snapshot.id,
            project_id: &snapshot.project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: &audit_detail,
            revision: None,
            duration_ms: 0,
        },
    );
    Ok(snapshot)
}
