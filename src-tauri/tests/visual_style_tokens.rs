//! Renderer Token 集成测试：不经过 Tauri/DB，验证样式引用如何进入 SVG。
//!
//! 放在 integration test 是因为仓库的 lib test 可能被并行任务未提交的夹具阻断；
//! 这里只依赖公开的 `VisualDocument` 与 `render_svg`。

use serde_json::json;
use task_dock_lib::collab::model::VisualDocument;
use task_dock_lib::collab::visual::{normalize_content, render_svg};

fn document(style: Option<serde_json::Value>) -> VisualDocument {
    let mut content = json!({
        "nodes": [{"id": "n1", "label": "入库"}],
        "edges": [],
    });
    if let Some(style) = style {
        content["stylePreset"] = style;
    }
    VisualDocument {
        id: "vd_test".into(),
        project_id: "pp_test".into(),
        workspace_project_id: "wp_test".into(),
        plan_id: None,
        title: "测试".into(),
        description: String::new(),
        kind: "flowchart".into(),
        authoring_mode: "manual".into(),
        schema_version: 1,
        source_format: "json".into(),
        source_content: content.to_string(),
        renderer: "graph".into(),
        preview_asset: None,
        status: "draft".into(),
        version: 1,
        revision: 1,
        created_by: "user".into(),
        updated_by: "user".into(),
        created_at: "2026-01-01T00:00:00Z".into(),
        updated_at: "2026-01-01T00:00:00Z".into(),
    }
}

#[test]
fn blueprint_style_tokens_reach_svg() {
    let mut doc = document(Some(json!({
        "id": "taskdock-blueprint",
        "version": "1.0.0",
    })));
    let normalized = normalize_content("flowchart", "json", &doc.source_content).expect("归一化");
    assert!(normalized.contains("\"stylePreset\""), "{normalized}");
    doc.source_content = normalized;
    let svg = render_svg(&doc).expect("渲染 SVG");
    assert!(svg.contains(".vwb-bg{fill:#0f2742}"), "{svg}");
    assert!(
        svg.contains(".vwb-node{fill:#12395c;stroke:#3c7fb1"),
        "{svg}"
    );
    assert!(svg.contains("font-family:Consolas,monospace"), "{svg}");
    assert!(svg.contains("rx=\"6\""), "{svg}");
}

#[test]
fn unknown_style_version_is_rejected_before_storage() {
    let doc = document(Some(json!({
        "id": "taskdock-default",
        "version": "9.9.9",
    })));
    let err = normalize_content("flowchart", "json", &doc.source_content).expect_err("错误版本");
    assert!(format!("{err}").contains("RESOURCE_VERSION_NOT_FOUND"));
}

#[test]
fn document_without_style_keeps_legacy_rendering() {
    let svg = render_svg(&document(None)).expect("默认渲染");
    assert!(svg.contains(".vwb-bg{fill:#ffffff}"), "{svg}");
    assert!(
        svg.contains(".vwb-node{fill:#f6f8fa;stroke:#8c959f"),
        "{svg}"
    );
}
