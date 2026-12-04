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
        template_origin: None,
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

// The same input also goes through the frontend preview IPC bridge test.
const GRAPH_PREVIEW_DSL: &str = include_str!("fixtures/visual_graph_preview.json");

#[test]
fn preview_matches_export_and_preserves_authored_scene() {
    use task_dock_lib::collab::visual_render::collab_graph_render_preview;
    let mut doc = document(None);
    doc.source_content = normalize_content("flowchart", "json", GRAPH_PREVIEW_DSL).unwrap();
    let exported = render_svg(&doc).expect("SVG export");
    let preview = collab_graph_render_preview(GRAPH_PREVIEW_DSL.into()).expect("SVG preview");
    assert_eq!(preview, exported);
    for expected in [
        "width=\"980\" height=\"430\" viewBox=\"0 0 980 430\" data-direction=\"LR\"",
        "translate(42.5,89)",
        "translate(412,177.5)",
        "translate(655,89)",
        "<polygon class=\"vwb-node\" points=\"80,0 160,28 80,56 0,28\" style=\"fill:#ac109f\"/>",
        "rx=\"28\" style=\"fill:#AbC\"",
        "x1=\"202.5\" y1=\"117\" x2=\"412\" y2=\"205.5\"",
        ">A &amp; B</text>",
        "开始 &amp; &lt;检查&gt;",
        "判定 &quot;A&quot;",
        ".vwb-bg{fill:#0f2742}",
    ] {
        assert!(preview.contains(expected), "missing {expected}: {preview}");
    }
    let mut value: serde_json::Value = serde_json::from_str(GRAPH_PREVIEW_DSL).unwrap();
    value["layout"]["direction"] = json!("TB");
    value["stylePreset"] = json!({"id": "taskdock-default", "version": "1.0.0"});
    doc.source_content = value.to_string();
    let other = collab_graph_render_preview(doc.source_content.clone()).unwrap();
    assert_eq!(other, render_svg(&doc).unwrap());
    assert!(other.contains("x1=\"122.5\" y1=\"145\" x2=\"492\" y2=\"177.5\""));
    assert!(other.contains("translate(412,177.5)"));
    assert!(!other.contains(".vwb-bg{fill:#0f2742}"));
}

#[test]
fn preview_only_emits_whitelisted_paint_and_escaped_xml() {
    use task_dock_lib::collab::visual_render::collab_graph_render_preview;
    let content = json!({
        "nodes": [{
            "id": "a",
            "label": "<script>alert('oops')</script> \u{0}",
            "color": "var(--x); fill:url(https://example.invalid/remote)",
        }]
    });
    let svg = collab_graph_render_preview(content.to_string()).unwrap();
    assert!(svg.contains("&lt;script&gt;alert(&apos;oops&apos;)&lt;/script&gt;"));
    assert!(!svg.contains("<script"));
    assert!(!svg.contains("example.invalid"));
    assert!(!svg.contains('\0'));
}

#[test]
fn builtin_resource_versions_keep_their_content_sha256() {
    use std::collections::BTreeMap;
    use task_dock_lib::collab::visual_resources::{get, list};

    let expected: BTreeMap<String, String> =
        serde_json::from_str(include_str!("fixtures/visual_resource_sha256.json")).unwrap();
    assert_eq!(expected.len(), 20, "the pinned v1 catalog has 20 entries");
    let entries = list(None, None, None, Some("builtin")).unwrap();
    let mut actual = BTreeMap::new();
    for resource in entries {
        let exact = get(&resource.id, Some(&resource.version)).unwrap();
        assert_eq!(exact.summary.content_sha256, resource.content_sha256);
        actual.insert(
            format!("{}@{}", resource.id, resource.version),
            resource.content_sha256,
        );
    }
    for (reference, hash) in expected {
        assert_eq!(actual.get(&reference), Some(&hash), "{reference}");
    }
}

#[test]
fn write_pins_missing_hash_while_legacy_read_and_explicit_hash_are_distinguished() {
    use task_dock_lib::collab::visual_resources::style_tokens::validate_reference;

    let old = document(Some(
        json!({"id": "taskdock-blueprint", "version": "1.0.0"}),
    ));
    let original_svg =
        render_svg(&old).expect("legacy pinned version without SHA remains readable");
    let normalized: serde_json::Value =
        serde_json::from_str(&normalize_content("flowchart", "json", &old.source_content).unwrap())
            .unwrap();
    let pinned = &normalized["stylePreset"];
    let catalog: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/visual_resource_sha256.json")).unwrap();
    assert_eq!(
        pinned,
        &json!({
            "id": "taskdock-blueprint",
            "version": "1.0.0",
            "sha256": catalog["taskdock-blueprint@1.0.0"],
        })
    );
    validate_reference(pinned).unwrap();
    let normalized_doc = VisualDocument {
        source_content: normalized.to_string(),
        ..old
    };
    assert_eq!(original_svg, render_svg(&normalized_doc).unwrap());

    let wrong = document(Some(json!({
        "id": "taskdock-blueprint",
        "version": "1.0.0",
        "sha256": "0".repeat(64),
    })));
    for err in [
        normalize_content("flowchart", "json", &wrong.source_content).unwrap_err(),
        render_svg(&wrong).unwrap_err(),
    ] {
        assert!(err.to_string().contains("RESOURCE_HASH_MISMATCH"), "{err}");
    }
}

#[test]
fn editor_theme_matches_the_same_graph_export_fixture() {
    use task_dock_lib::collab::visual_render::collab_graph_editor_theme;

    let dsl: serde_json::Value = serde_json::from_str(GRAPH_PREVIEW_DSL).unwrap();
    let theme = collab_graph_editor_theme(Some(dsl["stylePreset"].clone())).unwrap();
    let theme = serde_json::to_value(theme).unwrap();
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/visual_graph_editor_theme.json")).unwrap();
    assert_eq!(theme, fixture);
    let doc = VisualDocument {
        source_content: normalize_content("flowchart", "json", GRAPH_PREVIEW_DSL).unwrap(),
        ..document(None)
    };
    let svg = render_svg(&doc).unwrap();
    for inherited in [
        "width=\"160\" height=\"56\" rx=\"28\"",
        "points=\"80,0 160,28 80,56 0,28\"",
        "style=\"fill:#6fc3ff\"",
        ".vwb-bg{fill:#0f2742}",
        "fill=\"#1c4a73\"",
        "x1=\"202.5\" y1=\"117\" x2=\"412\" y2=\"205.5\"",
        "x=\"313.25\" y=\"157.25\">A &amp; B</text>",
    ] {
        assert!(svg.contains(inherited), "missing {inherited}: {svg}");
    }
}
