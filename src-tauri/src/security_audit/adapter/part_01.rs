use super::*;

/// 查询过滤参数（camelCase 入参，全部可选；与前端 `SecurityAuditFilter` 对齐）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditFilterArgs {
    pub source: Option<String>,
    pub category: Option<String>,
    pub event_type: Option<String>,
    pub result: Option<String>,
    /// 主体过滤：设备 UUID / 代理 ID 精确匹配，或最小化网段/标识前缀匹配。
    pub device: Option<String>,
    /// RFC3339，含边界。
    pub from: Option<String>,
    /// RFC3339，含边界。
    pub to: Option<String>,
    pub limit: Option<u32>,
    pub offset: Option<u32>,
}

/// 统一事件视图。`id` = `<source>:<原始 id>`，不是任何物理表的主键。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedAuditEvent {
    pub id: String,
    pub source: String,
    pub event_type: String,
    pub category: String,
    pub subject: Option<String>,
    pub action: String,
    pub result: String,
    pub reason_code: Option<String>,
    pub trace_id: Option<String>,
    pub created_at: String,
}

/// 单源覆盖状态：未接入/不可读必须显式说明，不能伪装成「没有事件」。
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedSourceStatus {
    pub source: String,
    /// `available` | `empty` | `locked` | `notWired` | `error`
    pub status: String,
    pub total: Option<i64>,
    pub note: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedAuditPage {
    pub items: Vec<UnifiedAuditEvent>,
    /// 当前过滤条件下合并视图的真实总条数（`source` 过滤参与收窄）。
    pub total: i64,
    pub offset: u32,
    pub limit: u32,
    /// `offset + limit < total`：当前过滤条件下还有下一页（下一页必非空）。
    /// 旧前端忽略本字段时回退 `total` 判断。
    pub has_more: bool,
    /// 至少一个入选来源的取数触达单次 fetch 上限，合并结果可能不完整；
    /// 前端须明确提示已达查询上限。不会出现「可点下一页却返回空」。
    pub truncated: bool,
    pub sources: Vec<UnifiedSourceStatus>,
}

/// 保险库审计只读入口。生产实现包装 [`VaultState`]；测试注入内存桩。
pub trait VaultAuditReader: Send + Sync {
    /// 运行态：`unlocked` / `locked` / `noVault` / `recovery`。
    fn runtime(&self) -> &str;
    /// 读取最近 `limit` 条审计行（调用方已确认可读）。
    fn load_audit(&self, limit: usize) -> AppResult<Vec<VaultAuditRow>>;
}

/// 与保险箱 `AuditRow` 对齐的最小投影（`count` 不进入统一视图）。
#[derive(Debug, Clone)]
pub struct VaultAuditRow {
    pub id: i64,
    pub at: String,
    pub event: String,
    pub outcome: String,
    pub reason_code: Option<String>,
}

/// Personal Hub 审计只读入口。当前主进程未持有 HubStore（独立进程 + 管道协议
/// 未暴露审计读取方法），生产接线传 `None`；保留 trait 供后续管道方法/状态接入。
pub trait HubAuditReader: Send + Sync {
    fn query(
        &self,
        filter: &AuditFilterArgs,
        fetch_limit: u32,
        offset: u32,
    ) -> AppResult<HubSourcePage>;
}

#[derive(Debug, Clone)]
pub struct HubSourcePage {
    pub total: i64,
    pub items: Vec<UnifiedAuditEvent>,
}

/// 查询上下文：主库 + 可选外部源提供者。
pub struct AuditSources<'a> {
    pub vault: Option<&'a dyn VaultAuditReader>,
    pub hub: Option<&'a dyn HubAuditReader>,
}

/// 生产保险库源：从 [`VaultState`] 读取会话态与审计表。
pub struct TauriVaultSource {
    state: Arc<VaultState>,
}

impl TauriVaultSource {
    pub fn new(state: Arc<VaultState>) -> Self {
        Self { state }
    }
}

impl VaultAuditReader for TauriVaultSource {
    fn runtime(&self) -> &str {
        match self.state.session.read().runtime {
            RuntimeState::Unlocked => "unlocked",
            RuntimeState::NoVault => "noVault",
            RuntimeState::Recovery => "recovery",
            RuntimeState::Locked => "locked",
        }
    }

    fn load_audit(&self, limit: usize) -> AppResult<Vec<VaultAuditRow>> {
        let rows = self
            .state
            .with_store(|store| store.load_audit(limit))
            .map_err(|e| AppError::Agent(format!("vault audit read failed: {}", e.message)))?;
        Ok(rows
            .into_iter()
            .map(|r| VaultAuditRow {
                id: r.id,
                at: r.at,
                event: r.event,
                outcome: r.outcome,
                reason_code: r.reason_code,
            })
            .collect())
    }
}

/// 合并查询：每源按 `min(offset+limit, 200)+1` 取数（含 1 条探测），合并排序后切片。
///
/// 契约（`docs/DIAGNOSTICS.md` §26.2）：
/// - `total` = **当前过滤条件下**入选来源的真实计数之和（`source` 过滤参与收窄）；
/// - `hasMore` = 合并可见条数 > `offset+limit`：下一页必非空，绝不会出现
///   「可点下一页却返回空」；
/// - `truncated` = 任一入选来源取数触达 fetch 上限：深分页不可再回答，前端明确提示；
/// - 来源覆盖状态 `sources[]` 始终完整返回四源（source 过滤不影响状态列表完整性）。
pub fn unified_query(
    db: &Db,
    filter: &AuditFilterArgs,
    sources: &AuditSources<'_>,
) -> AppResult<UnifiedAuditPage> {
    let (limit, offset) = filter.normalized_limit_offset();
    let fetch = offset
        .saturating_add(limit)
        .min(MAX_PAGE_LIMIT * 2)
        .saturating_add(1)
        .min(FETCH_CAP);

    let security = query_security(db, filter, fetch)?;
    let mcp = query_mcp(db, filter, fetch)?;
    let vault = query_vault(sources.vault, filter, fetch);
    let hub = query_hub(sources.hub, filter, fetch);

    let outcomes = [security, mcp, vault, hub];
    let included = |source: &str| source_matches_filter(source, filter);
    let total: i64 = outcomes
        .iter()
        .filter(|o| included(&o.status.source))
        .map(|o| o.total)
        .sum();
    let truncated = outcomes
        .iter()
        .any(|o| included(&o.status.source) && o.truncated);

    let mut items: Vec<UnifiedAuditEvent> = outcomes
        .iter()
        .flat_map(|o| o.items.iter().cloned())
        .filter(|e| included(&e.source))
        .collect();
    items.sort_by(compare_events_desc);
    let has_more = items.len() as i64 > i64::from(offset.saturating_add(limit));
    let items: Vec<_> = items
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .collect();

    Ok(UnifiedAuditPage {
        items,
        total,
        offset,
        limit,
        has_more,
        truncated,
        sources: outcomes.into_iter().map(|o| o.status).collect(),
    })
}

impl AuditFilterArgs {
    /// 分页归一：limit 1..=100 默认 50；offset 默认 0。
    pub fn normalized_limit_offset(&self) -> (u32, u32) {
        let limit = self.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_PAGE_LIMIT);
        let offset = self.offset.unwrap_or(0);
        (limit, offset)
    }
}

pub(crate) struct SourceOutcome {
    items: Vec<UnifiedAuditEvent>,
    total: i64,
    /// 该源可能还有未取到的匹配条目（取数触达 fetch 上限）。
    truncated: bool,
    status: UnifiedSourceStatus,
}

pub(crate) fn available_status(source: &str, total: i64) -> UnifiedSourceStatus {
    let status = if total > 0 { "available" } else { "empty" };
    UnifiedSourceStatus {
        source: source.to_string(),
        status: status.to_string(),
        total: Some(total),
        note: None,
    }
}

/// 库内 category → 统一分类的 SQL 表达式，与 [`map_security_category`] 逐条对应：
/// 设备撤销事件独立归 `deviceRevoke`；已知分类直通；其余落 `other`。
/// 常量均为编译期 ASCII 标识，可安全内插。
pub(crate) fn security_category_expr() -> String {
    format!(
        "CASE WHEN event_type = '{}' THEN 'deviceRevoke' \
         WHEN category IN ('{}', '{}', '{}', '{}') THEN category \
         ELSE 'other' END",
        EVENT_DEVICE_REVOKED, CATEGORY_PAIRING, CATEGORY_AUTH, CATEGORY_MCP, CATEGORY_CLIPBOARD,
    )
}

/// 主体过滤入参：空串视同未过滤（与 [`device_matches`] 的空条件语义一致）。
pub(crate) fn non_empty(value: Option<&str>) -> Option<&str> {
    value.filter(|v| !v.is_empty())
}

pub(crate) fn query_security(
    db: &Db,
    filter: &AuditFilterArgs,
    fetch: u32,
) -> AppResult<SourceOutcome> {
    // 过滤条件全部下沉为与内存过滤等价的 SQL 谓词：COUNT 与列表完全同条件，
    // `total` 即当前过滤条件下的真实条数（`docs/DIAGNOSTICS.md` §26.2）。
    let device = non_empty(filter.device.as_deref());
    let category_expr = security_category_expr();
    let where_clause = format!(
        "WHERE (?1 IS NULL OR event_type = ?1)\
         AND (?2 IS NULL OR result = ?2)\
         AND (?3 IS NULL OR datetime(created_at) >= datetime(?3))\
         AND (?4 IS NULL OR datetime(created_at) <= datetime(?4))\
         AND (?5 IS NULL OR {category_expr} = ?5)\
         AND (?6 IS NULL OR subject = ?6 OR substr(subject, 1, length(?6)) = ?6)"
    );
    let count: i64 = db.with_read(|conn| {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM security_audit_log {where_clause}"),
            rusqlite::params![
                filter.event_type,
                filter.result,
                filter.from,
                filter.to,
                filter.category,
                device,
            ],
            |row| row.get(0),
        )
        .map_err(crate::error::AppError::from)
    })?;

    let items = db.with_read(|conn| {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id, category, event_type, subject, action, result,
                            reason_code, correlation_id, created_at
                     FROM security_audit_log {where_clause}
                     ORDER BY created_at DESC, id DESC
                     LIMIT ?7"
            ))
            .map_err(crate::error::AppError::from)?;
        let rows = stmt.query_map(
            rusqlite::params![
                filter.event_type,
                filter.result,
                filter.from,
                filter.to,
                filter.category,
                device,
                fetch,
            ],
            |row| {
                let raw_id: String = row.get(0)?;
                let stored_category: String = row.get(1)?;
                let event_type: String = row.get(2)?;
                let subject: Option<String> = row.get(3)?;
                let action: String = row.get(4)?;
                let result: String = row.get(5)?;
                let reason_code: Option<String> = row.get(6)?;
                let correlation_id: Option<String> = row.get(7)?;
                let created_at: String = row.get(8)?;
                Ok(UnifiedAuditEvent {
                    id: format!("{SOURCE_SECURITY_AUDIT_LOG}:{raw_id}"),
                    source: SOURCE_SECURITY_AUDIT_LOG.to_string(),
                    category: map_security_category(&event_type, &stored_category),
                    event_type,
                    subject,
                    action,
                    result,
                    reason_code,
                    trace_id: correlation_id.as_deref().and_then(validate_external_id),
                    created_at,
                })
            },
        )?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(crate::error::AppError::from)
    })?;

    Ok(SourceOutcome {
        total: count,
        truncated: count > i64::from(fetch),
        status: available_status(SOURCE_SECURITY_AUDIT_LOG, count),
        items,
    })
}

/// 库内 category → 统一分类：设备撤销事件独立归 `deviceRevoke`；已知分类直通；
/// 其余落 `other`，不伪造枚举值。与 [`security_category_expr`] 的 SQL CASE 保持逐条等价。
pub(crate) fn map_security_category(event_type: &str, stored: &str) -> String {
    if event_type == EVENT_DEVICE_REVOKED {
        return CATEGORY_DEVICE_REVOKE.to_string();
    }
    match stored {
        CATEGORY_PAIRING | CATEGORY_AUTH | CATEGORY_MCP | CATEGORY_CLIPBOARD => stored.to_string(),
        _ => CATEGORY_OTHER.to_string(),
    }
}

pub(crate) fn query_mcp(db: &Db, filter: &AuditFilterArgs, fetch: u32) -> AppResult<SourceOutcome> {
    // 结果/事件类型映射与 Rust 侧投影逐条对应：authz=0 → denied；
    // success=1 → ok；其余 failed；eventType = entity_type 非空则取之，否则 action。
    // category 恒为 mcp：显式传其它类别时该源必然为空，直接短路（COUNT 与列表同空）。
    if filter
        .category
        .as_deref()
        .is_some_and(|category| category != CATEGORY_MCP)
    {
        return Ok(SourceOutcome {
            items: Vec::new(),
            total: 0,
            truncated: false,
            status: available_status(SOURCE_MCP_AUDIT_LOG, 0),
        });
    }
    let device = non_empty(filter.device.as_deref());
    let where_clause = format!(
        "WHERE (?1 IS NULL OR datetime(created_at) >= datetime(?1))\
         AND (?2 IS NULL OR datetime(created_at) <= datetime(?2))\
         AND (?3 IS NULL OR CASE WHEN authz = 0 THEN '{}' WHEN success = 1 THEN '{}' ELSE '{}' END = ?3)\
         AND (?4 IS NULL OR CASE WHEN entity_type != '' THEN entity_type ELSE action END = ?4)\
         AND (?5 IS NULL OR agent_id = ?5 OR substr(agent_id, 1, length(?5)) = ?5)",
        RESULT_DENIED, RESULT_OK, RESULT_FAILED,
    );
    let count: i64 = db.with_read(|conn| {
        conn.query_row(
            &format!("SELECT COUNT(*) FROM mcp_audit_log {where_clause}"),
            rusqlite::params![
                filter.from,
                filter.to,
                filter.result,
                filter.event_type,
                device,
            ],
            |row| row.get(0),
        )
        .map_err(crate::error::AppError::from)
    })?;

    let items = db.with_read(|conn| {
        let mut stmt = conn
            .prepare(&format!(
                "SELECT id, agent_id, action, entity_type, entity_id, request_id,
                            success, authz, created_at
                     FROM mcp_audit_log {where_clause}
                     ORDER BY created_at DESC, rowid DESC
                     LIMIT ?6"
            ))
            .map_err(crate::error::AppError::from)?;
        let rows = stmt.query_map(
            rusqlite::params![
                filter.from,
                filter.to,
                filter.result,
                filter.event_type,
                device,
                fetch,
            ],
            |row| {
                let raw_id: String = row.get(0)?;
                let agent_id: String = row.get(1)?;
                let action: String = row.get(2)?;
                let entity_type: String = row.get(3)?;
                let _entity_id: String = row.get(4)?;
                let request_id: String = row.get(5)?;
                let success: i64 = row.get(6)?;
                let authz: i64 = row.get(7)?;
                let created_at: String = row.get(8)?;

                // 结果映射：authz=0 → denied；success=1 且 authz=1 → ok；其余 failed。
                let result = if authz == 0 {
                    RESULT_DENIED
                } else if success == 1 {
                    RESULT_OK
                } else {
                    RESULT_FAILED
                };
                let reason_code = if authz == 0 {
                    Some("authorization_denied".to_string())
                } else if success == 0 {
                    Some("operation_failed".to_string())
                } else {
                    None
                };
                let subject = (!agent_id.is_empty()).then_some(agent_id);
                let event_type = if entity_type.is_empty() {
                    action.clone()
                } else {
                    entity_type
                };

                Ok(UnifiedAuditEvent {
                    id: format!("{SOURCE_MCP_AUDIT_LOG}:{raw_id}"),
                    source: SOURCE_MCP_AUDIT_LOG.to_string(),
                    category: CATEGORY_MCP.to_string(),
                    event_type,
                    subject,
                    action,
                    result: result.to_string(),
                    reason_code,
                    trace_id: (!request_id.is_empty())
                        .then_some(request_id.as_str())
                        .and_then(validate_external_id),
                    created_at,
                })
            },
        )?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(crate::error::AppError::from)
    })?;

    Ok(SourceOutcome {
        total: count,
        truncated: count > i64::from(fetch),
        status: available_status(SOURCE_MCP_AUDIT_LOG, count),
        items,
    })
}

pub(crate) fn query_vault(
    reader: Option<&dyn VaultAuditReader>,
    filter: &AuditFilterArgs,
    fetch: u32,
) -> SourceOutcome {
    let Some(reader) = reader else {
        return SourceOutcome {
            items: Vec::new(),
            total: 0,
            truncated: false,
            status: UnifiedSourceStatus {
                source: SOURCE_VAULT.to_string(),
                status: "notWired".to_string(),
                total: None,
                note: Some("保险箱状态未接入审计适配层".to_string()),
            },
        };
    };

    match reader.runtime() {
        "unlocked" => match reader.load_audit(fetch as usize) {
            Ok(rows) => {
                // total = 可读窗口内同一过滤后的真实条数（不是 raw 计数、也不是 items 切片）；
                // 受保险库存储自身上限（AUDIT_MAX_ROWS）约束。取数触达 fetch 即保守标记 truncated。
                let window_truncated = rows.len() >= fetch as usize;
                let items: Vec<UnifiedAuditEvent> = rows
                    .into_iter()
                    .map(|r| UnifiedAuditEvent {
                        id: format!("{SOURCE_VAULT}:{}", r.id),
                        source: SOURCE_VAULT.to_string(),
                        event_type: r.event.clone(),
                        category: CATEGORY_VAULT.to_string(),
                        subject: None,
                        action: r.event,
                        result: r.outcome,
                        reason_code: r.reason_code,
                        trace_id: None,
                        created_at: r.at,
                    })
                    .filter(|e| row_matches_filter(e, filter))
                    .collect();
                let total = items.len() as i64;
                SourceOutcome {
                    total,
                    truncated: window_truncated,
                    status: available_status(SOURCE_VAULT, total),
                    items,
                }
            }
            Err(e) => SourceOutcome {
                items: Vec::new(),
                total: 0,
                truncated: false,
                status: UnifiedSourceStatus {
                    source: SOURCE_VAULT.to_string(),
                    status: "error".to_string(),
                    total: None,
                    note: Some(format!("保险箱审计读取失败：{}", e.user_message())),
                },
            },
        },
        "noVault" => SourceOutcome {
            items: Vec::new(),
            total: 0,
            truncated: false,
            status: UnifiedSourceStatus {
                source: SOURCE_VAULT.to_string(),
                status: "locked".to_string(),
                total: None,
                note: Some("保险库尚未创建".to_string()),
            },
        },
        "recovery" => SourceOutcome {
            items: Vec::new(),
            total: 0,
            truncated: false,
            status: UnifiedSourceStatus {
                source: SOURCE_VAULT.to_string(),
                status: "locked".to_string(),
                total: None,
                note: Some("恢复模式会话，保险库审计暂不可读".to_string()),
            },
        },
        _ => SourceOutcome {
            items: Vec::new(),
            total: 0,
            truncated: false,
            status: UnifiedSourceStatus {
                source: SOURCE_VAULT.to_string(),
                status: "locked".to_string(),
                total: None,
                note: Some("保险库未解锁".to_string()),
            },
        },
    }
}

pub(crate) fn query_hub(
    reader: Option<&dyn HubAuditReader>,
    filter: &AuditFilterArgs,
    fetch: u32,
) -> SourceOutcome {
    let Some(reader) = reader else {
        return SourceOutcome {
            items: Vec::new(),
            total: 0,
            truncated: false,
            status: UnifiedSourceStatus {
                source: SOURCE_PERSONAL_HUB.to_string(),
                status: "notWired".to_string(),
                total: None,
                note: Some(
                    "Personal Hub 运行在独立进程，主进程尚未接入 ph_audit_log 只读入口".to_string(),
                ),
            },
        };
    };

    match reader.query(filter, fetch, 0) {
        Ok(page) => {
            // total 契约：reader 返回当前过滤条件下的真实总数（HubSourcePage.total），
            // 适配层不再用 items 长度覆盖它；items 仍过同一内存过滤保持列表口径一致。
            let items: Vec<_> = page
                .items
                .into_iter()
                .filter(|e| row_matches_filter(e, filter))
                .collect();
            let truncated = page.total > items.len() as i64;
            SourceOutcome {
                total: page.total,
                truncated,
                status: available_status(SOURCE_PERSONAL_HUB, page.total),
                items,
            }
        }
        Err(e) => SourceOutcome {
            items: Vec::new(),
            total: 0,
            truncated: false,
            status: UnifiedSourceStatus {
                source: SOURCE_PERSONAL_HUB.to_string(),
                status: "error".to_string(),
                total: None,
                note: Some(format!("Hub 审计读取失败：{}", e.user_message())),
            },
        },
    }
}

pub(crate) fn source_matches_filter(source: &str, filter: &AuditFilterArgs) -> bool {
    match filter.source.as_deref() {
        Some(only) => source == only,
        None => true,
    }
}

pub(crate) fn row_matches_filter(e: &UnifiedAuditEvent, filter: &AuditFilterArgs) -> bool {
    if !source_matches_filter(&e.source, filter) {
        return false;
    }
    if let Some(category) = &filter.category {
        if e.category != *category {
            return false;
        }
    }
    if let Some(event_type) = &filter.event_type {
        if e.event_type != *event_type {
            return false;
        }
    }
    if let Some(result) = &filter.result {
        if e.result != *result {
            return false;
        }
    }
    if !device_matches(&e.subject, &filter.device) {
        return false;
    }
    if !in_time_bounds(&e.created_at, &filter.from, &filter.to) {
        return false;
    }
    true
}

/// 主体过滤：精确匹配，或 subject 以前缀开头（覆盖最小化网段/标识前缀）。
/// 空设备条件不过滤；subject 缺失时不命中。
pub(crate) fn device_matches(subject: &Option<String>, device: &Option<String>) -> bool {
    let Some(device) = device.as_deref().filter(|d| !d.is_empty()) else {
        return true;
    };
    let Some(subject) = subject.as_deref() else {
        return false;
    };
    subject == device || subject.starts_with(device)
}

pub(crate) fn parse_ts(raw: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|dt| dt.with_timezone(&Utc))
}

/// 时间边界按 UTC 瞬时比较；解析失败回退字典序（与既有 SQL `datetime()` 归一一致，
/// 秒内边界多保留属可接受误差）。
pub(crate) fn in_time_bounds(created: &str, from: &Option<String>, to: &Option<String>) -> bool {
    let created = parse_ts(created);
    let from = from.as_deref().and_then(parse_ts);
    let to = to.as_deref().and_then(parse_ts);
    match (from, created) {
        (Some(f), Some(c)) if c < f => return false,
        _ => {}
    }
    match (to, created) {
        (Some(t), Some(c)) if c > t => return false,
        _ => {}
    }
    true
}

/// 合并排序：`created_at` DESC；同刻按来源、原始 id 稳定兜底，避免跨源乱序。
pub(crate) fn compare_events_desc(a: &UnifiedAuditEvent, b: &UnifiedAuditEvent) -> Ordering {
    let by_time = match (parse_ts(&a.created_at), parse_ts(&b.created_at)) {
        (Some(x), Some(y)) => y.cmp(&x),
        _ => b.created_at.cmp(&a.created_at),
    };
    by_time
        .then_with(|| a.source.cmp(&b.source))
        .then_with(|| b.id.cmp(&a.id))
}
