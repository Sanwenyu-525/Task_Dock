use serde_json::Value;

pub(super) fn has_revision_tokens(tool: &str, required: &[Value]) -> bool {
    let has = |field: &str| required.iter().any(|value| value.as_str() == Some(field));
    has("expected_revision")
        || has("expected_updated_at")
        || (tool == "taskdock_novel_convert_continuity_review"
            && has("expected_finding_revision")
            && has("expected_round_revision"))
}
