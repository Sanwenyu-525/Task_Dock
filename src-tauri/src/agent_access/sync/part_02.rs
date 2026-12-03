use super::*;

/// 登记/更新待审核请求（P2-1）。
///
/// - 首次出现：`pending`；
/// - 同一路径、**同一内容**再次出现：保持原状态（幂等，已 `imported` 的不回到 pending）；
/// - 同一路径、**内容变化**：重置为 `pending`、清空决策信息、`attempt + 1`，
///   并把旧结论追加进 `detail_json.history[]`（只追加，不覆盖，保留审计）。
pub fn upsert_import_request(
    db: &Db,
    workspace_row_id: &str,
    rel_path: &str,
    hash: &str,
    doc: &ParsedDocument,
    project_id: &str,
    reason: &str,
) -> AppResult<()> {
    let now = crate::agents::now_iso();
    let summary = doc
        .envelope
        .payload
        .get("title")
        .or_else(|| doc.envelope.payload.get("summary"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let detail = json!({
        "kind": doc.envelope.kind,
        "format": doc.format,
        "base_revision": doc.envelope.base_revision,
        "summary": summary,
    });
    let claimed_agent = doc.envelope.agent_id.as_deref().unwrap_or("");
    let kind = doc.envelope.kind.as_str();
    db.with_conn(|conn| {
        let existing = conn
            .query_row(
                "SELECT content_hash, status, reason, detail_json, decided_at, decided_by
                 FROM agent_import_requests
                 WHERE workspace_row_id = ?1 AND rel_path = ?2",
                rusqlite::params![workspace_row_id, rel_path],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, String>(5)?,
                    ))
                },
            )
            .optional()?;
        let Some((old_hash, old_status, old_reason, old_detail, decided_at, decided_by)) = existing
        else {
            conn.execute(
                "INSERT INTO agent_import_requests
                   (id, workspace_row_id, rel_path, content_hash, kind, project_id, claimed_agent_id,
                    status, reason, detail_json, created_at, updated_at, decided_at, decided_by)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,'pending',?8,?9,?10,?10,NULL,'')",
                rusqlite::params![
                    uuid::Uuid::new_v4().to_string(),
                    workspace_row_id,
                    rel_path,
                    hash,
                    kind,
                    project_id,
                    claimed_agent,
                    reason,
                    serde_json::to_string(&detail)?,
                    now,
                ],
            )?;
            return Ok(());
        };
        if old_hash == hash {
            // 内容未变：只更新时间戳，不碰状态与决策（幂等）。
            conn.execute(
                "UPDATE agent_import_requests SET updated_at = ?3
                 WHERE workspace_row_id = ?1 AND rel_path = ?2",
                rusqlite::params![workspace_row_id, rel_path, now],
            )?;
            return Ok(());
        }
        // 内容变化：把旧结论写进 history，再重置为待审核。
        let mut merged: Value = serde_json::from_str(&old_detail)
            .ok()
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({}));
        let history_entry = json!({
            "status": old_status,
            "reason": old_reason,
            "decided_at": decided_at,
            "decided_by": decided_by,
            "content_hash": old_hash,
            "at": now,
        });
        if let Some(object) = merged.as_object_mut() {
            for (key, value) in detail.as_object().cloned().unwrap_or_default() {
                object.insert(key, value);
            }
            let history = object
                .entry("history".to_string())
                .or_insert_with(|| json!([]));
            if let Some(items) = history.as_array_mut() {
                items.push(history_entry);
            }
        }
        conn.execute(
            "UPDATE agent_import_requests
             SET content_hash=?3, kind=?4, project_id=?5, claimed_agent_id=?6, reason=?7,
                 detail_json=?8, status='pending', decided_at=NULL, decided_by='',
                 decided_hash='', lease_owner='', lease_expires_at=NULL,
                 attempt=attempt+1, updated_at=?9
             WHERE workspace_row_id=?1 AND rel_path=?2",
            rusqlite::params![
                workspace_row_id,
                rel_path,
                hash,
                kind,
                project_id,
                claimed_agent,
                reason,
                serde_json::to_string(&merged)?,
                now,
            ],
        )?;
        Ok(())
    })
}

pub fn list_import_requests(db: &Db, status: Option<&str>) -> AppResult<Vec<ImportRequest>> {
    let row =
        workspace::active(db)?.ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
    db.with_read(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, workspace_row_id, rel_path, content_hash, kind, project_id,
                    claimed_agent_id, status, reason, created_at, updated_at, decided_at, decided_by
             FROM agent_import_requests
             WHERE workspace_row_id = ?1 AND (?2 IS NULL OR status = ?2)
             ORDER BY created_at DESC LIMIT 200",
        )?;
        let rows = stmt.query_map(rusqlite::params![row.id, status], |r| {
            Ok(ImportRequest {
                id: r.get(0)?,
                workspace_row_id: r.get(1)?,
                rel_path: r.get(2)?,
                content_hash: r.get(3)?,
                kind: r.get(4)?,
                project_id: r.get(5)?,
                claimed_agent_id: r.get(6)?,
                status: r.get(7)?,
                reason: r.get(8)?,
                created_at: r.get(9)?,
                updated_at: r.get(10)?,
                decided_at: r.get(11)?,
                decided_by: r.get(12)?,
            })
        })?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item?);
        }
        Ok(out)
    })
}

pub fn get_import_request(db: &Db, id: &str) -> AppResult<ImportRequest> {
    db.with_read(|conn| {
        conn.query_row(
            "SELECT id, workspace_row_id, rel_path, content_hash, kind, project_id,
                    claimed_agent_id, status, reason, created_at, updated_at, decided_at, decided_by
             FROM agent_import_requests WHERE id = ?1",
            rusqlite::params![id],
            |r| {
                Ok(ImportRequest {
                    id: r.get(0)?,
                    workspace_row_id: r.get(1)?,
                    rel_path: r.get(2)?,
                    content_hash: r.get(3)?,
                    kind: r.get(4)?,
                    project_id: r.get(5)?,
                    claimed_agent_id: r.get(6)?,
                    status: r.get(7)?,
                    reason: r.get(8)?,
                    created_at: r.get(9)?,
                    updated_at: r.get(10)?,
                    decided_at: r.get(11)?,
                    decided_by: r.get(12)?,
                })
            },
        )
        .map_err(|err| match err {
            rusqlite::Error::QueryReturnedNoRows => AppError::NotFound("导入请求不存在".into()),
            other => AppError::from(other),
        })
    })
}

pub fn set_import_request_status(
    db: &Db,
    id: &str,
    status: &str,
    reason: &str,
    decided_by: &str,
) -> AppResult<()> {
    let now = crate::agents::now_iso();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_import_requests
             SET status=?2, reason=?3, decided_at=?4, decided_by=?5, updated_at=?4
             WHERE id=?1",
            rusqlite::params![id, status, reason, now, decided_by],
        )?;
        Ok(())
    })
}

/// 记录本次结论所依据的内容 Hash（只由已成功的导入写入）。
pub fn set_decided_hash(db: &Db, id: &str, hash: &str) -> AppResult<()> {
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE agent_import_requests SET decided_hash=?2, updated_at=?3 WHERE id=?1",
            rusqlite::params![id, hash, crate::agents::now_iso()],
        )?;
        Ok(())
    })
}

/// 扫描上下文：谁触发的扫描。文件本身不会触发扫描。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScanActor {
    /// UI 手动扫描：仍走同一策略，不因“人点了按钮”就自动批准。
    LocalUi,
    /// 后台监听 / 系统维护。
    System,
}

pub fn scan_actor(principal: &Principal) -> AppResult<ScanActor> {
    match principal.identity {
        Identity::LocalHuman => Ok(ScanActor::LocalUi),
        Identity::SystemInternal => Ok(ScanActor::System),
        Identity::RegisteredAgent => Err(AppError::Forbidden(
            "Agent 不能触发目录扫描；请使用 sync/scan 之外的单条导入接口".into(),
        )),
        Identity::FileImport => Err(AppError::Forbidden(
            "文件导入不能触发扫描（避免自授权循环）".into(),
        )),
    }
}

/// 扫描并导入。策略判定与人工批准共用 `authorize_file_import` / `import_document`。
pub fn scan(db: &Db, actor: &Principal, row: &workspace::WorkspaceRow) -> AppResult<ScanReport> {
    let _actor_kind = scan_actor(actor)?;
    // 崩溃恢复：清掉过期租约，否则进程异常退出后会卡住 5 分钟。
    if let Err(err) = store::reclaim_expired_import_leases(db) {
        tracing::warn!(error = %err, "回收过期导入租约失败");
    }
    let root = PathBuf::from(&row.root_path);
    if !root.join(crate::agent_access::WORKSPACE_MARKER).exists() {
        return Err(AppError::NotFound("工作空间缺少标记文件，拒绝扫描".into()));
    }
    let mut report = ScanReport::default();
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for dir in workspace::IMPORT_DIRS {
        let base = root.join(dir.replace('/', std::path::MAIN_SEPARATOR_STR));
        let Ok(entries) = fs::read_dir(&base) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if !path.is_file() || name.starts_with('.') {
                continue;
            }
            files.push((format!("{dir}/{name}"), path));
        }
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files.truncate(MAX_SCAN_FILES);
    let imported_dir = root.join("inbox").join("_imported");
    let _ = fs::create_dir_all(&imported_dir);
    let rejected_dir = root.join("inbox").join("_rejected");
    let _ = fs::create_dir_all(&rejected_dir);
    let now = crate::agents::now_iso();

    for (rel, path) in files {
        report.scanned += 1;
        let meta = fs::metadata(&path);
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        if size > MAX_IMPORT_BYTES {
            report.failed += 1;
            report.messages.push(format!("{rel}: 超过 256KiB 上限"));
            workspace::log_event(
                db,
                &row.id,
                "import",
                "too_large",
                &rel,
                "",
                "",
                "failed",
                "超过单文件大小上限",
                None,
                "",
            );
            continue;
        }
        let raw = match fs::read_to_string(&path) {
            Ok(raw) => raw,
            Err(err) => {
                report.failed += 1;
                report.messages.push(format!("{rel}: 读取失败 {err}"));
                continue;
            }
        };
        let hash = sha256(&raw);
        let doc = match parse_external_document(&raw, &path) {
            Ok(doc) => doc,
            Err(err) => {
                report.failed += 1;
                report
                    .messages
                    .push(format!("{rel}: {}", err.user_message()));
                workspace::log_event(
                    db,
                    &row.id,
                    "import",
                    "invalid",
                    &rel,
                    "",
                    "",
                    "failed",
                    &err.user_message(),
                    None,
                    "",
                );
                // 非法信封归档到失败区，避免每轮扫描重复报错、阻塞 pending 计数。
                let _ = archive_if_unchanged(&path, &rejected_dir, &now, &hash);
                continue;
            }
        };
        let kind = doc.envelope.kind.clone();
        let Some(capability) = perms::resolve_import_capability(&kind) else {
            report.failed += 1;
            report
                .messages
                .push(format!("{rel}: 未支持的导入类型 {kind}"));
            let _ = archive_if_unchanged(&path, &rejected_dir, &now, &hash);
            continue;
        };
        // 策略判定阶段只有「文件声明」可用；真实归属在 import_document 里由
        // `effective_import_project` 推导，声明值**不**参与授权结论。
        let declared = declared_project(&doc);
        let identity = claimed_identity(&doc);
        let decision =
            perms::authorize_file_import(db, &row.id, &rel, &identity, capability, &declared)?;
        let import_principal = match decision {
            FileImportDecision::Allowed(principal) => principal,
            FileImportDecision::NeedsReview { reason, .. } => {
                report.pending_review += 1;
                report
                    .messages
                    .push(format!("{rel}: 待人工批准（{reason}）"));
                if let Err(err) =
                    upsert_import_request(db, &row.id, &rel, &hash, &doc, &declared, &reason)
                {
                    report.failed += 1;
                    report
                        .messages
                        .push(format!("{rel}: 待审核记录写入失败 {}", err.user_message()));
                }
                workspace::log_event(
                    db,
                    &row.id,
                    "import",
                    "pending_review",
                    &rel,
                    &kind,
                    "",
                    "skipped",
                    &reason,
                    doc.envelope.base_revision,
                    "",
                );
                // 文件保留在 Inbox，人工批准时按原路径重新读取。
                continue;
            }
            FileImportDecision::Rejected { reason, .. } => {
                report.failed += 1;
                report.messages.push(format!("{rel}: 拒绝（{reason}）"));
                workspace::log_event(
                    db,
                    &row.id,
                    "import",
                    "rejected",
                    &rel,
                    &kind,
                    "",
                    "failed",
                    &reason,
                    doc.envelope.base_revision,
                    "",
                );
                let _ = archive_if_unchanged(&path, &rejected_dir, &now, &hash);
                continue;
            }
        };
        // 幂等租约：`actor` 必须是稳定值，scan 与 approve 才能算出同一个 claim_key。
        let key = claim_key(&rel, &kind, &hash, IMPORT_LEASE_ACTOR);
        let owner = lease_owner("scan");
        let claim = store::claim_import_lease(
            db,
            &row.id,
            &key,
            &rel,
            &kind,
            &hash,
            IMPORT_LEASE_ACTOR,
            &owner,
            IMPORT_LEASE_SECS,
        )?;
        let lease = match claim {
            store::LeaseClaim::Acquired(lease) => lease,
            store::LeaseClaim::AlreadyImported { finished_at } => {
                // 已成功过：只归档，绝不重写业务表。
                report.skipped += 1;
                report
                    .messages
                    .push(format!("{rel}: 相同内容已于 {finished_at} 导入，跳过"));
                workspace::log_event(
                    db,
                    &row.id,
                    "import",
                    "already_imported",
                    &rel,
                    &kind,
                    "",
                    "skipped",
                    &format!("此前已导入（{finished_at}）"),
                    doc.envelope.base_revision,
                    "",
                );
                let _ = archive_if_unchanged(&path, &imported_dir, &now, &hash);
                continue;
            }
            store::LeaseClaim::InProgress { owner, until } => {
                // 别人正在写：文件必须留在 inbox，归档会让执行者读不到内容。
                report.skipped += 1;
                report.messages.push(format!(
                    "{rel}: 执行者 {owner} 正在导入（租约至 {until}），保留到下一轮"
                ));
                workspace::log_event(
                    db,
                    &row.id,
                    "import",
                    "in_progress",
                    &rel,
                    &kind,
                    "",
                    "skipped",
                    &format!("执行者 {owner} 持有租约至 {until}"),
                    doc.envelope.base_revision,
                    "",
                );
                continue;
            }
        };
        // 写入前复查租约仍归自己（快速失败；真正的原子保证在事务内的守卫）。
        if !store::holds_import_lease(db, &row.id, &lease.claim_key, &lease.owner)? {
            report.skipped += 1;
            report
                .messages
                .push(format!("{rel}: 导入租约已失效，保留到下一轮"));
            workspace::log_event(
                db,
                &row.id,
                "import",
                "lease_lost",
                &rel,
                &kind,
                "",
                "skipped",
                "写入前复查发现租约不再归本执行者",
                doc.envelope.base_revision,
                "",
            );
            continue;
        }
        // 事务内守卫：校验（owner + attempt + 未过期）与业务写入、租约置 ok 同事务。
        let lease_guard =
            store::ImportLeaseGuard::new(&row.id, &lease.claim_key, &lease.owner, lease.attempt);
        // 受控导入的业务写入：从认领成功后开始记录，DB 提交与归档分开收敛。
        let operation = operations::try_start(
            db,
            &import_principal,
            &operations::OperationInput {
                action: if kind.ends_with(".create") {
                    "import.create"
                } else {
                    "import.apply"
                },
                resource_kind: kind.split('.').next().unwrap_or("import"),
                resource_id: "",
                project_id: if domain_import::requires_project_policy(&kind) {
                    import_principal
                        .import
                        .as_ref()
                        .map(|grant| grant.project_id.as_str())
                        .unwrap_or("")
                } else {
                    ""
                },
                request_id: "",
                detail: &rel,
            },
        );
        // v86.1：业务事务与操作终态同事务提交（导入租约守卫 + 操作守卫）。
        // 数据库提交成功而操作记录失败/进程退出时，不会再把「其实已导入」显示成未完成。
        let operation_guard = operations::OperationGuard::new(
            operation
                .as_ref()
                .map(|op| op.id.clone())
                .unwrap_or_default(),
        );
        let guarded = operations::CompositeGuard::new(&lease_guard, &operation_guard);
        match import_file_document_guarded(
            db,
            &import_principal,
            &doc,
            &row.id,
            &rel,
            false,
            &guarded,
        ) {
            Ok(message) => {
                // 租约已在业务事务内置 ok（与业务数据同事务提交），此处无需再收尾。
                report.imported += 1;
                report.files.push(rel.clone());
                report.messages.push(format!("{rel}: {message}"));
                let (written_kind, written_id, written_revision) =
                    committed_import_target(db, &doc, operation.as_ref());
                let _ = db.with_conn(|conn| {
                    store::record_sync_event(
                        conn,
                        &store::SyncEvent {
                            workspace_row_id: &row.id,
                            direction: "import",
                            event_kind: &kind,
                            rel_path: &rel,
                            resource_kind: &written_kind,
                            resource_id: &written_id,
                            revision: written_revision,
                            status: "ok",
                            message: &message,
                            content_hash: &hash,
                            request_id: "",
                        },
                    )
                });
                let archive_error = archive_if_unchanged(&path, &imported_dir, &now, &hash).err();
                if let Some(err) = &archive_error {
                    // 业务已成功：不能回滚，也不能让下一轮重复写入（租约已置 ok）。
                    report.messages.push(format!(
                        "{rel}: 已导入但归档失败（{err}）；后续扫描不会重复写入"
                    ));
                    workspace::log_event(
                        db,
                        &row.id,
                        "import",
                        "archive_failed",
                        &rel,
                        &kind,
                        "",
                        "failed",
                        &format!("导入成功但归档失败: {err}"),
                        doc.envelope.base_revision,
                        "",
                    );
                }
                if let Some(op) = &operation {
                    let detail = match &archive_error {
                        Some(err) => format!("{rel}：{message}；归档失败（{err}），数据库已提交"),
                        None => format!("{rel}：{message}"),
                    };
                    let result = operations::OperationResult::new()
                        .revision(written_revision)
                        .detail(detail.clone());
                    let result = if written_id.is_empty() {
                        result
                    } else {
                        result.resource(&written_kind, &written_id)
                    };
                    // 事务内已 committed 时 `complete` 返回 None：只追加归档/详情，
                    // 状态保持 committed（业务确实已提交，归档失败不是业务失败）。
                    match operations::complete(db, &op.id, &result) {
                        Ok(Some(_)) => {}
                        _ => {
                            let _ = operations::append_detail(db, &op.id, &detail);
                            operations::notify_current(db, &op.id);
                        }
                    }
                }
            }
            Err(err) => {
                // 失败：释放租约，文件留在 inbox 允许重试；不得归档、不得写 imported。
                if let Some(op) = &operation {
                    let _ = operations::fail(db, &op.id, &err);
                }
                store::release_import_lease(db, &row.id, &lease.claim_key, &lease.owner);
                if matches!(err, AppError::Conflict(_))
                    && (!domain_import::requires_project_policy(&kind)
                        || doc.envelope.base_revision.is_some())
                {
                    report.conflicts += 1;
                    report
                        .messages
                        .push(format!("{rel}: 冲突 {}", err.user_message()));
                    let current_revision = if domain_import::is_domain_kind(&kind) {
                        domain_import::current_revision(db, &doc).unwrap_or(0)
                    } else {
                        doc.envelope
                            .payload
                            .get("task_id")
                            .and_then(|v| v.as_str())
                            .and_then(|task_id| service::task_version(db, task_id).ok())
                            .map(|(rev, _)| rev)
                            .unwrap_or(0)
                    };
                    let conflict_resource = imported_resource_id(&doc);
                    let conflict = store::SyncConflict {
                        id: uuid::Uuid::new_v4().to_string(),
                        rel_path: rel.clone(),
                        resource_kind: kind.clone(),
                        resource_id: conflict_resource,
                        db_revision: current_revision,
                        file_revision: doc.envelope.base_revision.unwrap_or(0),
                        db_hash: String::new(),
                        file_hash: hash.clone(),
                        status: "open".into(),
                        resolution: String::new(),
                        detail_json: serde_json::to_string(&json!({
                            "kind": kind,
                            "message": err.user_message(),
                            "declared_project_id": declared,
                        }))
                        .unwrap_or_else(|_| "{}".into()),
                        detected_at: now.clone(),
                        resolved_at: None,
                    };
                    let _ = db.with_conn(|conn| store::upsert_conflict(conn, &row.id, &conflict));
                    workspace::log_event(
                        db,
                        &row.id,
                        "import",
                        "conflict",
                        &rel,
                        "",
                        "",
                        "conflict",
                        &err.user_message(),
                        doc.envelope.base_revision,
                        "",
                    );
                } else {
                    report.failed += 1;
                    report
                        .messages
                        .push(format!("{rel}: {}", err.user_message()));
                    workspace::log_event(
                        db,
                        &row.id,
                        "import",
                        "failed",
                        &rel,
                        "",
                        "",
                        "failed",
                        &err.user_message(),
                        doc.envelope.base_revision,
                        "",
                    );
                }
            }
        }
    }
    workspace::touch_scan(db, &row.id, &now)?;
    if report.imported > 0 || report.conflicts > 0 {
        workspace::touch_import(db, &row.id, &now)?;
    }
    Ok(report)
}

/// 人工批准单次导入。只有显式可信本机身份可调用。
/// 批准后仍走 `import_document` 的完整校验，不会获得超出该 kind 的能力。
pub fn approve_import(
    db: &Db,
    approver: &Principal,
    request_id: &str,
    note: &str,
) -> AppResult<String> {
    if !approver.is_trusted_local() {
        return Err(AppError::Forbidden("只有本机用户可以批准文件导入".into()));
    }
    let request = get_import_request(db, request_id)?;
    if request.status != "pending" {
        return Err(AppError::Conflict(format!(
            "导入请求状态为 {}，不能重复批准",
            request.status
        )));
    }
    let row =
        workspace::active(db)?.ok_or_else(|| AppError::NotFound("工作空间尚未初始化".into()))?;
    if row.id != request.workspace_row_id {
        return Err(AppError::NotFound("导入请求不属于当前工作空间".into()));
    }
    let root = PathBuf::from(&row.root_path);
    let path = root.join(request.rel_path.replace('/', std::path::MAIN_SEPARATOR_STR));
    let raw = fs::read_to_string(&path)
        .map_err(|err| AppError::Validation(format!("导入文件不可读: {err}")))?;
    let hash = sha256(&raw);
    if hash != request.content_hash {
        set_import_request_status(
            db,
            &request.id,
            "failed",
            "文件内容在待审核期间已变化，请人工重新检查",
            &approver.label(),
        )?;
        return Err(AppError::Conflict(
            "文件内容已变化，拒绝按旧内容批准".into(),
        ));
    }
    let doc = parse_external_document(&raw, &path)?;
    if doc.envelope.kind != request.kind {
        set_import_request_status(
            db,
            &request.id,
            "failed",
            "kind 与待审核记录不一致",
            &approver.label(),
        )?;
        return Err(AppError::Validation("文件 kind 与待审核记录不一致".into()));
    }
    let capability = perms::resolve_import_capability(&doc.envelope.kind)
        .ok_or_else(|| validation("未支持的导入类型"))?;
    let principal = if domain_import::requires_project_policy(&doc.envelope.kind) {
        // 审批也只使用实际命中目录策略中的项目和绑定身份。
        perms::explicit_domain_write_principal(
            db,
            &row.id,
            &request.rel_path,
            &claimed_identity(&doc),
            capability,
            &declared_project(&doc),
            &approver.label(),
        )?
    } else {
        // 更新仍按真实资源反查归属，不把文件声明当授权依据。
        let grant =
            perms::manual_import_grant(capability, &declared_project(&doc), &approver.label());
        Principal::file_import_granted(grant, doc.envelope.agent_id.as_deref().unwrap_or(""))
    };
    // 与 scan 共用同一租约（actor 固定），避免同内容被扫描与批准各写一遍。
    let key = claim_key(
        &request.rel_path,
        &request.kind,
        &request.content_hash,
        IMPORT_LEASE_ACTOR,
    );
    // 人工审批也是一次受控写入：从「已解析、待认领」开始记录操作。
    let operation = operations::try_start(
        db,
        approver,
        &operations::OperationInput {
            action: "import.approve",
            resource_kind: request.kind.split('.').next().unwrap_or("import"),
            resource_id: "",
            project_id: if domain_import::requires_project_policy(&request.kind) {
                principal
                    .import
                    .as_ref()
                    .map(|grant| grant.project_id.as_str())
                    .unwrap_or("")
            } else {
                &request.project_id
            },
            request_id: &request.id,
            detail: "",
        },
    );
    let owner = lease_owner("approve");
    let claim = store::claim_import_lease(
        db,
        &row.id,
        &key,
        &request.rel_path,
        &request.kind,
        &request.content_hash,
        IMPORT_LEASE_ACTOR,
        &owner,
        IMPORT_LEASE_SECS,
    )?;
    let lease = match claim {
        store::LeaseClaim::Acquired(lease) => lease,
        store::LeaseClaim::InProgress { owner, until } => {
            // 请求状态保持不变：另一执行者可能成功，也可能失败后允许重试。
            return Err(AppError::Conflict(format!(
                "另一执行者 {owner} 正在导入（租约至 {until}），请稍后重试"
            )));
        }
        store::LeaseClaim::AlreadyImported { finished_at } => {
            // 真实结论：此前已经成功写入，不重复写业务表。
            set_import_request_status(
                db,
                &request.id,
                "imported",
                "相同内容此前已导入",
                &approver.label(),
            )?;
            set_decided_hash(db, &request.id, &request.content_hash)?;
            if let Some(op) = &operation {
                let _ = operations::complete(
                    db,
                    &op.id,
                    &operations::OperationResult::new()
                        .revision(doc.envelope.base_revision)
                        .detail(format!("相同内容此前已于 {finished_at} 导入，未重复写入")),
                );
            }
            return Ok(format!("相同内容此前已于 {finished_at} 导入，未重复写入"));
        }
    };
    if let Some(op) = &operation {
        let _ = operations::update_phase(db, &op.id, operations::OperationPhase::Writing);
    }
    // 与 scan 使用**完全相同**的租约守卫与业务写入路径：
    // 人工批准不是绕过自动导入安全验证的后门。
    let lease_guard =
        store::ImportLeaseGuard::new(&row.id, &lease.claim_key, &lease.owner, lease.attempt);
    // 与 scan 相同：业务提交、租约置 ok、操作置 committed 同事务。
    let operation_guard = operations::OperationGuard::new(
        operation
            .as_ref()
            .map(|op| op.id.clone())
            .unwrap_or_default(),
    );
    let guarded = operations::CompositeGuard::new(&lease_guard, &operation_guard);
    match import_file_document_guarded(
        db,
        &principal,
        &doc,
        &row.id,
        &request.rel_path,
        true,
        &guarded,
    ) {
        Ok(message) => {
            // 租约已在业务事务内置 ok（与业务数据同事务提交）。
            let note = if note.trim().is_empty() {
                message.clone()
            } else {
                format!("{message}；批准备注：{note}")
            };
            set_import_request_status(db, &request.id, "imported", &note, &approver.label())?;
            set_decided_hash(db, &request.id, &request.content_hash)?;
            let (written_kind, written_id, written_revision) =
                committed_import_target(db, &doc, operation.as_ref());
            let _ = db.with_conn(|conn| {
                store::record_sync_event(
                    conn,
                    &store::SyncEvent {
                        workspace_row_id: &row.id,
                        direction: "import",
                        event_kind: &request.kind,
                        rel_path: &request.rel_path,
                        resource_kind: &written_kind,
                        resource_id: &written_id,
                        revision: written_revision,
                        status: "ok",
                        message: &format!("人工批准：{message}"),
                        content_hash: &request.content_hash,
                        request_id: &request.id,
                    },
                )
            });
            workspace::log_event(
                db,
                &row.id,
                "import",
                "approved",
                &request.rel_path,
                &request.kind,
                "",
                "ok",
                &format!("人工批准（{}）", approver.label()),
                doc.envelope.base_revision,
                "",
            );
            // 数据库已提交；文件归档是**后续**动作，失败只如实记入操作详情，
            // 不改写成业务失败（否则用户会误以为需要重试写入）。
            let archived = archive_if_unchanged(
                &path,
                &root.join("inbox").join("_imported"),
                &crate::agents::now_iso(),
                &hash,
            )
            .is_ok();
            if let Some(op) = &operation {
                let detail = if archived {
                    format!("人工批准：{message}")
                } else {
                    format!("人工批准：{message}；文件归档失败（数据库已提交，不会重复写入）")
                };
                let result = operations::OperationResult::new()
                    .revision(written_revision)
                    .detail(detail.clone());
                let result = if written_id.is_empty() {
                    result
                } else {
                    result.resource(&written_kind, &written_id)
                };
                match operations::complete(db, &op.id, &result) {
                    Ok(Some(_)) => {}
                    _ => {
                        let _ = operations::append_detail(db, &op.id, &detail);
                        operations::notify_current(db, &op.id);
                    }
                }
            }
            Ok(message)
        }
        Err(err) => {
            // 失败：释放租约让后续可重试，请求置 failed（不得置 imported）。
            if let Some(op) = &operation {
                let _ = operations::fail(db, &op.id, &err);
            }
            store::release_import_lease(db, &row.id, &lease.claim_key, &lease.owner);
            set_import_request_status(
                db,
                &request.id,
                "failed",
                &err.user_message(),
                &approver.label(),
            )?;
            Err(err)
        }
    }
}
