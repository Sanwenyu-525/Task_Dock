//! 提示词模板与版本。

use super::*;

/// Agent 提示词版本读取上限：单次响应必须落在 MCP 256 KiB body 内。
/// 超过该上限的 512 KiB 提示词不允许经 Agent 一次读出，避免用 UI 大正文放大 IPC。
pub const MAX_AGENT_PROMPT_BYTES: usize = 240 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPromptTemplate {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub version_count: i64,
    pub default_version_id: Option<String>,
    pub default_version_no: Option<i64>,
    pub default_content_hash: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// 提示词版本正文与元数据：正文只在 `comic.prompt.get` 返回，并受 240 KiB 上限。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentPromptVersion {
    pub id: String,
    pub project_id: String,
    pub template_id: String,
    pub template_name: String,
    pub category: String,
    pub version_no: i64,
    pub content: String,
    pub content_hash: String,
    pub variables: Vec<String>,
    pub change_note: String,
    pub is_default: bool,
    pub created_at: String,
    pub template_updated_at: String,
}

pub fn list_prompts(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentPromptTemplate>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let total: i64 = conn.query_row(
            "SELECT COUNT(*) FROM comic_prompt_templates WHERE project_id = ?1",
            [&project],
            |row| row.get(0),
        )?;
        let total = u32::try_from(total)
            .map_err(|_| AppError::Validation("提示词模板数量超出可用范围".into()))?;
        let mut stmt = conn.prepare(
            "SELECT t.id, t.project_id, t.name, t.category, t.description,
                    t.created_at, t.updated_at,
                    (SELECT COUNT(*) FROM comic_prompt_versions v WHERE v.template_id = t.id),
                    (SELECT v.id FROM comic_prompt_versions v
                      WHERE v.template_id = t.id AND v.is_default = 1),
                    (SELECT v.version_no FROM comic_prompt_versions v
                      WHERE v.template_id = t.id AND v.is_default = 1),
                    (SELECT v.content_hash FROM comic_prompt_versions v
                      WHERE v.template_id = t.id AND v.is_default = 1)
             FROM comic_prompt_templates t
             WHERE t.project_id = ?1
             ORDER BY t.updated_at DESC, t.name COLLATE NOCASE
             LIMIT ?2 OFFSET ?3",
        )?;
        let rows = stmt.query_map(params![project, limit, offset], |row| {
            Ok(AgentPromptTemplate {
                id: row.get(0)?,
                project_id: row.get(1)?,
                name: row.get(2)?,
                category: row.get(3)?,
                description: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
                version_count: row.get(7)?,
                default_version_id: row.get(8)?,
                default_version_no: row.get(9)?,
                default_content_hash: row.get(10)?,
            })
        })?;
        let items = rows.collect::<Result<Vec<_>, _>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

pub fn get_prompt(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    version_id: &str,
) -> AppResult<AgentPromptVersion> {
    let prompt = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let prompt = conn
            .query_row(
                "SELECT v.id, t.project_id, v.template_id, t.name, t.category, v.version_no,
                        v.content, v.variables_json, v.content_hash, v.change_note,
                        v.is_default, v.created_at, t.updated_at
                 FROM comic_prompt_versions v
                 JOIN comic_prompt_templates t ON t.id = v.template_id
                 WHERE v.id = ?1 AND t.project_id = ?2",
                params![version_id, project],
                |row| {
                    let variables_json: String = row.get(7)?;
                    Ok(AgentPromptVersion {
                        id: row.get(0)?,
                        project_id: row.get(1)?,
                        template_id: row.get(2)?,
                        template_name: row.get(3)?,
                        category: row.get(4)?,
                        version_no: row.get(5)?,
                        content: row.get(6)?,
                        variables: serde_json::from_str(&variables_json).unwrap_or_default(),
                        content_hash: row.get(8)?,
                        change_note: row.get(9)?,
                        is_default: row.get::<_, i64>(10)? != 0,
                        created_at: row.get(11)?,
                        template_updated_at: row.get(12)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| AppError::NotFound("提示词版本不存在或已被删除".into()))
            .map_err(hide_missing_resource)?;
        if prompt.content.len() > MAX_AGENT_PROMPT_BYTES {
            return Err(AppError::Validation(format!(
                "提示词版本正文超过 {} KiB，不能通过 Agent 读取",
                MAX_AGENT_PROMPT_BYTES / 1024
            )));
        }
        Ok(prompt)
    })?;

    let audit_detail = format!(
        "提示词版本读取：template={} version={} bytes={}",
        prompt.template_id,
        prompt.version_no,
        prompt.content.len()
    );
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "comic.prompt.get",
            resource_kind: "comic.prompt_version",
            resource_id: &prompt.id,
            project_id: &prompt.project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: &audit_detail,
            revision: None,
            duration_ms: 0,
        },
    );
    Ok(prompt)
}
