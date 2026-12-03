use super::*;

/// 人工拒绝：保留文件到 `_rejected/`，可追溯拒绝原因。
pub fn reject_import(
    db: &Db,
    approver: &Principal,
    request_id: &str,
    reason: &str,
) -> AppResult<()> {
    if !approver.is_trusted_local() {
        return Err(AppError::Forbidden("只有本机用户可以拒绝文件导入".into()));
    }
    let request = get_import_request(db, request_id)?;
    if request.status != "pending" {
        return Err(AppError::Conflict("该导入请求已被处理".into()));
    }
    let row =
        workspace::active(db)?.ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
    let root = PathBuf::from(&row.root_path);
    let path = root.join(request.rel_path.replace('/', std::path::MAIN_SEPARATOR_STR));
    let reason = if reason.trim().is_empty() {
        "人工拒绝"
    } else {
        reason.trim()
    };
    // 拒绝也是需要留痕的操作决定：状态为 failed（error_code=REJECTED），
    // 不得伪装为成功写入。
    let operation = operations::try_start(
        db,
        approver,
        &operations::OperationInput {
            action: "import.reject",
            resource_kind: request.kind.split('.').next().unwrap_or("import"),
            resource_id: "",
            project_id: &request.project_id,
            request_id: &request.id,
            detail: "",
        },
    );
    if let Err(err) =
        set_import_request_status(db, &request.id, "rejected", reason, &approver.label())
    {
        if let Some(op) = &operation {
            let _ = operations::fail(db, &op.id, &err);
        }
        return Err(err);
    }
    workspace::log_event(
        db,
        &row.id,
        "import",
        "rejected_by_human",
        &request.rel_path,
        &request.kind,
        "",
        "failed",
        reason,
        None,
        "",
    );
    let hash = fs::read_to_string(&path)
        .map(|raw| sha256(&raw))
        .unwrap_or_default();
    let mut archived = true;
    if !hash.is_empty() {
        archived = archive_if_unchanged(
            &path,
            &root.join("inbox").join("_rejected"),
            &crate::agents::now_iso(),
            &hash,
        )
        .is_ok();
    }
    if let Some(op) = &operation {
        let detail = if archived {
            format!("人工拒绝：{reason}")
        } else {
            format!("人工拒绝：{reason}；文件未能移入 _rejected（数据库已记录拒绝）")
        };
        let _ = operations::fail_with(
            db,
            &op.id,
            operations::OperationStatus::Failed,
            "REJECTED",
            &detail,
        );
    }
    Ok(())
}

pub fn archive_if_unchanged(
    path: &Path,
    imported_dir: &Path,
    now: &str,
    expected_hash: &str,
) -> std::io::Result<()> {
    let current = fs::read_to_string(path)?;
    if sha256(&current) != expected_hash {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Other,
            "文件在扫描过程中发生变化，保留原文件待下一轮处理",
        ));
    }
    archive(path, imported_dir, now)
}

pub fn archive(path: &Path, imported_dir: &Path, now: &str) -> std::io::Result<()> {
    let stamp = now.replace([':', '.', '+'], "-");
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "import".into());
    let target = imported_dir.join(format!("{stamp}-{name}"));
    fs::create_dir_all(imported_dir)?;
    fs::rename(path, &target).or_else(|_| {
        fs::copy(path, &target)?;
        fs::remove_file(path)
    })
}

pub fn status(db: &Db) -> AppResult<SyncStatus> {
    let row = workspace::active(db)?;
    let Some(row) = row else {
        return Ok(SyncStatus {
            workspace: None,
            pending_imports: 0,
            conflicts: 0,
            pending_reviews: 0,
            last_error: None,
            recent_events: Vec::new(),
        });
    };
    let ws = workspace::status(db)?;
    let pending = ws.as_ref().map(|w| w.pending_imports).unwrap_or(0);
    let conflicts = store::list_conflicts(db, &row.id)?
        .into_iter()
        .filter(|c| c.status == "open")
        .count() as i64;
    let pending_reviews = list_import_requests(db, Some("pending"))
        .map(|items| items.len() as i64)
        .unwrap_or(0);
    let events = store::list_sync_events(db, &row.id, 20)?;
    let last_error = events
        .iter()
        .find(|event| event.status == "failed" || event.status == "conflict")
        .map(|event| format!("{}: {}", event.rel_path, event.message));
    Ok(SyncStatus {
        workspace: ws,
        pending_imports: pending,
        conflicts,
        pending_reviews,
        last_error,
        recent_events: events,
    })
}

pub fn list_conflicts(db: &Db) -> AppResult<Vec<store::SyncConflict>> {
    let row =
        workspace::active(db)?.ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
    store::list_conflicts(db, &row.id)
}

/// 冲突归属的工作空间（`SyncConflict` 本身不携带该列）。
pub fn conflict_workspace(db: &Db, id: &str) -> AppResult<String> {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT workspace_row_id FROM agent_sync_conflicts WHERE id = ?1",
            rusqlite::params![id],
            |r| r.get::<_, String>(0),
        )
        .map_err(|err| match err {
            rusqlite::Error::QueryReturnedNoRows => AppError::NotFound("冲突不存在".into()),
            other => AppError::from(other),
        })
    })
}

/// 冲突的资源类型 → 真实写能力。冲突表里的 `resource_kind` 存的是导入 kind
/// （`task.update` / `knowledge.create`），不能一律按 TasksWrite 判定。
pub fn capability_for_conflict(resource_kind: &str) -> AppResult<Capability> {
    if let Some(capability) = domain_import::capability(resource_kind) {
        return Ok(capability);
    }
    let family = resource_kind.split('.').next().unwrap_or(resource_kind);
    match family {
        "task" => Ok(Capability::TasksWrite),
        "knowledge" => Ok(Capability::KnowledgeWrite),
        "decision" => Ok(Capability::DecisionsWrite),
        "handoff" | "report" => Ok(Capability::HandoffsWrite),
        // 领域更新类冲突：写入能力是项目写；具体资源归属仍由领域层校验。
        "novel" | "comic" => Ok(Capability::ProjectsWrite),
        other => Err(validation(format!("冲突资源类型不支持自动解决: {other}"))),
    }
}

pub fn conflict_detail(db: &Db, id: &str) -> AppResult<Value> {
    let row =
        workspace::active(db)?.ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
    let conflict = store::get_conflict(db, id)?;
    if conflict_workspace(db, id)? != row.id {
        return Err(AppError::NotFound("冲突不属于当前工作空间".into()));
    }
    let path = PathBuf::from(&row.root_path).join(
        conflict
            .rel_path
            .replace('/', std::path::MAIN_SEPARATOR_STR),
    );
    let file_content = fs::read_to_string(&path).ok();
    Ok(json!({
        "conflict": conflict,
        "file_exists": path.exists(),
        "file_content": file_content,
        "capability": capability_for_conflict(&conflict.resource_kind).ok().map(|cap| cap.as_str()),
        "allowed_resolutions": ["db", "file", "dismiss"],
    }))
}

/// 人工解决冲突：
/// - `db`：保留数据库版本，删除外部文件；
/// - `dismiss`：仅关闭冲突记录，文件保留供人工处理；
/// - `file`：用当前版本作为 base 重新导入（明确表示接受外部内容）。
///
/// 任何一步失败都不会把冲突标记为已解决；文件读取失败不删除文件。
pub fn resolve_conflict(
    db: &Db,
    principal: &Principal,
    id: &str,
    resolution: &str,
) -> AppResult<store::SyncConflict> {
    let resolution = resolution.trim();
    if !matches!(resolution, "db" | "file" | "dismiss") {
        return Err(validation(format!(
            "resolution 必须是 db|file|dismiss（当前 {resolution}）"
        )));
    }
    let row =
        workspace::active(db)?.ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
    let conflict = store::get_conflict(db, id)?;
    if conflict_workspace(db, id)? != row.id {
        return Err(AppError::NotFound("冲突不属于当前工作空间".into()));
    }
    if conflict.status != "open" {
        return Err(AppError::Conflict(format!(
            "冲突状态为 {}，不能重复解决",
            conflict.status
        )));
    }
    let capability = capability_for_conflict(&conflict.resource_kind)?;
    // 保留数据库/忽略同样会解决冲突，外部主体必须按数据库里的真实资源归属授权。
    // 本机仍允许处理已删除资源留下的冲突，不依赖外部文件存在或文件自称的项目。
    if domain_import::is_domain_kind(&conflict.resource_kind) {
        if principal.is_trusted_local() {
            perms::require(db, principal, capability, "")?;
        } else {
            db.with_read(|conn| {
                let project = domain_import::conflict_project_in_conn(
                    conn,
                    &conflict.resource_kind,
                    &conflict.resource_id,
                )?;
                if let Some(grant) = principal.import.as_ref() {
                    perms::check_import_project_scope(grant, &project)?;
                }
                perms::require_in_conn(conn, principal, capability, &project)
            })?;
        }
    } else {
        perms::require(db, principal, capability, &conflict.resource_id)?;
    }
    let root = PathBuf::from(&row.root_path);
    let path = root.join(
        conflict
            .rel_path
            .replace('/', std::path::MAIN_SEPARATOR_STR),
    );
    match resolution {
        "db" => {
            if path.exists() {
                fs::remove_file(&path).map_err(|err| {
                    AppError::Io(std::io::Error::new(
                        err.kind(),
                        format!("保留数据库版本失败：无法删除外部文件: {err}"),
                    ))
                })?;
            }
        }
        "dismiss" => {}
        "file" => {
            let raw = fs::read_to_string(&path)
                .map_err(|e| validation(format!("冲突文件不可读: {e}")))?;
            let hash = sha256(&raw);
            if !conflict.file_hash.is_empty() && hash != conflict.file_hash {
                return Err(AppError::Conflict(
                    "冲突文件在检测后已变化，请刷新冲突列表后重新处理".into(),
                ));
            }
            let mut doc = parse_external_document(&raw, &path)?;
            if doc.envelope.kind != conflict.resource_kind {
                return Err(AppError::Conflict("冲突文件类型与记录不一致".into()));
            }
            // 目标必须仍然存在，否则“接受外部版本”会变成创建另一条资源。
            if let Some(task_id) = doc.envelope.payload.get("task_id").and_then(|v| v.as_str()) {
                service::fetch_task(db, principal, task_id)?;
                let current = service::task_version(db, task_id)?.0;
                doc.envelope.base_revision = Some(current);
            } else if domain_import::is_domain_kind(&doc.envelope.kind) {
                // 领域更新：以当前有效 revision 作为 base，等价于「确认接受外部内容」。
                // 资源已被删除时 `current_revision` 返回 NotFound，不允许变成新建。
                doc.envelope.base_revision = Some(domain_import::current_revision(db, &doc)?);
            } else if doc.envelope.kind.starts_with("knowledge.") {
                let id = doc
                    .envelope
                    .payload
                    .get("id")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| validation("知识冲突缺少文档 ID"))?;
                service::get_knowledge(db, principal, id)?;
            }
            // 重新检查权限（外部内容可能指向另一个项目/资源）。
            if !domain_import::is_domain_kind(&doc.envelope.kind) {
                perms::require(db, principal, capability, &conflict.resource_id)?;
            }
            if domain_import::requires_project_policy(&doc.envelope.kind) {
                let importer = perms::explicit_domain_write_principal(
                    db,
                    &row.id,
                    &conflict.rel_path,
                    &claimed_identity(&doc),
                    capability,
                    &declared_project(&doc),
                    &principal.label(),
                )?;
                let project = effective_import_project(
                    db,
                    importer.import.as_ref(),
                    &doc.envelope.kind,
                    &doc,
                )?;
                perms::require(db, principal, capability, &project)?;
                import_file_document_guarded(
                    db,
                    &importer,
                    &doc,
                    &row.id,
                    &conflict.rel_path,
                    principal.is_trusted_local(),
                    &store::NoGuard,
                )?;
            } else {
                import_document(db, principal, &doc)?;
            }
            if path.exists() {
                fs::remove_file(&path).map_err(|err| {
                    AppError::Io(std::io::Error::new(
                        err.kind(),
                        format!("导入成功但删除冲突文件失败: {err}"),
                    ))
                })?;
            }
        }
        _ => unreachable!(),
    }
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_sync_conflicts SET status=?2, resolution=?3, resolved_at=?4 WHERE id=?1",
            rusqlite::params![
                id,
                match resolution {
                    "db" => "resolved_db",
                    "file" => "resolved_file",
                    _ => "dismissed",
                },
                resolution,
                crate::agents::now_iso()
            ],
        )?;
        Ok(())
    })?;
    // 刷新投影状态：该路径不再被视为已同步，下一次导出会重写。
    if resolution == "file" {
        let _ = db.with_conn(|conn| {
            conn.execute(
                "DELETE FROM agent_workspace_files WHERE workspace_row_id=?1 AND rel_path=?2",
                rusqlite::params![row.id, conflict.rel_path],
            )?;
            Ok(())
        });
    }
    workspace::log_event(
        db,
        &row.id,
        "resolve",
        "conflict",
        &conflict.rel_path,
        &conflict.resource_kind,
        &conflict.resource_id,
        "ok",
        &format!("解决方式 {resolution}"),
        None,
        "",
    );
    store::get_conflict(db, id)
}

/// 便捷：当前工作空间根目录（初始化后才有）。
pub fn root_path(db: &Db) -> AppResult<PathBuf> {
    let row =
        workspace::active(db)?.ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
    Ok(PathBuf::from(row.root_path))
}
