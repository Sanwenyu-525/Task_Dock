use super::*;
pub(super) fn schema_for(op_id: &str) -> Option<Value> {
    let (props, required): (Value, &[&str]) = match op_id {
        "novel.chapter.list" => (list_props(json!({})), &["project_id"]),
        "novel.chapter.get" => (
            json!({
                "project_id": project_prop(),
                "chapter_id": str_prop("章节 ID", 128),
            }),
            &["project_id", "chapter_id"],
        ),
        "novel.chapter.content.read" => (
            json!({
                "project_id": project_prop(),
                "chapter_id": str_prop("章节 ID", 128),
            }),
            &["project_id", "chapter_id"],
        ),
        "novel.chapter.content.update" => (
            json!({
                "project_id": project_prop(),
                "chapter_id": str_prop("章节 ID", 128),
                "content": str_prop("章节正文；≤ 256KiB", 262144),
                "expected_revision": int_prop("必填：读取结果中的 revision；不匹配返回冲突", 0, None),
                "requestId": request_id_prop(),
            }),
            &[
                "project_id",
                "chapter_id",
                "content",
                "expected_revision",
                "requestId",
            ],
        ),
        "novel.character.list" => (
            list_props(json!({"query": str_prop("按名称/别名模糊搜索", 200),
                "faction_entry_id": str_prop("按所属势力 ID 筛选", 128)})),
            &["project_id"],
        ),
        "novel.worldview.list" => (
            list_props(json!({
                "kind": enum_prop("设定类型", crate::commands::novel_workspace::WORLDVIEW_KINDS),
                "query": str_prop("按名称/描述模糊搜索", 200),
            })),
            &["project_id"],
        ),
        "novel.ref.list" => (
            list_props(json!({
                "entity_type": enum_prop("引用实体类型", crate::commands::novel_workspace::ENTITY_TYPES),
                "entity_id": str_prop("实体 ID", 128),
            })),
            &["project_id"],
        ),
        "novel.review_workflow.get" => (
            json!({
                "project_id": project_prop(),
                "issue_id": str_prop("审校问题 ID", 128),
            }),
            &["project_id", "issue_id"],
        ),
        "novel.continuity_observation.list" => (
            json!({
                "project_id": project_prop(),
                "finding_id": str_prop("连续性发现 ID", 128),
                "limit": int_prop("每页条目，默认 20，最大 100", 1, Some(100)),
                "offset": int_prop("分页起点，默认 0", 0, Some(i64::from(u32::MAX))),
            }),
            &["project_id", "finding_id"],
        ),
        "novel.continuity_observation.get" => (
            json!({
                "project_id": project_prop(),
                "observation_id": str_prop("连续性观察 ID", 128),
            }),
            &["project_id", "observation_id"],
        ),
        _ => return review_bridge::schema_for(op_id),
    };
    Some(super::super::schema(props, required))
}
