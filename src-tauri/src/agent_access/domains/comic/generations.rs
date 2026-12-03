//! 外部生成记录。

use super::*;

/// Agent 外部生成记录摘要：不含实际提示词正文与上下文明细 JSON，避免一次响应放大。
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentGenerationRun {
    pub id: String,
    pub project_id: String,
    pub episode_id: String,
    pub episode_title: String,
    pub shot_id: Option<String>,
    pub shot_no: Option<i64>,
    pub prompt_version_id: String,
    pub prompt_template_name: String,
    pub prompt_version_no: i64,
    pub prompt_content_hash_snapshot: String,
    pub skill_snapshot_id: Option<String>,
    pub skill_name: Option<String>,
    pub skill_declared_version: Option<String>,
    pub skill_content_hash_snapshot: String,
    pub model_provider: String,
    pub model_name: String,
    pub model_version: String,
    pub seed: String,
    pub input_media_ids: Vec<String>,
    pub output_media_ids: Vec<String>,
    pub external_job_id: String,
    pub note: String,
    pub rendered_prompt_bytes: i64,
    pub created_at: String,
}

impl From<ComicGenerationRun> for AgentGenerationRun {
    fn from(run: ComicGenerationRun) -> Self {
        let rendered_prompt_bytes = run.rendered_prompt_snapshot.len() as i64;
        Self {
            id: run.id,
            project_id: run.project_id,
            episode_id: run.episode_id,
            episode_title: run.episode_title,
            shot_id: run.shot_id,
            shot_no: run.shot_no,
            prompt_version_id: run.prompt_version_id,
            prompt_template_name: run.prompt_template_name,
            prompt_version_no: run.prompt_version_no,
            prompt_content_hash_snapshot: run.prompt_content_hash_snapshot,
            skill_snapshot_id: run.skill_snapshot_id,
            skill_name: run.skill_name,
            skill_declared_version: run.skill_declared_version,
            skill_content_hash_snapshot: run.skill_content_hash_snapshot,
            model_provider: run.model_provider,
            model_name: run.model_name,
            model_version: run.model_version,
            seed: run.seed,
            input_media_ids: run.input_media_ids,
            output_media_ids: run.output_media_ids,
            external_job_id: run.external_job_id,
            note: run.note,
            rendered_prompt_bytes,
            created_at: run.created_at,
        }
    }
}

pub fn list_generations(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: Option<&str>,
    shot_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentGenerationRun>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let (rows, total) = comic_generation_record_list_page_in_conn(
            conn,
            &project,
            episode_id,
            shot_id,
            i64::from(offset),
            i64::from(limit),
        )?;
        let items = rows.into_iter().map(AgentGenerationRun::from).collect();
        Ok((
            items,
            Page::new(limit, offset, total.min(i64::from(u32::MAX)) as u32),
        ))
    })
}

pub(crate) fn create_generation_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    mut input: ComicGenerationRecordInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGenerationRun> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    if input.rendered_prompt_snapshot.len() > MAX_AGENT_GENERATION_PROMPT_BYTES {
        return Err(AppError::Validation(format!(
            "实际提示词超过 {} KiB，不能通过 Agent 登记",
            MAX_AGENT_GENERATION_PROMPT_BYTES / 1024
        )));
    }
    input.project_id = project.clone();
    let run = comic_generation_record_create_in_conn(conn, input)?;
    guard.record_operation(conn, "comic.generation_run", &run.id)?;
    Ok(run.into())
}

pub fn create_generation_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: ComicGenerationRecordInput,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGenerationRun> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let run = create_generation_in_conn(conn, principal, project_ref, input, guard)?;
        guard.complete(conn)?;
        Ok(run)
    })
}

pub(crate) fn recover_generation(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    id: &str,
) -> AppResult<AgentGenerationRun> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
    let owner: Option<String> = conn
        .query_row(
            "SELECT project_id FROM comic_generation_runs WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()?;
    if owner.as_deref() != Some(project.as_str()) {
        return Err(resource_access_error());
    }
    Ok(read_generation_run(conn, id)?.into())
}

pub fn create_generation_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    input: ComicGenerationRecordInput,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<AgentGenerationRun> {
    let payload = serde_json::json!({ "projectId": project_ref, "input": input });
    super::idempotency::execute(
        db,
        principal,
        "comic.generation.create",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _, id| recover_generation(conn, principal, project_ref, id),
        |conn, stacked| create_generation_in_conn(conn, principal, project_ref, input, stacked),
    )
}

pub fn rebuild_committed_generation(
    db: &Db,
    principal: &Principal,
    id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project: String = conn
            .query_row(
                "SELECT project_id FROM comic_generation_runs WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()?
            .ok_or_else(resource_access_error)?;
        let run = recover_generation(conn, principal, &project, id)?;
        Ok(resource_owner_scope(Ok(serde_json::json!(run)))?)
    })
}
