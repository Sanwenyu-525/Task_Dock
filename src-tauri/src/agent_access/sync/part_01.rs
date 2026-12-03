use super::*;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImportEnvelope {
    pub schema: String,
    pub kind: String,
    #[serde(default)]
    pub base_revision: Option<i64>,
    #[serde(default)]
    pub project_id: Option<String>,
    /// 文件自称的 Agent。**不是认证凭据**，只用于审计与目录绑定校验。
    #[serde(default)]
    pub agent_id: Option<String>,
    #[serde(default)]
    pub payload: Value,
}

#[derive(Clone, Debug)]
pub struct ParsedDocument {
    pub envelope: ImportEnvelope,
    pub format: String,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct ScanReport {
    pub scanned: u32,
    pub imported: u32,
    pub skipped: u32,
    pub failed: u32,
    pub conflicts: u32,
    /// 未授权/默认策略下等待人工批准的条数（不写业务表）。
    pub pending_review: u32,
    pub files: Vec<String>,
    pub messages: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct SyncStatus {
    pub workspace: Option<workspace::WorkspaceStatus>,
    pub pending_imports: i64,
    pub conflicts: i64,
    pub pending_reviews: i64,
    pub last_error: Option<String>,
    pub recent_events: Vec<store::SyncEventRecord>,
}

/// 待审核的导入请求（只存元数据，正文留在共享目录）。
#[derive(Clone, Debug, Serialize)]
pub struct ImportRequest {
    pub id: String,
    pub workspace_row_id: String,
    pub rel_path: String,
    pub content_hash: String,
    pub kind: String,
    pub project_id: String,
    pub claimed_agent_id: String,
    pub status: String,
    pub reason: String,
    pub created_at: String,
    pub updated_at: String,
    pub decided_at: Option<String>,
    pub decided_by: String,
}

pub fn sha256(text: &str) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(text.as_bytes());
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

/// 解析 JSON 信封或 Markdown（front matter）文档。
pub fn parse_external_document(raw: &str, path: &Path) -> AppResult<ParsedDocument> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if ext == "json" {
        let envelope: ImportEnvelope = serde_json::from_str(raw)?;
        if envelope.schema != "taskdock.import/1" {
            return Err(validation(format!(
                "schema 必须为 taskdock.import/1（当前 {}）",
                envelope.schema
            )));
        }
        validate_envelope(&envelope)?;
        return Ok(ParsedDocument {
            envelope,
            format: "json".into(),
        });
    }
    // Markdown：front matter + 正文
    let text = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let body_start = text
        .strip_prefix("---\n")
        .or_else(|| text.strip_prefix("---\r\n"))
        .ok_or_else(|| validation("Markdown 导入必须包含 --- front matter"))?;
    let end = body_start
        .find("\n---")
        .ok_or_else(|| validation("front matter 未闭合（缺少 --- 结束行）"))?;
    let front = &body_start[..end];
    let body = body_start[end + 4..]
        .trim_start_matches(['\r', '\n'])
        .trim_end_matches(['\r', '\n']);
    let mut kind = String::new();
    let mut base_revision: Option<i64> = None;
    let mut project_id: Option<String> = None;
    let mut title: Option<String> = None;
    let mut agent_id: Option<String> = None;
    for line in front.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let key = key.trim();
        let value = value.trim().trim_matches('"');
        match key {
            "kind" => kind = value.to_string(),
            "base_revision" => base_revision = value.parse().ok(),
            "project_id" => project_id = Some(value.to_string()),
            "title" => title = Some(value.to_string()),
            "agent_id" => agent_id = Some(value.to_string()),
            _ => {}
        }
    }
    if kind.is_empty() {
        return Err(validation("front matter 缺少 kind"));
    }
    // ID 标准：`taskdock_id` 是规范字段，`task_id` 作为唯一别名接受；
    // 两者同时出现且不一致时拒绝，避免长期无规则共存。
    let canonical_id = front_value(front, "taskdock_id");
    let alias_id = front_value(front, "task_id");
    let task_id = match (canonical_id, alias_id) {
        (Some(a), Some(b)) if a != b => {
            return Err(validation(
                "front matter 的 taskdock_id 与 task_id 不一致；请只保留 taskdock_id",
            ))
        }
        (Some(a), _) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };
    let payload = match kind.as_str() {
        "knowledge.create" => json!({
            "title": title.unwrap_or_else(|| "未命名".into()),
            "content": body,
            "kb_id": front_value(front, "kb_id"),
        }),
        "decision.create" => json!({
            "title": title.unwrap_or_else(|| "未命名决策".into()),
            "decision": body,
            "context": front_value(front, "context").unwrap_or_default(),
        }),
        "task.create" => json!({
            "title": title.unwrap_or_else(|| "未命名任务".into()),
            "description": body,
        }),
        "task.update" => json!({
            "task_id": task_id.unwrap_or_default(),
            "title": title.unwrap_or_else(|| "未命名任务".into()),
            "description": body,
        }),
        "task.complete" => json!({ "task_id": task_id.unwrap_or_default() }),
        "handoff.create" => json!({
            "to_agent_id": front_value(front, "to_agent_id").unwrap_or_default(),
            "summary": title.unwrap_or_else(|| body.chars().take(200).collect()),
            "task_id": task_id,
        }),
        "report.create" => json!({
            "summary": title.unwrap_or_else(|| body.chars().take(200).collect()),
            "handoff_id": front_value(front, "handoff_id"),
            "task_id": task_id,
        }),
        // 领域受限导入：正文/备注取 Markdown 正文，其余字段只从 front matter 读取。
        "novel.chapter.content.update" => json!({
            "chapter_id": front_value(front, "chapter_id").unwrap_or_default(),
            "content": body,
        }),
        "comic.media.update" => json!({
            "media_id": front_value(front, "media_id").unwrap_or_default(),
            "version_label": front_value(front, "version_label").unwrap_or_default(),
            "status": front_value(front, "status"),
            "review_note": if body.is_empty() { None } else { Some(body) },
        }),
        "comic.media.adopt" => json!({
            "media_id": front_value(front, "media_id").unwrap_or_default(),
        }),
        _ => json!({ "content": body, "title": title, "task_id": task_id }),
    };
    let envelope = ImportEnvelope {
        schema: "taskdock.import/1".into(),
        kind,
        base_revision,
        project_id,
        agent_id,
        payload,
    };
    validate_envelope(&envelope)?;
    Ok(ParsedDocument {
        envelope,
        format: "markdown".into(),
    })
}

pub fn front_value(front: &str, key: &str) -> Option<String> {
    front.lines().find_map(|line| {
        let (k, v) = line.split_once(':')?;
        if k.trim() == key {
            let value = v.trim().trim_matches('"').to_string();
            if value.is_empty() {
                None
            } else {
                Some(value)
            }
        } else {
            None
        }
    })
}

pub fn supported_kinds() -> Vec<&'static str> {
    COMMON_KINDS
        .iter()
        .copied()
        .chain(domain_import::kinds())
        .collect()
}

pub fn validate_envelope(envelope: &ImportEnvelope) -> AppResult<()> {
    if domain_import::is_domain_kind(&envelope.kind) {
        return domain_import::validate_envelope(envelope);
    }
    if !COMMON_KINDS.contains(&envelope.kind.as_str()) {
        return Err(validation(format!(
            "kind 必须是 {} 之一（当前 {}）",
            supported_kinds().join("|"),
            envelope.kind
        )));
    }
    let payload = envelope
        .payload
        .as_object()
        .ok_or_else(|| validation("payload 必须是对象"))?;
    let require = |key: &str| -> AppResult<()> {
        payload
            .get(key)
            .and_then(|v| v.as_str())
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
            .then_some(())
            .ok_or_else(|| validation(format!("payload 缺少非空字段 {key}")))
    };
    match envelope.kind.as_str() {
        "task.create" => require("title")?,
        "task.update" | "task.complete" => require("task_id")?,
        "knowledge.create" => {
            require("title")?;
            require("content")?;
        }
        "decision.create" => require("title")?,
        "handoff.create" => {
            require("to_agent_id")?;
            require("summary")?;
        }
        "report.create" => require("summary")?,
        _ => {}
    }
    let creates = matches!(
        envelope.kind.as_str(),
        "task.create" | "knowledge.create" | "decision.create" | "handoff.create" | "report.create"
    );
    if !creates && envelope.base_revision.is_none() {
        return Err(validation(
            "更新类导入必须提供 base_revision（否则视为静默覆盖）",
        ));
    }
    Ok(())
}

pub fn payload<'a>(doc: &'a ParsedDocument, key: &str) -> Option<&'a str> {
    doc.envelope.payload.get(key).and_then(|v| v.as_str())
}

pub fn payload_strings(doc: &ParsedDocument, key: &str) -> Vec<String> {
    doc.envelope
        .payload
        .get(key)
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// 本次导入写入的真实资源 ID（审计 / 冲突 / 操作记录共用）。
pub fn imported_resource_id(doc: &ParsedDocument) -> String {
    if domain_import::is_domain_kind(&doc.envelope.kind) {
        domain_import::resource_id(doc)
    } else {
        payload(doc, "task_id").unwrap_or("").to_string()
    }
}

/// 创建的 ID 由业务事务生成；提交后的操作记录持有真实指针，不能从文件猜测。
pub fn committed_import_target(
    db: &Db,
    doc: &ParsedDocument,
    operation: Option<&operations::AgentOperation>,
) -> (String, String, Option<i64>) {
    if domain_import::requires_project_policy(&doc.envelope.kind) {
        if let Some(committed) = operation
            .and_then(|op| operations::get(db, &op.id).ok().flatten())
            .filter(|op| !op.resource_id.is_empty())
        {
            return (
                committed.resource_kind,
                committed.resource_id,
                committed.revision,
            );
        }
    }
    (
        doc.envelope
            .kind
            .split('.')
            .next()
            .unwrap_or("")
            .to_string(),
        imported_resource_id(doc),
        doc.envelope.base_revision,
    )
}

/// 文件声明的项目（`envelope.project_id` / `payload.project_id`）。
///
/// **只用于一致性校验与审计，不得用于权限判定**——命名即约束。v81 的
/// `import_target_project()` 先信任这里的值，导致「伪造 project_id」即可越过项目边界。
pub fn declared_project(doc: &ParsedDocument) -> String {
    if let Some(pid) = doc
        .envelope
        .project_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        return pid.to_string();
    }
    payload(doc, "project_id")
        .map(str::trim)
        .unwrap_or("")
        .to_string()
}

pub fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|item| !item.trim().is_empty())
}

/// 按**真实数据库**推导资源的项目归属。查不到就是 `None`，不猜。
///
/// - task → `workspace_task_links`（`perms::task_project`）；
/// - decision → `agent_decisions.project_id`；
/// - handoff → `agent_handoffs.project_id`；
/// - report → 报告自身归属，回退到其 handoff 的项目；
/// - knowledge → 文档 → 知识库 → 项目（创建阶段用载荷 `kb_id`）。
pub fn resource_project(
    db: &Db,
    kind: &str,
    doc: &ParsedDocument,
    resource_id: &str,
) -> AppResult<Option<String>> {
    // 领域更新类：真实归属来自章节/素材行，文件声明不参与。
    if domain_import::is_domain_kind(kind) {
        return domain_import::resource_project(db, kind, doc);
    }
    let family = kind.split('.').next().unwrap_or(kind);
    let explicit = resource_id.trim();
    // 显式资源 ID 优先，其次才是载荷里的同义字段。
    let pick = |keys: &[&str]| -> String {
        if !explicit.is_empty() {
            return explicit.to_string();
        }
        keys.iter()
            .find_map(|key| payload(doc, key))
            .map(str::trim)
            .unwrap_or("")
            .to_string()
    };
    match family {
        "task" => {
            let id = pick(&["task_id"]);
            if id.is_empty() {
                return Ok(None);
            }
            db.with_read(|conn| perms::task_project(conn, &id))
        }
        "decision" => {
            let id = pick(&["decision_id", "id"]);
            if id.is_empty() {
                return Ok(None);
            }
            db.with_read(|conn| {
                Ok(non_empty(
                    conn.query_row(
                        "SELECT project_id FROM agent_decisions WHERE id = ?1",
                        rusqlite::params![id],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?,
                ))
            })
        }
        "handoff" => {
            let id = pick(&["handoff_id", "id"]);
            if id.is_empty() {
                return Ok(None);
            }
            db.with_read(|conn| {
                Ok(non_empty(
                    conn.query_row(
                        "SELECT project_id FROM agent_handoffs WHERE id = ?1",
                        rusqlite::params![id],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?,
                ))
            })
        }
        "report" => {
            let id = pick(&["report_id", "id"]);
            if id.is_empty() {
                return Ok(None);
            }
            db.with_read(|conn| {
                Ok(non_empty(
                    conn.query_row(
                        "SELECT COALESCE(NULLIF(r.project_id, ''), h.project_id)
                         FROM agent_work_reports r
                         LEFT JOIN agent_handoffs h ON h.id = r.handoff_id
                         WHERE r.id = ?1",
                        rusqlite::params![id],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .optional()?
                    .flatten(),
                ))
            })
        }
        "knowledge" => {
            let doc_id = pick(&["document_id", "id"]);
            db.with_read(|conn| {
                if !doc_id.is_empty() {
                    let from_doc: Option<String> = conn
                        .query_row(
                            "SELECT kb.project_id FROM knowledge_documents d
                             JOIN knowledge_bases kb ON kb.id = d.kb_id
                             WHERE d.id = ?1",
                            rusqlite::params![doc_id],
                            |r| r.get::<_, Option<String>>(0),
                        )
                        .optional()?
                        .flatten();
                    if let Some(pid) = non_empty(from_doc) {
                        return Ok(Some(pid));
                    }
                }
                let kb_id = payload(doc, "kb_id").map(str::trim).unwrap_or("");
                if kb_id.is_empty() {
                    return Ok(None);
                }
                let from_kb: Option<String> = conn
                    .query_row(
                        "SELECT project_id FROM knowledge_bases WHERE id = ?1",
                        rusqlite::params![kb_id],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .optional()?
                    .flatten();
                Ok(non_empty(from_kb))
            })
        }
        _ => Ok(None),
    }
}

/// 一次导入的**有效归属项目**：权限判定与业务落库都只能用它。
///
/// - 更新类（`task.update` / `task.complete` / 领域更新）：必须有数据库推导出的真实归属；
///   查不到 → `forbidden`；文件声明与真实不一致 → `forbidden`；返回真实归属。
/// - 创建类：授权限定项目 → 返回 `grant.project_id`（声明不一致 → `forbidden`）；
///   全局授权 → 用文件声明（`report.create` 由 handoff 推导）。
pub fn effective_import_project(
    db: &Db,
    grant: Option<&ImportGrant>,
    kind: &str,
    doc: &ParsedDocument,
) -> AppResult<String> {
    let declared = declared_project(doc);
    let scope = grant
        .map(|item| item.project_id.trim().to_string())
        .unwrap_or_default();
    // 显式项目策略决定写入范围，业务层在同一事务重新核对已存在资源。
    if domain_import::requires_project_policy(kind) {
        let grant = grant.ok_or_else(|| forbidden("领域写入需要显式绑定项目的目录授权"))?;
        if scope.is_empty() || grant.authorization_id == "manual-approval" {
            return Err(forbidden("领域写入需要显式绑定项目的目录授权"));
        }
        if !declared.is_empty() && declared != scope {
            return Err(forbidden("文件声明项目与目录授权不一致"));
        }
        return Ok(scope);
    }
    let is_update =
        matches!(kind, "task.update" | "task.complete") || domain_import::is_domain_kind(kind);

    if is_update {
        let real = non_empty(resource_project(db, kind, doc, "")?);
        let Some(grant) = grant else {
            // 本机/内部主体：归属以业务层的 NotFound 为准，这里只给能算到的值。
            return Ok(real.unwrap_or(declared));
        };
        // 以下错误会直接回到外部 Agent。资源不存在、资源属于其他项目、
        // 授权范围不匹配必须返回**同一个**错误：任何差异都会让外部主体
        // 用错误信息探测其他项目资源是否存在，或反推真实归属项目 ID。
        let real = real.ok_or_else(resource_access_error)?;
        if !declared.is_empty() && declared != real {
            return Err(resource_access_error());
        }
        if perms::check_import_project_scope(grant, &real).is_err() {
            return Err(resource_access_error());
        }
        return Ok(real);
    }

    // 授权限定项目（`grant = None` 时 scope 为空，等价于全局授权）。
    if !scope.is_empty() {
        if !declared.is_empty() && declared != scope {
            return Err(forbidden(format!(
                "导入授权仅允许项目 {scope}（文件声明 {declared}）"
            )));
        }
        // 创建类也要校验「借壳」：载荷指向的资源（如 kb_id / handoff_id）若已属其他项目，一律拒绝。
        // 目标资源真实归属不得回显：错误会回到外部 Agent（与更新类同一语义）。
        if let Some(real) = non_empty(resource_project(db, kind, doc, "")?) {
            if real != scope {
                return Err(resource_access_error());
            }
        }
        // 报告的真实归属来自 handoff：必须与授权项目一致，
        // 否则「声明项目 = 授权项目、handoff 属于别的项目」就能跨项目写报告。
        if kind == "report.create" {
            if let Some(real) = handoff_project(db, doc)? {
                if real != scope {
                    return Err(resource_access_error());
                }
            }
        }
        return Ok(scope);
    }

    // 全局授权：创建类用文件声明；报告优先由 handoff 推导（P2-2 由 Agent D 收紧）。
    if kind == "report.create" {
        if let Some(real) = handoff_project(db, doc)? {
            if !declared.is_empty() && declared != real {
                if grant.is_some() {
                    // 外部 Agent：交接真实归属不得回显（本机主体保留原始原因）。
                    return Err(resource_access_error());
                }
                return Err(forbidden(format!(
                    "文件声明的 project_id={declared} 与交接所属项目 {real} 不一致"
                )));
            }
            return Ok(real);
        }
    }
    Ok(declared)
}

/// 报告所关联交接的真实项目归属（`agent_handoffs.project_id`）。
///
/// 报告的归属**只能**来自 handoff：文件声明的 `project_id` 不构成授权依据。
/// 「报告归属 → 授权项目」的比较必须在项目根域上进行：历史交接行可能仍以
/// 计划 ID 归属（v92 之前写入），这里先解析为项目根；解析不出（项目已删除/
/// 悬空旧行）保持现行为返回原值，由导入链路的存在性校验拒绝。
pub fn handoff_project(db: &Db, doc: &ParsedDocument) -> AppResult<Option<String>> {
    let handoff_id = payload(doc, "handoff_id")
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let Some(handoff_id) = handoff_id else {
        return Ok(None);
    };
    let project_id = db.with_read(|conn| {
        Ok(non_empty(
            conn.query_row(
                "SELECT project_id FROM agent_handoffs WHERE id = ?1",
                rusqlite::params![handoff_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?,
        ))
    })?;
    let Some(project_id) = project_id else {
        return Ok(None);
    };
    let root =
        db.with_read(|conn| crate::project_hub::service::resolve_project_root(conn, &project_id))?;
    Ok(Some(root.unwrap_or(project_id)))
}

pub fn claimed_identity(doc: &ParsedDocument) -> ImportIdentity {
    match doc
        .envelope
        .agent_id
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        Some(id) => ImportIdentity::ClaimedAgent(id.to_string()),
        None => ImportIdentity::Unknown,
    }
}

/// 创建类落库时的项目字段：以已校验的**有效归属**为准，文件声明只在校验阶段使用。
pub fn project_field(project_id: &str) -> Option<String> {
    non_empty(Some(project_id.to_string()))
}

/// 导入一份已通过校验的文档。返回一条可读摘要，供扫描报告展示。
///
/// 写入前再做一次能力预检（入口层可能已判过，但服务层不能依赖调用方）。
pub fn import_document(db: &Db, principal: &Principal, doc: &ParsedDocument) -> AppResult<String> {
    import_document_guarded(db, principal, doc, &store::NoGuard)
}

/// 文件入口提供真实工作空间和相对路径，禁止用文件声明补出策略上下文。
pub fn import_file_document_guarded(
    db: &Db,
    principal: &Principal,
    doc: &ParsedDocument,
    workspace_row_id: &str,
    rel_path: &str,
    allow_review: bool,
    guard: &dyn store::WriteGuard,
) -> AppResult<String> {
    if !domain_import::requires_project_policy(&doc.envelope.kind) {
        return import_document_guarded(db, principal, doc, guard);
    }
    let policy_guard = perms::ImportPolicyGuard::new(
        db,
        principal,
        workspace_row_id,
        rel_path,
        Capability::ProjectsWrite,
        allow_review,
        guard,
    )?;
    import_document_guarded(db, principal, doc, &policy_guard)
}

/// 带**事务内守卫**的导入（v82：租约 fencing）。
///
/// `guard` 的 `check` / `complete` 与业务写入处于**同一个写事务**：
/// - 租约已被他人抢占（`attempt` 不匹配）或已过期 → `check` 失败 → 事务回滚，
///   业务数据**零写入**（旧执行者无法在新执行者取得租约后继续提交数据）；
/// - 业务写入成功 → `complete` 在同一事务内把租约置 `ok`，
///   因此「业务已写、租约未完成」的窗口不存在（崩溃后两者都不生效，可安全重试）。
pub fn import_document_guarded(
    db: &Db,
    principal: &Principal,
    doc: &ParsedDocument,
    guard: &dyn store::WriteGuard,
) -> AppResult<String> {
    let kind = doc.envelope.kind.as_str();
    let capability = perms::resolve_import_capability(kind)
        .ok_or_else(|| validation(format!("未支持的导入类型: {kind}")))?;
    // 归属只认 `effective_import_project`（数据库推导 + 授权范围），文件声明仅作一致性校验。
    let project_id = perms::check_import_resource_scope(db, principal.import.as_ref(), kind, doc)?;
    if let Some(grant) = principal.import.as_ref() {
        perms::check_import_project_scope(grant, &project_id)?;
    }
    let resource_id = imported_resource_id(doc);
    perms::require(db, principal, capability, &resource_id)?;

    let base = doc.envelope.base_revision;
    match kind {
        // 领域受限导入：权限/归属/版本/业务写入全部由 `domain_import` 在事务内完成。
        k if domain_import::is_domain_kind(k) => {
            domain_import::import_document_guarded(db, principal, doc, &project_id, guard)
        }
        "task.create" => {
            let input = service::TaskCreateInput {
                title: payload(doc, "title").unwrap_or_default().to_string(),
                description: payload(doc, "description").unwrap_or_default().to_string(),
                priority: doc
                    .envelope
                    .payload
                    .get("priority")
                    .and_then(|v| v.as_u64())
                    .map(|v| v.min(3) as u8),
                category: payload(doc, "category").map(str::to_string),
                tags: payload_strings(doc, "tags").into(),
                due_at: payload(doc, "due_at").map(str::to_string),
                remind_at: payload(doc, "remind_at").map(str::to_string),
                advance_minutes: doc
                    .envelope
                    .payload
                    .get("advance_minutes")
                    .and_then(|v| v.as_i64()),
            };
            // 关联是项目工作空间语义：先把入参（兼容计划 ID）解析为项目根并确认真实存在，
            // 再做业务写入，避免「任务已建、关联失败」留下半条数据（失败会释放租约并允许重试）。
            // 不能再用旧 project_kind 字符串比较判断项目有效性。
            let attach_project = if project_id.trim().is_empty() {
                String::new()
            } else {
                db.with_read(|conn| {
                    crate::project_hub::service::resolve_project_root(conn, &project_id)
                })?
                .ok_or_else(|| {
                    validation(format!(
                        "授权项目 {project_id} 不是项目工作空间中的项目，无法关联导入任务"
                    ))
                })?
            };
            // 建任务 + 关联项目 + 租约收尾在同一个事务内（守卫贯穿其中）。
            let task = service::create_task_guarded(db, principal, input, guard, &attach_project)?;
            Ok(format!("创建任务 {}（{}）", task.id, task.title))
        }
        "task.update" => {
            let id = payload(doc, "task_id").unwrap_or_default();
            let patch = service::TaskPatch {
                title: payload(doc, "title").map(str::to_string),
                description: payload(doc, "description").map(str::to_string),
                priority: doc
                    .envelope
                    .payload
                    .get("priority")
                    .and_then(|v| v.as_u64())
                    .map(|v| v.min(3) as u8),
                category: payload(doc, "category").map(str::to_string),
                tags: doc
                    .envelope
                    .payload
                    .get("tags")
                    .and_then(|v| v.as_array())
                    .map(|items| {
                        items
                            .iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    }),
                due_at: payload(doc, "due_at").map(str::to_string),
                clear_due_at: false,
                remind_at: payload(doc, "remind_at").map(str::to_string),
                clear_remind_at: false,
                advance_minutes: None,
            };
            let task = service::update_task_guarded(db, principal, id, patch, base, guard)?;
            Ok(format!("更新任务 {}（revision 校验通过）", task.id))
        }
        "task.complete" => {
            let id = payload(doc, "task_id").unwrap_or_default();
            let task = service::complete_task_guarded(db, principal, id, base, guard)?;
            Ok(format!("完成任务 {}（当前 {}）", task.id, task.status))
        }
        "knowledge.create" => {
            let input = service::KnowledgeCreateInput {
                title: payload(doc, "title").unwrap_or_default().to_string(),
                content: payload(doc, "content").unwrap_or_default().to_string(),
                kb_id: payload(doc, "kb_id").map(str::to_string),
                kb_name: payload(doc, "kb_name").map(str::to_string),
            };
            let document = service::create_knowledge_guarded(db, principal, input, guard)?;
            Ok(format!("写入知识 {}（{}）", document.id, document.title))
        }
        "decision.create" => {
            let input = store::DecisionInput {
                title: payload(doc, "title").unwrap_or_default().to_string(),
                project_id: project_field(&project_id),
                // 归属与类型由 store 按项目根推导，文件声明的旧 project_kind 不参与判定。
                project_kind: None,
                context: payload(doc, "context").unwrap_or_default().to_string(),
                decision: payload(doc, "decision").unwrap_or_default().to_string(),
                consequences: payload(doc, "consequences").unwrap_or_default().to_string(),
                alternatives: payload(doc, "alternatives").unwrap_or_default().to_string(),
                tags: payload_strings(doc, "tags"),
                status: payload(doc, "status").map(str::to_string),
            };
            let decision = store::create_decision_guarded(db, principal, input, guard)?;
            Ok(format!("记录决策 {}（{}）", decision.id, decision.title))
        }
        "handoff.create" => {
            let input = store::HandoffInput {
                to_agent_id: payload(doc, "to_agent_id").unwrap_or_default().to_string(),
                summary: payload(doc, "summary").unwrap_or_default().to_string(),
                task_id: payload(doc, "task_id").map(str::to_string),
                project_id: project_field(&project_id),
                // 交接归属由 handoff 层解析为项目根，旧 project_kind 声明不参与判定。
                project_kind: None,
                completed_items: payload_strings(doc, "completed_items"),
                pending_items: payload_strings(doc, "pending_items"),
                decisions: Vec::new(),
                files_changed: payload_strings(doc, "files_changed"),
                risks: payload_strings(doc, "risks"),
                next_steps: payload_strings(doc, "next_steps"),
            };
            let created = handoff::create_handoff_guarded(db, principal, input, guard)?;
            Ok(format!(
                "创建交接 {}（{} → {}）",
                created.handoff.id, created.handoff.from_agent_id, created.handoff.to_agent_id
            ))
        }
        "report.create" => {
            let input = store::ReportInput {
                summary: payload(doc, "summary").unwrap_or_default().to_string(),
                result: payload(doc, "result").map(str::to_string),
                handoff_id: payload(doc, "handoff_id").map(str::to_string),
                project_id: project_field(&project_id),
                task_id: payload(doc, "task_id").map(str::to_string),
                completed_items: payload_strings(doc, "completed_items"),
                pending_items: payload_strings(doc, "pending_items"),
                files_changed: payload_strings(doc, "files_changed"),
                evidence: doc
                    .envelope
                    .payload
                    .get("evidence")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default(),
                risks: payload_strings(doc, "risks"),
            };
            let out = handoff::create_report_guarded(db, principal, input, guard)?;
            Ok(format!(
                "提交报告 {}（{}）",
                out.report.id, out.report.result
            ))
        }
        other => Err(validation(format!("未支持的导入类型: {other}"))),
    }
}

/// 幂等键：操作类型 + 请求标识（相对路径 + 内容 Hash）+ 稳定 actor。
/// 单看内容 Hash 会把「不同文件、相同内容」误判为同一操作。
pub fn claim_key(rel_path: &str, kind: &str, hash: &str, actor: &str) -> String {
    let mut raw = String::new();
    for part in [rel_path, kind, hash, actor] {
        raw.push_str(part);
        raw.push('\u{1f}');
    }
    sha256(&raw)
}

/// 每次执行独立的租约持有者标识（同一 actor 的两次执行必须可区分）。
pub fn lease_owner(scene: &str) -> String {
    format!("{scene}:{}", uuid::Uuid::new_v4())
}
