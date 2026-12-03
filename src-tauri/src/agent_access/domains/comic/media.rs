//! 素材读取与受控编辑。

use super::*;

pub fn list_media(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    shot_id: Option<&str>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<(Vec<AgentMediaVersion>, Page)> {
    let (limit, offset) = page_window(limit, offset);
    // 快照内只做数据库读取；文件存在性检查在快照结束后执行。
    let (root, rows, total) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        let (rows, total) = comic_media_list_page_in_conn(conn, &project, shot_id, limit, offset)
            .map_err(|err| match (shot_id, err) {
            // 过滤参数指向其他项目或不存在的镜头时，不得泄露存在性差异。
            (Some(_), AppError::Validation(_) | AppError::NotFound(_)) => resource_access_error(),
            (_, other) => other,
        })?;
        let rows = rows
            .into_iter()
            .map(|row| {
                let revision =
                    read_revision_snapshot(conn, "comic.media_version", &row.id, &row.updated_at)?
                        .revision;
                Ok((row, revision))
            })
            .collect::<AppResult<Vec<_>>>()?;
        Ok((root, rows, total))
    })?;
    let items = rows
        .into_iter()
        .map(|(row, revision)| media_dto(&root, row, revision))
        .collect();
    Ok((items, Page::new(limit, offset, total)))
}

pub fn get_media(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
) -> AppResult<AgentMediaVersion> {
    let id = media_id.trim();
    if id.is_empty() {
        return Err(AppError::Validation("素材 ID 不能为空".into()));
    }
    let (root, media, revision) = read_snapshot(db, |conn| {
        let project =
            resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
        let root = project_root(conn, &project)?;
        // 项目作用域单条查询：不存在与跨项目都表现为「不可访问」。
        let media = read_media_in_project(conn, &project, id).map_err(hide_missing_resource)?;
        let revision =
            read_revision_snapshot(conn, "comic.media_version", id, &media.updated_at)?.revision;
        Ok((root, media, revision))
    })?;
    Ok(media_dto(&root, media, revision))
}

/// 素材版本编辑（REST / 独立调用）：入口守卫 + 唯一业务事务。
#[allow(clippy::too_many_arguments)]
pub fn update_media_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    version_label: String,
    status: Option<String>,
    review_note: String,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = update_media_in_conn(
            conn,
            principal,
            project_ref,
            media_id,
            version_label,
            status,
            review_note,
            expected_revision,
            guard,
        )?;
        guard.complete(conn)?;
        Ok(value)
    })
}

/// CLI 入口：幂等占位 + OperationGuard 叠加在同一事务。
#[allow(clippy::too_many_arguments)]
pub fn update_media_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    version_label: String,
    status: Option<String>,
    review_note: String,
    expected_revision: i64,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    let payload = serde_json::json!({
        "projectId": project_ref,
        "mediaId": media_id,
        "versionLabel": version_label,
        "status": status,
        "reviewNote": review_note,
        "expectedRevision": expected_revision,
    });
    super::idempotency::execute(
        db,
        principal,
        "comic.media.update",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _kind, id| recover_media(conn, principal, project_ref, id),
        |conn, stacked| {
            update_media_in_conn(
                conn,
                principal,
                project_ref,
                media_id,
                version_label,
                status,
                review_note,
                expected_revision,
                stacked,
            )
        },
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn update_media_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    version_label: String,
    status: Option<String>,
    review_note: String,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    // 项目作用域读取：跨项目素材与不存在的素材返回同一个错误。
    let before = read_media_in_project(conn, &project, media_id).map_err(hide_missing_resource)?;
    let snapshot =
        read_revision_snapshot(conn, "comic.media_version", media_id, &before.updated_at)?;
    if snapshot.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：expectedRevision={expected_revision}，当前 revision={}",
            snapshot.revision
        )));
    }
    let (_owner, saved_at) =
        comic_media_save_in_conn(conn, media_id, version_label, status, review_note)?;
    let revision = bump_revision_from(
        conn,
        "comic.media_version",
        media_id,
        Some(expected_revision),
        principal,
        &before.updated_at,
        &saved_at,
        "",
    )?;
    guard.record_operation(conn, "comic.media_version", media_id)?;
    let root = project_root(conn, &project)?;
    let media = read_media(conn, media_id)?;
    Ok((media_dto(&root, media, revision), revision))
}

#[allow(clippy::too_many_arguments)]
pub fn adopt_media_with_guard(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    db.with_transaction(|conn| {
        guard.check(conn)?;
        let value = adopt_media_in_conn(
            conn,
            principal,
            project_ref,
            media_id,
            expected_revision,
            guard,
        )?;
        guard.complete(conn)?;
        Ok(value)
    })
}

pub fn adopt_media_with_request(
    db: &Db,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    expected_revision: i64,
    request_id: &str,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    let payload = serde_json::json!({
        "projectId": project_ref,
        "mediaId": media_id,
        "expectedRevision": expected_revision,
    });
    super::idempotency::execute(
        db,
        principal,
        "comic.media.adopt",
        project_ref,
        request_id,
        &payload,
        guard,
        |conn, _kind, id| recover_media(conn, principal, project_ref, id),
        |conn, stacked| {
            adopt_media_in_conn(
                conn,
                principal,
                project_ref,
                media_id,
                expected_revision,
                stacked,
            )
        },
    )
}

pub(crate) fn adopt_media_in_conn(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
    expected_revision: i64,
    guard: &dyn WriteGuard,
) -> AppResult<(AgentMediaVersion, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, true)?;
    let before = read_media_in_project(conn, &project, media_id).map_err(hide_missing_resource)?;
    let snapshot =
        read_revision_snapshot(conn, "comic.media_version", media_id, &before.updated_at)?;
    if snapshot.revision != expected_revision {
        return Err(AppError::Conflict(format!(
            "版本冲突：expectedRevision={expected_revision}，当前 revision={}",
            snapshot.revision
        )));
    }
    let (_owner, _shot_id, saved_at, replaced) = comic_media_adopt_in_conn(conn, media_id)?;
    // 被替换的旧 adopted 版本一并推进版本（文档 §7.4）。
    for (old_id, old_before) in &replaced {
        let old_saved_at: String = conn.query_row(
            "SELECT updated_at FROM comic_media_versions WHERE id = ?1",
            [old_id],
            |r| r.get(0),
        )?;
        bump_revision_from(
            conn,
            "comic.media_version",
            old_id,
            None,
            principal,
            old_before,
            &old_saved_at,
            "",
        )?;
    }
    let revision = bump_revision_from(
        conn,
        "comic.media_version",
        media_id,
        Some(expected_revision),
        principal,
        &before.updated_at,
        &saved_at,
        "",
    )?;
    guard.record_operation(conn, "comic.media_version", media_id)?;
    let root = project_root(conn, &project)?;
    let media = read_media(conn, media_id)?;
    Ok((media_dto(&root, media, revision), revision))
}

/// REST 幂等恢复：只读已提交素材版本，重建 `{ media, revision }`。
///
/// 项目由素材真实归属反查，资源不存在或归属项目不可访问时统一为
/// 「资源不可访问」，不回显其他项目 ID。
pub fn rebuild_committed(
    db: &Db,
    principal: &Principal,
    media_id: &str,
) -> AppResult<serde_json::Value> {
    read_snapshot(db, |conn| {
        let media = read_media(conn, media_id).map_err(hide_missing_resource)?;
        let project = media.project_id.clone();
        let (dto, revision) =
            resource_owner_scope(recover_media(conn, principal, &project, media_id))?;
        Ok(serde_json::json!({ "media": dto, "revision": revision }))
    })
}

pub(crate) fn recover_media(
    conn: &Connection,
    principal: &Principal,
    project_ref: &str,
    media_id: &str,
) -> AppResult<(AgentMediaVersion, i64)> {
    let project =
        resolve_authorized_project(conn, principal, project_ref, DomainKind::Comic, false)?;
    let media = read_media_in_project(conn, &project, media_id).map_err(hide_missing_resource)?;
    let root = project_root(conn, &project)?;
    let revision =
        read_revision_snapshot(conn, "comic.media_version", media_id, &media.updated_at)?.revision;
    Ok((media_dto(&root, media, revision), revision))
}
