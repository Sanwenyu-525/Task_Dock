//! 剧集读取与剧本替换。

use super::*;

pub fn list_episodes(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentEpisodeSummary>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    // 授权、总数、页内容与每条 revision 必须来自同一 SQLite 快照。
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let (rows, total) = comic_episode_list_page_in_conn(conn, &project, limit, offset)?;
        let items = rows
            .into_iter()
            .map(|row| episode_dto(conn, row))
            .collect::<AppResult<Vec<_>>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

/// 单集元数据：返回摘要、剧本长度与 revision，但不返回剧本正文。
pub fn get_episode(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
) -> AppResult<AgentEpisodeSummary> {
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let episode =
            read_episode_in_project(conn, &project, episode_id).map_err(hide_missing_resource)?;
        episode_dto(conn, episode)
    })
}

/// 有界读取剧本正文。
///
/// 单次最多 `MAX_SCRIPT_CHUNK_BYTES`，且总剧本超过 `MAX_SCRIPT_BYTES` 时拒绝，
/// 避免把 8 MiB 剧本整体塞进一次 Agent 响应。每次读取写一条不含正文的审计记录。
pub fn read_episode_script(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
    offset: Option<i64>,
    limit: Option<i64>,
) -> AppResult<AgentEpisodeScript> {
    let offset_value = offset.unwrap_or(0);
    let limit_value = limit.unwrap_or(DEFAULT_SCRIPT_CHUNK_BYTES);
    if offset_value < 0 {
        return Err(AppError::Validation("offset 必须是非负整数".into()));
    }
    if !(MIN_SCRIPT_CHUNK_BYTES..=MAX_SCRIPT_CHUNK_BYTES).contains(&limit_value) {
        return Err(AppError::Validation(format!(
            "limit 必须在 {MIN_SCRIPT_CHUNK_BYTES}–{MAX_SCRIPT_CHUNK_BYTES} 字节之间"
        )));
    }

    let page = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let episode =
            read_episode_in_project(conn, &project, episode_id).map_err(hide_missing_resource)?;
        let snapshot =
            read_revision_snapshot(conn, "comic.episode", &episode.id, &episode.updated_at)?;
        let script = episode.script;
        if script.len() > MAX_SCRIPT_BYTES {
            return Err(AppError::Validation(format!(
                "剧本超过 {} MiB，无法通过 Agent 分页读取",
                MAX_SCRIPT_BYTES / (1024 * 1024)
            )));
        }
        let total_bytes = script.len();
        let start = usize::try_from(offset_value)
            .map_err(|_| AppError::Validation("offset 超出可用范围".into()))?;
        if start > total_bytes {
            return Err(AppError::Validation("offset 超出剧本长度".into()));
        }
        if !script.is_char_boundary(start) {
            return Err(AppError::Validation(
                "offset 必须落在 UTF-8 字符边界".into(),
            ));
        }
        let requested_end = start
            .saturating_add(usize::try_from(limit_value).unwrap_or(usize::MAX))
            .min(total_bytes);
        let mut end = requested_end;
        while end > start && !script.is_char_boundary(end) {
            end -= 1;
        }
        let returned_bytes = end.saturating_sub(start);
        let next_offset = if end < total_bytes {
            Some(end as i64)
        } else {
            None
        };
        Ok(AgentEpisodeScript {
            project_id: episode.project_id,
            episode_id: episode.id,
            revision: snapshot.revision,
            updated_at: snapshot.updated_at,
            offset: offset_value,
            limit: limit_value,
            total_bytes: total_bytes as i64,
            returned_bytes: returned_bytes as i64,
            script: script[start..end].to_string(),
            next_offset,
        })
    })?;

    let audit_detail = format!(
        "剧本分页读取：offset={} limit={} returned={} total={}",
        page.offset, page.limit, page.returned_bytes, page.total_bytes
    );
    store::log_activity(
        db,
        &store::ActivityEntry {
            principal,
            action: "comic.episode.script.read",
            resource_kind: "comic.episode",
            resource_id: &page.episode_id,
            project_id: &page.project_id,
            request_id: "",
            success: true,
            error_code: "",
            detail: &audit_detail,
            revision: Some(page.revision),
            duration_ms: 0,
        },
    );
    Ok(page)
}

pub(crate) fn recover_episode_script(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
) -> AppResult<(AgentEpisodeSummary, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
    let episode =
        read_episode_in_project(conn, &project, episode_id).map_err(hide_missing_resource)?;
    let summary = episode_dto(conn, episode)?;
    let revision = summary.revision;
    Ok((summary, revision))
}

/// REST 幂等恢复：只读已提交剧集，重建 `{ episode, revision }`。
pub fn rebuild_committed_episode_script(
    db: &Db,
    principal: &Principal,
    episode_id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project =
            owner_project_id(conn, "comic_episodes", episode_id).map_err(hide_missing_resource)?;
        let (episode, revision) = recover_episode_script(conn, principal, &project, episode_id)?;
        Ok(serde_json::json!({ "episode": episode, "revision": revision }))
    })
}

/// 受控剧本全文替换。
///
/// 只接受 `content`，不改变剧集标题、状态、进度、出场角色或排序。
/// 现有剧本超过 240 KiB 时一律拒绝（包括“只写一小段”），避免 Agent
/// 通过截断或重写把 UI 的长剧本静默缩短。
pub fn update_episode_script_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
    content: &str,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentEpisodeSummary, i64)> {
    if content.len() > MAX_AGENT_SCRIPT_BYTES {
        return Err(AppError::Validation(format!(
            "剧本内容超过 Agent 写入上限 {} KiB",
            MAX_AGENT_SCRIPT_BYTES / 1024
        )));
    }
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    let before =
        read_episode_in_project(conn, &project, episode_id).map_err(hide_missing_resource)?;
    if before.script.len() > MAX_AGENT_SCRIPT_BYTES {
        return Err(AppError::Validation(format!(
            "现有剧本超过 {} KiB，拒绝 Agent 全文替换；请由 UI 继续编辑",
            MAX_AGENT_SCRIPT_BYTES / 1024
        )));
    }
    let snapshot = read_revision_snapshot(conn, "comic.episode", episode_id, &before.updated_at)?;
    if snapshot.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：expectedRevision={expected_revision}，当前 revision={}",
            snapshot.revision
        )));
    }
    let saved_at = comic_episode_script_update_in_conn(conn, &project, episode_id, content)?;
    let revision = bump_revision_from(
        conn,
        "comic.episode",
        episode_id,
        Some(expected_revision),
        principal,
        &before.updated_at,
        &saved_at,
        "",
    )?;
    guard.record_operation(conn, "comic.episode", episode_id)?;
    let episode = read_episode_in_project(conn, &project, episode_id)?;
    Ok((episode_dto(conn, episode)?, revision))
}

/// REST/CLI 事务入口：调用方已持有 `WriteGuard`。
#[allow(clippy::too_many_arguments)]
pub(crate) fn update_episode_script_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
    content: &str,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentEpisodeSummary, i64)> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = update_episode_script_in_conn(
            conn,
            principal,
            project_ref,
            episode_id,
            content,
            expected_revision,
            guard,
        )?;
        guard.complete(conn)?;
        Ok(value)
    })
}

/// CLI 入口：`requestId` 幂等、事务模板与分镜/素材写入一致。
#[allow(clippy::too_many_arguments)]
pub(crate) fn update_episode_script_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: &str,
    content: &str,
    expected_revision: i64,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentEpisodeSummary, i64)> {
    let payload = serde_json::json!({
        "projectId": project_ref,
        "episodeId": episode_id,
        "content": content,
        "expectedRevision": expected_revision,
    });
    super::idempotency::execute(
        db,
        principal,
        "comic.episode.script.update",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _kind, id| recover_episode_script(conn, principal, project_ref, id),
        |conn, stacked| {
            update_episode_script_in_conn(
                conn,
                principal,
                project_ref,
                episode_id,
                content,
                expected_revision,
                stacked,
            )
        },
    )
}
