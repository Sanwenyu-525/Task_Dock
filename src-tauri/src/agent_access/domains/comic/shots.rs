//! 分镜读取与重建。

use super::*;

pub fn list_shots(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    episode_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentComicShot>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let (rows, total) = comic_shot_list_page_in_conn(conn, &project, episode_id, limit, offset)
            .map_err(|err| match (episode_id, err) {
                // 过滤参数指向其他项目或不存在的剧集时，不得泄露存在性差异。
                (Some(_), AppError::Validation(_) | AppError::NotFound(_)) => {
                    resource_access_error()
                }
                (_, other) => other,
            })?;
        let items = rows
            .into_iter()
            .map(|shot| {
                let revision =
                    read_revision_snapshot(conn, "comic.shot", &shot.id, &shot.updated_at)?
                        .revision;
                Ok(shot_dto(shot, revision))
            })
            .collect::<AppResult<Vec<_>>>()?;
        Ok((items, Page::new(limit, offset, total)))
    })
}

pub(crate) fn shot_patch_json(patch: &ComicShotPatch) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    if let Some(value) = &patch.description {
        map.insert("description".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.character_ids {
        map.insert("characterIds".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.scene_id {
        map.insert("sceneId".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.dialogue {
        map.insert("dialogue".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.shot_size {
        map.insert("shotSize".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.camera_move {
        map.insert("cameraMove".into(), serde_json::json!(value));
    }
    if let Some(value) = patch.duration_sec {
        let value = serde_json::Number::from_f64(value)
            .map(serde_json::Value::Number)
            .unwrap_or(serde_json::Value::Null);
        map.insert("durationSec".into(), value);
    }
    if let Some(value) = &patch.status {
        map.insert("status".into(), serde_json::json!(value));
    }
    if let Some(value) = &patch.note {
        map.insert("note".into(), serde_json::json!(value));
    }
    serde_json::Value::Object(map)
}

pub(crate) fn recover_shot(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    shot_id: &str,
) -> AppResult<(AgentComicShot, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
    let shot = read_shot_in_project(conn, &project, shot_id).map_err(hide_missing_resource)?;
    let revision = read_revision_snapshot(conn, "comic.shot", shot_id, &shot.updated_at)?.revision;
    Ok((shot_dto(shot, revision), revision))
}

/// REST 幂等恢复：只读已提交分镜，重建 `{ shot, revision }`。
pub fn rebuild_committed_shot(
    db: &Db,
    principal: &Principal,
    shot_id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let project =
            owner_project_id(conn, "comic_shots", shot_id).map_err(hide_missing_resource)?;
        let (shot, revision) = recover_shot(conn, principal, &project, shot_id)?;
        Ok(serde_json::json!({ "shot": shot, "revision": revision }))
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_shot_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    shot_id: &str,
    patch: ComicShotPatch,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentComicShot, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    let before = read_shot_in_project(conn, &project, shot_id).map_err(hide_missing_resource)?;
    let snapshot = read_revision_snapshot(conn, "comic.shot", shot_id, &before.updated_at)?;
    if snapshot.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：expectedRevision={expected_revision}，当前 revision={}",
            snapshot.revision
        )));
    }
    // 引用先按项目作用域读取：跨项目/不存在统一为「资源不可访问」，
    // 不能让 Agent 通过角色/场景 ID 探测其他项目。
    if let Some(character_ids) = patch.character_ids.as_ref() {
        for character_id in character_ids.iter().filter(|id| !id.trim().is_empty()) {
            read_character_in_project(conn, &project, character_id)
                .map_err(hide_missing_resource)?;
        }
    }
    if let Some(scene_id) = patch.scene_id.as_deref() {
        if !scene_id.trim().is_empty() {
            read_scene_in_project(conn, &project, scene_id).map_err(hide_missing_resource)?;
        }
    }
    let (saved_at, _) = comic_shot_update_in_conn(conn, &project, shot_id, &patch)?;
    let revision = bump_revision_from(
        conn,
        "comic.shot",
        shot_id,
        Some(expected_revision),
        principal,
        &before.updated_at,
        &saved_at,
        "",
    )?;
    guard.record_operation(conn, "comic.shot", shot_id)?;
    let shot = read_shot_in_project(conn, &project, shot_id)?;
    Ok((shot_dto(shot, revision), revision))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_shot_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    shot_id: &str,
    patch: ComicShotPatch,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentComicShot, i64)> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = update_shot_in_conn(
            conn,
            principal,
            project_ref,
            shot_id,
            patch,
            expected_revision,
            guard,
        )?;
        guard.complete(conn)?;
        Ok(value)
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_shot_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    shot_id: &str,
    patch: ComicShotPatch,
    expected_revision: i64,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentComicShot, i64)> {
    let payload = serde_json::json!({
        "projectId": project_ref,
        "shotId": shot_id,
        "expectedRevision": expected_revision,
        "patch": shot_patch_json(&patch),
    });
    super::idempotency::execute(
        db,
        principal,
        "comic.shot.update",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _kind, id| recover_shot(conn, principal, project_ref, id),
        |conn, stacked| {
            update_shot_in_conn(
                conn,
                principal,
                project_ref,
                shot_id,
                patch,
                expected_revision,
                stacked,
            )
        },
    )
}
