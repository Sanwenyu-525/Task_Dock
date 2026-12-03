use super::*;
use crate::mobile_sync::audit_events::{
    insert_event, AuditEvent, CATEGORY_PAIRING, EVENT_PAIRING_SUCCEEDED, RESULT_FAILED, RESULT_OK,
};

/// 内存桩保险库源。
struct FakeVault {
    runtime: String,
    rows: Vec<VaultAuditRow>,
}

impl VaultAuditReader for FakeVault {
    fn runtime(&self) -> &str {
        &self.runtime
    }
    fn load_audit(&self, _limit: usize) -> AppResult<Vec<VaultAuditRow>> {
        Ok(self.rows.clone())
    }
}

/// 内存桩 Hub 源。
struct FakeHub {
    items: Vec<UnifiedAuditEvent>,
}

impl HubAuditReader for FakeHub {
    fn query(
        &self,
        _filter: &AuditFilterArgs,
        _fetch_limit: u32,
        _offset: u32,
    ) -> AppResult<HubSourcePage> {
        Ok(HubSourcePage {
            total: self.items.len() as i64,
            items: self.items.clone(),
        })
    }
}

/// 剪贴板审计是独立分类，不能落入 `other`；未知分类仍按 `other` 兜底。
#[test]
fn clipboard_audit_category_is_passed_through() {
    assert_eq!(
        map_security_category("CLIPBOARD_EXPORT_SUCCEEDED", "clipboard"),
        "clipboard"
    );
    assert_eq!(map_security_category("UNKNOWN", "whatever"), CATEGORY_OTHER);
}

fn mcp_row(
    db: &Db,
    agent_id: &str,
    action: &str,
    entity_type: &str,
    request_id: &str,
    success: i64,
    authz: i64,
    created_at: &str,
) {
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO mcp_audit_log
                   (id, agent_row_id, agent_id, action, entity_type, entity_id, request_id,
                    success, authz, detail, result_json, created_at)
                 VALUES (?1, NULL, ?2, ?3, ?4, '', ?5, ?6, ?7, '', '', ?8)",
            rusqlite::params![
                uuid::Uuid::new_v4().to_string(),
                agent_id,
                action,
                entity_type,
                request_id,
                success,
                authz,
                created_at,
            ],
        )
        .map_err(crate::error::AppError::from)
    })
    .unwrap();
}

fn security_row(
    db: &Db,
    subject: Option<&str>,
    result: &str,
    created_at: &str,
    correlation: Option<&str>,
) {
    let event = AuditEvent {
        subject: subject.map(str::to_string),
        correlation_id: correlation.map(str::to_string),
        ..AuditEvent::new(
            CATEGORY_PAIRING,
            EVENT_PAIRING_SUCCEEDED,
            "complete_pairing",
            result,
        )
    };
    db.with_conn(|conn| insert_event(conn, &event)).unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "UPDATE security_audit_log SET created_at = ?1 WHERE id = ?2",
            rusqlite::params![created_at, event.id],
        )
        .map_err(crate::error::AppError::from)
    })
    .unwrap();
}

fn vault_event(id: i64, at: &str, event: &str, outcome: &str) -> VaultAuditRow {
    VaultAuditRow {
        id,
        at: at.to_string(),
        event: event.to_string(),
        outcome: outcome.to_string(),
        reason_code: None,
    }
}

fn hub_event(id: &str, at: &str, subject: &str) -> UnifiedAuditEvent {
    UnifiedAuditEvent {
        id: format!("{SOURCE_PERSONAL_HUB}:{id}"),
        source: SOURCE_PERSONAL_HUB.to_string(),
        event_type: "PAIRING_APPROVED".to_string(),
        category: CATEGORY_PERSONAL_HUB.to_string(),
        subject: Some(subject.to_string()),
        action: "pairing_approved".to_string(),
        result: RESULT_OK.to_string(),
        reason_code: None,
        trace_id: None,
        created_at: at.to_string(),
    }
}

#[test]
fn source_identifiers_are_kept_separate() {
    let db = Db::open_in_memory().unwrap();
    security_row(
        &db,
        Some("device-a"),
        RESULT_OK,
        "2026-11-19T10:00:00.000Z",
        None,
    );
    mcp_row(
        &db,
        "agent-1",
        "taskdock_list_tasks",
        "task",
        "req-1",
        1,
        1,
        "2026-11-19T10:01:00.000Z",
    );

    let vault = FakeVault {
        runtime: "unlocked".into(),
        rows: vec![vault_event(1, "2026-11-19T10:02:00.000Z", "unlock", "ok")],
    };
    let hub = FakeHub {
        items: vec![hub_event("7", "2026-11-19T10:03:00.000Z", "device-h")],
    };
    let page = unified_query(
        &db,
        &AuditFilterArgs::default(),
        &AuditSources {
            vault: Some(&vault),
            hub: Some(&hub),
        },
    )
    .unwrap();

    let by_source: Vec<&str> = page.items.iter().map(|e| e.source.as_str()).collect();
    assert_eq!(
        by_source,
        [
            SOURCE_PERSONAL_HUB,
            SOURCE_VAULT,
            SOURCE_MCP_AUDIT_LOG,
            SOURCE_SECURITY_AUDIT_LOG
        ]
    );
    for e in &page.items {
        assert!(e.id.starts_with(&format!("{}:", e.source)));
    }
    let statuses: Vec<&str> = page.sources.iter().map(|s| s.source.as_str()).collect();
    assert_eq!(
        statuses,
        [
            SOURCE_SECURITY_AUDIT_LOG,
            SOURCE_MCP_AUDIT_LOG,
            SOURCE_VAULT,
            SOURCE_PERSONAL_HUB
        ]
    );
}

#[test]
fn merged_pagination_has_no_overlap_and_is_desc() {
    let db = Db::open_in_memory().unwrap();
    // 时间从旧到新穿插写入四个源。
    security_row(
        &db,
        Some("dev-1"),
        RESULT_OK,
        "2026-11-19T09:00:00.000Z",
        None,
    );
    mcp_row(
        &db,
        "agent-1",
        "action-a",
        "task",
        "",
        1,
        1,
        "2026-11-19T09:05:00.000Z",
    );
    security_row(
        &db,
        Some("dev-2"),
        RESULT_FAILED,
        "2026-11-19T09:10:00.000Z",
        None,
    );
    mcp_row(
        &db,
        "agent-2",
        "action-b",
        "project",
        "",
        0,
        1,
        "2026-11-19T09:15:00.000Z",
    );
    let vault = FakeVault {
        runtime: "unlocked".into(),
        rows: vec![
            vault_event(1, "2026-11-19T09:20:00.000Z", "unlock", "ok"),
            vault_event(2, "2026-11-19T09:25:00.000Z", "lock", "ok"),
        ],
    };
    let hub = FakeHub {
        items: vec![
            hub_event("1", "2026-11-19T09:30:00.000Z", "dev-h1"),
            hub_event("2", "2026-11-19T09:35:00.000Z", "dev-h2"),
        ],
    };
    let sources = AuditSources {
        vault: Some(&vault),
        hub: Some(&hub),
    };

    let first = unified_query(
        &db,
        &AuditFilterArgs {
            limit: Some(3),
            offset: Some(0),
            ..Default::default()
        },
        &sources,
    )
    .unwrap();
    let second = unified_query(
        &db,
        &AuditFilterArgs {
            limit: Some(3),
            offset: Some(3),
            ..Default::default()
        },
        &sources,
    )
    .unwrap();

    assert_eq!(first.total, 8);
    assert_eq!(first.items.len(), 3);
    assert_eq!(second.items.len(), 3);
    let first_ids: Vec<&str> = first.items.iter().map(|e| e.id.as_str()).collect();
    let second_ids: Vec<&str> = second.items.iter().map(|e| e.id.as_str()).collect();
    assert!(
        first_ids.iter().all(|id| !second_ids.contains(id)),
        "分页不得重叠"
    );

    // 合并后整体 DESC：第一页首条晚于第二页末条。
    assert!(first.items[0].created_at >= first.items[2].created_at);
    assert!(second.items[0].created_at >= second.items[2].created_at);
    assert!(first.items[0].created_at >= second.items[0].created_at);
}

#[test]
fn single_source_filter_narrows_items_and_statuses_stay_full() {
    let db = Db::open_in_memory().unwrap();
    security_row(
        &db,
        Some("dev-1"),
        RESULT_OK,
        "2026-11-19T09:00:00.000Z",
        None,
    );
    mcp_row(
        &db,
        "agent-1",
        "action-a",
        "task",
        "",
        1,
        1,
        "2026-11-19T09:05:00.000Z",
    );
    let vault = FakeVault {
        runtime: "unlocked".into(),
        rows: vec![vault_event(1, "2026-11-19T09:10:00.000Z", "unlock", "ok")],
    };
    let page = unified_query(
        &db,
        &AuditFilterArgs {
            source: Some(SOURCE_MCP_AUDIT_LOG.into()),
            ..Default::default()
        },
        &AuditSources {
            vault: Some(&vault),
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].source, SOURCE_MCP_AUDIT_LOG);
    // 覆盖状态仍列出全部来源，未命中源不报错。
    assert_eq!(page.sources.len(), 4);
    // total 只计入选来源（security 的行不计入）。
    assert_eq!(page.total, 1);
    let security_status = page
        .sources
        .iter()
        .find(|s| s.source == SOURCE_SECURITY_AUDIT_LOG)
        .unwrap();
    assert_eq!(security_status.status, "available");
    assert_eq!(security_status.total, Some(1));
}

#[test]
fn time_filter_and_result_filter_apply_across_sources() {
    let db = Db::open_in_memory().unwrap();
    security_row(
        &db,
        Some("dev-1"),
        RESULT_OK,
        "2026-11-19T08:00:00.000Z",
        None,
    );
    security_row(
        &db,
        Some("dev-2"),
        RESULT_FAILED,
        "2026-11-19T12:00:00.000Z",
        None,
    );
    mcp_row(
        &db,
        "agent-1",
        "action-a",
        "task",
        "",
        0,
        1,
        "2026-11-19T10:00:00.000Z",
    );

    let by_result = unified_query(
        &db,
        &AuditFilterArgs {
            result: Some(RESULT_FAILED.into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(by_result.total, 2, "security failed + mcp failed");
    assert!(by_result.items.iter().all(|e| e.result == RESULT_FAILED));

    let by_time = unified_query(
        &db,
        &AuditFilterArgs {
            from: Some("2026-11-19T09:00:00.000Z".into()),
            to: Some("2026-11-19T11:00:00.000Z".into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(by_time.total, 1);
    assert_eq!(by_time.items[0].source, SOURCE_MCP_AUDIT_LOG);
}

#[test]
fn device_filter_matches_exact_or_prefix_subject() {
    let db = Db::open_in_memory().unwrap();
    security_row(
        &db,
        Some("device-alpha"),
        RESULT_OK,
        "2026-11-19T09:00:00.000Z",
        None,
    );
    mcp_row(
        &db,
        "agent-beta",
        "action-a",
        "task",
        "",
        1,
        1,
        "2026-11-19T09:05:00.000Z",
    );

    let exact = unified_query(
        &db,
        &AuditFilterArgs {
            device: Some("device-alpha".into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(exact.items.len(), 1);
    assert_eq!(exact.items[0].subject.as_deref(), Some("device-alpha"));

    let prefix = unified_query(
        &db,
        &AuditFilterArgs {
            device: Some("agent-be".into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(prefix.items.len(), 1);
    assert_eq!(prefix.items[0].source, SOURCE_MCP_AUDIT_LOG);
}

#[test]
fn mcp_authz_zero_is_denied_and_others_map_failed_or_ok() {
    let db = Db::open_in_memory().unwrap();
    // authz=0 → denied（即使 success=1 也先按拒绝归类）
    mcp_row(
        &db,
        "agent-a",
        "denied-action",
        "task",
        "",
        1,
        0,
        "2026-11-19T09:00:00.000Z",
    );
    // authz=1 且 success=1 → ok
    mcp_row(
        &db,
        "agent-b",
        "ok-action",
        "task",
        "",
        1,
        1,
        "2026-11-19T09:05:00.000Z",
    );
    // authz=1 且 success=0 → failed
    mcp_row(
        &db,
        "agent-c",
        "failed-action",
        "task",
        "",
        0,
        1,
        "2026-11-19T09:10:00.000Z",
    );

    let page = unified_query(
        &db,
        &AuditFilterArgs::default(),
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    let by_result: Vec<&str> = page.items.iter().map(|e| e.result.as_str()).collect();
    assert_eq!(by_result, ["failed", "ok", "denied"]);
    let denied = page
        .items
        .iter()
        .find(|e| e.result == RESULT_DENIED)
        .unwrap();
    assert_eq!(denied.reason_code.as_deref(), Some("authorization_denied"));
}

#[test]
fn invalid_correlation_and_request_ids_are_not_exposed_as_trace_id() {
    let db = Db::open_in_memory().unwrap();
    // 合法 16-hex
    security_row(
        &db,
        Some("dev-1"),
        RESULT_OK,
        "2026-11-19T09:00:00.000Z",
        Some("0123456789abcdef"),
    );
    // UUID / 短串 / 大写 hex / 空串均丢弃
    security_row(
        &db,
        Some("dev-2"),
        RESULT_OK,
        "2026-11-19T09:01:00.000Z",
        Some("5b6c6710-f466-4f95-a0dd-c410ad92a432"),
    );
    mcp_row(
        &db,
        "agent-1",
        "action-a",
        "task",
        "req-1",
        1,
        1,
        "2026-11-19T09:02:00.000Z",
    );
    mcp_row(
        &db,
        "agent-2",
        "action-b",
        "task",
        "0123456789ABCDEF",
        1,
        1,
        "2026-11-19T09:03:00.000Z",
    );
    mcp_row(
        &db,
        "agent-3",
        "action-c",
        "task",
        "",
        1,
        1,
        "2026-11-19T09:04:00.000Z",
    );

    let page = unified_query(
        &db,
        &AuditFilterArgs::default(),
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    let traced: Vec<&str> = page
        .items
        .iter()
        .filter_map(|e| e.trace_id.as_deref())
        .collect();
    assert_eq!(traced, ["0123456789abcdef"]);
}

#[test]
fn vault_locked_reports_locked_without_error_or_items() {
    let db = Db::open_in_memory().unwrap();
    security_row(
        &db,
        Some("dev-1"),
        RESULT_OK,
        "2026-11-19T09:00:00.000Z",
        None,
    );
    let vault = FakeVault {
        runtime: "locked".into(),
        rows: Vec::new(),
    };
    let page = unified_query(
        &db,
        &AuditFilterArgs::default(),
        &AuditSources {
            vault: Some(&vault),
            hub: None,
        },
    )
    .unwrap();
    let vault_status = page
        .sources
        .iter()
        .find(|s| s.source == SOURCE_VAULT)
        .unwrap();
    assert_eq!(vault_status.status, "locked");
    assert_eq!(vault_status.total, None);
    assert_eq!(vault_status.note.as_deref(), Some("保险库未解锁"));
    assert!(page.items.iter().all(|e| e.source != SOURCE_VAULT));
    assert_eq!(page.total, 1, "locked 源不计入合并 total");
}

#[test]
fn personal_hub_without_reader_is_not_wired_not_empty() {
    let db = Db::open_in_memory().unwrap();
    let page = unified_query(
        &db,
        &AuditFilterArgs::default(),
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    let hub_status = page
        .sources
        .iter()
        .find(|s| s.source == SOURCE_PERSONAL_HUB)
        .unwrap();
    assert_eq!(hub_status.status, "notWired");
    assert!(hub_status.note.as_ref().is_some());
}

#[test]
fn device_revoked_event_maps_to_device_revoke_category() {
    let db = Db::open_in_memory().unwrap();
    // 直接落一行 DEVICE_REVOKED（绕过常量语义，仅做分类映射验证）。
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO security_audit_log
                   (id, category, event_type, subject, action, result, reason_code, correlation_id, created_at)
                 VALUES (?1, 'auth', 'DEVICE_REVOKED', ?2, 'revoke_device', 'ok', NULL, NULL, ?3)",
                rusqlite::params![
                    uuid::Uuid::new_v4().to_string(),
                    "device-rev-1",
                    "2026-11-19T09:00:00.000Z"
                ],
            )
            .map_err(crate::error::AppError::from)
        })
        .unwrap();
    let page = unified_query(
        &db,
        &AuditFilterArgs {
            category: Some(CATEGORY_DEVICE_REVOKE.into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].category, CATEGORY_DEVICE_REVOKE);
}

// ── §26.2 修复回归：过滤契约一致 / total 口径 / hasMore / truncated ──────

fn raw_security_row(db: &Db, category: &str, event_type: &str, created_at: &str) {
    db.with_conn(|conn| {
            conn.execute(
                "INSERT INTO security_audit_log
                   (id, category, event_type, subject, action, result, reason_code, correlation_id, created_at)
                 VALUES (?1, ?2, ?3, NULL, 'action', 'ok', NULL, NULL, ?4)",
                rusqlite::params![uuid::Uuid::new_v4().to_string(), category, event_type, created_at],
            )
            .map_err(crate::error::AppError::from)
        })
        .unwrap();
}

/// device 过滤下沉 SQL 后：COUNT 与列表同条件，前缀匹配语义不变。
#[test]
fn security_device_filter_total_matches_items() {
    let db = Db::open_in_memory().unwrap();
    security_row(
        &db,
        Some("device-alpha-1"),
        RESULT_OK,
        "2026-11-19T09:00:00.000Z",
        None,
    );
    security_row(
        &db,
        Some("device-alpha-2"),
        RESULT_OK,
        "2026-11-19T09:01:00.000Z",
        None,
    );
    security_row(
        &db,
        Some("other-dev"),
        RESULT_OK,
        "2026-11-19T09:02:00.000Z",
        None,
    );
    security_row(&db, None, RESULT_OK, "2026-11-19T09:03:00.000Z", None);

    let page = unified_query(
        &db,
        &AuditFilterArgs {
            device: Some("device-alpha".into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(page.total, 2, "COUNT 必须与列表同条件");
    assert_eq!(page.items.len(), 2);
    assert!(page.items.iter().all(|e| e
        .subject
        .as_deref()
        .is_some_and(|s| s.starts_with("device-alpha"))));
}

/// MCP 的 result/eventType 过滤参与 COUNT（此前 COUNT 只有时间边界）。
#[test]
fn mcp_result_and_event_type_filters_narrow_count_and_items() {
    let db = Db::open_in_memory().unwrap();
    mcp_row(
        &db,
        "a1",
        "list_tasks",
        "task",
        "",
        1,
        1,
        "2026-11-19T09:00:00.000Z",
    );
    mcp_row(
        &db,
        "a2",
        "run_tool",
        "",
        "",
        0,
        1,
        "2026-11-19T09:01:00.000Z",
    );
    mcp_row(
        &db,
        "a3",
        "denied_tool",
        "task",
        "",
        1,
        0,
        "2026-11-19T09:02:00.000Z",
    );

    let ok = unified_query(
        &db,
        &AuditFilterArgs {
            result: Some(RESULT_OK.into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(ok.total, 1, "result=ok 只计 1 条");
    assert_eq!(ok.items.len(), 1);

    let by_type = unified_query(
        &db,
        &AuditFilterArgs {
            event_type: Some("task".into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(
        by_type.total, 2,
        "eventType=task 映射 entity_type 后命中 2 条"
    );
    assert_eq!(by_type.items.len(), 2);
}

/// MCP category 恒为 mcp：显式传其它类别时该源 COUNT 与列表同为空（短路一致）。
#[test]
fn mcp_category_mismatch_short_circuits_to_empty() {
    let db = Db::open_in_memory().unwrap();
    mcp_row(
        &db,
        "a1",
        "list_tasks",
        "task",
        "",
        1,
        1,
        "2026-11-19T09:00:00.000Z",
    );

    let mismatch = unified_query(
        &db,
        &AuditFilterArgs {
            category: Some("auth".into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(mismatch.total, 0);
    assert!(mismatch.items.is_empty());

    let matched = unified_query(
        &db,
        &AuditFilterArgs {
            category: Some("mcp".into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(matched.total, 1);
    assert_eq!(matched.items.len(), 1);
}

/// 未知存储分类映射为 `other` 时，SQL CASE 与内存映射一致（COUNT 同步）。
#[test]
fn security_mapped_other_category_count_matches_items() {
    let db = Db::open_in_memory().unwrap();
    raw_security_row(&db, "weird", "SOMETHING", "2026-11-19T09:00:00.000Z");
    security_row(
        &db,
        Some("dev-1"),
        RESULT_OK,
        "2026-11-19T09:01:00.000Z",
        None,
    );

    let page = unified_query(
        &db,
        &AuditFilterArgs {
            category: Some(CATEGORY_OTHER.into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].category, CATEGORY_OTHER);
}

/// 组合过滤（result + from）：total = 各源同过滤计数之和。
#[test]
fn combined_filters_keep_total_consistent_with_items() {
    let db = Db::open_in_memory().unwrap();
    security_row(
        &db,
        Some("dev-1"),
        RESULT_OK,
        "2026-11-19T09:00:00.000Z",
        None,
    );
    security_row(
        &db,
        Some("dev-2"),
        RESULT_FAILED,
        "2026-11-19T10:00:00.000Z",
        None,
    );
    mcp_row(
        &db,
        "a1",
        "list_tasks",
        "task",
        "",
        1,
        1,
        "2026-11-19T09:30:00.000Z",
    );

    let page = unified_query(
        &db,
        &AuditFilterArgs {
            result: Some(RESULT_OK.into()),
            from: Some("2026-11-19T09:15:00.000Z".into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(page.total, 1);
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].source, SOURCE_MCP_AUDIT_LOG);
}

/// 单源超过单次 fetch 上限：页 1 hasMore/truncated 如实；翻到末页后 hasMore=false，
/// 绝不出现「可点下一页却返回空」。
#[test]
fn fetch_cap_pagination_reports_has_more_and_truncated_honestly() {
    let db = Db::open_in_memory().unwrap();
    for idx in 0..250 {
        let at = format!("2026-11-19T{:02}:{:02}:00.000Z", 8 + idx / 60, idx % 60);
        security_row(&db, Some("dev"), RESULT_OK, &at, None);
    }
    let sources = AuditSources {
        vault: None,
        hub: None,
    };

    let first = unified_query(
        &db,
        &AuditFilterArgs {
            limit: Some(100),
            offset: Some(0),
            ..Default::default()
        },
        &sources,
    )
    .unwrap();
    assert_eq!(first.items.len(), 100);
    assert_eq!(first.total, 250);
    assert!(first.has_more, "可见 101 > offset+limit=100 → 有下一页");
    assert!(first.truncated, "250 > fetch 101 → 可能不完整");

    let second = unified_query(
        &db,
        &AuditFilterArgs {
            limit: Some(100),
            offset: Some(100),
            ..Default::default()
        },
        &sources,
    )
    .unwrap();
    assert_eq!(second.items.len(), 100);
    assert!(second.has_more, "可见 201 > 200 → 有下一页");

    let third = unified_query(
        &db,
        &AuditFilterArgs {
            limit: Some(100),
            offset: Some(200),
            ..Default::default()
        },
        &sources,
    )
    .unwrap();
    // fetch 钳制 201：深分页只交付可见窗口内的剩余 1 条，hasMore=false 收口，
    // truncated=true 提示已达单次查询上限（不会出现可点下一页返回空）。
    assert_eq!(third.items.len(), 1);
    assert!(!third.has_more, "fetch 钳制后不再声称有下一页");
    assert!(third.truncated);
    // 三页无重叠，覆盖可见的 201 条。
    let mut seen = std::collections::HashSet::new();
    for page in [&first, &second, &third] {
        for item in &page.items {
            assert!(seen.insert(item.id.clone()), "分页不得重叠");
        }
    }
    assert_eq!(seen.len(), 201);
}

/// vault 的 total 是可读窗口内同一过滤后的计数（result 过滤后不再报 raw 数）。
#[test]
fn vault_total_is_filtered_count_not_raw_window() {
    let db = Db::open_in_memory().unwrap();
    let vault = FakeVault {
        runtime: "unlocked".into(),
        rows: vec![
            vault_event(1, "2026-11-19T09:00:00.000Z", "unlock", "ok"),
            vault_event(2, "2026-11-19T09:01:00.000Z", "unlock", "ok"),
            vault_event(3, "2026-11-19T09:02:00.000Z", "lock", "denied"),
        ],
    };
    let page = unified_query(
        &db,
        &AuditFilterArgs {
            source: Some(SOURCE_VAULT.into()),
            result: Some(RESULT_OK.into()),
            ..Default::default()
        },
        &AuditSources {
            vault: Some(&vault),
            hub: None,
        },
    )
    .unwrap();
    assert_eq!(page.total, 2, "过滤后 total，而不是窗口内 raw 条数");
    assert_eq!(page.items.len(), 2);
    let status = page
        .sources
        .iter()
        .find(|s| s.source == SOURCE_VAULT)
        .unwrap();
    assert_eq!(status.total, Some(2));
}

/// Hub total 契约：采用 reader 上报的真实过滤 total，不用 items 长度覆盖；
/// reader 报告更多条目时如实标记 truncated。
#[test]
fn hub_total_uses_reader_reported_total() {
    struct FixedTotalHub {
        items: Vec<UnifiedAuditEvent>,
        total: i64,
    }
    impl HubAuditReader for FixedTotalHub {
        fn query(
            &self,
            _filter: &AuditFilterArgs,
            _fetch_limit: u32,
            _offset: u32,
        ) -> AppResult<HubSourcePage> {
            Ok(HubSourcePage {
                total: self.total,
                items: self.items.clone(),
            })
        }
    }
    let db = Db::open_in_memory().unwrap();
    let hub = FixedTotalHub {
        items: vec![
            hub_event("1", "2026-11-19T09:00:00.000Z", "dev-h1"),
            hub_event("2", "2026-11-19T09:01:00.000Z", "dev-h2"),
        ],
        total: 7,
    };
    let page = unified_query(
        &db,
        &AuditFilterArgs {
            source: Some(SOURCE_PERSONAL_HUB.into()),
            ..Default::default()
        },
        &AuditSources {
            vault: None,
            hub: Some(&hub),
        },
    )
    .unwrap();
    assert_eq!(page.total, 7);
    assert_eq!(page.items.len(), 2);
    assert!(page.truncated, "7 > 2 → reader 还有未取回条目");
}
