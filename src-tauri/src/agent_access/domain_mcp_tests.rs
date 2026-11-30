//! MCP 映射契约必须按接口声明核对，不把 CLI-only 操作当作 MCP 工具。
use super::*;

#[test]
fn tools_match_registered_operations() {
    let defs = definitions_for_registry();
    let operations: Vec<_> = registry::all_operations()
        .into_iter()
        .filter(|op| op.interfaces.contains(&registry::Interface::Mcp))
        .collect();
    assert_eq!(defs.len(), operations.len() + 1);
    for op in operations {
        assert!(tool_name(op.id).is_some(), "缺少工具映射：{}", op.id);
        assert!(defs.iter().any(|d| d.name == tool_name(op.id).unwrap()));
        assert!(schema_for(op.id).is_some(), "缺少参数 Schema：{}", op.id);
    }
    for op in registry::all_operations()
        .into_iter()
        .filter(|op| !op.interfaces.contains(&registry::Interface::Mcp))
    {
        assert!(
            !defs.iter().any(|d| d.description == op.id),
            "未开放MCP的操作不得被发布：{}",
            op.id
        );
        if let Some(name) = tool_name(op.id) {
            assert!(!is_owned(name));
            assert!(write_operation(name).is_none());
        }
    }
    assert!(is_owned(MANIFEST_TOOL));
}

fn def(name: &str) -> ToolDef {
    definitions_for_registry()
        .into_iter()
        .find(|d| d.name == name)
        .unwrap()
}

#[test]
fn write_schemas_require_revision_and_camel_case_request_id() {
    for op in [
        "novel.chapter.content.update",
        "comic.media.update",
        "comic.media.adopt",
        "comic.shot.update",
    ] {
        let d = def(tool_name(op).unwrap());
        let required = d.input_schema["required"].as_array().unwrap();
        let names: Vec<&str> = required.iter().filter_map(|v| v.as_str()).collect();
        assert!(names.contains(&"expected_revision"), "{op}");
        assert!(
            names.contains(&"requestId"),
            "{op} 必须使用 camelCase requestId"
        );
        assert!(!names.contains(&"request_id"), "{op} 不得混用 snake_case");
        assert!(!d.input_schema["properties"]["request_id"].is_object());
    }
}

#[test]
fn schemas_have_exact_required_fields_and_enums() {
    let update = def("taskdock_novel_update_chapter_content");
    let mut required: Vec<&str> = update.input_schema["required"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str())
        .collect();
    required.sort_unstable();
    assert_eq!(
        required,
        vec![
            "chapter_id",
            "content",
            "expected_revision",
            "project_id",
            "requestId"
        ]
    );
    assert_eq!(
        update.input_schema["properties"]["content"]["maxLength"],
        262144
    );

    let media = def("taskdock_comic_save_media_version");
    assert_eq!(
        media.input_schema["properties"]["version_label"]["maxLength"],
        240
    );
    assert_eq!(
        media.input_schema["properties"]["review_note"]["maxLength"],
        4000
    );
    assert_eq!(
        media.input_schema["properties"]["status"]["enum"],
        json!(["candidate", "rejected"])
    );

    let adopt = def("taskdock_comic_adopt_media_version");
    assert!(adopt.input_schema["properties"]["status"].is_null());
    assert!(adopt.input_schema["properties"]["version_label"].is_null());

    let shot = def("taskdock_comic_update_shot");
    assert_eq!(
        shot.input_schema["properties"]["description"]["maxLength"],
        4000
    );
    assert_eq!(
        shot.input_schema["properties"]["character_ids"]["type"],
        "array"
    );
    assert_eq!(
        shot.input_schema["properties"]["character_ids"]["maxItems"],
        50
    );
    assert_eq!(
        shot.input_schema["properties"]["status"]["enum"],
        json!(["todo", "doing", "blocked", "done"])
    );
    assert!(shot.input_schema["properties"]["assetRefs"].is_null());

    // 未知字段一律拒绝（additionalProperties=false）
    assert_eq!(update.input_schema["additionalProperties"], false);
    // 参数类型
    assert_eq!(
        media.input_schema["properties"]["expected_revision"]["type"],
        "integer"
    );
}

#[test]
fn list_schemas_advertise_default_limit_window() {
    for name in [
        "taskdock_novel_list_chapters",
        "taskdock_comic_list_episodes",
        "taskdock_comic_list_media_versions",
    ] {
        let d = def(name);
        assert_eq!(d.input_schema["properties"]["limit"]["maximum"], 200);
        assert_eq!(d.input_schema["properties"]["limit"]["minimum"], 1);
        assert_eq!(d.input_schema["properties"]["offset"]["minimum"], 0);
    }
}
