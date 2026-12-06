use super::*;

#[test]
fn trace_filter_is_exact_and_old_operation_filter_remains_compatible() {
    let filter: DiagnosticQuery =
        serde_json::from_value(serde_json::json!({ "traceId": " 0123456789abcdef " })).unwrap();
    let mut event = DiagnosticEvent::new(DiagLevel::Debug, "files", "copy", "started");
    event.trace_id = Some("0123456789abcdef".into());
    assert!(filter.matches(&event, &[], None, None));
    for different in [None, Some("0123456789abcde"), Some("0123456789ABCDEF")] {
        event.trace_id = different.map(str::to_string);
        assert!(!filter.matches(&event, &[], None, None));
    }
    event.operation_id = Some("legacy-op".into());
    let legacy: DiagnosticQuery =
        serde_json::from_value(serde_json::json!({ "operationId": "legacy-op" })).unwrap();
    assert!(legacy.matches(&event, &[], None, None));
    assert!(legacy.trace_id.is_none());
}

#[test]
fn trace_query_summary_and_preview_include_both_sources_and_low_levels() {
    let dir = std::env::temp_dir().join(format!("taskdock-trace-query-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut events = Vec::new();
    for (source, level, operation, trace) in [
        ("frontend", "DEBUG", "front-op", Some("0123456789abcdef")),
        ("rust", "INFO", "rust-op", Some("0123456789abcdef")),
        ("rust", "ERROR", "other-op", Some("0123456789abcdee")),
        ("frontend", "WARN", "front-op", None),
    ] {
        let event: DiagnosticEvent = serde_json::from_value(serde_json::json!({
            "timestamp": "2026-12-05T12:00:00.000+08:00",
            "module": "files", "action": "copy", "event": "started",
            "source": source, "level": level, "operation_id": operation,
            "trace_id": trace,
        }))
        .unwrap();
        events.push(serde_json::to_string(&event).unwrap());
    }
    std::fs::write(dir.join(ACTIVE_FILE), events.join("\n") + "\n").unwrap();
    let filter = DiagnosticQuery {
        trace_id: Some("0123456789abcdef".into()),
        ..Default::default()
    };
    let counters = Counters::default();
    let page = query(&dir, &filter, &counters);
    assert_eq!(page.matched, 2);
    assert!(page
        .items
        .iter()
        .any(|event| event.level == DiagLevel::Debug));
    assert!(page
        .items
        .iter()
        .any(|event| event.level == DiagLevel::Info));
    assert_eq!(summary(&dir, &filter, &counters).total, 2);
    assert_eq!(export_preview(&dir, &filter, false).records, 2);
    let legacy = query(
        &dir,
        &DiagnosticQuery {
            operation_id: Some("front-op".into()),
            ..Default::default()
        },
        &counters,
    );
    assert_eq!(legacy.matched, 2);
    std::fs::remove_dir_all(dir).unwrap();
}
