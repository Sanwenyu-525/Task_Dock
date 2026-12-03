use super::*;

#[test]
fn markdown_task_update_carries_task_id() {
    let raw = "---\nkind: task.update\ntaskdock_id: task-1\nbase_revision: 3\ntitle: 新标题\n---\n更新后的描述\n";
    let doc = parse_external_document(raw, Path::new("inbox/a.md")).unwrap();
    assert_eq!(doc.envelope.kind, "task.update");
    assert_eq!(payload(&doc, "task_id").as_deref(), Some("task-1"));
    assert_eq!(payload(&doc, "title").as_deref(), Some("新标题"));
    assert_eq!(
        payload(&doc, "description").as_deref(),
        Some("更新后的描述")
    );
    assert_eq!(doc.envelope.base_revision, Some(3));
}

#[test]
fn markdown_task_update_requires_base_revision() {
    let raw = "---\nkind: task.update\ntaskdock_id: task-1\ntitle: 新标题\n---\n正文\n";
    let err = parse_external_document(raw, Path::new("inbox/a.md")).unwrap_err();
    assert!(err.user_message().contains("base_revision"));
}

#[test]
fn conflicting_id_fields_are_rejected() {
    let raw = "---\nkind: task.update\ntaskdock_id: a\ntask_id: b\nbase_revision: 1\n---\nx\n";
    let err = parse_external_document(raw, Path::new("inbox/a.md")).unwrap_err();
    assert!(err.user_message().contains("不一致"));
}

#[test]
fn conflict_capability_follows_resource_family() {
    assert_eq!(
        capability_for_conflict("knowledge.create").unwrap(),
        Capability::KnowledgeWrite
    );
    assert_eq!(
        capability_for_conflict("decision.create").unwrap(),
        Capability::DecisionsWrite
    );
    assert_eq!(
        capability_for_conflict("handoff.create").unwrap(),
        Capability::HandoffsWrite
    );
    assert!(capability_for_conflict("unknown.create").is_err());
}
