//! 统一可视化引擎：文档 Schema、渲染器注册表、版本、差异、导出、安全校验。
//!
//! 所有 `sourceContent` 都是**可重新编辑的结构化数据**，不是截图。
//! 不执行模型/Agent 提供的 HTML 或 JS；校验失败直接拒绝，绝不“尽量渲染”。

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, OptionalExtension};
use serde_json::{json, Map, Value};

use crate::error::{AppError, AppResult};

use super::actor::{
    assert_project_scope, assert_workspace_scope, resolve_planning_scope, resolve_workspace_scope,
    write_audit, Actor, ActorKind, Capability,
};
use super::model::{
    page_args, DiffItem, ExportResult, Page, RendererCapability, VisualDiff, VisualDocument,
    VisualInput, VisualPatch, VisualScope, VisualVersion, AUTHORING_MODES, MAX_DESCRIPTION,
    MAX_TITLE, MAX_VISUAL_DOCUMENT_ASSET_REFS, VISUAL_KINDS,
};
use super::util::{new_id, now_iso, validate_enum, validate_text};

const COLS: &str = "id, project_id, workspace_project_id, plan_id, title, description, kind, \
authoring_mode, schema_version, source_format, source_content, renderer, preview_asset, status, \
version, revision, created_by, updated_by, created_at, updated_at";

const MAX_NODES: usize = 200;
const MAX_EDGES: usize = 400;
const MAX_PAGES: usize = 20;
const MAX_COMPONENTS_PER_PAGE: usize = 200;
const COMPONENT_TYPES: &[&str] = &[
    "frame", "text", "heading", "button", "input", "switch", "tabs", "list", "image", "badge",
    "divider", "chart",
];
const STYLE_KEYS: &[&str] = &[
    "bg",
    "fg",
    "radius",
    "fontSize",
    "fontWeight",
    "padding",
    "gap",
    "align",
    "border",
];
const EVENT_KEYS: &[&str] = &["onClick", "onChange", "onSubmit"];
const ACTIONS: &[&str] = &["navigate", "openModal", "closeModal", "toggle", "setValue"];
const ASSET_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "svg"];

pub(crate) fn map_doc_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<VisualDocument> {
    Ok(VisualDocument {
        template_origin: None,
        id: r.get(0)?,
        project_id: r.get(1)?,
        workspace_project_id: r.get(2)?,
        plan_id: r.get(3)?,
        title: r.get(4)?,
        description: r.get(5)?,
        kind: r.get(6)?,
        authoring_mode: r.get(7)?,
        schema_version: r.get(8)?,
        source_format: r.get(9)?,
        source_content: r.get(10)?,
        renderer: r.get(11)?,
        preview_asset: r.get(12)?,
        status: r.get(13)?,
        version: r.get(14)?,
        revision: r.get(15)?,
        created_by: r.get(16)?,
        updated_by: r.get(17)?,
        created_at: r.get(18)?,
        updated_at: r.get(19)?,
    })
}

/// 创作来源推断：显式值优先；否则 UI=manual、Agent=agent_authored、System=manual。
fn resolve_authoring_mode(actor: &Actor, explicit: Option<&str>) -> AppResult<String> {
    if let Some(mode) = explicit {
        return validate_enum(mode, "创作来源", AUTHORING_MODES);
    }
    Ok(match actor.kind {
        ActorKind::Agent => "agent_authored",
        _ => "manual",
    }
    .to_string())
}

pub fn renderer_for(kind: &str) -> AppResult<&'static str> {
    Ok(match kind {
        "flowchart" | "architecture" | "dataflow" => "graph-svg",
        "prototype" => "prototype-react",
        "bug_annotation" => "image-annotation",
        "static_image" => "image",
        "diff" => "diff-view",
        _ => return Err(AppError::Validation(format!("不支持的可视化类型：{kind}"))),
    })
}

pub fn list_renderers() -> Vec<RendererCapability> {
    vec![
        cap(
            "flowchart",
            "graph-svg",
            true,
            true,
            &["json", "svg"],
            "业务流程/任务流程",
        ),
        cap(
            "architecture",
            "graph-svg",
            true,
            true,
            &["json", "svg"],
            "系统结构与模块关系",
        ),
        cap(
            "dataflow",
            "graph-svg",
            true,
            true,
            &["json", "svg"],
            "数据传递与调用",
        ),
        cap(
            "prototype",
            "prototype-react",
            true,
            true,
            &["json"],
            "交互式 UI 原型",
        ),
        cap(
            "bug_annotation",
            "image-annotation",
            true,
            false,
            &["json"],
            "Bug 截图标注",
        ),
        cap(
            "static_image",
            "image",
            false,
            false,
            &["json"],
            "UI 效果图/概念图",
        ),
        cap(
            "diff",
            "diff-view",
            false,
            false,
            &["json"],
            "版本差异（只读）",
        ),
    ]
}

fn cap(
    kind: &str,
    renderer: &str,
    interactive: bool,
    editable: bool,
    exports: &[&str],
    desc: &str,
) -> RendererCapability {
    RendererCapability {
        kind: kind.to_string(),
        renderer: renderer.to_string(),
        interactive,
        editable,
        export_formats: exports.iter().map(|s| s.to_string()).collect(),
        description: desc.to_string(),
    }
}

// ── 安全校验 ─────────────────────────────────────────────────────────────

/// 不可信文本扫描：拒绝脚本、事件属性、外部协议与 CSS 注入。
pub fn scan_text(text: &str) -> AppResult<()> {
    let lower = text.to_ascii_lowercase();
    const BAD: &[&str] = &[
        "<script",
        "</script",
        "<iframe",
        "javascript:",
        "vbscript:",
        "onerror=",
        "onclick=",
        "onload=",
        "onmouseover=",
        "expression(",
        "@import",
        "url(",
        "data:text/html",
    ];
    for bad in BAD {
        if lower.contains(bad) {
            return Err(AppError::Validation(format!(
                "内容包含不允许的片段（{bad}）"
            )));
        }
    }
    Ok(())
}

fn scan_value(value: &Value) -> AppResult<()> {
    match value {
        Value::String(s) => scan_text(s),
        Value::Array(items) => {
            for item in items {
                scan_value(item)?;
            }
            Ok(())
        }
        Value::Object(map) => {
            for (k, v) in map {
                scan_text(k)?;
                scan_value(v)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn validate_asset_path(raw: &str) -> AppResult<String> {
    let path = raw.trim();
    if path.is_empty() {
        return Err(AppError::Validation("资源路径不能为空".to_string()));
    }
    if path.contains("://") || path.starts_with("http") || path.starts_with("data:") {
        return Err(AppError::Validation(
            "资源必须来自应用内资产，不允许外部 URL".to_string(),
        ));
    }
    let lower = path.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or("");
    if !ASSET_EXTS.contains(&ext) {
        return Err(AppError::Validation(format!(
            "不支持的资源类型：{ext}（允许 {}）",
            ASSET_EXTS.join("/")
        )));
    }
    if path.contains("..") {
        return Err(AppError::Validation("资源路径不允许 .. 逃逸".to_string()));
    }
    Ok(path.to_string())
}

// ── Schema 校验 ───────────────────────────────────────────────────────────

pub fn normalize_content(kind: &str, format: &str, content: &str) -> AppResult<String> {
    validate_enum(kind, "可视化类型", VISUAL_KINDS)?;
    if kind == "diff" {
        return Err(AppError::Validation(
            "diff 文档只能由版本对比服务生成".to_string(),
        ));
    }
    let format = validate_enum(format, "内容格式", &["json", "mermaid", "image", "svg"])?;
    scan_text(content)?;
    match kind {
        "flowchart" | "architecture" | "dataflow" => {
            let graph = if format == "mermaid" {
                parse_mermaid(content)?
            } else {
                serde_json::from_str::<Value>(content)
                    .map_err(|e| AppError::Validation(format!("图 JSON 解析失败：{e}")))?
            };
            normalize_graph(kind, graph)
        }
        "prototype" => {
            let doc = serde_json::from_str::<Value>(content)
                .map_err(|e| AppError::Validation(format!("原型 JSON 解析失败：{e}")))?;
            normalize_prototype(doc)
        }
        "bug_annotation" => {
            let doc = serde_json::from_str::<Value>(content)
                .map_err(|e| AppError::Validation(format!("标注 JSON 解析失败：{e}")))?;
            normalize_annotation(doc)
        }
        "static_image" => {
            let doc = serde_json::from_str::<Value>(content)
                .map_err(|e| AppError::Validation(format!("图片 JSON 解析失败：{e}")))?;
            normalize_static(doc)
        }
        _ => Err(AppError::Validation("不支持的可视化类型".to_string())),
    }
}

fn required_object<'a>(value: &'a Value, field: &str) -> AppResult<&'a Map<String, Value>> {
    value
        .as_object()
        .ok_or_else(|| AppError::Validation(format!("{field} 必须是对象")))
}


mod normalize;
mod content;
mod documents;
mod access;
mod queries;
mod versions;
mod diff;

use normalize::{normalize_graph, normalize_prototype};
pub(crate) use content::{validate_asset_references, ensure_document_writable};
use content::{number_in_range, validate_node_color, validate_style_value, validate_asset_ref, normalize_annotation, normalize_static, parse_mermaid};
pub use documents::{create_document, create_document_in_workspace};
pub use access::{update_document};
pub(crate) use access::{document_scope, load_accessible_document};
pub use queries::{load_document, get_document, get_document_in_workspace, list_documents, list_documents_in_workspace, search_documents_in_workspace};
pub use versions::{list_versions, get_version, restore_version, compare_versions, diff_snapshots};
use versions::write_version;
use diff::{value_text, summarize_content, diff_graph, diff_prototype};

// ── 导出 ─────────────────────────────────────────────────────────────────

pub fn export_document(
    conn: &Connection,
    actor: &Actor,
    id: &str,
    format: &str,
) -> AppResult<ExportResult> {
    actor.require(Capability::VisualRead)?;
    let doc = get_document(conn, actor, id)?;
    match format {
        "json" => Ok(ExportResult {
            format: "json".to_string(),
            content: json!({
                "schemaVersion": doc.schema_version,
                "kind": doc.kind,
                "title": doc.title,
                "description": doc.description,
                "sourceFormat": doc.source_format,
                "sourceContent": serde_json::from_str::<Value>(&doc.source_content)
                    .unwrap_or_else(|_| json!({})),
                "version": doc.version
            })
            .to_string(),
            filename: format!("{}-v{}.json", doc.id, doc.version),
        }),
        "svg" => {
            if !matches!(doc.kind.as_str(), "flowchart" | "architecture" | "dataflow") {
                return Err(AppError::Unavailable(
                    "该类型不支持 SVG 导出（仅流程图/架构图/数据流图）".to_string(),
                ));
            }
            let svg = render_svg(&doc)?;
            Ok(ExportResult {
                format: "svg".to_string(),
                content: svg,
                filename: format!("{}-v{}.svg", doc.id, doc.version),
            })
        }
        _ => Err(AppError::Validation(
            "导出格式只支持 json 或 svg".to_string(),
        )),
    }
}

pub use super::visual_render::render_svg;

/// 归档而不是物理删除：保留版本与审计。
pub fn delete_document(conn: &Connection, actor: &Actor, id: &str) -> AppResult<VisualDocument> {
    actor.require(Capability::VisualWrite)?;
    let doc = load_accessible_document(conn, actor, id, true)?;
    if doc.status == "archived" {
        return Ok(doc);
    }
    let revision = doc.revision + 1;
    conn.execute(
        "UPDATE collab_visual_docs SET status='archived', revision=?2, updated_by=?3, updated_at=?4
         WHERE id=?1",
        rusqlite::params![id, revision, actor.id, now_iso()],
    )?;
    write_audit(
        conn,
        &doc.project_id,
        "visual",
        id,
        "archive",
        actor,
        Some(doc.revision),
        Some(revision),
        json!({"from": doc.status}),
    )?;
    load_document(conn, id)
}
